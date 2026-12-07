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
# A linked PR's own state is evidence about the PR, not about the assignment. Merged or closed PRs leave the
# active queue even when an older COMPLETED marker or an obsolete Codex receipt would otherwise show AWAITING CODEX.
PR_STATES = frozenset({"open", "merged", "closed"})
TERMINAL_PR_STATES = frozenset({"merged", "closed"})
# Read-only view buckets for a proposed Project filter. Nothing here writes to the Project.
VIEW_BUCKETS = {
    "TRIGGERED": "in-flight",
    "WORKING": "in-flight",
    "BLOCKED": "needs-action",
    "AWAITING CODEX": "needs-action",
    "QUEUED": "queued",
    "ENGINEERING COMPLETE": "done",
    "REVIEW COMPLETE": "done",
}
# Stages that a verifiably merged linked PR moves out of the active queue into "history" (view only; the stage
# value is still written as the last outcome). TRIGGERED is deliberately absent: a newer dispatch stays visible.
MERGED_LEAVES_QUEUE_STAGES = frozenset({"WORKING", "BLOCKED"})
# Exact display labels of the Founder Mission Control Project (https://github.com/users/yrathbone/projects/2).
# Matching is case-sensitive; the internal enum above is never written to the Project directly.
DISPLAY_LABELS = {
    "QUEUED": "Queued",
    "TRIGGERED": "Triggered",
    "WORKING": "Working",
    "ENGINEERING COMPLETE": "Engineering complete",
    "AWAITING CODEX": "Awaiting Codex",
    "REVIEW COMPLETE": "Review complete",
    "BLOCKED": "Blocked",
}
MARKER_RE = re.compile(r"^\s*(?:#{1,6}\s*)?\[CLAUDE (STARTED|COMPLETED|BLOCKED)\]", re.MULTILINE)
# Native Codex comments (verified against real comments on PRs #290 and #235):
#   receipt:  <!-- codex-review-receipt:v1 --> ... **Reviewed commit:** `<10 or 12 hex>` ...
#             "Codex Review: Didn't find any major issues" is the only clean verdict accepted.
#   state:    <!-- codex-review-state:v1 {json} -->  with code_review.commit_sha (full 40-hex)
#             and code_review.status / has_unresolved_findings.
RECEIPT_MARKER = "<!-- codex-review-receipt:v1 -->"
RECEIPT_COMMIT_RE = re.compile(r"\*\*Reviewed commit:\*\*\s*`([0-9a-f]{10}|[0-9a-f]{12})`")
RECEIPT_CLEAN_RE = re.compile(r"^Codex Review: Didn't find any major issues", re.MULTILINE)
STATE_MARKER = "<!-- codex-review-state:v1 "
STATE_RE = re.compile(r"<!-- codex-review-state:v1 (\{.*?\}) -->", re.DOTALL)
FULL_SHA_RE = re.compile(r"[0-9a-f]{40}")


class Ambiguous(Exception):
    """Evidence is contradictory or incomplete; the caller must skip the item, not guess."""


def parse_time(value):
    if not value:
        raise Ambiguous("comment has no timestamp")
    if not isinstance(value, str):
        raise Ambiguous("comment timestamp is not a string")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise Ambiguous(f"unparseable timestamp {value!r}") from exc
    if parsed.tzinfo is None:
        # A naive time cannot be ordered against a UTC one; comparing them would raise TypeError, not Ambiguous.
        raise Ambiguous(f"timestamp {value!r} has no timezone")
    return parsed


def pr_state(pr):
    """Return "open", "merged" or "closed" from the linked PR's authoritative fields. Anything else is Ambiguous.

    GitHub reports a merged PR as state "closed" with merged_at set, so "merged" is derived from merged_at.
    A PR that is open but carries a merge time is contradictory and fails closed.
    """
    state = pr.get("state")
    if not isinstance(state, str) or state not in ("open", "merged", "closed"):
        raise Ambiguous("linked PR state is missing or unknown")
    merged_at = pr.get("merged_at")
    if merged_at is not None and (not isinstance(merged_at, str) or not merged_at):
        raise Ambiguous("linked PR merged_at is malformed")
    if state == "open":
        if merged_at is not None:
            raise Ambiguous("linked PR is open but has a merge time")
        return "open"
    if state == "merged" or merged_at:
        return "merged"
    return "closed"


