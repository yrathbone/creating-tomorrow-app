"""Fail-closed database checks for Career Profile roles and the headline and summary (#528).

A verified missing migration keeps its old, working behavior: the role is not flagged yet, and the headline and summary say the
upgrade is not applied. Any other database failure (a dropped connection, a timeout, a lock) is not guessed at. The request gets a
retry-safe 503, so no role is shown as confirmed, sent to the AI or copied, no saved text is shown as blank, and a save that is
refused before it starts writes nothing. Failures are injected with mocks; synthetic data only. Same real-token harness as the
ownership suite.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import unittest
from unittest import mock

from fastapi import HTTPException
from sqlalchemy.exc import OperationalError, ProgrammingError

from career import routes as career_routes
from models import CareerProfile, Experience, ResumeIngestionDraft
from tests import test_resume_save_guard as resume_guard
from tests.test_ownership import SUB_A, OwnershipTestCase
from tests.test_role_confirmation import CONFIRMED, DRAFT

TRANSIENT = "server closed the connection unexpectedly"


def dropped_connection(statement="SELECT 1"):
    return OperationalError(statement, {}, Exception(TRANSIENT))


def property_error(error):
    """Makes the deferred headline and summary columns fail when they are read, as a failed database read would."""
    return mock.patch.object(CareerProfile, "professional_headline", new_callable=mock.PropertyMock, side_effect=error)


class DatabaseErrorClassification(unittest.TestCase):
    def test_a_verified_missing_column_is_recognised_from_the_driver_message(self):
        missing_pg = ProgrammingError("SELECT", {}, Exception('column "professional_headline" does not exist'))
        missing_sqlite = OperationalError("SELECT", {}, Exception("no such column: career_profiles.professional_headline"))
        self.assertTrue(career_routes._is_missing_schema(missing_pg))
        self.assertTrue(career_routes._is_missing_schema(missing_sqlite))

    def test_a_dropped_connection_is_never_taken_for_a_missing_migration(self):
        self.assertFalse(career_routes._is_missing_schema(dropped_connection()))

    def test_text_echoed_in_the_statement_cannot_turn_a_failure_into_a_missing_migration(self):
        e = OperationalError("UPDATE career_profiles SET professional_summary=?", {"p0": "the column does not exist"}, Exception(TRANSIENT))
        self.assertFalse(career_routes._is_missing_schema(e))


class SavedProfessionalReadErrors(unittest.TestCase):
    class _Unreadable:
        professional_summary = None

        def __init__(self, error):
            self._error = error

        @property
        def professional_headline(self):
            raise self._error

    def setUp(self):
        self.db = mock.Mock()  # only rollback() is used here

    def test_a_verified_missing_column_reads_as_not_applied(self):
        error = ProgrammingError("SELECT", {}, Exception('column "professional_headline" does not exist'))
        self.assertIsNone(career_routes._saved_professional(self.db, self._Unreadable(error)))

    def test_a_dropped_connection_raises_a_retry_safe_503_and_never_returns_blank_text(self):
        with self.assertRaises(HTTPException) as ctx:
            career_routes._saved_professional(self.db, self._Unreadable(dropped_connection()))
        self.assertEqual(ctx.exception.status_code, 503)
        self.assertIn("Please try again", ctx.exception.detail)
        self.assertNotIn("upgrade", ctx.exception.detail)

    def test_the_log_names_the_error_class_and_never_the_database_text(self):
        with self.assertLogs("career.routes", level="ERROR") as logs:
            with self.assertRaises(HTTPException):
                career_routes._saved_professional(self.db, self._Unreadable(dropped_connection()))
        self.assertIn("OperationalError", logs.output[0])
        self.assertNotIn(TRANSIENT, "\n".join(logs.output))


class RoleCheckFailsClosed(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        self.onboard(self.a)

    def role_count(self):
        with self.Session() as s:
            return s.query(Experience).filter_by(career_profile_id=self.profile_id_for(SUB_A)).count()

    def test_a_failed_schema_check_refuses_a_new_role_and_writes_nothing(self):
        before = self.role_count()
        with mock.patch.object(career_routes, "inspect", side_effect=dropped_connection("PRAGMA")):
            res = self.call("POST", "/experiences", self.a, json=CONFIRMED)
        self.assertEqual(res.status_code, 503, res.text)
        self.assertIn("try again", res.json()["detail"])
        self.assertEqual(self.role_count(), before)

    def test_a_flagged_role_is_never_shown_as_confirmed_when_the_check_fails(self):
        self.assertEqual(self.call("POST", "/experiences", self.a, json=DRAFT).status_code, 200)
        with mock.patch.object(career_routes, "inspect", side_effect=dropped_connection()):
            for path in ("/experiences", "/export", "/export/readable"):
                res = self.call("GET", path, self.a)
                self.assertEqual(res.status_code, 503, (path, res.text))
                self.assertNotIn("Synthetic draft bullet", res.text, path)

    def test_the_ai_context_is_not_built_when_the_flag_lookup_fails(self):
        self.assertEqual(self.call("POST", "/experiences", self.a, json=DRAFT).status_code, 200)
        with self.Session() as s:
            profile = s.get(CareerProfile, self.profile_id_for(SUB_A))
            failing = mock.Mock(wraps=s)
            failing.query.side_effect = dropped_connection()
            with mock.patch.object(career_routes, "_confirmation_ready", return_value=True):
                with self.assertRaises(HTTPException) as ctx:
                    career_routes._build_profile_text(failing, profile)
        self.assertEqual(ctx.exception.status_code, 503)

    def test_a_partly_present_confirmation_schema_is_refused_rather_than_read_as_either_state(self):
        inspector = mock.Mock()
        inspector.get_columns.return_value = [{"name": "needs_confirmation"}]
        with mock.patch.object(career_routes, "inspect", return_value=inspector):
            res = self.call("GET", "/experiences", self.a)
        self.assertEqual(res.status_code, 503, res.text)

    def test_a_failed_check_during_a_resume_save_keeps_the_draft_and_the_retry_succeeds(self):
        # Borrowed from the resume-save guard suite: the same draft and token helpers, so the save path is the real one.
        self.put_draft = resume_guard.ResumeSaveStateGuard.put_draft.__get__(self)
        self.put_draft(SUB_A, roles=resume_guard.ROLES_1, categories=resume_guard.CATEGORIES_1,
                       pending=resume_guard.PENDING_1, round_number=2)
        token = self.call("GET", "/resume-draft", self.a).json().get("state_token")
        roles = [{"title": "Teacher", "organization": "School", "bullets": ["Taught"]}]
        before = self.role_count()
        with mock.patch.object(career_routes, "inspect", side_effect=dropped_connection("PRAGMA")):
            res = self.call("POST", "/resume-save", self.a, json={"roles": roles, "education": [], "certifications": [], "state_token": token})
        self.assertEqual(res.status_code, 503, res.text)
        self.assertEqual(self.role_count(), before, "no role is written by the refused save")
        with self.Session() as s:
            self.assertEqual(s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile_id_for(SUB_A)).count(), 1,
                             "the draft is kept so the member can try again")

        retry = self.call("POST", "/resume-save", self.a, json={"roles": roles, "education": [], "certifications": [], "state_token": token})
        self.assertEqual(retry.status_code, 200, retry.text)
        self.assertEqual(self.role_count(), before + 1)


class HeadlineAndSummaryFailClosed(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        self.onboard(self.a)
        res = self.call("PUT", "/profile/summary", self.a, json={"headline": "Saved headline", "summary": "Saved summary"})
        self.assertEqual(res.status_code, 200, res.text)

    def saved_text(self):
        with self.Session() as s:
            profile = s.get(CareerProfile, self.profile_id_for(SUB_A))
            return profile.professional_headline, profile.professional_summary

    def test_a_failed_read_is_not_shown_as_blank_text_on_the_profile(self):
        with property_error(dropped_connection()):
            res = self.call("GET", "/profile", self.a)
        self.assertEqual(res.status_code, 503, res.text)
        self.assertNotIn("upgrade", res.json()["detail"])
        self.assertNotIn("Saved summary", res.text)

    def test_a_failed_read_is_not_copied_into_the_backup_as_a_missing_upgrade(self):
        with property_error(dropped_connection()):
            res = self.call("GET", "/export", self.a)
        self.assertEqual(res.status_code, 503, res.text)
        self.assertNotIn("professional_profile_unavailable", res.text)

    def test_a_failed_read_before_a_save_writes_nothing(self):
        with property_error(dropped_connection()):
            res = self.call("PUT", "/profile/summary", self.a, json={"headline": "Changed", "summary": "Changed too"})
        self.assertEqual(res.status_code, 503, res.text)
        self.assertEqual(self.saved_text(), ("Saved headline", "Saved summary"))

    def test_a_blank_field_keeps_the_saved_text_and_the_reply_shows_it(self):
        res = self.call("PUT", "/profile/summary", self.a, json={"headline": "Newer headline"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {"headline": "Newer headline", "summary": "Saved summary"})
        profile = self.call("GET", "/profile", self.a).json()
        self.assertEqual((profile["headline"], profile["summary"]), ("Newer headline", "Saved summary"))

    def test_clear_still_removes_both_on_purpose(self):
        res = self.call("PUT", "/profile/summary", self.a, json={"clear": True})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {"headline": None, "summary": None})
        self.assertEqual(self.saved_text(), (None, None))


if __name__ == "__main__":
    unittest.main()
