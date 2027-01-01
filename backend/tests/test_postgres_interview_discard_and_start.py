"""C-52 PostgreSQL checks for the interview discard, the first start, and the state token (#505, Deliverable B; #534).

Gated exactly like the other C-52 PostgreSQL suites: it runs ONLY against the configured disposable self-hosted test database
(tests/harness/pg_test_config.py). Otherwise every test reports NOT RUN with the gate's reason. Synthetic members only. A
dedicated schema is created for the run and dropped at the end.

What these prove on PostgreSQL, which the SQLite suite cannot:
  - two first starts that both find no draft, forced to interleave, end with one draft and no server error; the loser
    recovers through the unique career_profile_id instead of failing, and the saved draft's token is the one that start returned;
  - a stale Start over is refused while the row is locked, and the newer interview is kept;
  - (#534) a replacement committed by another session right after a start's or a round's commit refuses the token that the
    response carries, on discover, save, and discard, with 409 and no AI call and no write; an identical replacement refuses it too;
  - (#534) an uninterrupted start and round keep valid tokens, and a failed commit returns no token and writes nothing.

NOT RUN in this cloud sandbox: no PostgreSQL server or founder-attested configuration is available here. Run only after the
founder has configured and confirmed the disposable database for that run. Never point this at a hosted, shared or production
database. The C-52 workflow runs this module on a throwaway PostgreSQL 18 container.

Run from the backend folder, with the C-52 test configuration in the environment:
  python -m unittest -v tests.test_postgres_interview_discard_and_start
"""
import asyncio
import io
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
    from fastapi import UploadFile
    from fastapi.responses import JSONResponse
    from sqlalchemy.orm import sessionmaker

    from career import routes
    from career.draft_state import interview_state_token, token_matches
    from career.routes import ResumeDiscardRequest, ResumeDiscoverRequest, ResumeSaveRequest, _save_started_interview, discard_resume_draft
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
# Another tab's different interview for the same profile.
OTHER_RESULT = {**START_RESULT, "analysis_summary": "Summary from another tab"}
# The next round the AI returns (mocked).
ROUND_RESULT = {
    "stage": "questions",
    "questions": [{"id": "q2", "category": "Customer service", "question": "Who did you train?", "type": "detail"}],
}


