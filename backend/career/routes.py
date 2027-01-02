"""
/api/career/* endpoints - Account and Career Profile/Manual-CRUD phases
(docs/CAREER_PROFILE_ARCHITECTURE_AUDIT.md Decision 4's locked sequence).

Every route here follows Deliverable E's ownership rule: the acting user
is derived exclusively from the verified Cognito token
(Depends(get_current_user)) - never from a path parameter, query string,
or request body. get_career_profile_or_404() is the one place that looks
up "whose Career Profile is this," so no route hand-rolls its own
ownership filter.

Consent gating follows Deliverable F: consent_given_at and the
CareerProfile row are both set together, only by an explicit POST to
/consent - no Career Profile data can exist before that, since there's no
CareerProfile row yet for a child row to attach to.
"""
import base64
import hashlib
import json
import logging
import re
from urllib.parse import urlsplit
from contextlib import contextmanager
from datetime import date, datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, StrictInt
from sqlalchemy import inspect
from sqlalchemy.exc import IntegrityError, OperationalError, ProgrammingError
from sqlalchemy.orm import Session, undefer

from auth import erasure
from auth.dependencies import get_current_user, get_verified_claims
from career.ingestion import IngestionError, discover, ElevateError, start_resume_review
from career.job_match import JobMatchError, build_general_resume, compare_to_job
from career.job_fit import compute_job_fit
from career.linkedin_build import LinkedInBuildError, build_linkedin_draft
from career.linkedin_compare import compare_roles, compare_skills
from career.resume_quality import candidate_answers_text, denials_from_history
from career import answer_drafts
from career import credential_guard
from career import service_records
from career import suggestions
from career.term_pipeline import build_checked_resume, check_general_resume, keyword_check_with_plan, suggest_skill_keywords, tidy_candidates
from career.skill_scan import SkillScanError, start_skill_scan
from career.draft_retention import DRAFT_GONE_MESSAGE, live_draft
from career.draft_state import INTERVIEW_CHANGED_CODE, INTERVIEW_CHANGED_MESSAGE, interview_state_token, pending_state_token, token_matches
from career.operation_receipts import (
    CODE_LAYOUT_CHANGED, ROUTE_LAYOUT_SET, ROUTE_SKILL_CREATE, CodedRefusal, add_receipt, check_same_request, find_receipt,
    parse_operation_key, payload_digest, resolve_after_conflict,
)
from db import get_db_session, release_db_connection
import pdf_intake
from extractor import extract_text_async
from models import Application, ApplicationInterview, CareerOperationReceipt, CareerProfile, Certification, Education, Experience, Language, MilitaryService, Opportunity, OpportunityDocument, ResumeAnswerDraft, ResumeIngestionDraft, ResumeVersion, ScanHistory, Skill, User, VolunteerService, new_interview_revision
from limits import BoundedDict, BoundedDictList, BoundedList, Long, Medium, Short, Tiny
from errors import internal_error
from ai_status import ai_failure
import abuse_guard
from abuse_guard import user_ai_guard
from career import question_speech
from career.question_speech import SpeechError, synthesize_speech
from download_names import attachment_headers
from profile_copy import build_profile_copy_bytes
from resume_builder import build_match_recap_bytes, build_resume_bytes

router = APIRouter()

logger = logging.getLogger(__name__)

_MISSING_SCHEMA_HINTS = ("no such table", "no such column", "does not exist", "undefinedtable", "undefinedcolumn")


@contextmanager
def schema_upgrade_guard(db: Session, what: str, migration: str = "0008"):
    """Migrations 0008 (languages table, display_name/contact_line) and 0009 (preferred resume layout)
    are applied by hand (`alembic upgrade head`). Until then these features must say so plainly instead of
    failing mysteriously or pretending to work: a missing table/column becomes a logged
    503 naming what is not upgraded. Any other database error is re-raised untouched."""
    try:
        yield
    except (OperationalError, ProgrammingError) as e:
        db.rollback()
        if any(h in str(e).lower() for h in _MISSING_SCHEMA_HINTS):
            logger.error("Database schema not upgraded for %s (run `alembic upgrade head`): %s", what, e.__class__.__name__)
            raise HTTPException(
                status_code=503,
                detail=f"{what} are not available yet: the database upgrade has not been applied.",
            ) from e
        raise

MAX_UPLOAD_BYTES = 5 * 1024 * 1024  # 5 MB - matches main.py's existing resume-upload limit
MAX_PDF_UPLOAD_BYTES = 20 * 1024 * 1024  # a LinkedIn page printed to PDF is pictures of pages, so it is large


def get_career_profile_or_404(db: Session, current_user: User) -> CareerProfile:
    profile = db.query(CareerProfile).filter_by(user_id=current_user.id).one_or_none()
    if profile is None:
        raise HTTPException(
            status_code=404,
            detail="You don’t have a Career Profile yet. To give your consent and create one, sign in and select “I understand — create my Career Profile.”",
        )
    return profile


def require_profile(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
) -> CareerProfile:
    """Dependency for every route that sends text to the AI service: the person must have consented (consent creates the
    Career Profile, see give_consent) BEFORE anything is read or sent. It runs ahead of the route body, so a refused request
    never reaches the AI. Handlers still look the profile up themselves after the slow AI call, because the session is
    released while waiting (release_db_connection)."""
    return get_career_profile_or_404(db, current_user)


# Order matters: the per-account rate limit first (an unconsented account still counts toward it), then consent.
AI_ROUTE_GUARDS = [Depends(user_ai_guard), Depends(require_profile)]


@router.get("/me")
async def career_me(current_user: User = Depends(get_current_user)):
    return {
        "id": current_user.id,
        "email": current_user.email,
        "consent_given": current_user.consent_given_at is not None,
    }


