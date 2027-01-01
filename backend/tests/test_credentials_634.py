"""#634 (self-reported certification validity): a "Current" claim on a certification is kept only when the member's own saved record states it.

The member's saved entries are trusted as self-reported. The guard never verifies a status with an issuer, never reads currency from a date
alone, and never adds currency the record does not state. So:

- A line that says "Current" is kept when the saved name or date says "Current" (the member's own self-report), and the same earned line is kept.
- A line that says "Current" is removed when the saved record is expired or lapsed, carries only a historical date, has no date, or is expected
  or in progress. It is also removed when only another record says "Current".
- A line without a currency word (the earned wording) is kept whenever the record supports the words it names, as before.
- In progress and completed stay different claims, and "current student" on an education record is still in progress.

Fictional data only; no model, network or database. Run from the backend folder:  python -m unittest tests.test_credentials_634 -v
"""
import copy
import unittest
from unittest import mock

from career import credential_guard as cg
from career import term_pipeline
from career.job_match import JobMatchError

FIRST_AID_CURRENT = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Current"}]
FIRST_AID_NAMED_CURRENT = [{"name": "First Aid Certification (Current)", "issuer": "Example Safety Council", "date": None}]
FIRST_AID_EXPIRED = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Expired 2024"}]
FIRST_AID_DATED = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "2024"}]
FIRST_AID_NO_DATE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": None}]
FIRST_AID_EXPECTED = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Expected 2027"}]
FIRST_AID_VALID = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Valid"}]
FIRST_AID_CURRENT_AND_EXPIRED = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Current, expired 2024"}]
FIRST_AID_NOT_CURRENT = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not current"}]
FIRST_AID_NO_LONGER_CURRENT = [{"name": "First Aid Certification (no longer current)", "issuer": "Example Safety Council", "date": "2024"}]
CPR_CURRENT = [{"name": "CPR Certification", "issuer": "Example Safety Council", "date": "Current"}]
BA_CURRENT_STUDENT = [{"institution": "Example University", "degree": "Bachelor of Arts, current student", "field_of_study": "Economics"}]


def cert_kept(line, certifications):
    out, removed = cg.filter_credentials({"education": [], "certifications": [line]}, cg.saved_credentials([], certifications))
    return out["certifications"] == [line] and removed == []


def edu_kept(line, education):
    out, removed = cg.filter_credentials({"education": [line], "certifications": []}, cg.saved_credentials(education, []))
    return out["education"] == [line] and removed == []


class CurrentClaimForAnExpiredRecordIsRemoved(unittest.TestCase):
    """The reported defect (#633 P2): a saved record that says it has expired must not gain a current-validity claim (red on #633)."""

    def test_a_current_claim_for_a_record_saved_as_expired_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification, Current", FIRST_AID_EXPIRED))

    def test_a_currently_claim_for_a_record_saved_as_expired_is_removed(self):
        self.assertFalse(cert_kept("Currently certified in First Aid Certification", FIRST_AID_EXPIRED))

    def test_a_valid_claim_for_a_record_saved_as_expired_is_removed(self):
        self.assertFalse(cert_kept("Valid First Aid Certification", FIRST_AID_EXPIRED))

    def test_a_record_marked_both_current_and_expired_does_not_support_a_current_claim(self):
        self.assertFalse(cert_kept("First Aid Certification, Current", FIRST_AID_CURRENT_AND_EXPIRED))

    def test_a_record_saved_as_not_current_does_not_support_a_current_claim(self):
        self.assertFalse(cert_kept("First Aid Certification, Current", FIRST_AID_NOT_CURRENT))

    def test_a_record_saved_as_no_longer_current_does_not_support_a_current_claim(self):
        self.assertFalse(cert_kept("First Aid Certification, Current", FIRST_AID_NO_LONGER_CURRENT))
        self.assertTrue(cert_kept("First Aid Certification, 2024", FIRST_AID_NO_LONGER_CURRENT))


