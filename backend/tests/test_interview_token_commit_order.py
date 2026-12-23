"""The interview state token is computed from the state the transaction writes, before the commit (#534, Codex P2 on #531).

Defect on the old head 526e2d0 (synthetic, SQLite, mocked AI): /resume-start and /resume-discover committed the interview and only
then computed the state token from the draft. After a commit the draft is expired, so the token was read back from whatever the
database held at that moment. If another tab or device replaced the interview in the gap between that commit and the response,
the response carried the replacement's token. A page still showing the older interview could then send its next round, Save, or
Discard with a token the server accepted.

The fix: the token is computed after a flush and a refresh, under the row lock, before the commit. The response returns it only
after the commit succeeds.

What these tests prove on SQLite: the gap between commit and response is forced deterministically; a replacement right after the
commit refuses the token on discover, save and discard with 409; an identical replacement gets a different revision, so it refuses
the token too; an uninterrupted start or round keeps a valid token; a failed commit returns no token and writes nothing; and a
first start that loses the insert race retries and returns the token of the interview it saved.

What they do NOT prove: PostgreSQL row locks under real concurrency. SQLite ignores FOR UPDATE. The PostgreSQL versions are in
backend/tests/test_postgres_interview_discard_and_start.py and run only on the C-52 gate.

Run from the backend folder:  python -m unittest tests.test_interview_token_commit_order -v
"""
import asyncio
import io
import unittest
from datetime import datetime, timezone
from unittest import mock

from fastapi import UploadFile
from fastapi.responses import JSONResponse
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from career import routes
from career.draft_state import interview_state_token, token_matches
from career.routes import ResumeDiscardRequest, ResumeDiscoverRequest, ResumeSaveRequest
from db import Base
from models import CareerProfile, ResumeIngestionDraft, User

ROLES = [{"title": "Cashier", "organization": "Corner Shop", "bullets": []}]
CATEGORIES = ["Customer service"]
QUESTIONS = [{"id": "q1", "category": "Customer service", "question": "Which shift did you cover?", "type": "detail"}]
NEXT_QUESTIONS = [{"id": "q2", "category": "Customer service", "question": "Who did you train?", "type": "detail"}]

# /resume-start's result for this synthetic resume. The same content is used for the identical-replacement cases.
INTERVIEW = {
    "analysis_summary": "Summary", "roles": ROLES, "education": [], "certifications": [],
    "categories": CATEGORIES, "questions": QUESTIONS, "skills": [],
}
# Another tab's different interview for the same profile.
OTHER_TAB_INTERVIEW = {**INTERVIEW, "analysis_summary": "Summary from another tab"}
ROUND_RESULT = {"stage": "questions", "questions": NEXT_QUESTIONS}


class StorageFailure(Exception):
    """Stands in for a commit that the database refuses."""


