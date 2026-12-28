"""Phase E factual integrity, round three (#622).

Covers the four Codex P2 findings on the #621 candidate (PostGIS and PostgreSQL, C++/C#/R subjects,
negation scope, training delivered versus observed), Data's five residual Job Fit controls and the eight-control
replay of the #621 Job Fit path, and the combined specialized tenure rule (each named activity is verified on its own dates).

Synthetic profiles and facts only. The drafting, planning and readability calls are mocked; no provider is called. Job Fit is plain code.

Run from the backend folder:  python -m unittest tests.test_phase_e_factual_integrity_622 -v
"""
import copy
import datetime
import unittest
from unittest import mock

from career import job_fit, job_match, resume_quality, term_pipeline
from career.term_pipeline import term_in_text
from career.job_match import JobMatchError

THIS_YEAR = datetime.date.today().year


def build_with(profile, headline="", summary="", bullets=()):
    """The real build_checked_resume on the no-plan path (term plan and provider unavailable), for the given synthetic profile."""
    draft = {"name": "Fictional Candidate", "contact": "", "headline": headline, "summary": summary, "skills": [],
             "experience": [{"title": "Data Reviewer", "subtitle": "Fictional Analytics", "bullets": list(bullets)}], "education": []}
    with mock.patch.object(job_match, "build_tailored_resume", side_effect=lambda *a, **k: {"resume_data": copy.deepcopy(draft)}), \
         mock.patch.object(job_match, "_call_with_retry", side_effect=JobMatchError("synthetic unavailable provider")), \
         mock.patch.object(term_pipeline, "plan_terms", side_effect=JobMatchError("synthetic planning failure")):
        out = term_pipeline.build_checked_resume(profile, "Job Title: Analyst\nRequirements.", [], "Fictional Candidate", "", saved_terms=None)
    return out["resume_data"]


def gap(requirement, importance="required"):
    return {"requirement": requirement, "importance": importance, "status": "missing", "explanation": "x", "how_to_close": ""}


def closed_by(facts, requirement, importance="required"):
    """How many gaps the confirmed facts close (the same call the /job-fit endpoint makes)."""
    report = {"requirements_met": [], "required_qualification_gaps": [gap(requirement, importance)]}
    return job_fit.compute_job_fit(report, facts)["closed_by_interview"]


def fact(category, statement):
    return {"category": category, "bullet_text": statement}


class CodexFindingsOnJobFit(unittest.TestCase):
    """Codex P2 findings (C++, C#, R subjects; negation scope; training delivered versus observed)."""

    def test_finding_2_a_c_plus_plus_subject_closes_its_requirement(self):
        self.assertEqual(closed_by([fact("C++", "Developed C++ services.")], "C++"), 1)

    def test_finding_2_a_c_sharp_subject_closes_its_requirement(self):
        self.assertEqual(closed_by([fact("C#", "Developed C# services for clients.")], "C#"), 1)

    def test_finding_2_an_r_subject_closes_its_requirement(self):
        self.assertEqual(closed_by([fact("R", "Built statistical models in R.")], "R"), 1)

    def test_finding_2_c_plus_plus_evidence_does_not_close_a_plain_c_requirement(self):
        self.assertEqual(closed_by([fact("C++", "Developed C++ services.")], "C"), 0)

    def test_finding_2_sql_positive_still_closes(self):
        self.assertEqual(closed_by([fact("SQL", "Wrote SQL queries for monthly reports.")], "SQL"), 1)

    def test_finding_3_a_negation_about_errors_does_not_deny_catalog_software(self):
        self.assertEqual(closed_by([fact("Catalog software proficiency", "Used catalog software to reconcile records without errors.")],
                                   "Catalog software proficiency"), 1)

    def test_finding_3_python_scripts_without_errors_close_python_programming(self):
        self.assertEqual(closed_by([fact("Python programming", "Completed Python scripts in production without errors.")],
                                   "Python programming"), 1)

    def test_finding_3_an_explicit_denial_of_the_requirement_stays_open(self):
        self.assertEqual(closed_by([fact("Catalog software proficiency", "I have never used catalog software.")],
                                   "Catalog software proficiency"), 0)

    def test_finding_3_a_denial_clause_does_not_erase_a_positive_clause(self):
        self.assertEqual(closed_by([fact("Python programming", "Never used Python for reporting; built Python scripts for reconciliation.")],
                                   "Python programming"), 1)

    def test_finding_3_a_denial_clause_alone_does_not_close(self):
        self.assertEqual(closed_by([fact("Python programming", "Never used Python.")], "Python programming"), 0)

    def test_finding_4_training_colleagues_in_python_programming_closes_it(self):
        self.assertEqual(closed_by([fact("Python programming", "Trained colleagues in Python programming.")], "Python programming"), 1)

    def test_finding_4_training_colleagues_and_weekly_analysis_closes_spreadsheet_analysis(self):
        facts = [fact("Spreadsheet analysis", "Trained colleagues in spreadsheet analysis and performed weekly analysis.")]
        self.assertEqual(closed_by(facts, "Spreadsheet analysis"), 1)

    def test_finding_4_observed_python_programming_stays_open(self):
        self.assertEqual(closed_by([fact("Python programming", "Observed Python programming daily.")], "Python programming"), 0)

    def test_finding_4_an_introductory_python_course_stays_open(self):
        self.assertEqual(closed_by([fact("Python programming", "Completed an introductory Python programming course.")],
                                   "Python programming"), 0)

    def test_finding_4_being_trained_in_python_without_delivering_it_stays_open(self):
        self.assertEqual(closed_by([fact("Python programming", "Was trained in Python through an introductory course.")],
                                   "Python programming"), 0)


