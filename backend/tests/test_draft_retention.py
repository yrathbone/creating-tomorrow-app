"""Interview drafts are kept until the member discards them or completes the save (founder direction, 2026-12-22, #503).

No automatic deletion by age, and no deletion for a missing timestamp. The only paths that remove a draft are:
  - the member's explicit discard (DELETE /api/career/resume-draft), and
  - a successful save of the interview results (POST /api/career/resume-save).

Run from the backend folder:  python -m unittest tests.test_draft_retention -v
Fresh in-memory SQLite database per test (OwnershipTestCase). No AI call: the AI function is mocked where a route needs it.
"""
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from career.draft_retention import DRAFT_GONE_MESSAGE, live_draft
from career.draft_state import INTERVIEW_CHANGED_CODE
from models import Experience, ResumeIngestionDraft
from tests.test_ownership import SUB_A, SUB_B, OwnershipTestCase


class DraftPreservation(OwnershipTestCase):
    def put_draft(self, sub, updated_at):
        pid = self.profile_id_for(sub)
        with self.Session() as s:
            s.add(ResumeIngestionDraft(career_profile_id=pid, roles=[{"title": "Teacher"}], history=[], updated_at=updated_at))
            s.commit()

    def discard(self, who):
        """The page's Start over: sends the state token the page holds (the current one, here). A draft-less call sends null."""
        body = self.call("GET", "/resume-draft", who).json()
        return self.call("DELETE", "/resume-draft", who, json={"state_token": body["state_token"] if body else None})

    def draft_rows(self):
        with self.Session() as s:
            return s.query(ResumeIngestionDraft).count()

    def draft_row(self, sub):
        with self.Session() as s:
            row = s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile_id_for(sub)).one_or_none()
            return None if row is None else {"updated_at": row.updated_at, "revision": row.revision}

    def experiences(self, sub):
        with self.Session() as s:
            return s.query(Experience).filter_by(career_profile_id=self.profile_id_for(sub)).count()

    # -- an old or undated draft is kept, not deleted -----------------------------------------------------------------

    def test_a_draft_last_changed_thirty_one_days_ago_is_kept_and_returned(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, datetime.now(timezone.utc) - timedelta(days=31))
        res = self.call("GET", "/resume-draft", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertIsNotNone(res.json(), "an old draft is still the member's interview until they discard it")
        self.assertEqual(self.draft_rows(), 1, "the old draft row is kept")

    def test_a_draft_last_changed_years_ago_is_kept(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, datetime.now(timezone.utc) - timedelta(days=400))
        res = self.call("GET", "/resume-draft", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertIsNotNone(res.json())
        self.assertEqual(self.draft_rows(), 1)

    def test_live_draft_keeps_an_old_draft_and_does_not_change_its_timestamp(self):
        self.onboard(self.a)
        old = datetime.now(timezone.utc) - timedelta(days=90)
        self.put_draft(SUB_A, old)
        before = self.draft_row(SUB_A)
        with self.Session() as s:
            self.assertIsNotNone(live_draft(s, self.profile_id_for(SUB_A)))
            self.assertIsNotNone(live_draft(s, self.profile_id_for(SUB_A), for_update=True))
        self.assertEqual(self.draft_rows(), 1)
        self.assertEqual(self.draft_row(SUB_A)["updated_at"].replace(tzinfo=None), before["updated_at"].replace(tzinfo=None),
                         "a read does not extend or change the draft")

    # -- the member's own actions are the only removals --------------------------------------------------------------

    def test_explicit_discard_removes_an_old_draft(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, datetime.now(timezone.utc) - timedelta(days=60))
        res = self.discard(self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {"discarded": True})
        self.assertEqual(self.draft_rows(), 0)

    def test_explicit_discard_still_works_on_a_recent_draft(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, datetime.now(timezone.utc) - timedelta(days=2))
        res = self.discard(self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {"discarded": True})
        self.assertEqual(self.draft_rows(), 0)

    def test_a_discarded_draft_cannot_be_continued(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, datetime.now(timezone.utc) - timedelta(days=1))
        self.assertEqual(self.discard(self.a).status_code, 200)
        with mock.patch("career.routes.discover", return_value={"stage": "questions", "questions": []}) as ai:
            res = self.call("POST", "/resume-discover", self.a, json={"resume_data": {"roles": []}, "history": [{"id": "x", "answer": "after discard"}]})
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json()["detail"], DRAFT_GONE_MESSAGE)
        ai.assert_not_called()

    # -- account isolation -------------------------------------------------------------------------------------------

    def test_one_members_old_draft_is_never_returned_to_or_removed_by_another_member(self):
        self.onboard(self.a)
        self.onboard(self.b)
        self.put_draft(SUB_A, datetime.now(timezone.utc) - timedelta(days=120))
        res_b = self.call("GET", "/resume-draft", self.b)
        self.assertEqual(res_b.status_code, 200, res_b.text)
        self.assertIsNone(res_b.json(), "member B has no draft and sees none of member A's")
        self.assertEqual(self.draft_rows(), 1, "member B's read does not touch member A's draft")
        res_a = self.call("GET", "/resume-draft", self.a)
        self.assertIsNotNone(res_a.json())

    def test_one_members_discard_never_removes_another_members_old_draft(self):
        self.onboard(self.a)
        self.onboard(self.b)
        self.put_draft(SUB_A, datetime.now(timezone.utc) - timedelta(days=120))
        self.put_draft(SUB_B, datetime.now(timezone.utc) - timedelta(days=121))
        self.assertEqual(self.discard(self.b).status_code, 200)
        self.assertEqual(self.draft_rows(), 1)
        self.assertIsNotNone(self.draft_row(SUB_A), "member A's old draft is untouched")

    # -- stale revisions and normal saves ----------------------------------------------------------------------------

    def test_discover_with_an_old_draft_and_its_current_token_calls_the_ai_and_advances_the_round(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, datetime.now(timezone.utc) - timedelta(days=45))
        token = self.call("GET", "/resume-draft", self.a).json()["state_token"]
        history = [{"id": "q1", "answer": "I ran a store"}]
        with mock.patch("career.routes.discover", return_value={"stage": "questions", "questions": [{"id": "q2"}]}) as ai:
            res = self.call("POST", "/resume-discover", self.a, json={"resume_data": {"roles": []}, "history": history, "round_number": 1, "state_token": token})
        self.assertEqual(res.status_code, 200, res.text)
        ai.assert_called_once()
        with self.Session() as s:
            row = s.query(ResumeIngestionDraft).one()
            self.assertEqual(row.round_number, 2)
            self.assertEqual(row.history, [], "raw answers are not kept after analysis (2026-11-22 direction)")

    def test_a_stale_token_on_an_old_draft_is_refused_and_nothing_is_deleted_or_saved(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, datetime.now(timezone.utc) - timedelta(days=45))
        token = self.call("GET", "/resume-draft", self.a).json()["state_token"]
        # Another tab or device replaces the interview after this page read it.
        with self.Session() as s:
            row = s.query(ResumeIngestionDraft).one()
            row.revision = "replaced-in-another-tab"
            s.commit()
        role = {"title": "Store Manager", "organization": "Corner Shop", "bullets": ["Ran the store"]}
        res = self.call("POST", "/resume-save", self.a, json={"roles": [role], "state_token": token})
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json().get("code"), INTERVIEW_CHANGED_CODE)
        self.assertEqual(self.experiences(SUB_A), 0)
        self.assertEqual(self.draft_rows(), 1, "the newer interview is not deleted by a stale page")

    def test_saving_an_old_draft_with_its_current_token_saves_and_then_clears_it(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, datetime.now(timezone.utc) - timedelta(days=45))
        token = self.call("GET", "/resume-draft", self.a).json()["state_token"]
        role = {"title": "Teacher", "organization": "School", "bullets": ["Taught"]}
        res = self.call("POST", "/resume-save", self.a, json={"roles": [role], "state_token": token})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self.experiences(SUB_A), 1)
        self.assertEqual(self.draft_rows(), 0, "successful completion clears the draft, as before")

    def test_save_after_discard_is_refused_and_saves_nothing(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, datetime.now(timezone.utc) - timedelta(days=1))
        self.discard(self.a)
        res = self.call("POST", "/resume-save", self.a, json={"roles": [{"title": "Teacher", "organization": "School", "bullets": []}]})
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json()["detail"], DRAFT_GONE_MESSAGE)
        self.assertEqual(self.experiences(SUB_A), 0)


class MissingTimestampCodePath(unittest.TestCase):
    """updated_at is NOT NULL in the schema (migration 0003), so a database cannot hold a NULL timestamp. This test
    exercises the code's defensive branch with an in-memory draft and a fake session: the draft is returned and nothing is
    deleted or committed."""

    class _Query:
        def __init__(self, draft):
            self._draft = draft

        def filter_by(self, **kwargs):
            return self

        def with_for_update(self):
            return self

        def populate_existing(self):
            return self

        def one_or_none(self):
            return self._draft

    def _session(self, draft):
        s = mock.Mock()
        s.query.return_value = self._Query(draft)
        return s

    def test_live_draft_returns_a_draft_with_no_timestamp_and_deletes_nothing(self):
        draft = ResumeIngestionDraft(career_profile_id=1, roles=[], history=[], updated_at=None)
        for for_update in (False, True):
            session = self._session(draft)
            self.assertIs(live_draft(session, 1, for_update=for_update), draft)
            session.delete.assert_not_called()
            session.commit.assert_not_called()


if __name__ == "__main__":
    import unittest
    unittest.main()
