"""Stale-tab discard and simultaneous first start of a resume interview (#505, Deliverable B).

Defects reproduced on the candidate 7d40a0f (synthetic, SQLite, mocked AI):

1. DELETE /api/career/resume-draft ignored the page's state token. A page still showing an older interview, after another
   tab or device had started or saved a newer one, could delete that newer interview with "Start over".
2. Two first starts for a profile with no draft could both find no draft and both insert. The unique career_profile_id
   then failed the second commit, so the member got an unhandled server error after the AI call.

The fixes: the discard must carry the state token of the interview the page shows, and is refused (interview_changed) when
it is stale, missing or malformed; a first start that loses the insert race replaces the winner's draft, so both starts
end with one draft and the later start is the saved interview, as two starts in turn would be.

What these tests prove (SQLite, synthetic data, mocked AI): token-checked discard, refusal of stale, missing and malformed
tokens, no cross-account effect, a discard with nothing saved, the plain-language message for a gone interview, and the
race outcome (one draft, fresh revision, no 500). What they do NOT prove: PostgreSQL row-lock behaviour under real
concurrency (SQLite ignores FOR UPDATE and serializes the connection), the browser page, or real AI behaviour.

Run from the backend folder:  python -m unittest tests.test_interview_discard_and_first_start -v
"""
import io
import os
from unittest import mock

import abuse_guard
from career.draft_retention import DRAFT_GONE_MESSAGE, live_draft
from career.draft_state import INTERVIEW_CHANGED_CODE, INTERVIEW_CHANGED_MESSAGE
from models import ResumeIngestionDraft
from tests.test_ownership import SUB_A, SUB_B, OwnershipTestCase

START_RESULT = {
    "analysis_summary": "Summary",
    "roles": [{"title": "Cashier", "organization": "Corner Shop", "bullets": []}],
    "education": [],
    "certifications": [],
    "categories": ["Customer service"],
    "questions": [{"id": "q1", "category": "Customer service", "question": "Which shift did you cover?", "type": "detail"}],
    "skills": [],
}
RESUME_FILE = {"resume_file": ("resume.txt", io.BytesIO(b"Jane Doe. Cashier at a corner shop for five years."), "text/plain")}


class InterviewDraftTestCase(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        for p in (
            mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "1000/60"}),
            mock.patch.object(abuse_guard, "LIMITER", abuse_guard.SlidingWindowLimiter()),
        ):
            p.start()
            self.addCleanup(p.stop)
        self.onboard(self.a)
        self.onboard(self.b)

    def start(self, who):
        """What the page does when a member uploads a resume: /resume-start with the mocked AI result."""
        with mock.patch("career.routes.start_resume_review", return_value=START_RESULT):
            return self.call("POST", "/resume-start", who, files=RESUME_FILE)

    def token(self, who):
        return self.call("GET", "/resume-draft", who).json()["state_token"]

    def discard(self, who, state_token=None):
        """The page's Start over: the body carries the token the page holds, or nothing at all."""
        body = {} if state_token is None else {"state_token": state_token}
        return self.call("DELETE", "/resume-draft", who, json=body)

    def draft_revision(self, sub):
        with self.Session() as s:
            row = s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile_id_for(sub)).one_or_none()
            return None if row is None else row.revision

    def draft_count(self, sub):
        with self.Session() as s:
            return s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile_id_for(sub)).count()


