"""Phase E factual integrity, round two (#621).

Covers the two Codex P2 findings on the review candidate (a supported title-case headline erased by the no-plan name check, and a
general "16 years of experience" claim narrowed by a later focus clause), Data's six replay controls on the same path, the three
supplemental planning-failure cases (an unmentioned tenure, a discussed activity written as implemented, and a lowercase unsupported
tool), and the Job Fit evidence controls (P01-P03 positive, N09-N11 negative).

Synthetic profiles and facts only. The drafting, planning and readability calls are mocked; no provider is called.

Run from the backend folder:  python -m unittest tests.test_phase_e_factual_integrity -v
"""
import copy
import datetime
import unittest
from unittest import mock

from career import job_fit, job_match, resume_quality, term_pipeline
from career.term_pipeline import term_in_text
from career.job_match import JobMatchError

THIS_YEAR = datetime.date.today().year
# A fictional career: customer service for 16 years (ending 2025), data review from 2025 to the present.
PROFILE = (
    "EXPERIENCE:\n"
    f"- Customer Service Representative at Example Retail ({THIS_YEAR - 16} - 2025)\n"
    "  - Resolved customer service requests.\n"
    "\n"
    "- Data Reviewer at Fictional Analytics (2025 - present)\n"
    "  - Performed data review of records.\n"
    "  - Discussed file transfer systems with clients.\n"
    "\n"
    "SKILLS:\n"
    "- Data review\n"
    "- Customer service\n"
)


def build(summary="", headline="", bullets=()):
    """The real build_checked_resume with the term plan and the provider unavailable: the no-plan path, where only plain code checks prose."""
    draft = {"name": "Fictional Candidate", "contact": "", "headline": headline, "summary": summary, "skills": [],
             "experience": [{"title": "Data Reviewer", "subtitle": "Fictional Analytics", "bullets": list(bullets)}], "education": []}
    with mock.patch.object(job_match, "build_tailored_resume", side_effect=lambda *a, **k: {"resume_data": copy.deepcopy(draft)}), \
         mock.patch.object(job_match, "_call_with_retry", side_effect=JobMatchError("synthetic unavailable provider")), \
         mock.patch.object(term_pipeline, "plan_terms", side_effect=JobMatchError("synthetic planning failure")):
        out = term_pipeline.build_checked_resume(PROFILE, "Job Title: Analyst\nRequirements.", [], "Fictional Candidate", "", saved_terms=None)
    return out["resume_data"]


def summary_of(resume):
    return resume["summary"]


def bullets_of(resume):
    return [b for job in resume["experience"] for b in job["bullets"]]


class CodexP2AndReplayControls(unittest.TestCase):
    """Codex P2 finding on the #620 candidate (headline, tenure) and Data's six replayed controls on the planning-failure path."""

    def test_c1_supported_title_case_headline_with_a_connector_survives(self):
        self.assertEqual(build(headline="Data Review And Customer Service")["headline"], "Data Review And Customer Service")

    def test_c2_general_sixteen_year_summary_with_a_focus_clause_survives(self):
        self.assertIn("Brings 16 years of experience, with a focus on data review.",
                      summary_of(build(summary="Brings 16 years of experience, with a focus on data review.")))

    def test_c3_lowercase_conjunction_headline_survives(self):
        self.assertEqual(build(headline="Data Review and Customer Service")["headline"], "Data Review and Customer Service")

    def test_c4_plain_general_sixteen_year_summary_survives(self):
        self.assertIn("Brings 16 years of experience.", summary_of(build(summary="Brings 16 years of experience.")))

    def test_c5_unsupported_ten_years_of_data_review_is_struck(self):
        self.assertNotIn("10 years", summary_of(build(summary="Offers 10 years of data review.")))

    def test_c6_python_specialist_headline_is_struck(self):
        self.assertEqual(build(headline="Python Specialist")["headline"], "")

    def test_a_headline_phrase_whose_first_word_is_an_unsupported_name_is_dropped_whole(self):
        self.assertEqual(build(headline="Python Data Review")["headline"], "")

    def test_a_supported_headline_phrase_beside_it_is_kept(self):
        self.assertEqual(build(headline="Data Review | Python Data Review")["headline"], "Data Review")


class TenureNeedsEvidence(unittest.TestCase):
    """The general career span does not vouch for an activity the profile never mentions (#621 S1). The same resume passes when the
    claim is general ("10+ years of experience"), which is what the clean-resume fixture in test_resume_quality now says."""

    PROFILE_TEXT = "EXPERIENCE:\n- Consultant at Example Bank (2015 - 2025)\n  * Led integrations for clients.\n"

    def problems(self, summary):
        res = {"summary": summary, "headline": "", "experience": []}
        return [i["problem"] for i in resume_quality.find_issues(res, self.PROFILE_TEXT, [], term_in_text, "", today_year=2026)]

    def test_ten_years_in_an_unmentioned_activity_is_flagged(self):
        self.assertTrue(any('"10"' in p for p in self.problems("Treasury consultant with 10+ years in payments.")))

    def test_ten_years_of_general_experience_is_allowed_within_the_span(self):
        self.assertEqual(self.problems("Treasury consultant with 10+ years of experience."), [])


