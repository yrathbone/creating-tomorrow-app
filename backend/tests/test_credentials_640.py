"""#640 (credential status fidelity, review-only): four approved corrections to the #639 credential check, with red/green controls.

1. A punctuated issuer is kept whole before any status is read. "No Valid Institute, Inc." is one issuer, so "No Valid" is not a negative
   status, and "Active Safety Council, Ltd." is not a currency claim. Both are read as the saved identity, punctuation included.
2. A negation split by punctuation is never read as one negation. "Not (not current)" and "No longer (current)" are ambiguous and are removed,
   and a saved record whose own status is split that way states no status.
3. A negated expired status ("Not expired") is kept only when the same saved record states it in its own name or date. A bare "not" in one
   field and "expired" in another do not combine into it.
4. A negative status is compared as the proposition the record states, with its negator and its temporal meaning. "Not current" does not
   support "Never active", and "No longer valid" does not support "Not current".

Positive controls keep every faithful restatement, the member's own words, and the #634 to #639 behavior. Nothing here verifies a status with an
issuer, infers a date or adds currency a record does not state. All records and identities are fictional. No model, network, database server or
provider call is used. Run from the backend folder:
    python -m unittest tests.test_credentials_640 -v
"""
import copy
import os
import unittest
from unittest import mock

import abuse_guard
from career import credential_guard as cg
from career import term_pipeline
from career.job_match import JobMatchError
from tests.test_ownership import OwnershipTestCase

# Saved records (fictional). The member's own words.
NO_STATUS = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "2024"}]
NOT_CURRENT = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not current"}]
NOT_PROVIDED = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not provided"}]
CURRENT_SELF_REPORT = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Current"}]
NOT_CURRENT_PARENTHESIZED = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not (not current)"}]
NOT_CURRENT_NOT_VERIFIED = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not current, never verified"}]
NOT_CURRENT_AND_NOT_ACTIVE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not current, not active"}]
NEVER_ACTIVE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Never active"}]
NO_LONGER_VALID = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "No longer valid"}]
NO_LONGER_VALID_NOT_PROVIDED = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "No longer valid, not provided"}]
NOT_CURRENT_NO_LONGER_VERIFIED = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not current, no longer verified"}]
NOT_PROVIDED_EXPIRED_IN_DATE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not provided, expired 2024"}]
NOT_EXPIRED_IN_DATE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not expired"}]
NOT_EXPIRED_IN_NAME = [{"name": "First Aid Certification, Not expired", "issuer": "Example Safety Council", "date": "2024"}]
EXPIRED_NAME_NOT_PROVIDED_DATE = [{"name": "Expired First Aid Certification", "issuer": "Example Safety Council", "date": "Not provided"}]
EXPIRED_DATE_ONLY = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Expired 2024"}]
PUNCTUATED_ISSUER = [{"name": "First Aid Certification", "issuer": "No Valid Institute, Inc.", "date": "2024"}]
PUNCTUATED_ISSUER_NOT_CURRENT = [{"name": "First Aid Certification", "issuer": "No Valid Institute, Inc.", "date": "Not current"}]
PUNCTUATED_ACTIVE_ISSUER = [{"name": "First Aid Certification", "issuer": "Active Safety Council, Ltd.", "date": "2024"}]


def cert_kept(line, certifications):
    out, removed = cg.filter_credentials({"education": [], "certifications": [line]}, cg.saved_credentials([], certifications))
    return out["certifications"] == [line] and removed == []


class PunctuatedIssuerIdentityIsPreserved(unittest.TestCase):
    """Finding 1. Red on the #639 predecessor: the issuer was split at its comma, so "No Valid" was read as a negative status and
    "Active" as a currency claim."""

    def test_a_punctuated_issuer_with_a_negation_word_is_kept_before_status_is_read(self):
        self.assertTrue(cert_kept("First Aid Certification, No Valid Institute, Inc., 2024", PUNCTUATED_ISSUER))

    def test_a_punctuated_issuer_with_a_currency_word_is_not_a_currency_claim(self):
        self.assertTrue(cert_kept("First Aid Certification, Active Safety Council, Ltd., 2024", PUNCTUATED_ACTIVE_ISSUER))

    def test_a_punctuated_issuer_is_kept_when_the_same_record_states_not_current(self):
        self.assertTrue(cert_kept("First Aid Certification, No Valid Institute, Inc., Not current", PUNCTUATED_ISSUER_NOT_CURRENT))

    def test_a_negation_after_a_punctuated_issuer_is_still_read_as_a_status(self):
        self.assertFalse(cert_kept("First Aid Certification, No Valid Institute, Inc., Not current", PUNCTUATED_ISSUER))


