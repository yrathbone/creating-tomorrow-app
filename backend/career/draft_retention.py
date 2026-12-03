"""Interview-draft retention (Jo direction, 2026-11-22): a resume-interview draft expires DRAFT_RETENTION after its last
change, and the member can discard it sooner (DELETE /api/career/resume-draft, unchanged).

"Last activity" is ResumeIngestionDraft.updated_at. The database sets it when the row is inserted. SQLAlchemy sets it on
each UPDATE of the row (the ORM's onupdate), so reassigning a field moves it. An in-place change to a list or dict field
is not written and does not move it. Reads do not extend it.

Two enforcement points, both server-side and both deleting the row. Neither is fully active yet:
  - live_draft(): deletes an expired draft when it is called. On this branch no member route calls it, so
    GET /api/career/resume-draft still returns an expired draft until the sweep runs.
  - sweep_stale_drafts(): removes every expired draft in one pass. career/draft_sweep.py runs it. The Render cron that
    would run that job is declared in render.yaml but not created, so no scheduled deletion happens yet. Do not describe
    the 30-day rule as active until a member route calls live_draft() or the cron is created and reviewed.
"""
from datetime import datetime, timedelta, timezone

from sqlalchemy.orm import Session

from models import ResumeIngestionDraft

DRAFT_RETENTION = timedelta(days=30)

# The one response for an interview that has expired, was discarded, or never existed: HTTP 409, nothing sent to the AI,
# nothing saved to the Career Profile. The member starts the interview again from their resume.
DRAFT_GONE_MESSAGE = "This interview has expired or was discarded. Start again from your resume."


def _utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _expired(draft: ResumeIngestionDraft, now: datetime) -> bool:
    last = _utc(draft.updated_at)
    # A draft with no recorded last activity is treated as expired: nothing proves it is recent.
    return last is None or now - last >= DRAFT_RETENTION


def live_draft(db: Session, career_profile_id: int, now: datetime | None = None) -> ResumeIngestionDraft | None:
    """The profile's draft if it is still within retention. An expired draft is deleted here and None is returned."""
    now = now or datetime.now(timezone.utc)
    draft = db.query(ResumeIngestionDraft).filter_by(career_profile_id=career_profile_id).one_or_none()
    if draft is None:
        return None
    if _expired(draft, now):
        db.delete(draft)
        db.commit()
        return None
    return draft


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
