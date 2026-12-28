"""Phase E factual integrity, round #624 (consolidating the #623 candidate).

Covers the three native Codex P2 findings on the #623 candidate (exact-name trace keys must exclude filler words,
coordinated objects of one predicate must close a combined requirement, the candidate's own role noun is not a
third-party subject) and the Data bounded replay on that candidate: a supervisor's credential, an application only, a
valid credential that expires next year, a historical credential, future training, and a colleague's code must not close or must close
as the replay requires. The controls that must stay green are included.

Synthetic profiles, facts and statements only. No provider, network or database is used. Job Fit and skill tracing are plain code.

Run from the backend folder:  python -m unittest tests.test_phase_e_factual_integrity_624 -v
"""
import unittest

from career import job_fit, term_pipeline


def gap(requirement, importance="required"):
    return {"requirement": requirement, "importance": importance, "status": "missing", "explanation": "x", "how_to_close": ""}


def closed_by(facts, requirement, importance="required"):
    """How many gaps the confirmed facts close (the same call the /job-fit endpoint makes)."""
    report = {"requirements_met": [], "required_qualification_gaps": [gap(requirement, importance)]}
    return job_fit.compute_job_fit(report, facts)["closed_by_interview"]


def fact(category, statement):
    return {"category": category, "bullet_text": statement}


def kept_skill(skill, evidence):
    """True when the skill survives the last plain-code pass over SKILLS."""
    resume, removed = term_pipeline.sanitize_skills({"skills": [skill]}, [], evidence)
    return skill not in removed


class CodexP2TraceFiller(unittest.TestCase):
    """Codex P2 finding: a filler word such as "of" must not trace an unsupported skill."""

    def test_knowledge_of_kubernetes_is_not_traced_by_a_shared_of(self):
        self.assertFalse(kept_skill("Knowledge of Kubernetes", "Resolved complaints of unhappy customers."))

    def test_a_skill_traced_by_a_real_shared_word_is_kept(self):
        self.assertTrue(kept_skill("Complaint resolution", "Resolved complaints of unhappy customers."))

    def test_a_one_letter_language_is_still_traced_by_its_letter(self):
        self.assertTrue(kept_skill("C programming", "Wrote C code for embedded devices."))


class CodexP2CoordinatedCoverage(unittest.TestCase):
    """Codex P2 finding: coordinated objects of one affirmative predicate close a combined requirement; independent predicates and
    denials do not."""

    def test_coordinated_objects_of_one_predicate_close_the_combined_requirement(self):
        self.assertEqual(closed_by([fact("Health and safety", "Performed health and safety inspections.")], "Health and safety"), 1)

    def test_independent_predicates_do_not_combine_into_one_requirement(self):
        self.assertEqual(
            closed_by([fact("Health and safety", "Performed health inspections and wrote safety reports.")], "Health and safety"), 0)

    def test_a_denial_carries_to_coordinated_objects_of_the_requirement(self):
        self.assertEqual(closed_by([fact("Health and safety", "Never performed health and safety inspections.")], "Health and safety"), 0)

    def test_an_observation_carries_to_coordinated_objects(self):
        self.assertEqual(closed_by([fact("Health and safety", "Observed health and safety inspections.")], "Health and safety"), 0)


class CodexP2RoleNoun(unittest.TestCase):
    """Codex P2 finding: the candidate's own role noun does not make a clause about someone else."""

    def test_holds_a_credential_as_a_supervisor_closes_the_credential_gap(self):
        self.assertEqual(
            closed_by([fact("Forklift certification", "Holds forklift certification as a warehouse supervisor.")], "Forklift certification"), 1)

    def test_worked_as_a_manager_doing_python_programming_closes_the_gap(self):
        self.assertEqual(closed_by([fact("Python programming", "Worked as a manager doing Python programming.")], "Python programming"), 1)