class CommitRefused(Exception):
    """Stands in for a commit that the database refuses."""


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

    def saved_token(self, profile_id):
        with self.Session() as s:
            draft = s.query(ResumeIngestionDraft).filter_by(career_profile_id=profile_id).one_or_none()
            return None if draft is None else interview_state_token(profile_id, draft)

    # -- route calls, made with a session the test controls ---------------------------------------------------------
    def start_route(self, db, user_id, result=START_RESULT):
        upload = UploadFile(file=io.BytesIO(b"resume"), filename="resume.txt")
        with mock.patch.object(routes, "extract_text_async", new=mock.AsyncMock(return_value="Cashier at Corner Shop.")):
            with mock.patch.object(routes, "start_resume_review", return_value=result):
                return asyncio.run(routes.resume_start(resume_file=upload, current_user=db.get(User, user_id), db=db))

    def round_route(self, db, user_id, token):
        req = ResumeDiscoverRequest(
            resume_data={"roles": START_RESULT["roles"]}, categories=START_RESULT["categories"], history=[], state_token=token,
        )
        with mock.patch.object(routes, "discover", return_value=ROUND_RESULT) as ai:
            res = asyncio.run(routes.resume_discover(req=req, current_user=db.get(User, user_id), db=db))
        return res, ai

    def discard_route(self, db, user_id, token):
        req = ResumeDiscardRequest(state_token=token)
        return asyncio.run(discard_resume_draft(req=req, current_user=db.get(User, user_id), db=db))

    def save_route(self, db, user_id, token):
        req = ResumeSaveRequest(roles=[], state_token=token)
        return asyncio.run(routes.save_resume_roles(req=req, current_user=db.get(User, user_id), db=db))

    def after_next_commit(self, db, other_tab):
        """Runs other_tab() right after this session's next commit, before the route builds its response."""
        real_commit = db.commit

        def commit_then_other_tab():
            real_commit()
            db.commit = real_commit  # only the next commit is intercepted
            other_tab()

        db.commit = commit_then_other_tab

    def replace_in_another_tab(self, profile_id, result):
        def replace():
            with self.Session() as other:  # a separate session, as another tab or device would have
                _save_started_interview(other, profile_id, result)

        return replace

    def assert_refused_on_every_write(self, user_id, profile_id, token):
        """The token matches no saved state, so discover, save, and discard each answer 409 and change nothing."""
        with self.Session() as s:
            current = s.query(ResumeIngestionDraft).filter_by(career_profile_id=profile_id).one()
            self.assertFalse(token_matches(profile_id, current, token), "the token must not match the interview saved now")

        with self.Session() as s:
            res, ai = self.round_route(s, user_id, token)
        self.assertIsInstance(res, JSONResponse)
        self.assertEqual(res.status_code, 409)
        ai.assert_not_called()

        with self.Session() as s:
            res = self.save_route(s, user_id, token)
        self.assertIsInstance(res, JSONResponse)
        self.assertEqual(res.status_code, 409)

        with self.Session() as s:
            res = self.discard_route(s, user_id, token)
        self.assertIsInstance(res, JSONResponse)
        self.assertEqual(res.status_code, 409)
        self.assertEqual(self.draft_rows(profile_id), 1, "the interview saved now is kept")

    # -- tests ------------------------------------------------------------------------------------------------------
    def test_two_first_starts_forced_to_interleave_leave_one_draft_and_neither_fails(self):
        _, profile_id = self.new_member()
        real_live_draft = routes.live_draft
        both_checked = threading.Barrier(2)
        local = threading.local()
        tokens, errors = {}, []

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
                    tokens[name] = _save_started_interview(s, profile_id, START_RESULT)
            except Exception as e:  # collected and asserted below, so a thread failure is never silent
                errors.append(f"{name}: {e!r}")

        with mock.patch("career.routes.live_draft", side_effect=check_then_wait):
            threads = [threading.Thread(target=start, args=(n,)) for n in ("first", "second")]
            for t in threads:
                t.start()
            for t in threads:
                t.join(timeout=120)

        self.assertEqual(errors, [], "neither concurrent first start may fail with a server error")
        self.assertEqual(len(tokens), 2)
        self.assertEqual(self.draft_rows(profile_id), 1, "the unique profile draft allows exactly one row")
        self.assertIn(self.saved_token(profile_id), tokens.values(),
                      "the saved draft is the later start's interview, and that start returned its token")

    def test_a_stale_start_over_is_refused_under_the_row_lock_and_keeps_the_newer_interview(self):
        user_id, profile_id = self.new_member()
        with self.Session() as s:
            _save_started_interview(s, profile_id, START_RESULT)
            stale = self.saved_token(profile_id)
        with self.Session() as s:
            newer_token = _save_started_interview(s, profile_id, START_RESULT)  # another tab starts again

        with self.Session() as s:
            res = self.discard_route(s, user_id, stale)

        self.assertEqual(res.status_code, 409)
        self.assertEqual(self.draft_rows(profile_id), 1, "the newer interview is kept")
        self.assertEqual(self.saved_token(profile_id), newer_token)

    def test_start_token_is_refused_on_every_write_when_another_tab_replaces_right_after_the_commit(self):
        user_id, profile_id = self.new_member()
        with self.Session() as s:
            self.after_next_commit(s, self.replace_in_another_tab(profile_id, OTHER_RESULT))
            res = self.start_route(s, user_id)
        token = res["state_token"]

        self.assertNotEqual(token, self.saved_token(profile_id), "the response carries the token of the start's own interview")
        self.assert_refused_on_every_write(user_id, profile_id, token)

    def test_identical_replacement_right_after_the_commit_refuses_the_start_token(self):
        # Same content, new revision: the token must still stop matching (PR #74, S5).
        user_id, profile_id = self.new_member()
        with self.Session() as s:
            self.after_next_commit(s, self.replace_in_another_tab(profile_id, START_RESULT))
            res = self.start_route(s, user_id)
        token = res["state_token"]

        self.assertNotEqual(token, self.saved_token(profile_id), "identical content still gets a new revision")
        self.assert_refused_on_every_write(user_id, profile_id, token)

    def test_round_token_is_refused_on_every_write_when_another_tab_replaces_right_after_the_commit(self):
        user_id, profile_id = self.new_member()
        with self.Session() as s:
            start_token = self.start_route(s, user_id)["state_token"]
        with self.Session() as s:
            self.after_next_commit(s, self.replace_in_another_tab(profile_id, OTHER_RESULT))
            res, ai = self.round_route(s, user_id, start_token)
        self.assertEqual(ai.call_count, 1)  # the round was valid when it was sent, so its write committed
        self.assertIsInstance(res, dict)
        token = res["state_token"]

        self.assertNotEqual(token, self.saved_token(profile_id))
        self.assert_refused_on_every_write(user_id, profile_id, token)

    def test_control_uninterrupted_start_and_round_tokens_match_the_saved_state_and_stay_valid(self):
        user_id, profile_id = self.new_member()
        with self.Session() as s:
            start_token = self.start_route(s, user_id)["state_token"]
        self.assertEqual(start_token, self.saved_token(profile_id))

        with self.Session() as s:
            res, _ai = self.round_route(s, user_id, start_token)
        self.assertIsInstance(res, dict)
        self.assertEqual(res["state_token"], self.saved_token(profile_id))

        with self.Session() as s:
            res = self.discard_route(s, user_id, res["state_token"])
        self.assertEqual(res, {"discarded": True})
        self.assertEqual(self.draft_rows(profile_id), 0)

    def test_commit_failure_returns_no_token_and_keeps_the_saved_interview(self):
        user_id, profile_id = self.new_member()
        with self.Session() as s:
            kept = self.start_route(s, user_id)["state_token"]

        with self.Session() as s:
            s.commit = mock.Mock(side_effect=CommitRefused("simulated commit failure"))
            with self.assertRaises(CommitRefused):
                self.start_route(s, user_id, result=OTHER_RESULT)
        self.assertEqual(self.saved_token(profile_id), kept, "the failed start wrote nothing")

        with self.Session() as s:
            s.commit = mock.Mock(side_effect=CommitRefused("simulated commit failure"))
            with self.assertRaises(CommitRefused):
                self.round_route(s, user_id, kept)
        self.assertEqual(self.saved_token(profile_id), kept, "the failed round wrote nothing, so its token still matches")
        self.assertEqual(self.draft_rows(profile_id), 1)
