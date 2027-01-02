"""(#736) A job comparison or skill scan does not ask again for what the person already answered or already recorded.

Two causes are covered here. The follow-up rounds did not give the AI the saved profile, so it could ask about work already
described; and nothing compared a new question with the ones already answered, so a fresh ID was enough to ask again.

The provider is a fake with fixed, synthetic replies. No network call, no real provider, no real member data.

Run from the backend folder:  python -m unittest tests.test_repeat_questions_736 -v
"""
import os
import time
import types
import unittest
from unittest import mock

import abuse_guard
import elevate
import question_repeats
from career import job_match, skill_scan
from elevate import ElevateError
from models import Experience, Skill
from tests.test_ownership import OwnershipTestCase, SUB_A

# One fictional member. The descriptions are the work on record that must not be asked about again.
ROLE_DESCRIPTION = (
    "Verified archived records against the index and corrected mislabeled folders.\n"
    "Scheduled volunteer shifts for the weekend desk."
)
ON_RECORD = f"""EXPERIENCE:
- Records Assistant at Example Archive (2021 – 2024)
  * {ROLE_DESCRIPTION.splitlines()[0]}
  * {ROLE_DESCRIPTION.splitlines()[1]}

SKILLS (not tied to one specific role):
- Cash handling

EDUCATION:
(none recorded yet)

CERTIFICATIONS:
(none recorded yet)"""

POSTING = "Archive coordinator wanted. Requires records checks, a records management certificate and training of new staff."

SAFE_STEP_ERROR = "We couldn’t complete this step right now. Please try again."


def tool_response(name, data):
    return types.SimpleNamespace(
        stop_reason="tool_use",
        content=[types.SimpleNamespace(type="tool_use", name=name, input=data)],
        usage=None,
    )


def questions_reply(*questions):
    return tool_response("submit_questions", {"questions": list(questions)})


def confirm_reply(*bullets):
    facts = [{"id": f"f{i}", "category": "Records", "bullet_text": text} for i, text in enumerate(bullets, 1)]
    return tool_response("submit_confirm", {"discovered_facts": facts})


def ask(qid, text, kind="yes_no", follow_up_to=None):
    return {"id": qid, "category": "Records", "question": text, "type": kind, "follow_up_to": follow_up_to}


def told(qid, text, answer, kind="yes_no", follow_up_to=None):
    return {**ask(qid, text, kind, follow_up_to), "answer": answer}


def kept(questions, history=(), on_record=""):
    return [q["id"] for q in question_repeats.drop_repeats(questions, history, on_record)]


class Provider:
    """Replaces the Anthropic client for one test. messages.create returns the given replies in order and records each call."""

    def __init__(self, *replies):
        self.client = mock.MagicMock()
        self.client.messages.create.side_effect = list(replies)

    def __enter__(self):
        self._patches = [
            mock.patch("anthropic.Anthropic", return_value=self.client),
            mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": "synthetic-test-key"}),
            mock.patch.object(elevate, "log_usage"),
            mock.patch.object(job_match, "log_usage"),
            mock.patch.object(skill_scan, "log_usage"),
        ]
        for p in self._patches:
            p.start()
        return self

    def __exit__(self, *exc):
        for p in reversed(self._patches):
            p.stop()
        return False

    @property
    def calls(self):
        return self.client.messages.create.call_count

    def prompt(self, call=0):
        return self.client.messages.create.call_args_list[call].kwargs["messages"][0]["content"]

    def system(self, call=0):
        return self.client.messages.create.call_args_list[call].kwargs["system"]


