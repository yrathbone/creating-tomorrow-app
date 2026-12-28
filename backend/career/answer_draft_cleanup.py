"""Deletes unsent resume-interview answers whose time has ended, without any member request (#661; late deletions #662).

REVIEW ONLY. Nothing in this repository schedules this command. Creating or activating a schedule needs the founder's approval.

Run from the backend folder, with DATABASE_URL set:

    python -m career.answer_draft_cleanup                  # one cleanup pass
    python -m career.answer_draft_cleanup --status         # report only, delete nothing
    python -m career.answer_draft_cleanup --restore-purge  # delete EVERY unsent-answer row: only on a restored copy of the
                                                           # database, before it serves members

Deadline: a row's text can be recovered for answer_drafts.ANSWER_DRAFT_LIFETIME. A schedule must delete it within the
CLEANUP_MARGIN that follows, so that it is gone HARD_DEADLINE after its window started. The command cannot promise that by
itself: it deletes only when something runs it and the database is reachable.

A deadline miss is counted in three ways, all as counts or as a number of distinct rows (never their identities):
- overdue_at_start / overdue_remaining: rows still present after their deadline when the pass began or ended.
- deleted_after_deadline: rows whose deletion committed at or after their deadline. A row deleted in a batch that started before
  its deadline is still counted when the commit lands after it. A batch that fails at or after a row's deadline counts that row
  too: it either stayed (and will be deleted later, after the deadline) or its commit was lost in transit.

Exit status:
    0  nothing is left to delete and no deadline was missed
    1  the pass did not finish (it failed, or rows are still there, for example locked by a save): run it again
    2  the 24-hour deadline was missed for at least one row, whether this pass then deleted it or not: tell a person

The report is one line of JSON with counts only: no answer text, no member, profile or row identifier, and no database error
message (only the error's class name), because such messages can carry stored values.
"""
import argparse
import json
import sys
import time
from dataclasses import asdict, dataclass
from datetime import datetime
from typing import Callable

from sqlalchemy import func, text
from sqlalchemy.orm import Session

from career import answer_drafts
from db import get_session
from models import ResumeAnswerDraft

ATTEMPTS_PER_BATCH = 3
RETRY_DELAYS_SECONDS = (1.0, 5.0)  # waits after the first and second failed attempt
MAX_RUN_SECONDS = 240.0  # no new batch starts after this, so a pass cannot run into the next one of a 5-minute or longer schedule
STATEMENT_TIMEOUT_MS = 30_000  # PostgreSQL: a stuck statement fails, and is retried, instead of hanging the pass
LOCK_TIMEOUT_MS = 5_000  # PostgreSQL: row locks are skipped, so this covers a table lock (a schema change in progress)

EXIT_OK, EXIT_INCOMPLETE, EXIT_DEADLINE_MISSED = 0, 1, 2


@dataclass
class Report:
    mode: str  # "cleanup", "status" or "restore-purge"
    deleted: int = 0
    batches: int = 0
    failed_attempts: int = 0
    remaining: int | None = None  # rows still to delete: expired ones; in a restore purge, any row
    overdue_at_start: int | None = None  # rows already past the 24-hour deadline when the pass began
    oldest_overdue_seconds: int | None = None  # how far past the deadline the oldest of those was
    overdue_remaining: int | None = None  # rows past the deadline when the pass ended
    deleted_after_deadline: int = 0  # distinct rows whose deletion committed (or failed) at or after their deadline (#662)
    error: str | None = None  # the class name of the error that stopped the pass

    @property
    def exit_code(self) -> int:
        if self.mode != "restore-purge" and (self.overdue_at_start or self.overdue_remaining or self.deleted_after_deadline):
            return EXIT_DEADLINE_MISSED  # a restored copy is old by nature; its overdue rows are not a missed deadline
        if self.error or self.remaining != 0:
            return EXIT_INCOMPLETE
        return EXIT_OK


def _limit(db: Session) -> None:
    """PostgreSQL: bounds every statement of this transaction, so a stuck one fails and is reported instead of hanging the pass."""
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text(f"SET LOCAL statement_timeout = {STATEMENT_TIMEOUT_MS}"))
        db.execute(text(f"SET LOCAL lock_timeout = {LOCK_TIMEOUT_MS}"))


def _past_deadline(expires_at: datetime, at: datetime) -> bool:
    """A row's deadline is CLEANUP_MARGIN after its expiry (answer_drafts.HARD_DEADLINE after its window started)."""
    return at >= expires_at + answer_drafts.CLEANUP_MARGIN


