"""Unsent resume-interview answers, kept on the server for at most 24 hours (#658 item 1; hard deadline #661; ordering #662).

Scope: the typed answers to the CURRENT round of the saved resume interview that the member has not yet sent. Sent answers are
never kept here: they are handled by the resume-discover route exactly as before, and the row is deleted once that round succeeds.

Rules, all enforced on the server:
- Switch (#695): storage is OFF unless CT_UNSENT_ANSWER_STORAGE_ENABLED is 1, true, yes or on. While it is off, a save is refused
  before anything is read or written (404, code answer_storage_off), and a read returns {"storage_enabled": false} with no text.
  The switch is never inferred from the table: applying migration 0027 does not turn storage on. The off path reads, purges and
  changes no row. Existing rows stay where they are until deliberate removal, a sent round, a new interview or account erasure
  deletes them; the purge and cleanup code is kept for the approved activation.
- Owner: one row per Career Profile. The route resolves the profile from the verified sign-in; nothing is read by any other key.
- Interview binding: a row carries the interview revision it was written for. A row whose revision no longer matches the saved
  interview is deleted on the next access. Writes also present the interview state token and are refused when it is stale.
- Deadline (#661): a row must be deleted from the active database within HARD_DEADLINE (24 hours) of the start of its window.
  Its text can be read and rewritten only for ANSWER_DRAFT_LIFETIME (24 hours less CLEANUP_MARGIN). expires_at is the end of
  that shorter time. The margin is what the cleanup command (career/answer_draft_cleanup.py) has to delete the row in.
- The window never moves later. A save, read, sign-in or edit leaves it alone; a save that carries an older anchor moves it
  earlier. Emptying every box removes the text and keeps the window, so typing again does not start a new one. Only the
  member's own removal, a sent round, or the end of the interview deletes the row before its time.
- Text is stored only with an anchor (#661). A save without window_started_at stores no text: it opens a window (or reports
  the open one), and the page sends the text again with it. So a page that lost a reply never holds text that the server has
  stored without also holding the anchor for it, and it cannot start a second window with that text.
- Anchor: an anchor whose time has ended is refused, whether or not a row (the same one or a newer one) is there.
- Versions (#662): every saved state has a version, a digest of its window, round and answers. The page echoes the version it
  last received in known_version. A write against a row whose version differs (another tab or device changed it, or the page
  has none) is refused with AnswerDraftStale("answers_changed") and nothing is written. An anchored write whose window has no
  saved row is refused with AnswerDraftStale("answers_removed"): a removed, sent, discarded or purged row is never recreated
  from the page's text. Either refusal carries the saved state (the member's own text) so the page can reconcile.
- Purge: an expired row is physically deleted when any answer-draft route is used, for any member, and by the cleanup command.
  Nothing in this repository schedules that command: until a schedule is approved and created, a row whose member never
  returns, with no other member using these routes, stays past the deadline.
- Clock: the expiry check uses the application server's UTC clock (utc_now), never the database clock. Values are stored in UTC.

Nothing here logs answer text. Nothing here is written to browser storage: the page keeps the text in memory only.
"""
import hashlib
import json
import os
from datetime import datetime, timedelta, timezone

from sqlalchemy import inspect
from sqlalchemy.orm import Session

from models import ResumeAnswerDraft

HARD_DEADLINE = timedelta(hours=24)  # deleted from the active database within this long after the window starts
CLEANUP_MARGIN = timedelta(hours=1)  # kept free for the scheduled cleanup: its interval, run time, retries and a short outage
ANSWER_DRAFT_LIFETIME = HARD_DEADLINE - CLEANUP_MARGIN  # text can be read and rewritten only inside this
MAX_ANSWERS = 50  # one per question in a round; a round has a handful
MAX_ANSWER_CHARS = 4000  # per answer
MAX_TOTAL_CHARS = 20000  # per round, all answers together
PURGE_BATCH = 200  # expired rows deleted per call (one transaction)

ANSWERS_CHANGED = "answers_changed"  # the saved row differs from the page's version (another tab or device, or no version)
ANSWERS_REMOVED = "answers_removed"  # the page's window has no saved row: removed, sent, discarded or replaced elsewhere

# #695: the switch. Off unless the environment names one of these values. It is read on every call, so a test can set it for one case.
STORAGE_ENV = "CT_UNSENT_ANSWER_STORAGE_ENABLED"
STORAGE_OFF_CODE = "answer_storage_off"  # the code a refused save carries, so the page can tell it from every other refusal
_ON_VALUES = frozenset({"1", "true", "yes", "on"})


