"""Add professional_headline and professional_summary to career_profiles

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-14

Additive only: two new nullable columns. Existing profiles have NULL, which means "no headline or summary yet".
The member writes them on the dashboard. Nothing generates them and no AI call reads or changes them here.

"""
from alembic import op
import sqlalchemy as sa

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("career_profiles", sa.Column("professional_headline", sa.String, nullable=True))
    op.add_column("career_profiles", sa.Column("professional_summary", sa.String, nullable=True))


def downgrade() -> None:
    op.drop_column("career_profiles", "professional_summary")
    op.drop_column("career_profiles", "professional_headline")
