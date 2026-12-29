"""#637 (credential fidelity, review-only): two approved corrections to the #634 currency check, with red/green controls.

1. An issuer name that contains a currency word ("Active Safety Council") is not a currency claim. A faithful restatement of a saved
   certification that includes its issuer is kept (the #634 review finding).
2. Explicit negation in a generated line ("Not current", "No longer valid", "Never active", "Not currently valid", "Non-current") is kept
   when the saved record says the same, and it is never read as a positive current claim (the #634 review finding).

Adversarial controls keep an unsupported positive currency claim removed, including a positive claim that follows a negated one.
Nothing here verifies a status with an issuer, invents a date, or adds currency a record does not state. All identities are fictional.
No model, network, database server or provider call is used. Run from the backend folder:
    python -m unittest tests.test_credentials_637 -v
"""
import copy
import unittest
from unittest import mock

from career import credential_guard as cg
from career import term_pipeline
from career.job_match import JobMatchError

# Saved records (fictional). The issuer and name are the member's own words.
ISSUER_ACTIVE = [{"name": "First Aid Certification", "issuer": "Active Safety Council", "date": "2024"}]
ISSUER_ACTIVE_CURRENT = [{"name": "First Aid Certification", "issuer": "Active Safety Council", "date": "Current"}]
ISSUER_CURRENT_WORD = [{"name": "First Aid Certification", "issuer": "Current Safety Council", "date": "2024"}]
ISSUER_VALID_EXPIRED = [{"name": "First Aid Certification", "issuer": "Valid Training Institute", "date": "Expired 2024"}]
NOT_CURRENT = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not current"}]
NO_LONGER_VALID = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "No longer valid"}]
NEVER_ACTIVE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Never active"}]
NOT_CURRENTLY_VALID = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not currently valid"}]
NON_CURRENT = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Non-current"}]
CURRENT_SELF_REPORT = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Current"}]


def cert_kept(line, certifications):
    out, removed = cg.filter_credentials({"education": [], "certifications": [line]}, cg.saved_credentials([], certifications))
    return out["certifications"] == [line] and removed == []


class IssuerNameIsNotACurrencyClaim(unittest.TestCase):
    """Review finding. Red on the #634 candidate: the line was removed because "Active" in the issuer read as a claim."""

    def test_an_exact_line_with_a_currency_word_in_the_issuer_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification, Active Safety Council, 2024", ISSUER_ACTIVE))

    def test_an_exact_line_with_a_current_word_in_the_issuer_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification, Current Safety Council, 2024", ISSUER_CURRENT_WORD))

    def test_an_issuer_with_a_valid_word_is_kept_for_an_expired_record(self):
        self.assertTrue(cert_kept("First Aid Certification, Valid Training Institute, Expired 2024", ISSUER_VALID_EXPIRED))

    def test_an_issuer_currency_word_is_kept_with_a_current_self_report_and_no_extra_claim(self):
        self.assertTrue(cert_kept("First Aid Certification, Active Safety Council", ISSUER_ACTIVE_CURRENT))

    def test_a_currency_word_outside_the_issuer_still_claims_currency(self):
        self.assertFalse(cert_kept("First Aid Certification, Current, Active Safety Council, 2024", ISSUER_ACTIVE))

    def test_a_currency_claim_is_not_supported_by_an_issuer_word_of_another_record(self):
        self.assertFalse(cert_kept("First Aid Certification, Current, Active Safety Council", ISSUER_ACTIVE))


class NegatedWordingRestatedFromTheRecordIsKept(unittest.TestCase):
    """Review finding. Red on the #634 candidate: "Not current" and the other negations were read as positive claims."""

    def test_not_current_restated_from_the_record_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification, Not current", NOT_CURRENT))

    def test_no_longer_valid_restated_from_the_record_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification, No longer valid", NO_LONGER_VALID))

    def test_never_active_restated_from_the_record_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification, Never active", NEVER_ACTIVE))

    def test_not_currently_valid_restated_from_the_record_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification, Not currently valid", NOT_CURRENTLY_VALID))

    def test_non_current_restated_from_the_record_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification, Non-current", NON_CURRENT))

    def test_the_earned_line_is_kept_for_a_not_current_record(self):
        self.assertTrue(cert_kept("First Aid Certification", NOT_CURRENT))


