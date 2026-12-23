"""C-52 PostgreSQL checks for the interview discard and the first start (#505, Deliverable B).

Gated exactly like the other C-52 PostgreSQL suites: it runs ONLY against the configured disposable self-hosted test database
(tests/harness/pg_test_config.py). Otherwise every test reports NOT RUN with the gate's reason. Synthetic members only. A
dedicated schema is created for the run and dropped at the end.

What these prove on PostgreSQL, which the SQLite suite cannot:
  - two first starts that both find no draft, forced to interleave, end with one draft and no server error; the loser
    recovers through the unique career_profile_id instead of failing;
  - a stale Start over is refused while the row is locked, and the newer interview is kept.

NOT RUN in this cloud sandbox: no PostgreSQL server or founder-attested configuration is available here. Run only after the
founder has configured and confirmed the disposable database for that run. Never point this at a hosted, shared or production
database.

Run from the backend folder, with the C-52 test configuration in the environment:
  python -m unittest -v tests.test_postgres_interview_discard_and_start
"""
import asyncio
import os
import sys
import threading
import unittest
import uuid
from datetime import datetime, timezone
from unittest import mock

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(BACKEND, "tests", "harness"))
sys.path.insert(0, BACKEND)
import pg_test_config  # noqa: E402

try:
    CFG = pg_test_config.load()
    URL = CFG["url"]
    VERIFIED = pg_test_config.verify(CFG)
    SKIP_REASON = ""
except pg_test_config.ConfigError as e:
    CFG, URL, VERIFIED = None, "", None
    SKIP_REASON = str(e)

if VERIFIED is not None:
    import sqlalchemy as sa
    from sqlalchemy.orm import sessionmaker

    from career import routes
    from career.draft_state import interview_state_token
    from career.routes import ResumeDiscardRequest, _save_started_interview, discard_resume_draft
    from db import Base
    from models import CareerProfile, ResumeIngestionDraft, User

START_RESULT = {
    "analysis_summary": "Summary",
    "roles": [{"title": "Cashier", "organization": "Corner Shop", "bullets": []}],
    "education": [],
    "certifications": [],
    "categories": ["Customer service"],
    "questions": [{"id": "q1", "category": "Customer service", "question": "Which shift did you cover?", "type": "detail"}],
    "skills": [],
}


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class PostgresInterviewDraftAndStart(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = "c505_test_" + uuid.uuid4().hex[:10]
        url = URL.replace("postgresql://", "postgresql+psycopg://", 1)
        admin = sa.create_engine(url)
        with admin.begin() as c:
            c.execute(sa.text(f'create schema "{cls.schema}"'))
        admin.dispose()
        cls.engine = sa.create_engine(url, connect_args={"options": f"-csearch_path={cls.schema}"}, pool_size=6, max_overflow=2)
        Base.metadata.create_all(cls.engine)
        cls.Session = sessionmaker(bind=cls.engine)

    @classmethod
    def tearDownClass(cls):
        cls.engine.dispose()
        admin = sa.create_engine(URL.replace("postgresql://", "postgresql+psycopg://", 1))
        with admin.begin() as c:
            c.execute(sa.text(f'drop schema "{cls.schema}" cascade'))
        admin.dispose()

    def new_member(self):
        """A synthetic member and an empty Career Profile. Returns the user's ID and the profile's ID."""
        with self.Session() as s:
            user = User(cognito_sub="pg505-" + uuid.uuid4().hex[:8], consent_given_at=datetime.now(timezone.utc))
            s.add(user)
            s.flush()
            profile = CareerProfile(user_id=user.id)
            s.add(profile)
            s.commit()
            return user.id, profile.id

    def draft_rows(self, profile_id):
        with self.Session() as s:
            return s.query(ResumeIngestionDraft).filter_by(career_profile_id=profile_id).count()

    def test_two_first_starts_forced_to_interleave_leave_one_draft_and_neither_fails(self):
        _, profile_id = self.new_member()
        real_live_draft = routes.live_draft
        both_checked = threading.Barrier(2)
        local = threading.local()
        revisions, errors = {}, []

        def check_then_wait(db, career_profile_id, *, for_update=False):
            # The first check of each start sees no draft. Both starts wait here, so both go on to insert.
            found = real_live_draft(db, career_profile_id, for_update=for_update)
            local.checks = getattr(local, "checks", 0) + 1
            if local.checks == 1:
                both_checked.wait(timeout=30)
            return found

        def start(name):
            try:
                with self.Session() as s:
                    revisions[name] = _save_started_interview(s, profile_id, START_RESULT).revision
            except Exception as e:  # collected and asserted below, so a thread failure is never silent
                errors.append(f"{name}: {e!r}")

        with mock.patch("career.routes.live_draft", side_effect=check_then_wait):
            threads = [threading.Thread(target=start, args=(n,)) for n in ("first", "second")]
            for t in threads:
                t.start()
            for t in threads:
                t.join(timeout=120)

        self.assertEqual(errors, [], "neither concurrent first start may fail with a server error")
        self.assertEqual(len(revisions), 2)
        self.assertEqual(self.draft_rows(profile_id), 1, "the unique profile draft allows exactly one row")
        with self.Session() as s:
            saved = s.query(ResumeIngestionDraft).filter_by(career_profile_id=profile_id).one()
            self.assertIn(saved.revision, revisions.values(), "the saved draft is the later start's interview")

    def test_a_stale_start_over_is_refused_under_the_row_lock_and_keeps_the_newer_interview(self):
        user_id, profile_id = self.new_member()
        with self.Session() as s:
            _save_started_interview(s, profile_id, START_RESULT)
            stale = interview_state_token(profile_id, s.query(ResumeIngestionDraft).filter_by(career_profile_id=profile_id).one())
        with self.Session() as s:
            newer_revision = _save_started_interview(s, profile_id, START_RESULT).revision  # another tab starts again

        with self.Session() as s:
            user = s.get(User, user_id)
            res = asyncio.run(discard_resume_draft(req=ResumeDiscardRequest(state_token=stale), current_user=user, db=s))

        self.assertEqual(res.status_code, 409)
        self.assertEqual(self.draft_rows(profile_id), 1, "the newer interview is kept")
        with self.Session() as s:
            self.assertEqual(s.query(ResumeIngestionDraft).filter_by(career_profile_id=profile_id).one().revision, newer_revision)