class AQuestionAlreadyAnsweredIsNotAskedAgain(unittest.TestCase):
    ASKED = "Have you trained new staff?"

    def test_the_same_question_under_a_new_id_is_dropped_after_yes_no_and_skip(self):
        for answer in ("yes", "no", "skip"):
            with self.subTest(answer=answer):
                self.assertEqual(kept([ask("q2", self.ASKED)], [told("q1", self.ASKED, answer)]), [])

    def test_the_same_question_in_other_words_is_dropped(self):
        for again in (
            "Have you ever trained new staff?",
            "Did you train any new employees?",
            "Have you trained new team members before?",
            "Do you have experience training new hires?",
            "Have you TRAINED new staff , at all?",
            "Have you trained new staff (for example, on the front desk)?",
            "Have you trained new coworkers in any of your roles?",
        ):
            with self.subTest(again=again):
                self.assertEqual(kept([ask("q2", again)], [told("q1", self.ASKED, "no")]), [])

    def test_a_plain_change_of_verb_form_is_the_same_question(self):
        for first, again in (
            ("Have you sold products?", "Did you sell products?"),
            ("Have you driven a delivery van?", "Do you drive a delivery van?"),
            ("Have you run a weekly meeting?", "Do you run weekly meetings?"),
            ("Have you handled complaints?", "Have you dealt with complaints?"),
            ("Have you helped customers?", "Have you assisted clients?"),
            ("Have you worked weekends?", "Have you worked on the weekend?"),
            ("Have you worked holidays?", "Do you work on holidays?"),
        ):
            with self.subTest(again=again):
                self.assertEqual(kept([ask("q2", again)], [told("q1", first, "no")]), [])

    def test_a_different_question_still_gets_through_after_a_no(self):
        for different in (
            "Have you trained volunteers?",
            "Have you trained new staff on safety rules?",
            "Have you managed new staff?",
            "Have you mentored new staff?",
            "Have you written training guides for new staff?",
            "Have you trained new staff at night?",
        ):
            with self.subTest(different=different):
                self.assertEqual(kept([ask("q2", different)], [told("q1", self.ASKED, "no")]), ["q2"])

    def test_knowing_or_taking_part_is_not_the_same_question_as_doing(self):
        for first, other in (
            ("Have you performed CPR?", "Do you know CPR?"),
            ("Have you done any hiring?", "Have you been involved in hiring?"),
            ("Have you provided support?", "Have you provided IT support?"),
            ("Have you managed orders?", "Have you managed work orders?"),
            ("Have you taken calls?", "Have you been on call?"),
            ("Do you have a car?", "Have you worked on cars?"),
            ("Do you have a degree?", "Are you working on a degree?"),
        ):
            with self.subTest(other=other):
                self.assertEqual(kept([ask("q2", other)], [told("q1", first, "no")]), ["q2"])

    def test_receiving_something_is_not_the_same_question_as_doing_it(self):
        for first, other in (
            ("Have you given safety briefings?", "Have you been given safety briefings?"),
            ("Have you shown the closing checklist?", "Were you shown the closing checklist?"),
            ("Have you trained on the register?", "Have you been trained on the register?"),
        ):
            with self.subTest(other=other):
                self.assertEqual(kept([ask("q2", other)], [told("q1", first, "no")]), ["q2"])

    def test_examples_added_to_an_answered_question_do_not_make_it_new(self):
        for again in (
            "Have you used a CRM (e.g. Salesforce)?",
            "Have you used a CRM, e.g. Salesforce or a similar tool?",
            "Have you used a CRM? For example, to log customer calls.",
        ):
            with self.subTest(again=again):
                self.assertEqual(kept([ask("q2", again)], [told("q1", "Have you used a CRM?", "no")]), [])

    def test_examples_in_the_answered_question_do_not_reopen_it_when_they_are_left_out(self):
        for first in (
            "Have you handled cash (for example, at a register)?",
            "Have you handled cash, e.g. at a register?",
            "Have you handled cash? For example, at a register.",
        ):
            with self.subTest(first=first):
                self.assertEqual(kept([ask("q2", "Have you handled cash?")], [told("q1", first, "skip")]), [])
        # Two different sets of examples may be asking about two different things.
        history = [told("q1", "Have you operated equipment (such as a forklift)?", "no")]
        self.assertEqual(kept([ask("q2", "Have you operated equipment (such as a pallet jack)?")], history), ["q2"])

    def test_a_no_about_one_role_is_not_a_no_about_another(self):
        history = [told("q1", "Have you trained staff in your previous role?", "no")]
        for other in ("Have you trained staff in your current role?", "Have you trained staff?"):
            with self.subTest(other=other):
                self.assertEqual(kept([ask("q2", other)], history), ["q2"])
        self.assertEqual(kept([ask("q2", "Did you train staff in your previous job?")], history), [])

    def test_and_is_not_or(self):
        for first, other in (
            ("Have you trained and supervised staff?", "Have you trained or supervised staff?"),
            ("Have you opened or closed the store?", "Have you opened and closed the store?"),
            ("Have you managed health and safety?", "Have you managed health or safety?"),
        ):
            with self.subTest(other=other):
                self.assertEqual(kept([ask("q2", other)], [told("q1", first, "no")]), ["q2"])

    def test_a_joining_word_written_another_way_is_still_the_same_question(self):
        for first, again in (
            ("Have you managed health and safety?", "Have you managed health & safety?"),
            ("Have you trained new staff?", "And have you trained new staff?"),
        ):
            with self.subTest(again=again):
                self.assertEqual(kept([ask("q2", again)], [told("q1", first, "no")]), [])

    def test_the_same_words_in_another_order_are_another_question(self):
        for first, other in (
            ("Have you managed staff training?", "Have you trained management staff?"),
            ("Have you managed training?", "Have you trained management?"),
            ("Have you planned reviews?", "Have you reviewed plans?"),
        ):
            with self.subTest(other=other):
                self.assertEqual(kept([ask("q2", other)], [told("q1", first, "no")]), ["q2"])

    def test_using_a_thing_is_not_the_same_question_as_doing_it(self):
        for first, other in (
            ("Have you performed risk assessments?", "Have you used risk assessments?"),
            ("Have you done risk assessments?", "Have you used risk assessments?"),
            ("Have you conducted audits?", "Have you worked with audits?"),
        ):
            with self.subTest(other=other):
                self.assertEqual(kept([ask("q2", other)], [told("q1", first, "no")]), ["q2"])
        # "Experience with" names neither, so it is still the same question.
        for again in ("Do you have experience with risk assessments?", "Have you worked with risk assessments?"):
            with self.subTest(again=again):
                self.assertEqual(kept([ask("q2", again)], [told("q1", "Have you used risk assessments?", "no")]), [])

    def test_where_and_for_whom_are_part_of_the_question(self):
        for first, other in (
            ("Have you worked as a chef?", "Have you worked with a chef?"),
            ("Have you worked for a bank?", "Have you worked with a bank?"),
            ("Have you used Spanish at work?", "Have you used Spanish?"),
            ("Have you driven on the job?", "Do you drive?"),
            ("Did you hire staff in that role?", "Have you hired staff?"),
        ):
            with self.subTest(other=other):
                self.assertEqual(kept([ask("q2", other)], [told("q1", first, "no")]), ["q2"])

    def test_words_with_a_second_meaning_are_not_treated_as_one(self):
        for first, other in (
            ("Have you made deliveries?", "Have you prepared deliveries?"),
            ("Have you onboarded clients?", "Have you trained clients?"),
            ("Have you balanced the books?", "Have you balanced the schedule?"),
            ("Have you prepared contracts?", "Have you written contracts?"),
            ("Have you confirmed reservations?", "Have you checked reservations?"),
        ):
            with self.subTest(other=other):
                self.assertEqual(kept([ask("q2", other)], [told("q1", first, "no")]), ["q2"])

    def test_words_whose_spelling_is_close_stay_different(self):
        for first, other in (("Have you filed orders?", "Have you filled orders?"), ("Have you done any filing?", "Have you done any filling?")):
            with self.subTest(other=other):
                self.assertEqual(kept([ask("q2", other)], [told("q1", first, "no")]), ["q2"])

    def test_an_example_in_the_middle_does_not_cut_the_question_short(self):
        history = [told("q1", "Have you used tools?", "no")]
        self.assertEqual(kept([ask("q2", "Have you used tools, for example Excel, to build reports?")], history), ["q2"])

    def test_names_that_differ_only_in_punctuation_stay_different(self):
        history = [told("q1", "Have you used C?", "no")]
        self.assertEqual(kept([ask("q2", "Have you used C++?"), ask("q3", "Have you used C#?")], history), ["q2", "q3"])

    def test_a_credential_asked_the_other_way_round_is_the_same_question(self):
        history = [told("q1", "Do you have a CPR certification?", "no")]
        self.assertEqual(kept([ask("q2", "Are you certified in CPR?")], history), [])

    def test_a_credential_question_is_not_the_same_as_the_activity_question(self):
        history = [told("q1", "Have you performed CPR?", "yes")]
        self.assertEqual(kept([ask("q2", "Do you have a CPR certification?")], history), ["q2"])
        history = [told("q1", "Do you hold a CPR certification?", "no")]
        self.assertEqual(kept([ask("q2", "Are you CPR certified?"), ask("q3", "Have you performed CPR?")], history), ["q3"])

    def test_one_batch_does_not_ask_the_same_thing_twice(self):
        batch = [ask("q1", "Have you checked records?"), ask("q2", "Have you verified files?"), ask("q3", "Have you sorted mail?")]
        self.assertEqual(kept(batch), ["q1", "q3"])

    def test_one_batch_does_not_ask_the_same_thing_with_and_without_examples(self):
        plain = ask("q1", "Have you handled cash?")
        with_example = ask("q2", "Have you handled cash (for example, at a register)?")
        self.assertEqual(kept([plain, with_example]), ["q1"])
        self.assertEqual(kept([with_example, plain]), ["q2"])
        # Follow-ups about two different answers stay two; about the same answer they are one.
        history = [told("q1", "Have you trained new staff?", "yes"), told("q2", "Have you handled deliveries?", "yes")]
        how, how_with_example = "How often did you do this?", "How often did you do this (for example, weekly)?"
        self.assertEqual(kept([ask("q3", how, "detail", "q1"), ask("q4", how_with_example, "detail", "q2")], history), ["q3", "q4"])
        self.assertEqual(kept([ask("q5", how, "detail", "q1"), ask("q6", how_with_example, "detail", "q1")], history), ["q5"])

    def test_a_question_with_no_words_to_compare_is_left_alone(self):
        self.assertEqual(kept([ask("q2", "Anything else?")], [told("q1", "Have you sorted mail?", "no")]), ["q2"])

    def test_very_long_text_from_the_browser_or_the_profile_is_compared_quickly(self):
        # The history comes back from the browser, the questions from the AI and the descriptions are free text: none may tie up the server.
        gap = " " * 60_000
        history = [told("q1", "Have you" + gap + "sorted mail?", "no"), told("q2", "(like " * 5_000, "no")]
        record = "EXPERIENCE:\n- Aide at Example\n  * Sorted" + gap + "incoming post."
        started = time.monotonic()
        batch = [ask("q3", "Have you sorted mail" + gap + "?"), ask("q4", "Have you filed records?")]
        self.assertEqual(kept(batch, history, record), ["q4"])
        self.assertLess(time.monotonic() - started, 2.0)

    def test_entries_that_are_not_questions_are_passed_through_untouched(self):
        batch = [{"id": "q1"}, {"id": "q2", "question": None}, "not a question"]
        self.assertEqual(question_repeats.drop_repeats(batch, [None, "x", {"id": "q0"}], ""), batch)


