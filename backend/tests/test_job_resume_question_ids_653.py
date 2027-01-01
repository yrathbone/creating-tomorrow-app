"""(#653) Targeted-job and résumé interview question identity at the provider boundary.

The first question batch from the job comparison and from the résumé upload, and every follow-up round from the job and résumé interview
routes, must pass the same safe-ID rules as the skill scan (#651): each ID is a safe string, unique in its batch, not a repeat of an
answered earlier question, and each follow-up names exactly one earlier question. A refused reply is a failed attempt: the existing single
retry runs, and then the existing safe error is raised. An empty batch stays valid. The shared discover() keeps its behavior for any caller
that does not ask for the check (the profile gap interview), and the skill scan keeps its #651 check.

The provider is a fake with fixed, synthetic replies. No network call, no real provider, no real member data.

Run from the backend folder:  python -m unittest tests.test_job_resume_question_ids_653 -v
"""
import asyncio
import os
import types
import unittest
from unittest import mock

import elevate
from career import ingestion, job_match, routes
from career.ingestion import IngestionError
from career.job_match import JobMatchError
from elevate import ElevateError
from fastapi import HTTPException

SYNTHETIC_MATCH_REPORT = {
    "match_level": "partial",
    "match_rationale": "Synthetic rationale for the test.",
    "strengths": ["Synthetic strength."],
    "required_qualification_gaps": [],
    "requirements_met": [],
}


def tool_response(name, data):
    return types.SimpleNamespace(
        stop_reason="tool_use",
        content=[types.SimpleNamespace(type="tool_use", name=name, input=data)],
        usage=None,
    )


def discover_reply(questions):
    return tool_response("submit_questions", {"questions": questions})


def q(qid, **extra):
    base = {"id": qid, "category": "leadership", "question": "Synthetic question?", "type": "yes_no", "follow_up_to": None}
    base.update(extra)
    return base


def answered(qid, **extra):
    base = {"id": qid, "category": "leadership", "question": "Synthetic question?", "type": "yes_no", "follow_up_to": None, "answer": "yes"}
    base.update(extra)
    return base


