"""
Career Profile data model - still a small, deliberately incomplete subset
of docs/CAREER_PROFILE_ARCHITECTURE_AUDIT.md Section 13's full proposed
schema, grown one vertical slice at a time per that document's locked
sequence (Decision 4: Account -> Career Profile -> Manual CRUD -> Resume
ingestion -> Evidence verification). Account and Career Profile/consent
are live; Experience is the first Manual CRUD entity.
"""
import secrets
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, JSON, LargeBinary, String, UniqueConstraint, false, text
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from db import Base


def new_interview_revision() -> str:
    """A fresh, unpredictable revision for a resume-interview draft (PR #74, S5). It is random, never derived from the
    content or the clock, so an identical replacement still gets a different value."""
    return secrets.token_urlsafe(16)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    cognito_sub: Mapped[str | None] = mapped_column(String, unique=True, nullable=True)
    # Nullable/unset for now - email isn't captured at signup yet
    # (get_current_user() only auto-provisions cognito_sub on a
    # first-seen token; capturing email is separate, not-yet-built work).
    email: Mapped[str | None] = mapped_column(String, nullable=True)
    consent_given_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    career_profile: Mapped["CareerProfile"] = relationship(back_populates="user", uselist=False)


class AccountErasureMarker(Base):
    """#635: one row per erased person, so a sign-in made before the erasure cannot act for that person again.

    Holds a SHA-256 digest of the Cognito subject (never the subject) and the server time of the latest erasure. It applies
    only for auth.erasure.ERASURE_MARKER_WINDOW and is pruned by the next erasure. No scheduled job reads or deletes it."""
    __tablename__ = "account_erasure_markers"

    subject_digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    erased_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class CareerProfile(Base):
    __tablename__ = "career_profiles"
    # Do not ask the database to RETURN server-generated values on INSERT: that would name the
    # migration-0008 columns and break creating a profile on a not-yet-upgraded database.
    __mapper_args__ = {"eager_defaults": False}

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    # Resume-header basics (migration 0008). Deferred (never selected unless asked
    # for) and given a server-side NULL default (never inserted unless set), so every
    # existing query and every new CareerProfile row keeps working on a database that
    # has not been upgraded yet; only the /profile routes read or write them.
    display_name: Mapped[str | None] = mapped_column(String, nullable=True, deferred=True, server_default=text("NULL"))
    contact_line: Mapped[str | None] = mapped_column(String, nullable=True, deferred=True, server_default=text("NULL"))
    # Structured contact boxes (migration 0028, #667): City, Phone and Email kept apart, and whether the member confirmed them. NULL for every
    # row saved before that migration, so those rows keep their contact_line as it is. contact_line stays the joined line for compatibility.
    contact_city: Mapped[str | None] = mapped_column(String, nullable=True, deferred=True, server_default=text("NULL"))
    contact_phone: Mapped[str | None] = mapped_column(String, nullable=True, deferred=True, server_default=text("NULL"))
    contact_email: Mapped[str | None] = mapped_column(String, nullable=True, deferred=True, server_default=text("NULL"))
    contact_fields_confirmed: Mapped[bool | None] = mapped_column(Boolean, nullable=True, deferred=True, server_default=text("NULL"))
    profile_links: Mapped[list | None] = mapped_column(JSON, nullable=True, deferred=True)  # migration 0013: [{kind, label, url}]
    # Professional headline and summary (migration 0016), member-written only. Same safety treatment: only the
    # /profile/summary route, GET /profile and the data export read or write them.
    professional_headline: Mapped[str | None] = mapped_column(String, nullable=True, deferred=True, server_default=text("NULL"))
    professional_summary: Mapped[str | None] = mapped_column(String, nullable=True, deferred=True, server_default=text("NULL"))
    # Preferred resume layout (migration 0009), same safety treatment: only /resume-layout and the
    # download route read or write it, so everything else works before the upgrade is applied.
    preferred_resume_layout: Mapped[str | None] = mapped_column(String, nullable=True, deferred=True, server_default=text("NULL"))
    # Layout revision (migration 0024, #578/#580): a monotonic counter bumped by every successful layout write. Deferred for the
    # same reason: only the /resume-layout routes read or write it, so every other route works before the upgrade is applied.
    # No Python-side default: an INSERT must not name this column, or every new profile fails before the upgrade.
    preferred_resume_layout_revision: Mapped[int] = mapped_column(Integer, nullable=False, deferred=True, server_default=text("0"))

    user: Mapped["User"] = relationship(back_populates="career_profile")
    experiences: Mapped[list["Experience"]] = relationship(back_populates="career_profile")
    education_entries: Mapped[list["Education"]] = relationship(back_populates="career_profile")
    certifications: Mapped[list["Certification"]] = relationship(back_populates="career_profile")
    languages: Mapped[list["Language"]] = relationship(back_populates="career_profile")
    skills: Mapped[list["Skill"]] = relationship(back_populates="career_profile")
    scan_histories: Mapped[list["ScanHistory"]] = relationship(back_populates="career_profile")
    resume_versions: Mapped[list["ResumeVersion"]] = relationship(back_populates="career_profile")