class CurrentClaimWithoutSupportIsRemoved(unittest.TestCase):
    """Currency is never invented: a blank date, a historical date or an expected date does not state it (red on #633 for the first two)."""

    def test_a_current_claim_with_no_date_on_the_record_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification, Current", FIRST_AID_NO_DATE))

    def test_a_current_claim_for_a_historical_date_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification, Current", FIRST_AID_DATED))

    def test_a_currently_claim_for_a_historical_date_is_removed(self):
        self.assertFalse(cert_kept("Currently certified in First Aid Certification", FIRST_AID_DATED))

    def test_an_active_claim_with_no_date_on_the_record_is_removed(self):
        self.assertFalse(cert_kept("Active First Aid Certification", FIRST_AID_NO_DATE))

    def test_a_current_claim_for_an_expected_record_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification, Current", FIRST_AID_EXPECTED))


class CurrentClaimSupportedBySelfReportIsKept(unittest.TestCase):
    """The member's own "Current" date or name is the self-report, so a matching claim is kept (positive controls)."""

    def test_a_current_claim_is_kept_when_the_saved_date_says_current(self):
        self.assertTrue(cert_kept("First Aid Certification, Current", FIRST_AID_CURRENT))

    def test_a_current_claim_is_kept_when_the_saved_name_says_current(self):
        self.assertTrue(cert_kept("First Aid Certification, Current", FIRST_AID_NAMED_CURRENT))

    def test_a_currently_claim_is_kept_when_the_saved_date_says_current(self):
        self.assertTrue(cert_kept("Currently certified in First Aid Certification", FIRST_AID_CURRENT))

    def test_a_valid_claim_is_kept_when_the_saved_date_says_valid(self):
        self.assertTrue(cert_kept("Valid First Aid Certification", FIRST_AID_VALID))

    def test_the_earned_line_is_kept_when_the_saved_date_says_current(self):
        self.assertTrue(cert_kept("First Aid Certification", FIRST_AID_CURRENT))
        self.assertTrue(cert_kept("First Aid Certification, Example Safety Council", FIRST_AID_CURRENT))


class EarnedWordingWithoutCurrencyIsKept(unittest.TestCase):
    """A line with no currency word is the earned wording. It stays when the record supports its words, whatever the record's status (green on #633)."""

    def test_the_earned_line_is_kept_for_an_expired_record(self):
        self.assertTrue(cert_kept("First Aid Certification", FIRST_AID_EXPIRED))
        self.assertTrue(cert_kept("First Aid Certification, Example Safety Council", FIRST_AID_EXPIRED))

    def test_the_expired_wording_is_kept_when_the_record_says_it(self):
        self.assertTrue(cert_kept("First Aid Certification, Expired 2024", FIRST_AID_EXPIRED))

    def test_the_earned_line_is_kept_when_the_date_is_omitted(self):
        self.assertTrue(cert_kept("First Aid Certification", FIRST_AID_NO_DATE))

    def test_the_earned_line_is_kept_for_a_historical_date(self):
        self.assertTrue(cert_kept("First Aid Certification, Example Safety Council, 2024", FIRST_AID_DATED))

    def test_the_earned_line_is_kept_when_the_name_says_current(self):
        self.assertTrue(cert_kept("First Aid Certification", FIRST_AID_NAMED_CURRENT))


class ExplicitDateInTheLine(unittest.TestCase):
    """A self-reported current name with a year of earning keeps its current claim with that year in the line (positive); a historical record does not (negative)."""

    def test_a_current_claim_with_the_year_in_the_line_is_kept_when_the_name_says_current(self):
        named_dated = [{"name": "First Aid Certification (Current)", "issuer": "Example Safety Council", "date": "2024"}]
        self.assertTrue(cert_kept("First Aid Certification, Current, Example Safety Council, 2024", named_dated))
        self.assertTrue(cert_kept("First Aid Certification, 2024", named_dated))

    def test_a_current_claim_with_the_year_in_the_line_is_removed_for_a_historical_record(self):
        self.assertFalse(cert_kept("First Aid Certification, Current, Example Safety Council, 2024", FIRST_AID_DATED))

    def test_a_current_claim_with_an_expired_wording_in_the_line_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification, Current, Expired 2024", FIRST_AID_EXPIRED))