class Provider:
    """Replaces the Anthropic client for one test. messages.create returns the given replies in order and records each call."""

    def __init__(self, *replies):
        self.client = mock.MagicMock()
        self.client.messages.create.side_effect = list(replies)

    def __enter__(self):
        self._patches = [
            mock.patch("anthropic.Anthropic", return_value=self.client),
            mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": "synthetic-test-key"}),
            mock.patch.object(elevate, "log_usage"),
            mock.patch.object(ingestion, "log_usage"),
            mock.patch.object(job_match, "log_usage"),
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


class FollowUpRoundsAtTheProviderBoundary(unittest.TestCase):
    """elevate.discover with check_question_ids=True: the job-comparison and résumé follow-up rounds."""

    def discover(self, history, *replies, check=True, resume_data=None):
        with Provider(*replies) as provider:
            result = elevate.discover(
                resume_data if resume_data is not None else {"job_description": "Synthetic posting."},
                ["leadership"],
                history,
                False,
                2,
                check_question_ids=check,
            )
        return result, provider.calls

    def assertRefusedTwice(self, history, bad_batch):
        with Provider(discover_reply(bad_batch), discover_reply(bad_batch)) as provider:
            with self.assertRaises(ElevateError):
                elevate.discover({"job_description": "Synthetic posting."}, ["leadership"], history, False, 2, check_question_ids=True)
            self.assertEqual(provider.calls, 2, "one original attempt and exactly one retry")

    def test_a_duplicate_id_in_one_batch_is_refused_on_both_attempts(self):
        self.assertRefusedTwice([], [q("q1"), q("q1")])

    def test_a_duplicate_detail_id_in_one_batch_is_refused_on_both_attempts(self):
        self.assertRefusedTwice([], [q("q1", type="detail"), q("q1", type="detail", question="Another synthetic question?")])

    def test_unsafe_or_missing_ids_are_refused_on_both_attempts(self):
        for bad in ({"category": "c", "question": "No ID.", "type": "yes_no"}, {**q("q1"), "id": 'a"b'}, {**q("q1"), "id": "q 1"}, {**q("q1"), "id": "x" * 65}):
            with self.subTest(item=bad.get("id", "(missing)")):
                self.assertRefusedTwice([], [bad])

    def test_an_id_that_repeats_an_answered_earlier_question_is_refused(self):
        self.assertRefusedTwice([answered("q1")], [q("q1")])

    def test_a_refused_batch_then_a_valid_one_is_accepted_on_the_single_retry(self):
        result, calls = self.discover([], discover_reply([q("q1"), q("q1")]), discover_reply([q("q1"), q("q2")]))
        self.assertEqual(result["stage"], "questions")
        self.assertEqual([item["id"] for item in result["questions"]], ["q1", "q2"])
        self.assertEqual(calls, 2)

    def test_a_follow_up_to_exactly_one_earlier_question_is_accepted(self):
        result, calls = self.discover([answered("q1")], discover_reply([q("q2", type="detail", follow_up_to="q1")]))
        self.assertEqual(result["questions"][0]["follow_up_to"], "q1")
        self.assertEqual(calls, 1)

    def test_a_follow_up_to_an_unknown_or_same_batch_question_is_refused(self):
        self.assertRefusedTwice([answered("q1")], [q("q2", follow_up_to="q9")])
        self.assertRefusedTwice([answered("q1")], [q("q2"), q("q3", follow_up_to="q2")])

    def test_a_follow_up_to_an_ambiguous_earlier_id_is_refused(self):
        self.assertRefusedTwice([answered("q1"), answered("q1", answer="no")], [q("q2", follow_up_to="q1")])

    def test_a_malformed_follow_up_reference_is_refused(self):
        self.assertRefusedTwice([answered("q1")], [q("q2", follow_up_to='q"1')])

    def test_a_valid_empty_batch_is_accepted(self):
        result, calls = self.discover([answered("q1")], discover_reply([]))
        self.assertEqual(result, {"stage": "questions", "questions": []})
        self.assertEqual(calls, 1)

    def test_without_the_check_the_shared_discover_is_unchanged(self):
        # The profile gap interview and any other caller that does not ask for the check keep the earlier behavior.
        result, calls = self.discover([], discover_reply([q("q1"), q("q1")]), check=False)
        self.assertEqual(len(result["questions"]), 2)
        self.assertEqual(calls, 1)

    def test_the_skill_scan_check_from_651_still_applies(self):
        with Provider(discover_reply([q("q1"), q("q1")]), discover_reply([q("q1"), q("q1")])):
            with self.assertRaises(ElevateError):
                elevate.discover({"skill_scan": True}, ["leadership"], [], False, 2)


class ResumeFirstBatchAtTheProviderBoundary(unittest.TestCase):
    def resume_reply(self, questions):
        return tool_response(
            "submit_resume_review",
            {
                "roles": [],
                "education": [],
                "certifications": [],
                "analysis_summary": "Synthetic summary.",
                "categories": ["leadership"],
                "questions": questions,
            },
        )

    def start(self, *replies):
        with Provider(*replies) as provider:
            return ingestion.start_resume_review("Synthetic resume text."), provider.calls

    def test_duplicate_ids_are_refused_on_both_attempts(self):
        bad = self.resume_reply([q("q1"), q("q1")])
        with Provider(bad, bad) as provider:
            with self.assertRaises(IngestionError):
                ingestion.start_resume_review("Synthetic resume text.")
            self.assertEqual(provider.calls, 2)

    def test_unsafe_ids_are_refused_on_both_attempts(self):
        bad = self.resume_reply([q("q1"), {**q("q2"), "id": "<b>"}])
        with Provider(bad, bad):
            with self.assertRaises(IngestionError):
                ingestion.start_resume_review("Synthetic resume text.")

    def test_a_refused_first_attempt_then_a_clean_batch_is_accepted(self):
        data, calls = self.start(self.resume_reply([q("q1"), q("q1")]), self.resume_reply([q("q1"), q("q2")]))
        self.assertEqual([item["id"] for item in data["questions"]], ["q1", "q2"])
        self.assertEqual(calls, 2)

    def test_a_valid_empty_batch_is_accepted_when_there_are_no_roles(self):
        data, calls = self.start(self.resume_reply([]))
        self.assertEqual(data["questions"], [])
        self.assertEqual(calls, 1)


class JobFirstBatchAtTheProviderBoundary(unittest.TestCase):
    def job_reply(self, questions):
        return tool_response(
            "submit_job_comparison",
            {"job_title": "Synthetic role", "match_report": SYNTHETIC_MATCH_REPORT, "categories": ["leadership"], "questions": questions},
        )

    def compare(self, *replies):
        with Provider(*replies) as provider:
            return job_match.compare_to_job("Synthetic profile text.", "Synthetic posting."), provider.calls

    def test_duplicate_ids_are_refused_on_both_attempts(self):
        bad = self.job_reply([q("q1"), q("q1")])
        with Provider(bad, bad) as provider:
            with self.assertRaises(JobMatchError):
                job_match.compare_to_job("Synthetic profile text.", "Synthetic posting.")
            self.assertEqual(provider.calls, 2)

    def test_unsafe_ids_are_refused_on_both_attempts(self):
        bad = self.job_reply([{**q("q1"), "id": "q 1"}])
        with Provider(bad, bad):
            with self.assertRaises(JobMatchError):
                job_match.compare_to_job("Synthetic profile text.", "Synthetic posting.")

    def test_a_refused_first_attempt_then_a_clean_batch_is_accepted(self):
        data, calls = self.compare(self.job_reply([q("q1"), q("q1")]), self.job_reply([q("q1"), q("q2")]))
        self.assertEqual([item["id"] for item in data["questions"]], ["q1", "q2"])
        self.assertEqual(calls, 2)

    def test_a_valid_empty_batch_is_accepted(self):
        data, calls = self.compare(self.job_reply([]))
        self.assertEqual(data["questions"], [])
        self.assertEqual(calls, 1)


class RoutesAskForTheCheckedDiscover(unittest.TestCase):
    """The job and résumé follow-up routes pass check_question_ids=True to the shared discover(). The routes are called directly with
    synthetic objects; the discover step itself is replaced, so no provider and no database are used."""

    def test_job_discover_passes_the_check(self):
        req = routes.JobDiscoverRequest(
            resume_data={"job_description": "Synthetic posting."}, categories=["leadership"], history=[], force_finish=False, round_number=2
        )
        with mock.patch.object(routes, "discover", side_effect=ElevateError("synthetic")) as discover:
            with self.assertRaises(HTTPException):
                asyncio.run(routes.job_discover(req, current_user=mock.MagicMock(), db=mock.MagicMock()))
        self.assertIs(discover.call_args.kwargs.get("check_question_ids"), True)

    def test_resume_discover_passes_the_check(self):
        req = routes.ResumeDiscoverRequest(
            resume_data={"roles": []}, categories=["leadership"], history=[], force_finish=False, round_number=2, state_token="synthetic-token"
        )
        with mock.patch.object(routes, "get_career_profile_or_404", return_value=mock.MagicMock()), mock.patch.object(
            routes, "live_draft", return_value=mock.MagicMock()
        ), mock.patch.object(routes, "token_matches", return_value=True), mock.patch.object(routes, "release_db_connection"), mock.patch.object(
            routes, "discover", side_effect=ElevateError("synthetic")
        ) as discover:
            with self.assertRaises(HTTPException):
                asyncio.run(routes.resume_discover(req, current_user=mock.MagicMock(), db=mock.MagicMock()))
        self.assertIs(discover.call_args.kwargs.get("check_question_ids"), True)


if __name__ == "__main__":
    unittest.main()
