"""#633 (contextual qualification status): a completed certification whose saved date is "Current" is not unfinished by that date alone.

The date "Current" on a certification means the credential is valid now. It is not an in-progress claim, so an earned certification with that
date keeps its completed line. In-progress and expected wording still means in progress, and "current student" on an education record is still
in progress. Fictional data only; no model, network or database.

Run from the backend folder:  python -m unittest tests.test_credentials_633 -v
"""
import copy
import unittest
from unittest import mock

from career import credential_guard as cg
from career import term_pipeline
from career.job_match import JobMatchError

FIRST_AID_CURRENT = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Current"}]
FIRST_AID_DATED = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "2024"}]
FIRST_AID_NO_DATE = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": None}]
FIRST_AID_EXPECTED = [{"name": "First Aid Certification", "issuer": "Example Safety Council", "date": "Expected 2027"}]
FIRST_AID_IN_PROGRESS_NAME = [{"name": "First Aid Certification (in progress)", "issuer": "Example Safety Council", "date": None}]
BA_CURRENT_DATE = [{"institution": "Example University", "degree": "Bachelor of Arts", "field_of_study": "Economics", "graduation_date": "Current"}]
BA_CURRENT_STUDENT = [{"institution": "Example University", "degree": "Bachelor of Arts, current student", "field_of_study": "Economics"}]


def cert_kept(line, certifications):
    out, removed = cg.filter_credentials({"education": [], "certifications": [line]}, cg.saved_credentials([], certifications))
    return out["certifications"] == [line] and removed == []


def edu_kept(line, education):
    out, removed = cg.filter_credentials({"education": [line], "certifications": []}, cg.saved_credentials(education, []))
    return out["education"] == [line] and removed == []


class CurrentDateOnACompletedCertificationIsKept(unittest.TestCase):
    """The reported case: an earned First Aid Certification with the date "Current" (red on the #632 predecessor)."""

    def test_the_completed_line_for_a_current_dated_certification_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification", FIRST_AID_CURRENT))

    def test_the_line_with_its_issuer_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification, Example Safety Council", FIRST_AID_CURRENT))

    def test_the_certified_wording_is_kept(self):
        self.assertTrue(cert_kept("Certified First Aid", FIRST_AID_CURRENT))

    def test_a_line_that_also_says_current_is_kept(self):
        self.assertTrue(cert_kept("First Aid Certification, Current", FIRST_AID_CURRENT))
        self.assertTrue(cert_kept("First Aid Certification (current)", FIRST_AID_CURRENT))


class EarnedCertificationPositiveControls(unittest.TestCase):
    """Legitimate omission of the date and an ordinary year keep the same line (green on the predecessor and after the fix)."""

    def test_the_line_is_kept_when_the_date_is_omitted(self):
        self.assertTrue(cert_kept("First Aid Certification", FIRST_AID_NO_DATE))
        self.assertTrue(cert_kept("First Aid Certification, Example Safety Council", FIRST_AID_NO_DATE))

    def test_the_line_is_kept_with_a_year(self):
        self.assertTrue(cert_kept("First Aid Certification", FIRST_AID_DATED))
        self.assertTrue(cert_kept("First Aid Certification, Example Safety Council, 2024", FIRST_AID_DATED))


class InProgressClaimsStillMatchTheRecord(unittest.TestCase):
    """Expected, pursuing and in-progress wording are real status, so a status claim must match the record (green on the predecessor and after)."""

    def test_an_expected_date_is_in_progress_and_a_completed_line_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification", FIRST_AID_EXPECTED))

    def test_an_expected_date_keeps_an_expected_line(self):
        self.assertTrue(cert_kept("First Aid Certification, Expected 2027", FIRST_AID_EXPECTED))

    def test_an_in_progress_name_is_in_progress_and_a_completed_line_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification", FIRST_AID_IN_PROGRESS_NAME))

    def test_an_in_progress_name_keeps_an_in_progress_line(self):
        self.assertTrue(cert_kept("First Aid Certification (in progress)", FIRST_AID_IN_PROGRESS_NAME))