class AFollowUpStillGetsThrough(unittest.TestCase):
    PARENT = "Have you trained new staff?"

    def test_a_detail_question_after_a_yes_is_kept(self):
        for text in ("How many new staff did you train, and how often?", "How did you train new staff?", "What did you cover when you trained new staff?"):
            with self.subTest(text=text):
                follow = ask("q2", text, "detail", "q1")
                self.assertEqual(kept([follow], [told("q1", self.PARENT, "yes")]), ["q2"])

    def test_the_same_follow_up_words_may_be_asked_about_two_different_answers(self):
        history = [
            told("q1", self.PARENT, "yes"),
            told("q2", "Have you handled deliveries?", "yes"),
            told("q3", "How often did you do this?", "weekly", "detail", "q1"),
        ]
        self.assertEqual(kept([ask("q4", "How often did you do this?", "detail", "q2")], history), ["q4"])

    def test_one_more_detail_question_may_follow_a_vague_detail_answer(self):
        history = [told("q1", self.PARENT, "yes"), told("q2", "What did you do when you trained new staff?", "helped", "detail", "q1")]
        self.assertEqual(kept([ask("q3", "How many people did you help train?", "detail", "q2")], history), ["q3"])

    def test_the_same_detail_words_are_not_asked_again_anywhere_in_one_chain(self):
        history = [
            told("q1", self.PARENT, "yes"),
            told("q2", "What did you do when you trained new staff?", "Showed them the till", "detail", "q1"),
            told("q3", "How often did you train new staff?", "Weekly", "detail", "q2"),
        ]
        for follow_up_to in ("q1", "q2", "q3"):
            for again in ("How often did you train new staff?", "What did you do when you trained new staff?", self.PARENT):
                with self.subTest(follow_up_to=follow_up_to, again=again):
                    self.assertEqual(kept([ask("q4", again, "detail", follow_up_to)], history), [])

    def test_a_follow_up_chain_that_points_at_itself_or_at_nonsense_is_survived(self):
        loop = [told("q1", self.PARENT, "yes", "detail", "q2"), told("q2", "How many?", "six", "detail", "q1")]
        junk = [told("q1", self.PARENT, "yes", "detail", {"not": "an id"}), {**told("q2", "How many?", "six"), "id": ["q2"]}]
        for history in (loop, junk):
            self.assertEqual(kept([ask("q3", "How long did you do that for?", "detail", "q1")], history), ["q3"])

    def test_no_detail_question_follows_a_no_or_a_skip(self):
        for answer in ("no", "skip"):
            with self.subTest(answer=answer):
                follow = ask("q2", "How many new staff did you train?", "detail", "q1")
                self.assertEqual(kept([follow], [told("q1", self.PARENT, answer)]), [])

    def test_a_skipped_detail_question_is_not_asked_again(self):
        history = [told("q1", self.PARENT, "yes"), told("q2", "How many did you train?", "", "detail", "q1")]
        self.assertEqual(kept([ask("q3", "Roughly what number of people did you train?", "detail", "q1")], history), [])
        self.assertEqual(kept([ask("q3", "Can you say more about that?", "detail", "q2")], history), [])

    def test_a_skipped_detail_question_does_not_silence_a_different_follow_up(self):
        history = [told("q1", self.PARENT, "yes"), told("q2", "How many did you train?", "", "detail", "q1")]
        for text in ("What topics did you cover with them?", "How did you train them?", "How often did you train new staff?"):
            with self.subTest(text=text):
                self.assertEqual(kept([ask("q3", text, "detail", "q1")], history), ["q3"])

    def test_the_skipped_words_are_not_asked_again_about_the_same_answer(self):
        history = [told("q1", self.PARENT, "yes"), told("q2", "How often did you do this?", "skip", "detail", "q1")]
        # The browser sends ids; an entry without one still counts for the answer it followed.
        without_id = [history[0], {**history[1], "id": None}]
        for again in ("How often did you do this?", "How frequently did you do this?", "Roughly how often did you do this?"):
            for name, sent in (("with id", history), ("without id", without_id)):
                with self.subTest(again=again, history=name):
                    self.assertEqual(kept([ask("q3", again, "detail", "q1")], sent), [])

    def test_counting_people_hours_or_schedules_is_not_counting_the_thing_alone(self):
        history = [told("q1", self.PARENT, "yes"), told("q2", "How many hours did it take?", "", "detail", "q1")]
        self.assertEqual(kept([ask("q3", "How many people-hours did it take?", "detail", "q1")], history), ["q3"])
        history = [told("q1", self.PARENT, "yes"), told("q2", "How many schedules did you manage?", "", "detail", "q1")]
        self.assertEqual(kept([ask("q3", "How many people’s schedules did you manage?", "detail", "q1")], history), ["q3"])

    def test_an_answered_detail_question_is_not_asked_again(self):
        history = [told("q1", self.PARENT, "yes"), told("q2", "How many did you train?", "Six people", "detail", "q1")]
        self.assertEqual(kept([ask("q3", "How many did you train?", "detail", "q1")], history), [])

    def test_a_detail_question_cannot_bring_back_something_answered_no(self):
        history = [told("q1", self.PARENT, "yes"), told("q2", "Have you reconciled invoices?", "no")]
        for follow_up_to in ("q1", None):
            with self.subTest(follow_up_to=follow_up_to):
                sneaky = ask("q3", "How often did you reconcile invoices?", "detail", follow_up_to)
                self.assertEqual(kept([sneaky], history), [])

    def test_a_two_part_asking_phrase_cannot_bring_back_something_answered_no(self):
        history = [told("q1", self.PARENT, "yes"), told("q2", "Have you reconciled invoices?", "no")]
        again = ask("q3", "How often and for how long did you reconcile invoices?", "detail", "q1")
        self.assertEqual(kept([again], history), [])

    def test_a_yes_no_question_marked_as_a_follow_up_is_still_checked(self):
        history = [told("q1", self.PARENT, "yes")]
        self.assertEqual(kept([ask("q2", "Did you train new employees?", "yes_no", "q1")], history), [])


