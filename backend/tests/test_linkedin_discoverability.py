"""LinkedIn discoverability wording (PR for #390): prompt contract and a fictional before/after rubric.

What this file covers, and what it does not:
- MOCK / CONTRACT COVERAGE: the AI is never called. The Anthropic client is replaced with a recorder, so these tests check
  that both prompt paths carry the discoverability rules, that the user message still carries the sources, and that the
  output contract (tool name, required keys, limits) is unchanged.
- RUBRIC: a small, fully fictional before/after example is checked by a deterministic function. It shows the checker
  works. It does NOT measure whether a real model writes good wording. Model quality needs a separate, approved,
  synthetic live evaluation, which is not run here.

No real profiles, no participant data, no live model, no paid calls.
"""
import os
import unittest
from types import SimpleNamespace
from unittest import mock

import profile_review
from career import linkedin_build
from career.linkedin_build import build_linkedin_draft

# Fully fictional career source. Not a real person, employer or document.
FICTIONAL_PROFILE = (
    "Role: Grants Coordinator at Harbor Learning Trust, 2021 - 2024\n"
    "Description: Helped the team manage grant reporting for three funders. Tracked budgets in a spreadsheet.\n"
    "Skills saved: grant reporting, budget tracking"
)
FICTIONAL_RESUME = "Harbor Learning Trust, Grants Coordinator, 2021 - 2024. Supported grant reporting for three funders."

GOOD_BUILD = {
    "headline_options": [
        "Grants Coordinator | Grant reporting and budget tracking",
        "Grant reporting and budget tracking for a learning trust",
        "Grants Coordinator at Harbor Learning Trust",
    ],
    "about": "I am a grants coordinator. I helped the team manage grant reporting for three funders.",
    "experience": [
        {"title": "Grants Coordinator", "organization": "Harbor Learning Trust", "dates": "2021 - 2024",
         "bullets": ["Helped the team manage grant reporting for three funders."]},
    ],
    "skills": ["Grant reporting", "Budget tracking"],
    "questions": ["How many funders did the reporting cover?"],
}

FICTIONAL_REVIEW = {
    "insufficient_information": False,
    "first_impression": {"whats_working": ["Grant reporting is named."], "could_be_clearer": [], "why_it_matters": "Plain."},
    "headline": {"supplied": True, "whats_working": [], "could_be_clearer": [], "why": "Plain.", "suggested": None},
    "about": {"supplied": True, "whats_working": [], "could_be_clearer": [], "why": "Plain."},
    "experience": {"supplied": True, "whats_working": [], "may_be_getting_lost": [], "suggested_improvements": [], "why": "Plain."},
    "skills": {"clearly_demonstrated": ["Grant reporting"], "possible_to_consider": [], "needs_more_information": []},
    "strengths": [],
}


def _tool_response(tool_input, tool_name):
    return SimpleNamespace(stop_reason="tool_use", content=[SimpleNamespace(type="tool_use", name=tool_name, input=tool_input)])


def _user_text(kwargs):
    content = kwargs["messages"][0]["content"]
    if isinstance(content, str):
        return content
    return "\n".join(block.get("text", "") for block in content if block.get("type") == "text")


def check_before_after(source, before, after, buzzwords=("passionate", "results-driven", "dynamic")):
    """Deterministic checks for one fictional before/after pair. Returns a list of problems (empty means it passes)."""
    problems = []
    for word in buzzwords:
        if word in after.lower() and word not in source.lower():
            problems.append(f"buzzword added: {word}")
    for word in ("led", "owned", "managed", "director", "lead"):
        if word in after.lower() and word not in source.lower():
            problems.append(f"responsibility or title added: {word}")
    for number_phrase in ("2021 - 2024", "three funders"):
        if number_phrase in source and number_phrase not in after and number_phrase not in before:
            problems.append(f"source detail dropped: {number_phrase}")
    return problems


