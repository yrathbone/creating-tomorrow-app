"""#643 (one-word credential issuer that is a status word, review-only): one bounded correction with red/green controls.

Finding (preexisting P2, carried from #641 residual 1): a saved issuer that is one currency or lapsed word ("Active", "Expired") was removed from
a line wherever it appeared, so a bare status word beside it was never read as a claim. With the saved issuer "Active" and the date "Expired 2024",
the line "First Aid Certification, Active" was kept, though the record does not state that the credential is valid now. With the saved issuer
"Expired" and the date "Not expired, 2024", the line "First Aid Certification, Expired, 2024" was kept, though the record does not state that
the credential expired.

The correction: a one-word saved issuer that is a currency or lapsed word is removed from a line only where "from" or "by" introduces it, with
a space and nothing else between them. Anywhere else the word is read as a status claim, and the saved record must state it. The same rule applies
to the record's own name and date. Multi-word issuers, other one-word issuers, negation, punctuation and the dotted and undotted acronym rules are
unchanged. All records are fictional. No model, network, database server or provider call is used.
Run from the backend folder:
    python -m unittest tests.test_credentials_643 -v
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
ACTIVE_ISSUER_EXPIRED = [{"name": "First Aid Certification", "issuer": "Active", "date": "Expired 2024"}]
ACTIVE_ISSUER_NO_STATUS = [{"name": "First Aid Certification", "issuer": "Active", "date": "2024"}]
ACTIVE_ISSUER_ACTIVE = [{"name": "First Aid Certification", "issuer": "Active", "date": "Active 2024"}]
ACTIVE_ISSUER_NOT_ACTIVE = [{"name": "First Aid Certification", "issuer": "Active", "date": "Not active, 2024"}]
EXPIRED_ISSUER_NOT_EXPIRED = [{"name": "First Aid Certification", "issuer": "Expired", "date": "Not expired, 2024"}]
EXPIRED_ISSUER_EXPIRED = [{"name": "First Aid Certification", "issuer": "Expired", "date": "Expired 2024"}]
GOOGLE_ISSUER = [{"name": "First Aid Certification", "issuer": "Google", "date": "2024"}]
MULTI_WORD_NOT_ACTIVE = [{"name": "First Aid Certification", "issuer": "Active S.A.F.E. Council", "date": "Not active, 2024"}]

# A bare status word beside a status-word issuer, with each clause break a line can put between them. Each one is a claim (#643).
ACTIVE_CLAIM_LINES = [
    "First Aid Certification, Active, 2024",
    "First Aid Certification; Active; 2024",
    "First Aid Certification: Active: 2024",
    "First Aid Certification - Active - 2024",
    "First Aid Certification / Active / 2024",
    "First Aid Certification | Active | 2024",
    "First Aid Certification (Active) 2024",
]
EXPIRED_CLAIM_LINES = [line.replace("Active", "Expired") for line in ACTIVE_CLAIM_LINES]


def cert_kept(line, certifications):
    out, removed = cg.filter_credentials({"education": [], "certifications": [line]}, cg.saved_credentials([], certifications))
    return out["certifications"] == [line] and removed == []


class BareStatusBesideAOneWordStatusIssuerIsAClaim(unittest.TestCase):
    """Red on the #642 candidate: the one-word issuer was removed from every line, so the bare status word was never read as a claim."""

    def test_a_bare_active_is_a_claim_when_the_record_says_expired(self):
        self.assertFalse(cert_kept("First Aid Certification, Active, 2024", ACTIVE_ISSUER_EXPIRED))

    def test_a_bare_active_is_a_claim_when_the_record_states_no_status(self):
        self.assertFalse(cert_kept("First Aid Certification, Active, 2024", ACTIVE_ISSUER_NO_STATUS))

    def test_every_clause_break_before_a_bare_active_leaves_it_as_a_claim(self):
        for line in ACTIVE_CLAIM_LINES:
            with self.subTest(line=line):
                self.assertFalse(cert_kept(line, ACTIVE_ISSUER_EXPIRED))

    def test_a_bare_expired_is_a_claim_when_the_record_says_not_expired(self):
        self.assertFalse(cert_kept("First Aid Certification, Expired, 2024", EXPIRED_ISSUER_NOT_EXPIRED))

    def test_every_clause_break_before_a_bare_expired_leaves_it_as_a_claim(self):
        for line in EXPIRED_CLAIM_LINES:
            with self.subTest(line=line):
                self.assertFalse(cert_kept(line, EXPIRED_ISSUER_NOT_EXPIRED))

    def test_a_second_bare_status_is_a_claim_even_after_a_contextual_issuer(self):
        # Only the occurrence that "from" introduces is the issuer. The later "Active" is a claim, and the record says expired.
        self.assertFalse(cert_kept("First Aid Certification from Active; Active 2024", ACTIVE_ISSUER_EXPIRED))

    def test_a_context_word_separated_by_punctuation_does_not_introduce_the_issuer(self):
        # Deliberate conservative boundary (#643): "from:" and "by;" do not introduce an issuer in the same clause, so the word is a claim.
        self.assertFalse(cert_kept("First Aid Certification from: Active, 2024", ACTIVE_ISSUER_EXPIRED))
        self.assertFalse(cert_kept("First Aid Certification by; Active, 2024", ACTIVE_ISSUER_EXPIRED))