def pr_terminal_time(pr):
    """The time a merged or closed PR reached its terminal state, from its own fields. Missing time is Ambiguous."""
    value = pr.get("merged_at") or pr.get("closed_at")
    if not value:
        raise Ambiguous("linked PR has no merge or close time")
    return parse_time(value)


def claude_ready_applied_at(assignment, labels):
    """Verify the claude-ready label history and return the time it was last applied, or None if no events.

    Evidence shape: assignment["label_events"] = [{"id", "label", "action": "applied"|"removed", "created_at"}].
    Events for other labels are ignored. Identical copies of one event id collapse; copies that disagree on action
    or time are ambiguous. Raises Ambiguous when an event is malformed, has no usable time or id,
    shares a timestamp with another claude-ready event, or disagrees with the current label list.
    The label's history is never inferred from the label list alone.
    """
    events = assignment.get("label_events")
    if events is None:
        return None
    if not isinstance(events, list):
        raise Ambiguous("label events are not a list")
    parsed = []
    seen_events = {}  # event id -> (action, time); a repeated id must carry the same action and time
    for event in events:
        if not isinstance(event, dict):
            raise Ambiguous("label event is not an object")
        if event.get("label") != CLAIM_LABEL:
            continue
        action = event.get("action")
        if not isinstance(action, str) or action not in ("applied", "removed"):
            raise Ambiguous("claude-ready event has an unknown action")
        event_id = event.get("id")
        if isinstance(event_id, bool) or not isinstance(event_id, (int, str)):
            raise Ambiguous("claude-ready event has no usable id")
        when = parse_time(event.get("created_at"))
        if event_id in seen_events:
            if seen_events[event_id] != (action, when):
                # Copies of one event that disagree on action or time cannot be ordered; array order must not decide.
                raise Ambiguous("two copies of one claude-ready event disagree on action or time")
            continue  # identical duplicate delivery of the same event
        seen_events[event_id] = (action, when)
        parsed.append((when, action))
    parsed.sort(key=lambda entry: entry[0])
    for earlier, later in zip(parsed, parsed[1:]):
        if earlier[0] == later[0]:
            raise Ambiguous("two claude-ready events share one timestamp; their order is unknown")
    present = bool(parsed) and parsed[-1][1] == "applied"
    if present != (CLAIM_LABEL in labels):
        raise Ambiguous("claude-ready label events disagree with the current labels")
    applied = [time for time, action in parsed if action == "applied"]
    return applied[-1] if applied else None


def claude_markers(comments):
    """Return trusted [CLAUDE ...] markers, de-duplicated by id and ordered by time.

    Order comes from created_at, never from list position, so out-of-order delivery is harmless.
    Two different markers with the same timestamp are ambiguous and raise Ambiguous.
    """
    if not isinstance(comments, list):
        raise Ambiguous("comments are not a list")
    seen_ids = set()
    markers = []
    for comment in comments:
        if not isinstance(comment, dict):
            raise Ambiguous("comment is not an object")
        comment_id = comment.get("id")
        if comment_id is None:
            raise Ambiguous("comment has no id")
        if not isinstance(comment_id, (int, str)):
            raise Ambiguous("comment id is not a scalar")  # checked before it is used as a set member
        if comment_id in seen_ids:
            continue  # duplicate delivery of the same comment
        seen_ids.add(comment_id)
        author = comment.get("author")
        # Type-check before set membership: a list or dict author is untrusted, not a TypeError.
        if not isinstance(author, str) or author not in TRUSTED_CLAUDE_AUTHORS:
            continue  # untrusted author: ignored, not an error
        body = comment.get("body")
        if body is not None and not isinstance(body, str):
            raise Ambiguous("trusted comment body is not a string")
        match = MARKER_RE.search(body or "")
        if not match:
            continue
        markers.append((parse_time(comment.get("created_at")), comment_id, match.group(1)))
    markers.sort(key=lambda m: (m[0], m[1]))
    for earlier, later in zip(markers, markers[1:]):
        if earlier[0] == later[0] and earlier[2] != later[2]:
            raise Ambiguous("two different markers share one timestamp")
    return markers


