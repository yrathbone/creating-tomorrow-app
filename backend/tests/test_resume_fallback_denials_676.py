"""Résumé fallback factual integrity: a denied qualification stays out of the resume and the Word file (#676).

When the planning step is unavailable, build_checked_resume takes its plain one-call path. That path checked prose for names, tools
and figures the evidence does not contain, but nothing read the candidate's explicit No answers, so a qualification the candidate
denied could survive into the saved resume and the downloaded .docx. These tests cover the fallback and the Word export built from
its output, the planned path (unchanged), supported content beside a denial, conflicting facts, and the denial helper.

Synthetic profiles, facts and denials only. The drafting, planning and provider calls are mocked; no provider is called.

Run from the backend folder:  python -m unittest tests.test_resume_fallback_denials_676 -v
"""
import copy
import io
import unittest
from unittest import mock

from docx import Document

from career import job_match, resume_quality, term_pipeline
from career.job_match import JobMatchError
from resume_builder import build_resume_bytes

PROFILE = (
    "EXPERIENCE:\n"
    "- Data Reviewer at Fictional Analytics (2024 - present)\n"
    "  - Performed data review of records.\n"
    "  - Built training videos for staff onboarding.\n"
    "\n"
    "SKILLS:\n"
    "- Data review\n"
    "- Staff training\n"
)
POSTING = "Job Title: Analyst\nRequirements: data review, staff training."
VIDEO_DENIAL = [{"question": "Have you done video editing for published productions?", "category": "Video editing"}]
PLAN_WITH_DENIED_VIDEO = [{"term": "Video editing", "kind": "skill", "importance": "required", "support": "none", "evidence": "",
                           "denied": True, "alternatives_group": "", "accepts_equivalent_experience": False}]
PLAN_WITH_SUPPORTED_REVIEW = [{"term": "Data review", "kind": "skill", "importance": "required", "support": "literal",
                               "evidence": "Performed data review of records.", "denied": False, "alternatives_group": "",
                               "accepts_equivalent_experience": False}]


def draft(summary="", headline="", bullets=()):
    """A drafted resume as the (mocked) writer returns it."""
    return {"name": "Fictional Candidate", "contact": "", "headline": headline, "summary": summary, "skills": [],
            "experience": [{"title": "Data Reviewer", "subtitle": "Fictional Analytics", "bullets": list(bullets)}], "education": []}


def build_without_plan(summary="", headline="", bullets=(), denials=None, confirmed_facts=None):
    """The real build_checked_resume with the planner and the provider unavailable: the fallback path."""
    with mock.patch.object(job_match, "build_tailored_resume",
                           side_effect=lambda *a, **k: {"resume_data": copy.deepcopy(draft(summary, headline, bullets))}), \
         mock.patch.object(job_match, "_call_with_retry", side_effect=JobMatchError("synthetic unavailable provider")), \
         mock.patch.object(term_pipeline, "plan_terms", side_effect=JobMatchError("synthetic planning failure")):
        return term_pipeline.build_checked_resume(PROFILE, POSTING, confirmed_facts or [], "Fictional Candidate", "",
                                                  denials=denials or [])


def build_with_plan(plan, summary="", bullets=(), denials=None):
    """The real build_checked_resume with a term plan that was produced: the normal, planned path."""
    with mock.patch.object(job_match, "build_tailored_resume",
                           side_effect=lambda *a, **k: {"resume_data": copy.deepcopy(draft(summary, "", bullets))}), \
         mock.patch.object(job_match, "_call_with_retry", side_effect=JobMatchError("synthetic unavailable provider")), \
         mock.patch.object(term_pipeline, "plan_terms", return_value=copy.deepcopy(plan)):
        return term_pipeline.build_checked_resume(PROFILE, POSTING, [], "Fictional Candidate", "", denials=denials or [])


def bullets_of(resume):
    return [b for job in resume["experience"] for b in job["bullets"]]


def docx_text(data: bytes) -> str:
    """Every paragraph and table cell of a Word file, as the member would read it."""
    doc = Document(io.BytesIO(data))
    parts = [p.text for p in doc.paragraphs]
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                parts.append(cell.text)
    return "\n".join(parts)


class DeniedQualificationLeavesTheFallbackResume(unittest.TestCase):
    """The defect: a qualification the candidate answered No to survived the planning failure."""

    def test_denied_qualification_in_the_summary_is_struck_when_planning_fails(self):
        out = build_without_plan(summary="Brings video editing expertise to training teams.", denials=VIDEO_DENIAL)
        self.assertNotIn("video editing", out["resume_data"]["summary"].lower())
        self.assertTrue(any("video editing" in s["text"].lower() for s in out["claims_struck"]))
        self.assertGreaterEqual(out["truth_notice"]["count"], 1)  # the statement left out is counted for the member

    def test_denied_qualification_in_a_bullet_is_not_written(self):
        out = build_without_plan(bullets=["Edited video footage for staff training."], denials=VIDEO_DENIAL)
        self.assertFalse(any("video" in b.lower() and "edit" in b.lower() for b in bullets_of(out["resume_data"])))

    def test_denied_qualification_in_the_headline_is_removed(self):
        out = build_without_plan(headline="Video Editing Specialist", denials=VIDEO_DENIAL)
        self.assertNotIn("video", out["resume_data"]["headline"].lower())

    def test_denied_qualification_with_no_gap_name_is_checked_by_its_question(self):
        denial = [{"question": "Have you done video editing for published productions?", "category": ""}]
        out = build_without_plan(summary="Completed video editing for published productions.", denials=denial)
        self.assertNotIn("video editing", out["resume_data"]["summary"].lower())

    def test_the_same_draft_without_a_denial_is_not_struck_by_the_denial_check(self):
        # Control: the denial check acts only on what the candidate denied. Nothing else about this sentence changes.
        out = build_without_plan(summary="Brings video editing expertise to training teams.")
        self.assertIn("video editing", out["resume_data"]["summary"].lower())
        self.assertEqual(out["claims_struck"], [])