class NegationIsNeverAPositiveCurrencyClaim(unittest.TestCase):
    """Adversarial. A positive currency claim stays removed when a negation sits near it, and a negation does not cover a later claim."""

    def test_a_positive_current_after_a_negated_current_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification, Not current, Current", NOT_CURRENT))

    def test_a_positive_valid_after_a_negated_current_in_the_same_clause_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification, Not current and valid", NOT_CURRENT))

    def test_a_positive_valid_after_a_negated_current_in_a_separate_clause_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification, Not current, Valid", NOT_CURRENT))

    def test_a_current_claim_after_an_unrelated_negated_clause_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification, Not applicable, Current", NOT_CURRENT))

    def test_a_currently_claim_is_removed_for_a_not_current_record(self):
        self.assertFalse(cert_kept("Currently certified in First Aid Certification", NOT_CURRENT))

    def test_a_valid_claim_is_removed_for_a_never_active_record(self):
        self.assertFalse(cert_kept("Valid First Aid Certification", NEVER_ACTIVE))

    def test_a_current_claim_is_removed_for_a_not_current_record_with_the_negation_words_moved(self):
        self.assertFalse(cert_kept("First Aid Certification, Current, Not current", NOT_CURRENT))

    def test_a_negated_line_is_removed_for_a_current_self_report(self):
        self.assertFalse(cert_kept("First Aid Certification, Not current", CURRENT_SELF_REPORT))


class PositiveControlsStayKept(unittest.TestCase):
    """Positive controls from #634 that must still pass after the fix."""

    def test_a_current_claim_is_kept_for_a_current_self_report(self):
        self.assertTrue(cert_kept("First Aid Certification, Current", CURRENT_SELF_REPORT))

    def test_an_active_claim_is_kept_for_an_active_issuer_record_that_states_current(self):
        self.assertTrue(cert_kept("First Aid Certification, Current, Active Safety Council", ISSUER_ACTIVE_CURRENT))


class BuildPathKeepsFaithfulLines(unittest.TestCase):
    """The same rules on the tailored build (general and tailored documents share the check). Both the no-plan and the planned path."""

    def _assert_both(self, rewrite_line, certifications, base_line, kept):
        for planned, result in self._build_paths(rewrite_line, certifications, base_line).items():
            with self.subTest(planned=planned):
                if kept:
                    self.assertEqual(result["resume_data"]["certifications"], [base_line, rewrite_line])
                    self.assertEqual(result["credentials_removed"], [])
                else:
                    self.assertEqual(result["resume_data"]["certifications"], [base_line])
                    self.assertEqual(result["credentials_removed"], [rewrite_line])

    def _build_paths(self, rewrite_line, certifications, base_line):
        out = {}
        for planned in (False, True):
            out[planned] = self._build_one(rewrite_line, certifications, base_line, planned)
        return out

    def _build_one(self, rewrite_line, certifications, base_line, planned):
        base = {"name": "N", "contact": "c", "headline": "Shift lead", "summary": "Runs a warehouse team.", "skills": [],
                "experience": [{"title": "Shift Lead", "subtitle": "Harbor Logistics \u2014 2016 \u2013 2020", "bullets": ["Led a team of six."]}],
                "education": ["BS in Business Administration, Lakeside State University, 2015"],
                "certifications": [base_line]}
        saved = cg.saved_credentials(
            [{"institution": "Lakeside State University", "degree": "BS", "field_of_study": "Business Administration", "graduation_date": "2015"}],
            certifications)

        def fake_readability(resume, evidence_text, terms, unsupported=None):
            rewritten = copy.deepcopy(resume)
            rewritten["certifications"] = list(rewritten.get("certifications") or []) + [rewrite_line]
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

    def test_an_issuer_with_a_currency_word_is_kept_on_both_paths(self):
        self._assert_both("First Aid Certification, Active Safety Council, 2024", ISSUER_ACTIVE,
                          "First Aid Certification, Active Safety Council, 2024", kept=True)

    def test_a_not_current_restatement_is_kept_on_both_paths(self):
        self._assert_both("First Aid Certification, Not current", NOT_CURRENT, "First Aid Certification, Not current", kept=True)

    def test_an_unsupported_current_claim_with_an_issuer_is_removed_on_both_paths(self):
        self._assert_both("First Aid Certification, Current, Active Safety Council, 2024", ISSUER_ACTIVE,
                          "First Aid Certification, Active Safety Council, 2024", kept=False)

    def test_a_positive_current_after_a_negation_is_removed_on_both_paths(self):
        self._assert_both("First Aid Certification, Not current, Current", NOT_CURRENT,
                          "First Aid Certification, Not current", kept=False)


class CheckIsIdempotentForTheRestoredLines(unittest.TestCase):
    def test_a_second_pass_over_the_restored_lines_removes_nothing(self):
        saved = cg.saved_credentials([], ISSUER_ACTIVE + NOT_CURRENT)
        resume = {"education": [], "certifications": ["First Aid Certification, Active Safety Council, 2024",
                                                      "First Aid Certification, Not current",
                                                      "First Aid Certification, Current, Active Safety Council, 2024"]}
        once, first_removed = cg.filter_credentials(resume, saved)
        twice, second_removed = cg.filter_credentials(once, saved)
        self.assertEqual(twice, once)
        self.assertEqual(second_removed, [])
        self.assertEqual(first_removed, ["First Aid Certification, Current, Active Safety Council, 2024"])


if __name__ == "__main__":
    unittest.main()
