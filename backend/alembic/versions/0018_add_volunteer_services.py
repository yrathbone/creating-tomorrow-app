"""Add volunteer_services: unpaid service records, kept apart from paid roles

Revision ID: 0018
Revises: 0017
Create Date: 2026-12-14

Additive only: one new table. A volunteer record is its own row, never a row in experiences, so it can't be counted as
paid employment and no existing role is converted into one. Existing profiles have no volunteer rows.
transferable_skills is a JSON list of {skill, evidence}; the evidence must be wording from the record's own duties or
achievements (checked by the route when it is saved, not guessed here). include_in_linkedin defaults to false: a volunteer
record reaches a LinkedIn draft only when the member switches it on.

Rollback: downgrade drops the table and every volunteer record in it, permanently. The member export (/export) does NOT
include volunteer_services in the current code, so an export is not a backup for this table and must not be used as one.
Production policy is forward-only: do not downgrade a production database. Before any downgrade in a non-production
environment, take a database backup (for example pg_dump in custom format) and demonstrate that it restores. Nothing else
is changed by either direction.

"""
from alembic import op
import sqlalchemy as sa

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "volunteer_services",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("career_profile_id", sa.Integer, sa.ForeignKey("career_profiles.id"), nullable=False),
        sa.Column("organization", sa.String, nullable=False),
        sa.Column("role", sa.String, nullable=False),
        sa.Column("start_date", sa.String, nullable=True),
        sa.Column("end_date", sa.String, nullable=True),
        sa.Column("duties", sa.String, nullable=True),
        sa.Column("achievements", sa.String, nullable=True),
        sa.Column("transferable_skills", sa.JSON, nullable=True),
        sa.Column("include_in_linkedin", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=True),
    )
    op.create_index("ix_volunteer_services_career_profile_id", "volunteer_services", ["career_profile_id"])


def downgrade() -> None:
    op.drop_index("ix_volunteer_services_career_profile_id", table_name="volunteer_services")
    op.drop_table("volunteer_services")