class SupportedContentNextToADenialSurvives(unittest.TestCase):
    """A denial removes the denied qualification only. Supported statements, including ones that share a word with it, stay."""

    def test_supported_summary_survives_a_denial_on_another_qualification(self):
        out = build_without_plan(summary="Performed data review of records.", denials=VIDEO_DENIAL)
        self.assertEqual(out["resume_data"]["summary"], "Performed data review of records.")

    def test_training_videos_survive_a_denial_of_video_editing(self):
        out = build_without_plan(bullets=["Built training videos for staff onboarding."], denials=VIDEO_DENIAL)
        self.assertIn("Built training videos for staff onboarding.", bullets_of(out["resume_data"]))

    def test_a_denial_on_an_unrelated_qualification_strikes_nothing_supported(self):
        denial = [{"question": "Do you hold a project management certification?", "category": "Project management certification"}]
        out = build_without_plan(summary="Performed data review of records.", bullets=["Built training videos for staff onboarding."],
                                 denials=denial)
        self.assertEqual(out["resume_data"]["summary"], "Performed data review of records.")
        self.assertIn("Built training videos for staff onboarding.", bullets_of(out["resume_data"]))


class ConflictingFactsAndExplicitDenials(unittest.TestCase):
    """A confirmed fact that restates a denial is held back and reported; the denied wording is not written either way."""

    def test_a_confirmed_fact_that_restates_a_denial_is_held_and_its_wording_is_not_written(self):
        fact = [{"bullet_text": "Completed video editing training for staff.", "category": "Video editing"}]
        out = build_without_plan(summary="Completed video editing training for staff.", denials=VIDEO_DENIAL, confirmed_facts=fact)
        self.assertEqual(len(out["answer_conflicts"]), 1)
        self.assertNotIn("video editing", out["resume_data"]["summary"].lower())


class PlannedPathIsUnchanged(unittest.TestCase):
    """The normal flow: when the plan is produced, the planned path behaves as before."""

    def test_planned_path_still_strikes_a_denied_plan_term(self):
        out = build_with_plan(PLAN_WITH_DENIED_VIDEO, summary="Brings video editing expertise to training teams.", denials=VIDEO_DENIAL)
        self.assertNotIn("video editing", out["resume_data"]["summary"].lower())

    def test_planned_path_keeps_a_supported_plan_term(self):
        out = build_with_plan(PLAN_WITH_SUPPORTED_REVIEW, summary="Performed data review of records.")
        self.assertEqual(out["resume_data"]["summary"], "Performed data review of records.")


class WordExportAfterPlanningFailure(unittest.TestCase):
    """The Word file the member downloads is built from the same resume the fallback returns."""

    def test_word_file_does_not_contain_a_denied_qualification_when_planning_fails(self):
        out = build_without_plan(summary="Brings video editing expertise to training teams.",
                                 bullets=["Performed data review of records."], denials=VIDEO_DENIAL)
        text = docx_text(build_resume_bytes(out["resume_data"]))
        self.assertNotIn("video editing", text.lower())
        self.assertIn("Performed data review of records.", text)

    def test_word_file_keeps_the_same_wording_when_the_candidate_denied_nothing(self):
        # Control for the test above: with no denial the same wording is still in the file, so the test is not vacuous.
        out = build_without_plan(summary="Brings video editing expertise to training teams.",
                                 bullets=["Performed data review of records."])
        self.assertIn("video editing", docx_text(build_resume_bytes(out["resume_data"])).lower())


class DeniedSubjectsHelper(unittest.TestCase):
    """The subjects the check matches (#677 replaced the #676 phrase helper): the gap name, else the question's subject. Never a
    contrast clause, and never the framing words of a question. A one-word gap name is now a subject too (#677)."""

    def test_the_gap_name_is_the_subject(self):
        self.assertEqual([s["subject"] for s in resume_quality.denied_subjects(VIDEO_DENIAL)], ["Video editing"])

    def test_a_contrast_clause_is_not_part_of_the_subject(self):
        denial = [{"question": "Have you done video editing?", "category": "Video editing (beyond simple screen recording)"}]
        self.assertEqual([s["subject"] for s in resume_quality.denied_subjects(denial)], ["Video editing"])

    def test_the_question_subject_drops_its_framing(self):
        denial = [{"question": "Have you done video editing for published productions?", "category": ""}]
        self.assertEqual([s["subject"] for s in resume_quality.denied_subjects(denial)], ["video editing for published productions"])

    def test_a_one_word_gap_name_is_a_subject_whatever_its_case(self):
        self.assertEqual([(s["subject"], s["mode"]) for s in resume_quality.denied_subjects([{"question": "Have you used Python?", "category": "Python"}])],
                         [("Python", "word")])
        self.assertEqual([(s["subject"], s["mode"]) for s in resume_quality.denied_subjects([{"question": "Used python?", "category": "python"}])],
                         [("python", "word")])

    def test_no_denials_give_no_subjects(self):
        self.assertEqual(resume_quality.denied_subjects([]), [])
        self.assertEqual(resume_quality.denied_subjects(None), [])


if __name__ == "__main__":
    unittest.main()
