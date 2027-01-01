"""Phase E factual integrity, round #626 (bounded closure of two native review findings and two known residuals on the #625 candidate).

- Finding 5: an expiry year belongs to the credential it follows. "Earned forklift certification in 2025 followed by separate CPR expiry
  2028" must not make the forklift certification current; the same credential with its own expiry year still closes.
- Finding 6: "Trained with colleagues ... by visiting instructors" is training the candidate received, not delivery. "Trained colleagues ...
  by pairing with new employees" stays delivery (the #625 control).
- Residual A: "Used either Python or SQL" shows neither alternative. An "or" alternative closes no requirement from the bullet text.
- Residual B: an explicit expiry year that has passed controls over present-tense wording: "Holds a forklift certification expiring 2025"
  is not current without a renewal on record.

Each fix is bounded to these cases. The #625 and earlier controls must stay as they were.

Synthetic profiles, facts and statements only. No provider, network or database is used. Job Fit is plain code.

Run from the backend folder:  python -m unittest tests.test_phase_e_factual_integrity_626 -v
"""
import unittest

from career import job_fit


def gap(requirement, importance="required"):
    return {"requirement": requirement, "importance": importance, "status": "missing", "explanation": "x", "how_to_close": ""}


def closed_by(facts, requirement, importance="required"):
    """How many gaps the confirmed facts close (the same call the /job-fit endpoint makes)."""
    report = {"requirements_met": [], "required_qualification_gaps": [gap(requirement, importance)]}
    return job_fit.compute_job_fit(report, facts)["closed_by_interview"]


def fact(category, statement):
    return {"category": category, "bullet_text": statement}


class ReviewFindingFiveExpiryAttachment(unittest.TestCase):
    """Finding 5: an expiry year counts only for the credential it follows."""

    def test_an_expiry_of_a_separate_credential_does_not_make_the_earlier_one_current(self):
        self.assertEqual(
            closed_by([fact("Forklift certification",
                            "Earned forklift certification in 2025 followed by separate CPR expiry 2028.")], "Forklift certification"), 0)

    def test_a_separate_credential_expiry_after_a_semicolon_does_not_make_the_earlier_one_current(self):
        self.assertEqual(
            closed_by([fact("Forklift certification",
                            "Earned forklift certification in 2025; CPR certification expires 2028.")], "Forklift certification"), 0)

    def test_the_same_credential_with_its_own_expiry_year_still_closes(self):
        self.assertEqual(
            closed_by([fact("Forklift certification", "Earned forklift certification in 2025, expiring 2028.")], "Forklift certification"), 1)

    def test_a_held_credential_expiring_in_a_later_year_still_closes(self):
        self.assertEqual(
            closed_by([fact("Forklift certification", "Holds a forklift certification that expires in 2028.")], "Forklift certification"), 1)


class ReviewFindingSixReceivedWithColleagues(unittest.TestCase):
    """Finding 6: "trained with colleagues" plus a "by" agent is received training."""

    def test_trained_with_colleagues_by_visiting_instructors_is_received_training(self):
        self.assertEqual(
            closed_by([fact("Python programming",
                            "Trained with colleagues in Python programming by visiting instructors.")], "Python programming"), 0)

    def test_active_delivery_by_pairing_with_new_employees_still_closes(self):
        self.assertEqual(
            closed_by([fact("Python programming",
                            "Trained colleagues in Python programming by pairing with new employees.")], "Python programming"), 1)


class ReviewResidualAOrAlternatives(unittest.TestCase):
    """Residual A: an "or" alternative does not show either item."""

    def test_an_either_or_alternative_does_not_close_the_second_item(self):
        self.assertEqual(closed_by([fact("SQL", "Used either Python or SQL.")], "SQL"), 0)

    def test_an_either_or_alternative_does_not_close_the_first_item(self):
        self.assertEqual(closed_by([fact("Python", "Used either Python or SQL.")], "Python"), 0)

    def test_a_positive_statement_of_the_item_still_closes(self):
        self.assertEqual(closed_by([fact("SQL", "Used SQL for monthly reporting.")], "SQL"), 1)

    def test_a_coordinated_object_joined_by_and_still_closes(self):
        self.assertEqual(closed_by([fact("SQL", "Used Python and SQL.")], "SQL"), 1)


class ReviewResidualBExplicitExpiry(unittest.TestCase):
    """Residual B: an explicit expiry year that has passed is not current, even in present tense."""

    def test_a_held_credential_expiring_in_a_past_year_is_not_current(self):
        self.assertEqual(
            closed_by([fact("Forklift certification", "Holds a forklift certification expiring 2025.")], "Forklift certification"), 0)

    def test_a_held_credential_expiring_in_a_later_year_is_current(self):
        self.assertEqual(
            closed_by([fact("Forklift certification", "Holds a forklift certification expiring 2028.")], "Forklift certification"), 1)


if __name__ == "__main__":
    unittest.main()
