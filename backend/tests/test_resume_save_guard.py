"""The final résumé save is applied only to the interview the member's page is showing (PR #74, S4 and S7b on /resume-save).

Defect reproduced before the fix (head 9b85b31): /resume-save checked only that a draft existed. A page left open in one tab
could save its roles and suggestions into the Career Profile after another tab had replaced the interview, and the save then
deleted the newer draft. The profile writes and the draft deletion were also separate commits, so a failure between them
could leave the profile written while the draft was still present.

The fix: the page sends the state token it holds (from read, start or its last successful round). The server checks the
token under the draft's row lock, and the profile writes and the draft deletion happen in one transaction. A missing,
malformed, stale or cross-account token is refused with no profile write and no draft deletion.

What these tests prove (SQLite, synthetic data, no AI call): a stale or same-second replacement is refused without a write
or a deletion; missing, malformed and cross-account tokens are refused; a duplicate save writes once; a current token saves
and clears the draft; a token from a later round is needed after the round; a failure while clearing the draft leaves no
profile rows behind; an expired draft is refused as before.

An identical-state replacement is refused too (S5, fixed by the server-owned revision of migration 0021).

What they do NOT prove: PostgreSQL row-lock behaviour under real concurrency (SQLite ignores FOR UPDATE), the browser page
(see the frontend tests), or real AI behaviour. The revision-specific cases are in test_interview_revision_guard.py.

Run from the backend folder:  python -m unittest tests.test_resume_save_guard -v
"""
import os
from datetime import datetime, timedelta, timezone
from unittest import mock

from sqlalchemy.orm import Session as SASession

import abuse_guard
from career.draft_retention import DRAFT_GONE_MESSAGE
from models import Experience, ResumeIngestionDraft, new_interview_revision
from tests.test_ownership import SUB_A, SUB_B, OwnershipTestCase

ANSWER = "I opened the register alone on Saturday and balanced the drawer at close"
STALE_CODE = "interview_changed"

ROLES_1 = [{"title": "Cashier", "organization": "Corner Shop", "bullets": []}]
CATEGORIES_1 = ["Customer service"]
PENDING_1 = [{"id": "q1", "category": "Customer service", "question": "Which shift did you cover?", "type": "detail"}]

ROLES_2 = [{"title": "Warehouse lead", "organization": "Depot Co", "bullets": []}]
CATEGORIES_2 = ["Logistics"]
PENDING_2 = [{"id": "q1", "category": "Logistics", "question": "How many people did you supervise?", "type": "detail"}]

# What a stale page would save: its own roles, under a title that must never appear in a refusal.
STALE_ROLES = [{"title": "Stale page role", "organization": "Old Shop", "bullets": ["Typed in the other tab"]}]

FACT = {"category": "Customer service", "bullet_text": "Opened the register and balanced the drawer", "source_round": 1}


