"""PostgreSQL checks for the interview revision default (#536, migration 0022). Runs only against the configured disposable
self-hosted C-52 test database. Configuration and identity checks live in tests/harness/pg_test_config.py. Nothing runs unless
the configuration passes, and the connection string is never printed. Synthetic rows only, removed after each test.

This module is not one of the five modules counted by the C-52 gate (c52-postgres-validation.yml). It runs in the whole-suite
step of that job.

Checks: at head the column has a database default and the previous model's INSERT succeeds with a revision; two concurrent
previous-model inserts both succeed with different revisions; the previous model's UPDATE still works; a downgrade to 0021
leaves the column NOT NULL with no default, and the database is upgraded back to head afterwards.
"""
import os
import subprocess
import sys
import threading
import unittest
import uuid

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(BACKEND, "tests", "harness"))
import pg_test_config  # noqa: E402

import sqlalchemy as sa  # noqa: E402

try:
    CFG = pg_test_config.load()
    URL = CFG["url"]
    VERIFIED = pg_test_config.verify(CFG)
    SKIP_REASON = ""
except pg_test_config.ConfigError as e:
    CFG, URL, VERIFIED = None, "", None
    SKIP_REASON = str(e)

# The INSERT the previous model (origin/main a719129, ResumeIngestionDraft) emits: every column it names, no revision.
PREVIOUS_DRAFTS = sa.table(
    "resume_ingestion_drafts",
    sa.column("id", sa.Integer),
    sa.column("career_profile_id", sa.Integer),
    sa.column("analysis_summary", sa.String),
    sa.column("roles", sa.JSON),
    sa.column("education", sa.JSON),
    sa.column("certifications", sa.JSON),
    sa.column("categories", sa.JSON),
    sa.column("history", sa.JSON),
    sa.column("pending_questions", sa.JSON),
    sa.column("discovered_facts", sa.JSON),
    sa.column("round_number", sa.Integer),
)
SYNTHETIC_PREFIX = "synthetic-536-"


def _alembic(*args):
    env = dict(os.environ, DATABASE_URL=URL)
    return subprocess.run([sys.executable, "-m", "alembic", *args], cwd=BACKEND, env=env, capture_output=True, text=True, check=True)


def _engine():
    return sa.create_engine(URL.replace("postgresql://", "postgresql+psycopg://", 1))


def _new_profile(conn):
    user_id = conn.execute(
        sa.text("INSERT INTO users (cognito_sub) VALUES (:s) RETURNING id"), {"s": SYNTHETIC_PREFIX + uuid.uuid4().hex[:12]}
    ).scalar()
    return conn.execute(sa.text("INSERT INTO career_profiles (user_id) VALUES (:u) RETURNING id"), {"u": user_id}).scalar()


def _previous_insert(conn, profile_id):
    return conn.execute(
        PREVIOUS_DRAFTS.insert().values(
            career_profile_id=profile_id, analysis_summary="Synthetic summary", roles=[], education=[], certifications=[],
            categories=[], history=[], pending_questions=[], discovered_facts=[], round_number=1,
        ).returning(PREVIOUS_DRAFTS.c.id)
    ).scalar()


def _revision(conn, draft_id):
    return conn.execute(sa.text("SELECT revision FROM resume_ingestion_drafts WHERE id = :i"), {"i": draft_id}).scalar()


def _column(conn):
    return conn.execute(sa.text(
        "SELECT is_nullable, column_default FROM information_schema.columns "
        "WHERE table_schema = 'public' AND table_name = 'resume_ingestion_drafts' AND column_name = 'revision'"
    )).one()


def _cleanup(engine):
    with engine.begin() as conn:
        conn.execute(sa.text(
            "DELETE FROM resume_ingestion_drafts WHERE career_profile_id IN (SELECT cp.id FROM career_profiles cp "
            "JOIN users u ON u.id = cp.user_id WHERE u.cognito_sub LIKE :p)"
        ), {"p": SYNTHETIC_PREFIX + "%"})
        conn.execute(sa.text(
            "DELETE FROM career_profiles WHERE user_id IN (SELECT id FROM users WHERE cognito_sub LIKE :p)"
        ), {"p": SYNTHETIC_PREFIX + "%"})
        conn.execute(sa.text("DELETE FROM users WHERE cognito_sub LIKE :p"), {"p": SYNTHETIC_PREFIX + "%"})


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class PreviousModelInsertsAtHead(unittest.TestCase):
    def setUp(self):
        _alembic("upgrade", "head")
        self.engine = _engine()

    def tearDown(self):
        _cleanup(self.engine)
        self.engine.dispose()
        _alembic("upgrade", "head")

    def test_a_head_gives_the_revision_a_database_default(self):
        with self.engine.connect() as conn:
            nullable, default = _column(conn)
        self.assertEqual(nullable, "NO")
        self.assertIsNotNone(default, "migration 0022 must give revision a database default")

    def test_b_previous_model_insert_succeeds_at_head_and_gets_a_revision(self):
        with self.engine.begin() as conn:
            draft_id = _previous_insert(conn, _new_profile(conn))
            revision = _revision(conn, draft_id)
        self.assertTrue(revision, "the database supplies a revision for an insert that names none")

    def test_c_concurrent_previous_model_inserts_each_get_their_own_revision(self):
        with self.engine.begin() as conn:
            profile_ids = [_new_profile(conn), _new_profile(conn)]
        barrier = threading.Barrier(len(profile_ids))
        draft_ids, errors = {}, []

        def worker(profile_id):
            try:
                with self.engine.begin() as conn:
                    barrier.wait(timeout=60)
                    draft_ids[profile_id] = _previous_insert(conn, profile_id)
            except Exception as exc:  # the error class only: no connection detail
                errors.append(type(exc).__name__)

        threads = [threading.Thread(target=worker, args=(pid,)) for pid in profile_ids]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=120)

        self.assertEqual(errors, [])
        self.assertEqual(len(draft_ids), len(profile_ids))
        with self.engine.begin() as conn:
            revisions = [_revision(conn, draft_id) for draft_id in draft_ids.values()]
        self.assertEqual(len(set(revisions)), len(profile_ids), "no two drafts share a revision")

    def test_d_previous_model_update_of_a_current_row_still_works(self):
        with self.engine.begin() as conn:
            draft_id = _previous_insert(conn, _new_profile(conn))
        with self.engine.begin() as conn:
            changed = conn.execute(sa.text(
                "UPDATE resume_ingestion_drafts SET analysis_summary = 'Edited by the previous model' WHERE id = :i"
            ), {"i": draft_id}).rowcount
        self.assertEqual(changed, 1)


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class RevisionDefaultDowngrade(unittest.TestCase):
    def test_e_downgrade_to_0021_restores_not_null_without_a_default_and_head_is_restored(self):
        _alembic("upgrade", "head")
        engine = _engine()
        try:
            _alembic("downgrade", "0021")
            with engine.connect() as conn:
                nullable, default = _column(conn)
            self.assertEqual(nullable, "NO")
            self.assertIsNone(default, "the 0021 state has no database default")
        finally:
            engine.dispose()
            _alembic("upgrade", "head")


if __name__ == "__main__":
    unittest.main()
