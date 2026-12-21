"""Add downloaded_at to resume_versions

Revision ID: 0012
Revises: 0011
Create Date: 2026-11-29

Additive only: one new nullable column. Existing versions have NULL, which means "not downloaded yet".
The dashboard keeps a saved job on its "Continue Your Application" line until its tailored resume has
been downloaded; after that the job leaves the line and its scan and resume stay in Job Scans.

"""
from alembic import op
import sqlalchemy as sa

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("resume_versions", sa.Column("downloaded_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("resume_versions", "downloaded_at")
