"""Résumé denials (#677): one-word subjects, ambiguous or missing subjects, conflicts, and the SKILLS list, on both paths.

A No answer is checked against the résumé on the planned path and on the unavailable-plan path. #676 left three gaps: a one-word
denied subject (a tool such as "Photoshop") was never matched; a denial that named nothing specific was matched by its whole
question, so it could strike supported text; and a conflict with a one-word or two-word subject was missed. These tests cover the
corrections, and the cases that must stay as they were: supported content, and a denial that names nothing being listed for the
member rather than struck on a guess.

Synthetic profiles, facts and denials only. The drafting, planning and provider calls are mocked; no provider is called.

Run from the backend folder:  python -m unittest tests.test_resume_denials_677 -v
"""
import copy
import io
import unittest
from unittest import mock

from docx import Document

from career import job_match, term_pipeline
from career.job_match import JobMatchError
from resume_builder import build_resume_bytes

PROFILE = (
    "EXPERIENCE:\n"
    "- Data Reviewer at Fictional Analytics (2024 - present)\n"
    "  - Performed data review of records.\n"
    "  - Built training videos for staff onboarding.\n"
    "  - Helped customers by phone during support shifts.\n"
    "  - Used excel reports for weekly review.\n"
    "\n"
    "SKILLS:\n"
    "- Data review\n"
    "- Staff training\n"
    "- Photoshop\n"
)
POSTING = "Job Title: Analyst\nRequirements: data review, staff training."


def denial(question: str, category: str = "") -> dict:
    return {"question": question, "category": category}


def draft(summary="", headline="", bullets=(), skills=()) -> dict:
    """A drafted resume as the (mocked) writer returns it."""
    return {"name": "Fictional Candidate", "contact": "", "headline": headline, "summary": summary, "skills": list(skills),
            "experience": [{"title": "Data Reviewer", "subtitle": "Fictional Analytics", "bullets": list(bullets)}], "education": []}


def term(name: str, support: str) -> dict:
    """One term plan entry, in the shape the planner returns."""
    return {"term": name, "kind": "skill", "importance": "required", "support": support, "evidence": "", "denied": False,
            "alternatives_group": "", "accepts_equivalent_experience": False}


def build_without_plan(summary="", headline="", bullets=(), skills=(), denials=None, confirmed_facts=None):
    """The real build_checked_resume with the planner and the provider unavailable: the fallback path."""
    drafted = draft(summary, headline, bullets, skills)
    with mock.patch.object(job_match, "build_tailored_resume", side_effect=lambda *a, **k: {"resume_data": copy.deepcopy(drafted)}), \
         mock.patch.object(job_match, "_call_with_retry", side_effect=JobMatchError("synthetic unavailable provider")), \
         mock.patch.object(term_pipeline, "plan_terms", side_effect=JobMatchError("synthetic planning failure")):
        return term_pipeline.build_checked_resume(PROFILE, POSTING, confirmed_facts or [], "Fictional Candidate", "",
                                                  denials=denials or [])


def build_with_plan(plan, summary="", bullets=(), skills=(), denials=None):
    """The real build_checked_resume with a term plan that was produced: the planned path."""
    drafted = draft(summary, "", bullets, skills)
    with mock.patch.object(job_match, "build_tailored_resume", side_effect=lambda *a, **k: {"resume_data": copy.deepcopy(drafted)}), \
         mock.patch.object(job_match, "_call_with_retry", side_effect=JobMatchError("synthetic unavailable provider")), \
         mock.patch.object(term_pipeline, "plan_terms", return_value=copy.deepcopy(plan)):
        return term_pipeline.build_checked_resume(PROFILE, POSTING, [], "Fictional Candidate", "", denials=denials or [])


def bullets_of(resume: dict) -> list:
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


class OneWordSubjects(unittest.TestCase):
    """A one-word denied subject was never matched on either path, because the phrase rule needed two words."""

    def test_a_one_word_gap_name_is_struck_from_the_summary_bullets_and_headline(self):
        out = build_without_plan(summary="Brings Photoshop design skills to training teams.",
                                 headline="Photoshop Specialist | Data Reviewer",
                                 bullets=["Designed Photoshop graphics for onboarding.", "Performed data review of records."],
                                 denials=[denial("Do you use Photoshop?", "Photoshop")])
        resume = out["resume_data"]
        self.assertNotIn("photoshop", (resume["summary"] or "").lower())
        self.assertNotIn("photoshop", (resume.get("headline") or "").lower())
        self.assertIn("Data Reviewer", resume["headline"])
        self.assertFalse(any("photoshop" in b.lower() for b in bullets_of(resume)))
        self.assertIn("Performed data review of records.", bullets_of(resume))

    def test_a_lowercase_one_word_gap_name_is_struck(self):
        out = build_without_plan(summary="Brings photoshop design skills to training teams.",
                                 denials=[denial("Do you use photoshop?", "photoshop")])
        self.assertNotIn("photoshop", out["resume_data"]["summary"].lower())

    def test_a_capitalized_one_word_question_is_struck(self):
        out = build_without_plan(summary="Brings Photoshop design skills to training teams.",
                                 denials=[denial("Have you used Photoshop?")])
        self.assertNotIn("photoshop", out["resume_data"]["summary"].lower())

    def test_on_the_planned_path_a_denial_wins_over_a_literal_plan_term(self):
        out = build_with_plan([term("Photoshop", "literal")], summary="Brings Photoshop design skills to training teams.",
                              denials=[denial("Do you use Photoshop?", "Photoshop")])
        self.assertNotIn("photoshop", out["resume_data"]["summary"].lower())
        self.assertTrue(any("photoshop" in s["text"].lower() for s in out["claims_struck"]))

    def test_without_the_denial_the_same_sentence_is_kept(self):
        out = build_without_plan(summary="Brings Photoshop design skills to training teams.")
        self.assertIn("Brings Photoshop design skills to training teams.", out["resume_data"]["summary"])