def codex_verdicts_for_head(pr):
    """Return one verdict per trusted Codex comment about the exact current head: True only if clean and completed.

    Comments about an older head are ignored. Parsing is structural: no keyword matching on prose.
    Malformed metadata from a trusted author raises Ambiguous rather than being guessed.
    """
    head = pr.get("head_sha") or ""
    if not isinstance(head, str) or not FULL_SHA_RE.fullmatch(head):
        raise Ambiguous("PR head SHA is missing or malformed")
    comments = pr.get("comments", [])
    if not isinstance(comments, list):
        raise Ambiguous("PR comments are not a list")
    verdicts = []
    for comment in comments:
        if not isinstance(comment, dict):
            raise Ambiguous("PR comment is not an object")
        author = comment.get("author")
        # Type-check before set membership: a non-string author is untrusted, not a TypeError.
        if not isinstance(author, str) or author not in TRUSTED_CODEX_AUTHORS:
            continue
        body = comment.get("body") or ""
        if not isinstance(body, str):
            raise Ambiguous("trusted Codex comment body is not a string")
        if RECEIPT_MARKER in body:
            match = RECEIPT_COMMIT_RE.search(body)
            if not match:
                raise Ambiguous("Codex receipt has no reviewed-commit line")
            if head.startswith(match.group(1)):
                verdicts.append(bool(RECEIPT_CLEAN_RE.search(body)))
        if STATE_MARKER in body:
            match = STATE_RE.search(body)
            if not match:
                raise Ambiguous("Codex review-state block is malformed")
            try:
                state = json.loads(match.group(1))
            except ValueError as exc:
                raise Ambiguous("Codex review-state JSON does not parse") from exc
            code = state.get("code_review") if isinstance(state, dict) else None
            if not isinstance(code, dict):
                raise Ambiguous("Codex review-state has no code_review object")
            sha = code.get("commit_sha")
            if not isinstance(sha, str) or not FULL_SHA_RE.fullmatch(sha):
                raise Ambiguous("Codex review-state commit_sha is not a full SHA")
            if sha == head:
                verdicts.append(code.get("status") == "completed" and code.get("has_unresolved_findings") is False)
    return verdicts


def has_current_codex_receipt(pr):
    """True only if trusted Codex evidence for the exact current head is complete and clean.

    Agreeing duplicates are fine. Evidence for the same head that disagrees is ambiguous and fails closed.
    """
    verdicts = codex_verdicts_for_head(pr)
    if not verdicts:
        return False
    if len(set(verdicts)) > 1:
        raise Ambiguous("Codex evidence for the current head disagrees")
    return verdicts[0]


