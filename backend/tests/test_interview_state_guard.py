"""A resume-interview round is applied only to the interview the member's page is showing (PR #74, S4 and S7b).

Defect reproduced before the fix (#484, 29473ad): /resume-discover checked only that a draft existed, so a page left open
in one tab could submit an old round after another tab had replaced the interview. The stale round then overwrote the
replacement's categories, suggested facts and round number. An in-flight round that finished after a replacement did the
same thing.

The fix: each saved draft has a state token, a fingerprint of its saved interview state bound to the signed-in member.
The page gets the token from start, read and every successful round, and sends it back with the next round. The server
checks it before the AI call and again under a row lock before the write. A missing or stale token is refused with no AI
call and no write. Timestamps are not used, so a change inside the same second is still detected.

What these tests prove (SQLite, synthetic data, mocked AI): S4 and S7b are refused without a write; same-second changes are
detected; missing, duplicate and cross-account tokens are refused; ordinary multi-round progression, retry after a failed
AI call and the confirm step still work.

An identical-state replacement is refused too (S5, fixed by the server-owned revision of migration 0021).

What they do NOT prove: PostgreSQL row-lock behaviour under real concurrency (SQLite ignores FOR UPDATE), the browser page
(see the frontend tests), or real AI behaviour. The revision-specific cases are in test_interview_revision_guard.py.

Run from the backend folder:  python -m unittest tests.test_interview_state_guard -v
"""
import io
import os
from datetime import datetime, timedelta, timezone
from unittest import mock

import abuse_guard
from career.draft_retention import DRAFT_GONE_MESSAGE
from elevate import ElevateError
from models import ResumeIngestionDraft, new_interview_revision
from tests.test_ownership import SUB_A, SUB_B, OwnershipTestCase

ANSWER = "I opened the register alone on Saturday and balanced the drawer at close"
STALE_CODE = "interview_changed"

ROLES_1 = [{"title": "Cashier", "organization": "Corner Shop", "bullets": []}]
CATEGORIES_1 = ["Customer service"]
PENDING_1 = [{"id": "q1", "category": "Customer service", "question": "Which shift did you cover?", "type": "detail"}]

ROLES_2 = [{"title": "Warehouse lead", "organization": "Depot Co", "bullets": []}]
CATEGORIES_2 = ["Logistics"]
PENDING_2 = [{"id": "q1", "category": "Logistics", "question": "How many people did you supervise?", "type": "detail"}]

FACT = {"category": "Customer service", "bullet_text": "Opened the register and balanced the drawer", "source_round": 1}