class ResumeSaveStateGuard(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        # Same isolation as test_interview_state_guard: a fresh limiter, so the AI-route guards do not throttle these calls.
        for patcher in (
            mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "1000/60"}),
            mock.patch.object(abuse_guard, "LIMITER", abuse_guard.SlidingWindowLimiter()),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        abuse_guard.IN_FLIGHT.reset()

    # -- helpers -------------------------------------------------------
    def put_draft(self, sub, *, roles, categories, pending, round_number, updated_at=None, facts=None):
        pid = self.profile_id_for(sub)
        with self.Session() as s:
            s.add(ResumeIngestionDraft(
                career_profile_id=pid, analysis_summary="Summary", roles=roles, categories=categories,
                pending_questions=pending, round_number=round_number, history=[], discovered_facts=facts or [],
                updated_at=updated_at or datetime.now(timezone.utc),
            ))
            s.commit()

    def replace_draft(self, sub, *, roles, categories, pending, round_number, updated_at=None, facts=None):
        """What another tab does: overwrite the saved interview in place. Like /resume-start, a replacement gets a new revision."""
        pid = self.profile_id_for(sub)
        with self.Session() as s:
            row = s.query(ResumeIngestionDraft).filter_by(career_profile_id=pid).one()
            row.roles, row.categories, row.pending_questions = roles, categories, pending
            row.round_number, row.discovered_facts = round_number, facts or []
            row.revision = new_interview_revision()
            row.history = []
            if updated_at is not None:
                row.updated_at = updated_at
            s.commit()

    def saved(self, sub):
        """The saved draft as plain data, or None when there is no draft."""
        with self.Session() as s:
            row = s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile_id_for(sub)).one_or_none()
            if row is None:
                return None
            return {
                "roles": row.roles, "categories": row.categories, "pending": row.pending_questions,
                "round": row.round_number, "facts": row.discovered_facts, "history": row.history,
            }

    def experiences(self, sub):
        with self.Session() as s:
            return s.query(Experience).filter_by(career_profile_id=self.profile_id_for(sub)).count()

    def experience_titles(self, sub):
        with self.Session() as s:
            return sorted(e.title for e in s.query(Experience).filter_by(career_profile_id=self.profile_id_for(sub)).all())

    def read_token(self, who):
        """The state token this page holds after reading the saved draft (None before the fix: the field does not exist)."""
        return self.call("GET", "/resume-draft", who).json().get("state_token")

    def save(self, who, token, *, roles=None, confirmed_facts=None):
        payload = {"roles": roles if roles is not None else STALE_ROLES, "education": [], "certifications": []}
        if confirmed_facts is not None:
            payload["confirmed_facts"] = confirmed_facts
        if token is not None:
            payload["state_token"] = token
        return self.call("POST", "/resume-save", who, json=payload)

    def discover_round(self, who, token, *, history_answer=ANSWER):
        """One ordinary interview round with a mocked AI. Returns the response."""
        payload = {
            "resume_data": {"roles": ROLES_1}, "categories": CATEGORIES_1,
            "history": [{"id": "q1", "category": "Customer service", "question": PENDING_1[0]["question"], "type": "detail", "answer": history_answer}],
            "round_number": 1, "state_token": token,
        }
        with mock.patch("career.routes.discover", return_value={"stage": "questions", "questions": [{"id": "q2", "question": "Who did you train?", "type": "detail"}]}):
            return self.call("POST", "/resume-discover", who, json=payload)

    # -- S4: a stale page saves after another tab replaced the interview ---------------------------
    def test_s4_stale_tab_save_is_refused_and_neither_writes_the_profile_nor_deletes_the_replacement(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        stale_token = self.read_token(self.a)  # tab 1 reads the interview and keeps its page open
        self.replace_draft(SUB_A, roles=ROLES_2, categories=CATEGORIES_2, pending=PENDING_2, round_number=1)  # tab 2 starts over
        replacement = self.saved(SUB_A)

        res = self.save(self.a, stale_token)

        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json().get("code"), STALE_CODE)
        self.assertEqual(self.experiences(SUB_A), 0, "the stale page's roles must not reach the Career Profile")
        self.assertEqual(self.saved(SUB_A), replacement, "the newer draft is not deleted or changed")
        self.assertNotIn("Stale page role", res.text, "the refusal does not echo the member's text")

    # -- same-second writes: the fingerprint does not depend on the timestamp -----------------------
    def test_a_replacement_within_the_same_second_is_still_detected(self):
        self.onboard(self.a)
        same_second = datetime.now(timezone.utc).replace(microsecond=0)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2, updated_at=same_second)
        token = self.read_token(self.a)
        self.replace_draft(SUB_A, roles=ROLES_2, categories=CATEGORIES_2, pending=PENDING_2, round_number=1, updated_at=same_second)
        replacement = self.saved(SUB_A)

        res = self.save(self.a, token)

        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json().get("code"), STALE_CODE)
        self.assertEqual(self.experiences(SUB_A), 0)
        self.assertEqual(self.saved(SUB_A), replacement)

    # -- missing and malformed tokens --------------------------------------------------------------
    def test_a_save_without_a_token_is_refused_and_changes_nothing(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        before = self.saved(SUB_A)

        res = self.save(self.a, None)

        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json().get("code"), STALE_CODE)
        self.assertEqual(self.experiences(SUB_A), 0)
        self.assertEqual(self.saved(SUB_A), before, "the draft is not deleted")

    def test_a_malformed_token_is_refused_and_changes_nothing(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        before = self.saved(SUB_A)
        for bad in ["", "x", "0" * 64, "tökén-with-ünicode", "\u2603" * 20]:
            with self.subTest(token=bad):
                res = self.save(self.a, bad)
                self.assertEqual(res.status_code, 409, res.text)
                self.assertEqual(res.json().get("code"), STALE_CODE)
        self.assertEqual(self.experiences(SUB_A), 0)
        self.assertEqual(self.saved(SUB_A), before)

    def test_a_token_of_the_wrong_type_is_refused_by_validation_and_changes_nothing(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        before = self.saved(SUB_A)
        res = self.call("POST", "/resume-save", self.a, json={"roles": STALE_ROLES, "state_token": 12345})
        self.assertIn(res.status_code, (409, 422), res.text)
        self.assertEqual(self.experiences(SUB_A), 0)
        self.assertEqual(self.saved(SUB_A), before)

    # -- account isolation -------------------------------------------------------------------------
    def test_a_token_from_another_member_is_refused_even_when_the_interviews_are_identical(self):
        self.onboard(self.a)
        self.onboard(self.b)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        self.put_draft(SUB_B, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        a_token = self.read_token(self.a)
        b_before = self.saved(SUB_B)
        a_before = self.saved(SUB_A)

        res = self.save(self.b, a_token)

        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json().get("code"), STALE_CODE)
        self.assertEqual(self.experiences(SUB_B), 0, "member B's profile is untouched")
        self.assertEqual(self.saved(SUB_B), b_before, "member B's draft is untouched")
        self.assertEqual(self.saved(SUB_A), a_before, "member A's draft is untouched")

    def test_member_with_no_interview_gets_the_plain_gone_message_not_a_token_error(self):
        self.onboard(self.b)
        res = self.save(self.b, "anything")
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json()["detail"], DRAFT_GONE_MESSAGE)
        self.assertEqual(self.experiences(SUB_B), 0)

    # -- normal save, duplicate save, and multi-round progression ----------------------------------
    def test_a_save_with_the_current_token_writes_the_profile_and_clears_the_draft(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        token = self.read_token(self.a)

        res = self.save(self.a, token, roles=[{"title": "Teacher", "organization": "School", "bullets": ["Taught"]}])

        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self.experience_titles(SUB_A), ["Teacher"])
        self.assertIsNone(self.saved(SUB_A), "the saved draft is cleared, as before")

    def test_a_duplicate_save_with_the_same_token_writes_once(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        token = self.read_token(self.a)
        role = [{"title": "Teacher", "organization": "School", "bullets": ["Taught"]}]

        first = self.save(self.a, token, roles=role)
        second = self.save(self.a, token, roles=role)

        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(second.status_code, 409, second.text)
        self.assertEqual(second.json()["detail"], DRAFT_GONE_MESSAGE, "the draft is already gone; nothing is saved twice")
        self.assertEqual(self.experience_titles(SUB_A), ["Teacher"], "no duplicate role")

    def test_after_a_round_the_earlier_token_is_refused_and_the_round_token_saves(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=1)
        start_token = self.read_token(self.a)
        res = self.discover_round(self.a, start_token)
        self.assertEqual(res.status_code, 200, res.text)
        round_token = res.json().get("state_token")
        self.assertTrue(round_token and round_token != start_token, "a successful round returns a new token")

        stale = self.save(self.a, start_token)
        self.assertEqual(stale.status_code, 409, stale.text)
        self.assertEqual(self.experiences(SUB_A), 0, "the page's earlier round cannot save")

        current = self.save(self.a, round_token, roles=ROLES_1)
        self.assertEqual(current.status_code, 200, current.text)
        self.assertEqual(self.experience_titles(SUB_A), ["Cashier"])

    def test_confirmed_suggestions_still_reach_the_profile_on_a_current_save(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=[], round_number=2, facts=[FACT])
        token = self.read_token(self.a)

        res = self.save(self.a, token, confirmed_facts=[{"bullet_text": FACT["bullet_text"], "role_index": 0}])

        self.assertEqual(res.status_code, 200, res.text)
        with self.Session() as s:
            row = s.query(Experience).filter_by(career_profile_id=self.profile_id_for(SUB_A)).one()
            self.assertIn(FACT["bullet_text"], row.description or "")

    # -- atomicity: a failure while clearing the draft leaves no profile rows behind -----------------
    def test_a_failure_while_clearing_the_draft_rolls_back_the_profile_writes(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        token = self.read_token(self.a)
        before = self.saved(SUB_A)
        real_delete = SASession.delete

        def failing_delete(session, obj):
            if isinstance(obj, ResumeIngestionDraft):
                raise RuntimeError("simulated failure while clearing the draft")
            return real_delete(session, obj)

        with mock.patch.object(SASession, "delete", failing_delete):
            with self.assertRaises(RuntimeError):
                self.save(self.a, token, roles=[{"title": "Teacher", "organization": "School", "bullets": ["Taught"]}])

        self.assertEqual(self.experiences(SUB_A), 0, "the profile write is rolled back with the failed draft clear")
        self.assertEqual(self.saved(SUB_A), before, "the draft is still there, so the member can try again")

    # -- an old draft is kept (no automatic expiry, 2026-12-22); a wrong token writes nothing and deletes nothing ----
    def test_an_old_draft_is_kept_and_a_wrong_token_saves_and_deletes_nothing(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2,
                       updated_at=datetime.now(timezone.utc) - timedelta(days=31))
        res = self.save(self.a, "any")
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json().get("code"), STALE_CODE)
        self.assertNotEqual(res.json().get("detail"), DRAFT_GONE_MESSAGE)
        self.assertEqual(self.experiences(SUB_A), 0)
        self.assertIsNotNone(self.saved(SUB_A), "the old draft is kept until the member discards it or completes the save")

    # -- S5: an identical-state replacement is refused (fixed by the server-owned revision, migration 0021) ----------
    def test_s5_an_identical_state_replacement_refuses_a_stale_save_and_writes_nothing(self):
        """A replacement with exactly the same saved state gets a new revision, so a stale page's save is refused. The
        profile is not written and the replacement draft is not deleted."""
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        token = self.read_token(self.a)
        self.replace_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        replacement = self.saved(SUB_A)

        res = self.save(self.a, token, roles=[{"title": "Teacher", "organization": "School", "bullets": ["Taught"]}])

        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json().get("code"), STALE_CODE)
        self.assertEqual(self.experiences(SUB_A), 0, "the stale save wrote nothing to the profile")
        self.assertEqual(self.saved(SUB_A), replacement, "the replacement draft was not deleted")


if __name__ == "__main__":
    import unittest
    unittest.main()