class StaleTabDiscard(InterviewDraftTestCase):
    def test_a_stale_start_over_is_refused_and_keeps_the_newer_interview(self):
        self.assertEqual(self.start(self.a).status_code, 200)
        stale = self.token(self.a)  # this tab shows the first interview
        self.assertEqual(self.start(self.a).status_code, 200)  # another tab starts the interview again: new revision
        newer = self.draft_revision(SUB_A)

        res = self.discard(self.a, stale)

        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.json()["code"], INTERVIEW_CHANGED_CODE)
        self.assertEqual(res.json()["detail"], INTERVIEW_CHANGED_MESSAGE)
        self.assertEqual(self.draft_revision(SUB_A), newer, "the newer interview is kept, not deleted")

    def test_start_over_with_the_current_token_discards_the_interview(self):
        self.assertEqual(self.start(self.a).status_code, 200)
        current = self.token(self.a)

        res = self.discard(self.a, current)

        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), {"discarded": True})
        self.assertEqual(self.draft_count(SUB_A), 0)
        self.assertEqual(self.call("GET", "/resume-draft", self.a).json(), None)

    def test_start_over_without_a_token_is_refused_while_an_interview_exists(self):
        self.assertEqual(self.start(self.a).status_code, 200)
        before = self.draft_revision(SUB_A)

        for body in ({}, {"state_token": None}, {"state_token": ""}, {"state_token": "not-a-real-token"}):
            with self.subTest(body=body):
                res = self.call("DELETE", "/resume-draft", self.a, json=body)
                self.assertEqual(res.status_code, 409)
                self.assertEqual(res.json()["code"], INTERVIEW_CHANGED_CODE)
        self.assertEqual(self.draft_revision(SUB_A), before, "no missing or malformed token removes the interview")

    def test_start_over_with_nothing_saved_still_succeeds(self):
        res = self.discard(self.a)

        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), {"discarded": True})

    def test_one_members_token_never_discards_another_members_interview(self):
        self.assertEqual(self.start(self.a).status_code, 200)
        self.assertEqual(self.start(self.b).status_code, 200)
        b_token = self.token(self.b)
        a_before = self.draft_revision(SUB_A)

        res = self.discard(self.a, b_token)

        self.assertEqual(res.status_code, 409)
        self.assertEqual(self.draft_revision(SUB_A), a_before)
        self.assertEqual(self.draft_count(SUB_B), 1, "member B's interview is untouched by A's request")


class FirstStartRace(InterviewDraftTestCase):
    def test_two_first_starts_that_race_leave_one_draft_and_no_server_error(self):
        competitor = {}
        checks = {"n": 0}

        def racing_live_draft(db, career_profile_id, *, for_update=False):
            checks["n"] += 1
            if checks["n"] == 1:
                # Another first start for the same profile inserts its draft after this check found none.
                with self.Session() as s:
                    row = ResumeIngestionDraft(career_profile_id=career_profile_id, roles=[{"title": "Other tab"}], history=[])
                    s.add(row)
                    s.commit()
                    competitor["revision"] = row.revision
                return None
            return live_draft(db, career_profile_id, for_update=for_update)

        with mock.patch("career.routes.live_draft", side_effect=racing_live_draft):
            res = self.start(self.a)

        self.assertEqual(res.status_code, 200, "the losing first start must not fail with a server error")
        self.assertEqual(self.draft_count(SUB_A), 1, "the unique profile draft allows exactly one row")
        self.assertNotEqual(self.draft_revision(SUB_A), competitor["revision"], "the later start replaces the earlier one")
        self.assertEqual(self.token(self.a), res.json()["state_token"], "the page's token is the saved interview's token")


class DraftGoneCopy(InterviewDraftTestCase):
    def test_the_message_for_a_gone_interview_does_not_describe_an_expiry_that_no_longer_exists(self):
        self.assertNotIn("expired", DRAFT_GONE_MESSAGE.lower())
        self.assertIn("discarded", DRAFT_GONE_MESSAGE)
        self.assertTrue(DRAFT_GONE_MESSAGE.endswith("Start again from your resume."))

    def test_discover_on_a_discarded_interview_returns_the_corrected_message(self):
        self.assertEqual(self.start(self.a).status_code, 200)
        self.assertEqual(self.discard(self.a, self.token(self.a)).status_code, 200)

        res = self.call("POST", "/resume-discover", self.a, json={"resume_data": {"roles": []}, "history": []})

        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.json()["detail"], DRAFT_GONE_MESSAGE)
        with self.Session() as s:
            self.assertIsNone(live_draft(s, self.profile_id_for(SUB_A)))
