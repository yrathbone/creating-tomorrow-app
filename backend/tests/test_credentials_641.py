"""#641 (credential status fidelity, review-only): two approved corrections to the #640 credential check, with red/green controls.

1. A bare lapsed status needs affirmative evidence. A line that says "expired", "lapsed", "revoked", "inactive" or "ended" on its own is kept only
   when the same saved record states that word affirmatively in its own name or date. A negated occurrence ("Not expired") is not that
   evidence, so "First Aid Certification, expired" is removed for a record that says "Not expired" (review r5063589690).
2. A dotted acronym in a saved issuer is one identity. "Active S.A.F.E. Council" and "No Valid S.A.F.E. Institute" are removed whole, like their
   undotted forms, so "Active" and "No Valid" are not read as status (review r5063589695). An issuer that directly follows a negation word
   ("Not. Active S.A.F.E. Council") is not removed, so the negation keeps its meaning and is held or read as a status. The same holds for an
   undotted issuer, which #640 had let drop its negation.

Positive controls keep every faithful line and the #634 to #640 behavior. Nothing here verifies a status with an issuer, infers a date or adds
currency a record does not state. All records and identities are fictional. No model, network, database server or provider call is used.
Run from the backend folder:
    python -m unittest tests.test_credentials_641 -v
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

LAPSED_WORDS = ("expired", "lapsed", "revoked", "inactive", "ended")

# Saved records (fictional). The member's own words.
NOT_EXPIRED_IN_DATE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not expired"}]
EXPIRED_DATE_ONLY = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Expired 2024"}]
NOT_PROVIDED_EXPIRED_IN_DATE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not provided, expired 2024"}]
NOT_EXPIRED_THEN_EXPIRED_2023 = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not expired, expired 2023"}]
EXPIRED_NAME_NOT_PROVIDED_DATE = [{"name": "Expired First Aid Certification", "issuer": "Example Safety Council", "date": "Not provided"}]
NOT_EXPIRED_IN_NAME = [{"name": "First Aid Certification, Not expired", "issuer": "Example Safety Council", "date": "2024"}]
NOT_NOT_EXPIRED_IN_DATE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not not expired"}]
NON_EXPIRED_IN_DATE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Non-expired"}]
NO_LONGER_EXPIRED_IN_DATE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "No longer expired"}]
NEVER_EXPIRED_IN_DATE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Never expired"}]
EXPIRED_ISSUER_NOT_PROVIDED = [{"name": "First Aid Certification", "issuer": "Expired Foods Council", "date": "Not provided"}]
EXPIRED_ISSUER_2024 = [{"name": "First Aid Certification", "issuer": "Expired Foods Council", "date": "2024"}]

DOTTED_ACTIVE_ISSUER = [{"name": "First Aid Certification", "issuer": "Active S.A.F.E. Council", "date": "2024"}]
DOTTED_ACTIVE_ISSUER_NOT_ACTIVE = [{"name": "First Aid Certification", "issuer": "Active S.A.F.E. Council", "date": "Not active, 2024"}]
DOTTED_ACTIVE_ISSUER_NOT_CURRENT = [{"name": "First Aid Certification", "issuer": "Active S.A.F.E. Council", "date": "Not current"}]
DOTTED_NO_VALID_ISSUER = [{"name": "First Aid Certification", "issuer": "No Valid S.A.F.E. Institute", "date": "2024"}]
DOTTED_PUNCTUATED_ISSUER = [{"name": "First Aid Certification", "issuer": "Active S.A.F.E. Council, Ltd.", "date": "2024"}]
UNDOTTED_ISSUER = [{"name": "First Aid Certification", "issuer": "Active SAFE Council", "date": "2024"}]
UNDOTTED_SAFETY_ISSUER = [{"name": "First Aid Certification", "issuer": "Active Safety Council", "date": "2024"}]
UNDOTTED_SAFETY_NOT_PROVIDED = [{"name": "First Aid Certification", "issuer": "Active Safety Council", "date": "Not provided, 2024"}]
DOTTED_ACTIVE_ISSUER_NOT_PROVIDED = [{"name": "First Aid Certification", "issuer": "Active S.A.F.E. Council", "date": "Not provided, 2024"}]
NOT_CURRENT_ONLY = [{"name": "Forklift Certification", "issuer": "Example Freight Board", "date": "Not current"}]


def cert_kept(line, certifications):
    out, removed = cg.filter_credentials({"education": [], "certifications": [line]}, cg.saved_credentials([], certifications))
    return out["certifications"] == [line] and removed == []


class BareLapsedStatusNeedsAnAffirmativeRecord(unittest.TestCase):
    """Finding 1. Red on the #640 candidate: "expired" was kept because the record's negated "Not expired" supplied the word, and no status key
    was read from a bare lapsed claim."""

    def test_a_bare_lapsed_word_is_removed_when_the_record_only_negates_it(self):
        for word in LAPSED_WORDS:
            with self.subTest(word=word):
                certifications = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": f"Not {word}"}]
                self.assertFalse(cert_kept(f"First Aid Certification, {word}", certifications))

    def test_a_bare_lapsed_word_is_removed_for_the_reported_record_shape(self):
        self.assertFalse(cert_kept("First Aid Certification, expired", NOT_EXPIRED_IN_DATE))

    def test_a_bare_expired_is_removed_when_the_negation_sits_in_the_name(self):
        self.assertFalse(cert_kept("First Aid Certification, expired", NOT_EXPIRED_IN_NAME))

    def test_a_bare_expired_is_removed_when_the_record_is_a_double_negation(self):
        self.assertFalse(cert_kept("First Aid Certification, expired", NOT_NOT_EXPIRED_IN_DATE))

    def test_a_bare_expired_is_removed_for_a_non_negated_spelling_of_the_negation(self):
        self.assertFalse(cert_kept("First Aid Certification, expired", NON_EXPIRED_IN_DATE))

    def test_a_bare_expired_is_removed_when_the_record_says_no_longer_expired(self):
        self.assertFalse(cert_kept("First Aid Certification, expired", NO_LONGER_EXPIRED_IN_DATE))

    def test_a_bare_expired_is_removed_when_the_record_says_never_expired(self):
        self.assertFalse(cert_kept("First Aid Certification, expired", NEVER_EXPIRED_IN_DATE))

    def test_a_bare_expired_after_a_negated_expired_needs_its_own_affirmative_word(self):
        self.assertFalse(cert_kept("First Aid Certification, Not expired, expired", NOT_EXPIRED_IN_DATE))

    def test_a_bare_expired_from_the_issuer_is_removed_when_the_record_does_not_state_it(self):
        self.assertFalse(cert_kept("First Aid Certification, expired", EXPIRED_ISSUER_NOT_PROVIDED))


class AffirmativeLapsedStatusIsKept(unittest.TestCase):
    """Positive and boundary controls for finding 1. Each record states the word itself, affirmatively, in its own name or date, or the line
    states the negation the record states."""

    def test_a_bare_lapsed_word_is_kept_when_the_record_states_it_in_its_date(self):
        for word in LAPSED_WORDS:
            with self.subTest(word=word):
                certifications = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": f"{word.capitalize()} 2024"}]
                self.assertTrue(cert_kept(f"First Aid Certification, {word}", certifications))

    def test_a_bare_expired_is_kept_when_the_record_says_expired_in_its_date(self):
        self.assertTrue(cert_kept("First Aid Certification, Expired", EXPIRED_DATE_ONLY))

    def test_a_bare_expired_is_kept_when_the_record_says_expired_in_its_name(self):
        self.assertTrue(cert_kept("First Aid Certification, expired", EXPIRED_NAME_NOT_PROVIDED_DATE))

    def test_a_bare_expired_is_kept_beside_not_provided_in_the_same_record(self):
        self.assertTrue(cert_kept("First Aid Certification, Expired", NOT_PROVIDED_EXPIRED_IN_DATE))

    def test_a_bare_expired_is_kept_when_another_saved_record_states_it(self):
        self.assertTrue(cert_kept("First Aid Certification, expired", NOT_EXPIRED_IN_DATE + EXPIRED_DATE_ONLY))

    def test_a_not_expired_line_is_kept_when_the_same_record_states_it(self):
        self.assertTrue(cert_kept("First Aid Certification, Not expired", NOT_EXPIRED_IN_DATE))

    def test_a_not_expired_line_is_kept_when_the_record_states_it_in_its_name(self):
        self.assertTrue(cert_kept("First Aid Certification, Not expired", NOT_EXPIRED_IN_NAME))

    def test_a_negated_and_a_bare_expired_are_both_kept_when_the_record_states_both(self):
        self.assertTrue(cert_kept("First Aid Certification, Not expired, expired 2023", NOT_EXPIRED_THEN_EXPIRED_2023))

    def test_an_issuer_word_expired_is_one_identity_and_not_a_bare_claim(self):
        self.assertTrue(cert_kept("First Aid Certification, Expired Foods Council, 2024", EXPIRED_ISSUER_2024))

    def test_a_negated_expired_line_is_removed_for_a_record_whose_only_expired_word_is_its_issuer(self):
        self.assertFalse(cert_kept("First Aid Certification, Not expired", EXPIRED_ISSUER_NOT_PROVIDED))


class DottedAcronymIssuerIsOneIdentity(unittest.TestCase):
    """Finding 2. Red on the #640 candidate: the raw text kept "S.A.F.E.", so the issuer identity never matched and "Active" was read as a
    currency claim, removing a faithful line."""

    def test_a_dotted_acronym_issuer_with_a_currency_word_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification, Active S.A.F.E. Council, 2024", DOTTED_ACTIVE_ISSUER))

    def test_a_dotted_acronym_issuer_with_a_negator_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification, No Valid S.A.F.E. Institute, 2024", DOTTED_NO_VALID_ISSUER))

    def test_a_dotted_acronym_issuer_with_a_comma_and_a_suffix_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification, Active S.A.F.E. Council, Ltd., 2024", DOTTED_PUNCTUATED_ISSUER))

    def test_a_dotted_acronym_issuer_is_kept_when_the_line_writes_it_undotted(self):
        self.assertTrue(cert_kept("First Aid Certification, Active SAFE Council, 2024", DOTTED_ACTIVE_ISSUER))

    def test_an_undotted_acronym_issuer_is_kept_when_the_line_writes_it_dotted(self):
        self.assertTrue(cert_kept("First Aid Certification, Active S.A.F.E. Council, 2024", UNDOTTED_ISSUER))

    def test_a_dotted_acronym_issuer_is_kept_when_another_saved_record_is_present(self):
        self.assertTrue(cert_kept("First Aid Certification, Active S.A.F.E. Council, 2024", DOTTED_ACTIVE_ISSUER + NOT_CURRENT_ONLY))

    def test_a_dotted_acronym_issuer_still_keeps_a_negation_the_record_states(self):
        self.assertTrue(cert_kept("First Aid Certification, Active S.A.F.E. Council, Not current", DOTTED_ACTIVE_ISSUER_NOT_CURRENT))

    def test_a_standalone_active_is_still_a_currency_claim_next_to_a_dotted_issuer(self):
        self.assertFalse(cert_kept("First Aid Certification, Active, 2024", DOTTED_ACTIVE_ISSUER))

    def test_a_standalone_active_after_a_dotted_issuer_is_still_a_currency_claim(self):
        self.assertFalse(cert_kept("First Aid Certification, S.A.F.E. Council, Active", DOTTED_ACTIVE_ISSUER))


class NegationBeforeAnIssuerIsNotHidden(unittest.TestCase):
    """Boundary controls. An issuer that directly follows a negation word is not removed, so the negation keeps its meaning. The dotted form
    is the new match. The undotted form had no such guard on #640: "Not. Active Safety Council" dropped its "Not" with the issuer, so the
    undotted removal case is red on #640 and is a deliberate change from its kept result."""

    def test_a_negation_before_a_dotted_issuer_is_removed_when_the_record_does_not_state_it(self):
        self.assertFalse(cert_kept("First Aid Certification, Not. Active S.A.F.E. Council, 2024", DOTTED_ACTIVE_ISSUER_NOT_PROVIDED))

    def test_a_negation_before_a_dotted_issuer_is_kept_when_the_record_states_it(self):
        self.assertTrue(cert_kept("First Aid Certification, Not. Active S.A.F.E. Council, 2024", DOTTED_ACTIVE_ISSUER_NOT_ACTIVE))

    def test_a_compound_negation_before_a_parenthesized_dotted_issuer_is_held(self):
        self.assertFalse(cert_kept("First Aid Certification, Not (Active S.A.F.E. Council), 2024", DOTTED_ACTIVE_ISSUER_NOT_ACTIVE))

    def test_a_negation_before_an_undotted_issuer_is_removed_when_the_record_does_not_state_it(self):
        self.assertFalse(cert_kept("First Aid Certification, Not. Active Safety Council, 2024", UNDOTTED_SAFETY_NOT_PROVIDED))

    def test_a_negation_before_an_undotted_issuer_is_kept_when_the_record_states_it(self):
        records = [{"name": "First Aid Certification", "issuer": "Active Safety Council", "date": "Not active, 2024"}]
        self.assertTrue(cert_kept("First Aid Certification, Not. Active Safety Council, 2024", records))

    def test_an_issuer_after_a_clause_without_a_negation_is_kept_whole(self):
        self.assertTrue(cert_kept("First Aid Certification, Certified, Active S.A.F.E. Council, 2024", DOTTED_ACTIVE_ISSUER))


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

    def test_a_dotted_acronym_issuer_line_is_kept_on_both_paths(self):
        self._assert_both("First Aid Certification, Active S.A.F.E. Council, 2024", DOTTED_ACTIVE_ISSUER, "First Aid Certification", kept=True)

    def test_a_no_valid_dotted_acronym_issuer_line_is_kept_on_both_paths(self):
        self._assert_both("First Aid Certification, No Valid S.A.F.E. Institute, 2024", DOTTED_NO_VALID_ISSUER, "First Aid Certification",
                          kept=True)

    def test_a_bare_expired_line_is_removed_on_both_paths_when_the_record_says_not_expired(self):
        self._assert_both("First Aid Certification, expired", NOT_EXPIRED_IN_DATE, "First Aid Certification", kept=False)

    def test_a_negation_before_a_dotted_issuer_is_removed_on_both_paths(self):
        self._assert_both("First Aid Certification, Not. Active S.A.F.E. Council, 2024", DOTTED_ACTIVE_ISSUER_NOT_PROVIDED,
                          "First Aid Certification", kept=False)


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

    def test_a_dotted_acronym_issuer_line_is_kept_by_the_route(self):
        body = self._build({"name": "First Aid Certification", "issuer": "Active S.A.F.E. Council", "date": "2024"},
                           ["First Aid Certification, Active S.A.F.E. Council, 2024"])
        self.assertEqual(body["resume_data"]["certifications"], ["First Aid Certification, Active S.A.F.E. Council, 2024"])
        self.assertEqual(body["credentials_removed"], [])

    def test_a_bare_expired_line_is_removed_by_the_route_when_the_record_says_not_expired(self):
        body = self._build({"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Not expired"},
                           ["First Aid Certification, expired"])
        self.assertEqual(body["resume_data"]["certifications"], [])
        self.assertEqual(body["credentials_removed"], ["First Aid Certification, expired"])


class CheckIsIdempotentAfterTheFix(unittest.TestCase):
    def test_a_second_pass_over_the_kept_lines_removes_nothing(self):
        saved = cg.saved_credentials([], DOTTED_ACTIVE_ISSUER + NOT_EXPIRED_IN_DATE)
        resume = {"education": [], "certifications": ["First Aid Certification, Active S.A.F.E. Council, 2024",
                                                      "First Aid Certification, expired",
                                                      "First Aid Certification, Not. Active S.A.F.E. Council, 2024"]}
        once, first_removed = cg.filter_credentials(resume, saved)
        twice, second_removed = cg.filter_credentials(once, saved)
        self.assertEqual(twice, once)
        self.assertEqual(second_removed, [])
        self.assertEqual(first_removed, ["First Aid Certification, expired", "First Aid Certification, Not. Active S.A.F.E. Council, 2024"])


if __name__ == "__main__":
    unittest.main()
