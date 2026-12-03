"""Add the interview-draft expiry lifecycle: expired_at and notice_pending on resume_ingestion_drafts

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-03

Additive only. expired_at is NULL for every existing draft (nothing is marked by this migration). notice_pending
defaults to false for every existing row, so no member sees a notice from the migration itself. No draft content
is changed and no row is deleted. Option 1 two-phase lifecycle (see career/draft_retention.py).
"""
from alembic import op
import sqlalchemy as sa

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("resume_ingestion_drafts", sa.Column("expired_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "resume_ingestion_drafts",
        sa.Column("notice_pending", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column("resume_ingestion_drafts", "notice_pending")
    op.drop_column("resume_ingestion_drafts", "expired_at")