class AnswerDraftWindowClosed(Exception):
    """The window for this unsent text has ended. Nothing is stored, and any expired row has been deleted."""


class AnswerDraftInvalid(ValueError):
    """The request cannot be stored. The message is safe to show the member and contains no answer text."""


class AnswerDraftStale(Exception):
    """The page's copy is out of date, and nothing was written. `code` says why. `row` is the saved row when there is one, so
    the page can adopt its window, version and text (the member's own text, sent back only to the member)."""

    def __init__(self, code: str, row: ResumeAnswerDraft | None = None):
        super().__init__(code)
        self.code = code
        self.row = row


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def storage_enabled() -> bool:
    """True only when CT_UNSENT_ANSWER_STORAGE_ENABLED is 1, true, yes or on (#695). A missing, empty or other value is off.
    Read on every call. Never inferred from the table, so migration 0027 being applied does not turn storage on."""
    return os.environ.get(STORAGE_ENV, "").strip().lower() in _ON_VALUES


def _aware(value: datetime) -> datetime:
    # SQLite returns naive datetimes. Every value this module writes is UTC, so a naive value is UTC.
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def table_present(db: Session) -> bool:
    """False on a database where migration 0027 is not applied yet. The interview routes must keep working there (as
    _delete_rows does for account deletion), so they check this before they touch the table."""
    return inspect(db.connection()).has_table(ResumeAnswerDraft.__tablename__)


def row_for(db: Session, career_profile_id: int, *, for_update: bool = False) -> ResumeAnswerDraft | None:
    query = db.query(ResumeAnswerDraft).filter_by(career_profile_id=career_profile_id)
    if for_update:
        query = query.with_for_update().populate_existing()
    return query.one_or_none()


def version_of(row: ResumeAnswerDraft) -> str:
    """The saved state's version: a digest of its window, round and answers. Opaque to the page, which echoes it back."""
    payload = json.dumps(
        [
            _aware(row.updated_at).astimezone(timezone.utc).isoformat(),
            _aware(row.window_started_at).astimezone(timezone.utc).isoformat(),
            row.round_number,
            row.answers or {},
        ],
        sort_keys=True,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:32]


def select_batch(db: Session, *criteria, limit: int = PURGE_BATCH) -> list[tuple[int, datetime]]:
    """Up to `limit` rows that match `criteria`, oldest expiry first, as (row id, expires_at). They stay locked until the caller
    commits. On PostgreSQL a row another transaction has locked (a save in progress) is skipped, not waited for; a later call
    takes it. Only the id and the expiry are read, so no answer text is loaded."""
    query = db.query(ResumeAnswerDraft.id, ResumeAnswerDraft.expires_at).filter(*criteria).order_by(
        ResumeAnswerDraft.expires_at, ResumeAnswerDraft.id
    )
    return [(found.id, _aware(found.expires_at)) for found in query.limit(limit).with_for_update(skip_locked=True)]


def delete_rows(db: Session, ids: list[int]) -> int:
    """Physically deletes the given rows and returns how many. The caller commits."""
    if not ids:
        return 0
    return db.query(ResumeAnswerDraft).filter(ResumeAnswerDraft.id.in_(ids)).delete(synchronize_session="fetch")


def delete_batch(db: Session, *criteria, limit: int = PURGE_BATCH) -> int:
    """Physically deletes up to `limit` rows that match `criteria`, oldest expiry first, and returns how many. The caller commits."""
    return delete_rows(db, [row_id for row_id, _ in select_batch(db, *criteria, limit=limit)])


def purge_expired(db: Session, now: datetime, limit: int = PURGE_BATCH) -> int:
    """Physically deletes expired rows, for every member, up to `limit` per call. The caller commits."""
    return delete_batch(db, ResumeAnswerDraft.expires_at <= now, limit=limit)


def check_answers(answers: dict, allowed_ids: set[str]) -> dict[str, str]:
    """Validates the page's answers for the current round. Returns the answers that hold text (blank ones are not kept)."""
    if len(answers) > MAX_ANSWERS:
        raise AnswerDraftInvalid("Too many answers for one round.")
    kept: dict[str, str] = {}
    total = 0
    for question_id, text in answers.items():
        if str(question_id) not in allowed_ids:
            raise AnswerDraftInvalid("One answer does not belong to the current round.")
        if not isinstance(text, str):
            raise AnswerDraftInvalid("Each answer must be text.")
        if len(text) > MAX_ANSWER_CHARS:
            raise AnswerDraftInvalid("One answer is too long to keep.")
        total += len(text)
        if text.strip():
            kept[str(question_id)] = text
    if total > MAX_TOTAL_CHARS:
        raise AnswerDraftInvalid("The answers for this round are too long to keep.")
    return kept


