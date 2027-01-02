"""(#651) Skill-scan question identity at the provider boundary.

A question ID from the provider is checked before the page can use it: it must be a safe string, it must be unique in its batch and
must not repeat an earlier round, and a follow-up must point at exactly one earlier question. A refused reply is retried once, as the
other AI steps already do, and then gets the existing safe error. Other callers of the shared discover() keep their behavior.

The provider is a recorder with fixed answers (synthetic profile and synthetic answers only). No network call, no real provider.

Run from the backend folder:  python -m unittest tests.test_skill_scan_question_ids_651 -v
"""
import os
import types
import unittest
from unittest import mock

import abuse_guard
import elevate
from career import skill_scan
from career.skill_scan import SkillScanError
from elevate import ElevateError
from tests.test_ownership import OwnershipTestCase

SAFE_SCAN_ERROR = "We couldn’t run that scan right now. Please try again."
SAFE_STEP_ERROR = "We couldn’t complete this step right now. Please try again."


def tool_response(name, data):
    return types.SimpleNamespace(
        stop_reason="tool_use",
        content=[types.SimpleNamespace(type="tool_use", name=name, input=data)],
        usage=None,
    )


def scan_reply(questions):
    return tool_response("submit_skill_scan", {"analysis_summary": "Synthetic summary.", "categories": ["leadership"], "questions": questions})


def discover_reply(questions):
    return tool_response("submit_questions", {"questions": questions})


def q(qid, **extra):
    base = {"id": qid, "category": "leadership", "question": f"Synthetic question {qid}?", "type": "yes_no", "follow_up_to": None}
    base.update(extra)
    return base


def history_entry(qid, answer="yes", **extra):
    base = {"id": qid, "category": "leadership", "question": f"Synthetic question {qid}?", "type": "yes_no", "follow_up_to": None, "answer": answer}
    base.update(extra)
    return base


class ProviderFake:
    """Replaces anthropic.Anthropic for one test: messages.create returns the given replies in order and records each call."""

    def __init__(self, *replies):
        self.client = mock.MagicMock()
        self.client.messages.create.side_effect = list(replies)

    def __enter__(self):
        self._patches = [
            mock.patch("anthropic.Anthropic", return_value=self.client),
            mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": "synthetic-test-key"}),
            mock.patch.object(elevate, "log_usage"),
            mock.patch.object(skill_scan, "log_usage"),
        ]
        for p in self._patches:
            p.start()
        return self

    def __exit__(self, *exc):
        for p in reversed(self._patches):
            p.stop()
        return False

    @property
    def calls(self):
        return self.client.messages.create.call_count


class QuestionIdRules(unittest.TestCase):
    def check(self, questions, history=()):
        from question_ids import check_question_batch

        return check_question_batch(questions, list(history))

    def assertRefused(self, questions, history=()):
        from question_ids import QuestionIdError

        with self.assertRaises(QuestionIdError):
            self.check(questions, history)

    def test_distinct_case_distinct_and_safe_ids_are_accepted(self):
        self.check([q("q1"), q("Q1"), q("skill_led-team"), q("x" * 64)])

    def test_an_empty_batch_is_accepted(self):
        self.check([])

    def test_missing_null_non_string_empty_unsafe_and_long_ids_are_refused(self):
        bad = [
            {"category": "c", "question": "No ID.", "type": "yes_no"},
            {**q("q1"), "id": None},
            {**q("q1"), "id": 7},
            {**q("q1"), "id": {"k": "v"}},
            {**q("q1"), "id": ["q1"]},
            {**q("q1"), "id": True},
            {**q("q1"), "id": ""},
            {**q("q1"), "id": 'a"b'},
            {**q("q1"), "id": "q 1"},
            {**q("q1"), "id": "q\n1"},
            {**q("q1"), "id": "<b>"},
            {**q("q1"), "id": "x" * 65},
        ]
        for item in bad:
            with self.subTest(item=item.get("id", "(missing)")):
                self.assertRefused([item])

    def test_a_duplicate_inside_one_batch_is_refused(self):
        self.assertRefused([q("q1"), q("q1", type="detail")])

    def test_an_id_that_repeats_an_earlier_round_is_refused(self):
        self.assertRefused([q("q1")], history=[history_entry("q1")])

    def test_a_follow_up_to_an_unambiguous_earlier_question_is_accepted(self):
        self.check([q("q2", type="detail", follow_up_to="q1")], history=[history_entry("q1")])

    def test_a_follow_up_to_an_unknown_same_batch_ambiguous_or_malformed_reference_is_refused(self):
        one = [history_entry("q1")]
        self.assertRefused([q("q2", type="detail", follow_up_to="q9")], history=one)
        self.assertRefused([q("q2", type="detail", follow_up_to="q3"), q("q3")], history=one)
        self.assertRefused([q("q2", type="detail", follow_up_to="q1")], history=one + [history_entry("q1", answer="again")])
        self.assertRefused([q("q2", type="detail", follow_up_to=5)], history=one)
        self.assertRefused([q("q2", type="detail", follow_up_to="")], history=one)

    def test_a_self_reference_is_refused(self):
        self.assertRefused([q("q2", type="detail", follow_up_to="q2")], history=[history_entry("q1")])

    def test_a_null_false_zero_empty_or_object_value_is_refused_and_never_read_as_empty(self):
        for value in (None, False, 0, "", {}):
            with self.subTest(value=value):
                self.assertRefused(value)
        self.check([])  # a genuine empty list is valid

    def test_a_batch_that_is_not_a_list_is_refused(self):
        self.assertRefused({"id": "q1"})
        self.assertRefused("q1")


