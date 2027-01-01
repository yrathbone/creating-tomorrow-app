"""#658 item 1: unsent resume-interview answers, kept at most 24 hours. #658 item 2: a deliberate Save of a built resume.

Fresh in-memory SQLite database per test (OwnershipTestCase, real signed-in tokens for two members). No AI call: discover() is
mocked. The clock is fixed by mock, so the 24-hour boundary is tested exactly. Synthetic data only.

Run from the backend folder:  python3 -m unittest tests.test_answer_drafts_658 -v
"""
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from sqlalchemy import text

from career import answer_drafts
from career.draft_retention import DRAFT_GONE_MESSAGE
from career.draft_state import INTERVIEW_CHANGED_CODE
from models import ResumeAnswerDraft, ResumeIngestionDraft, ResumeVersion
from tests.harness.answer_storage import switch_storage_on
from tests.test_ownership import SUB_A, SUB_B, OwnershipTestCase

T0 = datetime(2026, 12, 27, 12, 0, tzinfo=timezone.utc)
DAY = answer_drafts.ANSWER_DRAFT_LIFETIME  # how long the text can be recovered (#661: the 24-hour deadline less the cleanup margin)
QUESTIONS = [
    {"id": "q1", "category": "Teaching", "question": "Describe a lesson you planned.", "type": "detail"},
    {"id": "q2", "category": "Teaching", "question": "Did you lead a team?", "type": "yes_no"},
]
EIGHT_QUESTIONS = [{"id": f"q{i}", "category": "Teaching", "question": f"Question {i}?", "type": "detail"} for i in range(1, 9)]


