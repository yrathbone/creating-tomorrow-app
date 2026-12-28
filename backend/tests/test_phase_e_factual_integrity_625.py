"""Phase E factual integrity, round #625 (closing the four review findings on the #624 candidate).

A review of the #624 candidate found four bounded defects in how one confirmed fact closes one gap:

- Finding 1: "Used either Python or SQL" must not close a combined "Python and SQL" requirement. An "or" joins alternatives, not
  objects of one predicate, so the two alternatives do not add up to both components.
- Finding 2: "Used Python programming to forecast next year's sales" proves a completed use. "Next year's" dates the sales (the object),
  not the action, so it must not block the clause as a future plan.
- Finding 3: "Earned forklift certification in 2025, expiring 2028" is explicitly current. The year the credential expires decides whether
  it is current, not the earlier year it was earned.
- Finding 4: "Trained colleagues in Python programming by pairing with new employees" is the candidate delivering training. The "by" phrase
  gives the means of an active verb, not a passive agent, so it must not turn the clause into training the candidate received.

Each fix is bounded to its exact case. The controls below must stay as they were: genuine positives, explicit negatives, coordinated
objects of one predicate, future action, historical credentials, and passive received training.

Synthetic profiles, facts and statements only. No provider, network or database is used. Job Fit is plain code.

Run from the backend folder:  python -m unittest tests.test_phase_e_factual_integrity_625 -v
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


class ReviewFindingOneOrAlternatives(unittest.TestCase):
    """Finding 1: an "or" alternative does not complete a combined requirement."""

    def test_either_or_alternatives_do_not_close_a_combined_requirement(self):
        self.assertEqual(closed_by([fact("Python and SQL", "Used either Python or SQL.")], "Python and SQL"), 0)

    def test_either_or_alternatives_in_the_reverse_order_do_not_close_it_either(self):
        self.assertEqual(closed_by([fact("Python and SQL", "Used either SQL or Python.")], "Python and SQL"), 0)

    def test_both_objects_joined_by_and_still_close_the_combined_requirement(self):
        self.assertEqual(closed_by([fact("Python and SQL", "Used Python and SQL.")], "Python and SQL"), 1)

    def test_a_denial_still_carries_to_an_or_alternative(self):
        self.assertEqual(closed_by([fact("Python and SQL", "Never used Python or SQL.")], "Python and SQL"), 0)


class ReviewFindingTwoDatedObject(unittest.TestCase):
    """Finding 2: "next year's" dates the object of a completed use, not a future action."""

    def test_completed_use_with_a_next_year_object_closes(self):
        self.assertEqual(
            closed_by([fact("Python programming", "Used Python programming to forecast next year's sales.")], "Python programming"), 1)

    def test_curly_apostrophe_next_year_object_closes_too(self):
        self.assertEqual(
            closed_by([fact("Python programming", "Used Python programming to forecast next year\u2019s sales.")], "Python programming"), 1)

    def test_a_future_action_with_a_next_year_object_does_not_close(self):
        self.assertEqual(
            closed_by([fact("Python programming", "Will use Python programming to forecast next year's sales.")], "Python programming"), 0)

    def test_a_future_action_dated_next_year_does_not_close(self):
        self.assertEqual(closed_by([fact("Python programming", "Complete Python programming next year.")], "Python programming"), 0)


class ReviewFindingThreeExpiryYear(unittest.TestCase):
    """Finding 3: a credential earned in a past year and expiring later is current."""

    def test_earned_in_a_past_year_and_expiring_later_is_current(self):
        self.assertEqual(
            closed_by([fact("Forklift certification", "Earned forklift certification in 2025, expiring 2028.")], "Forklift certification"), 1)

    def test_earned_in_a_past_year_with_no_expiry_stays_historical(self):
        self.assertEqual(closed_by([fact("Forklift certification", "Earned forklift certification in 2025.")], "Forklift certification"), 0)

    def test_earned_in_a_past_year_and_expired_by_an_earlier_year_stays_not_current(self):
        self.assertEqual(
            closed_by([fact("Forklift certification", "Earned forklift certification in 2019, expiring 2021.")], "Forklift certification"), 0)

    def test_earned_in_a_past_year_and_expiring_this_past_year_stays_not_current(self):
        self.assertEqual(
            closed_by([fact("Forklift certification", "Earned forklift certification in 2019, expiring 2025.")], "Forklift certification"), 0)


class ReviewFindingFourByMeans(unittest.TestCase):
    """Finding 4: active training delivery with a "by" means phrase is still delivery."""

    def test_active_training_delivery_with_a_by_means_phrase_closes(self):
        self.assertEqual(
            closed_by([fact("Python programming", "Trained colleagues in Python programming by pairing with new employees.")],
                      "Python programming"), 1)

    def test_passive_training_with_a_by_means_phrase_is_still_received(self):
        self.assertEqual(
            closed_by([fact("Python programming", "Was trained in Python programming by pairing with new employees.")],
                      "Python programming"), 0)

    def test_passive_training_taught_by_a_gerund_phrase_with_colleagues_is_still_received(self):
        self.assertEqual(
            closed_by([fact("Python programming", "Was taught Python programming by pairing with colleagues.")], "Python programming"), 0)

    def test_active_passive_form_taught_by_colleagues_is_still_received(self):
        self.assertEqual(closed_by([fact("Python programming", "Taught Python programming by colleagues.")], "Python programming"), 0)


if __name__ == "__main__":
    unittest.main()
