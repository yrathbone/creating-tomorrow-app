"""#631 (N10 / N10G): a generated resume may name an education entry or certification only when the member's own saved record supports it.

Found in the pilot run (#629): with a mocked model answer that invents them, the targeted resume kept "Forklift Operator Certification"
and "Bachelor of Science in Logistics", and the general resume kept both too. The member's profile had neither. Real credentials that
are worded differently (abbreviations, an acronym, "Certified ..." wording) must still be kept. Fictional data only.

Run from the backend folder:  python -m unittest tests.test_credentials_631 -v
"""
import copy
import io
import os
import unittest
from unittest import mock

from docx import Document

import abuse_guard
import resume_builder as rb
from career import credential_guard as cg
from career import term_pipeline
from career.job_match import JobMatchError
from tests.test_ownership import OwnershipTestCase

EDUCATION = [{"institution": "Lakeside State University", "degree": "BS", "field_of_study": "Business Administration", "graduation_date": "2015"}]
CERTIFICATIONS = [{"name": "Project Management Professional (PMP)", "issuer": "Project Management Institute", "date": "2019"}]
SAVED = cg.saved_credentials(EDUCATION, CERTIFICATIONS)


def resume_with(education=(), certifications=()):
    return {"name": "N", "contact": "c", "headline": "Shift lead", "summary": "Runs a warehouse team.", "skills": [],
            "experience": [{"title": "Shift Lead", "subtitle": "Harbor Logistics — 2016 – 2020", "bullets": ["Led a team of six."]}],
            "education": list(education), "certifications": list(certifications)}


def kept_and_removed(education=(), certifications=()):
    out, removed = cg.filter_credentials(resume_with(education, certifications), SAVED)
    return out["education"], out["certifications"], removed


class SupportedCredentialsAreKept(unittest.TestCase):
    def test_a_saved_certification_is_kept_word_for_word(self):
        _, certs, removed = kept_and_removed(certifications=["Project Management Professional (PMP)"])
        self.assertEqual(certs, ["Project Management Professional (PMP)"])
        self.assertEqual(removed, [])

    def test_a_saved_education_entry_is_kept_word_for_word(self):
        edu, _, removed = kept_and_removed(education=["BS in Business Administration, Lakeside State University, 2015"])
        self.assertEqual(edu, ["BS in Business Administration, Lakeside State University, 2015"])
        self.assertEqual(removed, [])

    def test_a_spelled_out_degree_and_an_abbreviated_school_are_kept(self):
        edu, _, removed = kept_and_removed(education=["Bachelor of Science in Business Administration, Lakeside State Univ., 2015"])
        self.assertEqual(len(edu), 1)
        self.assertEqual(removed, [])

    def test_an_acronym_and_its_issuer_name_are_kept(self):
        _, certs, removed = kept_and_removed(certifications=["PMI PMP", "PMP"])
        self.assertEqual(certs, ["PMI PMP", "PMP"])
        self.assertEqual(removed, [])

    def test_certified_wording_of_a_saved_certification_is_kept(self):
        _, certs, removed = kept_and_removed(certifications=["Certified Project Management Professional"])
        self.assertEqual(certs, ["Certified Project Management Professional"])
        self.assertEqual(removed, [])

    def test_every_saved_record_is_kept_when_the_resume_copies_it(self):
        self.assertGreaterEqual(len(SAVED), 2)  # never passes by checking nothing
        for item in SAVED:
            with self.subTest(text=item["text"]):
                if item["kind"] == "education":
                    edu, certs, removed = kept_and_removed(education=[item["text"]])
                    self.assertEqual(edu, [item["text"]])
                else:
                    edu, certs, removed = kept_and_removed(certifications=[item["text"]])
                    self.assertEqual(certs, [item["text"]])
                self.assertEqual(removed, [])


class UnsupportedCredentialsAreRemoved(unittest.TestCase):
    def test_an_invented_certification_is_removed(self):
        _, certs, removed = kept_and_removed(certifications=["Forklift Operator Certification"])
        self.assertEqual(certs, [])
        self.assertEqual(removed, ["Forklift Operator Certification"])

    def test_an_invented_degree_subject_is_removed(self):
        edu, _, removed = kept_and_removed(education=["Bachelor of Science in Logistics"])
        self.assertEqual(edu, [])
        self.assertEqual(removed, ["Bachelor of Science in Logistics"])

    def test_an_invented_school_is_removed_even_when_the_degree_is_real(self):
        edu, _, _ = kept_and_removed(education=["BS in Business Administration, Riverside Technical College, 2015"])
        self.assertEqual(edu, [])

    def test_a_degree_level_the_record_does_not_show_is_removed(self):
        edu, _, _ = kept_and_removed(education=["Master of Business Administration, Lakeside State University", "MBA, Lakeside State University"])
        self.assertEqual(edu, [])

    def test_a_year_the_record_does_not_show_is_removed(self):
        edu, _, _ = kept_and_removed(education=["BS in Business Administration, Lakeside State University, 2019"])
        self.assertEqual(edu, [])

    def test_a_degree_is_not_claimed_when_the_saved_entry_has_no_degree(self):
        saved = cg.saved_credentials([{"institution": "Lakeside State University", "degree": None, "field_of_study": "Business Administration"}], [])
        out, removed = cg.filter_credentials(resume_with(education=["BS in Business Administration, Lakeside State University"]), saved)
        self.assertEqual(out["education"], [])
        self.assertEqual(removed, ["BS in Business Administration, Lakeside State University"])

    def test_a_bare_credential_word_with_no_name_is_removed(self):
        _, certs, removed = kept_and_removed(certifications=["Certification", "Certified"])
        self.assertEqual(certs, [])
        self.assertEqual(len(removed), 2)

    def test_with_no_saved_records_every_credential_is_removed(self):
        out, removed = cg.filter_credentials(resume_with(["BS in Business Administration"], ["PMP"]), cg.saved_credentials([], []))
        self.assertEqual((out["education"], out["certifications"]), ([], []))
        self.assertEqual(removed, ["BS in Business Administration", "PMP"])

    def test_a_non_text_entry_is_removed(self):
        _, certs, removed = kept_and_removed(certifications=[{"name": "PMP"}])
        self.assertEqual(certs, [])
        self.assertEqual(len(removed), 1)


