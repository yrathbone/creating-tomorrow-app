"""Member draft routes honour the 30-day interview-draft retention (PR #75, review branch). SQLite; synthetic members only.

An expired draft is deleted by the first draft-loading route that touches it, and then counts as no draft: GET returns
null, which the frontend already treats as "upload a resume". Nothing is sent to the AI for a draft that is gone, and a
recent draft behaves as before.
"""
import os
from datetime import datetime, timedelta, timezone
from unittest import mock

import abuse_guard as guard
from models import ResumeIngestionDraft
from tests.test_ownership import SUB_A, OwnershipTestCase


class DraftRetentionOnMemberRoutes(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        for patcher in (
            mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "1000/60"}),
            mock.patch.object(guard, "LIMITER", guard.SlidingWindowLimiter()),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        guard.IN_FLIGHT.reset()
        self.onboard(self.a)

    def put_draft(self, days_old, role_title="Kept"):
        pid = self.profile_id_for(SUB_A)
        with self.Session() as s:
            s.add(ResumeIngestionDraft(
                career_profile_id=pid,
                roles=[{"title": role_title}],
                history=[],
                updated_at=datetime.now(timezone.utc) - timedelta(days=days_old),
            ))
            s.commit()

    def draft_rows(self):
        pid = self.profile_id_for(SUB_A)
        with self.Session() as s:
            return s.query(ResumeIngestionDraft).filter_by(career_profile_id=pid).count()

    def draft_row(self):
        pid = self.profile_id_for(SUB_A)
        with self.Session() as s:
            return s.query(ResumeIngestionDraft).filter_by(career_profile_id=pid).one_or_none()

    # --- reading and discarding

    def test_a_recent_draft_is_returned(self):
        self.put_draft(days_old=2)
        res = self.call("GET", "/resume-draft", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["roles"], [{"title": "Kept"}])
        self.assertEqual(self.draft_rows(), 1)

    def test_an_expired_draft_is_not_returned_and_is_removed(self):
        self.put_draft(days_old=31)
        res = self.call("GET", "/resume-draft", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertIsNone(res.json())
        self.assertEqual(self.draft_rows(), 0)

    def test_with_no_draft_the_answer_is_none(self):
        res = self.call("GET", "/resume-draft", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertIsNone(res.json())

    def test_discarding_an_expired_draft_removes_it(self):
        self.put_draft(days_old=40)
        res = self.call("DELETE", "/resume-draft", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {"discarded": True})
        self.assertEqual(self.draft_rows(), 0)

    # --- starting a new interview over an expired draft

    def test_starting_again_replaces_an_expired_draft_with_a_new_one(self):
        self.put_draft(days_old=31, role_title="Old")
        with mock.patch("career.routes.extract_text_async", return_value="Jane Doe, cashier."), \
                mock.patch("career.routes.start_resume_review", return_value={
                    "roles": [{"title": "Fresh"}], "education": [], "certifications": [], "categories": [],
                    "questions": [], "analysis_summary": "",
                }):
            res = self.call("POST", "/resume-start", self.a, files={"resume_file": ("resume.txt", b"Jane Doe, cashier.", "text/plain")})
        self.assertEqual(res.status_code, 200, res.text)
        row = self.draft_row()
        self.assertEqual(row.roles, [{"title": "Fresh"}])
        self.assertEqual(self.draft_rows(), 1)

    # --- continuing an interview

    def test_discover_on_an_expired_draft_answers_without_saving_to_it(self):
        self.put_draft(days_old=31)
        with mock.patch("career.routes.discover", return_value={"stage": "ask", "questions": [{"question": "Which role?"}]}) as ai:
            res = self.call("POST", "/resume-discover", self.a, json={"resume_data": {"roles": []}})
        self.assertEqual(res.status_code, 200, res.text)
        ai.assert_called_once()
        self.assertEqual(self.draft_rows(), 0)

    def test_discover_on_a_recent_draft_still_updates_it(self):
        self.put_draft(days_old=2)
        with mock.patch("career.routes.discover", return_value={"stage": "ask", "questions": [{"question": "Which role?"}]}):
            res = self.call("POST", "/resume-discover", self.a, json={"resume_data": {"roles": []}, "round_number": 1})
        self.assertEqual(res.status_code, 200, res.text)
        row = self.draft_row()
        self.assertIsNotNone(row)
        self.assertEqual(row.round_number, 2)

    def test_saving_on_an_expired_draft_saves_the_roles_and_drops_the_draft(self):
        self.put_draft(days_old=31)
        res = self.call("POST", "/resume-save", self.a, json={"roles": [{"title": "Saved role", "organization": "Org", "bullets": []}]})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self.draft_rows(), 0)
        self.assertIsNone(self.call("GET", "/resume-draft", self.a).json())


if __name__ == "__main__":
    import unittest

    unittest.main()
