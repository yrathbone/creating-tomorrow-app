"""PostgreSQL checks for the interview revision rotation trigger (#538, migration 0023, Option A on PR #537).

Runs only against the configured disposable self-hosted C-52 test database. Configuration and identity checks live in
tests/harness/pg_test_config.py. Nothing runs unless the configuration passes, and the connection string is never printed.
Synthetic rows only, removed after each test.

This module is not one of the five modules counted by the C-52 gate (c52-postgres-validation.yml). It runs in the whole-suite
step of that job.

What it checks: a legacy UPDATE that leaves the revision unchanged (identical replacement, ABA restore, history-only, no-op
statement) refuses a page's token, as the Codex P2 review on PR #537 required, while a metadata-only write keeps it; a
content change and a current-model round are refused as before; the current model keeps the revision it assigns; a
rolled-back write leaves the stored interview and its token as they were; a legacy write after a current write waits for
the row lock and rotates again; and the migration upgrades and downgrades with existing rows kept. Two synthetic
connections are used where the row lock matters.
"""
import copy
import importlib.util
import os
import pathlib
import subprocess
import sys
import threading
import time
import unittest
import uuid

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(BACKEND, "tests", "harness"))
sys.path.insert(0, BACKEND)
import pg_test_config  # noqa: E402

import sqlalchemy as sa  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from career.draft_retention import live_draft  # noqa: E402
from career.draft_state import interview_state_token, pending_state_token, token_matches  # noqa: E402
from models import ResumeIngestionDraft, new_interview_revision  # noqa: E402

try:
    CFG = pg_test_config.load()
    URL = CFG["url"]
    VERIFIED = pg_test_config.verify(CFG)
    SKIP_REASON = ""
except pg_test_config.ConfigError as e:
    CFG, URL, VERIFIED = None, "", None
    SKIP_REASON = str(e)

MIGRATION_0023 = pathlib.Path(BACKEND) / "alembic" / "versions" / "0023_resume_draft_revision_rotation.py"
SYNTHETIC_PREFIX = "synthetic-538-"
TRIGGER_NAME = "resume_ingestion_drafts_rotate_revision"
CONTENT = {
    "analysis_summary": "Synthetic summary.",
    "roles": [{"title": "Synthetic role", "bullets": ["Synthetic bullet"]}],
    "education": [], "certifications": [], "categories": [{"name": "Synthetic"}],
    "pending_questions": [{"id": "q1", "text": "Synthetic question?"}],
    "discovered_facts": [], "history": [], "round_number": 1,
}


def _load_migration():
    spec = importlib.util.spec_from_file_location("migration_0023", MIGRATION_0023)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _alembic(*args):
    env = dict(os.environ, DATABASE_URL=URL)
    return subprocess.run([sys.executable, "-m", "alembic", *args], cwd=BACKEND, env=env, capture_output=True, text=True, check=True)


def _engine():
    return sa.create_engine(URL.replace("postgresql://", "postgresql+psycopg://", 1))


def _new_profile(engine):
    with engine.begin() as conn:
        user_id = conn.execute(
            sa.text("INSERT INTO users (cognito_sub) VALUES (:s) RETURNING id"), {"s": SYNTHETIC_PREFIX + uuid.uuid4().hex[:12]}
        ).scalar()
        return conn.execute(sa.text("INSERT INTO career_profiles (user_id) VALUES (:u) RETURNING id"), {"u": user_id}).scalar()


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


def _current_draft(engine, profile_id, revision):
    """The current model's interview, with an explicit revision (a start or a successful round sets one)."""
    with Session(engine) as session:
        session.query(ResumeIngestionDraft).filter_by(career_profile_id=profile_id).delete()
        session.add(ResumeIngestionDraft(career_profile_id=profile_id, revision=revision, **copy.deepcopy(CONTENT)))
        session.commit()


def _page_token(engine, profile_id):
    """A page reads the interview without a lock and keeps the token it was shown."""
    with Session(engine) as session:
        return interview_state_token(profile_id, live_draft(session, profile_id))


def _matches_under_lock(engine, profile_id, presented):
    """The stale check the routes run: take the row lock, then compare with the saved interview."""
    with Session(engine) as session:
        draft = live_draft(session, profile_id, for_update=True)
        ok = token_matches(profile_id, draft, presented)
        session.rollback()
        return ok