class WorkAlreadyOnRecordIsNotAskedAbout(unittest.TestCase):
    def test_described_work_and_saved_skills_are_dropped(self):
        for text in (
            "Have you verified archived records?",
            "Have you checked archived files for accuracy?",
            "Have you ever corrected mislabeled folders?",
            "Did you schedule volunteers?",
            "Have you handled cash?",
        ):
            with self.subTest(text=text):
                self.assertEqual(kept([ask("q1", text)], on_record=ON_RECORD), [])

    def test_what_is_not_on_record_is_still_asked(self):
        for text in (
            "Do you hold a records management certification?",
            "Have you trained volunteers?",
            "Have you managed volunteer schedules?",
            "Have you verified new hire records?",
            "Have you balanced a cash drawer?",
            "Have you destroyed archived records?",
            "Have you used a barcode scanner?",
            "Do you work weekends?",
        ):
            with self.subTest(text=text):
                self.assertEqual(kept([ask("q1", text)], on_record=ON_RECORD), ["q1"])

    def test_a_detail_question_about_described_work_is_kept(self):
        detail = ask("q1", "How many archived records did you verify in a week?", "detail")
        self.assertEqual(kept([detail], on_record=ON_RECORD), ["q1"])

    def test_a_saved_title_answers_whether_they_worked_as_it(self):
        self.assertEqual(kept([ask("q1", "Have you worked as a records assistant?")], on_record=ON_RECORD), [])
        self.assertEqual(kept([ask("q2", "Have you worked with a records assistant?")], on_record=ON_RECORD), ["q2"])

    def test_a_certificate_on_record_is_not_asked_about(self):
        record = ON_RECORD.replace("CERTIFICATIONS:\n(none recorded yet)", "CERTIFICATIONS:\n- CPR Certification — Example Provider (2025)")
        self.assertEqual(kept([ask("q1", "Do you have CPR certification?"), ask("q2", "Are you CPR certified?")], on_record=record), [])
        self.assertEqual(kept([ask("q3", "Do you have forklift certification?")], on_record=record), ["q3"])

    def test_a_description_counts_only_in_the_order_the_question_asks(self):
        question = [ask("q1", "Have you managed staff training?")]
        record = "EXPERIENCE:\n- Aide at Example (2024)\n  * Trained management staff."
        self.assertEqual(kept(question, on_record=record), ["q1"])
        record = "EXPERIENCE:\n- Aide at Example (2024)\n  * Managed staff training for the branch."
        self.assertEqual(kept(question, on_record=record), [])

    def test_a_description_counts_only_when_the_words_stand_together(self):
        record = "EXPERIENCE:\n- Aide at Example (2024)\n  * Managed a team that processed returns."
        self.assertEqual(kept([ask("q1", "Have you managed returns?")], on_record=record), ["q1"])
        record = "EXPERIENCE:\n- Aide at Example (2024)\n  * Trained two new cashiers."
        self.assertEqual(kept([ask("q2", "Have you trained new cashiers?")], on_record=record), [])

    def test_a_description_of_using_something_does_not_say_they_performed_it(self):
        record = "EXPERIENCE:\n- Aide at Example (2024)\n  * Used risk assessments to prioritize cases."
        self.assertEqual(kept([ask("q1", "Have you performed risk assessments?")], on_record=record), ["q1"])
        self.assertEqual(kept([ask("q2", "Have you used risk assessments?")], on_record=record), [])

    def test_a_line_about_being_taught_does_not_say_they_taught_others(self):
        question = "Have you trained colleagues on Excel?"
        for line in (
            "Trained by colleagues on Excel.",
            "Successfully trained by colleagues on Excel.",
            "Excel taught by colleagues.",
            "Trained in Excel alongside new colleagues.",
        ):
            with self.subTest(line=line):
                record = "EXPERIENCE:\n- Aide at Example (2024)\n  * " + line
                self.assertEqual(kept([ask("q1", question)], on_record=record), ["q1"])
        for line, doing in (
            ("Hired as the first receptionist.", "Have you hired a receptionist?"),
            ("Awarded Employee of the Month.", "Have you awarded Employee of the Month?"),
        ):
            with self.subTest(line=line):
                record = "EXPERIENCE:\n- Aide at Example (2024)\n  * " + line
                self.assertEqual(kept([ask("q1", doing)], on_record=record), ["q1"])
        record = "EXPERIENCE:\n- Aide at Example (2024)\n  * Trained by colleagues on Excel."
        self.assertEqual(kept([ask("q2", "Have you been trained by colleagues on Excel?")], on_record=record), [])
        record = "EXPERIENCE:\n- Aide at Example (2024)\n  * Trained colleagues on Excel.\n  * Certified in CPR by a local provider."
        self.assertEqual(kept([ask("q3", question), ask("q4", "Are you CPR certified?")], on_record=record), [])

    def test_work_they_did_does_not_say_it_was_done_to_them(self):
        for line, question in (
            ("Trained colleagues on Excel.", "Have you been trained by colleagues on Excel?"),
            ("Coached volunteers.", "Were you coached by volunteers?"),
            ("Mentored new staff.", "Have you been mentored by new staff?"),
        ):
            with self.subTest(question=question):
                record = "EXPERIENCE:\n- Aide at Example (2024)\n  * " + line
                self.assertEqual(kept([ask("q1", question)], on_record=record), ["q1"])

    def test_having_taken_part_is_not_having_it_done_to_them(self):
        for line, question in (
            ("Involved in hiring seasonal staff.", "Have you been involved in hiring seasonal staff?"),
            ("Was involved in hiring seasonal staff.", "Were you involved in hiring seasonal staff?"),
            ("Employed as a night cashier.", "Have you been employed as a night cashier?"),
        ):
            with self.subTest(question=question):
                record = "EXPERIENCE:\n- Aide at Example (2024)\n  * " + line
                self.assertEqual(kept([ask("q1", question)], on_record=record), [])
        # Between two questions the difference still counts: "are you involved" is about now.
        history = [told("q1", "Are you involved in hiring seasonal staff?", "no")]
        self.assertEqual(kept([ask("q2", "Have you been involved in hiring seasonal staff?")], history), ["q2"])

    def test_part_of_a_longer_name_counts_only_when_it_carries_its_first_word(self):
        record = "CERTIFICATIONS:\n- Forklift Operator Safety Certification — Example Provider"
        self.assertEqual(kept([ask("q1", "Do you have a forklift certification?")], on_record=record), [])
        self.assertEqual(kept([ask("q2", "Do you have a safety certification?")], on_record=record), ["q2"])

    def test_having_been_trained_is_not_having_trained_others(self):
        record = "EXPERIENCE:\n- Aide at Example (2024)\n  * Was shown the closing checklist."
        self.assertEqual(kept([ask("q1", "Have you shown the closing checklist?")], on_record=record), ["q1"])
        self.assertEqual(kept([ask("q2", "Were you shown the closing checklist?")], on_record=record), [])

    def test_a_product_name_does_not_turn_into_an_everyday_word(self):
        record = "SKILLS (not tied to one specific role):\n- Microsoft Teams\n- Microsoft Office\n- Microsoft Excel\n- Warehouse skills"
        everyday = [ask("q1", "Have you worked in a team?"), ask("q2", "Have you worked in an office?"), ask("q5", "Have you worked in a warehouse?")]
        self.assertEqual(kept(everyday, on_record=record), ["q1", "q2", "q5"])
        self.assertEqual(kept([ask("q3", "Have you used Excel?"), ask("q4", "Do you use Microsoft Teams?")], on_record=record), [])

    def test_a_joining_word_does_not_make_one_word_of_a_name_count(self):
        record = "SKILLS (not tied to one specific role):\n- Health and Safety"
        self.assertEqual(kept([ask("q1", "Do you have health and work experience?")], on_record=record), ["q1"])
        self.assertEqual(kept([ask("q2", "Do you have health and safety experience?")], on_record=record), [])

    def test_a_saved_skill_is_not_asked_about_as_knowledge_either(self):
        self.assertEqual(kept([ask("q1", "Do you know Excel?")], on_record="SKILLS (not tied to one specific role):\n- Excel"), [])

    def test_a_description_that_opens_with_an_adverb_still_counts(self):
        record = "EXPERIENCE:\n- Aide at Example (2024)\n  * Successfully trained new staff on the front desk."
        self.assertEqual(kept([ask("q1", "Have you trained new staff?")], on_record=record), [])

    def test_plans_denials_and_lapsed_items_do_not_count_as_work_on_record(self):
        for line in (
            "  * Never verified archived records.",
            "  * Hoping to learn how to verify archived records.",
            "  * Training to verify archived records.",
            "  * Did not verify archived records.",
        ):
            with self.subTest(line=line):
                record = "EXPERIENCE:\n- Aide at Example (2024)\n" + line
                self.assertEqual(kept([ask("q1", "Have you verified archived records?")], on_record=record), ["q1"])
        lapsed = "CERTIFICATIONS:\n- CPR Certification (expired 2020)"
        self.assertEqual(kept([ask("q1", "Do you have CPR certification?")], on_record=lapsed), ["q1"])


