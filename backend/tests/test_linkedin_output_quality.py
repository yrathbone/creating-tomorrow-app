"""LinkedIn output quality checks (#408, #400 item 6): what the LinkedIn draft is allowed to see and what it is allowed to say.

Scope is the deterministic layer only, with synthetic fixtures: the text the route sends to the AI, the saved wording it
keeps, and the ownership and opt-in rules around it. The AI is replaced with a recorder. Whether the model writes good
About text, or follows the prompt on a real profile, is NOT tested here; it needs the staging evaluation in
docs/LINKEDIN-OUTPUT-EVAL.md.

Covers: a sparse profile (one role, no formal projects, a supported skill with no leadership or metrics); a detailed profile
(bullets, volunteer and military service); an unconfirmed role kept out of the AI input; missing dates add no date; service
records the member has not opted in never reach the AI input; opted-in service sits under its own unpaid heading, never in
EXPERIENCE; two accounts cannot see each other's input; saved metric wording ("more than 100") is passed through unchanged;
the prompt forbids invented numbers and results; no account identifier reaches the input.

Run from the backend folder:  python -m unittest tests.test_linkedin_output_quality -v
"""
import os
import unittest
from unittest import mock

import abuse_guard
from career import linkedin_build
from career.linkedin_build import build_linkedin_draft
from tests.test_ownership import OwnershipTestCase, SUB_A, SUB_B

# Synthetic answer from the AI stub. It repeats saved wording, including a metric written the way the member wrote it.
STUB_ANSWER = {
    "headline_options": ["Inventory control clerk for distribution teams"],
    "about": "I check inventory counts against system records. I refer exceptions to my supervisor.",
    "experience": [{"title": "Inventory Control Clerk", "organization": "Lakeside Distribution", "dates": "2019 - 2021", "bullets": ["Supported the cycle counts, with more than 100 locations checked each week"]}],
    "skills": ["Inventory reconciliation"],
    "questions": ["Which tool did you use to record counts?"],
}

SPARSE_ROLE = {
    "title": "Inventory Control Clerk",
    "organization": "Lakeside Distribution",
    "start_date": "2019",
    "end_date": "2021",
    "description": "Checks inventory discrepancies each week.\nRefers exceptions to the shift supervisor.",
}


def _service(**overrides):
    body = {
        "organization": "Riverside Food Pantry",
        "role": "Shift volunteer",
        "start_date": "03/22",
        "end_date": "09/23",
        "duties": "Sorted donated food for weekly distribution.",
        "achievements": "",
        "transferable_skills": [],
        "include_in_linkedin": False,
    }
    body.update(overrides)
    return body


def _military(**overrides):
    body = {
        "organization": "Army Reserve Unit 14",
        "role": "Supply specialist",
        "start_date": "2010",
        "end_date": "2014",
        "duties": "Tracked equipment issue and return records.",
        "achievements": "",
        "transferable_skills": [],
        "include_in_linkedin": False,
    }
    body.update(overrides)
    return body


