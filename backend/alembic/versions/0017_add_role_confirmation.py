"""Add needs-confirmation state to experiences: needs_confirmation and confirmation_reason

Revision ID: 0017
Revises: 0016
Create Date: 2026-12-14

Additive only: a boolean that defaults to false for every existing role (so no existing record changes meaning) and one
nullable text column for the reason (incomplete, disputed or dates_uncertain). Nothing is guessed, edited or deleted.
Downgrade drops both columns; a role flagged before a downgrade loses its flag, and that is the only change a rollback makes.

"""
from alembic import op
import sqlalchemy as sa

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "experiences",
        sa.Column("needs_confirmation", sa.Boolean, nullable=False, server_default=sa.false()),
    )
    op.add_column("experiences", sa.Column("confirmation_reason", sa.String, nullable=True))


def downgrade() -> None:
    op.drop_column("experiences", "confirmation_reason")
    op.drop_column("experiences", "needs_confirmation")
