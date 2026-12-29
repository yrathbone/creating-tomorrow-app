"""Structured contact boxes on career_profiles: City, Phone and Email kept apart (#667, founder-approved Option B)

Revision ID: 0028
Revises: 0027
Create Date: 2026-12-28

REVIEW ONLY. Not applied to any database. Production use is a separate founder approval.

Why: the contact line was saved as one string, "City | Phone | Email", with empty parts dropped. A reopened form then put the phone
in the City box whenever City was left out. These columns keep each value in its own place.

What (additive only; no existing column or row is changed, and nothing is backfilled):
- contact_city, contact_phone, contact_email (string, nullable): the three values as the member entered them.
- contact_fields_confirmed (boolean, nullable): NULL for every existing row, so each one stays a legacy contact line until the member
  saves the boxes. TRUE only after a save through the boxes.
- contact_line is kept and still holds the joined line, so the resume header, the status strip, the readable copy and older code read the
  same text as before.

Rollback: the downgrade drops the four columns. The three values then survive only inside contact_line, joined as one line, and the form
shows that line as a legacy line again. Take a backup first, as for every migration.
"""
from alembic import op
import sqlalchemy as sa

revision = "0028"
down_revision = "0027"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("career_profiles", sa.Column("contact_city", sa.String, nullable=True))
    op.add_column("career_profiles", sa.Column("contact_phone", sa.String, nullable=True))
    op.add_column("career_profiles", sa.Column("contact_email", sa.String, nullable=True))
    op.add_column("career_profiles", sa.Column("contact_fields_confirmed", sa.Boolean, nullable=True))


def downgrade() -> None:
    op.drop_column("career_profiles", "contact_fields_confirmed")
    op.drop_column("career_profiles", "contact_email")
    op.drop_column("career_profiles", "contact_phone")
    op.drop_column("career_profiles", "contact_city")
