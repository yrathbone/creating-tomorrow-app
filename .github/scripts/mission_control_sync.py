#!/usr/bin/env python3
"""Founder Mission Control: DRY-RUN classifier for the GitHub Projects V2 "Agent Stage" field.

PREPARED, NOT ENABLED. This script never calls GitHub. It reads a JSON evidence snapshot that someone
else has already collected (in tests, a synthetic fixture) and prints the field updates it WOULD make.

Hard limits, enforced in code:
  - Only the "Agent Stage" field can ever appear in a plan. "Founder Decision", "Agent Owner", Status and
    every other field are never read for writing and never written.
  - Write mode is refused. A future, separately approved change would have to add it.
  - Any ambiguity fails closed: the item is skipped with a reason, never guessed.
  - Only trusted authors count. A comment from anyone else is ignored, so a forged [CLAUDE STARTED] or a
    forged Codex receipt has no effect.

Stage vocabulary (must match the project's single-select options exactly):
  QUEUED, TRIGGERED, WORKING, ENGINEERING COMPLETE, AWAITING CODEX, REVIEW COMPLETE, BLOCKED

Usage (dry run only):
  python3 .github/scripts/mission_control_sync.py --evidence path/to/snapshot.json
"""
import argparse
import json
import re
import sys
from datetime import datetime

ALLOWED_FIELDS = frozenset({"Agent Stage"})
EXPECTED_REPO = "yrathbone/creating-tomorrow-app"
EXPECTED_PROJECT_OWNER = "yrathbone"
TRUSTED_CLAUDE_AUTHORS = frozenset({"yrathbone"})
TRUSTED_CODEX_AUTHORS = frozenset({"chatgpt-codex-connector[bot]"})
STAGES = (
    "QUEUED",
    "TRIGGERED",
    "WORKING",
    "ENGINEERING COMPLETE",
    "AWAITING CODEX",
    "REVIEW COMPLETE",
    "BLOCKED",
)
CLAIM_LABEL = "claude-ready"
MARKER_RE = re.compile(r"^\s*(?:#{1,6}\s*)?\[CLAUDE (STARTED|COMPLETED|BLOCKED)\]", re.MULTILINE)
# A Codex receipt that still describes unfinished work does not count, even if it names the SHA.
NOT_DONE_RE = re.compile(r"in progress|queued|pending|running|not yet", re.IGNORECASE)


class Ambiguous(Exception):
    """Evidence is contradictory or incomplete; the caller must skip the item, not guess."""


def parse_time(value):
    if not value:
        raise Ambiguous("comment has no timestamp")
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise Ambiguous(f"unparseable timestamp {value!r}") from exc


def claude_markers(comments):
    """Return trusted [CLAUDE ...] markers, de-duplicated by id and ordered by time.

    Order comes from created_at, never from list position, so out-of-order delivery is harmless.
    Two different markers with the same timestamp are ambiguous and raise Ambiguous.
    """
    seen_ids = set()
    markers = []
    for comment in comments:
        comment_id = comment.get("id")
        if comment_id is None:
            raise Ambiguous("comment has no id")
        if comment_id in seen_ids:
            continue  # duplicate delivery of the same comment
        seen_ids.add(comment_id)
        if comment.get("author") not in TRUSTED_CLAUDE_AUTHORS:
            continue  # untrusted author: ignored, not an error
        match = MARKER_RE.search(comment.get("body") or "")
        if not match:
            continue
        markers.append((parse_time(comment.get("created_at")), comment_id, match.group(1)))
    markers.sort(key=lambda m: (m[0], m[1]))
    for earlier, later in zip(markers, markers[1:]):
        if earlier[0] == later[0] and earlier[2] != later[2]:
            raise Ambiguous("two different markers share one timestamp")
    return markers


