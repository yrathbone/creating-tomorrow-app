"""Interview-draft retention, two-phase lifecycle (review-branch prototype, 2026-12-03). Option 1 of the options handoff.
Synthetic tests only. Nothing here is scheduled: no cron is declared, and career/draft_sweep.py runs only by hand.

"Last activity" is ResumeIngestionDraft.updated_at. The database sets it on insert and SQLAlchemy sets it on each UPDATE,
so reassigning a field moves it. Reads do not. Marking a draft never moves it (see _mark_expired).

Lifecycle:
  1. Expiry. A draft with no change for DRAFT_RETENTION is MARKED: expired_at is set and the member no longer sees it.
     Its content is kept, so the mark can be undone for PURGE_GRACE. Marking happens on access (check_draft) or in
     sweep phase 1. A draft with no recorded last change is marked without the notice.
  2. Notice. While notice_pending is true, GET /api/career/resume-draft answers {"expired": true}. The frontend
     acknowledges it with POST /api/career/resume-draft/expiry-ack after showing it. A lost response is therefore shown
     again on the next load. Duplicate GETs may each show the notice; the text is the same.
  3. Purge. Sweep phase 2 deletes a marked draft once PURGE_GRACE has passed since it was marked. Phase 1 and phase 2
     run in one call, but phase 2 never deletes a draft that phase 1 marked in that same call.
  Writing or discarding routes (live_draft) treat a marked draft as no draft and delete it, which keeps the rule of
  one draft per profile. Their outcome for the member is unchanged from PR 225 except that the row is removed at once.
"""
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, update
from sqlalchemy.orm import Session

from models import ResumeIngestionDraft

DRAFT_RETENTION = timedelta(days=30)
PURGE_GRACE = timedelta(days=7)


def _utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _expired(draft: ResumeIngestionDraft, now: datetime) -> bool:
    last = _utc(draft.updated_at)
    # A draft with no recorded last activity is treated as expired: nothing proves it is recent.
    return last is None or now - last >= DRAFT_RETENTION


def _mark_expired(db: Session, draft: ResumeIngestionDraft, now: datetime, commit: bool = True) -> tuple[bool, bool]:
    """Mark an expired draft and keep it. Returns (marked_by_this_call, notice_pending).

    The write is compare-and-set: it applies only if the row still has the updated_at we read and is not yet marked. A
    member's save that lands after our read changes updated_at, so the mark does not apply and the fresh draft survives.
    The notice is pending only if the draft had a recorded last change. updated_at is written back to itself, so marking
    never moves the last-change clock."""
    had_last_change = draft.updated_at is not None
    result = db.execute(
        update(ResumeIngestionDraft)
        .where(
            ResumeIngestionDraft.id == draft.id,
            ResumeIngestionDraft.expired_at.is_(None),
            ResumeIngestionDraft.updated_at == draft.updated_at,
        )
        .values(expired_at=now, notice_pending=had_last_change, updated_at=ResumeIngestionDraft.updated_at)
        .execution_options(synchronize_session=False)
    )
    if commit:
        db.commit()
    marked = result.rowcount == 1
    return marked, marked and had_last_change


def check_draft(db: Session, career_profile_id: int, now: datetime | None = None) -> tuple[ResumeIngestionDraft | None, bool]:
    """(live draft, notice_pending). Used by GET /resume-draft. A marked draft is never returned as live. The notice stays
    true until acknowledge_notice() runs, so the answer repeats on every load until the member has seen it."""
    now = now or datetime.now(timezone.utc)
    draft = db.query(ResumeIngestionDraft).filter_by(career_profile_id=career_profile_id).one_or_none()
    if draft is None:
        return None, False
    if draft.expired_at is not None:
        return None, bool(draft.notice_pending)
    if _expired(draft, now):
        marked, notice = _mark_expired(db, draft, now)
        if marked:
            return None, notice
        # Another request marked it, or a save landed after our read. Answer from the row as it is now.
        db.refresh(draft)
        if draft.expired_at is not None:
            return None, bool(draft.notice_pending)
        return (None, False) if _expired(draft, now) else (draft, False)
    return draft, False


def live_draft(db: Session, career_profile_id: int, now: datetime | None = None) -> ResumeIngestionDraft | None:
    """The profile's draft for a route that writes or discards it. An expired or marked draft is deleted here, so a new
    draft can take its place, and None is returned. The delete is by id, so a row the sweep already removed is not an error."""
    now = now or datetime.now(timezone.utc)
    draft = db.query(ResumeIngestionDraft).filter_by(career_profile_id=career_profile_id).one_or_none()
    if draft is None:
        return None
    if draft.expired_at is not None or _expired(draft, now):
        db.execute(delete(ResumeIngestionDraft).where(ResumeIngestionDraft.id == draft.id).execution_options(synchronize_session=False))
        db.commit()
        return None
    return draft


def acknowledge_notice(db: Session, career_profile_id: int) -> None:
    """The member has seen the expiry notice. Idempotent. Clears only the flag; updated_at is kept as it was."""
    db.execute(
        update(ResumeIngestionDraft)
        .where(ResumeIngestionDraft.career_profile_id == career_profile_id, ResumeIngestionDraft.notice_pending.is_(True))
        .values(notice_pending=False, updated_at=ResumeIngestionDraft.updated_at)
    )
    db.commit()


def sweep_stale_drafts(db: Session, now: datetime | None = None) -> dict:
    """Run both phases once. Phase 1 marks every draft past DRAFT_RETENTION that is not yet marked. Phase 2 deletes every
    marked draft whose mark is at least PURGE_GRACE old. A draft marked by this call is not purged by it.
    Returns {"marked": n, "purged": n}. Compares in Python so SQLite and PostgreSQL agree."""
    now = now or datetime.now(timezone.utc)
    marked = 0
    purged = 0
    for draft in db.query(ResumeIngestionDraft).all():
        if draft.expired_at is None:
            if _expired(draft, now):
                done, _ = _mark_expired(db, draft, now, commit=False)
                marked += 1 if done else 0
        elif _utc(draft.expired_at) <= now - PURGE_GRACE:
            # Delete by id: a row a member's save or discard removed meanwhile matches nothing and is not an error.
            result = db.execute(
                delete(ResumeIngestionDraft).where(ResumeIngestionDraft.id == draft.id).execution_options(synchronize_session=False)
            )
            purged += result.rowcount
    if marked or purged:
        db.commit()
    return {"marked": marked, "purged": purged}