def classify(assignment):
    """Map one assignment issue (and its linked PR, if any) to a stage plus a human-readable reason."""
    markers = claude_markers(assignment.get("comments", []))
    last = markers[-1][2] if markers else None
    raw_labels = assignment.get("labels", [])
    # Validate before set conversion: an unhashable label (dict, list) would raise TypeError, not Ambiguous.
    if not isinstance(raw_labels, list) or not all(isinstance(label, str) for label in raw_labels):
        raise Ambiguous("labels are missing or malformed")
    labels = set(raw_labels)
    pr = assignment.get("pr")
    # Validate the linked PR's shape before any state is read. A malformed value is row-level ambiguity, so it can
    # never raise AttributeError or hide neighboring rows (active_view and build_plan catch only Ambiguous).
    if pr is not None and not isinstance(pr, dict):
        raise Ambiguous("linked PR value is not an object")
    # Verified label history, or None when the evidence carries no label events. Malformed events raise Ambiguous here.
    applied_at = claude_ready_applied_at(assignment, labels)
    label_present = CLAIM_LABEL in labels

    if last in ("COMPLETED", "BLOCKED") and label_present:
        if applied_at is None:
            # No event time, so a re-trigger cannot be told apart from a stale label. Fail closed.
            raise Ambiguous("claude-ready is present after a terminal marker; label event time is not in the evidence")
        marker_time = markers[-1][0]
        if applied_at == marker_time:
            raise Ambiguous("claude-ready application and the terminal marker share a timestamp")
        if applied_at > marker_time:
            # A newer dispatch must also be ordered against the linked PR's own end, as in the marker-free path below.
            # Otherwise a PR that ended at the same instant (or after the dispatch) is not checked.
            if pr is not None and pr_state(pr) in TERMINAL_PR_STATES:
                terminal_time = pr_terminal_time(pr)
                if applied_at == terminal_time:
                    raise Ambiguous("claude-ready application and the linked PR's end share a timestamp")
                if applied_at > terminal_time:
                    return "TRIGGERED", "claude-ready re-applied after the last terminal marker and the linked PR ended; new dispatch pending pickup"
                # Applied before the PR ended: stale label on finished work. Falls through to the COMPLETED branch below.
            else:
                return "TRIGGERED", "claude-ready re-applied after the last terminal marker; new dispatch pending pickup"
        else:
            # Applied before the terminal marker: the label belongs to the run that marker closed, so it hides nothing.
            label_present = False
    if last == "STARTED":
        return "WORKING", "latest trusted marker is STARTED with no later terminal marker"
    if last == "BLOCKED":
        return "BLOCKED", "latest trusted marker is BLOCKED with no later STARTED"
    if last == "COMPLETED":
        if pr is None:
            return "ENGINEERING COMPLETE", "completed; no linked PR needs independent review"
        pr_st = pr_state(pr)
        if pr_st in TERMINAL_PR_STATES:
            return "ENGINEERING COMPLETE", f"linked PR is {_pr_phrase(pr_st)}; assignment leaves the active queue; Codex evidence not consulted"
        if has_current_codex_receipt(pr):
            return "REVIEW COMPLETE", f"native Codex receipt names current head {pr['head_sha'][:10]}"
        return "AWAITING CODEX", f"completed; no Codex receipt for current head {pr['head_sha'][:10]}"

    # No trusted marker. The authoritative PR state still decides whether the assignment is in the active queue.
    pr_st = pr_state(pr) if pr is not None else None
    if pr_st in TERMINAL_PR_STATES:
        if label_present:
            if applied_at is None:
                raise Ambiguous("claude-ready is present and the linked PR is closed; label event time is not in the evidence")
            terminal_time = pr_terminal_time(pr)
            if applied_at == terminal_time:
                raise Ambiguous("claude-ready application and the linked PR's end share a timestamp")
            if applied_at > terminal_time:
                return "TRIGGERED", "claude-ready applied after the linked PR ended; new dispatch pending pickup"
            # Applied before the PR ended: a stale label on finished work. It does not keep the row active.
        number = pr.get("number")
        ref = f"#{number}" if isinstance(number, int) and not isinstance(number, bool) else "(number not given)"
        # No Agent Stage value: the planner has no honest stage for finished work with no completion marker.
        return None, f"linked PR {ref} is {_pr_phrase(pr_st)}; no trusted Claude marker; assignment leaves the active queue; no Agent Stage written"
    if label_present:
        return "TRIGGERED", "claude-ready applied; no trusted pickup marker yet"
    return "QUEUED", "scoped issue exists; not triggered"


def _pr_phrase(pr_st):
    return "merged" if pr_st == "merged" else "closed without merge"


def project_membership(snapshot, number):
    """Return (problem, item). Shared by build_plan and active_view so both apply the same Project checks.

    problem is None only when the assignment has a Project item in the expected repository.
    A malformed items container or item record raises Ambiguous, so the caller marks only that row unknown or
    skipped (fail closed) and keeps reporting its valid neighbors.
    """
    items = (snapshot.get("project") or {}).get("items") or {}
    if not isinstance(items, dict):
        raise Ambiguous("malformed Project items container")
    item = items.get(str(number))
    if item is None:
        return "no project item for this issue", None
    if not isinstance(item, dict):
        raise Ambiguous("malformed Project item record")
    if item.get("repo") != EXPECTED_REPO:
        return "project item belongs to another repo", None
    if not isinstance(item.get("item_id"), str) or not item["item_id"]:
        raise Ambiguous("Project item has no usable item_id")
    return None, item


