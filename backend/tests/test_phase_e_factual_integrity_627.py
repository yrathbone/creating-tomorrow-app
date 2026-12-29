"""Phase E factual integrity, round #627 (four bounded factual-accuracy corrections on the #626 candidate, as #627 requires).

- Case 1 (false negative): an own expiry introduced by "with an expiration date of" closes the credential. Introductory articles are passed over.
- Case 2 (false negative): a held credential stays held when a separate credential's expiry is written in the same clause. The other credential's
  expiry does not override it. The #626 negative still holds: a forklift certification earned in a past year, followed by a separate CPR expiry
  in a future year, does not close on the borrowed date.
- Case 3 (false positive): "valid through" or "valid until" a past year states an expiry, so the credential is not current. A future valid-through
  year still closes (an unambiguous own expiry). No renewal is inferred.
- Case 4 (false positive): "Trained with colleagues ..." is companion-only language. It is not professional delivery and it earns no credit for
  teaching. Active delivery ("Trained colleagues ...") and training received still behave as before.

Each test asserts an observable Job Fit result (the number of gaps a confirmed fact closes, the same call the /job-fit endpoint makes). Years are
relative to today so the module does not go stale. Synthetic profiles, facts and statements only. No provider, network or database is used.

Run from the backend folder:  python -m unittest tests.test_phase_e_factual_integrity_627 -v
"""
import datetime
import unittest

from career import job_fit

THIS_YEAR = datetime.date.today().year
PAST = THIS_YEAR - 1
EARLIER = THIS_YEAR - 3
FUTURE = THIS_YEAR + 2


def gap(requirement, importance="required"):
    return {"requirement": requirement, "importance": importance, "status": "missing", "explanation": "x", "how_to_close": ""}


def closed_by(facts, requirement, importance="required"):
    """How many gaps the confirmed facts close (the same call the /job-fit endpoint makes)."""
    report = {"requirements_met": [], "required_qualification_gaps": [gap(requirement, importance)]}
    return job_fit.compute_job_fit(report, facts)["closed_by_interview"]


def fact(category, statement):
    return {"category": category, "bullet_text": statement}


FORKLIFT = "Forklift certification"
PYTHON = "Python programming"


class Case1OwnExpiryAfterWithAnExpirationDate(unittest.TestCase):
    """An own expiry written as "with an expiration date of" dates the credential before it."""

    def test_own_future_expiry_after_with_an_expiration_date_of_closes(self):
        self.assertEqual(
            closed_by([fact(FORKLIFT, f"Earned forklift certification in {PAST} with an expiration date of {FUTURE}.")], FORKLIFT), 1)

    def test_own_past_expiry_after_with_an_expiration_date_of_does_not_close(self):
        self.assertEqual(
            closed_by([fact(FORKLIFT, f"Earned forklift certification in {EARLIER} with an expiration date of {PAST}.")], FORKLIFT), 0)

    def test_a_separate_cpr_expiration_date_does_not_date_the_forklift_certification(self):
        self.assertEqual(
            closed_by([fact(FORKLIFT,
                            f"Earned forklift certification in {PAST} followed by a separate CPR expiration date of {FUTURE}.")], FORKLIFT), 0)


class Case2HeldCredentialWithSeparateExpiry(unittest.TestCase):
    """A separate credential's expiry does not override a credential held in the same clause."""

    def test_held_forklift_with_separate_cpr_expiring_in_a_past_year_still_closes(self):
        self.assertEqual(
            closed_by([fact(FORKLIFT, f"Holds a forklift certification with separate CPR certification expiring {PAST}.")], FORKLIFT), 1)

    def test_earned_forklift_followed_by_separate_cpr_expiry_does_not_borrow_it(self):
        self.assertEqual(
            closed_by([fact(FORKLIFT, f"Earned forklift certification in {PAST} followed by separate CPR expiry {FUTURE}")], FORKLIFT), 0)

    def test_earned_forklift_with_no_own_date_is_not_dated_by_a_separate_cpr_expiry(self):
        self.assertEqual(
            closed_by([fact(FORKLIFT, f"Earned forklift certification with separate CPR certification expiring {PAST}.")], FORKLIFT), 1)


class Case3ValidThroughIsAnExpiry(unittest.TestCase):
    """"valid through" or "valid until" a past year is an expiry, so the credential is not current."""

    def test_valid_through_a_past_year_is_not_current(self):
        self.assertEqual(closed_by([fact(FORKLIFT, f"Holds forklift certification valid through {PAST}.")], FORKLIFT), 0)

    def test_valid_until_a_past_year_is_not_current(self):
        self.assertEqual(closed_by([fact(FORKLIFT, f"Holds forklift certification valid until {PAST}.")], FORKLIFT), 0)

    def test_valid_through_a_past_year_after_a_comma_is_not_current(self):
        self.assertEqual(closed_by([fact(FORKLIFT, f"Holds forklift certification, valid through {PAST}.")], FORKLIFT), 0)

    def test_valid_through_a_past_year_in_parentheses_is_not_current(self):
        self.assertEqual(closed_by([fact(FORKLIFT, f"Holds forklift certification (valid through {PAST}).")], FORKLIFT), 0)

    def test_valid_through_a_future_year_still_closes(self):
        self.assertEqual(closed_by([fact(FORKLIFT, f"Holds forklift certification valid through {FUTURE}.")], FORKLIFT), 1)


class Case4CompanionOnlyTraining(unittest.TestCase):
    """"Trained with colleagues" is companion language: no professional delivery, no proficiency credit."""

    def test_trained_with_colleagues_in_python_programming_is_not_delivery(self):
        self.assertEqual(closed_by([fact(PYTHON, "Trained with colleagues in Python programming.")], PYTHON), 0)

    def test_trained_with_colleagues_by_visiting_instructors_is_not_delivery(self):
        self.assertEqual(
            closed_by([fact(PYTHON, "Trained with colleagues in Python programming by visiting instructors.")], PYTHON), 0)

    def test_active_delivery_to_colleagues_still_closes(self):
        self.assertEqual(closed_by([fact(PYTHON, "Trained colleagues in Python programming.")], PYTHON), 1)

    def test_active_delivery_by_pairing_with_new_employees_still_closes(self):
        self.assertEqual(
            closed_by([fact(PYTHON, "Trained colleagues in Python programming by pairing with new employees.")], PYTHON), 1)

    def test_a_course_attended_does_not_close(self):
        self.assertEqual(closed_by([fact(PYTHON, "Completed a Python programming course.")], PYTHON), 0)

    def test_training_received_does_not_close(self):
        self.assertEqual(closed_by([fact(PYTHON, "Received training in Python programming.")], PYTHON), 0)

    def test_companion_training_does_not_block_a_separate_positive_claim(self):
        self.assertEqual(
            closed_by([fact(PYTHON, "Trained with colleagues in Python programming, and wrote Python scripts.")], PYTHON), 1)


if __name__ == "__main__":
    unittest.main()
