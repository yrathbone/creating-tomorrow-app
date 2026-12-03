"""Member draft routes under the two-phase interview-draft lifecycle (review-branch prototype, 2026-12-03). SQLite; synthetic
members only.

A draft past 30 days is MARKED, not deleted: the member no longer sees it, and GET /resume-draft answers
{"expired": true} until the frontend acknowledges the notice (POST /resume-draft/expiry-ack). Writing and discarding
routes treat a marked draft as no draft and delete it, so a new draft can take its place. Content is kept until the
sweep purges it (tests/test_draft_sweep.py). A recent draft behaves as before.
"""
import os
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

import abuse_guard as guard
from career.draft_retention import check_draft, live_draft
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

    # --- reading, the notice, and discarding

    def test_a_recent_draft_is_returned(self):
        self.put_draft(days_old=2)
        res = self.call("GET", "/resume-draft", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["roles"], [{"title": "Kept"}])
        self.assertNotIn("expired", res.json())  # no expiry notice for a live draft
        self.assertEqual(self.draft_rows(), 1)

    def test_an_expired_draft_is_marked_and_kept_and_the_notice_repeats_until_acknowledged(self):
        self.put_draft(days_old=31)
        before = self.draft_row().updated_at
        res = self.call("GET", "/resume-draft", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {"expired": True})
        row = self.draft_row()
        self.assertIsNotNone(row, "the draft is kept, not deleted")
        self.assertIsNotNone(row.expired_at)
        self.assertTrue(row.notice_pending)
        self.assertEqual(row.roles, [{"title": "Kept"}], "content is kept until the sweep purges it")
        self.assertLess(abs((_utc(row.updated_at) - _utc(before)).total_seconds()), 1,
                        "marking does not move the last-change time")
        # A lost response: the next load shows the notice again.
        again = self.call("GET", "/resume-draft", self.a)
        self.assertEqual(again.json(), {"expired": True})

    def test_acknowledging_the_notice_clears_it_and_the_next_load_shows_no_draft(self):
        self.put_draft(days_old=31)
        self.assertEqual(self.call("GET", "/resume-draft", self.a).json(), {"expired": True})
        ack = self.call("POST", "/resume-draft/expiry-ack", self.a)
        self.assertEqual(ack.status_code, 200, ack.text)
        self.assertEqual(ack.json(), {"acknowledged": True})
        self.assertIsNone(self.call("GET", "/resume-draft", self.a).json())
        row = self.draft_row()
        self.assertIsNotNone(row)  # still kept until the sweep purges it
        self.assertFalse(row.notice_pending)
        # Acknowledging twice is harmless.
        self.assertEqual(self.call("POST", "/resume-draft/expiry-ack", self.a).status_code, 200)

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

    def test_discarding_a_marked_and_acknowledged_draft_removes_it(self):
        self.put_draft(days_old=31)
        self.call("GET", "/resume-draft", self.a)
        self.call("POST", "/resume-draft/expiry-ack", self.a)
        res = self.call("DELETE", "/resume-draft", self.a)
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
        self.assertIsNone(row.expired_at)
        self.assertEqual(self.draft_rows(), 1)

    def test_starting_again_after_the_notice_replaces_the_marked_draft(self):
        # The member sees the notice, then starts over: the marked row is removed, so the one-draft rule holds.
        self.put_draft(days_old=31, role_title="Old")
        self.assertEqual(self.call("GET", "/resume-draft", self.a).json(), {"expired": True})
        with mock.patch("career.routes.extract_text_async", return_value="Jane Doe, cashier."), \
                mock.patch("career.routes.start_resume_review", return_value={
                    "roles": [{"title": "Fresh"}], "education": [], "certifications": [], "categories": [],
                    "questions": [], "analysis_summary": "",
                }):
            res = self.call("POST", "/resume-start", self.a, files={"resume_file": ("resume.txt", b"Jane Doe, cashier.", "text/plain")})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self.draft_row().roles, [{"title": "Fresh"}])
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


def _utc(dt):
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


class LifecycleFunctions(unittest.TestCase):
    """check_draft() and live_draft() on plain rows (no database), so each branch is exercised directly."""

    def _db_with(self, draft):
        db = mock.MagicMock()
        db.query.return_value.filter_by.return_value.one_or_none.return_value = draft
        db.execute.return_value.rowcount = 1  # the compare-and-set mark applied
        return db

    def _row(self, updated_at, expired_at=None, notice_pending=False):
        return type("Row", (), {"id": 7, "updated_at": updated_at, "expired_at": expired_at,
                                "notice_pending": notice_pending, "roles": [{"title": "Kept"}]})()

    def test_an_expired_draft_is_marked_kept_and_flagged_with_no_delete(self):
        draft = self._row(datetime.now(timezone.utc) - timedelta(days=31))
        db = self._db_with(draft)
        got, notice = check_draft(db, 1)
        self.assertIsNone(got)
        self.assertTrue(notice)
        db.execute.assert_called_once()
        db.delete.assert_not_called()

    def test_an_expired_draft_without_a_last_change_is_marked_without_the_notice(self):
        draft = self._row(None)
        db = self._db_with(draft)
        got, notice = check_draft(db, 1)
        self.assertIsNone(got)
        self.assertFalse(notice)
        db.execute.assert_called_once()
        db.delete.assert_not_called()

    def test_a_marked_draft_with_a_pending_notice_answers_the_notice_and_changes_nothing(self):
        draft = self._row(datetime.now(timezone.utc) - timedelta(days=31), expired_at=datetime.now(timezone.utc), notice_pending=True)
        db = self._db_with(draft)
        got, notice = check_draft(db, 1)
        self.assertIsNone(got)
        self.assertTrue(notice)
        db.execute.assert_not_called()
        db.delete.assert_not_called()

    def test_a_marked_draft_already_acknowledged_answers_nothing(self):
        draft = self._row(datetime.now(timezone.utc) - timedelta(days=31), expired_at=datetime.now(timezone.utc), notice_pending=False)
        db = self._db_with(draft)
        got, notice = check_draft(db, 1)
        self.assertIsNone(got)
        self.assertFalse(notice)
        db.delete.assert_not_called()

    def test_a_live_draft_is_returned_unflagged_and_untouched(self):
        draft = self._row(datetime.now(timezone.utc) - timedelta(days=2))
        db = self._db_with(draft)
        got, notice = check_draft(db, 1)
        self.assertIs(got, draft)
        self.assertFalse(notice)
        db.execute.assert_not_called()
        db.delete.assert_not_called()

    def test_live_draft_deletes_a_marked_row_so_a_new_draft_can_take_its_place(self):
        draft = self._row(datetime.now(timezone.utc) - timedelta(days=31), expired_at=datetime.now(timezone.utc), notice_pending=True)
        db = self._db_with(draft)
        self.assertIsNone(live_draft(db, 1))
        db.execute.assert_called_once()  # a delete by id, so a row the sweep already removed is not an error
        db.delete.assert_not_called()


if __name__ == "__main__":
    import unittest

    unittest.main()
