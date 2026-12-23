"""Rotate the interview revision on any database write that leaves it unchanged (#538, Option A, isolated test candidate)

Revision ID: 0023
Revises: 0022
Create Date: 2026-12-23

Why: the interview state token hashes the revision together with the saved content (draft_state.py). A previous-model write
that changes content already invalidates the token. Four legacy writes did not, because they leave the content and the
revision as they were or return them to the same values: an identical replacement written as an UPDATE, an ABA restore
(two UPDATEs that change a field and then put it back), a history-only UPDATE (history is not hashed), and a no-op UPDATE.
Codex P2 on PR #537 named these cases. The base reproduction is recorded in docs/s5-interview-revision-migration.md. The
PostgreSQL checks of this trigger are in tests/test_postgres_revision_trigger.py.

What: a BEFORE UPDATE trigger, row by row, on the columns the token covers plus history. When a statement writes one of those
columns and the revision it leaves in the row is the same as before, the trigger gives the row a new random revision. When
the statement assigns a different revision (every current-model start, replacement and successful round does), the trigger
leaves it alone. The current model's revision is therefore never overwritten.

Scope, by design:
- Only the listed columns fire the trigger. A statement that writes only other columns (updated_at, or a future metadata
  column) does not invalidate a page's token. This avoids invalidating open pages on metadata-only paths.
- An ORM write that changes no column emits no SQL, so the database never sees it. The stored row is unchanged, so the token
  is still accurate. This migration cannot detect it.

Forward-only: 0021 and 0022 are not edited, and no row is changed. The migration creates a function and a trigger, nothing else.
Downgrade drops both. Do not downgrade while a previous-model instance is running: its UPDATEs would again leave the revision
unchanged. See docs/s5-interview-revision-migration.md for the rollout order and the founder decision still required.

SQLite (tests only) has no equivalent trigger; the migration does nothing there.
"""
from alembic import op

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None

TABLE = "resume_ingestion_drafts"
TRIGGER = "resume_ingestion_drafts_rotate_revision"
FUNCTION = "ct_resume_draft_rotate_revision"
# Every column the interview token hashes, plus history (which the token does not hash but which is part of the saved
# interview). tests/test_postgres_revision_trigger.py checks this list against the token's fields, so it cannot drift silently.
TRIGGER_COLUMNS = (
    "analysis_summary", "roles", "education", "certifications", "categories",
    "history", "pending_questions", "discovered_facts", "round_number",
)

CREATE_FUNCTION = f"""
CREATE OR REPLACE FUNCTION {FUNCTION}() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.revision IS NOT DISTINCT FROM OLD.revision THEN
        NEW.revision := gen_random_uuid()::text;
    END IF;
    RETURN NEW;
END;
$$
"""


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute(CREATE_FUNCTION)
    op.execute(f"DROP TRIGGER IF EXISTS {TRIGGER} ON {TABLE}")
    op.execute(
        f"CREATE TRIGGER {TRIGGER} BEFORE UPDATE OF {', '.join(TRIGGER_COLUMNS)} ON {TABLE} "
        f"FOR EACH ROW EXECUTE FUNCTION {FUNCTION}()"
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute(f"DROP TRIGGER IF EXISTS {TRIGGER} ON {TABLE}")
    op.execute(f"DROP FUNCTION IF EXISTS {FUNCTION}()")
