"""#695: unsent resume-interview answers are not kept unless the storage switch is on (founder Option B, 2026-12-28).

The switch is CT_UNSENT_ANSWER_STORAGE_ENABLED. Only 1, true, yes or on turns it on; no value, or any other value, is off. While it
is off the server reads, writes and purges no unsent text. A save is refused before anything is read or written (404, code
answer_storage_off), and a read answers {"storage_enabled": false}. Applying migration 0027 does not turn storage on. Deliberate
removal and the other discard paths still delete rows. Synthetic data only; a fresh in-memory SQLite database per test.

Run from the backend folder:  python3 -m unittest tests.test_answer_storage_default_off_695 -v
"""
import os
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from career import answer_drafts
from models import ResumeAnswerDraft, ResumeIngestionDraft
from tests.test_ownership import SUB_A, OwnershipTestCase

T0 = datetime(2026, 12, 28, 12, 0, tzinfo=timezone.utc)
QUESTIONS = [{"id": "q1", "category": "Teaching", "question": "Describe a lesson you planned.", "type": "detail"}]
SYNTHETIC_SAVED = "Synthetic unsent answer, kept before the switch was off."
SYNTHETIC_TYPED = "Synthetic answer typed by the member."


class SwitchValues(unittest.TestCase):
    def test_only_explicit_on_values_turn_storage_on(self):
        with mock.patch.dict("os.environ"):
            os.environ.pop(answer_drafts.STORAGE_ENV, None)
            self.assertFalse(answer_drafts.storage_enabled(), "no value at all is off")
        for value in ["", "   ", "0", "false", "no", "off", "enabled", "2", "y", "onn"]:
            with self.subTest(value=value), mock.patch.dict("os.environ", {answer_drafts.STORAGE_ENV: value}):
                self.assertFalse(answer_drafts.storage_enabled())
        for value in ["1", "true", "yes", "on", " TRUE ", "On"]:
            with self.subTest(value=value), mock.patch.dict("os.environ", {answer_drafts.STORAGE_ENV: value}):
                self.assertTrue(answer_drafts.storage_enabled())


class StorageOff(OwnershipTestCase):
    """The default: the switch has no value. Every case here runs with storage off."""

    def setUp(self):
        super().setUp()
        self.now = T0
        clock = mock.patch.object(answer_drafts, "utc_now", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        environment = mock.patch.dict("os.environ")
        environment.start()
        self.addCleanup(environment.stop)
        os.environ.pop(answer_drafts.STORAGE_ENV, None)
        self.onboard(self.a)  # consent creates the member's Career Profile, as it does for a real member
        with self.Session() as s:
            s.add(ResumeIngestionDraft(career_profile_id=self.profile_id_for(SUB_A), roles=[{"title": "Teacher"}], history=[],
                                       pending_questions=QUESTIONS, round_number=1, updated_at=T0))
            s.commit()

    def saved_revision(self):
        with self.Session() as s:
            return s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile_id_for(SUB_A)).one().revision

    def seed_row(self, started):
        """A row as an earlier, switched-on period would have left it. Synthetic text."""
        with self.Session() as s:
            s.add(ResumeAnswerDraft(career_profile_id=self.profile_id_for(SUB_A), interview_revision=self.saved_revision(), round_number=1,
                                    answers={"q1": SYNTHETIC_SAVED}, window_started_at=started,
                                    expires_at=started + answer_drafts.ANSWER_DRAFT_LIFETIME, updated_at=started))
            s.commit()

    def stored(self):
        with self.Session() as s:
            return [dict(row.answers) for row in s.query(ResumeAnswerDraft).all()]

    def put(self, *, answers=None, window=None, version=None):
        token = self.call("GET", "/resume-draft", self.a).json()["state_token"]
        body = {"state_token": token, "round_number": 1, "answers": answers or {"q1": SYNTHETIC_TYPED}, "known_version": version}
        if window is not None:
            body["window_started_at"] = window.isoformat()
        return self.call("PUT", "/resume-answer-draft", self.a, json=body)

    def test_read_says_storage_is_off_and_touches_no_row(self):
        self.seed_row(started=T0 - timedelta(days=2))  # long past its deadline: a purge would delete it
        with mock.patch.object(answer_drafts, "read_answers") as read, mock.patch.object(answer_drafts, "purge_expired") as purge:
            res = self.call("GET", "/resume-answer-draft", self.a)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), {"storage_enabled": False})
        read.assert_not_called()
        purge.assert_not_called()
        self.assertEqual(self.stored(), [{"q1": SYNTHETIC_SAVED}], "nothing is purged or changed while storage is off")

    def test_save_is_refused_before_anything_is_written(self):
        res = self.put(window=T0)
        self.assertEqual(res.status_code, 404)
        self.assertEqual(res.json()["code"], answer_drafts.STORAGE_OFF_CODE)
        self.assertEqual(self.stored(), [], "no row is created")

    def test_a_save_without_a_window_is_refused_too(self):
        self.assertEqual(self.put().status_code, 404)
        self.assertEqual(self.stored(), [])

    def test_a_refused_save_leaves_an_existing_row_as_it_was(self):
        self.seed_row(started=T0)
        res = self.put(answers={"q1": "A different synthetic answer."}, window=T0)
        self.assertEqual(res.status_code, 404)
        self.assertEqual(self.stored(), [{"q1": SYNTHETIC_SAVED}])

    def test_the_migrated_table_alone_does_not_turn_storage_on(self):
        with self.Session() as s:
            self.assertTrue(answer_drafts.table_present(s), "the table exists, as it does after migration 0027")
        self.assertEqual(self.call("GET", "/resume-answer-draft", self.a).json(), {"storage_enabled": False})
        self.assertEqual(self.put(window=T0).status_code, 404)

    def test_values_other_than_on_keep_storage_off_for_a_save(self):
        for value in ["0", "false", "", "maybe"]:
            with self.subTest(value=value), mock.patch.dict("os.environ", {answer_drafts.STORAGE_ENV: value}):
                self.assertEqual(self.put(window=T0).status_code, 404)
        self.assertEqual(self.stored(), [])

    def test_deliberate_removal_still_deletes_while_off(self):
        self.seed_row(started=T0)
        self.assertEqual(self.call("DELETE", "/resume-answer-draft", self.a).json(), {"discarded": True, "removed": True})
        self.assertEqual(self.stored(), [])

    def test_the_submit_and_new_interview_discard_still_deletes_while_off(self):
        self.seed_row(started=T0)
        with self.Session() as s:
            self.assertTrue(answer_drafts.discard_answers(s, self.profile_id_for(SUB_A)))
            s.commit()
        self.assertEqual(self.stored(), [])

    def test_switching_the_setting_on_restores_the_save(self):
        with mock.patch.dict("os.environ", {answer_drafts.STORAGE_ENV: "1"}):
            opened = self.put()
            self.assertEqual(opened.status_code, 200)
            saved = self.put(window=datetime.fromisoformat(opened.json()["window_started_at"]), version=opened.json()["version"])
        self.assertEqual(saved.status_code, 200)
        self.assertTrue(saved.json()["saved"])
        self.assertEqual(self.stored(), [{"q1": SYNTHETIC_TYPED}])


if __name__ == "__main__":
    unittest.main()
