"""(#663) Catalog fixtures for the optional interview speech approval rule (#506, #511).

Synthetic fixtures only. Each fixture is an exact row of the founder-approved mentor catalog: the canonical 149-row table (#454 comment
8011558113), with the four superseding rows (#454 comment 8013179982) where a row was refined. The fixture text is the row's exact
written alternative, which is the text the page shows. The rule is tested through the optional `prompts` argument and through a patched
bank, so the production bank (APPROVED_PROMPTS) stays empty and nothing is populated. No provider, no network, no audio.

Run from the backend folder:  python -m unittest tests.test_interview_speech_fixtures_663 -v

What these tests prove: a catalog row is approved only on its exact ID and exact text (whitespace aside); a changed character, the right
text under another ID, and member or AI wording around a row are all refused; only the exact rows are marked speakable; the flag still
keeps speech off. What they do NOT prove: the provider, audio, the browser page, or the signed-in page.
"""
import os
import unittest
from unittest import mock

from career import question_speech

# (catalog row ID, exact spoken and written text). Rows VOH-EXP-07, VOH-SOL-02, VOH-ENC-06 and VOH-VER-09 are the superseding wording.
FIXTURES = (
    ("VOH-DIS-01", "Welcome to Creating Tomorrow. We can take this one step at a time. What would you like to explore today?"),
    ("VOH-EXP-02", "What was your part in that assignment?"),
    ("VOH-TEC-03", "What did you use the spreadsheet to keep track of or calculate?"),
    ("VOH-EXP-07", "Can you tell me about your role in that training or onboarding?"),
    ("VOH-SOL-02", "What, if anything, did you try first?"),
    ("VOH-ENC-06", "We can leave that qualification out and focus on your experience."),
    ("VOH-VER-09", "What title, if any, did you use for that role?"),
)


def changed_last_character(text: str) -> str:
    return text[:-1] + ("!" if text[-1] != "!" else "?")


class CatalogFixtureApprovalTests(unittest.TestCase):
    def test_the_production_bank_stays_empty(self):
        # Nothing is populated by this change. Playback stays unavailable until the founder approves the wording.
        self.assertEqual(question_speech.APPROVED_PROMPTS, ())

    def test_each_catalog_row_is_approved_on_its_exact_id_and_text(self):
        for row_id, text in FIXTURES:
            with self.subTest(row=row_id):
                self.assertEqual(question_speech.approved_text_for({"id": row_id, "question": text}, prompts=FIXTURES), text)

    def test_whitespace_alone_is_forgiven(self):
        for row_id, text in FIXTURES:
            with self.subTest(row=row_id):
                spaced = "  " + text.replace(" ", "   ") + "\n"
                self.assertEqual(question_speech.approved_text_for({"id": row_id, "question": spaced}, prompts=FIXTURES), text)

    def test_a_changed_character_is_refused(self):
        for row_id, text in FIXTURES:
            with self.subTest(row=row_id):
                changed = changed_last_character(text)
                self.assertIsNone(question_speech.approved_text_for({"id": row_id, "question": changed}, prompts=FIXTURES))

    def test_the_right_text_under_another_id_is_refused(self):
        for row_id, text in FIXTURES:
            with self.subTest(row=row_id):
                self.assertIsNone(question_speech.approved_text_for({"id": "VOH-NOT-A-ROW-99", "question": text}, prompts=FIXTURES))
        # One row's text under another row's ID is refused too: the ID and the text must both match.
        self.assertIsNone(
            question_speech.approved_text_for({"id": FIXTURES[1][0], "question": FIXTURES[0][1]}, prompts=FIXTURES)
        )

    def test_member_or_ai_wording_around_a_row_is_refused(self):
        for row_id, text in FIXTURES:
            with self.subTest(row=row_id):
                personal = "Thinking about your work at a named employer, " + text
                self.assertIsNone(question_speech.approved_text_for({"id": row_id, "question": personal}, prompts=FIXTURES))
                self.assertIsNone(question_speech.approved_text_for({"id": row_id, "question": text + " Tell me more."}, prompts=FIXTURES))

    def test_only_the_exact_rows_are_marked_speakable_when_the_bank_holds_the_fixtures(self):
        exact_id, exact_text = FIXTURES[3]
        questions = [
            {"id": exact_id, "question": exact_text, "type": "detail"},
            {"id": exact_id, "question": changed_last_character(exact_text), "type": "detail"},
            {"id": "VOH-NOT-A-ROW-99", "question": exact_text, "type": "detail"},
            {"id": FIXTURES[0][0], "question": "A question the AI wrote about the member's own employer.", "type": "choice"},
        ]
        with mock.patch.object(question_speech, "APPROVED_PROMPTS", FIXTURES):
            marked = question_speech.mark_speakable(questions)
        self.assertEqual([q["speakable"] for q in marked], [True, False, False, False])
        # The saved list itself is not changed: the flag is added to the copy the page receives.
        self.assertNotIn("speakable", questions[0])

    def test_speech_stays_off_with_the_flag_off_even_when_fixtures_are_present(self):
        with mock.patch.dict(os.environ, {"CT_INTERVIEW_SPEECH_ENABLED": ""}), mock.patch.object(question_speech, "APPROVED_PROMPTS", FIXTURES):
            self.assertFalse(question_speech.speech_enabled())
            self.assertFalse(question_speech.speech_ready())


if __name__ == "__main__":
    unittest.main()
