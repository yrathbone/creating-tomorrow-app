"""#639 (credential status fidelity, review-only): two approved corrections to the #634 to #638 credential check, with red/green controls.

1. A double negation is never a supported status ("Not not current", "No longer not valid"). Two negations reverse the member's own words,
   so the line is removed, whatever the saved record says (the #637 review finding).
2. A negative currency claim ("Not current", "No longer valid", "Never active", "Non-current") is kept only when the same saved record states it in
   its own name or date. A bare "not" in another field ("Not provided") is not a status, so it cannot support "Not current" (the #637 review
   finding).

Positive controls keep every faithful restatement, the member's own "Not provided" wording, the earned line without a status, and the current
self-report. The #634 to #637 controls still apply. Nothing here verifies a status with an issuer, infers a date or adds currency a record does
not state. All records and identities are fictional. No model, network, database server or provider call is used. Run from the backend folder:
    python -m unittest tests.test_credentials_639 -v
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

# Saved records (fictional). The member's own words; the issuer is a fictional council.
NOT_CURRENT = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not current"}]
NOT_PROVIDED = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not provided"}]
NO_STATUS = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "2024"}]
NOT_IN_ISSUER = [{"name": "First Aid Certification", "issuer": "Not Recognized Council", "date": "2024"}]
NOT_IN_NAME = [{"name": "Not current First Aid Certification", "issuer": "Example Safety Council", "date": "2024"}]
NO_LONGER_VALID = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "No longer valid"}]
NEVER_ACTIVE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Never active"}]
NOT_CURRENTLY_VALID = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not currently valid"}]
NON_CURRENT = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Non-current"}]
CURRENT_SELF_REPORT = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Current"}]
NOT_CURRENT_AND_NOT_ACTIVE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not current, not active"}]
NO_LONGER_VALID_AND_NOT_CURRENT = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "No longer valid, not current"}]
DOUBLE_NEGATED_RECORD = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not not current"}]
ISSUER_WITH_NEGATION = [{"name": "First Aid Certification", "issuer": "No Valid Institute", "date": "Not current"}]


def cert_kept(line, certifications):
    out, removed = cg.filter_credentials({"education": [], "certifications": [line]}, cg.saved_credentials([], certifications))
    return out["certifications"] == [line] and removed == []


class DoubleNegationIsRemoved(unittest.TestCase):
    """Review finding. Red on the #638 predecessor: "Not not current" was kept for a record that says "Not current"."""

    def test_not_not_current_is_removed_for_a_not_current_record(self):
        self.assertFalse(cert_kept("First Aid Certification, Not not current", NOT_CURRENT))

    def test_not_not_current_is_removed_for_a_current_self_report(self):
        self.assertFalse(cert_kept("First Aid Certification, Not not current", CURRENT_SELF_REPORT))

    def test_not_not_current_is_removed_when_the_record_shows_both_negations(self):
        self.assertFalse(cert_kept("First Aid Certification, Not not current", NOT_CURRENT_AND_NOT_ACTIVE))

    def test_no_longer_not_valid_is_removed_when_the_record_shows_every_word(self):
        self.assertFalse(cert_kept("First Aid Certification, No longer not valid", NO_LONGER_VALID_AND_NOT_CURRENT))

    def test_a_double_negation_followed_by_a_positive_claim_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification, Not not current, Current", NOT_CURRENT))

    def test_a_double_negation_in_the_record_does_not_support_a_single_negation_line(self):
        self.assertFalse(cert_kept("First Aid Certification, Not current", DOUBLE_NEGATED_RECORD))


class NegativeStatusNeedsItsOwnRecord(unittest.TestCase):
    """Review finding. Red on the #638 predecessor: "Not current" was kept for a record that says "Not provided"."""

    def test_not_current_is_removed_when_the_record_says_not_provided(self):
        self.assertFalse(cert_kept("First Aid Certification, Not current", NOT_PROVIDED))

    def test_not_current_is_removed_when_not_appears_only_in_the_issuer(self):
        self.assertFalse(cert_kept("First Aid Certification, Not current", NOT_IN_ISSUER))

    def test_not_current_is_removed_when_the_record_has_no_status(self):
        self.assertFalse(cert_kept("First Aid Certification, Not current", NO_STATUS))

    def test_no_longer_valid_is_removed_when_the_record_says_not_provided(self):
        self.assertFalse(cert_kept("First Aid Certification, No longer valid", NOT_PROVIDED))

    def test_a_negated_issuer_name_does_not_make_a_negative_status_claim(self):
        self.assertFalse(cert_kept("First Aid Certification, No Valid Institute, Not current", NOT_IN_ISSUER))


class NegativeStatusRestatedFromItsOwnRecordIsKept(unittest.TestCase):
    """Positive controls. The same record states the negative status in its own name or date, so the restatement is kept."""

    def test_not_current_is_kept_when_the_same_record_states_it_in_the_date(self):
        self.assertTrue(cert_kept("First Aid Certification, Not current", NOT_CURRENT))

    def test_not_current_is_kept_when_the_same_record_states_it_in_the_name(self):
        self.assertTrue(cert_kept("First Aid Certification, Not current", NOT_IN_NAME))

    def test_no_longer_valid_is_kept_when_the_record_states_it(self):
        self.assertTrue(cert_kept("First Aid Certification, No longer valid", NO_LONGER_VALID))

    def test_never_active_is_kept_when_the_record_states_it(self):
        self.assertTrue(cert_kept("First Aid Certification, Never active", NEVER_ACTIVE))

    def test_not_currently_valid_is_kept_when_the_record_states_it(self):
        self.assertTrue(cert_kept("First Aid Certification, Not currently valid", NOT_CURRENTLY_VALID))

    def test_non_current_is_kept_when_the_record_states_it(self):
        self.assertTrue(cert_kept("First Aid Certification, Non-current", NON_CURRENT))

    def test_a_negated_issuer_name_is_kept_when_the_record_states_the_status(self):
        self.assertTrue(cert_kept("First Aid Certification, No Valid Institute, Not current", ISSUER_WITH_NEGATION))