def _overdue(db: Session, now) -> tuple[int, int | None]:
    """How many rows are past the hard deadline, and by how many seconds the oldest is. expires_at is indexed, and the
    deadline is CLEANUP_MARGIN after it."""
    cutoff = now - answer_drafts.CLEANUP_MARGIN
    count, oldest = db.query(func.count(ResumeAnswerDraft.id), func.min(ResumeAnswerDraft.expires_at)).filter(
        ResumeAnswerDraft.expires_at <= cutoff
    ).one()
    if not count:
        return 0, None
    return count, int((cutoff - answer_drafts._aware(oldest)).total_seconds())


def _remaining(db: Session, now, everything: bool) -> int:
    query = db.query(func.count(ResumeAnswerDraft.id))
    if not everything:
        query = query.filter(ResumeAnswerDraft.expires_at <= now)
    return query.scalar()


def _delete_one_batch(
    session_factory: Callable[[], Session],
    clock: Callable,
    everything: bool,
    batch: int,
    late_ids: set[int],
) -> int:
    """One transaction. An error rolls it back and nothing in the batch is deleted.

    The batch's rows are checked against their deadlines after the commit, with the clock read then, so a commit that lands
    after the deadline is counted even though the row is gone. A failed batch is checked at the time of the failure: a row
    that stayed is deleted later, so it is late either way. late_ids keeps the ids in memory only, so a row is counted once."""
    picked: list[tuple[int, datetime]] = []
    try:
        with session_factory() as db:
            _limit(db)
            now = clock()
            criteria = () if everything else (ResumeAnswerDraft.expires_at <= now,)
            picked = answer_drafts.select_batch(db, *criteria, limit=batch)
            count = answer_drafts.delete_rows(db, [row_id for row_id, _ in picked])
            db.commit()
    except Exception:
        if not everything:
            failed_at = clock()
            late_ids.update(row_id for row_id, expires_at in picked if _past_deadline(expires_at, failed_at))
        raise
    if not everything:
        committed_at = clock()
        late_ids.update(row_id for row_id, expires_at in picked if _past_deadline(expires_at, committed_at))
    return count


def run(
    session_factory: Callable[[], Session] = get_session,
    *,
    mode: str = "cleanup",
    clock: Callable | None = None,
    batch: int = answer_drafts.PURGE_BATCH,
    sleep: Callable[[float], None] = time.sleep,
    monotonic: Callable[[], float] = time.monotonic,
) -> Report:
    """One pass. Every batch is committed by itself, so a failure keeps the batches already deleted and the next pass
    carries on. Never raises for a database error: it reports it."""
    if mode not in ("cleanup", "status", "restore-purge"):
        raise ValueError("unknown mode")
    everything = mode == "restore-purge"
    clock = clock or answer_drafts.utc_now
    report = Report(mode=mode)
    late_ids: set[int] = set()
    started = monotonic()
    try:
        with session_factory() as db:
            if not answer_drafts.table_present(db):
                report.error = "TableMissing"  # the migration is not applied, or this is not the database it should be
                return report
            _limit(db)
            report.overdue_at_start, report.oldest_overdue_seconds = _overdue(db, clock())

        attempts = 0
        while mode != "status" and monotonic() - started < MAX_RUN_SECONDS:
            try:
                count = _delete_one_batch(session_factory, clock, everything, batch, late_ids)
            except Exception as e:
                report.failed_attempts += 1
                attempts += 1
                if attempts >= ATTEMPTS_PER_BATCH:
                    report.error = type(e).__name__
                    break
                sleep(RETRY_DELAYS_SECONDS[min(attempts, len(RETRY_DELAYS_SECONDS)) - 1])
                continue
            attempts = 0
            if not count:
                break
            report.deleted += count
            report.batches += 1
    except Exception as e:
        report.error = type(e).__name__
    report.deleted_after_deadline = 0 if everything else len(late_ids)

    try:  # what is left, read even after a failed pass
        with session_factory() as db:
            _limit(db)
            now = clock()
            report.remaining = _remaining(db, now, everything)
            report.overdue_remaining, _ = _overdue(db, now)
    except Exception as e:
        report.error = report.error or type(e).__name__
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m career.answer_draft_cleanup",
        description="Delete unsent interview answers whose time has ended. Prints counts only.",
    )
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--status", action="store_true", help="report only; delete nothing")
    modes.add_argument(
        "--restore-purge",
        action="store_true",
        help="delete EVERY unsent-answer row: only on a restored copy of the database, before it serves members",
    )
    args = parser.parse_args(argv)
    report = run(get_session, mode="status" if args.status else "restore-purge" if args.restore_purge else "cleanup")
    print(json.dumps(asdict(report)))
    return report.exit_code


if __name__ == "__main__":
    sys.exit(main())
