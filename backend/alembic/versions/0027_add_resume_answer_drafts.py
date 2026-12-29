"""Unsent resume-interview answers, kept at most 24 hours: resume_answer_drafts (#658 item 1)

Revision ID: 0027
Revises: 0026
Create Date: 2026-12-27

REVIEW ONLY. Not applied to any database. Production policy is a separate founder approval.

Why: a typed answer that has not been sent is lost on reload or re-sign-in. The founder approved server-side storage of those
unsent answers for development and isolated synthetic testing, with a 24-hour maximum lifetime. This is new stored member text.

What (additive only; no existing table or column is changed):
- a new table resume_answer_drafts, one row per Career Profile (unique career_profile_id, foreign key to career_profiles with
  ON DELETE CASCADE, so deleting the Career Profile removes the row even in a rollback to the code before this migration (#660)):
  - interview_revision (string 64): the server-owned revision of the saved resume interview these answers belong to.
  - round_number (integer): the round the answers belong to.
  - answers (JSON): {question id: unsent typed text}.
  - window_started_at (timestamp with time zone): when the unsent text was first kept for this interview.
  - expires_at (timestamp with time zone): window_started_at + 24 hours. Never moved by a later save, read or sign-in.
  - updated_at (timestamp with time zone).
- an index on expires_at, so expired rows can be found without reading every row.

Retention, stated plainly:
- Expired rows are physically deleted when the answer-draft endpoints are used, for any member. No scheduled job is created.
- A row is also deleted on successful submission, on discard, and in account deletion.
- A member who never returns keeps an expired row until any member next uses the answer-draft endpoints. The founder must decide
  before production whether a sign-in-time or other sweep is also required.

Rollback: the downgrade drops the table and every unsent answer in it. Forward-compatible: the code before this migration never
reads or writes the table. Downgrade only when the answer-draft routes are also reverted, so no route writes to a missing table.
"""
from alembic import op
import sqlalchemy as sa

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "resume_answer_drafts",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("career_profile_id", sa.Integer(), sa.ForeignKey("career_profiles.id", ondelete="CASCADE"), nullable=False, unique=True),
        sa.Column("interview_revision", sa.String(64), nullable=False),
        sa.Column("round_number", sa.Integer(), nullable=False),
        sa.Column("answers", sa.JSON(), nullable=False),
        sa.Column("window_started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_resume_answer_drafts_expires_at", "resume_answer_drafts", ["expires_at"])


def downgrade() -> None:
    op.drop_index("ix_resume_answer_drafts_expires_at", table_name="resume_answer_drafts")
    op.drop_table("resume_answer_drafts")
