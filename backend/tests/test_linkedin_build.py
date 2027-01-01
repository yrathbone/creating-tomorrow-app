"""Build my LinkedIn: the draft module (career/linkedin_build.py) and its route (POST /api/career/linkedin-build).

The AI is never called: the client is replaced with a recorder that returns a canned tool result. The route tests use the
same signed-in test base as the ownership tests, and replace the AI call and the resume reader.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import os
import unittest
from types import SimpleNamespace
from unittest import mock

import abuse_guard
from career import linkedin_build
from career.linkedin_build import LinkedInBuildError, build_linkedin_draft
from tests.test_ownership import OwnershipTestCase

GOOD = {
    "headline_options": ["Treasury analyst for payments teams " * 10, "Payments consultant", "Third headline", "Fourth is dropped"],
    "about": "I help treasury teams run payments well. I work with banks and clients.",
    "experience": [
        {"title": "Treasury Analyst", "organization": "Bank A", "dates": "2020 - Present", "bullets": ["one", "two", "three", "four", "five"]},
        {"title": "", "organization": "", "dates": "", "bullets": ["no role name, so dropped"]},
    ],
    "skills": ["Payments", " ", "Treasury"],
    "questions": ["What did the reconciliation change save?"],
}


def _response(tool_input=None, stop_reason="tool_use", name="submit_linkedin_draft"):
    content = [] if tool_input is None else [SimpleNamespace(type="tool_use", name=name, input=tool_input)]
    return SimpleNamespace(stop_reason=stop_reason, content=content)


class DraftModule(unittest.TestCase):
    def setUp(self):
        for patcher in (
            mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": "test-key"}),
            mock.patch.object(linkedin_build, "log_usage"),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_a_valid_answer_is_kept_to_the_page_shape_and_limits(self):
        with mock.patch("career.linkedin_build.anthropic.Anthropic") as client:
            client.return_value.messages.create.return_value = _response(GOOD)
            out = build_linkedin_draft("Role: Treasury Analyst at Bank A")
        self.assertEqual(len(out["headline_options"]), 3, "at most three headlines")
        self.assertTrue(all(len(h) <= 220 for h in out["headline_options"]), "a headline is cut at the LinkedIn limit, never rewritten")
        self.assertEqual([r["title"] for r in out["experience"]], ["Treasury Analyst"], "a role with no title or organisation is dropped")
        self.assertEqual(len(out["experience"][0]["bullets"]), 4, "at most four bullets per role")
        self.assertEqual(out["skills"], ["Payments", "Treasury"], "blank skills are dropped")
        self.assertEqual(out["questions"], ["What did the reconciliation change save?"])

    def test_one_bad_answer_is_retried_once_and_then_succeeds(self):
        with mock.patch("career.linkedin_build.anthropic.Anthropic") as client:
            client.return_value.messages.create.side_effect = [_response(None, stop_reason="end_turn"), _response(GOOD)]
            out = build_linkedin_draft("Role: Treasury Analyst at Bank A")
        self.assertEqual(client.return_value.messages.create.call_count, 2)
        self.assertEqual(out["skills"], ["Payments", "Treasury"])

    def test_two_bad_answers_give_a_plain_error_and_no_draft(self):
        with mock.patch("career.linkedin_build.anthropic.Anthropic") as client:
            client.return_value.messages.create.return_value = _response(None, stop_reason="end_turn")
            with self.assertRaises(LinkedInBuildError) as cm:
                build_linkedin_draft("Role: Treasury Analyst at Bank A")
        self.assertIn("try again", str(cm.exception))

    def test_a_missing_required_field_is_treated_as_a_bad_answer(self):
        incomplete = {"headline_options": ["x"], "about": "y"}
        with mock.patch("career.linkedin_build.anthropic.Anthropic") as client:
            client.return_value.messages.create.return_value = _response(incomplete)
            with self.assertRaises(LinkedInBuildError):
                build_linkedin_draft("Role: Treasury Analyst at Bank A")

    def test_nothing_to_build_from_or_no_key_is_refused_before_any_ai_call(self):
        with mock.patch("career.linkedin_build.anthropic.Anthropic") as client:
            with self.assertRaises(LinkedInBuildError):
                build_linkedin_draft("   ")
            client.assert_not_called()
        with mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": ""}), mock.patch("career.linkedin_build.anthropic.Anthropic") as client:
            with self.assertRaises(LinkedInBuildError):
                build_linkedin_draft("Role: Treasury Analyst at Bank A")
            client.assert_not_called()

    def test_the_prompt_forbids_invention_and_says_whether_a_resume_was_used(self):
        with mock.patch("career.linkedin_build.anthropic.Anthropic") as client:
            client.return_value.messages.create.return_value = _response(GOOD)
            build_linkedin_draft("Role: Treasury Analyst at Bank A")
            kwargs = client.return_value.messages.create.call_args.kwargs
            self.assertIn("Never invent", kwargs["system"])
            self.assertEqual(kwargs["tool_choice"], {"type": "tool", "name": "submit_linkedin_draft"})
            self.assertIn("No resume was supplied", kwargs["messages"][0]["content"])
        with mock.patch("career.linkedin_build.anthropic.Anthropic") as client:
            client.return_value.messages.create.return_value = _response(GOOD)
            build_linkedin_draft("Role: Treasury Analyst at Bank A", "Résumé: led reconciliations")
            content = client.return_value.messages.create.call_args.kwargs["messages"][0]["content"]
            self.assertIn("RESUME TEXT", content)
            self.assertIn("led reconciliations", content)


class BuildRoute(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        for patcher in (
            mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "1000/60"}),
            mock.patch.object(abuse_guard, "LIMITER", abuse_guard.SlidingWindowLimiter()),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        abuse_guard.IN_FLIGHT.reset()
        self.onboard(self.a)

    def test_it_refuses_a_profile_with_nothing_in_it_before_any_ai_call(self):
        with mock.patch("career.routes.build_linkedin_draft") as build:
            res = self.call("POST", "/linkedin-build", self.a, data={"use_resume": "false"})
        self.assertEqual(res.status_code, 400)
        self.assertIn("Add something to your Career Profile", res.json()["detail"])
        build.assert_not_called()

    def test_it_builds_from_the_career_profile_alone_by_default(self):
        self.call("POST", "/experiences", self.a, json={"title": "Treasury Analyst", "organization": "Bank A", "description": "Ran reconciliations."})
        with mock.patch("career.routes.build_linkedin_draft", return_value=dict(GOOD, headline_options=["Headline"])) as build:
            res = self.call("POST", "/linkedin-build", self.a, data={"use_resume": "false"})
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertEqual(body["headline_options"], ["Headline"])
        self.assertFalse(body["used_resume"])
        profile_text, resume_text = build.call_args.args
        self.assertIn("Treasury Analyst", profile_text)
        self.assertEqual(resume_text, "")

    def test_an_omitted_use_resume_field_keeps_its_false_default_even_with_a_file_attached(self):
        # FastAPI 0.162 no longer infers a value for omitted bool form fields; the declared Form(False) default must still apply.
        self.call("POST", "/experiences", self.a, json={"title": "Treasury Analyst", "organization": "Bank A"})
        with mock.patch("career.routes.extract_text_async", new=mock.AsyncMock(return_value="Led reconciliations at Bank A.")) as extract, \
                mock.patch("career.routes.build_linkedin_draft", return_value=GOOD) as build:
            no_file = self.call("POST", "/linkedin-build", self.a, data={})
            with_file = self.call("POST", "/linkedin-build", self.a, data={},
                                  files={"resume_file": ("cv.txt", b"Led reconciliations at Bank A.", "text/plain")})
        self.assertEqual(no_file.status_code, 200, no_file.text)
        self.assertFalse(no_file.json()["used_resume"])
        self.assertEqual(with_file.status_code, 200, with_file.text)
        self.assertFalse(with_file.json()["used_resume"], "an attached file is ignored unless use_resume is true")
        extract.assert_not_awaited()
        self.assertEqual(build.call_args.args[1], "", "no resume text reaches the AI when use_resume is omitted")

    def test_it_adds_an_uploaded_resume_only_when_asked_for_it(self):
        self.call("POST", "/experiences", self.a, json={"title": "Treasury Analyst", "organization": "Bank A"})
        with mock.patch("career.routes.extract_text_async", new=mock.AsyncMock(return_value="Led reconciliations at Bank A.")), \
                mock.patch("career.routes.build_linkedin_draft", return_value=GOOD) as build:
            res = self.call("POST", "/linkedin-build", self.a, data={"use_resume": "true"},
                            files={"resume_file": ("cv.txt", b"Led reconciliations at Bank A.", "text/plain")})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertTrue(res.json()["used_resume"])
        self.assertEqual(build.call_args.args[1], "Led reconciliations at Bank A.")

    def test_it_refuses_resume_mode_without_a_file_and_an_unreadable_file(self):
        self.call("POST", "/experiences", self.a, json={"title": "Treasury Analyst", "organization": "Bank A"})
        with mock.patch("career.routes.build_linkedin_draft") as build:
            missing = self.call("POST", "/linkedin-build", self.a, data={"use_resume": "true"})
            self.assertEqual(missing.status_code, 400)
            self.assertIn("Choose a resume file", missing.json()["detail"])
            with mock.patch("career.routes.extract_text_async", new=mock.AsyncMock(return_value="   ")):
                empty = self.call("POST", "/linkedin-build", self.a, data={"use_resume": "true"},
                                  files={"resume_file": ("cv.txt", b"   ", "text/plain")})
            self.assertEqual(empty.status_code, 400)
        build.assert_not_called()

    def test_a_failed_draft_gives_a_plain_message_not_a_stack_trace(self):
        self.call("POST", "/experiences", self.a, json={"title": "Treasury Analyst", "organization": "Bank A"})
        with mock.patch("career.routes.build_linkedin_draft", side_effect=LinkedInBuildError("We couldn't build your LinkedIn draft right now. Please try again.")):
            res = self.call("POST", "/linkedin-build", self.a, data={"use_resume": "false"})
        self.assertGreaterEqual(res.status_code, 400)
        self.assertIn("try again", res.json()["detail"])

    # -- service-only profiles (#415 P2): an opted-in volunteer or military record is saved facts for the draft ----------------

    def test_a_profile_with_only_an_opted_in_volunteer_record_builds_a_draft(self):
        res = self.call("POST", "/volunteer-services", self.a, json={
            "organization": "Riverside Food Pantry", "role": "Shift volunteer", "duties": "Packed food boxes.", "include_in_linkedin": True})
        self.assertEqual(res.status_code, 200, res.text)
        with mock.patch("career.routes.build_linkedin_draft", return_value=GOOD) as build:
            res = self.call("POST", "/linkedin-build", self.a, data={"use_resume": "false"})
        self.assertEqual(res.status_code, 200, res.text)
        profile_text = build.call_args.args[0]
        self.assertIn("VOLUNTEER SERVICE (unpaid;", profile_text)
        self.assertIn("- Shift volunteer, volunteer with Riverside Food Pantry", profile_text)
        self.assertIn("* Packed food boxes.", profile_text)

    def test_a_profile_with_only_an_opted_in_military_record_builds_a_draft(self):
        res = self.call("POST", "/military-services", self.a, json={
            "organization": "Example Signal Company", "role": "Communications specialist", "duties": "Maintained radio networks.", "include_in_linkedin": True})
        self.assertEqual(res.status_code, 200, res.text)
        with mock.patch("career.routes.build_linkedin_draft", return_value=GOOD) as build:
            res = self.call("POST", "/linkedin-build", self.a, data={"use_resume": "false"})
        self.assertEqual(res.status_code, 200, res.text)
        profile_text = build.call_args.args[0]
        self.assertIn("MILITARY SERVICE (optional;", profile_text)
        self.assertIn("- Communications specialist, Example Signal Company", profile_text)

    def test_service_records_the_member_did_not_include_do_not_count_as_facts(self):
        self.call("POST", "/volunteer-services", self.a, json={"organization": "Riverside Food Pantry", "role": "Shift volunteer", "include_in_linkedin": False})
        self.call("POST", "/military-services", self.a, json={"organization": "Example Signal Company", "role": "Communications specialist"})
        with mock.patch("career.routes.build_linkedin_draft") as build:
            res = self.call("POST", "/linkedin-build", self.a, data={"use_resume": "false"})
        self.assertEqual(res.status_code, 400)
        self.assertIn("Add something to your Career Profile", res.json()["detail"])
        build.assert_not_called()

    def test_another_members_opted_in_service_never_satisfies_this_members_eligibility(self):
        self.onboard(self.b)
        self.assertEqual(self.call("POST", "/volunteer-services", self.b, json={
            "organization": "Riverside Food Pantry", "role": "Shift volunteer", "include_in_linkedin": True}).status_code, 200)
        with mock.patch("career.routes.build_linkedin_draft") as build:
            res = self.call("POST", "/linkedin-build", self.a, data={"use_resume": "false"})
        self.assertEqual(res.status_code, 400)
        build.assert_not_called()

    def test_a_missing_service_table_counts_as_no_records_and_never_crashes(self):
        # Migration 0019 not applied: the military table is missing. The draft must say "add something", not fail.
        with self.Session.kw["bind"].begin() as conn:
            conn.exec_driver_sql("DROP TABLE military_services")
        with mock.patch("career.routes.build_linkedin_draft") as build:
            res = self.call("POST", "/linkedin-build", self.a, data={"use_resume": "false"})
        self.assertEqual(res.status_code, 400, res.text)
        self.assertIn("Add something to your Career Profile", res.json()["detail"])
        build.assert_not_called()
        # A volunteer record that is opted in still counts while the military table is missing.
        self.assertEqual(self.call("POST", "/volunteer-services", self.a, json={
            "organization": "Riverside Food Pantry", "role": "Shift volunteer", "include_in_linkedin": True}).status_code, 200)
        with mock.patch("career.routes.build_linkedin_draft", return_value=GOOD) as build:
            res = self.call("POST", "/linkedin-build", self.a, data={"use_resume": "false"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertIn("VOLUNTEER SERVICE (unpaid;", build.call_args.args[0])


if __name__ == "__main__":
    unittest.main()