class FollowUpRounds(unittest.TestCase):
    """elevate.discover(on_record=...): the follow-up rounds of the job comparison and the skill scan."""

    HISTORY = [
        told("q1", "Do you hold a records management certification?", "no"),
        told("q2", "Have you trained new staff?", "yes"),
    ]

    def round(self, *replies, history=None, force_finish=False, on_record=ON_RECORD):
        with Provider(*replies) as provider:
            result = elevate.discover(
                {"job_description": POSTING}, ["Records"], self.HISTORY if history is None else history, force_finish, 2,
                check_question_ids=True, on_record=on_record,
            )
        return result, provider

    def test_the_replay_keeps_only_the_follow_up_and_the_new_question(self):
        result, provider = self.round(questions_reply(
            ask("q3", "Do you hold a records management certification?"),
            ask("q4", "Have you ever trained new team members?"),
            ask("q5", "How many new staff did you train, and how often?", "detail", "q2"),
            ask("q6", "Have you verified archived records?"),
            ask("q7", "Have you used a barcode scanner?"),
        ))
        self.assertEqual([q["id"] for q in result["questions"]], ["q5", "q7"])
        self.assertEqual(result["questions"][0]["follow_up_to"], "q2")
        self.assertEqual(provider.calls, 1)

    def test_the_round_gets_the_saved_profile_and_the_rule_for_untrusted_text(self):
        _result, provider = self.round(questions_reply(ask("q3", "Have you used a barcode scanner?")))
        prompt = provider.prompt()
        self.assertIn("Verified archived records against the index", prompt)
        self.assertIn("Cash handling", prompt)
        self.assertIn("never ask about", prompt.lower())
        self.assertIn("never write a discovered fact from it", prompt.lower())
        self.assertIn("SECURITY RULE", provider.system())

    def test_a_round_with_only_repeats_finishes_the_interview_instead_of_asking_again(self):
        result, provider = self.round(
            questions_reply(ask("q3", "Have you trained new staff?")),
            confirm_reply("Trained new staff."),
        )
        self.assertEqual(result["stage"], "confirm")
        self.assertEqual([f["bullet_text"] for f in result["discovered_facts"]], ["Trained new staff."])
        self.assertEqual(provider.calls, 2)
        self.assertIn("FORCE FINISH: true", provider.prompt(1))

    def test_a_provider_that_keeps_repeating_after_being_told_to_finish_gets_the_safe_error(self):
        again = questions_reply(ask("q3", "Have you trained new staff?"))
        with Provider(again, again, again) as provider:
            with self.assertRaises(ElevateError) as caught:
                elevate.discover({"job_description": POSTING}, ["Records"], self.HISTORY, False, 2, check_question_ids=True, on_record=ON_RECORD)
        self.assertEqual(str(caught.exception), SAFE_STEP_ERROR)
        self.assertEqual(provider.calls, 2, "one ordinary round and one forced finish, never a loop")

    def test_a_fact_copied_from_the_profile_is_not_offered_as_a_discovery(self):
        result, _provider = self.round(
            confirm_reply(
                "Trained new staff on the front desk.",
                "Scheduled volunteer shifts for the weekend desk.",
            ),
        )
        self.assertEqual([f["bullet_text"] for f in result["discovered_facts"]], ["Trained new staff on the front desk."])

    def test_one_shared_word_does_not_make_a_copied_profile_line_a_discovery(self):
        record = ON_RECORD.replace("- Cash handling", "- Cash handling\n- Reduced wait times with a new sorting order")
        result, _provider = self.round(confirm_reply("Reduced wait times with a new sorting order."), on_record=record)
        self.assertEqual(result["discovered_facts"], [])

    def test_a_fact_the_person_said_is_kept_even_when_it_matches_the_profile(self):
        history = self.HISTORY + [told("q3", "What did you schedule?", "I scheduled volunteer shifts for the weekend desk", "detail", "q2")]
        result, _provider = self.round(confirm_reply("Scheduled volunteer shifts for the weekend desk."), history=history)
        self.assertEqual(len(result["discovered_facts"]), 1)

    def test_other_callers_are_unchanged(self):
        again = ask("q3", "Have you trained new staff?")
        with Provider(questions_reply(again)) as provider:
            result = elevate.discover({"name": "Synthetic"}, ["Records"], self.HISTORY, False, 2, check_question_ids=True)
        self.assertEqual(result["questions"], [again])
        self.assertNotIn("ALREADY ON RECORD", provider.prompt())


