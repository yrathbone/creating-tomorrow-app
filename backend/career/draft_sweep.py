"""Sweep for interview drafts (two phases, career/draft_retention.py). This branch does not declare a Render cron job for
it; that job is added only after a separate approval.

Phase 1 marks a draft with no update for 30 days as expired (the row is kept). Phase 2 deletes a draft marked at least
7 days ago. Prints counts only. Draft content is never read or printed here.

Run from backend/:  python -m career.draft_sweep
Needs DATABASE_URL in the environment. FOR REVIEW ONLY: not scheduled or deployed.
"""
import sys

from career.draft_retention import sweep_stale_drafts
from db import get_session


def main() -> int:
    session = get_session()
    try:
        counts = sweep_stale_drafts(session)
    finally:
        session.close()
    print(f"interview drafts marked: {counts['marked']}, deleted: {counts['purged']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