class InterviewTokenCommitOrder(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(engine)
        self.addCleanup(engine.dispose)
        self.Session = sessionmaker(bind=engine)
        with self.Session() as s:
            user = User(cognito_sub="commit-order-member", consent_given_at=datetime.now(timezone.utc))
            s.add(user)
            s.flush()
            s.add(CareerProfile(user_id=user.id))
            s.commit()
            self.user_id = user.id
            self.profile_id = s.query(CareerProfile).filter_by(user_id=user.id).one().id

        # Parsing runs in a separate process in production. These tests need only the text, so it is replaced.
        for patcher in (
            mock.patch.object(routes, "extract_text_async", new=mock.AsyncMock(return_value="Cashier at Corner Shop.")),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    # -- route calls, made directly with a session the test controls -----------------------------------------------
    def user(self, db):
        return db.get(User, self.user_id)

    def start(self, db, result=INTERVIEW):
        upload = UploadFile(file=io.BytesIO(b"resume"), filename="resume.txt")
        with mock.patch.object(routes, "start_resume_review", return_value=result):
            return asyncio.run(routes.resume_start(resume_file=upload, current_user=self.user(db), db=db))

    def round(self, db, token):
        req = ResumeDiscoverRequest(resume_data={"roles": ROLES}, categories=CATEGORIES, history=[], state_token=token)
        with mock.patch.object(routes, "discover", return_value=ROUND_RESULT) as ai:
            res = asyncio.run(routes.resume_discover(req=req, current_user=self.user(db), db=db))
        return res, ai

    def discard(self, db, token):
        req = ResumeDiscardRequest(state_token=token)
        return asyncio.run(routes.discard_resume_draft(req=req, current_user=self.user(db), db=db))

    def save(self, db, token):
        req = ResumeSaveRequest(roles=[], state_token=token)
        return asyncio.run(routes.save_resume_roles(req=req, current_user=self.user(db), db=db))

    # -- forcing the window between a commit and the response ------------------------------------------------------
    def after_next_commit(self, db, other_tab):
        """Runs other_tab() right after this session's next commit, before the route builds its response."""
        real_commit = db.commit

        def commit_then_other_tab():
            real_commit()
            db.commit = real_commit  # only the next commit is intercepted
            other_tab()

        db.commit = commit_then_other_tab

    def another_tab_replaces_with(self, result):
        def replace():
            with self.Session() as other:
                routes._save_started_interview(other, self.profile_id, result)

        return replace

    # -- what the database holds now ------------------------------------------------------------------------------
    def saved_token(self):
        with self.Session() as s:
            draft = s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile_id).one_or_none()
            return None if draft is None else interview_state_token(self.profile_id, draft)

    def saved_rows(self):
        with self.Session() as s:
            return s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile_id).count()

    def assert_refused_by_the_saved_interview(self, token):
        with self.Session() as s:
            current = s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile_id).one()
            self.assertFalse(token_matches(self.profile_id, current, token),
                             "the token from the response must not match the interview saved now")

    def assert_stale_token_refused_on_every_write(self, token, rows_before):
        """Discover, Save, and Discard all answer 409 and change nothing."""
        with self.Session() as s:
            res, ai = self.round(s, token)
        self.assertIsInstance(res, JSONResponse)
        self.assertEqual(res.status_code, 409)
        ai.assert_not_called()  # no AI call for a stale round

        with self.Session() as s:
            res = self.save(s, token)
        self.assertIsInstance(res, JSONResponse)
        self.assertEqual(res.status_code, 409)

        with self.Session() as s:
            res = self.discard(s, token)
        self.assertIsInstance(res, JSONResponse)
        self.assertEqual(res.status_code, 409)
        self.assertEqual(self.saved_rows(), rows_before, "the interview saved now is kept")

    # -- tests ----------------------------------------------------------------------------------------------------
    def test_start_token_is_refused_when_another_tab_replaces_the_interview_right_after_the_commit(self):
        with self.Session() as s:
            self.after_next_commit(s, self.another_tab_replaces_with(OTHER_TAB_INTERVIEW))
            res = self.start(s, result=INTERVIEW)
        token = res["state_token"]

        self.assert_refused_by_the_saved_interview(token)
        self.assert_stale_token_refused_on_every_write(token, rows_before=1)

    def test_identical_replacement_right_after_the_commit_still_refuses_the_start_token(self):
        # Same content, new revision: the token must still stop matching (PR #74, S5).
        with self.Session() as s:
            self.after_next_commit(s, self.another_tab_replaces_with(INTERVIEW))
            res = self.start(s, result=INTERVIEW)
        token = res["state_token"]

        self.assertNotEqual(token, self.saved_token())
        self.assert_refused_by_the_saved_interview(token)
        self.assert_stale_token_refused_on_every_write(token, rows_before=1)

    def test_round_token_is_refused_when_another_tab_replaces_the_interview_right_after_the_commit(self):
        with self.Session() as s:
            start_token = self.start(s)["state_token"]
        with self.Session() as s:
            self.after_next_commit(s, self.another_tab_replaces_with(OTHER_TAB_INTERVIEW))
            res, ai = self.round(s, start_token)
        self.assertEqual(ai.call_count, 1)  # the round was valid when it was sent, so its write committed
        self.assertIsInstance(res, dict)
        token = res["state_token"]

        self.assert_refused_by_the_saved_interview(token)
        self.assert_stale_token_refused_on_every_write(token, rows_before=1)

    def test_control_uninterrupted_start_and_round_tokens_stay_valid(self):
        with self.Session() as s:
            start_token = self.start(s)["state_token"]
        self.assertEqual(start_token, self.saved_token())

        with self.Session() as s:
            res, _ai = self.round(s, start_token)
        self.assertIsInstance(res, dict)
        round_token = res["state_token"]
        self.assertEqual(round_token, self.saved_token())
        self.assertNotEqual(round_token, start_token, "a successful round is a new saved state")

        with self.Session() as s:
            res = self.discard(s, round_token)
        self.assertEqual(res, {"discarded": True})
        self.assertEqual(self.saved_rows(), 0)

    def test_commit_failure_on_start_returns_no_token_and_keeps_the_saved_interview(self):
        with self.Session() as s:
            kept_token = self.start(s)["state_token"]

        with self.Session() as s:
            s.commit = mock.Mock(side_effect=StorageFailure("simulated commit failure"))
            with self.assertRaises(StorageFailure):
                self.start(s, result=OTHER_TAB_INTERVIEW)

        self.assertEqual(self.saved_token(), kept_token, "the failed start wrote nothing")
        self.assertEqual(self.saved_rows(), 1)

    def test_commit_failure_on_round_returns_no_token_and_keeps_the_saved_interview(self):
        with self.Session() as s:
            start_token = self.start(s)["state_token"]

        with self.Session() as s:
            s.commit = mock.Mock(side_effect=StorageFailure("simulated commit failure"))
            with self.assertRaises(StorageFailure):
                self.round(s, start_token)

        self.assertEqual(self.saved_token(), start_token, "the failed round wrote nothing, so its token still matches")

    def test_first_start_that_loses_the_insert_race_retries_and_returns_the_token_of_the_interview_it_saved(self):
        with self.Session() as winner:
            self.start(winner, result=INTERVIEW)  # the winner's draft is committed first

        real_live_draft = routes.live_draft
        calls = {"n": 0}

        def first_check_sees_no_draft(db, career_profile_id, *, for_update=False):
            # The loser looked before the winner's insert, so its first check finds nothing. Its insert then hits the
            # unique career_profile_id and it retries under the row lock, replacing the winner's draft.
            calls["n"] += 1
            if calls["n"] == 1:
                return None
            return real_live_draft(db, career_profile_id, for_update=for_update)

        with self.Session() as loser, mock.patch.object(routes, "live_draft", side_effect=first_check_sees_no_draft):
            res = self.start(loser, result=OTHER_TAB_INTERVIEW)

        self.assertEqual(calls["n"], 2, "the loser checked again after the IntegrityError")
        self.assertEqual(self.saved_rows(), 1)
        self.assertEqual(res["state_token"], self.saved_token(), "the token belongs to the interview the loser saved")
        with self.Session() as s:
            saved = s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile_id).one()
            self.assertEqual(saved.analysis_summary, OTHER_TAB_INTERVIEW["analysis_summary"])


if __name__ == "__main__":
    unittest.main()