class CompoundNegationIsHeld(unittest.TestCase):
    """Finding 2. Red on the #639 predecessor: "Not (not current)" was read as one negation and kept for a record that says "Not current"."""

    def test_a_negation_split_by_parentheses_is_removed_for_a_not_current_record(self):
        self.assertFalse(cert_kept("First Aid Certification, Not (not current)", NOT_CURRENT))

    def test_a_negation_split_by_parentheses_is_removed_for_a_not_current_and_not_active_record(self):
        self.assertFalse(cert_kept("First Aid Certification, Not (not current)", NOT_CURRENT_AND_NOT_ACTIVE))

    def test_a_negation_split_by_a_comma_is_removed_for_a_not_current_record(self):
        self.assertFalse(cert_kept("First Aid Certification, Not, not current", NOT_CURRENT))

    def test_no_longer_split_by_parentheses_is_removed_for_a_current_self_report(self):
        self.assertFalse(cert_kept("First Aid Certification, No longer (current)", CURRENT_SELF_REPORT))

    def test_a_compound_negation_in_the_record_does_not_support_a_negative_line(self):
        self.assertFalse(cert_kept("First Aid Certification, Not current", NOT_CURRENT_PARENTHESIZED))

    def test_a_single_negation_in_parentheses_is_kept_for_a_record_that_states_it(self):
        self.assertTrue(cert_kept("First Aid Certification (Not current)", NOT_CURRENT))

    def test_a_single_negation_after_a_comma_is_kept_for_a_record_that_states_it(self):
        self.assertTrue(cert_kept("First Aid Certification, Not current", NOT_CURRENT))


class NegatedExpiredNeedsItsOwnRecord(unittest.TestCase):
    """Finding 3. Red on the #639 predecessor: "Not expired" was kept because "not" came from one field and "expired" from another."""

    def test_not_expired_is_removed_when_the_record_says_not_provided_and_expired_in_its_date(self):
        self.assertFalse(cert_kept("First Aid Certification, Not expired", NOT_PROVIDED_EXPIRED_IN_DATE))

    def test_not_expired_is_removed_when_not_and_expired_are_in_different_fields(self):
        self.assertFalse(cert_kept("First Aid Certification, Not expired", EXPIRED_NAME_NOT_PROVIDED_DATE))

    def test_not_expired_is_removed_when_the_record_says_only_expired(self):
        self.assertFalse(cert_kept("First Aid Certification, Not expired", EXPIRED_DATE_ONLY))

    def test_not_expired_is_kept_when_the_same_record_states_it_in_its_date(self):
        self.assertTrue(cert_kept("First Aid Certification, Not expired", NOT_EXPIRED_IN_DATE))

    def test_not_expired_is_kept_when_the_same_record_states_it_in_its_name(self):
        self.assertTrue(cert_kept("First Aid Certification, Not expired", NOT_EXPIRED_IN_NAME))

    def test_a_positive_expired_is_kept_when_the_record_says_expired(self):
        self.assertTrue(cert_kept("First Aid Certification, Expired", NOT_PROVIDED_EXPIRED_IN_DATE))


class NegativeStatusIsOnePropositionNotAnyNegation(unittest.TestCase):
    """Finding 4. Red on the #639 predecessor: one record-wide "negative" flag let any negative status support any other."""

    def test_never_active_is_removed_when_the_record_says_not_current_and_never_verified(self):
        self.assertFalse(cert_kept("First Aid Certification, Never active", NOT_CURRENT_NOT_VERIFIED))

    def test_not_current_is_removed_when_the_record_says_no_longer_valid(self):
        self.assertFalse(cert_kept("First Aid Certification, Not current", NO_LONGER_VALID_NOT_PROVIDED))

    def test_no_longer_valid_is_removed_when_the_record_says_not_current(self):
        self.assertFalse(cert_kept("First Aid Certification, No longer valid", NOT_CURRENT_NO_LONGER_VERIFIED))

    def test_not_current_is_kept_when_the_record_states_that_proposition_among_others(self):
        self.assertTrue(cert_kept("First Aid Certification, Not current", NOT_CURRENT_NOT_VERIFIED))

    def test_never_active_is_kept_when_the_record_states_never_active(self):
        self.assertTrue(cert_kept("First Aid Certification, Never active", NEVER_ACTIVE))

    def test_not_active_is_kept_when_the_record_states_it_among_other_statuses(self):
        self.assertTrue(cert_kept("First Aid Certification, Not active", NOT_CURRENT_AND_NOT_ACTIVE))


