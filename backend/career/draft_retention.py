"""Interview-draft lifetime (founder direction, 2026-12-22, #503).

A resume-interview draft is kept until the member discards it (DELETE /api/career/resume-draft) or completes the save
(POST /api/career/resume-save), which clears it. Nothing removes a draft because it is old, and nothing removes a draft
because its timestamp is missing. The former 30-day automatic deletion, on read and in a scheduled sweep, is removed.

"Last activity" is ResumeIngestionDraft.updated_at, which the database sets on every write to the draft. Reads do not
extend it.
"""
from sqlalchemy.orm import Session

from models import ResumeIngestionDraft

# The one response for an interview that was discarded, completed, or never existed: HTTP 409, nothing sent to the AI,
# nothing saved to the Career Profile. The member starts the interview again from their resume.
DRAFT_GONE_MESSAGE = "This interview was discarded or already saved, so it is no longer available. Start again from your resume."


def live_draft(db: Session, career_profile_id: int, *, for_update: bool = False) -> ResumeIngestionDraft | None:
    """The profile's draft, or None if there is none. Nothing is deleted here, whatever the draft's age.

    for_update=True locks the draft row until the transaction ends (PostgreSQL; SQLite ignores the lock) and re-reads it,
    so a check made under the lock sees the latest committed state, not what this session loaded earlier.
    """
    query = db.query(ResumeIngestionDraft).filter_by(career_profile_id=career_profile_id)
    if for_update:
        query = query.with_for_update().populate_existing()
    return query.one_or_none()