class CurrencyIsReadPerRecordNotBorrowed(unittest.TestCase):
    """Currency is judged on the record that supports the line, never borrowed from another record (cross-record controls)."""

    def test_a_current_claim_is_kept_when_a_second_record_of_the_same_certification_supports_it(self):
        self.assertTrue(cert_kept("First Aid Certification, Current", FIRST_AID_EXPIRED + FIRST_AID_CURRENT))

    def test_a_current_claim_does_not_borrow_currency_from_a_different_certification(self):
        self.assertFalse(cert_kept("First Aid Certification, Current", CPR_CURRENT + FIRST_AID_DATED))

    def test_a_current_claim_does_not_borrow_currency_from_an_expired_record_of_the_same_name(self):
        self.assertFalse(cert_kept("First Aid Certification, Current", FIRST_AID_EXPIRED + FIRST_AID_DATED))


class UnfinishedAndCompletedClaimsStayDistinct(unittest.TestCase):
    """In-progress and completed remain different claims, and a current claim never turns unfinished into completed (green on #633)."""

    def test_an_in_progress_line_with_a_current_claim_on_a_current_record_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification (in progress), Current", FIRST_AID_CURRENT))

    def test_a_completed_line_for_an_expected_record_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification", FIRST_AID_EXPECTED))

    def test_an_expected_line_for_an_expected_record_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification, Expected 2027", FIRST_AID_EXPECTED))

    def test_a_completion_claim_with_a_current_claim_for_an_expected_record_is_removed(self):
        self.assertFalse(cert_kept("Completed First Aid Certification, Current", FIRST_AID_EXPECTED))

    def test_a_completion_claim_for_an_expired_record_is_removed(self):
        self.assertFalse(cert_kept("Completed First Aid Certification, Current", FIRST_AID_EXPIRED))

    def test_a_current_claim_does_not_make_an_earned_line_in_progress(self):
        self.assertTrue(cert_kept("First Aid Certification, Current", FIRST_AID_CURRENT))
        self.assertFalse(cert_kept("Pursuing First Aid Certification", FIRST_AID_CURRENT))


class EducationCurrentStillMeansInProgress(unittest.TestCase):
    """Education is unchanged by #634 (green on #633 and on the predecessor)."""

    def test_a_current_student_line_is_kept(self):
        self.assertTrue(edu_kept("Bachelor of Arts in Economics, current student, Example University", BA_CURRENT_STUDENT))

    def test_a_completed_line_for_a_current_student_record_is_removed(self):
        self.assertFalse(edu_kept("Bachelor of Arts in Economics, Example University", BA_CURRENT_STUDENT))


