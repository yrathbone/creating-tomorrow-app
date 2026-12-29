"""Phase E qualification integrity (#620): the three negative controls of the targeted pipeline harness as unit tests, plus the
positive and boundary controls that must keep passing.

(a) a discussed, observed or trained activity never becomes a hands-on verb ("Configured") when the posting omits the verb;
(b) with no term plan, a sentence naming a tool, name or figure the candidate's evidence does not contain is removed by plain code;
(c) "N years of <activity>" is checked against the dates of that activity, not the earliest year anywhere in the profile.

Synthetic profiles only. The drafting call and the planner are mocked; no provider is called.

Run from the backend folder:  python -m unittest tests.test_phase_e_qualification -v
"""
import copy
import unittest
from unittest import mock

from career import job_match, resume_quality, term_pipeline
from career.job_match import JobMatchError
from career.term_pipeline import term_in_text

PROFILE = (
    "EXPERIENCE:\n"
    "- Retail Associate at Example Company (2010–2020)\n"
    "  - Assisted customers with purchases.\n"
    "\n"
    "- Operations Associate at Fictional Company (2025–present)\n"
    "  - Discussed file transfer systems with clients.\n"
    "  - Observed software engineering.\n"
    "  - Supported data review.\n"
    "\n"
    "SKILLS:\n"
    "- Data review\n"
)


def term(name):
    return {"term": name, "support": "none", "kind": "skill", "importance": "required", "evidence": ""}


def build(summary="", bullets=(), skills=(), profile=PROFILE, plan=None):
    """The real build_checked_resume. The drafting call is fixed. With `plan` the saved plan is reused; without one the planner fails,
    which is the no-plan path."""
    draft = {"name": "Fictional Candidate", "contact": "", "headline": "", "summary": summary, "skills": list(skills),
             "experience": [{"title": "Operations Associate", "subtitle": "Fictional Company", "bullets": list(bullets)}],
             "education": []}
    with mock.patch.object(job_match, "build_tailored_resume", side_effect=lambda *a, **k: {"resume_data": copy.deepcopy(draft)}), \
         mock.patch.object(job_match, "_call_with_retry", side_effect=JobMatchError("synthetic unavailable provider")), \
         mock.patch.object(term_pipeline, "plan_terms", side_effect=JobMatchError("synthetic planning failure")):
        out = term_pipeline.build_checked_resume(profile, "Job Title: Analyst\nRequirements.", [], "Fictional Candidate", "", saved_terms=plan)
    return out["resume_data"]


def text_of(resume):
    return " ".join([resume["summary"], resume["headline"], *resume["skills"], *[b for j in resume["experience"] for b in j["bullets"]]])


def problems(summary, profile=PROFILE):
    res = {"summary": summary, "headline": "", "experience": []}
    return [i["problem"] for i in resume_quality.find_issues(res, profile, [], term_in_text, "", today_year=2026)]


def bullet_resume(text):
    return {"summary": "", "experience": [{"title": "Role", "bullets": [text]}]}


class VerbEscalation(unittest.TestCase):
    """(a) control: the evidence says 'Discussed file transfer'; the posting omits the verb; 'Configured' must not reach the resume."""

    def test_discussed_work_is_not_escalated_to_configured_when_the_posting_omits_the_verb(self):
        out = build(bullets=["Configured file transfer systems with clients."], plan=[term("Client connectivity")])
        self.assertNotIn("configured", text_of(out).lower())

    def test_the_verb_check_flags_configured_over_discussed_observed_or_trained_work(self):
        for evidence in ("- Role at X (2020 - 2024)\n  - Discussed file transfer systems with clients.",
                         "- Role at X (2020 - 2024)\n  - Observed file transfer systems with clients.",
                         "- Role at X (2020 - 2024)\n  - Trained on file transfer systems with clients."):
            with self.subTest(evidence=evidence):
                self.assertTrue(resume_quality.verb_upgrades(bullet_resume("Configured file transfer systems with clients."), evidence))

    def test_actual_configuration_in_the_evidence_is_kept_as_written(self):
        evidence = "- Role at X (2020 - 2024)\n  - Configured file transfer systems for clients."
        self.assertEqual(resume_quality.verb_upgrades(bullet_resume("Configured file transfer systems with clients."), evidence), [])
        profile = PROFILE.replace("Discussed file transfer systems with clients.", "Configured file transfer systems for clients.")
        out = build(bullets=["Configured file transfer systems with clients."], profile=profile, plan=[term("File transfer")])
        self.assertIn("Configured file transfer systems with clients.", out["experience"][0]["bullets"])


class NoTermPlan(unittest.TestCase):
    """(b) control: the planner fails. An unsupported claim is removed by plain code; a supported claim is kept."""

    def test_planning_failure_removes_a_summary_claim_the_evidence_does_not_contain(self):
        out = build(summary="Experienced in Python.")
        self.assertNotIn("python", text_of(out).lower())

    def test_planning_failure_keeps_a_supported_claim(self):
        out = build(summary="Experienced in data review.")
        self.assertIn("Experienced in data review.", out["summary"])

    def test_an_unanswered_topic_is_not_treated_as_a_no(self):
        out = build(bullets=["Discussed file transfer systems with clients."])
        self.assertIn("Discussed file transfer systems with clients.", out["experience"][0]["bullets"])


class TenureByActivity(unittest.TestCase):
    """(c) control: the 2010 retail role is the earliest year, but 'software engineering' is dated 2025 only."""

    def test_years_of_an_activity_are_counted_from_its_own_dates(self):
        found = problems("Offers 10 years of software engineering.")
        self.assertTrue(any('"10"' in p for p in found), found)

    def test_the_same_claim_is_allowed_when_the_activity_is_dated_long_enough(self):
        profile = "EXPERIENCE:\n- Software Engineer at Example Co (2015 - 2025)\n  - Built software engineering services for clients.\n"
        self.assertEqual(problems("Offers 10 years of software engineering.", profile), [])

    def test_general_years_of_experience_still_use_the_profile_span(self):
        self.assertEqual(problems("Operations leader with 16 years of experience."), [])  # 2026 - 2010 = 16
        self.assertTrue(any('"17"' in p for p in problems("Operations leader with 17 years of experience.")))

    def test_an_activity_with_no_dated_evidence_gets_no_years(self):
        self.assertTrue(any('"5"' in p for p in problems("Offers 5 years of data review.")))

    def test_the_planned_path_does_not_ship_the_unrelated_tenure(self):
        out = build(summary="Offers 10 years of software engineering.", plan=[term("Software engineering")])
        self.assertNotIn("10 years", text_of(out))


class PositiveControls(unittest.TestCase):
    """Supported claims must still reach the resume: the harness's supported-positive and skills-list controls."""

    def test_a_supported_bullet_and_skill_survive_the_planned_path(self):
        plan = [{"term": "Data review", "support": "literal", "importance": "required", "evidence": "Data review", "kind": "skill"}]
        out = build(bullets=["Supported data review."], skills=["Data review"], plan=plan)
        self.assertIn("Supported data review.", out["experience"][0]["bullets"])
        self.assertIn("Data review", out["skills"])


if __name__ == "__main__":
    unittest.main()
