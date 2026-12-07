#!/usr/bin/env python3
"""Founder Mission Control: on-demand, READ-ONLY evidence collector for the Agent Stage dry run.

PREPARED, NOT ENABLED. It reads ONE assignment issue (and, only when named, ONE linked pull request) with GitHub
REST GET requests, and writes the JSON evidence snapshot that mission_control_sync.py classifies.

Hard limits, enforced in code:
  - GET only. Every request is `gh api <path>` with no method, field or body flag, so nothing can be written.
  - One target issue per run (--issue). One linked PR per run, and only when named (--pr). Nothing is discovered
    from comment text.
  - The Projects V2 (GraphQL) API is never called. Project membership and Agent Stage values come only from an
    explicit board file (--board) that a person prepared. Without it, the snapshot has no project and the planner
    refuses to plan (fail closed).
  - Pagination is bounded. A list that does not finish within MAX_PAGES raises CollectionError, so partial
    history is never presented as complete.
  - An unreadable label-event feed is recorded as a gap, not guessed. The planner then fails closed for any row
    where label history is needed.
  - Malformed rows are passed through unchanged, so mission_control_sync.py marks that row ambiguous and keeps
    its neighbors. Malformed top-level records (the issue, the PR) stop the run.

Usage (read-only; writes a snapshot file, never to GitHub):
  python3 .github/scripts/mission_control_collect.py --issue 351 --pr 297 [--board board.json] --out snapshot.json
  python3 .github/scripts/mission_control_sync.py --evidence snapshot.json
"""
import argparse
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import mission_control_sync as sync  # noqa: E402  (shared constants: repo, claim label, SHA shape)

PAGE_SIZE = 100
MAX_PAGES = 20  # 2,000 rows per list. A longer history is not collected; the run stops instead.
EVENT_ACTIONS = {"labeled": "applied", "unlabeled": "removed"}
GH_ACCEPT = "Accept: application/vnd.github+json"


class CollectionError(Exception):
    """The evidence cannot be collected completely or validated; no snapshot is written."""


class ApiError(CollectionError):
    """A GitHub REST request failed with an HTTP status. status is 0 when none could be read."""

    def __init__(self, status):
        super().__init__(f"GitHub request failed (HTTP {status})")
        self.status = status


def gh_args(path):
    """The exact command for one read. Kept separate so a test can prove it carries no write flags."""
    return ["gh", "api", "-H", GH_ACCEPT, path]


def gh_get(path):
    """One GET through the preconfigured gh CLI. stderr is not echoed: it can carry request detail."""
    proc = subprocess.run(gh_args(path), capture_output=True, text=True, timeout=120, check=False)
    if proc.returncode != 0:
        match = re.search(r"HTTP (\d{3})", proc.stderr or "")
        raise ApiError(int(match.group(1)) if match else 0)
    try:
        return json.loads(proc.stdout)
    except ValueError as exc:
        raise CollectionError("GitHub response is not JSON") from exc


def _get_all(get, path, max_pages):
    """Collect every row of a list endpoint, page by page. A short page ends the list; a full last page is not
    trusted to be final, so the run stops at max_pages rather than returning a silently partial list."""
    rows = []
    for page in range(1, max_pages + 1):
        separator = "&" if "?" in path else "?"
        chunk = get(f"{path}{separator}per_page={PAGE_SIZE}&page={page}")
        if not isinstance(chunk, list):
            raise CollectionError(f"{path.split('?')[0]} did not return a list")
        rows.extend(chunk)
        if len(chunk) < PAGE_SIZE:
            return rows
    raise CollectionError(
        f"{path.split('?')[0]} has more than {max_pages * PAGE_SIZE} rows; evidence incomplete, not collected"
    )


def _comment(raw):
    """Normalize one issue or PR comment. A non-object is passed through so the planner marks the row ambiguous."""
    if not isinstance(raw, dict):
        return raw
    user = raw.get("user")
    # A missing or deleted author (user null) becomes None, which the planner treats as untrusted, not as an error.
    login = user.get("login") if isinstance(user, dict) else None
    return {"id": raw.get("id"), "author": login, "created_at": raw.get("created_at"), "body": raw.get("body")}


def _label_events(raw_events):
    """Keep only applied and removed events for the claude-ready label, in the planner's evidence shape.

    Other events and other labels are dropped. A labeled or unlabeled event whose label name cannot be read stops
    the run: it could be the claim label, and dropping it would hide evidence.
    """
    events = []
    for raw in raw_events:
        if not isinstance(raw, dict):
            events.append(raw)  # the planner rejects a non-object event for the row
            continue
        if raw.get("event") not in EVENT_ACTIONS:
            continue
        label = raw.get("label")
        name = label.get("name") if isinstance(label, dict) else None
        if not isinstance(name, str):
            raise CollectionError("a label event has no readable label name; evidence incomplete, not collected")
        if name != sync.CLAIM_LABEL:
            continue
        events.append({
            "id": raw.get("id"),
            "label": name,
            "action": EVENT_ACTIONS[raw["event"]],
            "created_at": raw.get("created_at"),
        })
    return events


