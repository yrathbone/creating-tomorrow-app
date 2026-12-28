"""Owner-bound operation receipts for keyed saves, and a server-enforced revision for the preferred resume layout (#578, #580)

Revision ID: 0024
Revises: 0023
Create Date: 2026-12-25

Why: a save whose reply is lost or late cannot be told apart from a save that never happened. Skill saves had no server-side
key, so a retry could create a duplicate. The resume layout had no revision, so an older, delayed write could overwrite a newer
choice. See docs/design/pilot-save-integrity-proposal.md.

What (additive only; no existing row is changed, no existing column is altered):
- a new table career_operation_receipts: one row per owner and client-generated operation key. It stores the owner (ON DELETE
  CASCADE), the route name, a keyed digest of the request (never the request text) and a short result reference. Unique on
  (owner_user_id, op_key), so a duplicate key cannot be inserted by two requests at once.
- career_profiles.preferred_resume_layout_revision: integer, NOT NULL, default 0. Every successful layout write increments it,
  so the revision only ever increases. A write that names an older revision matches no row and is refused.

Not in this migration, by decision:
- No trigger that bumps the revision on writes from old clients. The design lists it as an option for review.
- No receipt expiry, tombstone or purge job. The receipt window is a founder decision, and no scheduled cleanup is created here.
- Migration 0020 is not part of this chain. The chain is 0019 -> 0021 -> 0022 -> 0023 -> 0024.

Rollback: forward-only in production. The downgrade below drops the table and the column; it is written for disposable databases
and is not run anywhere without a separate approval. Old code ignores both objects, so reverting the code is the rollback path.
"""
import sqlalchemy as sa
from alembic import op

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None

RECEIPTS = "career_operation_receipts"
PROFILES = "career_profiles"
REVISION_COLUMN = "preferred_resume_layout_revision"


def upgrade() -> None:
    op.create_table(
        RECEIPTS,
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("owner_user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("op_key", sa.String(64), nullable=False),
        sa.Column("route", sa.String(32), nullable=False),
        sa.Column("payload_digest", sa.String(64), nullable=False),
        sa.Column("result_ref", sa.String(64), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=True),
        sa.UniqueConstraint("owner_user_id", "op_key", name="uq_career_operation_receipts_owner_key"),
    )
    with op.batch_alter_table(PROFILES) as batch:
        batch.add_column(sa.Column(REVISION_COLUMN, sa.Integer(), nullable=False, server_default="0"))


def downgrade() -> None:
    with op.batch_alter_table(PROFILES) as batch:
        batch.drop_column(REVISION_COLUMN)
    op.drop_table(RECEIPTS)
