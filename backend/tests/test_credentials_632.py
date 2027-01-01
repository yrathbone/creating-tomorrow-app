"""#632 (N10 / N10G, final check): an education or certification line is kept only when the member's saved record supports it, and the check runs
after every model rewrite, so a line a rewrite brings back is removed before any notice, placement or saved output.

Covers the findings on the #631 candidate: possessive and curly-apostrophe wording (a stray "s"), every degree level a line states (not only the
first), license, course and certification type, school or issuer words used as the subject or name, in-progress status, and the final check
after the downstream rewrites. Fictional data only; no model, network or database.

Run from the backend folder:  python -m unittest tests.test_credentials_632 -v
"""
import copy
import unittest
from unittest import mock

from career import credential_guard as cg
from career import term_pipeline
from career.job_match import JobMatchError

BS_RECORD = [{"institution": "Lakeside State University", "degree": "BS", "field_of_study": "Business Administration", "graduation_date": "2015"}]
BA_ECONOMICS = [{"institution": "Example Engineering University", "degree": "Bachelor of Arts", "field_of_study": "Economics", "graduation_date": None}]
BA_IN_PROGRESS = [{"institution": "Example University", "degree": "Bachelor of Arts in progress", "field_of_study": "Economics", "graduation_date": None}]
ASSOCIATE = [{"institution": "Riverside Community College", "degree": "Associate of Arts", "field_of_study": "Liberal Studies", "graduation_date": "2012"}]
PMP = [{"name": "Project Management Professional (PMP)", "issuer": "Project Management Institute", "date": "2019"}]
TREASURY_COURSE = [{"name": "Treasury Management Course", "issuer": "Example University", "date": None}]
FORKLIFT_LICENSE = [{"name": "Forklift Operator License", "issuer": "Example Safety Board", "date": "2020"}]


def edu_kept(line, education):
    out, removed = cg.filter_credentials({"education": [line], "certifications": []}, cg.saved_credentials(education, []))
    return out["education"] == [line] and removed == []


def cert_kept(line, certifications):
    out, removed = cg.filter_credentials({"education": [], "certifications": [line]}, cg.saved_credentials([], certifications))
    return out["certifications"] == [line] and removed == []


class PossessiveAndApostropheWording(unittest.TestCase):
    def test_a_curly_apostrophe_bachelors_is_kept(self):
        self.assertTrue(edu_kept("Bachelor\u2019s of Science in Business Administration, Lakeside State University, 2015", BS_RECORD))

    def test_a_straight_apostrophe_bachelors_is_kept(self):
        self.assertTrue(edu_kept("Bachelor's of Science in Business Administration, Lakeside State University, 2015", BS_RECORD))

    def test_bachelors_without_an_apostrophe_is_kept(self):
        self.assertTrue(edu_kept("Bachelors in Business Administration, Lakeside State University, 2015", BS_RECORD))

    def test_an_associate_possessive_is_kept(self):
        self.assertTrue(edu_kept("Associate\u2019s of Arts in Liberal Studies, Riverside Community College, 2012", ASSOCIATE))
        self.assertTrue(edu_kept("Associate's of Arts in Liberal Studies, Riverside Community College, 2012", ASSOCIATE))

    def test_a_plural_associates_is_kept(self):
        self.assertTrue(edu_kept("Associates in Liberal Studies, Riverside Community College, 2012", ASSOCIATE))

    def test_an_invented_possessive_degree_is_still_removed(self):
        self.assertFalse(edu_kept("Master\u2019s in Logistics, Lakeside State University, 2015", BS_RECORD))


class EveryStatedDegreeLevelMustBeInTheRecord(unittest.TestCase):
    def test_bachelor_and_master_against_a_bachelor_record_is_removed(self):
        self.assertFalse(edu_kept("Bachelor and Master of Arts in Economics, Example Engineering University", BA_ECONOMICS))

    def test_a_master_level_against_a_bachelor_record_is_removed(self):
        self.assertFalse(edu_kept("Master of Arts in Economics, Example Engineering University", BA_ECONOMICS))

    def test_the_saved_bachelor_level_is_kept(self):
        self.assertTrue(edu_kept("Bachelor of Arts in Economics, Example Engineering University", BA_ECONOMICS))


class TypeWordsMustMatchTheRecord(unittest.TestCase):
    def test_licensed_wording_of_a_saved_course_is_removed(self):
        self.assertFalse(cert_kept("Licensed Treasury Management", TREASURY_COURSE))

    def test_certified_wording_of_a_saved_course_is_removed(self):
        self.assertFalse(cert_kept("Certified Treasury Management Course", TREASURY_COURSE))

    def test_the_saved_course_is_kept_with_and_without_its_issuer(self):
        self.assertTrue(cert_kept("Treasury Management Course", TREASURY_COURSE))
        self.assertTrue(cert_kept("Treasury Management Course, Example University", TREASURY_COURSE))

    def test_certification_wording_of_a_saved_license_is_removed(self):
        self.assertFalse(cert_kept("Forklift Operator Certification", FORKLIFT_LICENSE))

    def test_license_wording_of_a_saved_license_is_kept(self):
        self.assertTrue(cert_kept("Licensed Forklift Operator", FORKLIFT_LICENSE))

    def test_certified_wording_of_a_saved_certification_is_still_kept(self):
        self.assertTrue(cert_kept("Certified Project Management Professional", PMP))

    def test_a_diploma_is_not_a_degree(self):
        self.assertFalse(edu_kept("Diploma in Business Administration, Lakeside State University, 2015", BS_RECORD))