class InitialScanBoundary(unittest.TestCase):
    def test_a_repeated_id_on_the_first_attempt_is_retried_and_a_valid_retry_is_returned(self):
        bad = scan_reply([q("q1"), q("q1")])
        good = scan_reply([q("q1"), q("q2")])
        with ProviderFake(bad, good) as provider:
            result = skill_scan.start_skill_scan("Synthetic profile text.")
        self.assertEqual(provider.calls, 2)
        self.assertEqual([item["id"] for item in result["questions"]], ["q1", "q2"])

    def test_a_batch_that_stays_invalid_is_the_safe_scan_error(self):
        with ProviderFake(scan_reply([q(None)]), scan_reply([q("q1"), q("q1")])) as provider:
            with self.assertRaises(SkillScanError) as caught:
                skill_scan.start_skill_scan("Synthetic profile text.")
        self.assertEqual(provider.calls, 2)
        self.assertEqual(str(caught.exception), SAFE_SCAN_ERROR)


    def test_a_falsy_or_malformed_questions_value_is_retried_and_never_read_as_an_empty_batch(self):
        for bad in (None, False, 0, "", {}):
            with self.subTest(value=bad):
                malformed = tool_response("submit_skill_scan", {"analysis_summary": "s", "categories": [], "questions": bad})
                with ProviderFake(malformed, scan_reply([q("q1")])) as provider:
                    result = skill_scan.start_skill_scan("Synthetic profile text.")
                self.assertEqual(provider.calls, 2)
                self.assertEqual([item["id"] for item in result["questions"]], ["q1"])

    def test_a_genuine_empty_batch_is_returned_on_the_first_attempt(self):
        with ProviderFake(scan_reply([])) as provider:
            result = skill_scan.start_skill_scan("Synthetic profile text.")
        self.assertEqual(provider.calls, 1)
        self.assertEqual(result["questions"], [])


class FollowUpBoundary(unittest.TestCase):
    def discover(self, history):
        # The shape the skill-scan follow-up route passes to discover(): the skill_scan flag in resume_data, round 2.
        return elevate.discover({"skill_scan": True}, ["leadership"], history, False, 2)

    def test_a_skill_scan_follow_up_that_repeats_an_earlier_id_is_refused_after_one_retry(self):
        history = [history_entry("q1")]
        with ProviderFake(discover_reply([q("q1")]), discover_reply([q("q1")])) as provider:
            with self.assertRaises(ElevateError) as caught:
                self.discover(history)
        self.assertEqual(provider.calls, 2)
        self.assertEqual(str(caught.exception), SAFE_STEP_ERROR)

    def test_a_skill_scan_follow_up_with_a_valid_link_is_returned_with_that_link(self):
        history = [history_entry("q1")]
        reply = discover_reply([q("q2", type="detail", follow_up_to="q1", question="How did you do it?")])
        with ProviderFake(reply) as provider:
            result = self.discover(history)
        self.assertEqual(provider.calls, 1)
        self.assertEqual(result["stage"], "questions")
        self.assertEqual(result["questions"][0]["follow_up_to"], "q1")

    def test_a_skill_scan_valid_empty_batch_is_returned(self):
        with ProviderFake(discover_reply([])) as provider:
            result = self.discover([history_entry("q1")])
        self.assertEqual(provider.calls, 1)
        self.assertEqual(result, {"stage": "questions", "questions": []})

    def test_a_malformed_then_valid_follow_up_recovers_within_the_existing_retry(self):
        bad = discover_reply([q("q1")])
        good = discover_reply([q("q2", type="detail", follow_up_to="q1")])
        with ProviderFake(bad, good) as provider:
            result = self.discover([history_entry("q1")])
        self.assertEqual(provider.calls, 2)
        self.assertEqual(result["questions"][0]["id"], "q2")

    def test_a_falsy_follow_up_questions_value_is_refused_after_one_retry(self):
        for bad in (None, False, 0, "", {}):
            with self.subTest(value=bad):
                reply = tool_response("submit_questions", {"questions": bad})
                with ProviderFake(reply, reply) as provider:
                    with self.assertRaises(ElevateError) as caught:
                        self.discover([history_entry("q1")])
                self.assertEqual(provider.calls, 2)
                self.assertEqual(str(caught.exception), SAFE_STEP_ERROR)

    def test_the_other_discover_callers_keep_their_behavior_without_the_skill_scan_flag(self):
        # Job comparison and resume interviews send no skill_scan flag. Their replies are not checked by this change.
        history = [history_entry("q1")]
        with ProviderFake(discover_reply([q("q1")])) as provider:
            result = elevate.discover({"roles": []}, ["leadership"], history, False, 2)
        self.assertEqual(provider.calls, 1)
        self.assertEqual(result["questions"][0]["id"], "q1")


