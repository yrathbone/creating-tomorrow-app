"""(#654) Malformed question shapes are refused before anything counts or iterates them.

The first résumé and targeted-job question batches come from the provider. A value that is not a list (a number, a boolean, an object) must
be a refused attempt, not a TypeError: the existing single retry then runs, and the existing safe error follows. The minimum of three
questions for a résumé with roles applies to a list only, and a valid empty list stays valid when there are no roles. A tool input that is
not an object is refused the same way.

The provider is a fake with fixed, synthetic replies. No network call, no real provider, no real member data.

Run from the backend folder:  python -m unittest tests.test_job_resume_recovery_654 -v
"""
import os
import types
import unittest
from unittest import mock

import elevate
from career import ingestion, job_match
from career.ingestion import IngestionError
from career.job_match import JobMatchError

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


def q(qid, **extra):
    base = {"id": qid, "category": "leadership", "question": "Synthetic question?", "type": "yes_no", "follow_up_to": None}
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


class ResumeBatchShapeBeforeCount(unittest.TestCase):
    """ingestion._extract_tool_input: the shape of the first résumé batch is checked before it is counted."""

    def reply(self, questions, roles=("Synthetic role",)):
        return tool_response(
            "submit_resume_review",
            {
                "roles": list(roles),
                "education": [],
                "certifications": [],
                "analysis_summary": "Synthetic summary.",
                "categories": ["leadership"],
                "questions": questions,
            },
        )

    def test_a_non_list_question_value_with_roles_is_a_value_error_not_a_type_error(self):
        for value in (42, 1.5, True, "abc"):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    ingestion._extract_tool_input(self.reply(value))

    def test_a_non_empty_object_with_roles_is_refused(self):
        with self.assertRaises(ValueError):
            ingestion._extract_tool_input(self.reply({"a": 1, "b": 2, "c": 3}))

    def test_a_missing_or_null_question_value_with_roles_is_refused(self):
        with self.assertRaises(ValueError):
            ingestion._extract_tool_input(self.reply(None))

    def test_a_list_shorter_than_three_with_roles_is_still_refused_as_too_few(self):
        with self.assertRaises(ValueError) as caught:
            ingestion._extract_tool_input(self.reply([q("q1"), q("q2")]))
        self.assertEqual(str(caught.exception), "too_few_questions")

    def test_three_valid_questions_with_roles_are_accepted(self):
        data = ingestion._extract_tool_input(self.reply([q("q1"), q("q2"), q("q3")]))
        self.assertEqual([item["id"] for item in data["questions"]], ["q1", "q2", "q3"])

    def test_a_valid_empty_list_without_roles_is_accepted(self):
        data = ingestion._extract_tool_input(self.reply([], roles=()))
        self.assertEqual(data["questions"], [])

    def test_a_valid_empty_list_with_roles_is_still_too_few(self):
        with self.assertRaises(ValueError) as caught:
            ingestion._extract_tool_input(self.reply([]))
        self.assertEqual(str(caught.exception), "too_few_questions")

    def test_a_tool_input_that_is_not_an_object_is_refused(self):
        for value in (42, None):
            with self.subTest(value=value):
                response = types.SimpleNamespace(
                    stop_reason="tool_use",
                    content=[types.SimpleNamespace(type="tool_use", name="submit_resume_review", input=value)],
                    usage=None,
                )
                with self.assertRaises(ValueError):
                    ingestion._extract_tool_input(response)

    def test_start_refuses_a_non_list_question_value_on_both_attempts_then_fails_safely(self):
        bad = self.reply(42)
        with Provider(bad, bad) as provider:
            with self.assertRaises(IngestionError):
                ingestion.start_resume_review("Synthetic resume text.")
            self.assertEqual(provider.calls, 2, "one original attempt and exactly one retry")

    def test_start_accepts_a_clean_batch_on_the_retry_after_a_non_list_first_attempt(self):
        with Provider(self.reply(True), self.reply([q("q1"), q("q2"), q("q3")])) as provider:
            data = ingestion.start_resume_review("Synthetic resume text.")
            self.assertEqual([item["id"] for item in data["questions"]], ["q1", "q2", "q3"])
            self.assertEqual(provider.calls, 2)


class JobBatchShapeAtTheProviderBoundary(unittest.TestCase):
    """job_match._extract_tool_input and the first targeted-job batch: a non-list or non-object reply is a refused attempt."""

    def job_reply(self, questions):
        return tool_response(
            "submit_job_comparison",
            {"job_title": "Synthetic role", "match_report": SYNTHETIC_MATCH_REPORT, "categories": ["leadership"], "questions": questions},
        )

    def test_a_non_object_tool_input_is_a_value_error_not_a_type_error(self):
        for value in (42, None):
            with self.subTest(value=value):
                response = types.SimpleNamespace(
                    stop_reason="tool_use",
                    content=[types.SimpleNamespace(type="tool_use", name="submit_job_comparison", input=value)],
                    usage=None,
                )
                with self.assertRaises(ValueError):
                    job_match._extract_tool_input(response, "submit_job_comparison", ("job_title", "questions"))

    def test_a_non_list_question_value_is_refused_on_both_attempts(self):
        bad = self.job_reply(42)
        with Provider(bad, bad) as provider:
            with self.assertRaises(JobMatchError):
                job_match.compare_to_job("Synthetic profile text.", "Synthetic posting.")
            self.assertEqual(provider.calls, 2, "one original attempt and exactly one retry")

    def test_a_clean_batch_on_the_retry_is_accepted(self):
        with Provider(self.job_reply(False), self.job_reply([q("q1")])) as provider:
            data = job_match.compare_to_job("Synthetic profile text.", "Synthetic posting.")
            self.assertEqual([item["id"] for item in data["questions"]], ["q1"])
            self.assertEqual(provider.calls, 2)

    def test_a_valid_empty_batch_is_accepted(self):
        with Provider(self.job_reply([])) as provider:
            data = job_match.compare_to_job("Synthetic profile text.", "Synthetic posting.")
            self.assertEqual(data["questions"], [])
            self.assertEqual(provider.calls, 1)


if __name__ == "__main__":
    unittest.main()
