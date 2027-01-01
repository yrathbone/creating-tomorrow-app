"""Explicit Save for a built resume: resume_versions.saved_at (#658 item 2)

Revision ID: 0026
Revises: 0025
Create Date: 2026-12-27

REVIEW ONLY. Not applied to any database. Production policy is a separate founder approval.

Why: a built general or tailored resume is kept automatically as a recoverable draft. A deliberate Save must mean something
different from "the build succeeded", so it needs its own field. Build, approval, download and application never set it.

What (additive only; no existing row is changed):
- resume_versions.saved_at, timestamp with time zone, nullable, no default, no index.
- No backfill. Existing rows stay NULL, meaning "generated draft, not saved". Nothing invents a prior member intent to save.

Retention: unchanged. The 30-day retention hold stays in force. This column does not make any row eligible for cleanup or keep it
longer. No scheduled job is created.

Rollback: the downgrade drops the column and every saved_at value in it. Forward-compatible: the code before this migration
does not read the column (it is deferred in the model), so it keeps working with the column present.
"""
from alembic import op
import sqlalchemy as sa

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("resume_versions", sa.Column("saved_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    # Batch mode so the same downgrade also runs on SQLite (used by the synthetic tests); PostgreSQL drops the column directly.
    with op.batch_alter_table("resume_versions") as batch:
        batch.drop_column("saved_at")