class AnswerDrafts(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        switch_storage_on(self)  # #695: these cases test kept answers, so the switch is on for them only (off is the default)
        self.now = T0
        clock = mock.patch.object(answer_drafts, "utc_now", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)

    def seed_interview(self, sub, questions=QUESTIONS, round_number=1):
        with self.Session() as s:
            s.add(ResumeIngestionDraft(career_profile_id=self.profile_id_for(sub), roles=[{"title": "Teacher"}], history=[],
                                       pending_questions=questions, round_number=round_number, updated_at=T0))
            s.commit()

    def token(self, who):
        body = self.call("GET", "/resume-draft", who).json()
        return body["state_token"] if body else None

    def known_version(self, who):
        """The version a page holds after a fresh read (#662). None when there is no saved row."""
        body = self.get(who).json()
        return body["version"] if body else None

    def put(self, who, answers, *, round_number=1, token=None, window=None, version="fresh"):
        """A save as the page makes it. With no window, the first request only opens one (#661), and the page sends the text
        again under it. version="fresh" sends the version of a fresh read; pass a string to send a stale one (#662)."""
        body = {
            "state_token": token if token is not None else self.token(who),
            "round_number": round_number,
            "answers": answers,
            "known_version": self.known_version(who) if version == "fresh" else version,
        }
        if window is not None:
            body["window_started_at"] = window.isoformat()
        res = self.call("PUT", "/resume-answer-draft", who, json=body)
        if window is None and res.status_code == 200 and not res.json()["saved"] and res.json()["window_started_at"]:
            body["window_started_at"] = res.json()["window_started_at"]
            if version == "fresh":
                body["known_version"] = res.json()["version"]
            res = self.call("PUT", "/resume-answer-draft", who, json=body)
        return res

    def get(self, who):
        return self.call("GET", "/resume-answer-draft", who)

    def rows(self, sub=None):
        with self.Session() as s:
            query = s.query(ResumeAnswerDraft)
            if sub is not None:
                query = query.filter_by(career_profile_id=self.profile_id_for(sub))
            return query.count()

    def discover_round(self, who, history):
        with mock.patch("career.routes.discover", return_value={"stage": "questions", "questions": [{"id": "q9", "question": "Next?", "type": "detail", "category": "Teaching"}]}) as ai:
            res = self.call("POST", "/resume-discover", who, json={"resume_data": {"roles": []}, "history": history, "state_token": self.token(who)})
        return res, ai

    # -- saving and reading, the 24-hour window ---------------------------------------------------------------------

    def test_a_save_without_a_saved_interview_is_refused_and_stores_nothing(self):
        self.onboard(self.a)
        res = self.put(self.a, {"q1": "unsent"})
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json()["detail"], DRAFT_GONE_MESSAGE)
        self.assertEqual(self.rows(), 0)

    def test_a_save_with_a_stale_token_is_refused_and_stores_nothing(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        res = self.put(self.a, {"q1": "unsent"}, token="not-the-current-token")
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json()["code"], INTERVIEW_CHANGED_CODE)
        self.assertEqual(self.rows(), 0)

    def test_a_save_for_another_round_is_refused_and_stores_nothing(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A, round_number=1)
        res = self.put(self.a, {"q1": "unsent"}, round_number=2)
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(self.rows(), 0)

    def test_a_save_keeps_the_text_for_the_recovery_time_from_the_first_save(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        res = self.put(self.a, {"q1": "I planned the lesson around reading logs."})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertTrue(res.json()["saved"])
        self.assertEqual(datetime.fromisoformat(res.json()["window_started_at"]), T0)
        self.assertEqual(datetime.fromisoformat(res.json()["expires_at"]), T0 + DAY)
        self.assertNotIn("answers", res.json(), "the save response never sends the text back")
        with self.Session() as s:
            row = s.query(ResumeAnswerDraft).one()
            self.assertEqual(row.expires_at.replace(tzinfo=timezone.utc), T0 + DAY)

    def test_a_read_after_a_reload_returns_the_kept_answers_and_never_extends_the_window(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        self.put(self.a, {"q1": "first draft"})
        self.now = T0 + timedelta(hours=5)
        res = self.get(self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["answers"], {"q1": "first draft"})
        self.assertEqual(res.json()["round_number"], 1)
        self.assertEqual(datetime.fromisoformat(res.json()["expires_at"]), T0 + DAY)

    def test_the_window_ends_exactly_at_the_recovery_time_and_expired_text_is_physically_deleted(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        self.put(self.a, {"q1": "kept until the end"})
        self.now = T0 + DAY - timedelta(seconds=1)
        self.assertEqual(self.get(self.a).json()["answers"], {"q1": "kept until the end"}, "one second before the end it is still kept")
        self.assertEqual(self.rows(), 1)
        self.now = T0 + DAY
        res = self.get(self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertIsNone(res.json(), "at the end of the window the text is not returned")
        self.assertEqual(self.rows(), 0, "an expired row is physically deleted on access, not only hidden")

    def test_a_later_save_changes_the_text_but_never_moves_the_expiry(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        self.put(self.a, {"q1": "first"})
        self.now = T0 + timedelta(hours=20)
        res = self.put(self.a, {"q1": "second, typed later"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(datetime.fromisoformat(res.json()["expires_at"]), T0 + DAY)
        self.now = T0 + DAY - timedelta(seconds=1)
        self.assertEqual(self.get(self.a).json()["answers"], {"q1": "second, typed later"})
        self.now = T0 + DAY
        self.assertIsNone(self.get(self.a).json())

    def test_a_save_after_the_window_ends_is_refused_and_a_page_with_its_window_cannot_restart_it(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        first = self.put(self.a, {"q1": "old text"}).json()
        window = datetime.fromisoformat(first["window_started_at"])
        self.now = T0 + DAY
        res = self.put(self.a, {"q1": "old text"}, window=window)
        self.assertEqual(res.status_code, 410, res.text)
        self.assertIn("time limit", res.json()["detail"])
        self.assertEqual(self.rows(), 0)
        self.now = T0 + DAY + timedelta(minutes=5)
        for _ in range(2):  # the page retries: still refused, still nothing kept
            self.assertEqual(self.put(self.a, {"q1": "old text"}, window=window).status_code, 410)
        self.assertEqual(self.rows(), 0, "an expired window is never restarted with the same text")

    def test_after_a_reload_that_reads_first_new_text_starts_a_new_window(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        self.put(self.a, {"q1": "first"})
        self.now = T0 + DAY + timedelta(minutes=5)
        self.assertIsNone(self.get(self.a).json(), "the reloaded page reads first, and that read removes the expired row")
        self.assertEqual(self.rows(), 0)
        res = self.put(self.a, {"q1": "typed after a reload"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(datetime.fromisoformat(res.json()["expires_at"]), self.now + DAY)

    def test_a_window_claimed_in_the_future_is_refused(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        res = self.put(self.a, {"q1": "x"}, window=T0 + timedelta(hours=1))
        self.assertEqual(res.status_code, 422, res.text)
        self.assertEqual(self.rows(), 0)

    def test_blank_answers_are_not_kept(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        self.put(self.a, {"q1": "something"})
        res = self.put(self.a, {"q1": "   "})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertFalse(res.json()["saved"])
        with self.Session() as s:  # (#661) the text is gone; the empty window stays, so typing again does not restart the time
            self.assertEqual(s.query(ResumeAnswerDraft).one().answers, {})

    def test_answers_must_belong_to_the_current_round_and_stay_within_the_limits(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A, questions=EIGHT_QUESTIONS)
        self.assertEqual(self.put(self.a, {"not-a-question": "x"}).status_code, 422)
        self.assertEqual(self.put(self.a, {"q1": "x" * (answer_drafts.MAX_ANSWER_CHARS + 1)}).status_code, 422)
        seven_long = {f"q{i}": "y" * 3000 for i in range(1, 8)}  # 21,000 characters in one round
        self.assertEqual(self.put(self.a, seven_long).status_code, 422)
        too_many = {f"q{i}": "z" for i in range(1, 52)}
        self.assertEqual(self.put(self.a, too_many).status_code, 422)
        self.assertEqual(self.rows(), 0, "a refused request stores nothing, not even its valid parts")

    # -- the interview's own actions remove the unsent text --------------------------------------------------------

    def test_a_successful_round_deletes_its_unsent_answers_in_the_same_commit(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        self.put(self.a, {"q1": "sent answer"})
        self.assertEqual(self.rows(), 1)
        res, ai = self.discover_round(self.a, [{"id": "q1", "answer": "sent answer"}])
        self.assertEqual(res.status_code, 200, res.text)
        ai.assert_called_once()
        self.assertEqual(self.rows(), 0, "a sent round leaves no unsent copy behind")

    def test_a_failed_round_keeps_its_unsent_answers_so_the_member_can_retry(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        self.put(self.a, {"q1": "still unsent"})
        with mock.patch("career.routes.discover", side_effect=RuntimeError("provider unavailable")):
            res = self.call("POST", "/resume-discover", self.a, json={"resume_data": {"roles": []}, "history": [], "state_token": self.token(self.a)})
        self.assertGreaterEqual(res.status_code, 500, res.text)
        self.assertEqual(self.rows(), 1, "a failed call removes nothing")
        self.assertEqual(self.get(self.a).json()["answers"], {"q1": "still unsent"})

    def test_discarding_the_interview_deletes_its_unsent_answers(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        self.put(self.a, {"q1": "unsent"})
        res = self.call("DELETE", "/resume-draft", self.a, json={"state_token": self.token(self.a)})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self.rows(), 0)

    def test_the_members_own_discard_removes_unsent_answers_without_a_token_and_only_theirs(self):
        self.onboard(self.a)
        self.onboard(self.b)
        self.seed_interview(SUB_A)
        self.seed_interview(SUB_B)
        self.put(self.a, {"q1": "A keeps this"})
        self.put(self.b, {"q1": "B discards this"})
        res = self.call("DELETE", "/resume-answer-draft", self.b)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {"discarded": True, "removed": True})
        self.assertEqual(self.rows(sub=SUB_B), 0)
        self.assertEqual(self.get(self.a).json()["answers"], {"q1": "A keeps this"}, "member B's discard never touches member A")
        self.assertEqual(self.call("DELETE", "/resume-answer-draft", self.b).json(), {"discarded": True, "removed": False})

    def test_a_new_interview_starts_with_no_unsent_answers_from_the_old_one(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        self.put(self.a, {"q1": "old interview text"})
        from career import routes
        with self.Session() as s:
            routes._save_started_interview(s, self.profile_id_for(SUB_A), {"roles": [{"title": "Teacher"}], "questions": QUESTIONS})
        self.assertEqual(self.rows(), 0)

    def test_saving_the_interview_to_the_profile_removes_its_unsent_answers(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        self.put(self.a, {"q1": "unsent"})
        res = self.call("POST", "/resume-save", self.a, json={"roles": [{"title": "Teacher"}], "state_token": self.token(self.a)})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self.rows(), 0)

    def test_account_deletion_removes_unsent_answers(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        self.put(self.a, {"q1": "unsent"})
        res = self.call("POST", "/account/delete", self.a, json={"confirm": "DELETE"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self.rows(), 0)

    # -- owners, stale rows and expiry on any access ----------------------------------------------------------------

    def test_one_members_unsent_answers_are_never_read_or_changed_by_another(self):
        self.onboard(self.a)
        self.onboard(self.b)
        self.seed_interview(SUB_A)
        self.seed_interview(SUB_B)
        self.put(self.a, {"q1": "A private text"})
        self.assertIsNone(self.get(self.b).json(), "member B reads none of member A's text")
        self.assertEqual(self.put(self.b, {"q1": "B text"}).status_code, 200)
        self.assertEqual(self.get(self.a).json()["answers"], {"q1": "A private text"})
        a_token = self.token(self.a)
        res = self.call("PUT", "/resume-answer-draft", self.b, json={"state_token": a_token, "round_number": 1, "answers": {"q1": "hijack"}})
        self.assertEqual(res.status_code, 409, "a token from another member is worthless here")
        self.assertEqual(self.get(self.a).json()["answers"], {"q1": "A private text"})

    def test_an_interview_replaced_without_the_answer_routes_leaves_no_old_text_behind(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        self.put(self.a, {"q1": "old interview"})
        with self.Session() as s:
            s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile_id_for(SUB_A)).update({"revision": "replaced-elsewhere"})
            s.commit()
        self.assertIsNone(self.get(self.a).json(), "the old interview's text is not returned after the interview changed")
        self.assertEqual(self.rows(), 0)

    def test_any_members_access_physically_purges_another_members_expired_text(self):
        self.onboard(self.a)
        self.onboard(self.b)
        self.seed_interview(SUB_A)
        self.put(self.a, {"q1": "A left the page"})
        self.assertEqual(self.rows(), 1)
        self.now = T0 + DAY
        self.assertIsNone(self.get(self.b).json())
        self.assertEqual(self.rows(), 0, "member A's expired row is removed by member B's access")

    def test_on_a_database_without_migration_0027_the_interview_still_works(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        with self.Session() as s:
            s.execute(text("DROP TABLE resume_answer_drafts"))
            s.commit()
        self.assertIsNone(self.get(self.a).json(), "nothing was kept, so nothing is restored")
        self.assertEqual(self.put(self.a, {"q1": "x"}).status_code, 503)
        self.assertEqual(self.call("GET", "/resume-draft", self.a).status_code, 200)
        res, _ = self.discover_round(self.a, [])
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self.call("DELETE", "/resume-answer-draft", self.a).json(), {"discarded": True, "removed": False})


class SavedResumes(OwnershipTestCase):
    """#658 item 2: a built resume is a recoverable draft until the member deliberately saves it."""

    def build(self, sub):
        with self.Session() as s:
            version = ResumeVersion(career_profile_id=self.profile_id_for(sub), scan_history_id=None, resume_data={"name": "Synthetic Member"})
            s.add(version)
            s.commit()
            return version.id

    def saved_at(self, resume_version_id):
        with self.Session() as s:
            return s.get(ResumeVersion, resume_version_id).saved_at

    def test_a_built_resume_is_a_draft_until_the_member_saves_it(self):
        self.onboard(self.a)
        rid = self.build(SUB_A)
        listed = self.call("GET", "/resume-versions", self.a).json()
        item = next(x for x in listed if x["id"] == rid)
        self.assertIsNone(item["saved_at"])
        self.assertIsNone(self.saved_at(rid))

    def test_saving_sets_the_time_once_and_a_repeat_changes_nothing(self):
        self.onboard(self.a)
        rid = self.build(SUB_A)
        first = self.call("POST", f"/resume-versions/{rid}/save", self.a)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.json()["resume_version_id"], rid)
        second = self.call("POST", f"/resume-versions/{rid}/save", self.a)
        self.assertEqual(second.json()["saved_at"], first.json()["saved_at"], "the first Save is the one kept")
        listed = self.call("GET", "/resume-versions", self.a).json()
        self.assertEqual(next(x for x in listed if x["id"] == rid)["saved_at"], first.json()["saved_at"])

    def test_saving_is_owner_bound(self):
        self.onboard(self.a)
        self.onboard(self.b)
        rid = self.build(SUB_A)
        res = self.call("POST", f"/resume-versions/{rid}/save", self.b)
        self.assertEqual(res.status_code, 404, res.text)
        self.assertIsNone(self.saved_at(rid), "member B's Save never marks member A's resume")

    def test_a_download_mark_never_sets_the_saved_time(self):
        self.onboard(self.a)
        rid = self.build(SUB_A)
        self.assertEqual(self.call("POST", f"/resume-versions/{rid}/downloaded", self.a).status_code, 200)
        self.assertIsNone(self.saved_at(rid), "a download is not a Save")

    def test_without_migration_0026_the_list_still_works_and_saving_says_so(self):
        self.onboard(self.a)
        rid = self.build(SUB_A)
        with self.Session() as s:
            s.execute(text("ALTER TABLE resume_versions DROP COLUMN saved_at"))
            s.commit()
        listed = self.call("GET", "/resume-versions", self.a)
        self.assertEqual(listed.status_code, 200, listed.text)
        self.assertIsNone(next(x for x in listed.json() if x["id"] == rid).get("saved_at"))
        res = self.call("POST", f"/resume-versions/{rid}/save", self.a)
        self.assertEqual(res.status_code, 503, res.text)
        self.assertIn("not available yet", res.json()["detail"])


if __name__ == "__main__":
    unittest.main()
