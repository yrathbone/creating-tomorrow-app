"""Scope of the interview revision rotation trigger (#538, migration 0023, Option A on PR #537).

Migration 0023 rotates resume_ingestion_drafts.revision on a database write that leaves it unchanged, for the columns listed in
TRIGGER_COLUMNS. These checks run without PostgreSQL: they prove that the list matches the fields the state token actually
hashes (so a new hashed field cannot be added without the trigger covering it), that history is covered on purpose, and that
the migration does nothing on SQLite, the test database. The trigger's behaviour on PostgreSQL is checked in
test_postgres_revision_trigger.py, which runs only against the configured disposable test database.

Synthetic values only. No database server, no AI.
"""
import importlib.util
import pathlib
import unittest

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.pool import StaticPool

from career.draft_state import interview_state_token
from models import ResumeIngestionDraft

VERSIONS = pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions"
MIGRATION_0021 = VERSIONS / "0021_add_resume_draft_revision.py"
MIGRATION_0022 = VERSIONS / "0022_resume_draft_revision_default.py"
MIGRATION_0023 = VERSIONS / "0023_resume_draft_revision_rotation.py"

# Columns that are not part of the token's content and are never listed: the identifier, the owner link, the
# revision itself (the trigger's condition reads it) and the server timestamp.
NOT_CONTENT = {"id", "career_profile_id", "revision", "updated_at"}
# One distinct, valid value per column, so setting the column changes it.
SAMPLE_VALUES = {
    "analysis_summary": "Synthetic summary changed",
    "roles": [{"title": "Synthetic role changed"}],
    "education": [{"school": "Synthetic school"}],
    "certifications": [{"name": "Synthetic certification"}],
    "categories": [{"name": "Synthetic category"}],
    "history": [{"question": "Synthetic question", "answer": "Synthetic answer"}],
    "pending_questions": [{"id": "synthetic-q"}],
    "discovered_facts": [{"fact": "Synthetic fact"}],
    "round_number": 7,
}


def load(path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def apply(conn, module, step):
    with Operations.context(MigrationContext.configure(conn)):
        getattr(module, step)()


def synthetic_draft():
    draft = ResumeIngestionDraft(career_profile_id=1, revision="R-synthetic", analysis_summary="Synthetic summary")
    draft.roles = [{"title": "Synthetic role"}]
    draft.education, draft.certifications, draft.categories = [], [], []
    draft.history, draft.pending_questions, draft.discovered_facts = [], [], []
    draft.round_number = 1
    return draft


class TriggerColumnScope(unittest.TestCase):
    def test_0023_follows_0022_as_the_only_new_head(self):
        module = load(MIGRATION_0023)
        self.assertEqual((module.revision, module.down_revision), ("0023", "0022"))

    def test_the_trigger_covers_every_field_the_token_hashes_and_history_on_purpose(self):
        module = load(MIGRATION_0023)
        hashed = set()
        for column in ResumeIngestionDraft.__table__.columns:
            name = column.name
            if name in NOT_CONTENT:
                continue
            if name not in SAMPLE_VALUES:
                self.fail(f"column {name} has no sample value here: decide whether migration 0023 must list it in TRIGGER_COLUMNS")
            draft = synthetic_draft()
            before = interview_state_token(1, draft)
            setattr(draft, name, SAMPLE_VALUES[name])
            if interview_state_token(1, draft) != before:
                hashed.add(name)

        self.assertEqual(
            hashed,
            set(module.TRIGGER_COLUMNS) - {"history"},
            "every hashed content field must be a trigger column; a new hashed field needs the same change in migration 0023",
        )
        self.assertIn("history", module.TRIGGER_COLUMNS, "history is not hashed, but it is part of the saved interview")
        self.assertNotIn("revision", module.TRIGGER_COLUMNS, "the trigger's condition reads the revision; it is not a trigger column")
        self.assertNotIn("updated_at", module.TRIGGER_COLUMNS, "a metadata-only write must not invalidate open pages")

    def test_history_is_not_hashed_by_the_token(self):
        # Documents why history needs an explicit trigger column: a history-only write leaves the token unchanged.
        draft = synthetic_draft()
        before = interview_state_token(1, draft)
        draft.history = [{"question": "Synthetic question", "answer": "Synthetic answer"}]
        self.assertEqual(interview_state_token(1, draft), before)


class MigrationOnSqlite(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", poolclass=StaticPool)

    def tearDown(self):
        self.engine.dispose()

    def test_0023_does_nothing_on_sqlite_and_keeps_the_0022_column(self):
        migration_0021 = load(MIGRATION_0021)
        migration_0022 = load(MIGRATION_0022)
        migration_0023 = load(MIGRATION_0023)
        with self.engine.begin() as conn:
            conn.execute(text(
                "CREATE TABLE resume_ingestion_drafts (id INTEGER PRIMARY KEY, career_profile_id INTEGER NOT NULL UNIQUE, "
                "analysis_summary VARCHAR, roles TEXT, round_number INTEGER NOT NULL DEFAULT 1)"
            ))
            conn.execute(text("INSERT INTO resume_ingestion_drafts (id, career_profile_id, analysis_summary, roles, round_number) "
                              "VALUES (1, 101, 'Summary', '[]', 1)"))
            apply(conn, migration_0021, "upgrade")
            apply(conn, migration_0022, "upgrade")
            before = {c["name"]: (c["nullable"], str(c["default"])) for c in inspect(conn).get_columns("resume_ingestion_drafts")}
            apply(conn, migration_0023, "upgrade")
            after = {c["name"]: (c["nullable"], str(c["default"])) for c in inspect(conn).get_columns("resume_ingestion_drafts")}
            self.assertEqual(before, after, "0023 must not change the SQLite schema")
            revision = conn.execute(text("SELECT revision FROM resume_ingestion_drafts WHERE id = 1")).scalar()
            self.assertTrue(revision, "the existing draft keeps its revision")
            apply(conn, migration_0023, "downgrade")
            self.assertEqual(
                conn.execute(text("SELECT revision FROM resume_ingestion_drafts WHERE id = 1")).scalar(), revision,
                "0023 downgrade leaves the revision untouched",
            )


if __name__ == "__main__":
    unittest.main()
