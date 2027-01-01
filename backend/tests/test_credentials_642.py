"""#642 (credential issuer clause-boundary fidelity, review-only): one bounded correction to the #641 issuer matching, with red/green controls.

Review r5063705002 (P2): dotted-acronym normalization let a saved issuer match across a clause break that the saved issuer does not contain. With
the saved issuer "Active S.A.F.E. Council" and the date "Not active, 2024", the line "First Aid Certification; Active; S.A.F.E. Council; 2024" was
kept, because the match removed the standalone "Active" clause, which is a currency claim the record does not state.

The correction: inside a saved issuer, a status word (a currency word, a lapsed word, a negator or a temporal extender) is not separated from the
rest of the issuer by a clause break (a comma, semicolon, colon, slash, pipe, bracket or spaced dash) unless the saved issuer has that punctuation
itself. Faithful issuer names still match with their own punctuation, dotted and undotted acronyms are one identity, and any other separator is
read as before. Nothing here verifies a status with an issuer, infers a date or adds currency a record does not state. All records and identities
are fictional. No model, network, database server or provider call is used.
Run from the backend folder:
    python -m unittest tests.test_credentials_642 -v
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
REPORTED_NOT_ACTIVE = [{"name": "First Aid Certification", "issuer": "Active S.A.F.E. Council", "date": "Not active, 2024"}]
REPORTED_NO_STATUS = [{"name": "First Aid Certification", "issuer": "Active S.A.F.E. Council", "date": "2024"}]
SAFE_ACTIVE_NOT_ACTIVE = [{"name": "First Aid Certification", "issuer": "Safe Active Council", "date": "Not active, 2024"}]
COMMA_IN_ISSUER = [{"name": "First Aid Certification", "issuer": "Active, Safety Council", "date": "2024"}]
UNPUNCTUATED_ISSUER = [{"name": "First Aid Certification", "issuer": "Active Safety Council Ltd", "date": "2024"}]
UNDOTTED_ISSUER = [{"name": "First Aid Certification", "issuer": "Active SAFE Council", "date": "Not active, 2024"}]
SAFETY_NOT_PROVIDED = [{"name": "First Aid Certification", "issuer": "Safety Council", "date": "Not provided"}]

# The exact reported line, and the same issuer rendered with each clause break a status word must not be split from.
REPORTED_LINE = "First Aid Certification; Active; S.A.F.E. Council; 2024"
SPLIT_LINES = [
    "First Aid Certification; Active; S.A.F.E. Council; 2024",
    "First Aid Certification, Active, S.A.F.E. Council, 2024",
    "First Aid Certification: Active: S.A.F.E. Council, 2024",
    "First Aid Certification, Active/S.A.F.E. Council, 2024",
    "First Aid Certification, Active - S.A.F.E. Council, 2024",
    "First Aid Certification, Active (S.A.F.E. Council), 2024",
    "First Aid Certification, (Active) S.A.F.E. Council, 2024",
    "First Aid Certification, Active | S.A.F.E. Council, 2024",
]


def cert_kept(line, certifications):
    out, removed = cg.filter_credentials({"education": [], "certifications": [line]}, cg.saved_credentials([], certifications))
    return out["certifications"] == [line] and removed == []


class StatusWordIsNotSplitFromItsIssuerByAClauseBreak(unittest.TestCase):
    """Finding r5063705002. Red on the #641 candidate: the identity match crossed the semicolons, so "Active" was removed as issuer text."""

    def test_the_reported_line_is_removed_when_the_record_states_not_active(self):
        self.assertFalse(cert_kept(REPORTED_LINE, REPORTED_NOT_ACTIVE))

    def test_the_reported_line_is_removed_when_the_record_states_no_status(self):
        self.assertFalse(cert_kept(REPORTED_LINE, REPORTED_NO_STATUS))

    def test_every_clause_break_between_a_status_word_and_its_issuer_leaves_the_status_as_a_claim(self):
        for line in SPLIT_LINES:
            with self.subTest(line=line):
                self.assertFalse(cert_kept(line, REPORTED_NOT_ACTIVE))

    def test_a_status_word_split_from_an_issuer_word_inside_the_issuer_is_a_claim(self):
        self.assertFalse(cert_kept("First Aid Certification; Safe; Active Council; 2024", SAFE_ACTIVE_NOT_ACTIVE))

    def test_a_split_status_word_is_a_claim_even_when_the_issuer_is_undotted(self):
        self.assertFalse(cert_kept("First Aid Certification; Active; SAFE Council; 2024", UNDOTTED_ISSUER))


