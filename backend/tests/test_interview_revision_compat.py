"""Compatibility of the interview revision with the previous application model (#536, Codex P1 on PR #529).

Migration 0021 makes resume_ingestion_drafts.revision NOT NULL with no database default. The previous model (origin/main
a719129, backend/models.py ResumeIngestionDraft) names no revision on INSERT, so a database with the upgrade refuses its
inserts: a schema-first rollout, or an application rollback, would break new interviews. Migration 0022 gives the column a
database default. These checks run the migrations on a synthetic SQLite table and insert with exactly the column list the
previous model uses. The PostgreSQL checks, which run the full Alembic chain on the C-52 disposable database, are in
test_postgres_revision_default.py.
"""
import importlib.util
import pathlib
import unittest

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.pool import StaticPool

VERSIONS = pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions"
MIGRATION_0021 = VERSIONS / "0021_add_resume_draft_revision.py"
MIGRATION_0022 = VERSIONS / "0022_resume_draft_revision_default.py"

# The INSERT the previous model emits for a draft: every column it names, and no revision.
PREVIOUS_MODEL_INSERT = (
    "INSERT INTO resume_ingestion_drafts (career_profile_id, analysis_summary, roles, round_number) "
    "VALUES (:pid, 'Synthetic summary', '[]', 1)"
)


def load(path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def apply(conn, module, step):
    with Operations.context(MigrationContext.configure(conn)):
        getattr(module, step)()


def create_synthetic_drafts(conn, count):
    """The pre-0021 table (synthetic columns only), with `count` existing drafts of identical content."""
    conn.execute(text(
        "CREATE TABLE resume_ingestion_drafts (id INTEGER PRIMARY KEY, career_profile_id INTEGER NOT NULL UNIQUE, "
        "analysis_summary VARCHAR, roles TEXT, round_number INTEGER NOT NULL DEFAULT 1)"
    ))
    for draft_id in range(1, count + 1):
        conn.execute(
            text("INSERT INTO resume_ingestion_drafts (id, career_profile_id, analysis_summary, roles, round_number) "
                 "VALUES (:id, :pid, 'Summary', '[]', 1)"),
            {"id": draft_id, "pid": 100 + draft_id},
        )


class PreviousModelInsertAfterUpgrade(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", poolclass=StaticPool)

    def tearDown(self):
        self.engine.dispose()

    def test_0021_alone_refuses_an_insert_by_the_previous_model(self):
        # The defect: after 0021 the previous model's insert has no value for the NOT NULL revision column.
        with self.engine.begin() as conn:
            create_synthetic_drafts(conn, 2)
            apply(conn, load(MIGRATION_0021), "upgrade")
        with self.assertRaises(IntegrityError):
            with self.engine.begin() as conn:
                conn.execute(text(PREVIOUS_MODEL_INSERT), {"pid": 900})

    def test_0022_lets_the_previous_model_insert_after_the_upgrade_and_keeps_every_existing_row(self):
        with self.engine.begin() as conn:
            create_synthetic_drafts(conn, 3)
            apply(conn, load(MIGRATION_0021), "upgrade")
            before = dict(conn.execute(text("SELECT id, revision FROM resume_ingestion_drafts")).fetchall())
            apply(conn, load(MIGRATION_0022), "upgrade")

        with self.engine.begin() as conn:
            conn.execute(text(PREVIOUS_MODEL_INSERT), {"pid": 900})
            after = dict(conn.execute(text("SELECT id, revision FROM resume_ingestion_drafts")).fetchall())

        self.assertEqual(len(after), 4, "the previous model's draft is stored")
        self.assertTrue(all(after.values()), "every draft has a revision")
        self.assertEqual(len(set(after.values())), 4, "no two drafts share a revision")
        for draft_id, value in before.items():
            self.assertEqual(after[draft_id], value, "0022 does not change an existing revision or lose a draft")

    def test_an_explicit_revision_from_the_current_model_is_stored_unchanged(self):
        with self.engine.begin() as conn:
            create_synthetic_drafts(conn, 1)
            apply(conn, load(MIGRATION_0021), "upgrade")
            apply(conn, load(MIGRATION_0022), "upgrade")
            conn.execute(text(
                "INSERT INTO resume_ingestion_drafts (career_profile_id, analysis_summary, roles, round_number, revision) "
                "VALUES (900, 'Synthetic summary', '[]', 1, :rev)"
            ), {"rev": "current-model-revision"})
            value = conn.execute(text("SELECT revision FROM resume_ingestion_drafts WHERE career_profile_id = 900")).scalar()
        self.assertEqual(value, "current-model-revision")

    def test_0022_downgrade_removes_only_the_default_and_keeps_every_draft(self):
        with self.engine.begin() as conn:
            create_synthetic_drafts(conn, 2)
            apply(conn, load(MIGRATION_0021), "upgrade")
            apply(conn, load(MIGRATION_0022), "upgrade")
            before = dict(conn.execute(text("SELECT id, revision FROM resume_ingestion_drafts")).fetchall())
            apply(conn, load(MIGRATION_0022), "downgrade")
            columns = {c["name"]: c for c in inspect(conn).get_columns("resume_ingestion_drafts")}
            after = dict(conn.execute(text("SELECT id, revision FROM resume_ingestion_drafts")).fetchall())

        self.assertFalse(columns["revision"]["nullable"], "the 0021 state keeps revision NOT NULL")
        self.assertIsNone(columns["revision"]["default"], "the 0021 state has no database default")
        self.assertEqual(after, before, "downgrade keeps every draft and every revision")

    def test_0022_follows_0021(self):
        module = load(MIGRATION_0022)
        self.assertEqual((module.revision, module.down_revision), ("0022", "0021"))


if __name__ == "__main__":
    unittest.main()