@router.post("/consent")
async def give_consent(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    if current_user.consent_given_at is None:
        current_user.consent_given_at = datetime.now(timezone.utc)
        db.add(current_user)

    profile = db.query(CareerProfile).filter_by(user_id=current_user.id).one_or_none()
    if profile is None:
        profile = CareerProfile(user_id=current_user.id)
        db.add(profile)

    db.commit()
    db.refresh(profile)
    return {"consent_given": True, "career_profile_id": profile.id}


class ExperienceIn(BaseModel):
    title: Short
    organization: Short
    location: Short | None = None
    start_date: Tiny | None = None
    end_date: Tiny | None = None
    description: Long | None = None
    # A role can be saved as needing confirmation (incomplete or disputed) with its title or organization still blank.
    needs_confirmation: bool = False
    confirmation_reason: Literal["incomplete", "disputed", "dates_uncertain"] | None = None


ROLE_CHECK_RETRY = "We couldn’t check which roles still need confirmation right now. Please try again in a moment."


def _is_missing_schema(e: Exception) -> bool:
    """True only when the database itself reports a missing table or column. Checked against the driver's own message, so text a
    member typed and echoed in the statement can never make a failure look like a missing migration."""
    return any(h in str(getattr(e, "orig", None) or e).lower() for h in _MISSING_SCHEMA_HINTS)


def _unknown_state(db: Session, e: Exception, message: str) -> HTTPException:
    """A database failure that is not a verified missing table or column (a dropped connection, a timeout, a lock, a programming error).
    Nothing is guessed from it: the caller raises the returned 503 and the member is asked to try again. Logs the error class only."""
    db.rollback()
    logger.error("Database check could not be completed (%s); the request was refused", e.__class__.__name__)
    return HTTPException(status_code=503, detail=message)


def _confirmation_ready(db: Session) -> bool:
    """True once migration 0017 is applied. Asked of the database itself, so no route reads or writes a missing column.
    False only when the database verifies that both columns are missing. Any other failure raises a retry-safe 503: an unknown state
    is never taken for 'not applied', which would show an unconfirmed role as confirmed or send it to the AI."""
    try:
        columns = {c["name"] for c in inspect(db.connection()).get_columns("experiences")}
    except (OperationalError, ProgrammingError) as e:
        if _is_missing_schema(e):
            db.rollback()
            return False
        raise _unknown_state(db, e, ROLE_CHECK_RETRY) from e
    present = {"needs_confirmation", "confirmation_reason"} & columns
    if not present:
        return False
    if present != {"needs_confirmation", "confirmation_reason"}:
        logger.error("Role confirmation columns are only partly present; the request was refused")
        raise HTTPException(status_code=503, detail=ROLE_CHECK_RETRY)
    return True


def _flagged_role_ids(db: Session, profile: CareerProfile) -> set[int]:
    """Ids of this profile's roles that still need confirmation. Empty only when migration 0017 is verified missing, so nothing is hidden
    by mistake. A failed read raises a retry-safe 503 instead of an empty set, which would show every unconfirmed role as confirmed."""
    if not _confirmation_ready(db):
        return set()
    try:
        rows = db.query(Experience.id).filter_by(career_profile_id=profile.id, needs_confirmation=True).all()
    except (OperationalError, ProgrammingError) as e:
        raise _unknown_state(db, e, ROLE_CHECK_RETRY) from e
    return {r[0] for r in rows}


def _check_role_fields(req: ExperienceIn, ready: bool) -> tuple[str, str, str | None]:
    """Returns (title, organization, reason). Only a role that needs confirmation may leave title or organization blank.
    Nothing is filled in for the member: a blank stays blank until they add it or confirm the role."""
    title, organization = req.title.strip(), req.organization.strip()
    if req.needs_confirmation:
        if not ready:
            raise HTTPException(status_code=503, detail="A role can’t be marked as needing confirmation until the database upgrade is applied.")
        if req.confirmation_reason is None:
            raise HTTPException(status_code=400, detail="Choose why this role needs confirmation.")
        return title, organization, req.confirmation_reason
    if not title or not organization:
        raise HTTPException(status_code=400, detail="Title and organization are both required.")
    return title, organization, None


def _experience_to_dict(e: Experience, ready: bool = False) -> dict:
    flagged = bool(e.needs_confirmation) if ready else False
    return {
        "id": e.id,
        "title": e.title,
        "organization": e.organization,
        "location": e.location,
        "start_date": e.start_date,
        "end_date": e.end_date,
        "description": e.description,
        "verified": e.verified,
        "needs_confirmation": flagged,
        "confirmation_reason": (e.confirmation_reason if flagged else None),
        "created_at": e.created_at.isoformat() if e.created_at else None,
    }


@router.post("/experiences")
async def create_experience(
    req: ExperienceIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    ready = _confirmation_ready(db)
    title, organization, reason = _check_role_fields(req, ready)

    profile = get_career_profile_or_404(db, current_user)
    experience = Experience(
        career_profile_id=profile.id,
        title=title,
        organization=organization,
        location=(req.location or "").strip() or None,
        start_date=(req.start_date or "").strip() or None,
        end_date=(req.end_date or "").strip() or None,
        description=(req.description or "").strip() or None,
    )
    if ready:
        experience.needs_confirmation = bool(req.needs_confirmation)
        experience.confirmation_reason = reason
    db.add(experience)
    db.commit()
    db.refresh(experience)
    return _experience_to_dict(experience, ready)


@router.get("/experiences")
async def list_experiences(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    ready = _confirmation_ready(db)
    experiences = (
        db.query(Experience)
        .filter_by(career_profile_id=profile.id)
        .order_by(Experience.created_at.desc())
        .all()
    )
    return [_experience_to_dict(e, ready) for e in experiences]


def _get_experience_or_404(db: Session, profile: CareerProfile, experience_id: int) -> Experience:
    experience = (
        db.query(Experience)
        .filter_by(id=experience_id, career_profile_id=profile.id)
        .one_or_none()
    )
    if experience is None:
        raise HTTPException(status_code=404, detail="Role not found.")
    return experience


@router.put("/experiences/{experience_id}")
async def update_experience(
    experience_id: int,
    req: ExperienceIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    ready = _confirmation_ready(db)
    title, organization, reason = _check_role_fields(req, ready)

    profile = get_career_profile_or_404(db, current_user)
    experience = _get_experience_or_404(db, profile, experience_id)
    experience.title = title
    experience.organization = organization
    experience.location = (req.location or "").strip() or None
    experience.start_date = (req.start_date or "").strip() or None
    experience.end_date = (req.end_date or "").strip() or None
    experience.description = (req.description or "").strip() or None
    if ready:
        # Flagging again, changing the reason, or resolving (needs_confirmation false, with title and organization) are all plain saves.
        experience.needs_confirmation = bool(req.needs_confirmation)
        experience.confirmation_reason = reason
    db.commit()
    db.refresh(experience)
    return _experience_to_dict(experience, ready)


@router.delete("/experiences/{experience_id}")
async def delete_experience(
    experience_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    experience = _get_experience_or_404(db, profile, experience_id)
    db.delete(experience)
    db.commit()
    return {"deleted": True}


class EducationIn(BaseModel):
    institution: Short
    degree: Short | None = None
    field_of_study: Short | None = None
    graduation_date: Tiny | None = None


def _education_to_dict(e: Education) -> dict:
    return {
        "id": e.id,
        "institution": e.institution,
        "degree": e.degree,
        "field_of_study": e.field_of_study,
        "graduation_date": e.graduation_date,
        "created_at": e.created_at.isoformat() if e.created_at else None,
    }


@router.post("/education")
async def create_education(
    req: EducationIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    if not req.institution.strip():
        raise HTTPException(status_code=400, detail="Institution is required.")

    profile = get_career_profile_or_404(db, current_user)
    entry = Education(
        career_profile_id=profile.id,
        institution=req.institution.strip(),
        degree=(req.degree or "").strip() or None,
        field_of_study=(req.field_of_study or "").strip() or None,
        graduation_date=(req.graduation_date or "").strip() or None,
    )
    db.add(entry)
    db.commit()
    db.refresh(entry)
    return _education_to_dict(entry)


@router.get("/education")
async def list_education(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entries = (
        db.query(Education)
        .filter_by(career_profile_id=profile.id)
        .order_by(Education.created_at.desc())
        .all()
    )
    return [_education_to_dict(e) for e in entries]


def _get_education_or_404(db: Session, profile: CareerProfile, education_id: int) -> Education:
    entry = (
        db.query(Education)
        .filter_by(id=education_id, career_profile_id=profile.id)
        .one_or_none()
    )
    if entry is None:
        raise HTTPException(status_code=404, detail="Education entry not found.")
    return entry


@router.put("/education/{education_id}")
async def update_education(
    education_id: int,
    req: EducationIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = _get_education_or_404(db, profile, education_id)
    entry.institution = req.institution.strip()
    entry.degree = (req.degree or "").strip() or None
    entry.field_of_study = (req.field_of_study or "").strip() or None
    entry.graduation_date = (req.graduation_date or "").strip() or None
    db.commit()
    db.refresh(entry)
    return _education_to_dict(entry)


@router.delete("/education/{education_id}")
async def delete_education(
    education_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = _get_education_or_404(db, profile, education_id)
    db.delete(entry)
    db.commit()
    return {"deleted": True}


class CertificationIn(BaseModel):
    name: Short
    issuer: Short | None = None
    date: Tiny | None = None


def _certification_to_dict(c: Certification) -> dict:
    return {
        "id": c.id,
        "name": c.name,
        "issuer": c.issuer,
        "date": c.date,
        "created_at": c.created_at.isoformat() if c.created_at else None,
    }


@router.post("/certifications")
async def create_certification(
    req: CertificationIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    if not req.name.strip():
        raise HTTPException(status_code=400, detail="Certification name is required.")

    profile = get_career_profile_or_404(db, current_user)
    entry = Certification(
        career_profile_id=profile.id,
        name=req.name.strip(),
        issuer=(req.issuer or "").strip() or None,
        date=(req.date or "").strip() or None,
    )
    db.add(entry)
    db.commit()
    db.refresh(entry)
    return _certification_to_dict(entry)


@router.get("/certifications")
async def list_certifications(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entries = (
        db.query(Certification)
        .filter_by(career_profile_id=profile.id)
        .order_by(Certification.created_at.desc())
        .all()
    )
    return [_certification_to_dict(c) for c in entries]


def _get_certification_or_404(db: Session, profile: CareerProfile, certification_id: int) -> Certification:
    entry = (
        db.query(Certification)
        .filter_by(id=certification_id, career_profile_id=profile.id)
        .one_or_none()
    )
    if entry is None:
        raise HTTPException(status_code=404, detail="Certification not found.")
    return entry


@router.put("/certifications/{certification_id}")
async def update_certification(
    certification_id: int,
    req: CertificationIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = _get_certification_or_404(db, profile, certification_id)
    entry.name = req.name.strip()
    entry.issuer = (req.issuer or "").strip() or None
    entry.date = (req.date or "").strip() or None
    db.commit()
    db.refresh(entry)
    return _certification_to_dict(entry)


@router.delete("/certifications/{certification_id}")
async def delete_certification(
    certification_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = _get_certification_or_404(db, profile, certification_id)
    db.delete(entry)
    db.commit()
    return {"deleted": True}


# Volunteer service (migration 0018): unpaid work, kept apart from paid roles. It is never converted from a role, never counted as
# employment, and reaches a LinkedIn draft only when the member switches include_in_linkedin on. Each transferable skill must
# quote wording from this record's own duties or achievements, so no skill is added that the record does not support.
VOLUNTEER_MIGRATION = "0018"


class TransferableSkillIn(BaseModel):
    skill: Tiny
    evidence: Medium


class VolunteerIn(BaseModel):
    organization: Short
    role: Short
    start_date: Tiny | None = None
    end_date: Tiny | None = None
    duties: Long | None = None
    achievements: Long | None = None
    transferable_skills: list[TransferableSkillIn] = Field(default_factory=list, max_length=20)
    include_in_linkedin: bool = False


def _squashed(text: str | None) -> str:
    """Case- and whitespace-insensitive form, so a quote still matches when the line breaks or capitals differ."""
    return " ".join((text or "").split()).casefold()


def _quoted_transferable_skills(items: list[TransferableSkillIn], duties: str | None, achievements: str | None) -> list[dict]:
    """Shared by volunteer and military records: every skill must quote wording from the same record's duties or achievements."""
    sources = [_squashed(duties), _squashed(achievements)]
    skills = []
    for item in items:
        name = item.skill.strip()
        evidence = item.evidence.strip()
        if not name or not evidence:
            raise HTTPException(status_code=400, detail="Each transferable skill needs a name and the words from its duties or achievements that show it.")
        if not any(_squashed(evidence) in source for source in sources):
            raise HTTPException(
                status_code=400,
                detail=f"The evidence for “{name}” has to be words from this record’s duties or achievements. Copy those words in, or remove the skill.",
            )
        skills.append({"skill": name, "evidence": evidence})
    return skills


def _validated_volunteer_fields(req: VolunteerIn) -> dict:
    organization = req.organization.strip()
    role = req.role.strip()
    if not organization or not role:
        raise HTTPException(status_code=400, detail="An organization and a role are needed for a volunteer record.")
    duties = (req.duties or "").strip() or None
    achievements = (req.achievements or "").strip() or None
    skills = _quoted_transferable_skills(req.transferable_skills, duties, achievements)
    return {
        "organization": organization,
        "role": role,
        "start_date": (req.start_date or "").strip() or None,
        "end_date": (req.end_date or "").strip() or None,
        "duties": duties,
        "achievements": achievements,
        "transferable_skills": skills,
        "include_in_linkedin": bool(req.include_in_linkedin),
    }


def _volunteer_to_dict(v: VolunteerService) -> dict:
    return {
        "id": v.id,
        "organization": v.organization,
        "role": v.role,
        "start_date": v.start_date,
        "end_date": v.end_date,
        "duties": v.duties,
        "achievements": v.achievements,
        "transferable_skills": list(v.transferable_skills or []),
        "include_in_linkedin": bool(v.include_in_linkedin),
        "created_at": v.created_at.isoformat() if v.created_at else None,
    }


def _get_volunteer_or_404(db: Session, profile: CareerProfile, volunteer_id: int) -> VolunteerService:
    entry = db.query(VolunteerService).filter_by(id=volunteer_id, career_profile_id=profile.id).one_or_none()
    if entry is None:
        raise HTTPException(status_code=404, detail="Volunteer record not found.")
    return entry


@router.post("/volunteer-services")
async def create_volunteer_service(
    req: VolunteerIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    fields = _validated_volunteer_fields(req)
    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Volunteer service records", VOLUNTEER_MIGRATION):
        entry = VolunteerService(career_profile_id=profile.id, **fields)
        db.add(entry)
        db.commit()
        db.refresh(entry)
        return _volunteer_to_dict(entry)


@router.get("/volunteer-services")
async def list_volunteer_services(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Volunteer service records", VOLUNTEER_MIGRATION):
        entries = (
            db.query(VolunteerService)
            .filter_by(career_profile_id=profile.id)
            .order_by(VolunteerService.created_at.desc(), VolunteerService.id.desc())
            .all()
        )
        return [_volunteer_to_dict(v) for v in entries]


@router.put("/volunteer-services/{volunteer_id}")
async def update_volunteer_service(
    volunteer_id: int,
    req: VolunteerIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    fields = _validated_volunteer_fields(req)
    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Volunteer service records", VOLUNTEER_MIGRATION):
        entry = _get_volunteer_or_404(db, profile, volunteer_id)
        for key, value in fields.items():
            setattr(entry, key, value)
        db.commit()
        db.refresh(entry)
        return _volunteer_to_dict(entry)


@router.delete("/volunteer-services/{volunteer_id}")
async def delete_volunteer_service(
    volunteer_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Volunteer service records", VOLUNTEER_MIGRATION):
        entry = _get_volunteer_or_404(db, profile, volunteer_id)
        db.delete(entry)
        db.commit()
        return {"deleted": True}


# Military service (migration 0019, #407 / #400 item 5b): an optional section, separate from paid roles and from volunteer service.
# It is never converted from a role or a volunteer record, never counted as employment, and has no rank field. Dates are optional
# text the member types, never inferred. It reaches a LinkedIn draft only when the member switches include_in_linkedin on, and each
# transferable skill must quote wording from this record's own duties or achievements.
MILITARY_MIGRATION = "0019"


class MilitaryIn(BaseModel):
    organization: Short
    role: Short
    start_date: Tiny | None = None
    end_date: Tiny | None = None
    duties: Long | None = None
    achievements: Long | None = None
    transferable_skills: list[TransferableSkillIn] = Field(default_factory=list, max_length=20)
    include_in_linkedin: bool = False


def _validated_military_fields(req: MilitaryIn) -> dict:
    organization = req.organization.strip()
    role = req.role.strip()
    if not organization or not role:
        raise HTTPException(status_code=400, detail="An organization and a role are needed for a military service record.")
    duties = (req.duties or "").strip() or None
    achievements = (req.achievements or "").strip() or None
    skills = _quoted_transferable_skills(req.transferable_skills, duties, achievements)
    return {
        "organization": organization,
        "role": role,
        "start_date": (req.start_date or "").strip() or None,
        "end_date": (req.end_date or "").strip() or None,
        "duties": duties,
        "achievements": achievements,
        "transferable_skills": skills,
        "include_in_linkedin": bool(req.include_in_linkedin),
    }


def _military_to_dict(m: MilitaryService) -> dict:
    return {
        "id": m.id,
        "organization": m.organization,
        "role": m.role,
        "start_date": m.start_date,
        "end_date": m.end_date,
        "duties": m.duties,
        "achievements": m.achievements,
        "transferable_skills": list(m.transferable_skills or []),
        "include_in_linkedin": bool(m.include_in_linkedin),
        "created_at": m.created_at.isoformat() if m.created_at else None,
    }


def _get_military_or_404(db: Session, profile: CareerProfile, military_id: int) -> MilitaryService:
    entry = db.query(MilitaryService).filter_by(id=military_id, career_profile_id=profile.id).one_or_none()
    if entry is None:
        raise HTTPException(status_code=404, detail="Military service record not found.")
    return entry


@router.post("/military-services")
async def create_military_service(
    req: MilitaryIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    fields = _validated_military_fields(req)
    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Military service records", MILITARY_MIGRATION):
        entry = MilitaryService(career_profile_id=profile.id, **fields)
        db.add(entry)
        db.commit()
        db.refresh(entry)
        return _military_to_dict(entry)


@router.get("/military-services")
async def list_military_services(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Military service records", MILITARY_MIGRATION):
        entries = (
            db.query(MilitaryService)
            .filter_by(career_profile_id=profile.id)
            .order_by(MilitaryService.created_at.desc(), MilitaryService.id.desc())
            .all()
        )
        return [_military_to_dict(m) for m in entries]


@router.put("/military-services/{military_id}")
async def update_military_service(
    military_id: int,
    req: MilitaryIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    fields = _validated_military_fields(req)
    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Military service records", MILITARY_MIGRATION):
        entry = _get_military_or_404(db, profile, military_id)
        for key, value in fields.items():
            setattr(entry, key, value)
        db.commit()
        db.refresh(entry)
        return _military_to_dict(entry)


@router.delete("/military-services/{military_id}")
async def delete_military_service(
    military_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Military service records", MILITARY_MIGRATION):
        entry = _get_military_or_404(db, profile, military_id)
        db.delete(entry)
        db.commit()
        return {"deleted": True}


class SkillIn(BaseModel):
    name: Short
    source_text: Medium | None = None
    experience_id: int | None = None


def _skill_to_dict(s: Skill) -> dict:
    return {
        "id": s.id,
        "name": s.name,
        "source_text": s.source_text,
        "experience_id": s.experience_id,
        "created_at": s.created_at.isoformat() if s.created_at else None,
    }


def _validate_skill_experience_id(db: Session, profile: CareerProfile, experience_id: int | None) -> int | None:
    """None is always valid (a flat, not-tied-to-a-role skill). A provided
    id must actually belong to this profile - never trust a client-
    supplied id without checking ownership, same rule as everywhere else."""
    if experience_id is None:
        return None
    exists = (
        db.query(Experience)
        .filter_by(id=experience_id, career_profile_id=profile.id)
        .one_or_none()
    )
    if exists is None:
        raise HTTPException(status_code=400, detail="That role no longer exists.")
    return experience_id


def _skill_replay(db: Session, profile: CareerProfile, receipt: CareerOperationReceipt) -> dict:
    """The outcome recorded for a key whose skill save already committed. Nothing is written. If the skill was removed
    since, the answer still says it was saved (no second save), and says it was removed."""
    skill_id = int(receipt.result_ref)
    entry = db.query(Skill).filter_by(id=skill_id, career_profile_id=profile.id).one_or_none()
    if entry is None:
        return {"id": skill_id, "replayed": True, "removed": True}
    return {**_skill_to_dict(entry), "replayed": True}


@router.post("/skills")
async def create_skill(
    req: SkillIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
):
    if not req.name.strip():
        raise HTTPException(status_code=400, detail="Skill name is required.")

    profile = get_career_profile_or_404(db, current_user)
    name = req.name.strip()
    source_text = (req.source_text or "").strip() or None
    op_key = parse_operation_key(idempotency_key)
    if op_key is None:
        # No key: the behavior from before migration 0024, unchanged.
        experience_id = _validate_skill_experience_id(db, profile, req.experience_id)
        entry = Skill(
            career_profile_id=profile.id,
            experience_id=experience_id,
            name=name,
            source_text=source_text,
        )
        db.add(entry)
        db.commit()
        db.refresh(entry)
        return _skill_to_dict(entry)

    owner_id = current_user.id
    try:
        with schema_upgrade_guard(db, "Skill and layout saves", "0024"):
            # The digest covers the request as sent. A valid role id digests the same either way, so receipts stay comparable.
            digest = payload_digest(ROUTE_SKILL_CREATE, {"name": name, "experience_id": req.experience_id, "source_text": source_text})
            # A replay is answered from its receipt before the role is checked again (#582 P2): a role deleted after the first
            # save must not turn that saved skill into a 400. Only a new write is checked against the live profile.
            receipt = find_receipt(db, owner_id, op_key)
            if receipt is not None:
                check_same_request(receipt, ROUTE_SKILL_CREATE, digest)
                return _skill_replay(db, profile, receipt)
            experience_id = _validate_skill_experience_id(db, profile, req.experience_id)
            entry = Skill(career_profile_id=profile.id, experience_id=experience_id, name=name, source_text=source_text)
            try:
                db.add(entry)
                db.flush()  # the id is needed for the receipt
                add_receipt(db, owner_id, op_key, ROUTE_SKILL_CREATE, digest, result_ref=str(entry.id))
                db.commit()
            except IntegrityError:
                # A request with the same key committed first. Nothing from this attempt is kept.
                db.rollback()
                winner = resolve_after_conflict(db, owner_id, op_key, ROUTE_SKILL_CREATE, digest)
                return _skill_replay(db, profile, winner)
            db.refresh(entry)
            return _skill_to_dict(entry)
    except CodedRefusal as refusal:
        db.rollback()
        return refusal.response()


@router.get("/skills")
async def list_skills(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entries = (
        db.query(Skill)
        .filter_by(career_profile_id=profile.id)
        .order_by(Skill.created_at.desc())
        .all()
    )
    return [_skill_to_dict(s) for s in entries]


@router.post("/skills-tidy-suggest", dependencies=AI_ROUTE_GUARDS)
async def suggest_skill_tidy(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    """Read-only: propose short keyword names for saved skills whose names are
    long. Nothing changes until the candidate approves each one in the page,
    which saves through the normal PUT /skills/{id}."""
    profile = get_career_profile_or_404(db, current_user)
    # A skill tied to a role that still needs confirmation is held back before any candidate is built, so its name and sentence
    # never reach the AI. A failed check is refused here with a retry-safe 503, before any provider call.
    flagged = _flagged_role_ids(db, profile)
    entries = [
        s for s in db.query(Skill).filter_by(career_profile_id=profile.id).order_by(Skill.created_at.desc()).all()
        if s.experience_id not in flagged
    ]
    candidates = tidy_candidates([_skill_to_dict(s) for s in entries])
    if not candidates:
        return {"suggestions": []}

    release_db_connection(db)  # don't hold a database connection during the slow AI call
    try:
        keywords = await run_in_threadpool(suggest_skill_keywords, candidates)
    except JobMatchError as e:
        raise ai_failure(e)
    except Exception as e:
        raise internal_error(e)

    suggestions = []
    for s in candidates:
        keyword = keywords.get(s["id"])
        if not keyword or keyword.strip().lower() == s["name"].strip().lower():
            continue
        suggestions.append({
            "id": s["id"],
            "name": s["name"],
            "source_text": s["source_text"],
            "experience_id": s["experience_id"],
            "keyword": keyword,
        })
    return {"suggestions": suggestions}


def _get_skill_or_404(db: Session, profile: CareerProfile, skill_id: int) -> Skill:
    entry = db.query(Skill).filter_by(id=skill_id, career_profile_id=profile.id).one_or_none()
    if entry is None:
        raise HTTPException(status_code=404, detail="Skill not found.")
    return entry


@router.put("/skills/{skill_id}")
async def update_skill(
    skill_id: int,
    req: SkillIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    if not req.name.strip():
        raise HTTPException(status_code=400, detail="Skill name is required.")

    profile = get_career_profile_or_404(db, current_user)
    entry = _get_skill_or_404(db, profile, skill_id)
    entry.name = req.name.strip()
    entry.source_text = (req.source_text or "").strip() or None
    entry.experience_id = _validate_skill_experience_id(db, profile, req.experience_id)
    db.commit()
    db.refresh(entry)
    return _skill_to_dict(entry)


@router.delete("/skills/{skill_id}")
async def delete_skill(
    skill_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = _get_skill_or_404(db, profile, skill_id)
    db.delete(entry)
    db.commit()
    return {"deleted": True}


# --- Resume-driven ingestion: upload -> extract roles -> discovery
# interview (reuses elevate.py's discover() unchanged) -> candidate
# reviews and saves. The AI calls themselves are stateless, same as every
# existing tool's pattern - but the resulting progress (extracted roles,
# Q&A history, the pending question batch, discovered facts) is persisted
# to ResumeIngestionDraft after each step, so a candidate who leaves and
# comes back later - a different day, a different device - doesn't lose
# their place. This is the product's actual point: an ongoing Career
# Profile, not a one-session tool like the other six.

def _draft_to_dict(d: ResumeIngestionDraft) -> dict:
    return {
        "analysis_summary": d.analysis_summary,
        "roles": d.roles,
        "education": d.education,
        "certifications": d.certifications,
        "categories": d.categories,
        "history": d.history,
        "pending_questions": question_speech.mark_speakable(d.pending_questions),
        "discovered_facts": d.discovered_facts,
        "round_number": d.round_number,
        "updated_at": d.updated_at.isoformat() if d.updated_at else None,
    }


@router.get("/resume-draft")
async def get_resume_draft(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    draft = live_draft(db, profile.id)  # the saved interview, whatever its age, until the member discards it
    if draft is None:
        return None
    # The page keeps this token and sends it with its next round (see /resume-discover).
    return {**_draft_to_dict(draft), "state_token": interview_state_token(profile.id, draft)}


class ResumeDiscardRequest(BaseModel):
    # The token from the page's last read, start or successful round. It travels in the body, not the URL, so it stays out of
    # access logs. Missing or stale means the page is showing an older interview than the one saved now.
    state_token: str | None = Field(default=None, max_length=128)


@router.delete("/resume-draft")
async def discard_resume_draft(
    req: ResumeDiscardRequest | None = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    # Locked and read under the lock, so the token is checked against the interview as it is saved now (#505). A page
    # still showing an older interview must not delete a newer one that another tab or device saved.
    draft = live_draft(db, profile.id, for_update=True)
    if draft is None:
        answer_drafts.discard_answers(db, profile.id)  # #658: no interview means no unsent answers either
        db.commit()
        return {"discarded": True}
    if not token_matches(profile.id, draft, req.state_token if req else None):
        db.rollback()  # releases the row lock; the newer interview is kept and nothing is deleted
        return _interview_changed_response()
    answer_drafts.discard_answers(db, profile.id)  # #658: the unsent answers go in the same transaction as the interview
    db.delete(draft)
    db.commit()
    return {"discarded": True}


# --- #658 item 1: unsent answers to the current round, kept at most 24 hours (career/answer_drafts.py) ---

ANSWER_STORAGE_UNAVAILABLE_MESSAGE = (
    "Unsent answers cannot be kept on this server yet, so nothing was saved. "
    "Send your answers or copy them before you leave this page."
)
# #695: the switch is off (CT_UNSENT_ANSWER_STORAGE_ENABLED). Nothing is read or written, and the page is told to keep no text.
ANSWER_STORAGE_OFF_MESSAGE = (
    "Unsent answers are not kept on this server, so nothing was saved. "
    "Send your answers or copy them before you leave this page."
)
ANSWER_WINDOW_CLOSED_MESSAGE = (
    "The time limit for keeping these unsent answers has passed, so they were not saved again. "
    "Copy anything you want to keep, then send your answers, or choose Remove my unsent answers to start again."
)
# #662: a stale write is refused and nothing is written. The page reads the code and the saved state it is sent back.
ANSWERS_STALE_MESSAGES = {
    answer_drafts.ANSWERS_CHANGED: (
        "These unsent answers were changed in another window or on another device, so nothing was saved. "
        "Check the saved answers before you continue."
    ),
    answer_drafts.ANSWERS_REMOVED: (
        "These unsent answers were removed or sent in another window, so nothing was saved. Start again from this page."
    ),
}


class AnswerDraftIn(BaseModel):
    # The token from the page's last read, start or successful round. Missing or stale means the page is out of date.
    state_token: str | None = Field(default=None, max_length=128)
    round_number: int = Field(1, ge=1, le=50)
    answers: dict[str, str] = Field(default_factory=dict)
    # The window the page was given by its last save or read, or null when it has none. No text is stored without it (#661):
    # it stops a page from starting a new window with text it already held after the first window ended (career/answer_drafts.py).
    window_started_at: datetime | None = None
    # The version the page last received from a read or save, or null when it has none (#662). A write is refused, and nothing
    # is written, when the saved state has a different version.
    known_version: str | None = Field(default=None, max_length=128)


@router.get("/resume-answer-draft")
async def get_resume_answer_draft(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    """The member's unsent answers for the saved interview, while they are inside their window. Reading never extends it.
    While storage is off (#695) nothing is read, purged or returned: the reply says so and carries no text."""
    profile = get_career_profile_or_404(db, current_user)
    if not answer_drafts.storage_enabled():
        return {"storage_enabled": False}
    if not answer_drafts.table_present(db):
        return None  # migration 0027 is not applied yet: nothing was kept, so there is nothing to restore
    now = answer_drafts.utc_now()
    answer_drafts.purge_expired(db, now)
    draft = live_draft(db, profile.id)
    if draft is None:
        answer_drafts.discard_answers(db, profile.id)
        db.commit()
        return None
    kept = answer_drafts.read_answers(db, profile.id, draft.revision, now)
    db.commit()
    return kept


@router.put("/resume-answer-draft")
async def save_resume_answer_draft(
    req: AnswerDraftIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    """Keeps the member's unsent answers to the current round. Refused, and nothing is written, when the page's state token is stale.

    A request without window_started_at stores no text: it returns the window with "saved": false, and the page sends the text
    again with it (#661)."""
    profile = get_career_profile_or_404(db, current_user)
    if not answer_drafts.storage_enabled():
        # #695: refused before any row is read or written. The code tells the page to keep no text and send none more.
        return JSONResponse(
            status_code=404,
            content={"detail": ANSWER_STORAGE_OFF_MESSAGE, "code": answer_drafts.STORAGE_OFF_CODE},
        )
    if not answer_drafts.table_present(db):
        raise HTTPException(status_code=503, detail=ANSWER_STORAGE_UNAVAILABLE_MESSAGE)
    draft = live_draft(db, profile.id, for_update=True)
    if draft is None:
        db.rollback()
        raise HTTPException(status_code=409, detail=DRAFT_GONE_MESSAGE)
    if not token_matches(profile.id, draft, req.state_token):
        db.rollback()  # releases the row lock; nothing is written
        return _interview_changed_response()
    if req.round_number != draft.round_number:
        db.rollback()
        return _interview_changed_response()
    allowed_ids = {str(q["id"]) for q in (draft.pending_questions or []) if isinstance(q, dict) and q.get("id") is not None}
    try:
        kept = answer_drafts.check_answers(req.answers, allowed_ids)
        saved = answer_drafts.store_answers(
            db,
            profile.id,
            draft.revision,
            draft.round_number,
            kept,
            req.window_started_at,
            answer_drafts.utc_now(),
            known_version=req.known_version,
        )
    except answer_drafts.AnswerDraftWindowClosed:
        db.commit()  # keeps the deletion of the expired row; nothing new is stored
        raise HTTPException(status_code=410, detail=ANSWER_WINDOW_CLOSED_MESSAGE)
    except answer_drafts.AnswerDraftStale as e:
        body = answer_drafts.stale_body(e)  # read before the rollback; nothing was written
        db.rollback()
        return JSONResponse(status_code=409, content={"detail": ANSWERS_STALE_MESSAGES[e.code], **body})
    except answer_drafts.AnswerDraftInvalid as e:
        db.rollback()
        raise HTTPException(status_code=422, detail=str(e))
    db.commit()
    # Only the window and version are returned. The page already holds its own text, so the answers are not sent back.
    if saved is None:
        return {"saved": False, "window_started_at": None, "expires_at": None, "version": None}
    return {
        "saved": saved["stored"],
        "window_started_at": saved["window_started_at"],
        "expires_at": saved["expires_at"],
        "version": saved["version"],
    }


@router.delete("/resume-answer-draft")
async def discard_resume_answer_draft(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    """The member's own discard of unsent answers. It needs no state token: it can only remove the member's own text."""
    profile = get_career_profile_or_404(db, current_user)
    removed = answer_drafts.discard_answers(db, profile.id)
    db.commit()
    return {"discarded": True, "removed": removed}


def _write_started_interview(db: Session, career_profile_id: int, result: dict) -> str:
    # Locked, so two starts cannot both replace the same draft. A start always replaces the interview with a new revision,
    # even when the result is identical, so every token from the earlier interview stops matching (PR #74, S5).
    draft = live_draft(db, career_profile_id, for_update=True)
    if draft is None:
        draft = ResumeIngestionDraft(career_profile_id=career_profile_id)
        db.add(draft)
    draft.analysis_summary = result.get("analysis_summary")
    draft.roles = result.get("roles") or []
    draft.education = result.get("education") or []
    draft.certifications = result.get("certifications") or []
    draft.categories = result.get("categories") or []
    draft.history = []
    draft.pending_questions = result.get("questions") or []
    draft.discovered_facts = []
    draft.round_number = 1
    draft.revision = new_interview_revision()
    answer_drafts.discard_answers(db, career_profile_id)  # #658: a new interview keeps none of the old unsent answers
    # The token is taken before the commit, from the state this transaction writes (#534). Taking it after the commit could
    # return the token of a replacement that another tab committed in the meantime.
    state_token = pending_state_token(db, career_profile_id, draft)
    db.commit()
    return state_token


def _save_started_interview(db: Session, career_profile_id: int, result: dict) -> str:
    """Saves a started interview as the profile's one draft (#505) and returns the state token of that saved interview (#534).

    Two first starts can both find no draft before either inserts. The unique career_profile_id lets one commit win, and the
    other fails with IntegrityError. That start rolls back and replaces the winner's draft under the lock, so both starts end
    with one draft and the later start is the saved interview, the same outcome as two starts in turn.
    """
    try:
        return _write_started_interview(db, career_profile_id, result)
    except IntegrityError:
        db.rollback()
        return _write_started_interview(db, career_profile_id, result)


@router.post("/resume-start", dependencies=AI_ROUTE_GUARDS)
async def resume_start(
    resume_file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    content = await resume_file.read()
    try:
        pdf_intake.check_upload(resume_file.filename, resume_file.content_type, content)
    except pdf_intake.PdfIntakePaused as e:
        raise HTTPException(status_code=400, detail=str(e))
    is_pdf = (resume_file.filename or "").lower().endswith(".pdf")
    if len(content) > (MAX_PDF_UPLOAD_BYTES if is_pdf else MAX_UPLOAD_BYTES):
        raise HTTPException(status_code=413, detail="File too large (20 MB max for a PDF, 5 MB for other files).")

    try:
        resume_text = await extract_text_async(resume_file.filename, content)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    pdf_document_b64 = None
    if not resume_text.strip():
        if not is_pdf:
            raise HTTPException(status_code=400, detail="Could not extract any text from that file.")
        # A PDF made of page images (e.g. a page printed to PDF): the AI reads the pages instead.
        pdf_document_b64 = base64.b64encode(content).decode("ascii")

    release_db_connection(db)  # don't hold a database connection during the slow AI call
    try:
        result = await run_in_threadpool(start_resume_review, resume_text, pdf_document_b64)
    except IngestionError as e:
        raise ai_failure(e)
    except Exception as e:
        raise internal_error(e)

    profile = get_career_profile_or_404(db, current_user)
    state_token = _save_started_interview(db, profile.id, result)
    return {**question_speech.with_speakable(result), "state_token": state_token}


class ResumeDiscoverRequest(BaseModel):
    resume_data: BoundedDict
    categories: BoundedList = []
    history: BoundedList = []
    force_finish: bool = False
    round_number: int = Field(1, ge=1, le=50)  # Q2: stays inside the database integer; real interviews use a few rounds
    # The token from the page's last read, start or successful round. Missing or stale means the page is out of date.
    state_token: str | None = Field(default=None, max_length=128)


def _interview_changed_response() -> JSONResponse:
    # Plain English for the member, plus a code the page checks. Nothing from the request is echoed back.
    return JSONResponse(status_code=409, content={"detail": INTERVIEW_CHANGED_MESSAGE, "code": INTERVIEW_CHANGED_CODE})


@router.post("/resume-discover", dependencies=AI_ROUTE_GUARDS)
async def resume_discover(
    req: ResumeDiscoverRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    # Check the draft and its state token BEFORE the AI call: a discarded or replaced interview must not send
    # its submitted answers to the AI.
    profile = get_career_profile_or_404(db, current_user)
    draft = live_draft(db, profile.id)
    if draft is None:
        raise HTTPException(status_code=409, detail=DRAFT_GONE_MESSAGE)
    if not token_matches(profile.id, draft, req.state_token):
        return _interview_changed_response()

    release_db_connection(db)  # don't hold a database connection during the slow AI call
    try:
        # (#653) Résumé follow-up rounds: question IDs are checked at the provider boundary (see elevate.discover).
        result = await run_in_threadpool(
            discover, req.resume_data, req.categories, req.history, req.force_finish, req.round_number, check_question_ids=True
        )
    except ElevateError as e:
        raise ai_failure(e)
    except Exception as e:
        raise internal_error(e)

    # Write phase: lock the draft row and re-check it under the lock. The AI call took seconds, and another tab or device
    # may have replaced the interview meanwhile. Nothing is written unless the token still matches the saved state.
    draft = live_draft(db, profile.id, for_update=True)
    if draft is None:
        db.rollback()
        raise HTTPException(status_code=409, detail=DRAFT_GONE_MESSAGE)
    if not token_matches(profile.id, draft, req.state_token):
        db.rollback()  # releases the row lock; the stale round is discarded without a write
        return _interview_changed_response()
    # The member's raw answers are NOT kept in the saved draft once the AI has analysed them (2026-11-22 direction).
    # Only structured results are stored: the questions still to ask and the suggested facts for review.
    # The answers live in the member's own browser page for the duration of the interview and are cleared on save.
    draft.history = []
    draft.categories = req.categories
    if result.get("stage") == "confirm":
        draft.discovered_facts = result.get("discovered_facts") or []
        draft.pending_questions = []
    else:
        draft.pending_questions = result.get("questions") or []
        draft.round_number = req.round_number + 1
    # A successful round is a new saved state, so it gets a new revision in the same commit (PR #74, S5). The page receives
    # the new token in this response. A failed AI call never reaches this point, so its token stays valid for a retry.
    draft.revision = new_interview_revision()
    # #658: the round was sent and accepted, so its unsent answers are deleted in this same transaction, never re-sent automatically.
    answer_drafts.discard_answers(db, profile.id)
    # The token comes from the state this round writes, before the commit (#534). A replacement committed after this
    # commit then makes it stale, instead of the page receiving the replacement's token.
    state_token = pending_state_token(db, profile.id, draft)
    db.commit()

    return {**question_speech.with_speakable(result), "state_token": state_token}


# --- Optional spoken interview question (#506, interview speech pilot; #511 approved-prompt correction). Off by default; see
# career/question_speech.py. The text is read from the saved interview here, never from the browser. Only an approved generic
# prompt, matched on its ID and exact text, goes to the provider.
class ResumeSpeechRequest(BaseModel):
    question_id: Short
    # The token from the page's last read, start or successful round. Missing or stale means the page is out of date.
    state_token: str | None = Field(default=None, max_length=128)


def require_speech_enabled() -> None:
    if not question_speech.speech_enabled():
        raise HTTPException(status_code=404, detail="Not found.")


@router.get("/resume-question-speech/status")
async def resume_question_speech_status(current_user: User = Depends(get_current_user)):
    # Tells the page whether to show the listen controls. It reveals no setting, no key and no voice.
    enabled = question_speech.speech_ready()  # on only when the flag is on and at least one approved prompt exists
    return {"enabled": enabled, "max_chars": question_speech.max_chars() if enabled else 0}


# Order matters: sign-in first (a bad token gets 401 whatever the flag), then consent, then the flag, then the limiter, so a
# refused request never uses a limiter slot.
@router.post(
    "/resume-question-speech",
    dependencies=[Depends(get_current_user), Depends(require_profile), Depends(require_speech_enabled), Depends(user_ai_guard)],
)
async def resume_question_speech(
    req: ResumeSpeechRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    draft = live_draft(db, profile.id)
    if draft is None:
        raise HTTPException(status_code=409, detail=DRAFT_GONE_MESSAGE)
    if not token_matches(profile.id, draft, req.state_token):
        return _interview_changed_response()
    question = question_speech.find_question(draft.pending_questions, req.question_id)
    if question is None:
        raise HTTPException(status_code=404, detail=question_speech.QUESTION_GONE_MESSAGE)
    # Only an approved prompt, matched on both its ID and its exact text, is spoken. Anything else stays on the page as text.
    spoken = question_speech.approved_text_for(question)
    if spoken is None or len(spoken) > question_speech.max_chars():
        return JSONResponse(
            status_code=422,
            content={"detail": question_speech.NOT_SPEAKABLE_MESSAGE, "code": "not_speakable"},
        )
    # All members together: a ceiling on the provider bill, on top of the per-account limit in user_ai_guard.
    allowed, wait = abuse_guard.LIMITER.check("speech:global", abuse_guard.rules_from_env("RATE_LIMIT_SPEECH_GLOBAL"))
    if not allowed:
        raise HTTPException(status_code=429, detail=abuse_guard.RATE_MESSAGE, headers={"Retry-After": str(wait)})
    release_db_connection(db)  # don't hold a database connection during the provider call
    try:
        audio = await run_in_threadpool(synthesize_speech, spoken)
    except SpeechError as e:
        # Plain message and a code only: no provider reply, key, voice identifier or question text is returned or logged.
        status = 504 if e.kind == "timeout" else 503
        message = question_speech.SPEECH_MESSAGES.get(e.kind, question_speech.SPEECH_UNAVAILABLE_MESSAGE)
        return JSONResponse(status_code=status, content={"detail": message, "code": "speech_unavailable"})
    # The audio is returned for this one request and is not stored anywhere.
    return Response(content=audio, media_type="audio/mpeg", headers={"Cache-Control": "no-store"})


class ConfirmedFactAssignment(BaseModel):
    bullet_text: Medium
    role_index: int  # which entry in roles[] this fact's bullet attaches to


class ResumeSaveRequest(BaseModel):
    roles: BoundedDictList
    education: BoundedDictList = []
    certifications: BoundedDictList = []
    confirmed_facts: list[ConfirmedFactAssignment] = Field(default_factory=list, max_length=500)
    # The token from the page's last read, start or successful round (see /resume-discover). Missing or stale means the page is out of date.
    state_token: str | None = Field(default=None, max_length=128)


@router.post("/resume-save")
async def save_resume_roles(
    req: ResumeSaveRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    # Saving interview results needs a saved interview draft. A discarded draft saves nothing to the profile.
    # The draft row is locked, and the state token is checked under that lock (PR #74, S4 and S7b). A stale, missing,
    # malformed or cross-account token writes nothing and deletes nothing, so a page left open in another tab cannot
    # save over, or delete, a newer interview. The profile writes and the draft deletion commit together, at the end.
    draft = live_draft(db, profile.id, for_update=True)
    if draft is None:
        db.rollback()
        raise HTTPException(status_code=409, detail=DRAFT_GONE_MESSAGE)
    if not token_matches(profile.id, draft, req.state_token):
        db.rollback()  # releases the row lock; nothing is written
        return _interview_changed_response()
    # Read before any write, so an unknown database state refuses the save with the draft and profile exactly as they were.
    saved_ready = _confirmation_ready(db)

    roles = [dict(r) for r in req.roles]
    for fact in req.confirmed_facts:
        if 0 <= fact.role_index < len(roles):
            bullets = list(roles[fact.role_index].get("bullets") or [])
            bullets.append(fact.bullet_text)
            roles[fact.role_index]["bullets"] = bullets

    # Each role/education/certification may carry an "existing_id" (set by
    # the frontend when it matched this resume-extracted entry against
    # something already in the profile) - when present, merge into that
    # row instead of creating a duplicate. This is what makes uploading a
    # second/updated resume consolidate into the same roles rather than
    # piling up near-duplicates every time.
    created_experiences, updated_experiences = [], []
    for role in roles:
        title = (role.get("title") or "").strip()
        organization = (role.get("organization") or "").strip()
        if not title or not organization:
            continue  # skip incomplete rows rather than fail the whole save
        new_bullets = [b.strip() for b in (role.get("bullets") or []) if b and b.strip()]

        existing_id = role.get("existing_id")
        existing = (
            db.query(Experience).filter_by(id=existing_id, career_profile_id=profile.id).one_or_none()
            if existing_id else None
        )
        if existing is not None:
            existing_lines = [l for l in (existing.description or "").split("\n") if l.strip()]
            merged_lines = existing_lines + [b for b in new_bullets if b not in existing_lines]
            existing.description = "\n".join(merged_lines) or None
            if not existing.location:
                existing.location = (role.get("location") or "").strip() or None
            if not existing.start_date:
                existing.start_date = (role.get("start_date") or "").strip() or None
            if not existing.end_date:
                existing.end_date = (role.get("end_date") or "").strip() or None
            updated_experiences.append(existing)
            continue

        experience = Experience(
            career_profile_id=profile.id,
            title=title,
            organization=organization,
            location=(role.get("location") or "").strip() or None,
            start_date=(role.get("start_date") or "").strip() or None,
            end_date=(role.get("end_date") or "").strip() or None,
            description="\n".join(new_bullets) or None,
            source="resume_upload",
        )
        db.add(experience)
        created_experiences.append(experience)

    created_education, updated_education = [], []
    for entry in req.education:
        institution = (entry.get("institution") or "").strip()
        if not institution:
            continue

        existing_id = entry.get("existing_id")
        existing = (
            db.query(Education).filter_by(id=existing_id, career_profile_id=profile.id).one_or_none()
            if existing_id else None
        )
        if existing is not None:
            if not existing.degree:
                existing.degree = (entry.get("degree") or "").strip() or None
            if not existing.field_of_study:
                existing.field_of_study = (entry.get("field_of_study") or "").strip() or None
            if not existing.graduation_date:
                existing.graduation_date = (entry.get("graduation_date") or "").strip() or None
            updated_education.append(existing)
            continue

        education = Education(
            career_profile_id=profile.id,
            institution=institution,
            degree=(entry.get("degree") or "").strip() or None,
            field_of_study=(entry.get("field_of_study") or "").strip() or None,
            graduation_date=(entry.get("graduation_date") or "").strip() or None,
            source="resume_upload",
        )
        db.add(education)
        created_education.append(education)

    created_certifications, updated_certifications = [], []
    for entry in req.certifications:
        name = (entry.get("name") or "").strip()
        if not name:
            continue

        existing_id = entry.get("existing_id")
        existing = (
            db.query(Certification).filter_by(id=existing_id, career_profile_id=profile.id).one_or_none()
            if existing_id else None
        )
        if existing is not None:
            if not existing.issuer:
                existing.issuer = (entry.get("issuer") or "").strip() or None
            if not existing.date:
                existing.date = (entry.get("date") or "").strip() or None
            updated_certifications.append(existing)
            continue

        certification = Certification(
            career_profile_id=profile.id,
            name=name,
            issuer=(entry.get("issuer") or "").strip() or None,
            date=(entry.get("date") or "").strip() or None,
            source="resume_upload",
        )
        db.add(certification)
        created_certifications.append(certification)

    # One commit: the profile writes and the draft deletion succeed or fail together. A failure rolls both back, so the
    # member keeps the draft and can try again, and nothing is saved twice.
    answer_drafts.discard_answers(db, profile.id)  # #658: the saved interview takes its unsent answers with it, in the same commit
    db.delete(draft)
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
    all_rows = (
        created_experiences + updated_experiences
        + created_education + updated_education
        + created_certifications + updated_certifications
    )
    for row in all_rows:
        db.refresh(row)

    return {
        "experiences": [_experience_to_dict(e, saved_ready) for e in created_experiences + updated_experiences],
        "education": [_education_to_dict(e) for e in created_education + updated_education],
        "certifications": [_certification_to_dict(c) for c in created_certifications + updated_certifications],
        "created_count": len(created_experiences) + len(created_education) + len(created_certifications),
        "updated_count": len(updated_experiences) + len(updated_education) + len(updated_certifications),
    }


# --- Job comparison: paste a job -> compare against the WHOLE Career
# Profile -> gap interview (reuses elevate.py's discover(), same as the
# resume-ingestion flow above) -> build a tailored resume from real
# profile evidence. Stateless - unlike resume ingestion, this doesn't
# persist a resumable draft (no ResumeIngestionDraft writes here), since
# the "Career Profile" itself is already the persistent record; only the
# ingestion-into-profile flow needed cross-session resumability.

MIN_JOB_DESCRIPTION_CHARS = 40
MAX_JOB_DESCRIPTION_CHARS = 15000


def _checked_job_description(text: str) -> str:
    """The pasted job posting, trimmed and checked against the same length limits on every route that sends it to the
    paid AI service (compare, keyword check, build). Without a shared check one route had no limit at all."""
    job_description = (text or "").strip()
    if not job_description:
        raise HTTPException(status_code=400, detail="Please paste the job description.")
    if len(job_description) < MIN_JOB_DESCRIPTION_CHARS:
        raise HTTPException(status_code=400, detail="That job description looks too short to work with — please paste the full posting.")
    if len(job_description) > MAX_JOB_DESCRIPTION_CHARS:
        raise HTTPException(status_code=400, detail=f"That job description is too long ({len(job_description)} characters, {MAX_JOB_DESCRIPTION_CHARS} max).")
    return job_description


def _saved_credentials(db: Session, profile: CareerProfile) -> list[dict]:
    """The member's saved education and certifications, as the credential check reads them (#631). Only saved records count as evidence."""
    education = [_education_to_dict(e) for e in db.query(Education).filter_by(career_profile_id=profile.id).all()]
    certifications = [_certification_to_dict(c) for c in db.query(Certification).filter_by(career_profile_id=profile.id).all()]
    return credential_guard.saved_credentials(education, certifications)


def _bullet_sources(db: Session, profile: CareerProfile) -> list[dict]:
    """The confirmed profile roles as the résumé checks read them, newest first: the saved heading and description of each (#720), and whether the
    candidate's own text (a description, or skills tied to that role) exists for bullets to come from. A role that still needs confirmation is not
    offered at all, so nothing is written from it."""
    flagged = _flagged_role_ids(db, profile)
    experiences = [e for e in db.query(Experience).filter_by(career_profile_id=profile.id).order_by(Experience.created_at.desc()).all()
                   if e.id not in flagged]
    tied: dict[int, list[str]] = {}
    for s in db.query(Skill).filter_by(career_profile_id=profile.id).all():
        if s.experience_id:
            tied.setdefault(s.experience_id, []).append(_role_skill_line(s))
    return [{"id": e.id, "title": e.title, "organization": e.organization, "location": e.location, "start_date": e.start_date, "end_date": e.end_date,
             "description": e.description, "skill_lines": tied.get(e.id, []), "has_source": bool((e.description or "").strip()) or e.id in tied}
            for e in experiences]


def _linkedin_volunteer_lines(db: Session, profile: CareerProfile) -> list[str]:
    """Volunteer service the member chose to include for LinkedIn (include_in_linkedin). Labelled as unpaid service, never as a
    job. Only saved wording goes in: duties, achievements and the transferable skills that quote them. Nothing is inferred."""
    try:
        chosen = (
            db.query(VolunteerService)
            .filter_by(career_profile_id=profile.id, include_in_linkedin=True)
            .order_by(VolunteerService.id)
            .all()
        )
    except (OperationalError, ProgrammingError) as e:
        db.rollback()
        if not any(h in str(e).lower() for h in _MISSING_SCHEMA_HINTS):
            raise
        logger.error("LinkedIn draft: volunteer_services table missing (run `alembic upgrade head`): %s", e.__class__.__name__)
        return []
    if not chosen:
        return []
    lines = ["\nVOLUNTEER SERVICE (unpaid; the member chose to include these for LinkedIn. Not paid employment. Do not present it as a job):"]
    for v in chosen:
        dates = " – ".join(d for d in [v.start_date, v.end_date] if d)
        lines.append(f"- {v.role}, volunteer with {v.organization}" + (f" ({dates})" if dates else ""))
        for label, block in (("", v.duties), ("Achievement: ", v.achievements)):
            for bullet in (block or "").split("\n"):
                if bullet.strip():
                    lines.append(f"  * {label}{bullet.strip()}")
        for item in v.transferable_skills or []:
            lines.append(f"  * Transferable skill: {item.get('skill', '')} (evidence: \"{item.get('evidence', '')}\")")
    return lines


def _linkedin_military_lines(db: Session, profile: CareerProfile) -> list[str]:
    """Military service the member chose to include for LinkedIn (include_in_linkedin). A separate block from volunteer service, with
    its own heading. Only saved wording goes in. No rank, leadership, qualification or date is added, and nothing is presented as a job."""
    try:
        chosen = (
            db.query(MilitaryService)
            .filter_by(career_profile_id=profile.id, include_in_linkedin=True)
            .order_by(MilitaryService.id)
            .all()
        )
    except (OperationalError, ProgrammingError) as e:
        db.rollback()
        if not any(h in str(e).lower() for h in _MISSING_SCHEMA_HINTS):
            raise
        logger.error("LinkedIn draft: military_services table missing (run `alembic upgrade head`): %s", e.__class__.__name__)
        return []
    if not chosen:
        return []
    lines = ["\nMILITARY SERVICE (optional; the member chose to include these for LinkedIn. Use only the wording saved here. Do not add a rank, leadership, qualification or date that is not written here. Do not present it as a civilian job):"]
    for m in chosen:
        dates = " – ".join(d for d in [m.start_date, m.end_date] if d)
        lines.append(f"- {m.role}, {m.organization}" + (f" ({dates})" if dates else ""))
        for label, block in (("", m.duties), ("Achievement: ", m.achievements)):
            for bullet in (block or "").split("\n"):
                if bullet.strip():
                    lines.append(f"  * {label}{bullet.strip()}")
        for item in m.transferable_skills or []:
            lines.append(f"  * Transferable skill: {item.get('skill', '')} (evidence: \"{item.get('evidence', '')}\")")
    return lines


def _saved_skill_names(db: Session, profile: CareerProfile) -> list[str]:
    """The names a resume may list (#724), oldest first. A skill tied to a role that still needs confirmation is held back with its role."""
    flagged = _flagged_role_ids(db, profile)
    return [s.name for s in db.query(Skill).filter_by(career_profile_id=profile.id).order_by(Skill.id).all() if s.experience_id not in flagged]


def _resume_service(db: Session, profile: CareerProfile, req) -> dict:
    """(#730) The member's saved military and volunteer records, newest first, and what they chose to leave off this resume. Before its
    migration is applied a table is missing: that is logged, and the member is told those records could not be read."""
    service = {"include_military": req.include_military, "include_volunteer": req.include_volunteer, "unread": []}
    for kind, model in (("military", MilitaryService), ("volunteer", VolunteerService)):
        try:
            rows = db.query(model).filter_by(career_profile_id=profile.id).order_by(model.created_at.desc(), model.id.desc()).all()
        except (OperationalError, ProgrammingError) as e:
            db.rollback()
            if not any(h in str(e).lower() for h in _MISSING_SCHEMA_HINTS):
                raise
            logger.error("Resume build: %s table missing (run `alembic upgrade head`): %s", model.__tablename__, e.__class__.__name__)
            service["unread"].append(kind)
            rows = []
        service[kind] = [{"organization": r.organization, "role": r.role, "start_date": r.start_date, "end_date": r.end_date,
                          "duties": r.duties, "achievements": r.achievements} for r in rows]
    return service


def _resume_inputs(db: Session, profile: CareerProfile, req) -> tuple[str, list[dict], dict]:
    """(#730) What a resume is built from: the text the writer sees, the saved roles its job headings come from, and the member's service.
    A job that is service of a kind the member left off is in neither the text nor the roles, so nothing is written from it."""
    service = _resume_service(db, profile, req)
    role_records = _bullet_sources(db, profile)  # #720: every job heading on the résumé comes from one of these
    # which job is which saved record is decided once, on every job, so what is left off and what is moved cannot disagree
    service["links"], unclear = service_records.match(role_records, service)
    off = {r["id"] for r in service_records.left_off(role_records, service)}
    service["unclear"] = [r for r in unclear if r["id"] not in off]
    return _build_profile_text(db, profile, without=off), [r for r in role_records if r["id"] not in off], service


def _role_skill_line(skill: Skill) -> str:
    return f"Skill: {skill.name}" + (f" — {skill.source_text}" if skill.source_text else "")


def _build_profile_text(db: Session, profile: CareerProfile, linkedin: bool = False, without: set[int] | frozenset[int] = frozenset()) -> str:
    """The text the AI sees. Roles that still need confirmation, and skills tied to them, are left out until the member confirms them.
    Volunteer service is added only for the LinkedIn draft (linkedin=True) and only where the member chose it for LinkedIn.
    without: ids of roles left off this resume (#730); a skill tied to one is still listed, by name alone."""
    flagged = _flagged_role_ids(db, profile)
    experiences = [e for e in db.query(Experience).filter_by(career_profile_id=profile.id).order_by(Experience.created_at.desc()).all()
                   if e.id not in flagged and e.id not in without]
    education = db.query(Education).filter_by(career_profile_id=profile.id).all()
    certifications = db.query(Certification).filter_by(career_profile_id=profile.id).all()
    skills = [s for s in db.query(Skill).filter_by(career_profile_id=profile.id).all() if s.experience_id not in flagged]
    skills_by_experience: dict[int, list[Skill]] = {}
    unassigned_skills: list[Skill] = []
    for s in skills:
        if s.experience_id and s.experience_id not in without:
            skills_by_experience.setdefault(s.experience_id, []).append(s)
        else:
            unassigned_skills.append(s)

    lines = ["EXPERIENCE:"]
    if experiences:
        for e in experiences:
            dates = " – ".join(d for d in [e.start_date, e.end_date] if d)
            lines.append(f"- {e.title} at {e.organization}" + (f" ({dates})" if dates else ""))
            if e.description:
                for bullet in e.description.split("\n"):
                    if bullet.strip():
                        lines.append(f"  * {bullet.strip()}")
            for s in skills_by_experience.get(e.id, []):
                lines.append(f"  * {_role_skill_line(s)}")
    else:
        lines.append("(none recorded yet)")

    lines.append("\nSKILLS (not tied to one specific role):")
    if unassigned_skills:
        for s in unassigned_skills:
            lines.append(f"- {s.name}" + (f" — {s.source_text}" if s.source_text and s.experience_id not in without else ""))
    else:
        lines.append("(none recorded yet)")

    lines.append("\nEDUCATION:")
    if education:
        for ed in education:
            parts = [p for p in [ed.degree, ed.field_of_study] if p]
            lines.append(f"- {ed.institution}" + (f": {', '.join(parts)}" if parts else "") + (f" ({ed.graduation_date})" if ed.graduation_date else ""))
    else:
        lines.append("(none recorded yet)")

    lines.append("\nCERTIFICATIONS:")
    if certifications:
        for c in certifications:
            lines.append(f"- {c.name}" + (f" — {c.issuer}" if c.issuer else "") + (f" ({c.date})" if c.date else ""))
    else:
        lines.append("(none recorded yet)")

    if linkedin:
        lines.extend(_linkedin_volunteer_lines(db, profile))
        lines.extend(_linkedin_military_lines(db, profile))

    return "\n".join(lines)


class JobCompareRequest(BaseModel):
    job_description: str
    # C-52: the saved job this comparison is for, if the member started it from a saved link. Stored with the comparison so the
    # saved-link context survives a refresh, and so an application from this comparison is recorded through the saved link.
    opportunity_id: int | None = None


@router.post("/job-compare", dependencies=AI_ROUTE_GUARDS)
async def job_compare(
    req: JobCompareRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    job_description = _checked_job_description(req.job_description)

    profile = get_career_profile_or_404(db, current_user)
    opportunity_id = None
    if req.opportunity_id is not None:
        owned_opportunity = db.query(Opportunity.id).filter_by(id=req.opportunity_id, career_profile_id=profile.id).one_or_none()
        if owned_opportunity is None:
            raise HTTPException(status_code=404, detail="Saved job not found.")
        opportunity_id = owned_opportunity.id
    profile_text = _build_profile_text(db, profile)

    release_db_connection(db)  # don't hold a database connection during the slow AI call
    try:
        result = await run_in_threadpool(compare_to_job, profile_text, job_description)
    except JobMatchError as e:
        raise ai_failure(e)
    except Exception as e:
        raise internal_error(e)

    job_title = (result.get("job_title") or "").strip() or None
    # Computed in code from the requirement lists (None if the model omitted the met list).
    job_fit = compute_job_fit(result["match_report"])
    result["job_fit"] = job_fit
    scan = ScanHistory(
        career_profile_id=profile.id,
        scan_type="job_comparison",
        job_title=job_title,
        summary_text=result["match_report"]["match_rationale"],
        result_data={
            "job_description": job_description,
            "match_report": result["match_report"],
            "job_fit": job_fit,
            "categories": result.get("categories") or [],
            "questions": result.get("questions") or [],
            "job_title": job_title,
            "qa_history": [],
            **({"opportunity_id": opportunity_id} if opportunity_id is not None else {}),
        },
    )
    db.add(scan)
    db.commit()
    db.refresh(scan)

    return {**result, "scan_history_id": scan.id, "opportunity_id": opportunity_id}


class LinkedInSkillCompareRequest(BaseModel):
    review: BoundedDict


@router.post("/linkedin-skill-compare")
async def linkedin_skill_compare(
    req: LinkedInSkillCompareRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    """Compares the public LinkedIn review's skills with the signed-in person's
    saved skills. Read-only and no AI call; adding anything to the profile goes
    through the normal POST /skills."""
    profile = get_career_profile_or_404(db, current_user)
    flagged = _flagged_role_ids(db, profile)
    names = [s.name for s in db.query(Skill).filter_by(career_profile_id=profile.id).all() if s.experience_id not in flagged]
    # Every saved role still matches here, so an unconfirmed role is not offered again as a duplicate. Only its skills are held back.
    roles = [{"title": e.title, "organization": e.organization} for e in db.query(Experience).filter_by(career_profile_id=profile.id).all()]
    return {**compare_skills(req.review, names), "roles_not_in_profile": compare_roles(req.review, roles)}


class JobFitRequest(BaseModel):
    match_report: BoundedDict
    confirmed_facts: BoundedDictList = []


@router.post("/job-fit")
async def job_fit(
    req: JobFitRequest,
    current_user: User = Depends(get_current_user),
):
    """Recalculates the Job Fit after the gap interview: gaps the candidate
    confirmed count as met. Pure code, no AI call and no saved data."""
    return {"job_fit": compute_job_fit(req.match_report, req.confirmed_facts)}


class JobKeywordCheckRequest(BaseModel):
    job_description: str
    confirmed_facts: BoundedDictList = []
    scan_history_id: int | None = None  # when given, the plan is kept with that job comparison so the build can reuse it


def _plan_fingerprint(db: Session, profile: CareerProfile, job_description: str) -> str:
    """What a saved term plan depends on: the posting, and the roles, education and certificates its evidence notes point at. Skills are left
    out on purpose (the keyword step itself saves skills, and the literal check is repeated against them), as are confirmed facts."""
    parts = [job_description.strip()]
    flagged = _flagged_role_ids(db, profile)
    for e in db.query(Experience).filter_by(career_profile_id=profile.id).order_by(Experience.id).all():
        parts.append("|".join(str(x or "") for x in (e.id, e.title, e.organization, e.start_date, e.end_date, e.description)))
        if e.id in flagged:
            parts.append("needs-confirmation")  # a plan saved while this role was confirmed is stale once it is flagged
    for ed in db.query(Education).filter_by(career_profile_id=profile.id).order_by(Education.id).all():
        parts.append("|".join(str(x or "") for x in (ed.id, ed.institution, ed.degree, ed.field_of_study, ed.graduation_date)))
    for c in db.query(Certification).filter_by(career_profile_id=profile.id).order_by(Certification.id).all():
        parts.append("|".join(str(x or "") for x in (c.id, c.name, c.issuer, c.date)))
    return hashlib.sha256(chr(10).join(parts).encode("utf-8")).hexdigest()


@router.post("/job-keyword-check", dependencies=AI_ROUTE_GUARDS)
async def job_keyword_check(
    req: JobKeywordCheckRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    """Optional step before building: which posting terms the profile does not
    literally contain yet.

    (#626) The one write is the term plan, and only when a saved job comparison
    is given (scan_history_id): the plan is committed to that comparison's record
    before the response is returned, so the build can reuse it. A lost response
    after that commit does not mean nothing was written. The route never saves
    skills or facts; the candidate's choices go through the normal /skills
    endpoint (or are kept as confirmed facts for one resume)."""
    job_description = _checked_job_description(req.job_description)

    profile = get_career_profile_or_404(db, current_user)
    scan = _validate_scan_history_id(db, profile, req.scan_history_id)
    profile_text = _build_profile_text(db, profile)
    fingerprint = _plan_fingerprint(db, profile, job_description) if scan is not None else ""

    release_db_connection(db)  # don't hold a database connection during the slow AI call
    try:
        response, terms = await run_in_threadpool(keyword_check_with_plan, profile_text, req.confirmed_facts, job_description)
    except JobMatchError as e:
        raise ai_failure(e)
    except Exception as e:
        raise internal_error(e)

    if scan is not None:
        # Kept with the job comparison (no new table): the build re-checks this plan against the evidence as it is then, so it asks the AI once, not twice.
        scan.result_data = {**scan.result_data, "term_plan": {"fingerprint": fingerprint, "terms": terms}}
        db.add(scan)
        db.commit()
    return response


class JobDiscoverRequest(BaseModel):
    resume_data: BoundedDict
    categories: BoundedList = []
    history: BoundedList = []
    force_finish: bool = False
    round_number: int = Field(1, ge=1, le=50)  # Q2: stays inside the database integer; real interviews use a few rounds


@router.post("/job-discover", dependencies=AI_ROUTE_GUARDS)
async def job_discover(
    req: JobDiscoverRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    release_db_connection(db)  # don't hold a database connection during the slow AI call
    try:
        # (#653) Targeted-job follow-up rounds: question IDs are checked at the provider boundary (see elevate.discover).
        result = await run_in_threadpool(
            discover, req.resume_data, req.categories, req.history, req.force_finish, req.round_number, check_question_ids=True
        )
    except ElevateError as e:
        raise ai_failure(e)
    except Exception as e:
        raise internal_error(e)

    return result


class JobBuildResumeRequest(BaseModel):
    job_description: Long
    confirmed_facts: BoundedDictList = []
    name: Short
    contact: Short
    scan_history_id: int | None = None
    qa_history: BoundedDictList = []
    include_military: bool = True  # (#730) the member can leave either kind of service off this resume
    include_volunteer: bool = True


def _validate_scan_history_id(db: Session, profile: CareerProfile, scan_history_id: int | None) -> ScanHistory | None:
    """None is always valid - a resume can be built without a prior
    job-comparison run in this session. A provided id must belong to this
    profile AND be a job_comparison scan - never trust a client-supplied
    id without checking ownership, same rule as _validate_skill_experience_id."""
    if scan_history_id is None:
        return None
    scan = (
        db.query(ScanHistory)
        .filter_by(id=scan_history_id, career_profile_id=profile.id, scan_type="job_comparison")
        .one_or_none()
    )
    if scan is None:
        raise HTTPException(status_code=400, detail="That job comparison no longer exists.")
    return scan


@router.post("/job-build-resume", dependencies=AI_ROUTE_GUARDS)
async def job_build_resume(
    req: JobBuildResumeRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    if not req.name.strip() or not req.contact.strip():
        raise HTTPException(status_code=400, detail="Name and contact info are both required.")
    job_description = _checked_job_description(req.job_description)

    profile = get_career_profile_or_404(db, current_user)
    scan = _validate_scan_history_id(db, profile, req.scan_history_id)

    # Keep the gap-interview answers BEFORE the slow, costly AI call: if the AI is unavailable (or the allowance is spent) the
    # person's answers are already saved and nothing has to be typed again.
    # (A build sent with no answers never replaces answers that are already saved.)
    if scan is not None and (req.qa_history or not (scan.result_data or {}).get("qa_history")):
        scan.result_data = {**scan.result_data, "qa_history": req.qa_history}
        db.add(scan)
        db.commit()

    saved_terms = None
    saved = (scan.result_data or {}).get("term_plan") if scan is not None else None
    if isinstance(saved, dict) and isinstance(saved.get("terms"), list) and saved.get("fingerprint") == _plan_fingerprint(db, profile, job_description):
        saved_terms = saved["terms"]  # same posting, same roles: the keyword step's plan is reused (and re-checked) instead of asked again

    credential_records = _saved_credentials(db, profile)  # #631: read before the slow AI call, while the session is open
    saved_skills = _saved_skill_names(db, profile)  # #724: Skills lists only these and what the member approved
    profile_text, role_records, service = _resume_inputs(db, profile, req)
    release_db_connection(db)  # don't hold a database connection during the slow AI call
    try:
        result = await run_in_threadpool(
            build_checked_resume, profile_text, job_description, req.confirmed_facts, req.name.strip(), req.contact.strip(),
            denials_from_history(req.qa_history),  # the candidate's explicit No answers reach the planner and the writer
            candidate_answers_text(req.qa_history),  # what the candidate typed is their own wording, used to check verbs
            saved_terms,
            credential_records=credential_records,
            role_records=role_records,
            saved_skills=saved_skills,
            service=service,
        )
    except JobMatchError as e:
        raise ai_failure(e)
    except Exception as e:
        raise internal_error(e)

    told = service_records.notice(service)  # (#730) shown, and saved with the rest of the notice
    if told:
        result["truth_notice"] = {**(result.get("truth_notice") or {}), **told}

    # role_selection is kept with the saved resume so what was left off stays
    # visible later; skills_style "grouped" makes the .docx print the compact
    # "Label: skill, skill" lines. build_resume_bytes() ignores keys it doesn't use.
    final_resume = {
        **result["resume_data"],
        "skills_style": "grouped",
        "role_selection": result.get("role_selection") or [],
        "term_report": result.get("term_report") or [],
        "ats_match": result.get("ats_match"),
        # what the truth checks found, kept with the saved resume so a reviewer can inspect it later (the Word file ignores it)
        "truth_review": {
            "answer_conflicts": result.get("answer_conflicts") or [],
            "skills_removed": result.get("skills_removed") or [],
            "claims_struck": result.get("claims_struck") or [],
            "claim_review": result.get("claim_review") or [],
            "verb_review": result.get("verb_review") or [],
            "fact_verb_review": result.get("fact_verb_review") or [],
            "verbs_restored": result.get("verbs_restored") or [],
            "lines_held": result.get("lines_held") or [],
            "truth_notice": result.get("truth_notice") or {"count": 0, "message": "", "held": [], "held_message": "", "restored_message": ""},
            # what the provenance check changed (kept only when it changed something), so a reviewer can see it later
            **({"provenance": result["provenance"]} if (result.get("provenance") or {}).get("count") else {}),
            # #724: labels drafted but never saved or approved, left off Skills; kept only when there were any
            **({"skills_not_saved": result["skills_not_saved"]} if result.get("skills_not_saved") else {}),
            **({"saved_skills_not_printed": result["saved_skills_not_printed"]} if result.get("saved_skills_not_printed") else {}),
        },
    }
    version = ResumeVersion(
        career_profile_id=profile.id,
        scan_history_id=scan.id if scan else None,
        resume_data=final_resume,
    )
    db.add(version)

    # The gap-interview Q&A was saved onto the scan before the AI call (so a failed build can be retried). Now that the
    # tailored resume is built, the raw answers are no longer needed: remove only that key, in the same commit as the resume.
    # Everything else in the scan's result_data (the term plan, the match details) is kept.
    if scan is not None and "qa_history" in (scan.result_data or {}):
        scan.result_data = {k: v for k, v in scan.result_data.items() if k != "qa_history"}
        db.add(scan)
    db.commit()
    db.refresh(version)

    return {**result, "resume_data": final_resume, "resume_version_id": version.id}


class GeneralResumeRequest(BaseModel):
    name: Short
    contact: Short
    include_military: bool = True  # (#730) the member can leave either kind of service off this resume
    include_volunteer: bool = True


@router.post("/build-general-resume", dependencies=AI_ROUTE_GUARDS)
async def build_general_resume_route(
    req: GeneralResumeRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    if not req.name.strip() or not req.contact.strip():
        raise HTTPException(status_code=400, detail="Name and contact info are both required.")

    profile = get_career_profile_or_404(db, current_user)
    credential_records = _saved_credentials(db, profile)  # #631: read while the session is open, before the slow AI call
    saved_skills = _saved_skill_names(db, profile)  # #724
    profile_text, role_records, service = _resume_inputs(db, profile, req)

    release_db_connection(db)  # don't hold a database connection during the slow AI call
    try:
        result = await run_in_threadpool(build_general_resume, profile_text, req.name.strip(), req.contact.strip())
    except JobMatchError as e:
        raise ai_failure(e)
    except Exception as e:
        raise internal_error(e)

    # #720 and #631: the same plain-code truth checks as a job-targeted résumé, before anything is kept.
    checked = check_general_resume(result["resume_data"], profile_text, role_records, credential_records, saved_skills, service)
    credentials_removed = checked["credentials_removed"]
    if credentials_removed:
        logger.warning("general resume: removed %d education or certification line(s) with no saved record", len(credentials_removed))
    checked["truth_notice"] = {**checked["truth_notice"], **service_records.notice(service)}  # (#730)
    result["truth_notice"] = checked["truth_notice"]
    result["resume_data"] = {**checked["resume_data"], "truth_review": {  # saved with the résumé; the Word file ignores it
        "answer_conflicts": [], "claims_struck": checked["claims_struck"], "verbs_restored": checked["verbs_restored"],
        "lines_held": checked["lines_held"], "truth_notice": checked["truth_notice"],
        **({"provenance": checked["provenance"]} if checked["provenance"]["count"] else {}),
        **({"skills_not_saved": checked["skills_not_saved"]} if checked["skills_not_saved"] else {}),  # #724
        **({"saved_skills_not_printed": checked["saved_skills_not_printed"]} if checked.get("saved_skills_not_printed") else {}),
    }}
    version = ResumeVersion(
        career_profile_id=profile.id,
        scan_history_id=None,
        resume_data=result["resume_data"],
    )
    db.add(version)
    db.commit()
    db.refresh(version)

    return {**result, "resume_version_id": version.id, "credentials_removed": credentials_removed}


# --- Skill scan: review the WHOLE Career Profile against what's standard
# for the kinds of roles it represents (not tied to a specific job
# posting or a fresh upload). The interview loop reuses the existing
# /job-discover route unchanged - discover() doesn't care what kind of
# gap-finding triggered it, it only ever sees categories/history/
# questions as opaque context.

@router.post("/skill-scan", dependencies=AI_ROUTE_GUARDS)
async def skill_scan(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    profile_text = _build_profile_text(db, profile)

    release_db_connection(db)  # don't hold a database connection during the slow AI call
    try:
        result = await run_in_threadpool(start_skill_scan, profile_text)
    except SkillScanError as e:
        raise ai_failure(e)
    except Exception as e:
        raise internal_error(e)

    scan_history_id = None
    questions = result.get("questions") or []
    if not questions:
        # No questions at all means the scan concluded immediately -
        # "nothing new stood out" is itself a real result worth a history
        # entry, not just the save-confirmed path below.
        summary_text = (result.get("analysis_summary") or "").strip() or "Nothing new stood out this time."
        scan = ScanHistory(
            career_profile_id=profile.id,
            scan_type="skill_scan",
            job_title=None,
            summary_text=summary_text,
            result_data={"categories": result.get("categories") or [], "skills": []},
        )
        db.add(scan)
        db.commit()
        db.refresh(scan)
        scan_history_id = scan.id

    return {**result, "scan_history_id": scan_history_id}


# Build my LinkedIn: the wording for each LinkedIn section, from the saved Career Profile and, if the person chooses, one resume
# for this request only. Nothing is saved or posted; the person copies the draft into LinkedIn.
MAX_LINKEDIN_RESUME_BYTES = 5 * 1024 * 1024


def _has_saved_facts(db: Session, profile: CareerProfile) -> bool:
    """True when at least one role, education entry, certification, skill or language is saved, or a volunteer or military service
    the member chose to include for LinkedIn. The profile text always has its section headings, so it can't be used to tell an
    empty profile from a full one."""
    for model in (Experience, Education, Certification, Skill, Language):
        if db.query(model.id).filter_by(career_profile_id=profile.id).first() is not None:
            return True
    return _has_linkedin_service(db, profile, VolunteerService) or _has_linkedin_service(db, profile, MilitaryService)


def _has_linkedin_service(db: Session, profile: CareerProfile, model) -> bool:
    """An opted-in volunteer or military record counts only when include_in_linkedin is on, the same condition the draft uses.
    Before its migration is applied the table is missing: that is logged and counts as no records, never as a crash."""
    try:
        return db.query(model.id).filter_by(career_profile_id=profile.id, include_in_linkedin=True).first() is not None
    except (OperationalError, ProgrammingError) as e:
        db.rollback()
        if not any(h in str(e).lower() for h in _MISSING_SCHEMA_HINTS):
            raise
        logger.error("LinkedIn draft: %s table missing (run `alembic upgrade head`): %s", model.__tablename__, e.__class__.__name__)
        return False


@router.post("/linkedin-build", dependencies=AI_ROUTE_GUARDS)
async def linkedin_build(
    use_resume: bool = Form(False),
    resume_file: UploadFile | None = File(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    if not _has_saved_facts(db, profile):
        raise HTTPException(status_code=400, detail="Add something to your Career Profile first, then build your LinkedIn draft.")
    profile_text = _build_profile_text(db, profile, linkedin=True)

    resume_text = ""
    if use_resume:
        if resume_file is None:
            raise HTTPException(status_code=400, detail="Choose a resume file to use with your Career Profile.")
        content = await resume_file.read()
        try:
            pdf_intake.check_upload(resume_file.filename, resume_file.content_type, content)
        except pdf_intake.PdfIntakePaused as e:
            raise HTTPException(status_code=400, detail=str(e))
        if len(content) > MAX_LINKEDIN_RESUME_BYTES:
            raise HTTPException(status_code=413, detail="File too large (5 MB max).")
        try:
            resume_text = await extract_text_async(resume_file.filename, content)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        if not resume_text.strip():
            raise HTTPException(status_code=400, detail="Could not extract any text from that file.")

    release_db_connection(db)  # don't hold a database connection during the slow AI call
    try:
        result = await run_in_threadpool(build_linkedin_draft, profile_text, resume_text)
    except LinkedInBuildError as e:
        raise ai_failure(e)
    except Exception as e:
        raise internal_error(e)
    return {**result, "used_resume": bool(resume_text)}


class SkillScanFactAssignment(BaseModel):
    name: Short
    source_text: Medium = ""
    experience_id: int | None = None  # None = not tied to one specific role - never guessed, always the candidate's own choice


class SkillScanSaveRequest(BaseModel):
    confirmed_facts: list[SkillScanFactAssignment] = Field(default_factory=list, max_length=500)
    analysis_summary: Long = ""
    categories: list[Short] = Field(default_factory=list, max_length=100)
    # (#542) One id per save, made by the page. A repeat with the same id and the same content returns the first result and writes
    # nothing; the same id with different content is refused. A page that sends none keeps the old behaviour: every save is new.
    operation_id: str | None = Field(default=None, min_length=8, max_length=64, pattern=r"^[A-Za-z0-9-]+$")


def _skill_scan_fingerprint(req: SkillScanSaveRequest) -> str:
    """(#542) A hash of exactly what a save would write. A repeat is replayed only when its content matches the first attempt."""
    facts = [
        {"name": f.name.strip(), "source_text": f.source_text.strip(), "experience_id": f.experience_id}
        for f in req.confirmed_facts
        if f.name.strip()
    ]
    canonical = json.dumps(
        {"facts": facts, "analysis_summary": req.analysis_summary.strip(), "categories": req.categories},
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _find_skill_scan_operation(db: Session, profile: CareerProfile, operation_id: str) -> ScanHistory | None:
    """(#542) The skill scan record an earlier attempt with this operation id wrote. Only this profile's own records are read."""
    rows = db.query(ScanHistory).filter_by(career_profile_id=profile.id, scan_type="skill_scan").order_by(ScanHistory.id).all()
    for row in rows:
        if isinstance(row.result_data, dict) and row.result_data.get("operation_id") == operation_id:
            return row
    return None


def _skill_scan_replay(db: Session, profile: CareerProfile, earlier: ScanHistory) -> dict:
    """(#542) The first attempt's result, from what is still stored. A skill removed since then is not brought back."""
    ids = [i for i in (earlier.result_data or {}).get("skill_ids", []) if isinstance(i, int)]
    skills = (
        db.query(Skill).filter(Skill.id.in_(ids), Skill.career_profile_id == profile.id).order_by(Skill.id).all()
        if ids
        else []
    )
    return {"skills": [_skill_to_dict(s) for s in skills], "scan_history_id": earlier.id, "replayed": True}


@router.post("/skill-scan-save")
async def skill_scan_save(
    req: SkillScanSaveRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    fingerprint = _skill_scan_fingerprint(req) if req.operation_id else None

    if req.operation_id:
        # (#542) Saves with an operation id run one at a time for this profile: the row lock holds until the commit or rollback below
        # (PostgreSQL; SQLite ignores FOR UPDATE). The first attempt is looked up under that lock, so a repeat cannot save twice.
        db.query(CareerProfile).filter_by(id=profile.id).with_for_update().one()
        earlier = _find_skill_scan_operation(db, profile, req.operation_id)
        if earlier is not None:
            if (earlier.result_data or {}).get("fingerprint") != fingerprint:
                db.rollback()
                raise HTTPException(
                    status_code=409,
                    detail="That save was already sent with different details. Reload your Skills list to see what was saved before saving again.",
                )
            result = _skill_scan_replay(db, profile, earlier)
            db.rollback()  # nothing was written; this also releases the lock
            return result

    created = []
    scan_history_id = None
    try:
        # (#542) The skill rows and their scan history are one unit: a failure at any point leaves neither.
        for fact in req.confirmed_facts:
            name = fact.name.strip()
            if not name:
                continue
            experience_id = _validate_skill_experience_id(db, profile, fact.experience_id)
            skill = Skill(
                career_profile_id=profile.id,
                experience_id=experience_id,
                name=name,
                source_text=fact.source_text.strip() or None,
                source="skill_scan",
            )
            db.add(skill)
            created.append(skill)

        if created:
            db.flush()  # the skill ids go into the history record below
            summary_text = req.analysis_summary.strip() or f"Found {len(created)} new skill{'s' if len(created) != 1 else ''}."
            result_data = {"categories": req.categories, "skills": [s.name for s in created]}
            if req.operation_id:
                result_data.update(
                    {"operation_id": req.operation_id, "fingerprint": fingerprint, "skill_ids": [s.id for s in created]}
                )
            scan = ScanHistory(
                career_profile_id=profile.id,
                scan_type="skill_scan",
                job_title=None,
                summary_text=summary_text,
                result_data=result_data,
            )
            db.add(scan)
            db.flush()
            scan_history_id = scan.id
        db.commit()
    except Exception:
        db.rollback()
        raise

    for s in created:
        db.refresh(s)

    return {"skills": [_skill_to_dict(s) for s in created], "scan_history_id": scan_history_id, "replayed": False}


# --- History: read-only logs of past job/skill scans and past generated
# resumes. Ownership-scoped the same way as every other entity in this
# file; no edit-in-place (unlike renderDetailCard's Experience/Education/
# Certification/Skill pattern) since this is a log, not an editable record.

MAX_HISTORY_LIST = 50


def _scan_history_to_dict(s: ScanHistory) -> dict:
    return {
        "id": s.id,
        "scan_type": s.scan_type,
        "job_title": s.job_title,
        "summary_text": s.summary_text,
        "result_data": s.result_data,
        "created_at": s.created_at.isoformat() if s.created_at else None,
    }


@router.get("/scan-history")
async def list_scan_history(
    response: Response,
    offset: int = Query(0, ge=0, le=100000),
    limit: int = Query(MAX_HISTORY_LIST, ge=1, le=MAX_HISTORY_LIST),
    scan_type: str | None = Query(None, pattern="^(job_comparison|skill_scan)$"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    # One page at a time, newest first. X-Total-Count is every saved scan of the kind asked for, so the list can offer "Load more" and count them all.
    profile = get_career_profile_or_404(db, current_user)
    scans = db.query(ScanHistory).filter_by(career_profile_id=profile.id)
    if scan_type is not None:
        scans = scans.filter(ScanHistory.scan_type == scan_type)
    total = scans.count()
    entries = scans.order_by(ScanHistory.created_at.desc(), ScanHistory.id.desc()).offset(offset).limit(limit).all()
    response.headers["X-Total-Count"] = str(total)
    return [_scan_history_to_dict(s) for s in entries]


def _get_scan_history_or_404(db: Session, profile: CareerProfile, scan_history_id: int) -> ScanHistory:
    entry = db.query(ScanHistory).filter_by(id=scan_history_id, career_profile_id=profile.id).one_or_none()
    if entry is None:
        raise HTTPException(status_code=404, detail="Scan not found.")
    return entry


def _set_job_skipped(db: Session, profile: CareerProfile, scan_history_id: int, skipped: bool) -> dict:
    """"Skip this job": a flag kept inside the comparison's own saved data, so nothing about the database changes and the
    comparison itself is kept (a skipped job can be brought back). Only job comparisons can be skipped."""
    entry = _get_scan_history_or_404(db, profile, scan_history_id)
    if entry.scan_type != "job_comparison":
        raise HTTPException(status_code=400, detail="Only a job comparison can be skipped.")
    data = dict(entry.result_data or {})
    if skipped:
        data["skipped"] = True
    else:
        data.pop("skipped", None)
    entry.result_data = data  # a new dict, so the change is saved
    db.add(entry)
    db.commit()
    db.refresh(entry)
    return _scan_history_to_dict(entry)


@router.post("/scan-history/{scan_history_id}/skip")
async def skip_scan_history(
    scan_history_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    return _set_job_skipped(db, profile, scan_history_id, True)


@router.post("/scan-history/{scan_history_id}/unskip")
async def unskip_scan_history(
    scan_history_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    return _set_job_skipped(db, profile, scan_history_id, False)


@router.delete("/scan-history/{scan_history_id}")
async def delete_scan_history(
    scan_history_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = _get_scan_history_or_404(db, profile, scan_history_id)
    db.delete(entry)
    db.commit()
    return {"deleted": True}


@router.get("/scan-history/{scan_history_id}/report")
async def download_scan_report(
    scan_history_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    # A saved job comparison as a Word document: the same sections as the Right Fit recap download. Only comparisons have a report.
    profile = get_career_profile_or_404(db, current_user)
    entry = _get_scan_history_or_404(db, profile, scan_history_id)
    report = (entry.result_data or {}).get("match_report")
    if entry.scan_type != "job_comparison" or not isinstance(report, dict):
        raise HTTPException(status_code=404, detail="This scan has no report to download.")
    name = (profile.display_name or "").strip()
    try:
        docx_bytes = build_match_recap_bytes(report, name)
    except Exception as e:
        raise internal_error(e, "build document")
    return Response(
        content=docx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers=attachment_headers(name, "_Right_Fit_Recap.docx", fallback="Candidate"),
    )


def _resume_version_to_dict(v: ResumeVersion) -> dict:
    return {
        "id": v.id,
        "scan_history_id": v.scan_history_id,
        "resume_data": v.resume_data,
        "created_at": v.created_at.isoformat() if v.created_at else None,
        "downloaded_at": v.downloaded_at.isoformat() if v.downloaded_at else None,
    }


# Saved resumes come one page at a time, newest first. X-Total-Count is every saved resume of the member, so the list can
# show "Page 2 of 3" and reach every row, not only the first page.
RESUME_PAGE_SIZE = 20


@router.get("/resume-versions")
async def list_resume_versions(
    response: Response,
    offset: int = Query(0, ge=0, le=100000),
    limit: int = Query(RESUME_PAGE_SIZE, ge=1, le=RESUME_PAGE_SIZE),
    scan_history_id: int | None = Query(None, ge=1),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    base = db.query(ResumeVersion).filter_by(career_profile_id=profile.id)
    if scan_history_id is not None:
        base = base.filter(ResumeVersion.scan_history_id == scan_history_id)
    # counted on id alone: a full-row count would select downloaded_at, which a database not yet on migration 0012 does not have
    total = base.with_entities(ResumeVersion.id).count()
    response.headers["X-Total-Count"] = str(total)
    # id breaks ties so two rows saved in the same instant keep one stable order across pages
    newest_first = (ResumeVersion.created_at.desc(), ResumeVersion.id.desc())
    try:
        entries = (
            base.options(undefer(ResumeVersion.downloaded_at), undefer(ResumeVersion.saved_at))  # deferred in the model so other reads never need the columns
            .order_by(*newest_first)
            .offset(offset)
            .limit(limit)
            .all()
        )
    except (OperationalError, ProgrammingError) as e:
        db.rollback()
        if not any(h in str(e).lower() for h in _MISSING_SCHEMA_HINTS):
            raise
        # migration 0012 (downloaded_at) is not applied yet: the list still works, without download marks, and the
        # page then counts a built resume as finished, as it did before downloads were tracked
        logger.error("Database schema not upgraded for resume downloads (run alembic upgrade head): %s", e.__class__.__name__)
        rows = (
            base.with_entities(ResumeVersion.id, ResumeVersion.scan_history_id, ResumeVersion.resume_data, ResumeVersion.created_at)
            .order_by(*newest_first)
            .offset(offset)
            .limit(limit)
            .all()
        )
        return [
            {"id": r.id, "scan_history_id": r.scan_history_id, "resume_data": r.resume_data,
             "created_at": r.created_at.isoformat() if r.created_at else None}
            for r in rows
        ]
    # saved_at is undeferred above, so reading it here costs no extra query. Null means a generated draft, not a deliberate Save.
    return [{**_resume_version_to_dict(v), "saved_at": _utc_iso(v.saved_at)} for v in entries]


def _get_resume_version_or_404(db: Session, profile: CareerProfile, resume_version_id: int, lock: bool = False) -> ResumeVersion:
    q = db.query(ResumeVersion).filter_by(id=resume_version_id, career_profile_id=profile.id)
    if lock:
        q = q.with_for_update()   # serialised with record-application (C-52): the version cannot change while an application is recorded from it
    entry = q.one_or_none()
    if entry is None:
        raise HTTPException(status_code=404, detail="Resume not found.")
    return entry


RECORDED_VERSION_LOCKED = ("A job application recorded from a saved job uses this resume version, so it cannot be changed or removed. "
                           "Create a new version to make changes; the application keeps the resume it was recorded with.")
RECORDED_REFERENCE_LOCKED = ("This application was recorded from a saved job, so its resume cannot be changed. "
                             "The application keeps the resume it was recorded with.")


def _version_used_by_recorded_application(db: Session, profile: CareerProfile, resume_version_id: int) -> bool:
    """True when an application recorded from a saved job (C-52) refers to this version. Such a version is frozen."""
    return db.query(Application.id).join(Opportunity, Opportunity.application_id == Application.id).filter(
        Application.career_profile_id == profile.id,
        Application.resume_version_id == resume_version_id,
    ).first() is not None


def _application_recorded_from_job(db: Session, entry: Application) -> bool:
    return db.query(Opportunity.id).filter(Opportunity.application_id == entry.id).first() is not None


APPROVED_VERSION_LOCKED = ("This resume is approved for a saved job, so it can’t be deleted yet. "
                           "Its approval can’t be removed from here yet, so this resume stays saved.")


def _version_approved_for_saved_job(db: Session, profile: CareerProfile, resume_version_id: int) -> bool:
    """True when a saved job's approved résumé, or the approved document kept for it, refers to this version (C-52 F07)."""
    approved = db.query(Opportunity.id).filter(
        Opportunity.career_profile_id == profile.id,
        Opportunity.approved_resume_version_id == resume_version_id,
    ).first() is not None
    if approved:
        return True
    return db.query(OpportunityDocument.id).filter(
        OpportunityDocument.career_profile_id == profile.id,
        OpportunityDocument.resume_version_id == resume_version_id,
    ).first() is not None


@router.delete("/resume-versions/{resume_version_id}")
async def delete_resume_version(
    resume_version_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = _get_resume_version_or_404(db, profile, resume_version_id, lock=True)   # the version row lock also serialises with set_approval
    if _version_used_by_recorded_application(db, profile, resume_version_id):
        db.rollback()
        raise HTTPException(status_code=409, detail=RECORDED_VERSION_LOCKED)
    if _version_approved_for_saved_job(db, profile, resume_version_id):
        db.rollback()
        raise HTTPException(status_code=409, detail=APPROVED_VERSION_LOCKED)
    db.delete(entry)
    db.commit()
    return {"deleted": True}


# --- Editable suggestions for a finished tailored resume (no AI): the candidate's own saved sentence about a supported term that could not be
# placed, offered as a new bullet under its role on THIS resume version. Nothing changes until they add it, and every change can be undone.

class SuggestionChoice(BaseModel):
    term: Short
    experience_index: int
    text: Short


class ApplySuggestionsRequest(BaseModel):
    choices: list[SuggestionChoice] = Field(default_factory=list, max_length=suggestions.MAX_APPLIED)


def _utc_iso(value: datetime | None) -> str | None:
    """ISO 8601 in UTC. SQLite returns naive datetimes for timestamps written as UTC, so a naive value is UTC here."""
    if value is None:
        return None
    return (value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)).isoformat()


@router.post("/resume-versions/{resume_version_id}/save")
async def save_resume_version(
    resume_version_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    """#658 item 2: the member's deliberate Save of one built resume. Only this route sets saved_at. A build, an approval, a
    download or an application never does. The first Save is kept; a repeat changes nothing and returns the same time."""
    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Saved resumes", migration="0026"):
        entry = _get_resume_version_or_404(db, profile, resume_version_id, lock=True)
        if entry.saved_at is None:
            entry.saved_at = datetime.now(timezone.utc)
        saved_at = entry.saved_at
        db.commit()
    return {"resume_version_id": resume_version_id, "saved_at": _utc_iso(saved_at)}


@router.get("/resume-versions/{resume_version_id}/suggestions")
async def resume_version_suggestions(
    resume_version_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = _get_resume_version_or_404(db, profile, resume_version_id)
    flagged = _flagged_role_ids(db, profile)
    experiences = [
        {"title": e.title, "organization": e.organization, "description": e.description or ""}
        for e in db.query(Experience).filter_by(career_profile_id=profile.id).order_by(Experience.id).all()
        if e.id not in flagged
    ]
    data = entry.resume_data or {}
    return {
        "suggestions": suggestions.find_suggestions(data, data.get("term_report") or [], experiences),
        "applied": data.get("applied_suggestions") or [],
    }


@router.post("/resume-versions/{resume_version_id}/suggestions/apply")
async def apply_resume_version_suggestions(
    resume_version_id: int,
    req: ApplySuggestionsRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = _get_resume_version_or_404(db, profile, resume_version_id, lock=True)
    if _version_used_by_recorded_application(db, profile, resume_version_id):
        db.rollback()
        raise HTTPException(status_code=409, detail=RECORDED_VERSION_LOCKED)
    try:
        new_data = suggestions.apply_suggestions(entry.resume_data or {}, [c.model_dump() for c in req.choices], _build_profile_text(db, profile))
    except ValueError as e:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    entry.resume_data = new_data
    db.add(entry)
    db.commit()
    return _resume_version_to_dict(entry)


@router.post("/resume-versions/{resume_version_id}/suggestions/undo")
async def undo_resume_version_suggestions(
    resume_version_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = _get_resume_version_or_404(db, profile, resume_version_id, lock=True)
    if _version_used_by_recorded_application(db, profile, resume_version_id):
        db.rollback()
        raise HTTPException(status_code=409, detail=RECORDED_VERSION_LOCKED)
    entry.resume_data = suggestions.undo_suggestions(entry.resume_data or {})
    db.add(entry)
    db.commit()
    return _resume_version_to_dict(entry)


@router.get("/resume-versions/{resume_version_id}/download")
async def download_resume_version(
    resume_version_id: int,
    ats_mode: bool = False,
    template: str | None = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = _get_resume_version_or_404(db, profile, resume_version_id)

    try:
        docx_bytes = build_resume_bytes(entry.resume_data, ats_mode=ats_mode, template=template or _preferred_layout(db, profile))
    except Exception as e:
        raise internal_error(e, "build document")

    return Response(
        content=docx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers=attachment_headers(entry.resume_data.get("name"), "_Resume.docx"),
    )


@router.post("/resume-versions/{resume_version_id}/downloaded")
async def mark_resume_version_downloaded(
    resume_version_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    """The page calls this once a saved resume has reached the browser to save. The first confirmation is kept;
    a repeat leaves it as it was. Until migration 0012 is applied this answers 503 and says so."""
    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Download marks", migration="0012"):
        entry = _get_resume_version_or_404(db, profile, resume_version_id, lock=True)
        if entry.downloaded_at is None:
            entry.downloaded_at = datetime.now(timezone.utc)
            db.commit()
    return {"downloaded_at": entry.downloaded_at.isoformat()}


# --- Application tracker: jobs the candidate says they applied for. The app
# can't know they applied, so every row is entered by them (usually one click
# from the finished-resume screen). Ownership-scoped like everything else;
# linked scan/resume ids are checked against the profile, never trusted.

APPLICATION_STATUSES = ("applied", "no_response", "interview", "rejected", "offer")
_ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class ApplicationIn(BaseModel):
    job_title: Short
    company: Short | None = None
    applied_on: Tiny | None = None
    status: Tiny = "applied"
    notes: Long | None = None
    scan_history_id: int | None = None
    resume_version_id: int | None = None


def _application_to_dict(a: Application) -> dict:
    return {
        "id": a.id,
        "job_title": a.job_title,
        "company": a.company,
        "applied_on": a.applied_on,
        "status": a.status,
        "notes": a.notes,
        "scan_history_id": a.scan_history_id,
        "resume_version_id": a.resume_version_id,
        "status_updated_at": a.status_updated_at.isoformat() if a.status_updated_at else None,
        "created_at": a.created_at.isoformat() if a.created_at else None,
    }


def _validated_application_fields(db: Session, profile: CareerProfile, req: ApplicationIn) -> dict:
    title = req.job_title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="Please enter the job title.")
    if req.status not in APPLICATION_STATUSES:
        raise HTTPException(status_code=400, detail="That status isn’t one of the options.")
    applied_on = (req.applied_on or "").strip() or date.today().isoformat()
    if not _ISO_DATE.match(applied_on):
        raise HTTPException(status_code=400, detail="Please enter the date applied as a valid date.")
    scan = _validate_scan_history_id(db, profile, req.scan_history_id)
    resume_id = None
    if req.resume_version_id is not None:
        owned = db.query(ResumeVersion).filter_by(id=req.resume_version_id, career_profile_id=profile.id).one_or_none()
        if owned is None:
            raise HTTPException(status_code=400, detail="That resume no longer exists.")
        resume_id = owned.id
    return {
        "job_title": title,
        "company": (req.company or "").strip() or None,
        "applied_on": applied_on,
        "status": req.status,
        "notes": (req.notes or "").strip() or None,
        "scan_history_id": scan.id if scan else None,
        "resume_version_id": resume_id,
    }


@router.post("/applications")
async def create_application(
    req: ApplicationIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    fields = _validated_application_fields(db, profile, req)
    # C-52: a comparison started from a saved link must record its application through that link, which checks the approved
    # resume. Recording it here would bypass that check.
    if fields.get("scan_history_id") is not None:
        scan_row = db.get(ScanHistory, fields["scan_history_id"])
        linked_id = ((scan_row.result_data or {}) if scan_row is not None else {}).get("opportunity_id")
        if linked_id and db.query(Opportunity.id).filter_by(id=linked_id, career_profile_id=profile.id).first() is not None:
            raise HTTPException(status_code=409, detail="This job was compared from a saved link. Record the application from that saved job, so the approved resume is checked.")
    entry = Application(career_profile_id=profile.id, **fields)
    db.add(entry)
    db.commit()
    db.refresh(entry)
    return _application_to_dict(entry)


@router.get("/applications")
async def list_applications(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entries = (
        db.query(Application)
        .filter_by(career_profile_id=profile.id)
        .order_by(Application.applied_on.desc(), Application.id.desc())
        .all()
    )
    interviews = _interviews_by_application(db, [a.id for a in entries])
    return [{**_application_to_dict(a), "interviews": interviews.get(a.id, [])} for a in entries]


# --- Interviews (migration 0014): each round an application reaches the Interview stage gets a date and a time. Each one is
# owned through its application, which is checked against the profile first, the same as every other application route.

MAX_INTERVIEWS_PER_APPLICATION = 20
_ISO_TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


class ApplicationInterviewIn(BaseModel):
    scheduled_on: Tiny
    scheduled_time: Tiny
    interviewer: Short | None = None
    notes: Short | None = None


def _interview_to_dict(i: ApplicationInterview) -> dict:
    return {
        "id": i.id,
        "application_id": i.application_id,
        "scheduled_on": i.scheduled_on,
        "scheduled_time": i.scheduled_time,
        "interviewer": i.interviewer,
        "notes": i.notes,
        "created_at": i.created_at.isoformat() if i.created_at else None,
    }


def _interviews_by_application(db: Session, application_ids: list[int]) -> dict[int, list[dict]]:
    if not application_ids:
        return {}
    try:
        rows = (
            db.query(ApplicationInterview)
            .filter(ApplicationInterview.application_id.in_(application_ids))
            .order_by(ApplicationInterview.scheduled_on, ApplicationInterview.scheduled_time, ApplicationInterview.id)
            .all()
        )
    except (OperationalError, ProgrammingError):
        db.rollback()  # the interviews table is not migrated yet: the tracker still works, with no interview boxes
        return {}
    grouped: dict[int, list[dict]] = {}
    for row in rows:
        grouped.setdefault(row.application_id, []).append(_interview_to_dict(row))
    return grouped


def _validated_interview_fields(req: ApplicationInterviewIn) -> dict:
    scheduled_on = (req.scheduled_on or "").strip()
    try:
        valid_on = bool(_ISO_DATE.match(scheduled_on)) and date.fromisoformat(scheduled_on) is not None
    except ValueError:
        valid_on = False
    if not valid_on:
        raise HTTPException(status_code=400, detail="Please enter the interview date.")
    scheduled_time = (req.scheduled_time or "").strip()
    if not _ISO_TIME.match(scheduled_time):
        raise HTTPException(status_code=400, detail="Please enter the interview time.")
    return {
        "scheduled_on": scheduled_on,
        "scheduled_time": scheduled_time,
        "interviewer": (req.interviewer or "").strip() or None,
        "notes": (req.notes or "").strip() or None,
    }


@router.post("/applications/{application_id}/interviews")
async def add_application_interview(
    application_id: int,
    req: ApplicationInterviewIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = db.query(Application).filter_by(id=application_id, career_profile_id=profile.id).one_or_none()
    if entry is None:
        raise HTTPException(status_code=404, detail="Application not found.")
    fields = _validated_interview_fields(req)
    held = db.query(ApplicationInterview).filter_by(application_id=entry.id).count()
    if held >= MAX_INTERVIEWS_PER_APPLICATION:
        raise HTTPException(status_code=400, detail="This application already has the most interviews it can hold. Remove one first.")
    row = ApplicationInterview(application_id=entry.id, **fields)
    db.add(row)
    db.commit()
    db.refresh(row)
    return _interview_to_dict(row)


@router.put("/applications/{application_id}/interviews/{interview_id}")
async def update_application_interview(
    application_id: int,
    interview_id: int,
    req: ApplicationInterviewIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    # Changing an interview: its date, time, who it is with and notes. The round itself stays the same row.
    profile = get_career_profile_or_404(db, current_user)
    entry = db.query(Application).filter_by(id=application_id, career_profile_id=profile.id).one_or_none()
    if entry is None:
        raise HTTPException(status_code=404, detail="Application not found.")
    row = db.query(ApplicationInterview).filter_by(id=interview_id, application_id=entry.id).one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Interview not found.")
    fields = _validated_interview_fields(req)
    for key, value in fields.items():
        setattr(row, key, value)
    db.commit()
    db.refresh(row)
    return _interview_to_dict(row)


@router.delete("/applications/{application_id}/interviews/{interview_id}")
async def delete_application_interview(
    application_id: int,
    interview_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = db.query(Application).filter_by(id=application_id, career_profile_id=profile.id).one_or_none()
    if entry is None:
        raise HTTPException(status_code=404, detail="Application not found.")
    row = db.query(ApplicationInterview).filter_by(id=interview_id, application_id=entry.id).one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Interview not found.")
    db.delete(row)
    db.commit()
    return {"deleted": True}


@router.put("/applications/{application_id}")
async def update_application(
    application_id: int,
    req: ApplicationIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = db.query(Application).filter_by(id=application_id, career_profile_id=profile.id).with_for_update().one_or_none()
    if entry is None:
        raise HTTPException(status_code=404, detail="Application not found.")
    fields = _validated_application_fields(db, profile, req)
    # C-52: an application recorded from a saved job keeps the resume it was recorded with. Any change to its reference is refused,
    # including clearing it. Legacy applications (no saved job) are unaffected.
    if _application_recorded_from_job(db, entry) and fields.get("resume_version_id") != entry.resume_version_id:
        db.rollback()
        raise HTTPException(status_code=409, detail=RECORDED_REFERENCE_LOCKED)
    if fields["status"] != entry.status:
        entry.status_updated_at = datetime.now(timezone.utc)
    for key, value in fields.items():
        setattr(entry, key, value)
    db.commit()
    db.refresh(entry)
    return _application_to_dict(entry)


@router.delete("/applications/{application_id}")
async def delete_application(
    application_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    entry = db.query(Application).filter_by(id=application_id, career_profile_id=profile.id).one_or_none()
    if entry is None:
        raise HTTPException(status_code=404, detail="Application not found.")
    db.delete(entry)
    db.commit()
    return {"deleted": True}


# --- Career Profile basics (migration 0008): the name/contact line that heads a resume.
# Ownership comes only from the token: there is no profile or user id in the path or body.

class LinkIn(BaseModel):
    kind: str
    url: str
    label: str | None = None


class ProfileIn(BaseModel):
    display_name: str | None = None
    contact_line: str | None = None  # the joined line; an older client sends only this
    contact_city: str | None = None  # migration 0028 (#667): the three boxes, sent together by the current form
    contact_phone: str | None = None
    contact_email: str | None = None
    links: list[LinkIn] | None = None  # None: the saved links stay as they are


MAX_DISPLAY_NAME_CHARS = 200
MAX_CONTACT_LINE_CHARS = 400
LINK_KINDS = ("linkedin", "github", "website", "other")
MAX_PROFILE_LINKS = 5
MAX_LINK_URL_CHARS = 300
MAX_LINK_LABEL_CHARS = 40
NOT_A_WEB_ADDRESS = "That link does not look like a web address. Paste the full address."


def _profile_basics(profile: CareerProfile) -> dict:
    return {"display_name": profile.display_name, "contact_line": profile.contact_line}


# Structured contact boxes (migration 0028, #667): City, Phone and Email kept in their own columns. contact_line still holds the joined
# line, the same text as before, so the resume header, the status strip and the readable copy read it unchanged. A line saved before the
# migration has contact_fields_confirmed NULL: it is shown exactly as saved until the member saves the boxes.
CONTACT_BOXES = (("city", "City", 100), ("phone", "Phone", 40), ("email", "Email", 200))  # the form's own limits (login.html)
CONTACT_BOX_FIELDS = ("contact_city", "contact_phone", "contact_email")


def contact_join(city: str | None, phone: str | None, email: str | None) -> str | None:
    """The contact line kept for compatibility: the non-empty boxes in order, joined by ' | ' (joinContactLine in profileBasics.js)."""
    parts = [(value or "").strip() for value in (city, phone, email)]
    return " | ".join(part for part in parts if part) or None


def _sends_contact_boxes(req: ProfileIn) -> bool:
    return any(name in req.model_fields_set for name in CONTACT_BOX_FIELDS)


def _structured_contact_parts(req: ProfileIn) -> dict:
    """The three boxes as sent, trimmed; an empty box is stored as NULL. Raises 400 with a plain message when one is too long."""
    out = {}
    for key, label, limit in CONTACT_BOXES:
        value = (getattr(req, "contact_" + key) or "").strip()
        if len(value) > limit:
            raise HTTPException(status_code=400, detail=f"{label} is too long ({limit} characters max).")
        out[key] = value or None
    return out


def _write_contact_boxes(profile: CareerProfile, boxes: dict | None) -> None:
    """A save that sends the boxes stores all three and marks them confirmed. A save without them leaves the boxes as they are."""
    if boxes is None:
        return
    profile.contact_city = boxes["city"]
    profile.contact_phone = boxes["phone"]
    profile.contact_email = boxes["email"]
    profile.contact_fields_confirmed = True


def _saved_contact_boxes(db: Session, profile: CareerProfile) -> dict | None:
    """The saved boxes and whether the member confirmed them. None only when migration 0028 is verified missing: then no boxes exist and
    the saved line is shown as it is. Any other database failure raises a retry-safe 503."""
    try:
        return {
            "city": profile.contact_city,
            "phone": profile.contact_phone,
            "email": profile.contact_email,
            "confirmed": profile.contact_fields_confirmed is True,
        }
    except (OperationalError, ProgrammingError) as e:
        if _is_missing_schema(e):
            db.rollback()
            return None
        raise _unknown_state(db, e, "We couldn’t load your contact details right now. Please try again in a moment.") from e


def _contact_reply(db: Session, profile: CareerProfile) -> dict:
    """The contact fields that GET /profile and a save reply add. They appear only as the confirmed identity of the saved line: confirmed,
    and the line is exactly what the boxes join to. Any other line is a legacy line, shown as it is, and its response keeps the shape it had
    before migration 0028 (no contact_* key)."""
    boxes = _saved_contact_boxes(db, profile)
    if not (boxes and boxes["confirmed"] and (profile.contact_line or None) == contact_join(boxes["city"], boxes["phone"], boxes["email"])):
        return {}
    return {
        "contact_confirmed": True,
        "contact_city": boxes["city"],
        "contact_phone": boxes["phone"],
        "contact_email": boxes["email"],
    }


def clean_profile_links(items: list[LinkIn]) -> list[dict]:
    """Checks the links the person typed: a known kind, a web address (https is added when none is given), no duplicates,
    at most MAX_PROFILE_LINKS. Rows with no address are dropped. Raises 400 with a plain message."""
    out: list[dict] = []
    for item in items:
        kind = (item.kind or "").strip().lower()
        url = (item.url or "").strip()
        if not url:
            continue
        if kind not in LINK_KINDS:
            raise HTTPException(status_code=400, detail="Choose LinkedIn, GitHub, Website or Other for each link.")
        if len(url) > MAX_LINK_URL_CHARS:
            raise HTTPException(status_code=400, detail=f"A link is too long ({MAX_LINK_URL_CHARS} characters max).")
        if re.match(r"^[a-z][a-z0-9+.-]*:", url, re.I) and not re.match(r"^https?://", url, re.I):
            raise HTTPException(status_code=400, detail=NOT_A_WEB_ADDRESS)
        if not re.match(r"^https?://", url, re.I):
            url = "https://" + url
        try:
            host = urlsplit(url).hostname or ""
        except ValueError:
            host = ""
        if " " in url or "." not in host:
            raise HTTPException(status_code=400, detail=NOT_A_WEB_ADDRESS)
        label = None
        if kind == "other":
            label = (item.label or "").strip()
            if not label:
                raise HTTPException(status_code=400, detail="Name the other link, for example Portfolio.")
            if len(label) > MAX_LINK_LABEL_CHARS:
                raise HTTPException(status_code=400, detail=f"The link name is too long ({MAX_LINK_LABEL_CHARS} characters max).")
        if any(existing["url"] == url for existing in out):
            continue
        out.append({"kind": kind, "label": label, "url": url})
    if len(out) > MAX_PROFILE_LINKS:
        raise HTTPException(status_code=400, detail=f"Keep up to {MAX_PROFILE_LINKS} links.")
    return out


LINKS_RETRY = "We couldn’t load your saved links right now. Please try again in a moment."
PROFILE_SAVE_RETRY = "We couldn’t save your name, contact line and links right now. Please try again in a moment."


def _saved_links(db: Session, profile: CareerProfile) -> list[dict] | None:
    """The saved links, or None only when migration 0013 is verified missing (the name and contact line still load).
    Any other database failure raises a retry-safe 503: links are never dropped silently, and never shown as none."""
    try:
        return [dict(link) for link in (profile.profile_links or [])]
    except (OperationalError, ProgrammingError) as e:
        if _is_missing_schema(e):
            db.rollback()
            return None
        raise _unknown_state(db, e, LINKS_RETRY) from e


def _saved_professional(db: Session, profile: CareerProfile) -> dict | None:
    """The saved professional headline and summary. None only when migration 0016 is verified missing (not applied yet).
    Any other database failure raises a retry-safe 503: it is never shown as blank text or as a false 'not applied' note."""
    try:
        return {"headline": profile.professional_headline, "summary": profile.professional_summary}
    except (OperationalError, ProgrammingError) as e:
        if _is_missing_schema(e):
            db.rollback()
            return None
        raise _unknown_state(db, e, "We couldn’t load your headline and summary right now. Please try again in a moment.") from e


def header_contact(contact_line: str | None, links: list | None) -> str | None:
    """The one plain-text line a resume header prints: the contact line, then each saved link without its https://.
    A link already written in the contact line is not repeated."""
    base = (contact_line or "").strip()
    parts = [base] if base else []
    for link in links or []:
        shown = re.sub(r"^https?://(www\.)?", "", link.get("url") or "", flags=re.I).rstrip("/")
        if shown and shown.lower() not in base.lower():
            parts.append(shown)
    return " | ".join(parts) or None


@router.get("/profile")
async def get_profile(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Profile details"):
        out = _profile_basics(profile)
    out["links"] = _saved_links(db, profile)
    out.update(_saved_professional(db, profile) or {"headline": None, "summary": None})
    out.update(_contact_reply(db, profile))
    return out


@router.put("/profile")
async def update_profile(
    req: ProfileIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    display_name = (req.display_name or "").strip() or None
    # The three boxes (migration 0028, #667) win when the form sends them, and the line is then the one they join to. A save that sends only
    # contact_line (an older client) stores that line as it is and leaves the boxes alone.
    boxes = _structured_contact_parts(req) if _sends_contact_boxes(req) else None
    contact_line = contact_join(boxes["city"], boxes["phone"], boxes["email"]) if boxes else ((req.contact_line or "").strip() or None)
    if display_name and len(display_name) > MAX_DISPLAY_NAME_CHARS:
        raise HTTPException(status_code=400, detail=f"Name is too long ({MAX_DISPLAY_NAME_CHARS} characters max).")
    if contact_line and len(contact_line) > MAX_CONTACT_LINE_CHARS:
        raise HTTPException(status_code=400, detail=f"Contact line is too long ({MAX_CONTACT_LINE_CHARS} characters max).")
    links = clean_profile_links(req.links) if req.links is not None else None

    profile = get_career_profile_or_404(db, current_user)
    if links is None:
        # Name and contact line only: the saved links are not written, so they stay as they are.
        with schema_upgrade_guard(db, "Profile details"):
            profile.display_name = display_name
            profile.contact_line = contact_line
            _write_contact_boxes(profile, boxes)
            db.commit()
            db.refresh(profile)
            out = _profile_basics(profile)
        out["links"] = _saved_links(db, profile)
        out.update(_contact_reply(db, profile))
        return out
    # The name, contact line and links are one save (#572): one transaction, so all three are saved together or none is.
    # Two commits here would leave a new name and contact line saved beside the old links whenever the links write failed.
    profile.display_name = display_name
    profile.contact_line = contact_line
    _write_contact_boxes(profile, boxes)
    profile.profile_links = links
    try:
        db.commit()
    except (OperationalError, ProgrammingError) as e:
        if _is_missing_schema(e):
            db.rollback()
            raise HTTPException(
                status_code=503,
                detail="Profile details and links are not available yet: the database upgrade has not been applied.",
            ) from e
        raise _unknown_state(db, e, PROFILE_SAVE_RETRY) from e
    db.refresh(profile)
    out = _profile_basics(profile)
    out["links"] = links
    out.update(_contact_reply(db, profile))
    return out


# --- Professional headline and summary (migration 0016): written by the member on the dashboard, and only saved here.
# Its own route on purpose: the header save above never sends these fields, so it can never erase them. A field left
# blank or omitted keeps what is saved. Removing them takes an explicit clear. Nothing here generates or changes them.

PROFILE_HEADLINE_MAX = 120
PROFILE_SUMMARY_MAX = 1000
_HEADLINE_BAD_CHARS = re.compile(r"[\x00-\x1f\x7f]")  # any control character, tab included
_SUMMARY_BAD_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")  # line breaks and tabs are kept
BAD_TEXT_CHARS = "The text has characters we can’t save. Remove them and try again."


class ProfileSummaryIn(BaseModel):
    headline: str | None = None
    summary: str | None = None
    clear: bool = False  # True removes both; a blank field alone never does


def clean_professional_headline(text: str | None) -> str | None:
    """One line, plain text, at most PROFILE_HEADLINE_MAX characters. None means nothing was typed."""
    value = (text or "").strip()
    if not value:
        return None
    if "\n" in value or "\r" in value:
        raise HTTPException(status_code=400, detail="Keep the headline to one line.")
    if _HEADLINE_BAD_CHARS.search(value):
        raise HTTPException(status_code=400, detail=BAD_TEXT_CHARS)
    if len(value) > PROFILE_HEADLINE_MAX:
        raise HTTPException(status_code=400, detail=f"The headline is too long ({PROFILE_HEADLINE_MAX} characters max).")
    return value


def clean_professional_summary(text: str | None) -> str | None:
    """Plain text with its line breaks kept (Windows line ends become plain ones), at most PROFILE_SUMMARY_MAX characters."""
    value = (text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not value:
        return None
    if _SUMMARY_BAD_CHARS.search(value):
        raise HTTPException(status_code=400, detail=BAD_TEXT_CHARS)
    if len(value) > PROFILE_SUMMARY_MAX:
        raise HTTPException(status_code=400, detail=f"The summary is too long ({PROFILE_SUMMARY_MAX} characters max).")
    return value


@router.put("/profile/summary")
async def update_professional_summary(
    req: ProfileSummaryIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    if req.clear:
        headline = summary = None
    else:
        headline = clean_professional_headline(req.headline)
        summary = clean_professional_summary(req.summary)
        if headline is None and summary is None:
            raise HTTPException(status_code=400, detail="Write a headline or a summary to save. To remove both, choose Clear.")

    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Headline and summary", migration="0016"):
        # Read before anything is written: a verified missing migration writes nothing, and an unknown state refuses the save.
        before = _saved_professional(db, profile)
        if before is None:
            raise HTTPException(status_code=503, detail="Headline and summary are not available yet: the database upgrade has not been applied.")
        if req.clear:
            kept = {"headline": None, "summary": None}
        else:
            # A blank field keeps what is saved. The reply uses the values written by this save, not a read after it, so a failed
            # read can never show the member's saved text as blank.
            kept = {
                "headline": headline if headline is not None else before["headline"],
                "summary": summary if summary is not None else before["summary"],
            }
        profile.professional_headline = kept["headline"]
        profile.professional_summary = kept["summary"]
        db.commit()
    return kept


# --- Preferred resume layout (migration 0009): pick it once, every download menu starts on it.
# A separate route from /profile on purpose: until the upgrade is applied only this feature waits,
# the name/contact fields keep working. Ownership comes only from the token.

RESUME_LAYOUTS = ("classic", "modern", "traditional")


class ResumeLayoutIn(BaseModel):
    layout: str | None = None
    # Migration 0024: the layout revision this save was based on. Sent with an Idempotency-Key header, both or neither.
    expected_revision: StrictInt | None = Field(default=None, ge=0, le=2_000_000_000)


def _preferred_layout(db: Session, profile: CareerProfile) -> str:
    """The saved layout, or Classic when none is saved or the upgrade has not been applied yet.
    Never raises: a download must still work."""
    try:
        value = profile.preferred_resume_layout
    except (OperationalError, ProgrammingError):
        db.rollback()
        return "classic"
    return value if value in RESUME_LAYOUTS else "classic"


@router.get("/resume-layout")
async def get_resume_layout(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "The preferred resume layout", "0009"):
        # One SELECT reads the layout and its revision together. Both columns are deferred on the model, so reading them as
        # attributes ran two statements; a save that committed between them paired an old layout with a new revision, and a
        # later save based on that revision was accepted over the newer choice (#582 P1, reproduced on PostgreSQL 18.7).
        value, revision = (
            db.query(CareerProfile.preferred_resume_layout, CareerProfile.preferred_resume_layout_revision)
            .filter(CareerProfile.id == profile.id)
            .one()
        )
        return {"layout": value if value in RESUME_LAYOUTS else "classic", "revision": revision}


def _layout_outcome(layout: str, revision: int, replayed: bool = False) -> dict:
    out = {"layout": layout, "revision": revision}
    if replayed:
        out["replayed"] = True
    return out


def _layout_replay(receipt) -> dict:
    """The outcome recorded for a key whose layout write already committed: its revision and layout, read from the receipt."""
    revision_text, _, layout = (receipt.result_ref or "").partition(":")
    return _layout_outcome(layout if layout in RESUME_LAYOUTS else "classic", int(revision_text), replayed=True)


@router.put("/resume-layout")
async def update_resume_layout(
    req: ResumeLayoutIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
):
    layout = (req.layout or "").strip().lower() or "classic"
    if layout not in RESUME_LAYOUTS:
        raise HTTPException(status_code=400, detail="Choose one of: " + ", ".join(RESUME_LAYOUTS) + ".")
    profile = get_career_profile_or_404(db, current_user)
    stored = None if layout == "classic" else layout
    op_key = parse_operation_key(idempotency_key)
    expected = req.expected_revision

    if op_key is None and expected is None:
        # No key and no revision: the legacy last-writer save. It still advances the revision, under the row lock, so the
        # revision never stops moving, but it does not check it. Pilot clients send both (see the design proposal).
        with schema_upgrade_guard(db, "The preferred resume layout", "0009"):
            db.query(CareerProfile).filter_by(id=profile.id).update(
                {
                    CareerProfile.preferred_resume_layout: stored,
                    CareerProfile.preferred_resume_layout_revision: CareerProfile.preferred_resume_layout_revision + 1,
                },
                synchronize_session=False,
            )
            # Read inside the same transaction: the UPDATE holds the row, so this is exactly the revision this save produced.
            new_revision = db.query(CareerProfile.preferred_resume_layout_revision).filter_by(id=profile.id).scalar()
            db.commit()
            return _layout_outcome(layout, new_revision)

    if op_key is None or expected is None:
        raise HTTPException(status_code=400, detail="This layout change could not be checked. Reload the page and try again.")

    owner_id = current_user.id
    try:
        with schema_upgrade_guard(db, "Skill and layout saves", "0024"):
            digest = payload_digest(ROUTE_LAYOUT_SET, {"layout": layout, "expected_revision": expected})
            receipt = find_receipt(db, owner_id, op_key)
            if receipt is not None:
                check_same_request(receipt, ROUTE_LAYOUT_SET, digest)
                return _layout_replay(receipt)
            # Compare and set: the write happens only if the stored revision is still the one this save was based on.
            # A stale or delayed save matches no row and writes nothing.
            matched = (
                db.query(CareerProfile)
                .filter(CareerProfile.id == profile.id, CareerProfile.preferred_resume_layout_revision == expected)
                .update(
                    {
                        CareerProfile.preferred_resume_layout: stored,
                        CareerProfile.preferred_resume_layout_revision: CareerProfile.preferred_resume_layout_revision + 1,
                    },
                    synchronize_session=False,
                )
            )
            if matched == 0:
                db.rollback()
                # A request with the same key may have committed while this one waited for the row lock. Its receipt is the
                # answer, not a conflict: a replay, with nothing written here.
                winner = find_receipt(db, owner_id, op_key)
                if winner is not None:
                    check_same_request(winner, ROUTE_LAYOUT_SET, digest)
                    return _layout_replay(winner)
                current_layout, current_revision = (
                    db.query(CareerProfile.preferred_resume_layout, CareerProfile.preferred_resume_layout_revision)
                    .filter_by(id=profile.id)
                    .one()
                )
                raise CodedRefusal(
                    409, CODE_LAYOUT_CHANGED,
                    "The resume layout was changed in another tab or on another device, so this change was not saved. "
                    "Your choice is still on the page. Check the saved layout before you choose again.",
                    layout=current_layout if current_layout in RESUME_LAYOUTS else "classic",
                    revision=current_revision,
                )
            new_revision = expected + 1
            try:
                add_receipt(db, owner_id, op_key, ROUTE_LAYOUT_SET, digest, result_ref=f"{new_revision}:{layout}")
                db.commit()
            except IntegrityError:
                db.rollback()
                winner = resolve_after_conflict(db, owner_id, op_key, ROUTE_LAYOUT_SET, digest)
                return _layout_replay(winner)
            return _layout_outcome(layout, new_revision)
    except CodedRefusal as refusal:
        db.rollback()
        return refusal.response()


@router.get("/operations/{op_key}")
async def get_operation_receipt(
    op_key: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    """The authoritative answer for a save key, for the signed-in owner only (migration 0024). A receipt exists only when its
    write committed, so finding one means the save happened. An unknown key and another person's key get the same 404."""
    key = parse_operation_key(op_key)
    with schema_upgrade_guard(db, "Skill and layout saves", "0024"):
        receipt = find_receipt(db, current_user.id, key) if key else None
        if receipt is None:
            raise HTTPException(status_code=404, detail="No saved change was recorded under that key for this account.")
        if receipt.route == ROUTE_LAYOUT_SET:
            revision_text, _, layout = (receipt.result_ref or "").partition(":")
            return {"route": receipt.route, "saved": True, "revision": int(revision_text), "layout": layout}
        skill_id = int(receipt.result_ref)
        present = (
            db.query(Skill.id)
            .join(CareerProfile, Skill.career_profile_id == CareerProfile.id)
            .filter(Skill.id == skill_id, CareerProfile.user_id == current_user.id)
            .first()
        ) is not None
        return {"route": receipt.route, "saved": True, "skill_id": skill_id, "skill_present": present}


# --- Languages (migration 0008) ------------------------------------------------

class LanguageIn(BaseModel):
    name: Short
    proficiency: Tiny | None = None


def _language_to_dict(entry: Language) -> dict:
    return {
        "id": entry.id,
        "name": entry.name,
        "proficiency": entry.proficiency,
        "source": entry.source,
        "created_at": entry.created_at.isoformat() if entry.created_at else None,
    }


def _get_language_or_404(db: Session, profile: CareerProfile, language_id: int) -> Language:
    entry = db.query(Language).filter_by(id=language_id, career_profile_id=profile.id).one_or_none()
    if entry is None:
        raise HTTPException(status_code=404, detail="Language not found.")
    return entry


@router.get("/languages")
async def list_languages(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Languages"):
        entries = db.query(Language).filter_by(career_profile_id=profile.id).order_by(Language.created_at, Language.id).all()
        return [_language_to_dict(e) for e in entries]


@router.post("/languages")
async def create_language(
    req: LanguageIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    name = req.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Language name is required.")

    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Languages"):
        entry = Language(
            career_profile_id=profile.id,
            name=name,
            proficiency=(req.proficiency or "").strip() or None,
        )
        db.add(entry)
        db.commit()
        db.refresh(entry)
        return _language_to_dict(entry)


@router.put("/languages/{language_id}")
async def update_language(
    language_id: int,
    req: LanguageIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    name = req.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Language name is required.")

    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Languages"):
        entry = _get_language_or_404(db, profile, language_id)
        entry.name = name
        entry.proficiency = (req.proficiency or "").strip() or None
        db.commit()
        db.refresh(entry)
        return _language_to_dict(entry)


@router.delete("/languages/{language_id}")
async def delete_language(
    language_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    profile = get_career_profile_or_404(db, current_user)
    with schema_upgrade_guard(db, "Languages"):
        entry = _get_language_or_404(db, profile, language_id)
        db.delete(entry)
        db.commit()
        return {"deleted": True}


def _opportunity_export(o: Opportunity) -> dict:
    """Stored fields of a saved job link, as the member owns them. No server fetch, no derived state."""
    return {
        "id": o.id, "title": o.title, "employer": o.employer, "job_url": o.job_url, "location_text": o.location_text,
        "work_arrangement": o.work_arrangement, "employment_type": o.employment_type, "base_min": o.base_min,
        "base_max": o.base_max, "base_period": o.base_period, "pay_note": o.pay_note, "state": o.state,
        "dismiss_reason": o.dismiss_reason, "last_verified_on": o.last_verified_on, "notes": o.notes,
        "application_id": o.application_id, "approved_resume_version_id": o.approved_resume_version_id,
        "approved_resume_hash": o.approved_resume_hash,
        "follow_up_on": o.follow_up_on,
        "created_at": o.created_at.isoformat() if o.created_at else None,
        "updated_at": o.updated_at.isoformat() if o.updated_at else None,
    }


def _without_unconfirmed_roles(data: dict) -> dict:
    """For employer-facing output: drop roles that still need confirmation, and skills tied to them. Nothing else changes."""
    flagged = {e["id"] for e in data.get("experiences", []) if e.get("needs_confirmation")}
    out = dict(data)
    out["experiences"] = [e for e in data.get("experiences", []) if e["id"] not in flagged]
    out["skills"] = [sk for sk in data.get("skills", []) if sk.get("experience_id") not in flagged]
    return out


EXPORT_RETRY = "We couldn’t include everything in your export right now, so we didn’t create it. Please try again in a few minutes."


def _read_export_part(db: Session, label: str, read) -> tuple[list, bool]:
    """Reads one optional part of the export: (rows, unavailable). A table the database verifies is missing (its migration is not
    applied yet) gives no rows and is reported as unavailable, so the export says so. Any other failure refuses the whole export
    with a retry-safe 503: a partial export must never look complete, and no database text reaches the member."""
    try:
        return read(), False
    except Exception as e:
        if isinstance(e, (OperationalError, ProgrammingError)) and _is_missing_schema(e):
            db.rollback()
            logger.error("Export: %s not available (run `alembic upgrade head`): %s", label, e.__class__.__name__)
            return [], True
        raise _unknown_state(db, e, EXPORT_RETRY) from e


def _collect_export(db: Session, profile: CareerProfile) -> dict:
    """Everything saved for this profile, as plain data. Shared by the data-file backup and the readable copy,
    so the two can never disagree about what is saved. Roles that need confirmation are included, flagged."""
    ready = _confirmation_ready(db)
    experiences = db.query(Experience).filter_by(career_profile_id=profile.id).order_by(Experience.created_at.desc()).all()
    education = db.query(Education).filter_by(career_profile_id=profile.id).all()
    certifications = db.query(Certification).filter_by(career_profile_id=profile.id).all()
    skills = db.query(Skill).filter_by(career_profile_id=profile.id).all()
    scans = db.query(ScanHistory).filter_by(career_profile_id=profile.id).order_by(ScanHistory.created_at.desc()).all()
    resumes = db.query(ResumeVersion).filter_by(career_profile_id=profile.id).order_by(ResumeVersion.created_at.desc()).all()

    # Each part below: a verified missing table is labeled in the export; any other failure refuses the export (see _read_export_part).
    applications, applications_unavailable = _read_export_part(
        db, "applications",
        lambda: db.query(Application).filter_by(career_profile_id=profile.id).order_by(Application.applied_on.desc()).all(),
    )

    # Saved job links (C-52), and the exact documents approved for them (C-52 F07), with the content they were made from.
    opportunities, opportunities_unavailable = _read_export_part(
        db, "opportunities",
        lambda: db.query(Opportunity).filter_by(career_profile_id=profile.id).order_by(Opportunity.created_at.desc(), Opportunity.id.desc()).all(),
    )
    approved_documents, approved_documents_unavailable = _read_export_part(
        db, "opportunity_documents",
        lambda: db.query(OpportunityDocument).filter_by(career_profile_id=profile.id).order_by(OpportunityDocument.id).all(),
    )

    # Languages need migration 0008. If it has not been applied, say so in the backup itself
    # (and in the log) rather than silently exporting an empty list.
    languages_unavailable = False
    try:
        languages = db.query(Language).filter_by(career_profile_id=profile.id).order_by(Language.created_at, Language.id).all()
    except (OperationalError, ProgrammingError) as e:
        db.rollback()
        if not any(h in str(e).lower() for h in _MISSING_SCHEMA_HINTS):
            raise
        logger.error("Export: languages table missing (run `alembic upgrade head`): %s", e.__class__.__name__)
        languages, languages_unavailable = [], True

    # Volunteer service records (migration 0018): not migrated yet -> the backup still works, and says so.
    volunteer_unavailable = False
    try:
        volunteer = db.query(VolunteerService).filter_by(career_profile_id=profile.id).order_by(VolunteerService.id).all()
    except (OperationalError, ProgrammingError) as e:
        db.rollback()
        if not any(h in str(e).lower() for h in _MISSING_SCHEMA_HINTS):
            raise
        logger.error("Export: volunteer_services table missing (run `alembic upgrade head`): %s", e.__class__.__name__)
        volunteer, volunteer_unavailable = [], True

    # Military service records (migration 0019): same rule. Not migrated yet -> the backup still works, and says so.
    military_unavailable = False
    try:
        military = db.query(MilitaryService).filter_by(career_profile_id=profile.id).order_by(MilitaryService.id).all()
    except (OperationalError, ProgrammingError) as e:
        db.rollback()
        if not any(h in str(e).lower() for h in _MISSING_SCHEMA_HINTS):
            raise
        logger.error("Export: military_services table missing (run `alembic upgrade head`): %s", e.__class__.__name__)
        military, military_unavailable = [], True

    result = {
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "applications": [_application_to_dict(a) for a in applications],
        "opportunities": [_opportunity_export(o) for o in opportunities],
        "approved_documents": [
            {"opportunity_id": d.opportunity_id, "job_title": next((o.title for o in opportunities if o.id == d.opportunity_id), None),
             "resume_version_id": d.resume_version_id, "layout": d.layout, "template": d.template,
             "ats_mode": bool(d.ats_mode), "renderer": d.renderer, "content_sha256": d.content_sha256,
             "created_at": d.created_at.isoformat() if d.created_at else None, "resume_snapshot": d.resume_snapshot,
             "docx_base64": base64.b64encode(d.docx).decode("ascii")}
            for d in approved_documents
        ],
        "experiences": [_experience_to_dict(e, ready) for e in experiences],
        "education": [_education_to_dict(e) for e in education],
        "certifications": [_certification_to_dict(c) for c in certifications],
        "skills": [_skill_to_dict(s) for s in skills],
        "scan_history": [_scan_history_to_dict(s) for s in scans],
        "languages": [_language_to_dict(l) for l in languages],
        "resume_versions": [_resume_version_to_dict(v) for v in resumes],
    }
    # Professional headline and summary (migration 0016): part of the backup. Before the upgrade, say so in the backup.
    professional = _saved_professional(db, profile)
    result["professional_profile"] = professional or {"headline": None, "summary": None}
    if professional is None:
        result["professional_profile_unavailable"] = "The headline and summary could not be included: the database upgrade has not been applied."
    if languages_unavailable:
        result["languages_unavailable"] = "Languages could not be included: the database upgrade has not been applied."
    result["volunteer_services"] = [_volunteer_to_dict(v) for v in volunteer]
    if volunteer_unavailable:
        result["volunteer_services_unavailable"] = "Volunteer service records could not be included: the database upgrade has not been applied."
    result["military_services"] = [_military_to_dict(m) for m in military]
    if military_unavailable:
        result["military_services_unavailable"] = "Military service records could not be included: the database upgrade has not been applied."
    if applications_unavailable:
        result["applications_unavailable"] = "Applications you are tracking could not be included: the database upgrade has not been applied."
    if opportunities_unavailable:
        result["opportunities_unavailable"] = "Saved job links could not be included: the database upgrade has not been applied."
    if approved_documents_unavailable:
        result["approved_documents_unavailable"] = "Approved resume documents for saved jobs could not be included: the database upgrade has not been applied."
    return result


@router.get("/export")
async def export_career_profile(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    """A full, unfiltered snapshot of everything in the Career Profile -
    a backup the candidate can keep before manually cleaning up their own
    data (merging duplicates, moving misattributed evidence, etc.), not a
    resume and not something generated/polished."""
    profile = get_career_profile_or_404(db, current_user)
    return _collect_export(db, profile)


@router.get("/export/readable")
async def export_career_profile_readable(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session),
):
    """The same snapshot as /export, laid out as a Word document a person can read or print. Only what is saved,
    only the caller's own records (the profile comes from the verified token, like every route here)."""
    profile = get_career_profile_or_404(db, current_user)
    data = _without_unconfirmed_roles(_collect_export(db, profile))
    try:
        name, contact = profile.display_name, profile.contact_line
    except (OperationalError, ProgrammingError) as e:
        if not _is_missing_schema(e):
            raise _unknown_state(db, e, EXPORT_RETRY) from e
        db.rollback()  # resume-header columns need migration 0008: the copy says so in its header instead of guessing
        name = contact = None
        data["header_unavailable"] = "Your name and contact line could not be included: the database upgrade has not been applied."
    links = _saved_links(db, profile)
    if links is None:
        data["links_unavailable"] = "Your saved links could not be included: the database upgrade has not been applied."
    contact = header_contact(contact, links)
    try:
        docx_bytes = build_profile_copy_bytes(data, name, contact)
    except Exception as e:
        logger.error("Readable profile copy failed: %s", e.__class__.__name__)
        raise HTTPException(status_code=500, detail="We couldn’t build your readable copy. Please try again.")
    filename = f"My_Career_Profile_{datetime.now(timezone.utc).strftime('%Y-%m-%d')}.docx"
    return Response(
        content=docx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


class DeleteAccountIn(BaseModel):
    confirm: Tiny


DELETE_CONFIRM_WORD = "DELETE"


def _delete_rows(db: Session, model, **filters) -> int:
    """Bulk-delete rows. A table that does not exist yet (migrations are applied by hand) counts as 0. It is
    looked for up front, with no savepoint, so the whole deletion stays one plain transaction on any database."""
    if not inspect(db.connection()).has_table(model.__tablename__):
        return 0
    return db.query(model).filter_by(**filters).delete(synchronize_session=False)


@router.post("/account/delete")
def delete_my_account(
    body: DeleteAccountIn,
    current_user: User = Depends(get_current_user),
    claims: dict = Depends(get_verified_claims),
    db: Session = Depends(get_db_session),
):
    """Permanently erase the signed-in person's saved data and their account row here. Whose data this is comes only
    from the verified token (like every route in this file). The person must send the word DELETE so a stray
    request cannot do it. It is a POST (not DELETE) because some proxies drop bodies on DELETE. The browser then
    removes the sign-in account itself; this route never sees or needs the password.

    Order matters: children before parents (skills point at roles, resumes at scans). Everything happens in one
    transaction, so it is all erased or none of it is."""
    if body.confirm.strip() != DELETE_CONFIRM_WORD:
        raise HTTPException(status_code=400, detail=f"To delete everything, send the word {DELETE_CONFIRM_WORD}.")
    # The identity this request was authenticated as, read before any wait (#638: the wait can take a while).
    user_id = current_user.id
    subject = current_user.cognito_sub
    # #636: take the same per-person lock as sign-in before anything is read for deletion or deleted. When sign-in had to create
    # the account in its own transaction, that commit released the lock, so it is taken again here (re-entry in one transaction is a no-op).
    # #638: the wait is bounded. If it runs out, nothing has been read or written yet: roll back and answer 503.
    try:
        erasure.lock_identity(db, subject)
    except erasure.IdentityLockTimeout as e:
        db.rollback()
        raise HTTPException(status_code=503, detail="Account deletion is busy right now. Nothing was deleted. Please try again in a moment.") from e
    # #635: the erasure marker must be able to exist before anything is deleted, so an erasure never happens without it.
    if not erasure.marker_table_present(db):
        raise HTTPException(status_code=503, detail="Account deletion is not available on this server yet. Nothing was deleted.")
    # #638: the sign-in was checked earlier, and a provisioning commit in that check releases the lock. So the sign-in and the account
    # are checked again here, under the lock, before anything is deleted or recorded. A stale sign-in is refused, with nothing moved.
    try:
        erasure.revalidate_erasure_request(db, subject, claims, user_id)
    except erasure.StaleSignIn as e:
        db.rollback()
        raise HTTPException(status_code=401, detail="This sign-in is no longer valid. Sign in again to continue. Nothing was deleted.") from e

    counts = {}
    profile_id = db.query(CareerProfile.id).filter_by(user_id=user_id).scalar()
    if profile_id is not None:
        for key, model in (
            ("opportunity_documents", OpportunityDocument), ("opportunities", Opportunity), ("applications", Application), ("resume_versions", ResumeVersion), ("scan_history", ScanHistory),
            ("skills", Skill), ("experiences", Experience), ("education", Education),
            ("certifications", Certification), ("languages", Language), ("volunteer_services", VolunteerService), ("military_services", MilitaryService), ("resume_answer_drafts", ResumeAnswerDraft), ("drafts", ResumeIngestionDraft),
        ):
            counts[key] = _delete_rows(db, model, career_profile_id=profile_id)
        db.query(CareerProfile).filter_by(id=profile_id).delete(synchronize_session=False)
    # Operation receipts (migration 0024) belong to the owner and go with the account. The table may not exist yet.
    counts["operation_receipts"] = _delete_rows(db, CareerOperationReceipt, owner_user_id=user_id)
    db.query(User).filter_by(id=user_id).delete(synchronize_session=False)
    # Same transaction as the deletion: either the data, the account row and the marker all go, or none of them does.
    erasure.record_erasure(db, subject, erasure.utc_now())
    db.commit()
    db.expunge_all()
    logger.info("Account and saved data deleted by their owner (internal id %s): %s", user_id, counts)
    return {"deleted": True, "counts": counts}