def active_view(snapshot):
    """Read-only proposal of a Project view: one row per assignment, bucketed from the same classifier.

    Assignments that are not Project items in the expected repository are "excluded" and can never be active
    Project work. Ambiguous evidence is bucketed as "unknown" (never guessed into a stage). Nothing here is written.
    """
    rows = []
    for assignment in snapshot.get("assignments", []):
        number = assignment["number"]
        try:
            problem, _ = project_membership(snapshot, number)
        except Ambiguous as exc:
            rows.append({"issue": number, "stage": None, "bucket": "unknown", "reason": f"ambiguous evidence: {exc}"})
            continue
        if problem is not None:
            rows.append({"issue": number, "stage": None, "bucket": "excluded", "reason": problem})
            continue
        try:
            stage, reason = classify(assignment)
        except Ambiguous as exc:
            rows.append({"issue": number, "stage": None, "bucket": "unknown", "reason": f"ambiguous evidence: {exc}"})
            continue
        if stage is None:
            # Finished linked PR with no completion marker: out of the active view, with no stage claimed.
            rows.append({"issue": number, "stage": None, "bucket": "closed", "reason": reason})
            continue
        bucket, note = VIEW_BUCKETS[stage], ""
        if stage in MERGED_LEAVES_QUEUE_STAGES and _linked_pr_merged(assignment):
            # Founder queue rule (#355): merged linked work leaves the active queue, and its last outcome (for
            # example #345's BLOCKED) stays in history as the stage value. TRIGGERED is never moved here, so a
            # newer, separately verified dispatch stays visible.
            bucket = "history"
            note = "; linked PR merged, so it left the active queue; last outcome kept as history"
        rows.append({"issue": number, "stage": stage, "bucket": bucket, "reason": reason + note})
    return rows


def _linked_pr_merged(assignment):
    """True only when the linked PR is verifiably merged. Anything unreadable stays visible (fail closed)."""
    pr = assignment.get("pr")
    if not isinstance(pr, dict):
        return False
    try:
        return pr_state(pr) == "merged"
    except Ambiguous:
        return False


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
    # Options must be a list of {"name", "id"} so duplicates can be detected. A dict cannot express them.
    raw_options = project.get("options")
    if not isinstance(raw_options, list) or not raw_options:
        raise SystemExit("refusing: options must be a non-empty list of {name, id} (fail closed)")
    options = {}
    folded = set()
    for option in raw_options:
        name = option.get("name") if isinstance(option, dict) else None
        option_id = option.get("id") if isinstance(option, dict) else None
        if not isinstance(name, str) or not name or not isinstance(option_id, str) or not option_id:
            raise SystemExit("refusing: malformed Agent Stage option (fail closed)")
        if name in options or name.casefold() in folded:
            raise SystemExit(f"refusing: duplicated Agent Stage option {name!r} (fail closed)")
        options[name] = option_id
        folded.add(name.casefold())
    plan = []
    for assignment in snapshot.get("assignments", []):
        number = assignment["number"]
        try:
            problem, item = project_membership(snapshot, number)
        except Ambiguous as exc:
            plan.append({"issue": number, "action": "skip", "reason": f"ambiguous evidence: {exc}"})
            continue
        if problem is not None:
            plan.append({"issue": number, "action": "skip", "reason": problem})
            continue
        try:
            stage, reason = classify(assignment)
        except Ambiguous as exc:
            plan.append({"issue": number, "action": "skip", "reason": f"ambiguous evidence: {exc}"})
            continue
        if stage is None:
            plan.append({"issue": number, "action": "skip", "reason": reason})
            continue
        label = DISPLAY_LABELS[stage]
        if label not in options:
            plan.append({"issue": number, "action": "skip", "reason": f"no exact option named {label!r}"})
            continue
        if item.get("agent_stage") == label:
            plan.append({"issue": number, "action": "noop", "stage": stage, "reason": reason})
            continue
        plan.append({
            "issue": number,
            "action": "update",
            "field": project["field_name"],
            "from": item.get("agent_stage"),
            "stage": stage,
            "to": label,
            "option_id": options[label],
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
