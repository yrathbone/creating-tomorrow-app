"""Add military_services: optional military service records, kept apart from paid roles and volunteer service

Revision ID: 0019
Revises: 0018
Create Date: 2026-12-14

Additive only: one new table. A military service record is its own row, never a row in experiences and never a row in
volunteer_services, so it can't be counted as paid employment and no existing role or volunteer record is converted into one.
Existing profiles have no military rows. There is no rank field and no service-date inference: dates are optional text the
member types.
transferable_skills is a JSON list of {skill, evidence}; the evidence must be wording from the record's own duties or
achievements (checked by the route when it is saved, not guessed here). include_in_linkedin defaults to false: a military
record reaches a LinkedIn draft only when the member switches it on.

Rollback: downgrade drops the table and every military service record in it, permanently. The member export (/export) does
NOT include military_services in the current code, so an export is not a backup for this table and must not be used as one.
Production policy is forward-only: do not downgrade a production database. Before any downgrade in a non-production
environment, take a database backup (for example pg_dump in custom format) and demonstrate that it restores. Nothing else
is changed by either direction.

"""
from alembic import op
import sqlalchemy as sa

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "military_services",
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
    op.create_index("ix_military_services_career_profile_id", "military_services", ["career_profile_id"])


def downgrade() -> None:
    op.drop_index("ix_military_services_career_profile_id", table_name="military_services")
    op.drop_table("military_services")
