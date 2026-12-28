"""Add profile_links to career_profiles

Revision ID: 0013
Revises: 0012a
Create Date: 2026-11-29

Additive only: one new nullable JSON column. Existing profiles have NULL, which means "no links yet".
The links (LinkedIn, GitHub, a website or another link) are saved with the resume header and printed on resumes.

"""
from alembic import op
import sqlalchemy as sa

revision = "0013"
down_revision = "0012a"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("career_profiles", sa.Column("profile_links", sa.JSON, nullable=True))


def downgrade() -> None:
    op.drop_column("career_profiles", "profile_links")