def view(row: ResumeAnswerDraft) -> dict:
    return {
        "round_number": row.round_number,
        "answers": dict(row.answers or {}),
        "window_started_at": _aware(row.window_started_at).isoformat(),
        "expires_at": _aware(row.expires_at).isoformat(),
        "version": version_of(row),
    }


def stale_body(error: AnswerDraftStale) -> dict:
    """What the page receives with a 409 for a stale write: the code, and the saved state when there is one."""
    body = {"code": error.code, "version": None, "window_started_at": None, "expires_at": None, "answers": None, "round_number": None}
    if error.row is not None:
        body.update(view(error.row))
    return body


def read_answers(db: Session, career_profile_id: int, interview_revision: str, now: datetime) -> dict | None:
    """The member's unsent answers for the saved interview, or None. An expired or mismatched row is deleted, not returned.
    Reading never extends the window. The caller commits."""
    row = row_for(db, career_profile_id)
    if row is None:
        return None
    if row.interview_revision != interview_revision or now >= _aware(row.expires_at):
        db.delete(row)
        return None
    return view(row)


def store_answers(
    db: Session,
    career_profile_id: int,
    interview_revision: str,
    round_number: int,
    answers: dict[str, str],
    claimed_start: datetime | None,
    now: datetime,
    known_version: str | None = None,
) -> dict | None:
    """Keeps the unsent answers. The caller holds the interview row lock and has already checked the state token.

    claimed_start is the window the page was given, or None when it has none. Without it no text is stored: the window is
    opened (or the open one reported) with "stored": False, and the page sends the text again with that window.
    known_version is the version the page last received (#662). If a saved row exists it must match, or nothing is written.
    With no text to keep, any stored text is removed and the window stays ("stored": False).
    Raises AnswerDraftWindowClosed when the page's window has ended; the caller commits (so an expired row is removed) and
    answers 410. Raises AnswerDraftStale when the page's copy is out of date; nothing is written and no row is created.
    Returns None when there is no text and no window. The caller commits."""
    row = row_for(db, career_profile_id, for_update=True)
    # A different interview's text is never carried over, and an expired row is deleted whoever asks. Flushed at once: the
    # table holds one row per profile, and a new row must not be inserted before the old one is gone.
    if row is not None and (row.interview_revision != interview_revision or now >= _aware(row.expires_at)):
        db.delete(row)
        db.flush()
        row = None

    claimed = None
    if claimed_start is not None:
        claimed = _aware(claimed_start).astimezone(timezone.utc)
        if claimed > now:
            raise AnswerDraftInvalid("The save time is in the future. Reload the page and try again.")
        # Checked against the page's own window, not only the stored row: a newer window (another tab) must not take the
        # text this page held from a window that has ended.
        if now >= claimed + ANSWER_DRAFT_LIFETIME:
            raise AnswerDraftWindowClosed()
        if row is None:
            # The window has no saved row: it was removed, sent, discarded or replaced. Its text is never recreated (#662).
            raise AnswerDraftStale(ANSWERS_REMOVED)

    if row is not None and known_version != version_of(row):
        # Another tab or device changed the saved state, or the page never saw it. Its text is never written over (#662).
        raise AnswerDraftStale(ANSWERS_CHANGED, row)

    if row is None:
        if not answers:
            return None
        start = claimed or now  # a page's own window ends when it would have; a new window starts now, with no text yet
        row = ResumeAnswerDraft(
            career_profile_id=career_profile_id,
            interview_revision=interview_revision,
            round_number=round_number,
            answers={},
            window_started_at=start,
            expires_at=start + ANSWER_DRAFT_LIFETIME,
            updated_at=now,
        )
        db.add(row)
    if claimed is not None and claimed < _aware(row.window_started_at):  # this page's text is older: the earlier end wins
        row.window_started_at = claimed
        row.expires_at = claimed + ANSWER_DRAFT_LIFETIME
    if not answers:
        row.answers = {}
        row.updated_at = now
        return {**view(row), "stored": False}
    if claimed is None:
        return {**view(row), "stored": False}
    row.round_number = round_number
    row.answers = answers
    row.updated_at = now
    return {**view(row), "stored": True}


def discard_answers(db: Session, career_profile_id: int) -> bool:
    """Deletes the member's unsent answers, if any. Used on discard, on successful submission, on a new interview, and on
    account deletion. The caller commits (or includes this in the same transaction as the write that caused it)."""
    if not table_present(db):
        return False
    row = row_for(db, career_profile_id, for_update=True)
    if row is None:
        return False
    db.delete(row)
    return True