class DenialScopeAndPendingWording(unittest.TestCase):
    """#622 probes of the clause rule: a verbal negation before the subject denies it, a colon does not hide a denial, a pending plan is not
    evidence, and a positive clause beside a negated one still counts."""

    def test_a_verbal_negation_after_the_subject_denies_it(self):
        self.assertEqual(closed_by([fact("Catalog software proficiency", "Catalog software was not used.")], "Catalog software proficiency"), 0)

    def test_a_colon_does_not_hide_a_denial(self):
        self.assertEqual(closed_by([fact("Catalog software proficiency", "Catalog software: not used.")], "Catalog software proficiency"), 0)

    def test_a_pending_certification_is_not_evidence(self):
        self.assertEqual(closed_by([fact("Forklift certification", "Forklift certification in progress.")], "Forklift certification"), 0)

    def test_a_positive_clause_beside_a_negated_clause_still_closes(self):
        self.assertEqual(closed_by([fact("Python", "Python was used daily, not on weekends.")], "Python"), 1)

    def test_one_specific_word_does_not_close_a_two_word_service_requirement(self):
        self.assertEqual(closed_by([fact("Customer service", "Handled customer complaints.")], "Customer service"), 0)

    def test_the_two_word_service_requirement_closes_with_both_words(self):
        self.assertEqual(closed_by([fact("Customer service", "Resolved customer service requests.")], "Customer service"), 1)

    def test_r_and_d_is_not_the_language_r(self):
        self.assertEqual(closed_by([fact("R", "Led R&D projects for clients.")], "R"), 0)


class DataResidualsAndReplay(unittest.TestCase):
    """Data's five residual Job Fit controls and the eight-control replay, reworded here as synthetic
    facts. Each row: requirement, category, statement, closes (1 means the gap is closed)."""

    RESIDUALS = [
        ("R1 forklift operation is not certification", "Forklift certification", "Operated a forklift every day.", 0),
        ("R1 the certification itself closes it", "Forklift certification", "Holds a forklift certification.", 1),
        ("R1 a certified operator closes it", "Forklift certification", "Certified forklift operator.", 1),
        ("R2 interest is not experience", "Python programming", "Interested in Python programming.", 0),
        ("R3 another team's payments are not our processing", "Payroll processing",
         "Managed payroll records, while another team processed payments.", 0),
        ("R3 our own payroll processing closes it", "Payroll processing", "Processed payroll payments each cycle.", 1),
        ("R4 completed Python scripts closes Python programming", "Python programming",
         "Completed Python scripts in production without errors.", 1),
        ("R5 trained colleagues and weekly analysis close spreadsheet analysis", "Spreadsheet analysis",
         "Trained colleagues in spreadsheet analysis and performed weekly analysis.", 1),
    ]

    REPLAY = [
        ("C++ positive", "C++", "Developed C++ services.", 1),
        ("C# positive", "C#", "Developed C# services.", 1),
        ("R positive", "R", "Built statistical models in R.", 1),
        ("catalog software without errors positive", "Catalog software proficiency",
         "Used catalog software to reconcile records without errors.", 1),
        ("Python training positive", "Python programming", "Trained colleagues in Python programming.", 1),
        ("SQL positive", "SQL", "Wrote SQL queries for monthly reports.", 1),
        ("observed Python negative", "Python programming", "Observed Python programming.", 0),
        ("explicit never used Python negative", "Python programming", "Never used Python.", 0),
    ]

    def test_residual_controls(self):
        for name, requirement, statement, want in self.RESIDUALS:
            with self.subTest(name=name):
                self.assertEqual(closed_by([fact(requirement, statement)], requirement), want, statement)

    def test_eight_control_replay(self):
        for name, requirement, statement, want in self.REPLAY:
            with self.subTest(name=name):
                self.assertEqual(closed_by([fact(requirement, statement)], requirement), want, statement)

    def test_the_grade_formula_is_unchanged(self):
        report = {"requirements_met": [{"requirement": "a", "importance": "required"}],
                  "required_qualification_gaps": [gap("Catalog software proficiency")]}
        fit = job_fit.compute_job_fit(report, [fact("Catalog software proficiency", "Used catalog software.")])
        self.assertEqual((fit["pct"], fit["letter"]), (100, "A"))