class FaithfulIssuerIdentityIsKept(unittest.TestCase):
    """Positive controls. The faithful issuer is kept on the same records, with its own punctuation, its dotted or undotted acronym, and a clause
    break before it (which does not split the issuer)."""

    def test_a_faithful_issuer_is_kept_after_a_semicolon_clause_break(self):
        self.assertTrue(cert_kept("First Aid Certification; Active S.A.F.E. Council; 2024", REPORTED_NO_STATUS))

    def test_a_faithful_issuer_is_kept_on_the_record_that_states_not_active(self):
        self.assertTrue(cert_kept("First Aid Certification, Active S.A.F.E. Council, 2024", REPORTED_NOT_ACTIVE))

    def test_a_faithful_dotted_issuer_is_kept_when_the_line_writes_it_undotted(self):
        self.assertTrue(cert_kept("First Aid Certification, Active SAFE Council, 2024", REPORTED_NOT_ACTIVE))

    def test_a_faithful_undotted_issuer_is_kept_when_the_line_writes_it_dotted(self):
        self.assertTrue(cert_kept("First Aid Certification, Active S.A.F.E. Council, 2024", UNDOTTED_ISSUER))

    def test_punctuation_the_saved_issuer_has_is_kept_inside_the_issuer(self):
        self.assertTrue(cert_kept("First Aid Certification, Active, Safety Council, 2024", COMMA_IN_ISSUER))

    def test_a_clause_break_the_saved_issuer_does_not_have_is_not_issuer_text(self):
        self.assertFalse(cert_kept("First Aid Certification; Active; Safety Council; 2024", COMMA_IN_ISSUER))

    def test_a_saved_issuer_without_punctuation_is_kept_with_a_comma_the_line_adds_after_a_non_status_word(self):
        self.assertTrue(cert_kept("First Aid Certification, Active Safety Council, Ltd, 2024", UNPUNCTUATED_ISSUER))

    def test_a_comma_the_line_adds_after_a_status_word_the_issuer_lacks_leaves_the_status_as_a_claim(self):
        # Deliberate conservative boundary (#642): the comma sits between a status word and the rest of the issuer, and the saved issuer has none.
        self.assertFalse(cert_kept("First Aid Certification, Active, Safety Council Ltd, 2024", UNPUNCTUATED_ISSUER))

    def test_a_non_status_issuer_is_still_kept_when_a_clause_break_precedes_it(self):
        # Unchanged from #637 to #641: an issuer with no status word is matched whole, and the line keeps its other words.
        self.assertTrue(cert_kept("First Aid Certification; Safety Council", SAFETY_NOT_PROVIDED))


class NegationBeforeTheIssuerStillHolds(unittest.TestCase):
    """Unchanged controls. A negation that directly precedes the issuer keeps its meaning, with or without a clause break."""

    def test_a_negation_with_a_clause_break_before_a_dotted_issuer_is_held_when_the_record_does_not_state_it(self):
        records = [{"name": "First Aid Certification", "issuer": "Active S.A.F.E. Council", "date": "Not provided, 2024"}]
        self.assertFalse(cert_kept("First Aid Certification; Not. Active S.A.F.E. Council; 2024", records))

    def test_a_negation_directly_before_a_dotted_issuer_is_kept_when_the_record_states_it(self):
        self.assertTrue(cert_kept("First Aid Certification, Not. Active S.A.F.E. Council, 2024", REPORTED_NOT_ACTIVE))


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

    def test_the_reported_line_is_removed_on_both_paths(self):
        self._assert_both(REPORTED_LINE, REPORTED_NOT_ACTIVE, "First Aid Certification", kept=False)

    def test_a_status_split_by_a_comma_inside_the_issuer_is_removed_on_both_paths(self):
        self._assert_both("First Aid Certification, Active, S.A.F.E. Council, 2024", REPORTED_NOT_ACTIVE, "First Aid Certification", kept=False)

    def test_a_faithful_dotted_issuer_line_is_kept_on_both_paths(self):
        self._assert_both("First Aid Certification, Active S.A.F.E. Council, 2024", REPORTED_NOT_ACTIVE, "First Aid Certification", kept=True)

    def test_a_faithful_issuer_after_a_semicolon_is_kept_on_both_paths(self):
        self._assert_both("First Aid Certification; Active S.A.F.E. Council; 2024", REPORTED_NO_STATUS, "First Aid Certification", kept=True)


def _resume(certifications):
    return {"name": "N", "contact": "c", "headline": "Shift lead", "summary": "Runs a warehouse team.", "skills": [],
            "experience": [{"title": "Shift Lead", "subtitle": "Harbor Logistics \u2014 2016 \u2013 2020", "bullets": ["Led a team of six."]}],
            "education": ["BS in Business Administration, Lakeside State University, 2015"], "certifications": list(certifications)}


ROUTE_EDUCATION = {"institution": "Lakeside State University", "degree": "BS", "field_of_study": "Business Administration", "graduation_date": "2015"}


class GeneralResumeRouteAppliesTheIssuerBoundaryRule(OwnershipTestCase):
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

    def test_the_reported_line_is_removed_by_the_route(self):
        body = self._build({"name": "First Aid Certification", "issuer": "Active S.A.F.E. Council", "date": "Not active, 2024"}, [REPORTED_LINE])
        self.assertEqual(body["resume_data"]["certifications"], [])
        self.assertEqual(body["credentials_removed"], [REPORTED_LINE])

    def test_a_faithful_dotted_issuer_line_is_kept_by_the_route(self):
        body = self._build({"name": "First Aid Certification", "issuer": "Active S.A.F.E. Council", "date": "2024"},
                           ["First Aid Certification, Active S.A.F.E. Council, 2024"])
        self.assertEqual(body["resume_data"]["certifications"], ["First Aid Certification, Active S.A.F.E. Council, 2024"])
        self.assertEqual(body["credentials_removed"], [])


class CheckIsIdempotentAfterTheCorrection(unittest.TestCase):
    def test_a_second_pass_over_the_kept_and_removed_lines_changes_nothing(self):
        saved = cg.saved_credentials([], REPORTED_NOT_ACTIVE)
        resume = {"education": [], "certifications": ["First Aid Certification, Active S.A.F.E. Council, 2024", REPORTED_LINE,
                                                      "First Aid Certification, Active SAFE Council, 2024"]}
        once, first_removed = cg.filter_credentials(resume, saved)
        twice, second_removed = cg.filter_credentials(once, saved)
        self.assertEqual(twice, once)
        self.assertEqual(second_removed, [])
        self.assertEqual(first_removed, [REPORTED_LINE])


if __name__ == "__main__":
    unittest.main()