class SchoolAndIssuerWordsAreNotTheSubjectOrName(unittest.TestCase):
    def test_a_school_word_used_as_the_subject_is_removed(self):
        self.assertFalse(edu_kept("Bachelor of Arts in Engineering", BA_ECONOMICS))

    def test_the_full_school_name_with_the_saved_subject_is_kept(self):
        self.assertTrue(edu_kept("Bachelor of Arts in Economics, Example Engineering University", BA_ECONOMICS))

    def test_an_issuer_word_used_as_part_of_the_name_is_removed(self):
        self.assertFalse(cert_kept("Example Treasury Management", TREASURY_COURSE))


class InProgressStatusMustMatch(unittest.TestCase):
    def test_a_completed_line_for_an_in_progress_degree_is_removed(self):
        self.assertFalse(edu_kept("Bachelor of Arts in Economics, Example University", BA_IN_PROGRESS))

    def test_an_in_progress_line_for_an_in_progress_degree_is_kept(self):
        self.assertTrue(edu_kept("Bachelor of Arts in progress in Economics, Example University", BA_IN_PROGRESS))

    def test_a_current_student_record_is_in_progress(self):
        record = [{"institution": "Example University", "degree": "Bachelor of Arts, current student", "field_of_study": "Economics"}]
        self.assertFalse(edu_kept("Bachelor of Arts in Economics, Example University", record))
        self.assertTrue(edu_kept("Bachelor of Arts in Economics, current student, Example University", record))

    def test_an_in_progress_line_for_a_completed_degree_is_removed(self):
        self.assertFalse(edu_kept("Bachelor of Arts in Economics (in progress), Example Engineering University", BA_ECONOMICS))


class FinalCheckRunsAfterEveryModelRewrite(unittest.TestCase):
    """The targeted build with the model's answer and each rewrite fixed in code. A rewrite that adds a credential is the case under test."""

    def _build(self, rewrite_adds, planned):
        base = {"name": "N", "contact": "c", "headline": "Shift lead", "summary": "Runs a warehouse team.", "skills": [],
                "experience": [{"title": "Shift Lead", "subtitle": "Harbor Logistics \u2014 2016 \u2013 2020", "bullets": ["Led a team of six."]}],
                "education": ["BS in Business Administration, Lakeside State University, 2015"],
                "certifications": ["Project Management Professional (PMP)"]}
        saved = cg.saved_credentials(
            [{"institution": "Lakeside State University", "degree": "BS", "field_of_study": "Business Administration", "graduation_date": "2015"}],
            [{"name": "Project Management Professional (PMP)", "issuer": "Project Management Institute", "date": "2019"}])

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
                "Harbor Logistics shift lead. Lakeside State University, BS Business Administration, 2015. PMI PMP.",
                "Warehouse Supervisor at Example Freight. Leads shifts and manages inventory.", [], "N", "c@example.com",
                credential_records=saved)

    def test_no_plan_path_removes_a_credential_a_rewrite_brings_back(self):
        result = self._build({"education": ["Bachelor of Science in Logistics"], "certifications": ["Forklift Operator Certification"]}, planned=False)
        self.assertEqual(result["resume_data"]["education"], ["BS in Business Administration, Lakeside State University, 2015"])
        self.assertEqual(result["resume_data"]["certifications"], ["Project Management Professional (PMP)"])
        self.assertEqual(result["credentials_removed"], ["Bachelor of Science in Logistics", "Forklift Operator Certification"])
        self.assertEqual(result["truth_notice"]["count"], 2)

    def test_planned_path_removes_a_credential_a_rewrite_brings_back(self):
        result = self._build({"education": ["Bachelor of Science in Logistics"], "certifications": ["Forklift Operator Certification"]}, planned=True)
        self.assertEqual(result["resume_data"]["education"], ["BS in Business Administration, Lakeside State University, 2015"])
        self.assertEqual(result["resume_data"]["certifications"], ["Project Management Professional (PMP)"])
        self.assertEqual(result["credentials_removed"], ["Bachelor of Science in Logistics", "Forklift Operator Certification"])
        self.assertEqual(result["truth_notice"]["count"], 2)

    def test_a_clean_rewrite_removes_nothing(self):
        for planned in (False, True):
            with self.subTest(planned=planned):
                result = self._build({}, planned=planned)
                self.assertEqual(result["credentials_removed"], [])
                self.assertEqual(result["resume_data"]["certifications"], ["Project Management Professional (PMP)"])


class TheCheckIsIdempotent(unittest.TestCase):
    def test_a_second_pass_over_the_output_removes_nothing(self):
        saved = cg.saved_credentials(BS_RECORD + BA_ECONOMICS, PMP + TREASURY_COURSE)
        resume = {"education": ["BS in Business Administration, Lakeside State University, 2015", "Bachelor and Master of Arts in Economics",
                                "Bachelor\u2019s of Science in Logistics"],
                  "certifications": ["Project Management Professional (PMP)", "Licensed Treasury Management", "Treasury Management Course"]}
        once, first_removed = cg.filter_credentials(resume, saved)
        twice, second_removed = cg.filter_credentials(once, saved)
        self.assertEqual(twice, once)
        self.assertEqual(second_removed, [])
        self.assertEqual(len(first_removed), 3)


if __name__ == "__main__":
    unittest.main()