class ResumeIsOtherwiseUnchanged(unittest.TestCase):
    def test_other_sections_and_the_input_are_not_changed(self):
        resume = resume_with(["Bachelor of Science in Logistics"], ["PMP"])
        before = copy.deepcopy(resume)
        out, _ = cg.filter_credentials(resume, SAVED)
        self.assertEqual(resume, before)
        for key in ("name", "contact", "headline", "summary", "skills", "experience"):
            self.assertEqual(out[key], before[key])


def _targeted_build(education, certifications):
    """The targeted pipeline with the planner unavailable (the plain one-call path) and the AI-only passes stubbed out."""
    invented = resume_with(education, certifications)

    def fake_readability(resume, evidence_text, terms, unsupported=None):
        return resume, {"found": 0, "remaining": 0, "edited": False}

    def fake_verb_pass(result, resume, *a, **k):  # the AI-free result keys the real pass always sets
        for key, value in (("lines_held", []), ("verbs_restored", []), ("verb_review", []), ("fact_verb_review", [])):
            result.setdefault(key, value)
        return resume

    with mock.patch("career.job_match.build_tailored_resume", return_value={"resume_data": invented}), \
            mock.patch.object(term_pipeline, "plan_terms", side_effect=JobMatchError("planning unavailable")), \
            mock.patch.object(term_pipeline, "improve_readability", side_effect=fake_readability), \
            mock.patch.object(term_pipeline, "check_verb_wording", side_effect=fake_verb_pass):
        return term_pipeline.build_checked_resume(
            "Harbor Logistics shift lead. Lakeside State University, BS Business Administration, 2015. PMI PMP.",
            "Warehouse Supervisor at Example Freight. Leads shifts and manages inventory.", [], "N", "c@example.com",
            credential_records=SAVED)


class TargetedBuildKeepsOnlySavedCredentials(unittest.TestCase):
    def test_invented_credentials_are_removed_and_counted_in_the_notice(self):
        result = _targeted_build(
            ["Bachelor of Science in Logistics", "BS in Business Administration, Lakeside State University, 2015"],
            ["Forklift Operator Certification", "Project Management Professional (PMP)"])
        resume = result["resume_data"]
        self.assertEqual(resume["education"], ["BS in Business Administration, Lakeside State University, 2015"])
        self.assertEqual(resume["certifications"], ["Project Management Professional (PMP)"])
        self.assertEqual(result["credentials_removed"], ["Bachelor of Science in Logistics", "Forklift Operator Certification"])
        self.assertEqual(result["truth_notice"]["count"], 2)
        self.assertIn("We left out 2 statements", result["truth_notice"]["message"])

    def test_the_downloaded_word_file_does_not_contain_an_invented_credential(self):
        result = _targeted_build(["Bachelor of Science in Logistics"], ["Forklift Operator Certification"])
        text = "\n".join(p.text for p in Document(io.BytesIO(rb.build_resume_bytes(result["resume_data"], ats_mode=False, template="classic"))).paragraphs)
        self.assertNotIn("Forklift", text)
        self.assertNotIn("Bachelor", text)  # "Harbor Logistics" is the employer in the fixture, so the word alone proves nothing


class GeneralResumeKeepsOnlySavedCredentials(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        for patcher in (mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "1000/60"}),
                        mock.patch.object(abuse_guard, "LIMITER", abuse_guard.SlidingWindowLimiter())):
            patcher.start()
            self.addCleanup(patcher.stop)
        abuse_guard.IN_FLIGHT.reset()

    def test_the_saved_general_resume_has_only_the_members_own_credentials(self):
        self.onboard(self.a)
        self.assertEqual(self.call("POST", "/education", self.a, json=EDUCATION[0]).status_code, 200)
        self.assertEqual(self.call("POST", "/certifications", self.a, json=CERTIFICATIONS[0]).status_code, 200)
        invented = resume_with(["Bachelor of Science in Logistics", "BS in Business Administration, Lakeside State University, 2015"],
                               ["Forklift Operator Certification", "Project Management Professional (PMP)"])
        with mock.patch("career.routes.build_general_resume", return_value={"resume_data": copy.deepcopy(invented)}):
            res = self.call("POST", "/build-general-resume", self.a, json={"name": "N", "contact": "c@example.com"})
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertEqual(body["resume_data"]["education"], ["BS in Business Administration, Lakeside State University, 2015"])
        self.assertEqual(body["resume_data"]["certifications"], ["Project Management Professional (PMP)"])
        self.assertEqual(body["credentials_removed"], ["Bachelor of Science in Logistics", "Forklift Operator Certification"])
        saved = self.call("GET", "/resume-versions", self.a).json()
        self.assertEqual(saved[0]["resume_data"]["certifications"], ["Project Management Professional (PMP)"])
        self.assertNotIn("Forklift", str(saved[0]["resume_data"]))


if __name__ == "__main__":
    unittest.main()
