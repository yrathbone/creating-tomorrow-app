"""Give resume_ingestion_drafts.revision a database default (#536, Codex P1 on PR #529)

Revision ID: 0022
Revises: 0021
Create Date: 2026-12-23

Migration 0021 made revision NOT NULL with no database default. The previous application model (origin/main a719129,
ResumeIngestionDraft) inserts a draft without naming revision, so after 0021 that insert is refused. A schema-first rollout,
or a rollback of the application code, would then break new interviews.

This revision gives the column a database default: a random UUID on PostgreSQL (gen_random_uuid(), built in from PostgreSQL 13)
and a random hex string on SQLite (tests only). It changes no row, keeps the column NOT NULL, and adds no table or index.
The current model still sets revision itself (models.new_interview_revision), so the current application is unaffected.

It is a separate, forward-only revision. 0021 is not edited, so a database where 0021 was already applied is corrected too.
Downgrade removes the default and restores the 0021 state. Do not downgrade while a previous-model instance is running:
its inserts would be refused again.

Chain: follows 0021. It does NOT follow the deferred 0020 (PR #448, draft expiry lifecycle), which stays out of this chain
until it is reconciled; see docs/s5-interview-revision-migration.md.
"""
from alembic import op
import sqlalchemy as sa

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None

TABLE = "resume_ingestion_drafts"
COLUMN = "revision"
POSTGRES_DEFAULT = "(gen_random_uuid()::text)"
SQLITE_DEFAULT = "(lower(hex(randomblob(16))))"


def upgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        # SET DEFAULT changes only the catalog entry: no table rewrite and no row change.
        op.execute(f"ALTER TABLE {TABLE} ALTER COLUMN {COLUMN} SET DEFAULT {POSTGRES_DEFAULT}")
    else:
        with op.batch_alter_table(TABLE) as batch:
            batch.alter_column(COLUMN, existing_type=sa.String(64), existing_nullable=False,
                               server_default=sa.text(SQLITE_DEFAULT))


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.execute(f"ALTER TABLE {TABLE} ALTER COLUMN {COLUMN} DROP DEFAULT")
    else:
        with op.batch_alter_table(TABLE) as batch:
            batch.alter_column(COLUMN, existing_type=sa.String(64), existing_nullable=False, server_default=None)