class BuildPromptContract(unittest.TestCase):
    def setUp(self):
        for patcher in (
            mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": "test-key"}),
            mock.patch.object(linkedin_build, "log_usage"),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def _run(self, profile, resume=""):
        with mock.patch("career.linkedin_build.anthropic.Anthropic") as client:
            client.return_value.messages.create.return_value = _tool_response(GOOD_BUILD, "submit_linkedin_draft")
            build_linkedin_draft(profile, resume)
            return client.return_value.messages.create.call_args.kwargs

    def test_system_prompt_carries_the_discoverability_rules(self):
        system = self._run(FICTIONAL_PROFILE)["system"]
        for phrase in (
            "genuinely different from one another",
            "search-oriented option that names all three",
            "Open with a sentence that names the role, function or sector",
            "Weave in the supported skills",
            "Do not stuff keywords",
            "\"helped\", \"supported\" or \"assisted\" must not become \"led\"",
            "Never promise search ranking",
            "Never invent",
            "Do not use words such as \"passionate\"",
        ):
            self.assertIn(phrase, system)

    def test_user_message_still_carries_profile_and_the_no_resume_note(self):
        user = _user_text(self._run(FICTIONAL_PROFILE))
        self.assertIn("Harbor Learning Trust", user)
        self.assertIn("No resume was supplied", user)

    def test_resume_path_keeps_the_resume_block_and_the_same_rules(self):
        kwargs = self._run(FICTIONAL_PROFILE, FICTIONAL_RESUME)
        self.assertIn("RESUME TEXT", _user_text(kwargs))
        self.assertIn("Supported grant reporting", _user_text(kwargs))
        self.assertIn("A resume, if supplied, may add detail to a role", kwargs["system"])

    def test_sparse_profile_is_sent_without_invented_detail(self):
        sparse = "Role: Grants Coordinator at Harbor Learning Trust"
        user = _user_text(self._run(sparse))
        self.assertIn("Grants Coordinator at Harbor Learning Trust", user)
        self.assertNotIn("grant reporting", user.lower())

    def test_output_contract_is_unchanged(self):
        self.assertEqual(linkedin_build.BUILD_TOOL["name"], "submit_linkedin_draft")
        self.assertEqual(
            linkedin_build.BUILD_TOOL["input_schema"]["required"],
            ["headline_options", "about", "experience", "skills", "questions"],
        )
        self.assertEqual(linkedin_build.MAX_HEADLINE_OPTIONS, 3)
        self.assertEqual(linkedin_build.MAX_HEADLINE_CHARS, 220)
        self.assertEqual(linkedin_build.MAX_BULLETS_PER_ROLE, 4)


class ReviewPromptContract(unittest.TestCase):
    def setUp(self):
        for patcher in (
            mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": "test-key"}),
            mock.patch.object(profile_review, "log_usage"),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_review_system_prompt_carries_the_discoverability_rules(self):
        with mock.patch.object(profile_review.anthropic, "Anthropic") as client:
            client.return_value.messages.create.return_value = _tool_response(FICTIONAL_REVIEW, "submit_review")
            profile_review.review_profile([], FICTIONAL_PROFILE, "", FICTIONAL_RESUME)
            system = client.return_value.messages.create.call_args.kwargs["system"]
        for phrase in (
            "Discoverability, when the source supports it",
            "Never surface a term the source does not support",
            "include one succinct, search-oriented option that names all three",
            "open it with a first-person sentence that names the role or function",
            "Keep support and ownership distinct",
            "Preserve exact titles, dates, numbers and inequalities",
            "never promise search ranking",
            "- Invent experience, credentials, education",
        ):
            self.assertIn(phrase, system)

    def test_review_output_contract_is_unchanged(self):
        self.assertEqual(
            profile_review.REQUIRED_TOP_LEVEL_KEYS,
            ("insufficient_information", "first_impression", "headline", "about", "experience", "skills", "strengths"),
        )
        self.assertEqual(profile_review.REVIEW_TOOL["name"], "submit_review")
        self.assertEqual(profile_review.MAX_TOKENS, 16000)


class FictionalBeforeAfterRubric(unittest.TestCase):
    """Fixed fictional strings. Tests the checker only; says nothing about what a model would write."""

    def test_a_good_fictional_rewrite_passes(self):
        after = "Grants Coordinator | Grant reporting and budget tracking. I helped the team manage grant reporting for three funders, 2021 - 2024."
        self.assertEqual(check_before_after(FICTIONAL_PROFILE, "Passionate about impact", after), [])

    def test_a_bad_fictional_rewrite_is_caught(self):
        after = "Results-driven Grants Director leading funder portfolios"
        problems = check_before_after(FICTIONAL_PROFILE, "Grants Coordinator", after)
        self.assertIn("buzzword added: results-driven", problems)
        self.assertIn("responsibility or title added: director", problems)
        self.assertIn("responsibility or title added: lead", problems)

    def test_a_dropped_date_is_caught(self):
        problems = check_before_after(FICTIONAL_PROFILE, "x", "Grants Coordinator who helped with grant reporting")
        self.assertIn("source detail dropped: 2021 - 2024", problems)


if __name__ == "__main__":
    unittest.main()
