"""Add the interview revision to resume_ingestion_drafts (PR #74, S5)

Revision ID: 0021
Revises: 0019
Create Date: 2026-12-22

Additive only: one new column, revision, a random value per saved interview draft. It is part of the resume-interview state
token, so an identical replacement gets a different token and a stale page is refused. Existing drafts are backfilled, each
with its own fresh random value. Their tokens change once: a page open during the deploy gets the "changed in another tab"
message and must re-read the interview. No draft is deleted and the retention clock does not move.

Chain: this revision follows 0019. It does NOT follow the deferred 0020 (PR #448, draft expiry lifecycle), which is not part of
this migration. Reconcile 0020 before it is activated; see docs/s5-interview-revision-migration.md.

Rollback: downgrade drops the column, and the tokens issued since the upgrade stop matching. Production policy is forward-only.
"""
import secrets

from alembic import op
import sqlalchemy as sa

revision = "0021"
down_revision = "0019"
branch_labels = None
depends_on = None

TABLE = "resume_ingestion_drafts"


def upgrade() -> None:
    with op.batch_alter_table(TABLE) as batch:
        batch.add_column(sa.Column("revision", sa.String(64), nullable=True))

    bind = op.get_bind()
    draft_ids = [row[0] for row in bind.execute(sa.text(f"SELECT id FROM {TABLE}")).fetchall()]
    for draft_id in draft_ids:
        # One fresh value per row, so no two existing drafts share a revision.
        bind.execute(
            sa.text(f"UPDATE {TABLE} SET revision = :revision WHERE id = :id"),
            {"revision": secrets.token_urlsafe(16), "id": draft_id},
        )

    with op.batch_alter_table(TABLE) as batch:
        batch.alter_column("revision", existing_type=sa.String(64), nullable=False)


def downgrade() -> None:
    with op.batch_alter_table(TABLE) as batch:
        batch.drop_column("revision")