PROFILE_WITH_POSTGIS = (
    "EXPERIENCE:\n"
    f"- Data Analyst at Fictional Mapping ({THIS_YEAR - 6} - present)\n"
    "  - Mapped sites with PostGIS and reported results.\n"
    "\n"
    "SKILLS:\n"
    "- PostGIS\n"
    "- Data review\n"
)

PROFILE_WITH_POSTGRESQL = PROFILE_WITH_POSTGIS.replace("PostGIS", "PostgreSQL")


class HeadlineToolIdentity(unittest.TestCase):
    """Codex P2 finding: a PostGIS profile must not substantiate a PostgreSQL headline (five-letter prefixes were compared)."""

    def test_postgis_does_not_substantiate_a_postgresql_headline_phrase(self):
        self.assertEqual(resume_quality.headline_name_issues("Data Review PostgreSQL", PROFILE_WITH_POSTGIS), ["PostgreSQL"])

    def test_a_postgis_headline_phrase_is_supported_by_a_postgis_profile(self):
        self.assertEqual(resume_quality.headline_name_issues("PostGIS Specialist", PROFILE_WITH_POSTGIS), ["Specialist"])

    def test_a_postgresql_headline_phrase_is_supported_by_a_postgresql_profile(self):
        self.assertEqual(resume_quality.headline_name_issues("Data Review PostgreSQL", PROFILE_WITH_POSTGRESQL), [])

    def test_a_c_plus_plus_headline_is_not_supported_by_a_plain_c_profile(self):
        self.assertEqual(resume_quality.headline_name_issues("C++", "Wrote C services for clients."), ["C++"])

    def test_a_c_plus_plus_headline_is_supported_by_a_c_plus_plus_profile(self):
        self.assertEqual(resume_quality.headline_name_issues("C++", "Wrote C++ services for clients."), [])

    def test_an_agent_noun_headline_is_supported_by_its_verb_in_the_profile(self):
        self.assertEqual(resume_quality.headline_name_issues("Data Reviewer", "Performed data review of records."), [])

    def test_end_to_end_the_postgresql_headline_is_struck_for_a_postgis_profile(self):
        headline = build_with(PROFILE_WITH_POSTGIS, headline="Data Review PostgreSQL")["headline"]
        self.assertNotIn("PostgreSQL", headline)

    def test_end_to_end_the_postgis_headline_is_kept_for_a_postgis_profile(self):
        headline = build_with(PROFILE_WITH_POSTGIS, headline="Data Review PostGIS")["headline"]
        self.assertEqual(headline, "Data Review PostGIS")

    def test_a_skill_claim_about_postgresql_is_not_substantiated_by_postgis(self):
        self.assertEqual(resume_quality.skill_claim_issues("Experienced in PostgreSQL.", PROFILE_WITH_POSTGIS), ["PostgreSQL"])


class CombinedTenureIsCheckedPerActivity(unittest.TestCase):
    """A figure over a combined phrase ("customer service and data review") must be supported by each named activity on its own dates.
    Data's #621 residual 3 and the #622 combined-duration scope."""

    PROFILE_TEXT = (
        "EXPERIENCE:\n"
        f"- Customer Service Representative at Example Retail ({THIS_YEAR - 16} - 2025)\n"
        "  - Resolved customer service requests.\n"
        "\n"
        "- Data Reviewer at Fictional Analytics (2025 - present)\n"
        "  - Performed data review of records.\n"
        "\n"
        "SKILLS:\n"
        "- Data review\n"
        "- Customer service\n"
    )

    def problems(self, summary):
        res = {"summary": summary, "headline": "", "experience": []}
        return [i["problem"] for i in resume_quality.find_issues(res, self.PROFILE_TEXT, [], term_in_text, "", today_year=THIS_YEAR)]

    def test_a_combined_figure_is_flagged_when_one_named_activity_is_too_recent(self):
        self.assertTrue(any('"16"' in p for p in self.problems("Offers 16 years of customer service and data review.")))

    def test_separate_accurate_claims_for_each_activity_pass(self):
        self.assertEqual(self.problems("Offers 16 years of customer service and 1 year of data review."), [])

    def test_a_single_activity_figure_within_its_own_dates_still_passes(self):
        self.assertEqual(self.problems("Offers 16 years of customer service."), [])

    def test_experience_in_a_combined_activity_is_checked_per_activity(self):
        self.assertTrue(any('"16"' in p for p in self.problems("Brings 16 years of experience in customer service and data review.")))

    def test_a_general_career_figure_still_uses_the_profile_span(self):
        self.assertEqual(self.problems("Brings 16 years of experience."), [])


if __name__ == "__main__":
    unittest.main()