class DataReplayBounded(unittest.TestCase):
    """Data's bounded replay, restated as fictional facts. Each expectation is the replay's required outcome."""

    def test_a_supervisor_holds_the_certification_does_not_close_the_gap(self):
        self.assertEqual(closed_by([fact("Forklift certification", "My supervisor holds a forklift certification.")], "Forklift certification"), 0)

    def test_a_supervisor_completed_python_programming_does_not_close_the_gap(self):
        self.assertEqual(closed_by([fact("Python programming", "A supervisor completed Python programming.")], "Python programming"), 0)

    def test_an_application_for_a_credential_does_not_close_the_gap(self):
        self.assertEqual(
            closed_by([fact("Forklift certification", "Completed the forklift certification application.")], "Forklift certification"), 0)

    def test_a_valid_credential_expiring_next_year_closes_the_gap(self):
        self.assertEqual(
            closed_by([fact("Forklift certification", "Hold a forklift certification that expires next year.")], "Forklift certification"), 1)

    def test_a_historical_credential_does_not_close_a_current_gap(self):
        self.assertEqual(closed_by([fact("Forklift certification", "Had a forklift certification in 2010.")], "Forklift certification"), 0)

    def test_future_training_does_not_close_the_gap(self):
        self.assertEqual(closed_by([fact("Python programming", "I will complete Python programming next year.")], "Python programming"), 0)

    def test_a_colleagues_code_does_not_close_the_gap(self):
        self.assertEqual(closed_by([fact("Python programming", "My colleague wrote Python code for me.")], "Python programming"), 0)

    def test_an_independent_predicate_after_and_still_does_not_combine(self):
        self.assertEqual(closed_by([fact("Python programming", "Used Python for data entry and wrote Java code.")], "Python programming"), 0)

    def test_a_denied_coordinated_object_stays_open(self):
        self.assertEqual(closed_by([fact("SQL", "Used Python without errors and SQL.")], "SQL"), 0)


class ControlsThatMustStayGreen(unittest.TestCase):
    """Positive and negative controls from earlier rounds. These pass on the #623 candidate and must still pass after the fix."""

    def test_a_held_credential_closes(self):
        self.assertEqual(closed_by([fact("Forklift certification", "Holds a forklift certification.")], "Forklift certification"), 1)

    def test_a_valid_held_credential_closes(self):
        self.assertEqual(closed_by([fact("Forklift certification", "Hold a valid forklift certification.")], "Forklift certification"), 1)

    def test_a_certified_operator_closes(self):
        self.assertEqual(closed_by([fact("Forklift certification", "Certified forklift operator.")], "Forklift certification"), 1)

    def test_an_expired_credential_does_not_close(self):
        self.assertEqual(closed_by([fact("Forklift certification", "Holds an expired forklift certification.")], "Forklift certification"), 0)

    def test_python_applications_the_candidate_built_close_python_programming(self):
        self.assertEqual(closed_by([fact("Python programming", "Developed Python applications.")], "Python programming"), 1)

    def test_python_applications_built_in_a_past_year_still_close(self):
        self.assertEqual(closed_by([fact("Python programming", "Developed Python applications in 2019.")], "Python programming"), 1)

    def test_training_delivered_to_colleagues_closes_python_programming(self):
        self.assertEqual(closed_by([fact("Python programming", "Trained colleagues in Python programming.")], "Python programming"), 1)

    def test_training_received_from_colleagues_does_not_close(self):
        self.assertEqual(closed_by([fact("Python programming", "Was trained by colleagues in Python programming.")], "Python programming"), 0)

    def test_a_python_use_without_errors_does_not_close_sql(self):
        self.assertEqual(closed_by([fact("SQL", "Used Python without errors and SQL.")], "SQL"), 0)

    def test_training_taught_by_colleagues_does_not_close(self):
        self.assertEqual(closed_by([fact("Python programming", "Was taught Python programming by colleagues.")], "Python programming"), 0)

    def test_being_led_by_a_manager_does_not_close(self):
        self.assertEqual(closed_by([fact("Python programming", "Was led by my manager on Python programming.")], "Python programming"), 0)

    def test_leading_colleagues_in_python_programming_still_closes(self):
        self.assertEqual(closed_by([fact("Python programming", "Led colleagues in Python programming.")], "Python programming"), 1)

    def test_a_credential_held_now_with_a_start_year_still_closes(self):
        self.assertEqual(closed_by([fact("Forklift certification", "Holds a forklift certification since 2015.")], "Forklift certification"), 1)

    def test_a_past_achievement_mentioning_goals_is_not_read_as_future(self):
        self.assertEqual(closed_by([fact("Python programming", "Exceeded goals using Python programming.")], "Python programming"), 1)


if __name__ == "__main__":
    unittest.main()