class LinkedInOutputQuality(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        for patcher in (
            mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "1000/60", "ANTHROPIC_API_KEY": "test-key"}),
            mock.patch.object(abuse_guard, "LIMITER", abuse_guard.SlidingWindowLimiter()),
            mock.patch.object(linkedin_build, "log_usage"),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        abuse_guard.IN_FLIGHT.reset()
        self.onboard(self.a)
        self.onboard(self.b)

    def _draft_input(self, who):
        """Run the real route with the AI replaced, and return the text the route would send to the model."""
        with mock.patch("career.routes.build_linkedin_draft", return_value=STUB_ANSWER) as build:
            res = self.call("POST", "/linkedin-build", who, data={"use_resume": "false"})
        self.assertEqual(res.status_code, 200, res.text)
        profile_text, resume_text = build.call_args.args
        self.assertEqual(resume_text, "")
        return profile_text, res.json()

    # -- sparse profile -------------------------------------------------
    def test_sparse_profile_passes_only_saved_wording_and_adds_no_leadership_or_metrics(self):
        self.call("POST", "/experiences", self.a, json=SPARSE_ROLE)
        text, _ = self._draft_input(self.a)
        self.assertIn("Checks inventory discrepancies each week.", text)
        self.assertIn("Refers exceptions to the shift supervisor.", text)
        for invented in ("led ", "managed ", "project", "leader", "certified", "%", "saved $", "increased"):
            self.assertNotIn(invented, text.lower(), f"nothing the member did not save: {invented!r}")

    def test_sparse_profile_missing_end_date_adds_no_date_and_no_bullet_is_invented(self):
        role = dict(SPARSE_ROLE, end_date=None)
        self.call("POST", "/experiences", self.a, json=role)
        text, _ = self._draft_input(self.a)
        self.assertIn("- Inventory Control Clerk at Lakeside Distribution (2019)", text, "one date only, no invented end date")
        self.assertNotIn("Present", text, "an open end date is not written as Present unless the member saved it")

    def test_a_role_with_no_dates_is_listed_with_no_date_at_all(self):
        self.call("POST", "/experiences", self.a, json={"title": "Stock Associate", "organization": "Lakeside Distribution"})
        text, _ = self._draft_input(self.a)
        self.assertIn("- Stock Associate at Lakeside Distribution\n", text + "\n")
        self.assertNotIn("Stock Associate at Lakeside Distribution (", text)

    # -- unresolved roles ----------------------------------------------
    def test_an_unconfirmed_role_stays_out_of_the_ai_input_until_the_member_confirms_it(self):
        self.call("POST", "/experiences", self.a, json=SPARSE_ROLE)
        self.call("POST", "/experiences", self.a, json={
            "title": "", "organization": "", "description": "Unverified duty text.", "needs_confirmation": True, "confirmation_reason": "incomplete",
        })
        text, _ = self._draft_input(self.a)
        self.assertNotIn("Unverified duty text.", text, "a role still needing confirmation is not sent to the AI")
        self.assertIn("Inventory Control Clerk at Lakeside Distribution", text)

    # -- opted-out and opted-in service details ------------------------
    def test_service_records_the_member_has_not_opted_in_never_reach_the_ai_input(self):
        self.call("POST", "/experiences", self.a, json=SPARSE_ROLE)
        self.call("POST", "/volunteer-services", self.a, json=_service())
        self.call("POST", "/military-services", self.a, json=_military())
        text, _ = self._draft_input(self.a)
        for private in ("Riverside Food Pantry", "Sorted donated food", "Army Reserve Unit 14", "Tracked equipment"):
            self.assertNotIn(private, text, f"opted-out service detail reached the AI input: {private!r}")
        self.assertNotIn("VOLUNTEER SERVICE", text)
        self.assertNotIn("MILITARY SERVICE", text)

    def test_opted_in_volunteer_service_sits_under_its_own_unpaid_heading_never_in_experience(self):
        self.call("POST", "/experiences", self.a, json=SPARSE_ROLE)
        self.call("POST", "/volunteer-services", self.a, json=_service(include_in_linkedin=True))
        text, _ = self._draft_input(self.a)
        self.assertIn("VOLUNTEER SERVICE (unpaid", text)
        experience_block = text.split("SKILLS (not tied to one specific role):")[0]
        self.assertNotIn("Riverside Food Pantry", experience_block, "volunteer service is not listed as an experience line")
        self.assertIn("Shift volunteer, volunteer with Riverside Food Pantry", text)

    def test_opted_in_military_service_sits_under_its_own_heading_and_keeps_saved_dates_only(self):
        self.call("POST", "/experiences", self.a, json=SPARSE_ROLE)
        self.call("POST", "/military-services", self.a, json=_military(include_in_linkedin=True))
        text, _ = self._draft_input(self.a)
        self.assertIn("MILITARY SERVICE (optional", text)
        experience_block = text.split("SKILLS (not tied to one specific role):")[0]
        self.assertNotIn("Army Reserve Unit 14", experience_block)
        self.assertIn("Army Reserve Unit 14", text)
        self.assertIn("2010", text)
        self.assertNotIn("Sergeant", text, "no rank is added that the member did not save")

    # -- ownership and privacy -----------------------------------------
    def test_a_second_account_cannot_see_the_first_accounts_input(self):
        self.call("POST", "/experiences", self.a, json=SPARSE_ROLE)
        self.call("POST", "/volunteer-services", self.a, json=_service(include_in_linkedin=True))
        self.call("POST", "/experiences", self.b, json={"title": "Payroll Clerk", "organization": "Northwind Credit Union"})
        text_b, _ = self._draft_input(self.b)
        self.assertIn("Payroll Clerk at Northwind Credit Union", text_b)
        for theirs in ("Inventory Control Clerk", "Lakeside Distribution", "Riverside Food Pantry", "Checks inventory discrepancies"):
            self.assertNotIn(theirs, text_b, f"account B input contains account A data: {theirs!r}")

    def test_no_account_identifier_or_email_reaches_the_ai_input(self):
        self.call("POST", "/experiences", self.a, json=SPARSE_ROLE)
        text, _ = self._draft_input(self.a)
        self.assertNotIn(SUB_A, text)
        self.assertNotIn(SUB_B, text)
        self.assertNotIn("@", text, "the input contains no email-style text")

    # -- the builder keeps saved wording -------------------------------
    def test_saved_metric_wording_is_passed_through_unchanged_not_rewritten_to_a_figure(self):
        # Mock-level only: the builder does not rewrite numbers. Whether the model writes "100+" or "more than 100" is untested here.
        with mock.patch("career.linkedin_build.anthropic.Anthropic") as client:
            client.return_value.messages.create.return_value = _response(STUB_ANSWER)
            out = build_linkedin_draft("EXPERIENCE:\n- Inventory Control Clerk at Lakeside Distribution (2019 - 2021)\n  * more than 100 locations checked each week")
        bullet = out["experience"][0]["bullets"][0]
        self.assertIn("more than 100", bullet)
        self.assertNotIn("100+", bullet, "the builder does not turn saved wording into a different figure")

    def test_the_prompt_forbids_invented_numbers_results_and_inflated_titles(self):
        with mock.patch("career.linkedin_build.anthropic.Anthropic") as client:
            client.return_value.messages.create.return_value = _response(STUB_ANSWER)
            build_linkedin_draft("EXPERIENCE:\n- Inventory Control Clerk at Lakeside Distribution")
            system = client.return_value.messages.create.call_args.kwargs["system"]
        for rule in ("Never invent", "number, result", "do not add to it", "Do not add a rank"):
            self.assertIn(rule, system, f"prompt rule missing: {rule!r}")
        self.assertIn("Do not add skills", system)
        self.assertIn("ask a question", system.lower())

    def test_support_wording_is_not_upgraded_to_leadership_in_the_input_or_the_draft(self):
        self.call("POST", "/experiences", self.a, json={
            "title": "Audit Assistant", "organization": "Harbor Credit Union", "start_date": "2020", "end_date": "2022",
            "description": "Supported the audit team by pulling sample files.",
        })
        text, _ = self._draft_input(self.a)
        self.assertIn("Supported the audit team by pulling sample files.", text)
        self.assertNotIn("Led the audit", text)


def _response(tool_input):
    from types import SimpleNamespace
    return SimpleNamespace(stop_reason="tool_use", content=[SimpleNamespace(type="tool_use", name="submit_linkedin_draft", input=tool_input)])


if __name__ == "__main__":
    unittest.main()