class InterviewStateGuard(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        # Same isolation as test_consent_before_ai: a fresh limiter, so a burst of AI-route calls here is not throttled.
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
        with self.Session() as s:
            row = s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile_id_for(sub)).one()
            return {
                "roles": row.roles, "categories": row.categories, "pending": row.pending_questions,
                "round": row.round_number, "facts": row.discovered_facts, "history": row.history,
                "updated_at": row.updated_at.replace(tzinfo=None) if row.updated_at else None,
            }

    def read_token(self, who):
        """The state token this page holds after reading the saved draft (None before the fix: the field does not exist)."""
        body = self.call("GET", "/resume-draft", who).json()
        return body.get("state_token")

    def discover(self, who, token, *, result=None, history=None, categories=None, round_number=2, ai_side_effect=None):
        payload = {
            "resume_data": {"roles": ROLES_1}, "categories": categories if categories is not None else CATEGORIES_1,
            "history": history if history is not None else [{"id": "q1", "category": "Customer service", "question": PENDING_1[0]["question"], "type": "detail", "answer": ANSWER}],
            "round_number": round_number,
        }
        if token is not None:
            payload["state_token"] = token
        ai_kwargs = {"side_effect": ai_side_effect} if ai_side_effect else {"return_value": result or {"stage": "questions", "questions": [{"id": "q2", "question": "Who did you train?", "type": "detail"}]}}
        with mock.patch("career.routes.discover", **ai_kwargs) as ai:
            res = self.call("POST", "/resume-discover", who, json=payload)
        return res, ai

    # -- S4: a stale page submits after another tab replaced the interview ---------------------
    def test_s4_stale_tab_round_is_refused_and_does_not_overwrite_the_replacement(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        stale_token = self.read_token(self.a)  # tab 1 reads the interview and keeps its page open
        self.replace_draft(SUB_A, roles=ROLES_2, categories=CATEGORIES_2, pending=PENDING_2, round_number=1)  # tab 2 starts over

        res, ai = self.discover(self.a, stale_token)

        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json().get("code"), STALE_CODE)
        ai.assert_not_called()
        after = self.saved(SUB_A)
        self.assertEqual(after["roles"], ROLES_2, "the replacement's roles must be untouched")
        self.assertEqual(after["categories"], CATEGORIES_2, "the stale page must not write its categories")
        self.assertEqual(after["pending"], PENDING_2)
        self.assertEqual(after["round"], 1)
        self.assertNotIn(ANSWER, res.text, "the refusal does not echo the member's text")

    # -- S7b: a round that was already in flight finishes after a replacement -----------------
    def test_s7b_in_flight_round_that_returns_after_a_replacement_is_refused_without_a_write(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        token = self.read_token(self.a)

        def replaced_while_the_ai_ran(*args, **kwargs):
            # the other tab's start lands during the slow AI call; this round's answer is analysed but no longer applies
            self.replace_draft(SUB_A, roles=ROLES_2, categories=CATEGORIES_2, pending=PENDING_2, round_number=1)
            return {"stage": "questions", "questions": [{"id": "q2", "question": "Who did you train?", "type": "detail"}]}

        res, ai = self.discover(self.a, token, ai_side_effect=replaced_while_the_ai_ran)

        ai.assert_called_once()  # the AI ran: the refusal happens after it, under the row lock
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json().get("code"), STALE_CODE)
        after = self.saved(SUB_A)
        self.assertEqual(after["roles"], ROLES_2)
        self.assertEqual(after["categories"], CATEGORIES_2)
        self.assertEqual(after["pending"], PENDING_2)
        self.assertEqual(after["round"], 1)

    # -- same-second writes: the fingerprint does not depend on the timestamp -----------------
    def test_a_replacement_within_the_same_second_is_still_detected(self):
        self.onboard(self.a)
        same_second = datetime.now(timezone.utc).replace(microsecond=0)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2, updated_at=same_second)
        token = self.read_token(self.a)
        self.replace_draft(SUB_A, roles=ROLES_2, categories=CATEGORIES_2, pending=PENDING_2, round_number=1, updated_at=same_second)

        res, ai = self.discover(self.a, token)

        self.assertEqual(res.status_code, 409, res.text)
        ai.assert_not_called()
        self.assertEqual(self.saved(SUB_A)["roles"], ROLES_2)

    # -- missing token ----------------------------------------------------------------------------
    def test_a_round_without_a_token_is_refused_before_any_ai_call_and_changes_nothing(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        before = self.saved(SUB_A)

        res, ai = self.discover(self.a, None)

        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json().get("code"), STALE_CODE)
        ai.assert_not_called()
        self.assertEqual(self.saved(SUB_A), before)

    def test_a_malformed_token_is_refused(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        for bad in ["", "x", "0" * 64, 12345, "tökén-with-ünicode", "\u2603" * 20]:
            with self.subTest(token=bad):
                res, ai = self.discover(self.a, bad)
                self.assertIn(res.status_code, (409, 422), res.text)
                ai.assert_not_called()

    # -- ordinary progression still works, with a fresh token each round -----------------------
    def test_ordinary_multi_round_progression_carries_a_fresh_token_each_round(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=1)
        token = self.read_token(self.a)

        res, ai = self.discover(self.a, token, round_number=1, result={"stage": "questions", "questions": [{"id": "q2", "question": "Who did you train?", "type": "detail"}]})
        self.assertEqual(res.status_code, 200, res.text)
        token_2 = res.json().get("state_token")
        self.assertTrue(token_2 and token_2 != token, "a successful round returns a new token")
        self.assertEqual(self.saved(SUB_A)["round"], 2)

        res, ai = self.discover(self.a, token_2, round_number=2, history=[{"id": "q2", "answer": ANSWER}], categories=CATEGORIES_1,
                                result={"stage": "confirm", "discovered_facts": [FACT]})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertTrue(res.json().get("state_token") not in (None, token_2))
        saved = self.saved(SUB_A)
        self.assertEqual(saved["facts"], [FACT], "the confirm step keeps the suggestion for review")
        self.assertEqual(saved["pending"], [])
        self.assertEqual(saved["history"], [])

    # -- retry after a failed AI call keeps the same token valid -----------------------------------
    def test_a_failed_round_keeps_the_token_valid_so_the_retry_succeeds_once(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        token = self.read_token(self.a)
        before = self.saved(SUB_A)

        res, ai = self.discover(self.a, token, ai_side_effect=ElevateError("provider down"))
        ai.assert_called_once()
        self.assertNotEqual(res.status_code, 200)
        self.assertEqual(self.saved(SUB_A), before, "a failed round writes nothing")

        res, ai = self.discover(self.a, token)
        self.assertEqual(res.status_code, 200, res.text)
        ai.assert_called_once()

    # -- duplicate submission: the second copy of the same round is refused, not applied again ----
    def test_a_duplicate_submission_with_the_same_token_is_applied_once(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        token = self.read_token(self.a)

        first, ai_1 = self.discover(self.a, token)
        second, ai_2 = self.discover(self.a, token)

        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(second.status_code, 409, second.text)
        ai_1.assert_called_once()
        ai_2.assert_not_called()
        self.assertEqual(self.saved(SUB_A)["round"], 3, "the round advanced once, not twice")

    # -- account isolation: a token from another member is worthless here ------------------------
    def test_a_token_from_another_member_is_refused_even_when_the_interviews_are_identical(self):
        self.onboard(self.a)
        self.onboard(self.b)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        self.put_draft(SUB_B, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        a_token = self.read_token(self.a)
        b_before = self.saved(SUB_B)

        res, ai = self.discover(self.b, a_token)

        self.assertEqual(res.status_code, 409, res.text)
        ai.assert_not_called()
        self.assertEqual(self.saved(SUB_B), b_before, "member B's interview is untouched")

    def test_member_b_with_no_interview_gets_the_plain_gone_message_not_a_token_error(self):
        self.onboard(self.b)
        res, ai = self.discover(self.b, "anything")
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json()["detail"], DRAFT_GONE_MESSAGE)
        ai.assert_not_called()

    # -- tokens are returned on start, read and round -----------------------------------------------
    def test_resume_start_returns_a_token_that_matches_the_saved_interview(self):
        self.onboard(self.a)
        start_result = {"analysis_summary": "Summary", "roles": ROLES_1, "education": [], "certifications": [],
                        "categories": CATEGORIES_1, "questions": PENDING_1, "skills": []}
        with mock.patch("career.routes.start_resume_review", return_value=start_result):
            res = self.call("POST", "/resume-start", self.a, files={"resume_file": ("resume.txt", io.BytesIO(b"Jane Doe. Cashier at a corner shop for five years."), "text/plain")})
        self.assertEqual(res.status_code, 200, res.text)
        start_token = res.json().get("state_token")
        self.assertTrue(start_token)
        self.assertEqual(self.read_token(self.a), start_token, "the read and the start describe the same saved interview")

    def test_the_read_returns_no_token_when_there_is_no_interview(self):
        self.onboard(self.a)
        self.assertIsNone(self.call("GET", "/resume-draft", self.a).json())

    # -- S5: an identical-state replacement is refused (fixed by the server-owned revision, migration 0021) ----------
    def test_s5_an_identical_state_replacement_refuses_the_stale_token_before_any_ai_call(self):
        """A replacement with exactly the same saved state gets a new revision, so the stale page's token no longer matches.
        The round is refused before the AI call, and the replacement is left as it was."""
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        token = self.read_token(self.a)
        self.replace_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2)
        replacement = self.saved(SUB_A)

        res, ai = self.discover(self.a, token)

        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json().get("code"), STALE_CODE)
        ai.assert_not_called()
        self.assertEqual(self.saved(SUB_A), replacement, "the identical replacement is untouched")

    # -- an old draft is kept (no automatic expiry, 2026-12-22), so its token is checked like any other ----------
    def test_an_old_draft_is_kept_and_a_wrong_token_is_refused_before_any_ai_call(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, roles=ROLES_1, categories=CATEGORIES_1, pending=PENDING_1, round_number=2,
                       updated_at=datetime.now(timezone.utc) - timedelta(days=31))
        res, ai = self.discover(self.a, "any")
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json().get("code"), STALE_CODE)
        self.assertNotEqual(res.json().get("detail"), DRAFT_GONE_MESSAGE)
        ai.assert_not_called()
        self.assertIsNotNone(self.saved(SUB_A), "the old draft is kept until the member discards it")


if __name__ == "__main__":
    import unittest
    unittest.main()