class FinalCheckRunsAfterEveryModelRewrite(unittest.TestCase):
    """The targeted build with the model's answer and a rewrite fixed in code, on both the no-plan and the planned path."""

    def _build(self, rewrite_adds, planned, certifications):
        base = {"name": "N", "contact": "c", "headline": "Shift lead", "summary": "Runs a warehouse team.", "skills": [],
                "experience": [{"title": "Shift Lead", "subtitle": "Harbor Logistics \u2014 2016 \u2013 2020", "bullets": ["Led a team of six."]}],
                "education": ["BS in Business Administration, Lakeside State University, 2015"],
                "certifications": ["First Aid Certification, Example Safety Council"]}
        saved = cg.saved_credentials(
            [{"institution": "Lakeside State University", "degree": "BS", "field_of_study": "Business Administration", "graduation_date": "2015"}],
            certifications)

        def fake_readability(resume, evidence_text, terms, unsupported=None):  # a model revision, after the first credential check
            rewritten = copy.deepcopy(resume)
            rewritten["education"] = list(rewritten.get("education") or []) + rewrite_adds.get("education", [])
            rewritten["certifications"] = list(rewritten.get("certifications") or []) + rewrite_adds.get("certifications", [])
            return rewritten, {"found": 0, "remaining": 0, "edited": False}

        def fake_verb_pass(result, resume, *a, **k):
            for key, value in (("lines_held", []), ("verbs_restored", []), ("verb_review", []), ("fact_verb_review", [])):
                result.setdefault(key, value)
            return resume

        term = {"term": "Inventory", "kind": "skill", "importance": "required", "support": "none", "on_resume": False, "evidence": "",
                "alternatives_group": None}
        plan = mock.patch.object(term_pipeline, "plan_terms", return_value=[term]) if planned else \
            mock.patch.object(term_pipeline, "plan_terms", side_effect=JobMatchError("planning unavailable"))
        with mock.patch("career.job_match.build_tailored_resume", return_value={"resume_data": copy.deepcopy(base)}), plan, \
                mock.patch.object(term_pipeline, "improve_readability", side_effect=fake_readability), \
                mock.patch.object(term_pipeline, "check_verb_wording", side_effect=fake_verb_pass):
            return term_pipeline.build_checked_resume(
                "Harbor Logistics shift lead. Lakeside State University, BS Business Administration, 2015. First aid trained.",
                "Warehouse Supervisor at Example Freight. Leads shifts and keeps first aid current.", [], "N", "c@example.com",
                credential_records=saved)

    def test_a_rewrite_that_adds_a_current_claim_for_an_expired_record_is_removed_on_both_paths(self):
        for planned in (False, True):
            with self.subTest(planned=planned):
                result = self._build({"certifications": ["First Aid Certification, Current, Example Safety Council"]}, planned=planned,
                                     certifications=FIRST_AID_EXPIRED)
                self.assertEqual(result["resume_data"]["certifications"], ["First Aid Certification, Example Safety Council"])
                self.assertEqual(result["credentials_removed"], ["First Aid Certification, Current, Example Safety Council"])

    def test_a_rewrite_that_adds_a_current_claim_for_a_record_with_no_date_is_removed_on_both_paths(self):
        for planned in (False, True):
            with self.subTest(planned=planned):
                result = self._build({"certifications": ["First Aid Certification, Current, Example Safety Council"]}, planned=planned,
                                     certifications=FIRST_AID_NO_DATE)
                self.assertEqual(result["resume_data"]["certifications"], ["First Aid Certification, Example Safety Council"])
                self.assertEqual(result["credentials_removed"], ["First Aid Certification, Current, Example Safety Council"])

    def test_the_earned_line_survives_both_paths_for_an_expired_record(self):
        for planned in (False, True):
            with self.subTest(planned=planned):
                result = self._build({}, planned=planned, certifications=FIRST_AID_EXPIRED)
                self.assertEqual(result["resume_data"]["certifications"], ["First Aid Certification, Example Safety Council"])
                self.assertEqual(result["credentials_removed"], [])

    def test_the_self_reported_current_claim_is_kept_on_both_paths(self):
        for planned in (False, True):
            with self.subTest(planned=planned):
                result = self._build({"certifications": ["First Aid Certification, Current, Example Safety Council"]}, planned=planned,
                                     certifications=FIRST_AID_CURRENT)
                self.assertEqual(result["resume_data"]["certifications"],
                                 ["First Aid Certification, Example Safety Council", "First Aid Certification, Current, Example Safety Council"])
                self.assertEqual(result["credentials_removed"], [])


class TheCheckIsIdempotentWithCurrencyClaims(unittest.TestCase):
    def test_a_second_pass_over_the_output_removes_nothing(self):
        saved = cg.saved_credentials(BA_CURRENT_STUDENT, FIRST_AID_EXPIRED)
        resume = {"education": ["Bachelor of Arts in Economics, current student, Example University"],
                  "certifications": ["First Aid Certification", "First Aid Certification, Current", "Currently certified in First Aid Certification"]}
        once, first_removed = cg.filter_credentials(resume, saved)
        twice, second_removed = cg.filter_credentials(once, saved)
        self.assertEqual(twice, once)
        self.assertEqual(second_removed, [])
        self.assertEqual(first_removed, ["First Aid Certification, Current", "Currently certified in First Aid Certification"])


if __name__ == "__main__":
    unittest.main()