class InProgressClaimForACompletedRecordIsRemoved(unittest.TestCase):
    """An in-progress claim is not a fact about a completed, current-dated record. The predecessor kept these (red on the predecessor)."""

    def test_an_in_progress_line_for_a_current_dated_completed_certification_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification (in progress)", FIRST_AID_CURRENT))

    def test_a_pursuing_line_for_a_current_dated_completed_certification_is_removed(self):
        self.assertFalse(cert_kept("Pursuing First Aid Certification", FIRST_AID_CURRENT))

    def test_an_expected_line_for_a_current_dated_completed_certification_is_removed(self):
        self.assertFalse(cert_kept("Expected First Aid Certification, Example Safety Council", FIRST_AID_CURRENT))


class OtherChecksStillApply(unittest.TestCase):
    """A current date on the record does not waive the type, issuer or invented-credential checks (green on the predecessor and after)."""

    def test_an_invented_issuer_is_removed(self):
        self.assertFalse(cert_kept("First Aid Certification, Example Training Board", FIRST_AID_CURRENT))

    def test_an_invented_credential_is_removed(self):
        self.assertFalse(cert_kept("Forklift Operator Certification", FIRST_AID_CURRENT))

    def test_a_license_is_not_a_certification_on_a_current_dated_record(self):
        self.assertFalse(cert_kept("Licensed First Aid", FIRST_AID_CURRENT))


class EducationCurrentStillMeansInProgress(unittest.TestCase):
    """Education is unchanged: "current student" and a current graduation date stay in progress (green on the predecessor and after)."""

    def test_a_completed_line_for_a_current_student_record_is_removed(self):
        self.assertFalse(edu_kept("Bachelor of Arts in Economics, Example University", BA_CURRENT_STUDENT))

    def test_a_current_student_line_is_kept(self):
        self.assertTrue(edu_kept("Bachelor of Arts in Economics, current student, Example University", BA_CURRENT_STUDENT))

    def test_a_completed_line_for_a_current_graduation_date_is_removed(self):
        self.assertFalse(edu_kept("Bachelor of Arts in Economics, Example University", BA_CURRENT_DATE))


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

    def test_the_earned_current_dated_certification_survives_both_paths(self):
        for planned in (False, True):
            with self.subTest(planned=planned):
                result = self._build({}, planned=planned, certifications=FIRST_AID_CURRENT)
                self.assertEqual(result["resume_data"]["certifications"], ["First Aid Certification, Example Safety Council"])
                self.assertEqual(result["credentials_removed"], [])

    def test_a_rewrite_that_adds_an_invented_credential_is_removed_and_the_earned_one_kept(self):
        for planned in (False, True):
            with self.subTest(planned=planned):
                result = self._build({"certifications": ["Forklift Operator Certification"]}, planned=planned, certifications=FIRST_AID_CURRENT)
                self.assertEqual(result["resume_data"]["certifications"], ["First Aid Certification, Example Safety Council"])
                self.assertEqual(result["credentials_removed"], ["Forklift Operator Certification"])

    def test_a_rewrite_that_marks_a_completed_current_dated_certification_in_progress_is_removed(self):
        for planned in (False, True):
            with self.subTest(planned=planned):
                result = self._build({"certifications": ["First Aid Certification (in progress), Example Safety Council"]}, planned=planned,
                                     certifications=FIRST_AID_CURRENT)
                self.assertEqual(result["resume_data"]["certifications"], ["First Aid Certification, Example Safety Council"])
                self.assertEqual(result["credentials_removed"], ["First Aid Certification (in progress), Example Safety Council"])


class TheCheckIsIdempotentWithCurrentDates(unittest.TestCase):
    def test_a_second_pass_over_the_output_removes_nothing(self):
        saved = cg.saved_credentials(BA_CURRENT_STUDENT, FIRST_AID_CURRENT)
        resume = {"education": ["Bachelor of Arts in Economics, current student, Example University"],
                  "certifications": ["First Aid Certification, Example Safety Council", "Pursuing First Aid Certification"]}
        once, first_removed = cg.filter_credentials(resume, saved)
        twice, second_removed = cg.filter_credentials(once, saved)
        self.assertEqual(twice, once)
        self.assertEqual(second_removed, [])
        self.assertEqual(first_removed, ["Pursuing First Aid Certification"])


if __name__ == "__main__":
    unittest.main()