class AmbiguousAndMissingSubjects(unittest.TestCase):
    """A denial that names nothing specific is not matched by guesswork. It is listed for the member, and supported text stays."""

    def test_a_no_answer_with_no_subject_is_listed_and_supported_text_survives(self):
        out = build_without_plan(summary="Performed data review of records.", denials=[denial("Do you have any experience?")])
        self.assertIn("Performed data review of records.", out["resume_data"]["summary"])
        self.assertTrue(any(i["where"] == "denied answer" for i in out["claim_review"]))

    def test_a_lowercase_single_word_question_is_listed_not_struck(self):
        out = build_without_plan(summary="Built excel reports for training.", denials=[denial("Have you used excel?")])
        self.assertIn("Built excel reports for training.", out["resume_data"]["summary"])
        self.assertTrue(any(i["where"] == "denied answer" and "excel" in i["text"] for i in out["claim_review"]))

    def test_a_generic_gap_name_falls_back_to_the_question_for_its_subject(self):
        out = build_without_plan(summary="Completed video editing for training.", denials=[denial("Have you done video editing?", "Other")])
        self.assertNotIn("video editing", out["resume_data"]["summary"].lower())

    def test_a_generic_gap_name_with_no_question_is_listed_and_strikes_nothing(self):
        out = build_without_plan(summary="Performed data review of records.", denials=[denial("", "General")])
        self.assertIn("Performed data review of records.", out["resume_data"]["summary"])
        self.assertTrue(any(i["where"] == "denied answer" for i in out["claim_review"]))

    def test_a_question_phrase_is_struck_only_when_its_words_are_in_a_row_or_all_present(self):
        questions = [denial("Have you ever worked with customers in person?")]
        struck = build_without_plan(summary="Served customers in person at events.", denials=questions)
        kept = build_without_plan(summary="Helped customers by phone during support shifts.", denials=questions)
        self.assertNotIn("in person", struck["resume_data"]["summary"].lower())
        self.assertIn("Helped customers by phone during support shifts.", kept["resume_data"]["summary"])


class ConflictsOnBothSubjectSizes(unittest.TestCase):
    """A confirmed fact that restates a denial is reported, including a one-word or a two-word subject."""

    def test_a_one_word_denial_conflicts_with_a_confirmed_fact(self):
        out = build_without_plan(summary="Data review.", denials=[denial("Do you use Photoshop?", "Photoshop")],
                                 confirmed_facts=[{"bullet_text": "Edited Photoshop graphics for training"}])
        self.assertTrue(any("Photoshop" in c["fact"] for c in out["answer_conflicts"]))

    def test_a_two_word_question_denial_conflicts_when_both_words_are_restated(self):
        out = build_without_plan(summary="Data review.", denials=[denial("Have you used Adobe Photoshop?")],
                                 confirmed_facts=[{"bullet_text": "Adobe Photoshop banners for training"}])
        self.assertTrue(out["answer_conflicts"])

    def test_a_denial_that_names_nothing_is_not_compared_with_facts(self):
        out = build_without_plan(summary="Data review.", denials=[denial("Do you have any experience?")],
                                 confirmed_facts=[{"bullet_text": "Built training videos for staff onboarding"}])
        self.assertEqual(out["answer_conflicts"], [])


class SkillsAndWordFile(unittest.TestCase):
    """A skill that names a denied subject is removed from SKILLS on both paths, and the Word file shows that."""

    def test_a_denied_skill_is_removed_from_the_skills_list_on_the_fallback_path(self):
        out = build_without_plan(summary="Data review.", skills=["Photoshop", "Data review"],
                                 denials=[denial("Do you use Photoshop?", "Photoshop")])
        self.assertEqual(out["resume_data"]["skills"], ["Data review"])
        self.assertIn("Photoshop", out["skills_removed"])

    def test_a_denied_skill_inside_a_group_is_removed_and_the_rest_of_the_group_kept(self):
        out = build_without_plan(summary="Data review.", skills=["Design tools: Photoshop, Staff training"],
                                 denials=[denial("Do you use Photoshop?", "Photoshop")])
        self.assertEqual(out["resume_data"]["skills"], ["Design tools: Staff training"])

    def test_the_word_file_on_the_fallback_path_has_no_denied_one_word_subject(self):
        out = build_without_plan(summary="Brings Photoshop design skills to training teams.",
                                 bullets=["Designed Photoshop graphics for onboarding.", "Performed data review of records."],
                                 skills=["Photoshop", "Data review"], denials=[denial("Do you use Photoshop?", "Photoshop")])
        text = docx_text(build_resume_bytes(out["resume_data"])).lower()
        self.assertNotIn("photoshop", text)
        self.assertIn("performed data review of records.", text)
        self.assertIn("data review", text)

    def test_the_word_file_on_the_planned_path_has_no_denied_one_word_subject(self):
        out = build_with_plan([term("Photoshop", "literal")], summary="Brings Photoshop design skills to training teams.",
                              skills=["Photoshop", "Data review"], denials=[denial("Do you use Photoshop?", "Photoshop")])
        text = docx_text(build_resume_bytes(out["resume_data"])).lower()
        self.assertNotIn("photoshop", text)
        self.assertIn("data review", text)

    def test_with_no_denials_the_skills_are_unchanged(self):
        out = build_without_plan(summary="Data review.", skills=["Photoshop", "Data review"])
        self.assertEqual(out["resume_data"]["skills"], ["Photoshop", "Data review"])


if __name__ == "__main__":
    unittest.main()