class Experience(Base):
    __tablename__ = "experiences"
    # Same rule as CareerProfile: never ask the database to RETURN the migration-0017 server defaults on INSERT, or a
    # database that has not been upgraded yet would refuse to create a role.
    __mapper_args__ = {"eager_defaults": False}

    id: Mapped[int] = mapped_column(primary_key=True)
    career_profile_id: Mapped[int] = mapped_column(ForeignKey("career_profiles.id"))
    title: Mapped[str] = mapped_column(String)
    organization: Mapped[str] = mapped_column(String)
    location: Mapped[str | None] = mapped_column(String, nullable=True)
    # Free-text dates for now (matches resume_builder.py's existing
    # "MM/YY - MM/YY" convention) rather than a Date type - avoids forcing
    # every hand-entered role into a strict calendar date this early.
    start_date: Mapped[str | None] = mapped_column(String, nullable=True)
    end_date: Mapped[str | None] = mapped_column(String, nullable=True)
    description: Mapped[str | None] = mapped_column(String, nullable=True)
    source: Mapped[str] = mapped_column(String, default="manual")
    verified: Mapped[bool] = mapped_column(default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # Needs-confirmation state (migration 0017): a role that is incomplete or disputed. Deferred and server-defaulted, like
    # the 0016 columns, so a database without the upgrade still reads roles. While flagged, the role may store a blank
    # title or organization (as ""), and it is kept out of AI context, résumé, download and LinkedIn output. Reasons:
    # incomplete | disputed | dates_uncertain. Routes check the upgrade (career/routes.py _confirmation_ready) first.
    needs_confirmation: Mapped[bool] = mapped_column(Boolean, nullable=False, deferred=True, server_default=false())
    confirmation_reason: Mapped[str | None] = mapped_column(String, nullable=True, deferred=True, server_default=text("NULL"))

    career_profile: Mapped["CareerProfile"] = relationship(back_populates="experiences")
    skills: Mapped[list["Skill"]] = relationship(back_populates="experience")


class Skill(Base):
    """A confirmed skill on the Career Profile - deliberately one table,
    not the full Skill/ExperienceSkill split the architecture doc
    describes for a shared canonical taxonomy (Section 13), since that's
    future/Phase 5+ scope this project isn't building yet. Supports both
    ways a skill gets added, per Yovana's own request:
      - tied to a specific role, with source_text capturing HOW it was
        used (experience_id set, source_text set) - including
        non-standard/custom skills that wouldn't be on any pre-built
        list, not just a fixed taxonomy checkbox;
      - a flat addition straight to the general skill list, no story
        required (experience_id and source_text both null).
    """
    __tablename__ = "skills"

    id: Mapped[int] = mapped_column(primary_key=True)
    career_profile_id: Mapped[int] = mapped_column(ForeignKey("career_profiles.id"))
    experience_id: Mapped[int | None] = mapped_column(ForeignKey("experiences.id"), nullable=True)
    name: Mapped[str] = mapped_column(String)
    source_text: Mapped[str | None] = mapped_column(String, nullable=True)
    source: Mapped[str] = mapped_column(String, default="manual")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    career_profile: Mapped["CareerProfile"] = relationship(back_populates="skills")
    experience: Mapped["Experience | None"] = relationship(back_populates="skills")


class CareerOperationReceipt(Base):
    """A durable record that a keyed save happened (migration 0024, #578/#580). One row per owner and client-generated key.

    Privacy: it holds the owner, the route name, a keyed digest of the request (HMAC-SHA-256, never the text itself) and a short
    result reference (a skill id, or a layout revision and layout name). It holds no skill text and no resume text. It is removed
    with the owner's account. Retention and expiry are NOT set here: the window is a founder decision (see the migration).
    """
    __tablename__ = "career_operation_receipts"
    __table_args__ = (UniqueConstraint("owner_user_id", "op_key", name="uq_career_operation_receipts_owner_key"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    owner_user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    op_key: Mapped[str] = mapped_column(String(64), nullable=False)
    route: Mapped[str] = mapped_column(String(32), nullable=False)
    payload_digest: Mapped[str] = mapped_column(String(64), nullable=False)
    result_ref: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Education(Base):
    __tablename__ = "education"

    id: Mapped[int] = mapped_column(primary_key=True)
    career_profile_id: Mapped[int] = mapped_column(ForeignKey("career_profiles.id"))
    institution: Mapped[str] = mapped_column(String)
    degree: Mapped[str | None] = mapped_column(String, nullable=True)
    field_of_study: Mapped[str | None] = mapped_column(String, nullable=True)
    graduation_date: Mapped[str | None] = mapped_column(String, nullable=True)
    source: Mapped[str] = mapped_column(String, default="manual")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    career_profile: Mapped["CareerProfile"] = relationship(back_populates="education_entries")


class Certification(Base):
    __tablename__ = "certifications"

    id: Mapped[int] = mapped_column(primary_key=True)
    career_profile_id: Mapped[int] = mapped_column(ForeignKey("career_profiles.id"))
    name: Mapped[str] = mapped_column(String)
    issuer: Mapped[str | None] = mapped_column(String, nullable=True)
    date: Mapped[str | None] = mapped_column(String, nullable=True)
    source: Mapped[str] = mapped_column(String, default="manual")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    career_profile: Mapped["CareerProfile"] = relationship(back_populates="certifications")


class Language(Base):
    """A spoken/written language on the Career Profile (migration 0008). Free-text
    proficiency, e.g. "Native", "Professional working proficiency"."""
    __tablename__ = "languages"

    id: Mapped[int] = mapped_column(primary_key=True)
    career_profile_id: Mapped[int] = mapped_column(ForeignKey("career_profiles.id"))
    name: Mapped[str] = mapped_column(String)
    proficiency: Mapped[str | None] = mapped_column(String, nullable=True)
    source: Mapped[str] = mapped_column(String, default="manual")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    career_profile: Mapped["CareerProfile"] = relationship(back_populates="languages")


class VolunteerService(Base):
    """One unpaid volunteer service record (migration 0018). Kept apart from paid roles: it is never an Experience row and is
    never counted as employment. transferable_skills is a list of {skill, evidence}, where evidence is wording copied from this
    record's own duties or achievements. Reaches a LinkedIn draft only when include_in_linkedin is on. Owned by the career profile.
    """
    __tablename__ = "volunteer_services"

    id: Mapped[int] = mapped_column(primary_key=True)
    career_profile_id: Mapped[int] = mapped_column(ForeignKey("career_profiles.id"), index=True)
    organization: Mapped[str] = mapped_column(String)
    role: Mapped[str] = mapped_column(String)
    start_date: Mapped[str | None] = mapped_column(String, nullable=True)
    end_date: Mapped[str | None] = mapped_column(String, nullable=True)
    duties: Mapped[str | None] = mapped_column(String, nullable=True)
    achievements: Mapped[str | None] = mapped_column(String, nullable=True)
    transferable_skills: Mapped[list | None] = mapped_column(JSON, nullable=True)
    include_in_linkedin: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class MilitaryService(Base):
    """One optional military service record (migration 0019). Kept apart from paid roles and from volunteer service: it is never
    an Experience or VolunteerService row and is never counted as employment. There is no rank field. transferable_skills is a
    list of {skill, evidence}, where evidence is wording copied from this record's own duties or achievements. Reaches a LinkedIn
    draft only when include_in_linkedin is on. Owned by the career profile.
    """
    __tablename__ = "military_services"

    id: Mapped[int] = mapped_column(primary_key=True)
    career_profile_id: Mapped[int] = mapped_column(ForeignKey("career_profiles.id"), index=True)
    organization: Mapped[str] = mapped_column(String)
    role: Mapped[str] = mapped_column(String)
    start_date: Mapped[str | None] = mapped_column(String, nullable=True)
    end_date: Mapped[str | None] = mapped_column(String, nullable=True)
    duties: Mapped[str | None] = mapped_column(String, nullable=True)
    achievements: Mapped[str | None] = mapped_column(String, nullable=True)
    transferable_skills: Mapped[list | None] = mapped_column(JSON, nullable=True)
    include_in_linkedin: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ResumeIngestionDraft(Base):
    """In-progress resume-upload interview state (roles extracted so far,
    Q&A history, the question batch currently awaiting answers, and any
    discovered facts pending review) - persisted so onboarding is
    resumable across logins/devices, not just within one browser tab's
    memory. One active draft per Career Profile; cleared once the
    candidate saves (career/routes.py's /resume-save) or explicitly
    discards it. Plain JSON (not Postgres-specific JSONB) per Deliverable
    D's "standard Postgres features only, portable migrations" principle.
    """
    __tablename__ = "resume_ingestion_drafts"

    id: Mapped[int] = mapped_column(primary_key=True)
    career_profile_id: Mapped[int] = mapped_column(ForeignKey("career_profiles.id"), unique=True)
    analysis_summary: Mapped[str | None] = mapped_column(String, nullable=True)
    roles: Mapped[list] = mapped_column(JSON, default=list)
    education: Mapped[list] = mapped_column(JSON, default=list)
    certifications: Mapped[list] = mapped_column(JSON, default=list)
    categories: Mapped[list] = mapped_column(JSON, default=list)
    history: Mapped[list] = mapped_column(JSON, default=list)
    pending_questions: Mapped[list] = mapped_column(JSON, default=list)
    discovered_facts: Mapped[list] = mapped_column(JSON, default=list)
    round_number: Mapped[int] = mapped_column(default=1)
    # Server-owned interview revision (PR #74, S5). Replaced on every start, replacement and successful round, even when
    # the content is identical. It feeds the state token and is never sent to the browser.
    revision: Mapped[str] = mapped_column(String(64), default=new_interview_revision, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    career_profile: Mapped["CareerProfile"] = relationship()


class ResumeAnswerDraft(Base):
    """#658 item 1: one member's UNSENT typed answers to the current round of the resume interview, kept for at most 24 hours.

    One row per Career Profile (unique), bound to the saved interview by interview_revision (the same server-owned revision that
    feeds the state token, never sent to the browser). expires_at = window_started_at + the recovery time, which is shorter than
    24 hours so the row can be deleted before the 24-hour deadline (#661). Saving again updates the answers and never moves
    expires_at later. Expired rows are physically deleted (career/answer_drafts.py, career/answer_draft_cleanup.py), and the row
    is deleted on successful submission, on discard, and in account deletion. Nothing in this repository schedules the cleanup.
    The database removes the row with its Career Profile (ON DELETE CASCADE). The application before #658 does not know this table, so a
    rollback to it must still be able to erase an account (#660)."""
    __tablename__ = "resume_answer_drafts"

    id: Mapped[int] = mapped_column(primary_key=True)
    career_profile_id: Mapped[int] = mapped_column(ForeignKey("career_profiles.id", ondelete="CASCADE"), unique=True)
    interview_revision: Mapped[str] = mapped_column(String(64), nullable=False)
    round_number: Mapped[int] = mapped_column(Integer, nullable=False)
    # {question id: unsent typed text}. Plain JSON, the same portable choice as ResumeIngestionDraft.
    answers: Mapped[dict] = mapped_column(JSON, nullable=False)
    window_started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class ScanHistory(Base):
    """A persisted record that a job-comparison or skill scan actually ran,
    and what it found - deliberately one table with a scan_type
    discriminator ("job_comparison" | "skill_scan"), not a
    JobComparisonHistory/SkillScanHistory split, same reasoning Skill
    already applies to its own would-be Skill/ExperienceSkill split
    (Section 13 of the architecture doc is future/Phase 5+ scope this
    project isn't building yet). result_data is a JSON blob rather than
    many nullable specific columns because each scan_type's result is a
    different, variable shape, read back whole for display and never
    queried by field - the same tradeoff the architecture doc calls out
    for its own (unbuilt) JobAnalysis.match_detail. job_title is its own
    column (not buried in result_data) since list views need it without
    unpacking JSON - nullable since it's only ever populated for
    scan_type == "job_comparison".
    """
    __tablename__ = "scan_histories"

    id: Mapped[int] = mapped_column(primary_key=True)
    career_profile_id: Mapped[int] = mapped_column(ForeignKey("career_profiles.id"))
    scan_type: Mapped[str] = mapped_column(String)  # "job_comparison" | "skill_scan"
    job_title: Mapped[str | None] = mapped_column(String, nullable=True)
    summary_text: Mapped[str] = mapped_column(String)
    result_data: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    career_profile: Mapped["CareerProfile"] = relationship(back_populates="scan_histories")
    resume_versions: Mapped[list["ResumeVersion"]] = relationship(back_populates="scan_history")


class ResumeVersion(Base):
    """A resume actually built through the Career Profile - created the
    moment build_tailored_resume() (career/job_match.py) returns, not
    gated on the candidate ever clicking Download, so "what did I build
    last month" survives a refresh/navigate-away the way the transient
    job-build-resume flow never could on its own. resume_data is plain
    JSON (not Postgres-specific JSONB) in exactly the shape
    resume_builder.py's build_resume_bytes() already consumes, matching
    ResumeIngestionDraft's own "standard Postgres features only, portable
    migrations" choice - so a later download re-runs no AI call, it just
    reformats the stored data. scan_history_id is nullable because a
    resume built through this flow is still worth keeping even without a
    job-comparison run behind it; when present, it links back to the
    job_comparison ScanHistory row this resume was tailored for.
    """
    __tablename__ = "resume_versions"

    id: Mapped[int] = mapped_column(primary_key=True)
    career_profile_id: Mapped[int] = mapped_column(ForeignKey("career_profiles.id"))
    scan_history_id: Mapped[int | None] = mapped_column(ForeignKey("scan_histories.id", ondelete="SET NULL"), nullable=True)
    resume_data: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    downloaded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, deferred=True)  # set once the saved resume has reached the browser
    # #658 item 2: set only by the member's explicit Save (POST /resume-versions/{id}/save). A build, an approval, a download or an
    # application never sets it. Null means the resume is only a recoverable generated draft. Migration 0026 adds it with no backfill.
    saved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, deferred=True)

    career_profile: Mapped["CareerProfile"] = relationship(back_populates="resume_versions")
    scan_history: Mapped["ScanHistory | None"] = relationship(back_populates="resume_versions")


class Application(Base):
    """A job the candidate says they actually applied for - a simple tracker
    they come back to and update (no response, interview, rejection, offer).
    Entered by the candidate (the app can't know they applied), usually from
    the finished-resume screen; scan_history_id / resume_version_id link back
    to the comparison and resume it came from when there is one (nullable:
    an application can also be added by hand). applied_on is an ISO
    "YYYY-MM-DD" string from a date input, matching how this codebase
    already stores dates as text.
    """
    __tablename__ = "applications"

    id: Mapped[int] = mapped_column(primary_key=True)
    career_profile_id: Mapped[int] = mapped_column(ForeignKey("career_profiles.id"))
    scan_history_id: Mapped[int | None] = mapped_column(ForeignKey("scan_histories.id", ondelete="SET NULL"), nullable=True)
    resume_version_id: Mapped[int | None] = mapped_column(ForeignKey("resume_versions.id", ondelete="SET NULL"), nullable=True)
    job_title: Mapped[str] = mapped_column(String)
    company: Mapped[str | None] = mapped_column(String, nullable=True)
    applied_on: Mapped[str] = mapped_column(String)  # YYYY-MM-DD
    status: Mapped[str] = mapped_column(String, default="applied")  # applied | no_response | interview | rejected | offer
    notes: Mapped[str | None] = mapped_column(String, nullable=True)
    status_updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ApplicationInterview(Base):
    """One interview for an application (migration 0014), added while the application is at Interview. A search often has
    several rounds (phone screen, panel, final), so each round is its own row. scheduled_on is YYYY-MM-DD and scheduled_time
    is 24-hour HH:MM, both text, matching how this codebase stores dates. Removed along with its application.
    """
    __tablename__ = "application_interviews"

    id: Mapped[int] = mapped_column(primary_key=True)
    application_id: Mapped[int] = mapped_column(ForeignKey("applications.id", ondelete="CASCADE"), index=True)
    scheduled_on: Mapped[str] = mapped_column(String)
    scheduled_time: Mapped[str] = mapped_column(String)
    interviewer: Mapped[str | None] = mapped_column(String, nullable=True)  # who the interview is with (migration 0015)
    notes: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Opportunity(Base):
    """A job link a member saved themselves (C-52 MVP-0). The server never fetches the link. Owned by the career profile.

    state is saved | dismissed | applied. 'applied' is stored only through the record-application route, and it is
    effective only while application_id points at an existing application (see docs/C52-IMPLEMENTATION-NOTE.md).
    approved_resume_hash is the SHA-256 of the approved résumé version's data at approval time; a change to that data
    makes the approval read as 'changed since approval'.
    """
    __tablename__ = "opportunities"
    __table_args__ = (UniqueConstraint("career_profile_id", "dedupe_key", name="uq_opportunities_profile_dedupe"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    career_profile_id: Mapped[int] = mapped_column(ForeignKey("career_profiles.id"), index=True)
    title: Mapped[str] = mapped_column(String)
    employer: Mapped[str | None] = mapped_column(String, nullable=True)
    job_url: Mapped[str] = mapped_column(String)
    dedupe_key: Mapped[str] = mapped_column(String(64))
    location_text: Mapped[str | None] = mapped_column(String, nullable=True)
    work_arrangement: Mapped[str | None] = mapped_column(String, nullable=True)
    employment_type: Mapped[str | None] = mapped_column(String, nullable=True)
    base_min: Mapped[int | None] = mapped_column(Integer, nullable=True)
    base_max: Mapped[int | None] = mapped_column(Integer, nullable=True)
    base_period: Mapped[str | None] = mapped_column(String, nullable=True)
    pay_note: Mapped[str | None] = mapped_column(String, nullable=True)
    state: Mapped[str] = mapped_column(String, default="saved")
    dismiss_reason: Mapped[str | None] = mapped_column(String, nullable=True)
    last_verified_on: Mapped[str | None] = mapped_column(String, nullable=True)
    notes: Mapped[str | None] = mapped_column(String, nullable=True)
    application_id: Mapped[int | None] = mapped_column(ForeignKey("applications.id", ondelete="SET NULL"), nullable=True)
    approved_resume_version_id: Mapped[int | None] = mapped_column(ForeignKey("resume_versions.id", ondelete="SET NULL"), nullable=True)
    approved_resume_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    follow_up_on: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class OpportunityDocument(Base):
    """The exact résumé document a member approved for one saved job (C-52 F07). Written once at approval, replaced only by a
    new approval, removed when the approval is cleared or the saved job is deleted. Nothing here is recomputed later: the stored
    bytes are what was approved. Layout, template and mode are recorded so the document can be explained; a changed profile
    setting never changes these rows."""
    __tablename__ = "opportunity_documents"
    __table_args__ = (UniqueConstraint("opportunity_id", name="uq_opportunity_documents_opportunity"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    opportunity_id: Mapped[int] = mapped_column(ForeignKey("opportunities.id", ondelete="CASCADE"), index=True)
    career_profile_id: Mapped[int] = mapped_column(ForeignKey("career_profiles.id"), index=True)
    resume_version_id: Mapped[int | None] = mapped_column(ForeignKey("resume_versions.id", ondelete="SET NULL"), nullable=True)
    resume_snapshot: Mapped[dict] = mapped_column(JSON)
    layout: Mapped[str] = mapped_column(String)
    template: Mapped[str] = mapped_column(String)
    ats_mode: Mapped[bool] = mapped_column(Boolean, default=False)
    renderer: Mapped[str] = mapped_column(String)
    content_sha256: Mapped[str] = mapped_column(String(64))
    docx: Mapped[bytes] = mapped_column(LargeBinary)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