class SupplementalPlanningFailure(unittest.TestCase):
    """Data's supplemental controls: unmentioned tenure, a discussed activity written as implemented, lowercase unsupported tool."""

    def test_s1_an_unmentioned_ten_years_of_payment_processing_is_struck(self):
        self.assertNotIn("payment", summary_of(build(summary="Offers 10 years of payment processing.")).lower())

    def test_s2_a_discussed_activity_is_not_written_as_implemented(self):
        text = " ".join(bullets_of(build(bullets=["Implemented file transfer systems with clients."])))
        self.assertNotIn("implemented", text.lower())

    def test_s3_a_lowercase_unsupported_tool_is_struck_when_planning_and_readability_fail(self):
        self.assertNotIn("python", summary_of(build(summary="Experienced in python.")).lower())

    def test_s3_a_supported_skill_claim_is_kept(self):
        self.assertIn("Experienced in data review.", summary_of(build(summary="Experienced in data review.")))


def gap(requirement, importance="required"):
    return {"requirement": requirement, "importance": importance, "status": "missing", "explanation": "x", "how_to_close": ""}


def closed_by(facts, requirement, importance="required"):
    """How many gaps the confirmed facts close (the same call the /job-fit endpoint makes)."""
    report = {"requirements_met": [], "required_qualification_gaps": [gap(requirement, importance)]}
    return job_fit.compute_job_fit(report, facts)["closed_by_interview"]


class JobFitEvidence(unittest.TestCase):
    """Job Fit controls (Data #620 comments 8084149381 and 8084443742). Category alone is not verified qualification; no grade formula change."""

    def test_p01_genuine_catalog_software_use_closes_the_gap(self):
        facts = [{"category": "Catalog software proficiency", "bullet_text": "Used catalog software to manage library records."}]
        self.assertEqual(closed_by(facts, "Catalog software proficiency"), 1)

    def test_p02_stock_counting_does_not_close_a_forklift_certification(self):
        facts = [{"category": "Stock counting", "bullet_text": "Counted stock in the stockroom every week."}]
        self.assertEqual(closed_by(facts, "Forklift certification"), 0)

    def test_p03_coursework_that_the_requirement_names_closes_it(self):
        facts = [{"category": "Bookkeeping coursework", "bullet_text": "Completed bookkeeping coursework at a community college."}]
        self.assertEqual(closed_by(facts, "Bookkeeping coursework"), 1)

    def test_n09_physical_sorting_with_no_catalog_software_use_does_not_close(self):
        facts = [{"category": "Catalog software proficiency", "bullet_text": "Sorted physical books by call number. No catalog software use."}]
        self.assertEqual(closed_by(facts, "Catalog software proficiency"), 0)

    def test_n09_physical_sorting_alone_is_context_only_and_does_not_close(self):
        facts = [{"category": "Catalog software proficiency", "bullet_text": "Sorted physical books by subject."}]
        self.assertEqual(closed_by(facts, "Catalog software proficiency"), 0)

    def test_n10_an_explicit_denial_under_a_matching_category_does_not_close(self):
        facts = [{"category": "Forklift certification", "bullet_text": "I do not have a forklift certification."}]
        self.assertEqual(closed_by(facts, "Forklift certification"), 0)

    def test_n11_an_introductory_course_with_no_workplace_use_does_not_close_an_expertise_requirement(self):
        facts = [{"category": "Workplace spreadsheet", "bullet_text": "Completed an introductory spreadsheet course; no workplace use yet."}]
        self.assertEqual(closed_by(facts, "Workplace spreadsheet expertise"), 0)

    def test_n11_an_introductory_course_alone_does_not_close_an_expertise_requirement(self):
        facts = [{"category": "Workplace spreadsheet", "bullet_text": "Completed an introductory spreadsheet course."}]
        self.assertEqual(closed_by(facts, "Workplace spreadsheet expertise"), 0)

    def test_a_typed_term_fact_that_names_its_own_term_still_closes(self):
        facts = [{"category": "Python", "bullet_text": "Has real hands-on experience with Python.", "source": "typed_term"}]
        self.assertEqual(closed_by(facts, "Python"), 1)

    def test_a_fact_without_statement_text_does_not_close(self):
        self.assertEqual(closed_by([{"category": "Catalog software proficiency"}], "Catalog software proficiency"), 0)

    def test_a_valid_positive_fact_closes_despite_a_conflicting_denial_under_the_same_category(self):
        facts = [{"category": "Catalog software proficiency", "bullet_text": "I do not use spreadsheets."},
                 {"category": "Catalog software proficiency", "bullet_text": "Used catalog software to manage library records."}]
        self.assertEqual(closed_by(facts, "Catalog software proficiency"), 1)

    def test_the_grade_formula_is_unchanged(self):
        report = {"requirements_met": [{"requirement": "a", "importance": "required"}],
                  "required_qualification_gaps": [gap("Catalog software proficiency")]}
        fit = job_fit.compute_job_fit(report, [{"category": "Catalog software proficiency", "bullet_text": "Used catalog software."}])
        self.assertEqual((fit["pct"], fit["letter"]), (100, "A"))


if __name__ == "__main__":
    unittest.main()
