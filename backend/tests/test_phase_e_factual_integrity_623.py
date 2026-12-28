"""Phase E factual integrity, closure round (#623).

Covers the four Codex P2 findings on the #622 candidate (denial across coordinated objects, credential words in
denial scope, passive received training, each subsequent tenure figure), Data's eight new boundary controls and the
correct controls that must stay correct, the rules those controls require (a credential the candidate
holds in the same clause, currentness, a requirement restated, and coordinated objects that inherit a denial), and the acknowledged skill
residual in sanitize_skills (a named tool such as PostgreSQL is not traced by PostGIS).

Synthetic profiles, facts and statements only. No provider, network or database is used. Job Fit is plain code.

Run from the backend folder:  python -m unittest tests.test_phase_e_factual_integrity_623 -v
"""
import datetime
import unittest

from career import job_fit, resume_quality, term_pipeline
from career.term_pipeline import term_in_text

THIS_YEAR = datetime.date.today().year


def gap(requirement, importance="required"):
    return {"requirement": requirement, "importance": importance, "status": "missing", "explanation": "x", "how_to_close": ""}


def closed_by(facts, requirement, importance="required"):
    """How many gaps the confirmed facts close (the same call the /job-fit endpoint makes)."""
    report = {"requirements_met": [], "required_qualification_gaps": [gap(requirement, importance)]}
    return job_fit.compute_job_fit(report, facts)["closed_by_interview"]


def fact(category, statement):
    return {"category": category, "bullet_text": statement}


class CodexP2CoordinatedObjects(unittest.TestCase):
    """Codex P2 finding: a denial, an observation or an interest reaches the coordinated objects after "and"."""

    def test_never_used_python_and_sql_does_not_close_sql(self):
        self.assertEqual(closed_by([fact("SQL", "Never used Python and SQL.")], "SQL"), 0)

    def test_observed_python_and_sql_does_not_close_sql(self):
        self.assertEqual(closed_by([fact("SQL", "Observed Python and SQL.")], "SQL"), 0)

    def test_interested_in_python_and_sql_does_not_close_sql(self):
        self.assertEqual(closed_by([fact("SQL", "Interested in Python and SQL.")], "SQL"), 0)

    def test_an_independent_positive_clause_after_a_denial_still_closes(self):
        self.assertEqual(closed_by([fact("SQL", "Never used Python. Wrote SQL queries for monthly reports.")], "SQL"), 1)

    def test_coordinated_positive_use_still_closes_each_object(self):
        self.assertEqual(closed_by([fact("SQL", "Used Python and SQL for monthly reports.")], "SQL"), 1)
        self.assertEqual(closed_by([fact("Python", "Used Python and SQL for monthly reports.")], "Python"), 1)

    def test_a_new_predicate_after_and_is_not_denied_by_the_clause_before_it(self):
        self.assertEqual(closed_by([fact("SQL", "Never used Python and wrote SQL queries.")], "SQL"), 1)


class CodexP2CredentialDenial(unittest.TestCase):
    """Codex P2 finding: a denied credential ("without a certification") is not positive evidence of the credential."""

    def test_a_denied_credential_does_not_close_a_forklift_certification_gap(self):
        self.assertEqual(closed_by([fact("Forklift certification", "Used a forklift without a certification.")], "Forklift certification"), 0)

    def test_a_held_credential_in_a_later_clause_still_closes(self):
        self.assertEqual(closed_by([fact("Forklift certification", "Operated a forklift and holds a forklift certification.")],
                                   "Forklift certification"), 1)


class CodexP2PassiveTraining(unittest.TestCase):
    """Codex P2 finding: training the candidate received is not training the candidate delivered."""

    def test_training_received_from_colleagues_does_not_close_python_programming(self):
        self.assertEqual(closed_by([fact("Python programming", "Was trained by colleagues in Python programming.")], "Python programming"), 0)

    def test_training_delivered_to_colleagues_still_closes_python_programming(self):
        self.assertEqual(closed_by([fact("Python programming", "Trained colleagues in Python programming.")], "Python programming"), 1)


class CodexP2TenureClaims(unittest.TestCase):
    """Codex P2 finding: each subsequent figure is parsed and checked against its own activity, even when a figure repeats."""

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

    def test_an_inflated_second_claim_is_flagged(self):
        self.assertTrue(any('"15"' in p for p in self.problems("Offers 16 years of customer service and 15 years of data review.")))

    def test_a_repeated_figure_for_the_second_activity_is_flagged(self):
        self.assertTrue(any('"16"' in p for p in self.problems("Offers 16 years of customer service and 16 years of data review.")))

    def test_an_accurate_second_claim_still_passes(self):
        self.assertEqual(self.problems("Offers 16 years of customer service and 1 year of data review."), [])

    def test_the_first_claim_is_still_checked_when_a_second_claim_follows(self):
        self.assertTrue(any('"16"' in p for p in self.problems("Offers 16 years of data review and 1 year of customer service.")))