class IssuerContextAndSupportedStatusesAreKept(unittest.TestCase):
    """Positive controls. The issuer introduced by "from" or "by" is kept, and a status the record itself states is kept."""

    def test_a_one_word_status_issuer_introduced_by_from_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification from Active, 2024", ACTIVE_ISSUER_EXPIRED))

    def test_a_one_word_status_issuer_introduced_by_by_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification by Expired, 2024", EXPIRED_ISSUER_NOT_EXPIRED))

    def test_a_bare_active_is_kept_when_the_record_states_active(self):
        self.assertTrue(cert_kept("First Aid Certification, Active, 2024", ACTIVE_ISSUER_ACTIVE))

    def test_a_bare_expired_is_kept_when_the_record_states_expired(self):
        self.assertTrue(cert_kept("First Aid Certification, Expired, 2024", EXPIRED_ISSUER_EXPIRED))

    def test_a_negated_status_is_kept_when_the_record_states_it(self):
        self.assertTrue(cert_kept("First Aid Certification, Not active, 2024", ACTIVE_ISSUER_NOT_ACTIVE))

    def test_a_negation_directly_before_a_one_word_status_issuer_is_kept_when_the_record_states_it(self):
        self.assertTrue(cert_kept("First Aid Certification, Not. Active, 2024", ACTIVE_ISSUER_NOT_ACTIVE))

    def test_a_non_status_one_word_issuer_is_still_removed_whole(self):
        # Unchanged: an issuer that is not a status word is matched and removed as before, wherever it appears.
        self.assertTrue(cert_kept("First Aid Certification, Google, 2024", GOOGLE_ISSUER))

    def test_a_multi_word_issuer_that_contains_a_status_word_is_unchanged(self):
        self.assertTrue(cert_kept("First Aid Certification, Active S.A.F.E. Council, 2024", MULTI_WORD_NOT_ACTIVE))
        self.assertFalse(cert_kept("First Aid Certification; Active; S.A.F.E. Council; 2024", MULTI_WORD_NOT_ACTIVE))


class BuildPathAppliesTheSameRule(unittest.TestCase):
    """The same rule on the tailored build, on both the no-plan and the planned path (synthetic records and mocked model steps)."""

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

    def test_a_bare_active_beside_a_one_word_active_issuer_is_removed_on_both_paths(self):
        self._assert_both("First Aid Certification, Active, 2024", ACTIVE_ISSUER_EXPIRED, "First Aid Certification", kept=False)

    def test_a_bare_expired_beside_a_one_word_expired_issuer_is_removed_on_both_paths(self):
        self._assert_both("First Aid Certification, Expired, 2024", EXPIRED_ISSUER_NOT_EXPIRED, "First Aid Certification", kept=False)

    def test_an_issuer_introduced_by_from_is_kept_on_both_paths(self):
        self._assert_both("First Aid Certification from Active, 2024", ACTIVE_ISSUER_EXPIRED, "First Aid Certification", kept=True)


ROUTE_EDUCATION = {"institution": "Lakeside State University", "degree": "BS", "field_of_study": "Business Administration", "graduation_date": "2015"}


def _resume(certifications):
    return {"name": "N", "contact": "c", "headline": "Shift lead", "summary": "Runs a warehouse team.", "skills": [],
            "experience": [{"title": "Shift Lead", "subtitle": "Harbor Logistics \u2014 2016 \u2013 2020", "bullets": ["Led a team of six."]}],
            "education": ["BS in Business Administration, Lakeside State University, 2015"], "certifications": list(certifications)}


class GeneralResumeRouteAppliesTheSameRule(OwnershipTestCase):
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

    def test_a_bare_active_beside_a_one_word_active_issuer_is_removed_by_the_route(self):
        line = "First Aid Certification, Active, 2024"
        body = self._build({"name": "First Aid Certification", "issuer": "Active", "date": "Expired 2024"}, [line])
        self.assertEqual(body["resume_data"]["certifications"], [])
        self.assertEqual(body["credentials_removed"], [line])

    def test_a_bare_expired_beside_a_one_word_expired_issuer_is_removed_by_the_route(self):
        line = "First Aid Certification, Expired, 2024"
        body = self._build({"name": "First Aid Certification", "issuer": "Expired", "date": "Not expired, 2024"}, [line])
        self.assertEqual(body["resume_data"]["certifications"], [])
        self.assertEqual(body["credentials_removed"], [line])

    def test_an_issuer_introduced_by_from_is_kept_by_the_route(self):
        line = "First Aid Certification from Active, 2024"
        body = self._build({"name": "First Aid Certification", "issuer": "Active", "date": "Expired 2024"}, [line])
        self.assertEqual(body["resume_data"]["certifications"], [line])
        self.assertEqual(body["credentials_removed"], [])


class CheckIsIdempotentAfterTheCorrection(unittest.TestCase):
    def test_a_second_pass_over_the_kept_and_removed_lines_changes_nothing(self):
        saved = cg.saved_credentials([], ACTIVE_ISSUER_EXPIRED)
        resume = {"education": [], "certifications": ["First Aid Certification from Active, 2024", "First Aid Certification, Active, 2024"]}
        once, first_removed = cg.filter_credentials(resume, saved)
        twice, second_removed = cg.filter_credentials(once, saved)
        self.assertEqual(twice, once)
        self.assertEqual(second_removed, [])
        self.assertEqual(first_removed, ["First Aid Certification, Active, 2024"])


if __name__ == "__main__":
    unittest.main()
