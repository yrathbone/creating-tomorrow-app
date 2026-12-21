"""Add application_interviews: each interview round for a tracked application

Revision ID: 0014
Revises: 0013
Create Date: 2026-11-30

Additive only: one new table. An application can have several interviews (one row each, with a date and a 24-hour time).
Rows are removed when their application is removed (ON DELETE CASCADE).

"""
from alembic import op
import sqlalchemy as sa

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "application_interviews",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("application_id", sa.Integer, sa.ForeignKey("applications.id", ondelete="CASCADE"), nullable=False),
        sa.Column("scheduled_on", sa.String, nullable=False),
        sa.Column("scheduled_time", sa.String, nullable=False),
        sa.Column("notes", sa.String, nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=True),
    )
    op.create_index("ix_application_interviews_application_id", "application_interviews", ["application_id"])


def downgrade() -> None:
    op.drop_index("ix_application_interviews_application_id", table_name="application_interviews")
    op.drop_table("application_interviews")