def _revision(engine, profile_id):
    with engine.connect() as conn:
        return conn.execute(sa.text("SELECT revision FROM resume_ingestion_drafts WHERE career_profile_id = :p"), {"p": profile_id}).scalar()


def _legacy_update(engine, profile_id, assignments, params=None):
    """A previous-model UPDATE: it names only content, history or metadata columns, never revision."""
    with engine.begin() as conn:
        conn.execute(sa.text(f"UPDATE resume_ingestion_drafts SET {assignments} WHERE career_profile_id = :p"),
                     dict(params or {}, p=profile_id))


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class TriggerAtHead(unittest.TestCase):
    def setUp(self):
        _alembic("upgrade", "head")
        self.engine = _engine()

    def tearDown(self):
        _cleanup(self.engine)
        self.engine.dispose()
        _alembic("upgrade", "head")

    def test_a_trigger_and_function_exist_with_exactly_the_listed_columns(self):
        module = _load_migration()
        with self.engine.connect() as conn:
            definition = conn.execute(sa.text(
                "SELECT pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid "
                "WHERE c.relname = 'resume_ingestion_drafts' AND t.tgname = :n AND NOT t.tgisinternal"
            ), {"n": TRIGGER_NAME}).scalar()
            function = conn.execute(sa.text("SELECT count(*) FROM pg_proc WHERE proname = 'ct_resume_draft_rotate_revision'")).scalar()
        self.assertIsNotNone(definition, "migration 0023 must install the trigger at head")
        self.assertIn("BEFORE UPDATE OF", definition)
        for column in module.TRIGGER_COLUMNS:
            self.assertIn(column, definition)
        self.assertNotIn("revision", definition.split("BEFORE UPDATE OF", 1)[1].split(" ON ", 1)[0])
        self.assertEqual(function, 1)


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class RotationOnWrites(unittest.TestCase):
    def setUp(self):
        _alembic("upgrade", "head")
        self.engine = _engine()
        self.profile = _new_profile(self.engine)
        self.base_revision = "R0-" + uuid.uuid4().hex[:8]
        _current_draft(self.engine, self.profile, self.base_revision)

    def tearDown(self):
        _cleanup(self.engine)
        self.engine.dispose()
        _alembic("upgrade", "head")

    def test_b_control_a_legacy_change_to_the_content_refuses_the_old_token(self):
        token = _page_token(self.engine, self.profile)
        _legacy_update(self.engine, self.profile, "analysis_summary = :s", {"s": "Synthetic summary, changed."})
        self.assertFalse(_matches_under_lock(self.engine, self.profile, token))

    def test_c_control_a_current_round_refuses_the_old_token_and_keeps_its_explicit_revision(self):
        token = _page_token(self.engine, self.profile)
        with Session(self.engine) as session:
            draft = live_draft(session, self.profile, for_update=True)
            draft.analysis_summary = "Changed by a current round."
            draft.revision = new_interview_revision()
            assigned = draft.revision
            session.commit()
        self.assertEqual(_revision(self.engine, self.profile), assigned, "the trigger must not overwrite an explicit revision")
        self.assertFalse(_matches_under_lock(self.engine, self.profile, token))

    def test_d_an_identical_replacement_written_as_an_update_refuses_the_old_token(self):
        token = _page_token(self.engine, self.profile)
        _legacy_update(self.engine, self.profile, "roles = :r", {"r": '[{"title": "Synthetic role", "bullets": ["Synthetic bullet"]}]'})
        self.assertNotEqual(_revision(self.engine, self.profile), self.base_revision)
        self.assertFalse(_matches_under_lock(self.engine, self.profile, token))

    def test_e_an_aba_restore_refuses_the_old_token(self):
        token = _page_token(self.engine, self.profile)
        _legacy_update(self.engine, self.profile, "analysis_summary = :s", {"s": "Temporarily changed."})
        _legacy_update(self.engine, self.profile, "analysis_summary = :s", {"s": CONTENT["analysis_summary"]})
        with self.engine.connect() as conn:
            summary = conn.execute(sa.text(
                "SELECT analysis_summary FROM resume_ingestion_drafts WHERE career_profile_id = :p"), {"p": self.profile}).scalar()
        self.assertEqual(summary, CONTENT["analysis_summary"], "the stored content is back to what the page saw")
        self.assertNotEqual(_revision(self.engine, self.profile), self.base_revision, "the revision still moved twice")
        self.assertFalse(_matches_under_lock(self.engine, self.profile, token))

    def test_f_a_history_only_update_refuses_the_old_token(self):
        token = _page_token(self.engine, self.profile)
        _legacy_update(self.engine, self.profile, "history = :h", {"h": '[{"question": "Synthetic", "answer": "Synthetic"}]'})
        self.assertFalse(_matches_under_lock(self.engine, self.profile, token))

    def test_g_a_no_op_update_of_a_listed_column_refuses_the_old_token(self):
        token = _page_token(self.engine, self.profile)
        _legacy_update(self.engine, self.profile, "round_number = round_number")
        self.assertFalse(_matches_under_lock(self.engine, self.profile, token))

    def test_h_a_metadata_only_update_keeps_the_old_token(self):
        token = _page_token(self.engine, self.profile)
        _legacy_update(self.engine, self.profile, "updated_at = now()")
        self.assertEqual(_revision(self.engine, self.profile), self.base_revision, "a metadata-only write must not rotate")
        self.assertTrue(_matches_under_lock(self.engine, self.profile, token))

    def test_i_an_orm_write_that_changes_no_column_emits_no_statement_and_keeps_the_token(self):
        # Documents the limit of any database trigger: SQLAlchemy sends no UPDATE when nothing changes, so the stored row
        # and its token are both unchanged, and the database never sees the write.
        token = _page_token(self.engine, self.profile)
        with Session(self.engine) as session:
            draft = live_draft(session, self.profile, for_update=True)
            draft.roles = copy.deepcopy(CONTENT["roles"])
            session.commit()
        self.assertEqual(_revision(self.engine, self.profile), self.base_revision)
        self.assertTrue(_matches_under_lock(self.engine, self.profile, token))


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class TwoConnections(unittest.TestCase):
    def setUp(self):
        _alembic("upgrade", "head")
        self.engine = _engine()
        self.profile = _new_profile(self.engine)
        _current_draft(self.engine, self.profile, "R0-" + uuid.uuid4().hex[:8])

    def tearDown(self):
        _cleanup(self.engine)
        self.engine.dispose()
        _alembic("upgrade", "head")

    def test_j_a_legacy_write_waits_for_the_row_lock_and_rotates_after_the_current_commit(self):
        held, release, done = threading.Event(), threading.Event(), {}

        def current_round():
            with Session(self.engine) as session:
                draft = live_draft(session, self.profile, for_update=True)
                draft.analysis_summary = "Current round under lock."
                draft.revision = new_interview_revision()
                done["assigned"] = draft.revision
                done["current"] = pending_state_token(session, self.profile, draft)
                held.set()
                release.wait(60)
                session.commit()

        def legacy_write():
            held.wait(60)
            _legacy_update(self.engine, self.profile, "analysis_summary = :s", {"s": "Legacy write after the current round."})
            done["legacy"] = True

        threads = [threading.Thread(target=current_round), threading.Thread(target=legacy_write)]
        for thread in threads:
            thread.start()
        held.wait(60)
        time.sleep(1.0)
        blocked = threads[1].is_alive()
        release.set()
        for thread in threads:
            thread.join(120)
        self.assertTrue(blocked, "the legacy UPDATE must wait for the current writer's row lock")
        self.assertTrue(done.get("legacy"))
        self.assertNotEqual(_revision(self.engine, self.profile), done["assigned"], "the legacy write rotated after the current commit")
        self.assertFalse(
            _matches_under_lock(self.engine, self.profile, done["current"]),
            "the token the current round returned is stale once a legacy write has committed after it",
        )

    def test_k_a_current_write_after_a_legacy_write_keeps_its_explicit_revision(self):
        _legacy_update(self.engine, self.profile, "history = :h", {"h": '[{"question": "Synthetic", "answer": "Synthetic"}]'})
        with Session(self.engine) as session:
            draft = live_draft(session, self.profile, for_update=True)
            draft.analysis_summary = "Current round after a legacy write."
            draft.revision = "R-after-legacy-" + uuid.uuid4().hex[:8]
            token = pending_state_token(session, self.profile, draft)
            assigned = draft.revision
            session.commit()
        self.assertEqual(_revision(self.engine, self.profile), assigned)
        self.assertTrue(_matches_under_lock(self.engine, self.profile, token), "the fresh token matches the committed interview")

    def test_l_a_stale_round_under_the_lock_is_refused_after_a_legacy_write(self):
        stale = _page_token(self.engine, self.profile)
        _legacy_update(self.engine, self.profile, "round_number = 2")
        self.assertFalse(_matches_under_lock(self.engine, self.profile, stale))


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class CommitFailure(unittest.TestCase):
    def setUp(self):
        _alembic("upgrade", "head")
        self.engine = _engine()
        self.profile = _new_profile(self.engine)
        self.base_revision = "R0-" + uuid.uuid4().hex[:8]
        _current_draft(self.engine, self.profile, self.base_revision)

    def tearDown(self):
        _cleanup(self.engine)
        self.engine.dispose()
        _alembic("upgrade", "head")

    def test_m_a_legacy_write_rolled_back_after_the_flush_leaves_the_revision_and_token(self):
        token = _page_token(self.engine, self.profile)
        with Session(self.engine) as session:
            draft = session.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile).one()
            draft.analysis_summary = "Written, then the commit failed."
            session.flush()  # the trigger has rotated the revision inside the open transaction
            session.rollback()  # simulated commit failure
        self.assertEqual(_revision(self.engine, self.profile), self.base_revision)
        self.assertTrue(_matches_under_lock(self.engine, self.profile, token))

    def test_n_a_current_round_rolled_back_after_the_flush_leaves_the_old_interview(self):
        token = _page_token(self.engine, self.profile)
        with Session(self.engine) as session:
            draft = live_draft(session, self.profile, for_update=True)
            draft.analysis_summary = "Current round, commit failed."
            draft.revision = "R-never-committed"
            pending_state_token(session, self.profile, draft)
            session.rollback()
        self.assertEqual(_revision(self.engine, self.profile), self.base_revision)
        self.assertTrue(_matches_under_lock(self.engine, self.profile, token))


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class MigrationRollout(unittest.TestCase):
    def setUp(self):
        _alembic("upgrade", "head")
        self.engine = _engine()

    def tearDown(self):
        _cleanup(self.engine)
        self.engine.dispose()
        _alembic("upgrade", "head")

    def test_o_upgrade_from_0022_keeps_every_existing_revision(self):
        _alembic("downgrade", "0022")
        profiles = [_new_profile(self.engine) for _ in range(2)]
        with self.engine.begin() as conn:
            for profile in profiles:
                conn.execute(sa.text(
                    "INSERT INTO resume_ingestion_drafts (career_profile_id, analysis_summary, roles, education, certifications, "
                    "categories, history, pending_questions, discovered_facts, round_number) "
                    "VALUES (:p, 'Synthetic', '[]', '[]', '[]', '[]', '[]', '[]', '[]', 1)"
                ), {"p": profile})
        before = {p: _revision(self.engine, p) for p in profiles}
        _alembic("upgrade", "head")
        after = {p: _revision(self.engine, p) for p in profiles}
        self.assertEqual(before, after)
        self.assertTrue(all(before.values()))

    def test_p_downgrade_removes_only_the_rotation_and_head_is_restored(self):
        _alembic("downgrade", "0022")
        profile = _new_profile(self.engine)
        _current_draft(self.engine, profile, "R0-downgrade")
        with self.engine.connect() as conn:
            trigger = conn.execute(sa.text(
                "SELECT count(*) FROM pg_trigger WHERE tgname = :n AND NOT tgisinternal"), {"n": TRIGGER_NAME}).scalar()
            default = conn.execute(sa.text(
                "SELECT column_default FROM information_schema.columns WHERE table_name = 'resume_ingestion_drafts' "
                "AND column_name = 'revision'")).scalar()
        self.assertEqual(trigger, 0)
        self.assertIsNotNone(default, "the 0022 default stays after a 0023 downgrade")
        _legacy_update(self.engine, profile, "history = :h", {"h": "[]"})
        self.assertEqual(_revision(self.engine, profile), "R0-downgrade", "documented overlap gap while 0023 is absent")
        _alembic("upgrade", "head")
        with self.engine.connect() as conn:
            self.assertEqual(conn.execute(sa.text(
                "SELECT count(*) FROM pg_trigger WHERE tgname = :n AND NOT tgisinternal"), {"n": TRIGGER_NAME}).scalar(), 1)


if __name__ == "__main__":
    unittest.main()
