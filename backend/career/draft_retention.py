"""Interview-draft retention (Jo direction, 2026-11-22): a resume-interview draft expires DRAFT_RETENTION after its last
change, and the member can discard it sooner (DELETE /api/career/resume-draft, unchanged).

"Last activity" is ResumeIngestionDraft.updated_at. The database sets it when the row is inserted. SQLAlchemy sets it on
each UPDATE of the row (the ORM's onupdate), so reassigning a field moves it. An in-place change to a list or dict field
is not written and does not move it. Reads do not extend it.

Two enforcement points, both server-side and both deleting the row:
  - check_draft() / live_draft(): deletes an expired draft when a draft-loading member route calls it (career/routes.py:
    GET, DELETE, resume-start, resume-discover and resume-save). On GET, the request that removed the draft answers
    {"expired": true}, so the frontend can show a one-time notice; every later GET answers null. Nothing is stored
    about the expiry. A draft with no recorded last change is removed without the notice.
  - sweep_stale_drafts(): removes every expired draft in one pass. career/draft_sweep.py runs it by hand. No Render cron
    is declared on this branch (render.yaml has no sweep job), so no scheduled deletion happens. A draft that is never
    read again is kept until a member loads a draft route or the sweep is scheduled under a separate approval.
"""
from datetime import datetime, timedelta, timezone

from sqlalchemy.orm import Session

from models import ResumeIngestionDraft

DRAFT_RETENTION = timedelta(days=30)


def _utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _expired(draft: ResumeIngestionDraft, now: datetime) -> bool:
    last = _utc(draft.updated_at)
    # A draft with no recorded last activity is treated as expired: nothing proves it is recent.
    return last is None or now - last >= DRAFT_RETENTION


def check_draft(db: Session, career_profile_id: int, now: datetime | None = None) -> tuple[ResumeIngestionDraft | None, bool]:
    """(draft, expired_now). An expired draft is deleted here and (None, True) is returned, so the one request that
    removed it can tell the member. expired_now is True only for a draft that had a recorded last change, so a
    member is never told about a draft that did not actually expire. Nothing is stored about the expiry itself."""
    now = now or datetime.now(timezone.utc)
    draft = db.query(ResumeIngestionDraft).filter_by(career_profile_id=career_profile_id).one_or_none()
    if draft is None:
        return None, False
    if _expired(draft, now):
        had_last_change = draft.updated_at is not None
        db.delete(draft)
        db.commit()
        return None, had_last_change
    return draft, False


def live_draft(db: Session, career_profile_id: int, now: datetime | None = None) -> ResumeIngestionDraft | None:
    """The profile's draft if it is still within retention. An expired draft is deleted here and None is returned."""
    return check_draft(db, career_profile_id, now)[0]


def sweep_stale_drafts(db: Session, now: datetime | None = None) -> int:
    """Delete every expired draft. Returns how many were removed. Compares in Python so SQLite and PostgreSQL agree."""
    now = now or datetime.now(timezone.utc)
    removed = 0
    for draft in db.query(ResumeIngestionDraft).all():
        if _expired(draft, now):
            db.delete(draft)
            removed += 1
    if removed:
        db.commit()
    return removed