def _issue(get, repo, number, max_pages):
    raw = get(f"repos/{repo}/issues/{number}")
    if not isinstance(raw, dict) or raw.get("number") != number:
        raise CollectionError(f"issue record does not match #{number}")
    if "pull_request" in raw:
        raise CollectionError(f"#{number} is a pull request; an assignment must be an issue")
    raw_labels = raw.get("labels")
    if not isinstance(raw_labels, list):
        raise CollectionError(f"#{number} labels are not a list")
    # A label object without a name stays as None (not a string). The planner then fails closed for the row.
    labels = [label.get("name") if isinstance(label, dict) else label for label in raw_labels]
    comments = [_comment(c) for c in _get_all(get, f"repos/{repo}/issues/{number}/comments", max_pages)]
    return {"number": number, "labels": labels, "comments": comments}


def _pull(get, repo, number, max_pages):
    raw = get(f"repos/{repo}/pulls/{number}")
    if not isinstance(raw, dict) or raw.get("number") != number:
        raise CollectionError(f"pull request record does not match #{number}")
    head = raw.get("head")
    head_sha = head.get("sha") if isinstance(head, dict) else None
    if not isinstance(head_sha, str) or not sync.FULL_SHA_RE.fullmatch(head_sha):
        raise CollectionError(f"pull request #{number} head SHA is missing or malformed")
    # A PR's conversation comments are issue comments; Codex receipts are read from here.
    comments = [_comment(c) for c in _get_all(get, f"repos/{repo}/issues/{number}/comments", max_pages)]
    return {
        "number": number,
        "state": raw.get("state"),
        "merged_at": raw.get("merged_at"),
        "closed_at": raw.get("closed_at"),
        "head_sha": head_sha,
        "comments": comments,
    }


def _check_number(value, what):
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise CollectionError(f"{what} number must be a positive integer")


def _board_project(board):
    if not isinstance(board, dict) or not isinstance(board.get("items"), dict):
        raise CollectionError("board snapshot must be a JSON object with an items object (explicit, prepared by a person)")
    return board


def collect(get, *, issue_number, pr_number=None, repo=sync.EXPECTED_REPO, board=None,
            collected_at=None, max_pages=MAX_PAGES):
    """Return one evidence snapshot for one issue and, if named, its linked PR. Raises CollectionError on any gap
    that is not a known unreadable feed. get is injected so tests never reach the network."""
    if repo != sync.EXPECTED_REPO:
        raise CollectionError(f"refusing: repo {repo!r} is not {sync.EXPECTED_REPO!r}")
    _check_number(issue_number, "issue")
    if pr_number is not None:
        _check_number(pr_number, "pull request")

    gaps = []
    assignment = _issue(get, repo, issue_number, max_pages)
    try:
        events = _get_all(get, f"repos/{repo}/issues/{issue_number}/events", max_pages)
        assignment["label_events"] = _label_events(events)
    except ApiError as exc:
        # Unknown label history. The key is omitted, so the planner fails closed where label order matters.
        gaps.append(f"#{issue_number} label events unavailable ({exc}); label history is unknown")
    if pr_number is not None:
        assignment["pr"] = _pull(get, repo, pr_number, max_pages)

    if board is None:
        project, project_source = None, "none"
        gaps.append("Projects not read: no board snapshot given; membership and Agent Stage are unknown")
    else:
        project, project_source = _board_project(board), "explicit board snapshot"
        gaps.append("Project values come from the explicit board snapshot, not a live Projects read")

    return {
        "repo": repo,
        "collected_at": collected_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "read-only GitHub REST GET (mission_control_collect.py)",
        "project_source": project_source,
        "gaps": gaps,
        "assignments": [assignment],
        "project": project,
    }


def main(argv=None, get=gh_get):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    parser.add_argument("--repo", default=sync.EXPECTED_REPO, help="must be the application repository")
    parser.add_argument("--issue", type=int, required=True, help="the one assignment issue to read")
    parser.add_argument("--pr", type=int, help="the one linked pull request to read, only when named")
    parser.add_argument("--board", help="optional explicit board snapshot JSON (Project values; not read live)")
    parser.add_argument("--out", help="write the snapshot here instead of stdout")
    args = parser.parse_args(argv)
    board = None
    if args.board:
        with open(args.board, encoding="utf-8") as handle:
            board = json.load(handle)
    try:
        snapshot = collect(get, issue_number=args.issue, pr_number=args.pr, repo=args.repo, board=board)
    except CollectionError as exc:
        print(f"refused: {exc}", file=sys.stderr)
        return 2
    text = json.dumps(snapshot, indent=2, sort_keys=True) + "\n"
    if args.out:
        with open(args.out, "w", encoding="utf-8") as handle:
            handle.write(text)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