def has_current_codex_receipt(pr):
    """True only for a trusted Codex comment that names the exact current head SHA and is not pending."""
    head = pr.get("head_sha") or ""
    if not re.fullmatch(r"[0-9a-f]{40}", head):
        raise Ambiguous("PR head SHA is missing or malformed")
    for comment in pr.get("comments", []):
        if comment.get("author") not in TRUSTED_CODEX_AUTHORS:
            continue
        body = comment.get("body") or ""
        if head in body and not NOT_DONE_RE.search(body):
            return True
    return False


def classify(assignment):
    """Map one assignment issue (and its linked PR, if any) to a stage plus a human-readable reason."""
    markers = claude_markers(assignment.get("comments", []))
    last = markers[-1][2] if markers else None
    labels = set(assignment.get("labels", []))
    pr = assignment.get("pr")

    if last == "STARTED":
        return "WORKING", "latest trusted marker is STARTED with no later terminal marker"
    if last == "BLOCKED":
        return "BLOCKED", "latest trusted marker is BLOCKED with no later STARTED"
    if last == "COMPLETED":
        if pr is None:
            return "ENGINEERING COMPLETE", "completed; no linked PR needs independent review"
        if has_current_codex_receipt(pr):
            return "REVIEW COMPLETE", f"native Codex receipt names current head {pr['head_sha'][:10]}"
        return "AWAITING CODEX", f"completed; no Codex receipt for current head {pr['head_sha'][:10]}"
    if CLAIM_LABEL in labels:
        return "TRIGGERED", "claude-ready applied; no trusted pickup marker yet"
    return "QUEUED", "scoped issue exists; not triggered"


def build_plan(snapshot):
    """Compare classified stages with the project's current Agent Stage values. Returns a dry-run plan."""
    if snapshot.get("repo") != EXPECTED_REPO:
        raise SystemExit(f"refusing: snapshot repo {snapshot.get('repo')!r} is not {EXPECTED_REPO!r}")
    project = snapshot.get("project") or {}
    if project.get("owner") != EXPECTED_PROJECT_OWNER:
        raise SystemExit("refusing: project owner is not the expected owner")
    if not project.get("id") or not project.get("field_id"):
        raise SystemExit("refusing: project id or Agent Stage field id is missing (fail closed)")
    if project.get("field_name") not in ALLOWED_FIELDS:
        raise SystemExit("refusing: field is not on the allowlist")
    options = project.get("options") or {}
    items = project.get("items") or {}

    plan = []
    for assignment in snapshot.get("assignments", []):
        number = assignment["number"]
        item = items.get(str(number))
        if item is None:
            plan.append({"issue": number, "action": "skip", "reason": "no project item for this issue"})
            continue
        if item.get("repo") != EXPECTED_REPO:
            plan.append({"issue": number, "action": "skip", "reason": "project item belongs to another repo"})
            continue
        try:
            stage, reason = classify(assignment)
        except Ambiguous as exc:
            plan.append({"issue": number, "action": "skip", "reason": f"ambiguous evidence: {exc}"})
            continue
        if stage not in options:
            plan.append({"issue": number, "action": "skip", "reason": f"no exact option named {stage!r}"})
            continue
        if item.get("agent_stage") == stage:
            plan.append({"issue": number, "action": "noop", "stage": stage, "reason": reason})
            continue
        plan.append({
            "issue": number,
            "action": "update",
            "field": project["field_name"],
            "from": item.get("agent_stage"),
            "to": stage,
            "option_id": options[stage],
            "item_id": item["item_id"],
            "reason": reason,
        })
    return {"mode": "dry-run", "writes_performed": 0, "plan": plan}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--evidence", required=True, help="path to a JSON evidence snapshot")
    parser.add_argument("--write", action="store_true", help="refused: write mode is not part of this prototype")
    args = parser.parse_args(argv)
    if args.write:
        print("refused: write mode is not implemented in this review-only prototype", file=sys.stderr)
        return 2
    with open(args.evidence, encoding="utf-8") as handle:
        snapshot = json.load(handle)
    json.dump(build_plan(snapshot), sys.stdout, indent=2, sort_keys=True)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