class DataBoundaryControls(unittest.TestCase):
    """Data's eight new boundary controls (false A) and the controls that must stay correct.
    Each row: name, requirement, statement, closes (1 means the gap is closed)."""

    CONTROLS = [
        ("1 paperwork about a certification is not holding one", "Forklift certification", "Processing forklift certification paperwork.", 0),
        ("2 a supervisor's certification is not the candidate's", "Forklift certification", "A supervisor holds a forklift certification.", 0),
        ("3 an expired certification is not current", "Forklift certification", "Own expired forklift certification.", 0),
        ("4 a requirement restated is not evidence", "Python programming", "Merely saying Python programming is required.", 0),
        ("5 Python for data entry is not Python programming, and Java code is not Python", "Python programming",
         "Used Python for data entry and wrote Java code.", 0),
        ("6 a supervisor's Python programming is not the candidate's", "Python programming", "A supervisor completed Python programming.", 0),
        ("7 training received from colleagues is not training delivered", "Python programming",
         "Was trained by colleagues in Python programming.", 0),
        ("false D: developed Python applications is Python programming", "Python programming", "Developed Python applications.", 1),
        ("correct: explicit Python denial with Java code", "Python programming", "Never used Python; wrote Java code.", 0),
        ("correct: never used Python, supervisor did the Python work", "Python programming",
         "Never used Python. A supervisor did the Python programming.", 0),
        ("correct: not required", "Python programming", "Python programming is not required.", 0),
        ("correct: C is not C++", "C", "Developed C++ services.", 0),
        ("correct: R is not R&D", "R", "Led R&D projects.", 0),
        ("correct: wrote Python code", "Python programming", "Wrote Python code.", 1),
        ("correct: certified forklift operator", "Forklift certification", "Certified forklift operator.", 1),
        ("correct: performed spreadsheet analysis", "Spreadsheet analysis", "Performed spreadsheet analysis.", 1),
    ]

    def test_each_control(self):
        for name, requirement, statement, want in self.CONTROLS:
            with self.subTest(name=name):
                self.assertEqual(closed_by([fact(requirement, statement)], requirement), want, statement)


class ClauseBindingAndGuards(unittest.TestCase):
    """The rules the controls depend on, and the boundaries they must not break."""

    def test_two_clauses_do_not_add_up_to_one_requirement(self):
        self.assertEqual(closed_by([fact("Python programming", "Used Python. Wrote scripts.")], "Python programming"), 0)

    def test_a_requirement_restated_in_a_clause_is_not_evidence(self):
        self.assertEqual(closed_by([fact("Python programming", "Python programming is required.")], "Python programming"), 0)

    def test_an_expired_credential_is_not_current_even_with_a_hold_word(self):
        self.assertEqual(closed_by([fact("Forklift certification", "Held a forklift certification that expired last year.")],
                                   "Forklift certification"), 0)

    def test_python_for_online_applications_is_not_programming(self):
        self.assertEqual(closed_by([fact("Python programming", "Used Python for online applications.")], "Python programming"), 0)

    def test_python_applications_the_candidate_built_are_programming(self):
        self.assertEqual(closed_by([fact("Python programming", "Built Python applications for reporting.")], "Python programming"), 1)

    def test_a_credential_requirement_needs_a_holding_claim_in_the_same_clause(self):
        self.assertEqual(closed_by([fact("Forklift certification", "Filed forklift certification paperwork for the crew.")],
                                   "Forklift certification"), 0)
        self.assertEqual(closed_by([fact("Forklift certification", "Holds a current forklift certification.")], "Forklift certification"), 1)


class SkillTraceNamedTools(unittest.TestCase):
    """(#623) sanitize_skills: a named tool is traced only by that tool. The deliberate related-word trace is unchanged."""

    def kept(self, skill, evidence):
        out, removed = term_pipeline.sanitize_skills({"skills": [skill]}, [], evidence)
        return skill not in removed

    def test_postgresql_is_not_traced_by_postgis_evidence(self):
        self.assertFalse(self.kept("PostgreSQL", "Maintained PostGIS mapping layers for the county."))

    def test_postgresql_is_traced_by_postgresql_evidence(self):
        self.assertTrue(self.kept("PostgreSQL", "Maintained PostgreSQL databases for the county."))

    def test_postgis_is_traced_by_postgis_evidence(self):
        self.assertTrue(self.kept("PostGIS", "Maintained PostGIS mapping layers for the county."))

    def test_a_related_word_trace_is_unchanged(self):
        self.assertTrue(self.kept("Conflict resolution", "Resolved conflicts between shift leads."))
        self.assertTrue(self.kept("Cash Handling", "Handled cash payments."))


if __name__ == "__main__":
    unittest.main()