class Routes(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        for patcher in (
            mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "1000/60"}),
            mock.patch.object(abuse_guard, "LIMITER", abuse_guard.SlidingWindowLimiter()),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        abuse_guard.IN_FLIGHT.reset()
        self.onboard(self.a)
        self.onboard(self.b)
        pid = self.profile_id_for(SUB_A)
        with self.Session() as s:
            s.add(Experience(career_profile_id=pid, title="Records Assistant", organization="Example Archive", description=ROLE_DESCRIPTION))
            s.add(Skill(career_profile_id=pid, name="Cash handling"))
            s.commit()

    FIRST_BATCH = (
        {"id": "q1", "category": "Records", "question": "Have you checked archived files for accuracy?"},
        {"id": "q2", "category": "Records", "question": "Do you hold a records management certification?"},
    )

    def test_the_first_comparison_batch_leaves_out_described_work_and_saves_the_same_list(self):
        reply = tool_response("submit_job_comparison", {
            "job_title": "Archive coordinator",
            "match_report": {"match_level": "Low", "match_rationale": "Synthetic.", "strengths": [], "required_qualification_gaps": [], "requirements_met": []},
            "categories": ["Records"],
            "questions": list(self.FIRST_BATCH),
        })
        with Provider(reply):
            res = self.call("POST", "/job-compare", self.a, json={"job_description": POSTING})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual([q["id"] for q in res.json()["questions"]], ["q2"])
        saved = self.call("GET", "/scan-history", self.a).json()[0]["result_data"]["questions"]
        self.assertEqual([q["id"] for q in saved], ["q2"])

    def test_the_first_scan_batch_leaves_out_described_work(self):
        reply = tool_response("submit_skill_scan", {"analysis_summary": "Synthetic.", "categories": ["Records"], "questions": list(self.FIRST_BATCH)})
        with Provider(reply):
            res = self.call("POST", "/skill-scan", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual([q["id"] for q in res.json()["questions"]], ["q2"])

    def test_a_follow_up_round_reads_the_caller_s_own_saved_profile(self):
        for body in ({"job_description": POSTING}, {"skill_scan": True}):
            with self.subTest(flow=next(iter(body))):
                reply = questions_reply(ask("q3", "Have you verified archived records?"), ask("q4", "Have you used a barcode scanner?"))
                with Provider(reply) as provider:
                    res = self.call("POST", "/job-discover", self.a, json={"resume_data": body, "history": [], "round_number": 2})
                self.assertEqual(res.status_code, 200, res.text)
                self.assertEqual([q["id"] for q in res.json()["questions"]], ["q4"])
                self.assertIn("Verified archived records against the index", provider.prompt())

    def test_another_member_s_record_is_never_used(self):
        reply = questions_reply(ask("q3", "Have you verified archived records?"))
        with Provider(reply) as provider:
            res = self.call("POST", "/job-discover", self.b, json={"resume_data": {"skill_scan": True}, "history": [], "round_number": 2})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual([q["id"] for q in res.json()["questions"]], ["q3"])
        self.assertNotIn("Example Archive", provider.prompt())

    def test_a_follow_up_round_saves_nothing(self):
        before = self.call("GET", "/scan-history", self.a).json()
        history = [told("q1", "Do you hold a records management certification?", "no")]
        with Provider(questions_reply(ask("q2", "Have you used a barcode scanner?"))):
            res = self.call("POST", "/job-discover", self.a, json={"resume_data": {"skill_scan": True}, "history": history, "round_number": 2})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self.call("GET", "/scan-history", self.a).json(), before)


if __name__ == "__main__":
    unittest.main()