class SkillScanRoutes(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        # The per-account AI rate limit is process-wide: give each test its own limiter, as the consent tests do, so the order of tests
        # cannot change an outcome.
        for patcher in (
            mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "1000/60"}),
            mock.patch.object(abuse_guard, "LIMITER", abuse_guard.SlidingWindowLimiter()),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        abuse_guard.IN_FLIGHT.reset()
        self.onboard(self.a)
        self.onboard(self.b)

    def test_the_first_scan_answers_with_the_safe_error_when_the_provider_repeats_an_id(self):
        with ProviderFake(scan_reply([q("q1"), q("q1")]), scan_reply([q("q1"), q("q1")])) as provider:
            res = self.call("POST", "/skill-scan", self.a)
        self.assertEqual(provider.calls, 2)
        self.assertNotEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["detail"], SAFE_SCAN_ERROR)

    def test_a_refused_first_scan_writes_no_scan_history(self):
        before = self.call("GET", "/scan-history", self.a, params={"scan_type": "skill_scan"})
        self.assertEqual(before.status_code, 200, before.text)
        with ProviderFake(scan_reply([q(None)]), scan_reply([q("q1"), q("q1")])):
            refused = self.call("POST", "/skill-scan", self.a)
        self.assertNotEqual(refused.status_code, 200, refused.text)
        after = self.call("GET", "/scan-history", self.a, params={"scan_type": "skill_scan"})
        self.assertEqual(after.json(), before.json(), "a refused reply saves nothing")

    def test_the_first_scan_returns_a_valid_batch_unchanged(self):
        with ProviderFake(scan_reply([q("q1"), q("q2")])):
            res = self.call("POST", "/skill-scan", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual([item["id"] for item in res.json()["questions"]], ["q1", "q2"])

    def test_a_follow_up_route_refuses_a_repeated_id_and_accepts_a_valid_link(self):
        body = {"resume_data": {"skill_scan": True}, "categories": ["leadership"], "history": [history_entry("q1")], "round_number": 2}
        with ProviderFake(discover_reply([q("q1")]), discover_reply([q("q1")])):
            refused = self.call("POST", "/job-discover", self.a, json=body)
        self.assertNotEqual(refused.status_code, 200, refused.text)
        self.assertEqual(refused.json()["detail"], SAFE_STEP_ERROR)

        with ProviderFake(discover_reply([q("q2", type="detail", follow_up_to="q1")])):
            accepted = self.call("POST", "/job-discover", self.a, json=body)
        self.assertEqual(accepted.status_code, 200, accepted.text)
        self.assertEqual(accepted.json()["questions"][0]["follow_up_to"], "q1")

    def scan_history(self):
        res = self.call("GET", "/scan-history", self.a, params={"scan_type": "skill_scan"})
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def test_falsy_question_values_never_record_an_empty_scan(self):
        before = self.scan_history()
        for bad in (None, False, 0, "", {}):
            with self.subTest(value=bad):
                reply = tool_response("submit_skill_scan", {"analysis_summary": "s", "categories": [], "questions": bad})
                with ProviderFake(reply, reply):
                    res = self.call("POST", "/skill-scan", self.a)
                self.assertNotEqual(res.status_code, 200, res.text)
                self.assertEqual(res.json()["detail"], SAFE_SCAN_ERROR)
        self.assertEqual(self.scan_history(), before, "no malformed reply writes a scan history entry")

    def test_a_genuine_empty_first_scan_is_recorded_exactly_once(self):
        before = len(self.scan_history())
        with ProviderFake(scan_reply([])):
            res = self.call("POST", "/skill-scan", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["questions"], [])
        self.assertEqual(len(self.scan_history()) - before, 1)

    def test_a_refused_reply_for_one_member_does_not_change_another_members_scan(self):
        body = {"resume_data": {"skill_scan": True}, "categories": ["leadership"], "history": [history_entry("q1")], "round_number": 2}
        with ProviderFake(discover_reply([q("q1")]), discover_reply([q("q1")])):
            self.assertNotEqual(self.call("POST", "/job-discover", self.a, json=body).status_code, 200)
        with ProviderFake(discover_reply([q("q2", type="detail", follow_up_to="q1")])):
            res = self.call("POST", "/job-discover", self.b, json=body)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["questions"][0]["id"], "q2")


if __name__ == "__main__":
    unittest.main()