class UnknownAndEarnedStatusArePreserved(unittest.TestCase):
    """The member's own unknown wording and the earned line without a status are kept, and nothing is promoted or demoted."""

    def test_not_provided_is_kept_when_the_record_says_the_same(self):
        self.assertTrue(cert_kept("First Aid Certification, Not provided", NOT_PROVIDED))

    def test_an_earned_line_without_a_status_is_kept_for_a_not_provided_record(self):
        self.assertTrue(cert_kept("First Aid Certification", NOT_PROVIDED))

    def test_an_earned_line_without_a_status_is_kept_for_a_not_current_record(self):
        self.assertTrue(cert_kept("First Aid Certification", NOT_CURRENT))

    def test_a_current_self_report_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification, Current", CURRENT_SELF_REPORT))


class NegationIsNeverAPositiveCurrencyClaim(unittest.TestCase):
    """Adversarial controls from #637, still in force after the fix."""

    def test_a_positive_current_after_a_negated_current_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification, Not current, Current", NOT_CURRENT))

    def test_a_positive_valid_after_a_negated_current_in_the_same_clause_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification, Not current and valid", NOT_CURRENT))

    def test_a_currently_claim_is_removed_for_a_not_current_record(self):
        self.assertFalse(cert_kept("Currently certified in First Aid Certification", NOT_CURRENT))

    def test_a_current_claim_is_removed_for_a_not_provided_record(self):
        self.assertFalse(cert_kept("First Aid Certification, Current", NOT_PROVIDED))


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

    def test_a_not_current_restatement_is_kept_on_both_paths(self):
        self._assert_both("First Aid Certification, Not current", NOT_CURRENT, "First Aid Certification, Not current", kept=True)

    def test_a_not_current_line_is_removed_for_a_not_provided_record_on_both_paths(self):
        self._assert_both("First Aid Certification, Not current", NOT_PROVIDED, "First Aid Certification", kept=False)

    def test_a_double_negation_is_removed_on_both_paths(self):
        self._assert_both("First Aid Certification, Not not current", NOT_CURRENT, "First Aid Certification", kept=False)


ROUTE_EDUCATION = {"institution": "Lakeside State University", "degree": "BS", "field_of_study": "Business Administration", "graduation_date": "2015"}
ROUTE_EDUCATION_LINE = "BS in Business Administration, Lakeside State University, 2015"


def _resume(certifications):
    return {"name": "N", "contact": "c", "headline": "Shift lead", "summary": "Runs a warehouse team.", "skills": [],
            "experience": [{"title": "Shift Lead", "subtitle": "Harbor Logistics \u2014 2016 \u2013 2020", "bullets": ["Led a team of six."]}],
            "education": [ROUTE_EDUCATION_LINE], "certifications": list(certifications)}


class GeneralResumeRouteAppliesTheStatusRules(OwnershipTestCase):
    """The real /build-general-resume route, with the real token, a fresh in-memory database and the real saved-record endpoints. Only the
    model call is mocked (synthetic data, #639)."""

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

    def test_a_double_negation_is_removed_by_the_route_and_not_stored(self):
        body = self._build({"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not current"},
                           ["First Aid Certification, Not not current"])
        self.assertEqual(body["resume_data"]["certifications"], [])
        self.assertEqual(body["credentials_removed"], ["First Aid Certification, Not not current"])
        stored = self.call("GET", "/resume-versions", self.a).json()
        self.assertEqual(stored[0]["resume_data"]["certifications"], [])

    def test_a_not_current_line_is_removed_by_the_route_when_the_record_says_not_provided(self):
        body = self._build({"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not provided"},
                           ["First Aid Certification, Not current"])
        self.assertEqual(body["resume_data"]["certifications"], [])
        self.assertEqual(body["credentials_removed"], ["First Aid Certification, Not current"])

    def test_a_not_current_restatement_is_kept_by_the_route_when_the_record_says_it(self):
        body = self._build({"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not current"},
                           ["First Aid Certification, Not current"])
        self.assertEqual(body["resume_data"]["certifications"], ["First Aid Certification, Not current"])
        self.assertEqual(body["credentials_removed"], [])

    def test_a_not_provided_restatement_is_kept_by_the_route_when_the_record_says_the_same(self):
        body = self._build({"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not provided"},
                           ["First Aid Certification, Not provided"])
        self.assertEqual(body["resume_data"]["certifications"], ["First Aid Certification, Not provided"])
        self.assertEqual(body["credentials_removed"], [])


class CheckIsIdempotentAfterTheFix(unittest.TestCase):
    def test_a_second_pass_over_the_kept_lines_removes_nothing(self):
        saved = cg.saved_credentials([], NOT_PROVIDED + NOT_CURRENT)
        resume = {"education": [], "certifications": ["First Aid Certification, Not not current",
                                                      "First Aid Certification, Not current",
                                                      "First Aid Certification, Not provided"]}
        once, first_removed = cg.filter_credentials(resume, saved)
        twice, second_removed = cg.filter_credentials(once, saved)
        self.assertEqual(twice, once)
        self.assertEqual(second_removed, [])
        self.assertEqual(first_removed, ["First Aid Certification, Not not current"])


if __name__ == "__main__":
    unittest.main()
