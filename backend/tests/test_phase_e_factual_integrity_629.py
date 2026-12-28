"""Phase E factual integrity, round #629: the 36-case red/green matrix for the Job Fit qualification corrections on the #627 candidate.

Four defect families, each with positive, negative and isolation controls:

- A (#629 Codex P2 finding): linking words inside a credential name ("operation of forklifts certification") hid its expiry, so an expired
  credential read as current and an expiry in the same clause was not applied to it.
- B: "good through" states an expiry, as "valid through" does.
- C: "valid to" with a year states an expiry. "valid to work" with no year is not an expiry.
- D: a comma-led "expired 2025" clause states the credential before it is not current.
- E: "Trained alongside colleagues" is companion-only training, as "Trained with colleagues" is.
- F: cross-cutting controls: the #627 forms and an expiry dated in the future.

Each case asserts the number of gaps the confirmed fact closes (the same call the /job-fit endpoint makes). Years are relative to today.
Synthetic profiles, facts and statements only. No provider, network or database is used.

Run from the backend folder:  python -m unittest tests.test_phase_e_factual_integrity_629 -v
"""
import datetime
import unittest

from career import job_fit

THIS_YEAR = datetime.date.today().year
PAST = THIS_YEAR - 1
EARLIER = THIS_YEAR - 3
FUTURE = THIS_YEAR + 2

FORKLIFT = "Forklift certification"
OPERATION = "Operation of forklifts certification"
PYTHON = "Python programming"
TWO_WORD = "Forklift and pallet jack certification"

# (case id, family, requirement, statement, expected closed count)
MATRIX = [
    # A. Compound credential names with linked words
    ("A01", "compound-name", OPERATION, f"Holds operation of forklifts certification expiring {PAST}.", 0),
    ("A02", "compound-name", OPERATION, f"Holds operation of forklifts certification valid through {FUTURE}.", 1),
    ("A03", "compound-name", OPERATION, "Holds operation of forklifts certification.", 1),
    ("A04", "compound-name", OPERATION, f"Earned operation of forklifts certification in {EARLIER}, expiring {PAST}.", 0),
    ("A05", "compound-name", OPERATION, f"Earned operation of forklifts certification in {EARLIER}, expiring {FUTURE}.", 1),
    ("A06", "compound-name", OPERATION, f"Holds certification in operation of forklifts, expired {PAST}.", 0),
    ("A07", "compound-name", OPERATION,
     f"Holds operation of forklifts certification with separate CPR certification expiring {PAST}.", 1),
    ("A08", "compound-name", TWO_WORD, f"Holds forklift and pallet jack certification expiring {PAST}.", 0),
    ("A09", "compound-name", TWO_WORD, f"Holds forklift and pallet jack certification expiring {FUTURE}.", 1),
    ("A10", "compound-name", OPERATION, f"Earned operation of forklifts certification in {EARLIER} valid through {PAST}.", 0),
    # B. "good through" is an expiry
    ("B01", "good-through", FORKLIFT, f"Holds forklift certification good through {PAST}.", 0),
    ("B02", "good-through", FORKLIFT, f"Holds forklift certification good through {FUTURE}.", 1),
    ("B03", "good-through", FORKLIFT, f"Holds forklift certification, good until {PAST}.", 0),
    ("B04", "good-through", FORKLIFT, f"Earned forklift certification in {EARLIER}, good till {FUTURE}.", 1),
    ("B05", "good-through", FORKLIFT, f"Earned forklift certification in {EARLIER} good through {PAST}.", 0),
    ("B06", "good-through", FORKLIFT, f"Holds forklift certification with separate CPR certification good through {PAST}.", 1),
    # C. "valid to" with a year is an expiry; without a year it is not
    ("C01", "valid-to", FORKLIFT, f"Holds forklift certification valid to {PAST}.", 0),
    ("C02", "valid-to", FORKLIFT, f"Holds forklift certification valid to {FUTURE}.", 1),
    ("C03", "valid-to", FORKLIFT, f"Holds forklift certification, valid to {PAST}.", 0),
    ("C04", "valid-to", FORKLIFT, f"Earned forklift certification in {EARLIER}, valid to {FUTURE}.", 1),
    ("C05", "valid-to", FORKLIFT, "Holds forklift certification valid to work in the United States.", 1),
    # D. A comma-led "expired" clause
    ("D01", "comma-expired", FORKLIFT, f"Holds forklift certification, expired {PAST}.", 0),
    ("D02", "comma-expired", FORKLIFT, f"Holds forklift certification, expired {EARLIER}.", 0),
    ("D03", "comma-expired", FORKLIFT, f"Earned forklift certification in {EARLIER}, expired {PAST}.", 0),
    ("D04", "comma-expired", FORKLIFT, "Holds forklift certification, expired.", 0),
    ("D05", "comma-expired", FORKLIFT, f"Holds forklift certification, expiring {FUTURE}.", 1),
    ("D06", "comma-expired", FORKLIFT, "Holds forklift certification.", 1),
    # E. "alongside" is companion-only training
    ("E01", "alongside", PYTHON, "Trained alongside colleagues in Python programming.", 0),
    ("E02", "alongside", PYTHON, "Trained alongside colleagues in Python programming by visiting instructors.", 0),
    ("E03", "alongside", PYTHON, "Trained colleagues in Python programming.", 1),
    ("E04", "alongside", PYTHON, "Trained colleagues in Python programming by pairing with new employees.", 1),
    ("E05", "alongside", PYTHON, "Trained alongside colleagues in Python programming, and wrote Python scripts.", 1),
    ("E06", "alongside", PYTHON, "Trained with colleagues in Python programming.", 0),
    # F. Cross-cutting controls
    ("F01", "control", FORKLIFT, f"Earned forklift certification in {EARLIER} good through {FUTURE}.", 1),
    ("F02", "control", FORKLIFT, f"Holds forklift certification, valid through {PAST}.", 0),
    ("F03", "control", FORKLIFT, f"Holds forklift certification, expiring {PAST}.", 0),
]


def gap(requirement, importance="required"):
    return {"requirement": requirement, "importance": importance, "status": "missing", "explanation": "x", "how_to_close": ""}


def closed_by(facts, requirement, importance="required"):
    """How many gaps the confirmed facts close (the same call the /job-fit endpoint makes)."""
    report = {"requirements_met": [], "required_qualification_gaps": [gap(requirement, importance)]}
    return job_fit.compute_job_fit(report, facts)["closed_by_interview"]


class MatrixShape(unittest.TestCase):
    def test_matrix_has_36_unique_cases_across_six_families(self):
        ids = [case[0] for case in MATRIX]
        self.assertEqual(len(MATRIX), 36)
        self.assertEqual(len(set(ids)), 36)
        self.assertEqual(len({case[1] for case in MATRIX}), 6)


class FactualIntegrityMatrix(unittest.TestCase):
    """Each case is one statement judged against one requirement. A failing case names its ID."""

    def test_every_case_closes_the_expected_number_of_gaps(self):
        for case_id, family, requirement, statement, expected in MATRIX:
            with self.subTest(case=case_id, family=family, statement=statement):
                fact = {"category": requirement, "bullet_text": statement}
                self.assertEqual(closed_by([fact], requirement), expected)


if __name__ == "__main__":
    unittest.main()
