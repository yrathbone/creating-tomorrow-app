"""The state token that ties a resume-interview round to the interview the page is showing (PR #74, S4 and S7b).

A token is a SHA-256 fingerprint of the saved interview state: roles, education, certifications, categories, round number,
the pending question batch, the suggested facts, the analysis summary and the server-owned revision. The Career Profile ID
is mixed in, so a token from one member is worthless for another. Nothing is stored: the token is recomputed from the saved
row every time.

Why not a timestamp? updated_at has one-second resolution on some databases, so two writes in the same second look the
same. Why not content alone? An identical replacement has identical content (S5). The revision is a random value that the
server replaces on every start, replacement and successful round, even when the content is the same (migration 0021).
Reads and failed rounds do not replace it, so a page's token stays valid until the interview really changes.

A token issued before the revision existed never matches, so a stale page is refused and must re-read the interview.

The token is not a secret and it is not an access control. Authorization is still the member's sign-in and the
profile lookup. The token only answers "is this page showing the interview that is saved now?"
"""
import hashlib
import hmac
import json

from sqlalchemy.orm import Session

from models import ResumeIngestionDraft

# The 409 body the page checks for. Member-facing text lives in INTERVIEW_CHANGED_MESSAGE only.
INTERVIEW_CHANGED_CODE = "interview_changed"
INTERVIEW_CHANGED_MESSAGE = (
    "This interview was changed in another tab or on another device, so your answers were not sent. "
    "Copy anything you want to keep before you check for the latest interview."
)


def interview_state_token(career_profile_id: int, draft: ResumeIngestionDraft) -> str:
    state = {
        "profile": career_profile_id,
        "analysis_summary": draft.analysis_summary,
        "roles": draft.roles or [],
        "education": draft.education or [],
        "certifications": draft.certifications or [],
        "categories": draft.categories or [],
        "round_number": draft.round_number,
        "pending_questions": draft.pending_questions or [],
        "discovered_facts": draft.discovered_facts or [],
        "revision": draft.revision,
    }
    canonical = json.dumps(state, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def pending_state_token(db: Session, career_profile_id: int, draft: ResumeIngestionDraft) -> str:
    """The token of the interview that the open transaction is about to commit (#534).

    Call this while the caller holds the draft's row lock, after every field and the revision are set, and before db.commit().
    It flushes the pending write and reloads the row inside the same transaction, so the token comes from the values the commit
    will store. The caller then commits and returns this token. A token read after the commit would instead come from whatever
    the database holds by then, which another tab may already have replaced.
    """
    db.flush()
    db.refresh(draft)
    return interview_state_token(career_profile_id, draft)


def token_matches(career_profile_id: int, draft: ResumeIngestionDraft, presented: object) -> bool:
    """True only for the token of the interview as it is saved right now. A missing or malformed token never matches."""
    if not isinstance(presented, str) or not presented:
        return False
    # Compare bytes: hmac.compare_digest raises TypeError on non-ASCII text, and a crafted token must be refused, not a 500.
    return hmac.compare_digest(presented.encode("utf-8"), interview_state_token(career_profile_id, draft).encode("ascii"))
