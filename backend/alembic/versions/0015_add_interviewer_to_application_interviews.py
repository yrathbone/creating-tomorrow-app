"""Add interviewer to application_interviews: who the interview is with

Revision ID: 0015
Revises: 0014
Create Date: 2026-11-30

Additive only: one new nullable text column. Existing interviews have NULL, which means "not recorded".

"""
from alembic import op
import sqlalchemy as sa

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("application_interviews", sa.Column("interviewer", sa.String, nullable=True))


def downgrade() -> None:
    op.drop_column("application_interviews", "interviewer")