class BuildPathKeepsAndRemovesTheSameLines(unittest.TestCase):
    """The same rules on the tailored build, on both the no-plan and the planned path (synthetic records and mocked model steps)."""

    def _build(self, rewrite_line, certifications, base_line, planned):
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

    def _assert_both(self, rewrite_line, certifications, base_line, kept):
        for planned in (False, True):
            with self.subTest(planned=planned):
                result = self._build(rewrite_line, certifications, base_line, planned)
                if kept:
                    self.assertEqual(result["resume_data"]["certifications"], [base_line, rewrite_line])
                    self.assertEqual(result["credentials_removed"], [])
                else:
                    self.assertEqual(result["resume_data"]["certifications"], [base_line])
                    self.assertEqual(result["credentials_removed"], [rewrite_line])

    def test_a_punctuated_issuer_line_is_kept_on_both_paths(self):
        self._assert_both("First Aid Certification, No Valid Institute, Inc., 2024", PUNCTUATED_ISSUER, "First Aid Certification", kept=True)

    def test_a_double_negation_split_by_parentheses_is_removed_on_both_paths(self):
        self._assert_both("First Aid Certification, Not (not current)", NOT_CURRENT, "First Aid Certification", kept=False)

    def test_not_expired_is_removed_on_both_paths_when_the_record_does_not_state_it(self):
        self._assert_both("First Aid Certification, Not expired", NOT_PROVIDED_EXPIRED_IN_DATE, "First Aid Certification", kept=False)

    def test_never_active_is_removed_on_both_paths_for_a_not_current_record(self):
        self._assert_both("First Aid Certification, Never active", NOT_CURRENT_NOT_VERIFIED, "First Aid Certification", kept=False)


def _resume(certifications):
    return {"name": "N", "contact": "c", "headline": "Shift lead", "summary": "Runs a warehouse team.", "skills": [],
            "experience": [{"title": "Shift Lead", "subtitle": "Harbor Logistics \u2014 2016 \u2013 2020", "bullets": ["Led a team of six."]}],
            "education": ["BS in Business Administration, Lakeside State University, 2015"], "certifications": list(certifications)}


ROUTE_EDUCATION = {"institution": "Lakeside State University", "degree": "BS", "field_of_study": "Business Administration", "graduation_date": "2015"}


class GeneralResumeRouteAppliesTheStatusRules(OwnershipTestCase):
    """The real /build-general-resume route, with the real token, a fresh in-memory database and the real saved-record endpoints. Only the
    model call is mocked (synthetic data)."""

    def setUp(self):
        super().setUp()
        for patcher in (mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "1000/60"}),
                        mock.patch.object(abuse_guard, "LIMITER", abuse_guard.SlidingWindowLimiter())):
            patcher.start()
            self.addCleanup(patcher.stop)
        abuse_guard.IN_FLIGHT.reset()

    def _build(self, saved_certification, generated_certifications):
        self.onboard(self.a)
        self.assertEqual(self.call("POST", "/education", self.a, json=ROUTE_EDUCATION).status_code, 200)
        self.assertEqual(self.call("POST", "/certifications", self.a, json=saved_certification).status_code, 200)
        with mock.patch("career.routes.build_general_resume", return_value={"resume_data": copy.deepcopy(_resume(generated_certifications))}):
            res = self.call("POST", "/build-general-resume", self.a, json={"name": "N", "contact": "c@example.com"})
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def test_a_punctuated_issuer_line_is_kept_by_the_route(self):
        body = self._build({"name": "First Aid Certification", "issuer": "No Valid Institute, Inc.", "date": "2024"},
                           ["First Aid Certification, No Valid Institute, Inc., 2024"])
        self.assertEqual(body["resume_data"]["certifications"], ["First Aid Certification, No Valid Institute, Inc., 2024"])
        self.assertEqual(body["credentials_removed"], [])

    def test_not_expired_is_removed_by_the_route_when_the_record_does_not_state_it(self):
        body = self._build({"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not provided, expired 2024"},
                           ["First Aid Certification, Not expired"])
        self.assertEqual(body["resume_data"]["certifications"], [])
        self.assertEqual(body["credentials_removed"], ["First Aid Certification, Not expired"])


class CheckIsIdempotentAfterTheFix(unittest.TestCase):
    def test_a_second_pass_over_the_kept_lines_removes_nothing(self):
        saved = cg.saved_credentials([], PUNCTUATED_ISSUER + NOT_CURRENT + NOT_PROVIDED_EXPIRED_IN_DATE)
        resume = {"education": [], "certifications": ["First Aid Certification, No Valid Institute, Inc., 2024",
                                                      "First Aid Certification, Not current",
                                                      "First Aid Certification, Not (not current)",
                                                      "First Aid Certification, Not expired"]}
        once, first_removed = cg.filter_credentials(resume, saved)
        twice, second_removed = cg.filter_credentials(once, saved)
        self.assertEqual(twice, once)
        self.assertEqual(second_removed, [])
        self.assertEqual(first_removed, ["First Aid Certification, Not (not current)", "First Aid Certification, Not expired"])


if __name__ == "__main__":
    unittest.main()
