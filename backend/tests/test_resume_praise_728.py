"""#728: a finished resume carries no praise the person never gave ("Known for clear, respectful communication", "comfortable in a
fast-paced environment"), on the general build, on both job-targeted paths and in the Word file. Praise the person wrote themselves
stays, and what is left of a sentence still reads well. Made-up people and records only; no AI call.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import unittest

from career import praise
from tests.test_resume_accuracy_720 import CLERK, PATHS, SAVED_ROLE, Builds, draft, role

TARGETED = PATHS[1:]
PLAIN = "Records clerk who catalogued incoming folders."


class PrintedPraise(Builds):
    def check_summary(self, drafted, expected, paths=PATHS, **kwargs):
        def check(body):
            self.assertEqual(body["resume_data"]["summary"], expected)

        self.every_path(draft(SAVED_ROLE, summary=drafted), check, paths=paths, **kwargs)

    def test_praise_nobody_gave_is_not_printed_anywhere(self):
        self.saved_role()
        written = draft(SAVED_ROLE, summary="Records clerk who catalogued incoming folders, known for clear, respectful communication. "
                                            "Comfortable in a fast-paced environment.")

        def check(body):
            self.assertEqual(body["resume_data"]["summary"], PLAIN)
            for text in self.documents(body):  # built from the response, and downloaded from the saved version
                for praised in ("Known for", "known for", "respectful", "Comfortable", "fast-paced"):
                    self.assertNotIn(praised, text)
                self.assertIn(PLAIN, text)
            told = self.told(body)  # the member is told what changed
            self.assertIn("now reads: " + PLAIN, told)
            self.assertIn("Comfortable in a fast-paced environment. | left out", told)

        self.every_path(written, check)

    def test_praise_words_are_taken_out_and_the_rest_still_reads_well(self):
        self.saved_role()
        self.check_summary("Dependable, detail-oriented records clerk who catalogued incoming folders.", PLAIN)
        self.check_summary("A highly organized and reliable records clerk who catalogued incoming folders.",
                           "A records clerk who catalogued incoming folders.")

    def test_a_summary_that_is_only_praise_prints_no_summary(self):
        self.saved_role()
        written = draft(SAVED_ROLE, summary="Friendly, accurate and dependable. Known for careful, checklist-based accuracy.")

        def check(body):
            self.assertEqual(body["resume_data"]["summary"], "")
            for text in self.documents(body):
                self.assertNotIn("PROFESSIONAL SUMMARY", text)
                self.assertNotIn("checklist", text)

        self.every_path(written, check)

    def test_praise_the_person_wrote_in_a_saved_role_stays(self):
        self.saved_role(description=CLERK + "\nKnown for patience with visitors.")
        written = draft(role("Records Clerk", SAVED_ROLE["subtitle"], CLERK, "Known for patience with visitors."),
                        summary="Records clerk known for patience with visitors.")

        def check(body):
            self.assertEqual(body["resume_data"]["summary"], "Records clerk known for patience with visitors.")
            self.assertEqual(self.jobs(body)[0][2], [CLERK, "Known for patience with visitors."])

        self.every_path(written, check)

    def test_praise_in_their_own_saved_headline_and_summary_counts(self):
        self.saved_role()
        res = self.call("PUT", "/profile/summary", self.a, json={"summary": "I am dependable and I like order."})
        self.assertEqual(res.status_code, 200, res.text)
        kept = "Dependable records clerk who catalogued incoming folders."
        self.check_summary(kept, kept)

    def test_praise_they_typed_in_the_interview_counts(self):
        self.saved_role()
        typed = [{"question": "How did you work?", "type": "detail", "answer": "I was careful with every folder."}]
        kept = "Careful records clerk who catalogued incoming folders."
        self.check_summary(kept, kept, paths=TARGETED, qa=typed)

    def test_a_statement_that_says_no_or_never_does_not_support_praise(self):
        self.saved_role()
        self.check_summary(PLAIN + " Comfortable in a fast-paced environment.", PLAIN, paths=TARGETED,
                           facts=("I was never comfortable in a fast-paced environment.",))

    def test_praise_added_to_a_job_line_puts_their_own_words_back(self):
        self.saved_role()
        for drafted in ("Carefully catalogued incoming folders.", "Catalogued incoming folders, known for accuracy."):
            written = draft(role("Records Clerk", SAVED_ROLE["subtitle"], drafted), summary=PLAIN)
            with self.subTest(drafted=drafted):
                self.every_path(written, lambda body: self.assertEqual(self.jobs(body)[0][2], [CLERK]))

    def test_a_headline_phrase_that_is_praise_is_left_out(self):
        self.saved_role()
        written = draft(SAVED_ROLE, headline="Records Clerk | Dependable | Detail-Oriented")

        def check(body):
            self.assertEqual(body["resume_data"]["headline"], "Records Clerk")

        self.every_path(written, check)

    def test_a_praising_skills_heading_goes_without_being_called_the_members_statement(self):
        self.saved_role()
        self.saved_skill("Record keeping")
        written = draft(SAVED_ROLE, skills=["Strong Core Tools: Record keeping"])

        def check(body):
            self.assertEqual(body["resume_data"]["skills"], ["Record keeping"])
            self.assertNotIn("Strong", self.told(body))  # the writer's heading, not something the member said

        self.every_path(written, check)


class WhatCountsAsPraise(unittest.TestCase):
    def test_praise_is_recognised(self):
        for sentence in ("Known for clear, respectful communication.", "Recognized for accuracy.", "Comfortable in a fast-paced environment.",
                         "Thrives under pressure.", "Enjoys helping people.", "Excellent communicator.", "Hard-working team player.",
                         "Brings a positive attitude to every shift.", "Strong attention to detail.", "Highly organized.",
                         "Passionate about service.", "Quick learner.", "Proven ability to stay calm.", "Patient and friendly with visitors.",
                         "Results-driven and self-motivated."):
            with self.subTest(sentence=sentence):
                self.assertTrue(praise.unsupported(sentence, ["Catalogued incoming folders."]), sentence)

    def test_plain_facts_are_not_praise(self):
        for sentence in ("Maintained patient care records.", "Built data-driven reports.", "Organized incoming files by date.",
                         "Calmed upset customers.", "Answered the phone and cleared tables.",
                         "Customer-facing professional with five years in retail.", "Filed confidential records.",
                         "Responsible for ordering supplies.", "Trusted to open the store.", "Checked labels for accuracy.",
                         "Experienced in record keeping and filing.", "Served positive patient identification checks.",
                         "Worked alongside skilled trades and skilled nursing staff.", "Skilled in record keeping.",
                         "Worked at Warm Springs Bakery."):
            with self.subTest(sentence=sentence):
                self.assertEqual(praise.unsupported(sentence, ["Catalogued incoming folders."]), "", sentence)

    def test_what_is_left_of_a_sentence_reads_as_a_sentence(self):
        own = ["Handled cash payments."]
        for drafted, left in (
            ("Cashier with five years of experience, known for accuracy.", "Cashier with five years of experience."),
            ("Experienced cashier, comfortable in a fast-paced environment.", "Experienced cashier."),
            ("Cashier with experience handling payments and known for a friendly manner.", "Cashier with experience handling payments."),
            ("Dependable, detail-oriented cashier with experience handling payments.", "Cashier with experience handling payments."),
            ("Handles cash accurately and efficiently.", "Handles cash."),
            ("An excellent cashier with five years of experience.", "A cashier with five years of experience."),
            # a list of describing words: the praise leaves it without stray commas or "and"
            ("Provides prompt, courteous, and efficient service at the register.", "Provides prompt service at the register."),
            ("Provides courteous, efficient, and prompt service at the register.", "Provides prompt service at the register."),
            ("Responsible, punctual, and honest cashier with experience handling payments.", "Cashier with experience handling payments."),
            ("Cashier with experience in cash handling and friendly service.", "Cashier with experience in cash handling."),
            ("Quickly and accurately handles cash.", "Quickly handles cash."),
            ("Handles cash quickly and accurately while assisting customers.", "Handles cash quickly while assisting customers."),
            # a reputation or disposition that follows the job directly
            ("Experienced cashier known for quick, accurate service and a calm approach.", "Experienced cashier."),
            ("Dedicated cashier with experience stocking shelves, known among coworkers for patience.", "Cashier with experience stocking shelves."),
            ("Handles transactions with accuracy and care.", "Handles transactions."),
            ("Customer friendly cashier with retail experience.", "Cashier with retail experience."),
            ("Maintains accurate records and provides courteous service.", "Maintains records and provides service."),
            # the whole of a compound goes, never half of it
            ("Customer service oriented cashier with retail experience.", "Cashier with retail experience."),
            ("Highly skilled cashier with retail experience.", "Cashier with retail experience."),
            ("Award-winning, top-performing cashier with retail experience.", "Cashier with retail experience."),
            ("Cash handling is a strong point.", ""),
            ("Cash handling and filing are strong points.", ""),
            ("Filing and counting are strong suits.", ""),
            ("Great with people and handles cash.", ""),
            ("Cashier who goes above and beyond for every customer.", ""),
            # nothing sensible would be left, so the whole sentence goes
            ("Cashier with excellent communication and problem-solving skills.", ""),
            ("Cashier with customer service and communication skills.", ""),
            ("An honest, hardworking cashier.", ""),
            ("I am a hard worker and a team player.", ""),
            ("Comfortable using point of sale systems.", ""),
            ("Warm and welcoming presence at the front desk.", ""),
            ("Friendly and accurate cashier.", ""),
            ("Dependable in handling cash.", ""),
            ("Cashier who is friendly and accurate.", ""),
            ("Known for careful, checklist-based accuracy.", ""),
            ("Brings strong communication skills and a positive attitude to every shift.", ""),
        ):
            with self.subTest(drafted=drafted):
                self.assertEqual(praise.without_praise(drafted, own)[0], left)

    def test_a_sentence_without_praise_is_returned_exactly(self):
        sentence = "Cashier with five years of experience handling cash payments."
        self.assertEqual(praise.without_praise(sentence, []), (sentence, ""))

    def test_removing_praise_never_changes_what_is_left_into_another_claim(self):
        own = ["Handled cash."]
        for drafted in (
            # a comparison: lifting the adverb would leave "more than other staff"
            "Handles cash more accurately than other staff.", "Handles cash as carefully as anyone.",
            "Handles cash more quickly and accurately than other staff.",
            # no clause boundary, or a negation: what came before is not a sentence
            "Records clerk whose reputation for accuracy is well established.", "Records clerk who is not comfortable with phones.",
            "Cashier who earned a reputation for accuracy.",
            # a word that only modified the praise cannot be left behind
            "Provides particularly friendly service.", "Provides genuinely excellent service.", "Offers refreshingly friendly service.",
            "Gives really great attention to every order.", "Handles cash particularly accurately.", "Keeps a wonderfully organized and calm desk.",
            # two describing words share a noun: cutting at the "and" or the comma would leave the first one with nothing to describe
            "Offers a genuinely warm and friendly welcome.", "Offers a warm, friendly welcome.", "Offers a caring and friendly welcome.",
        ):
            with self.subTest(drafted=drafted):
                self.assertEqual(praise.without_praise(drafted, own)[0], "")

    def test_a_word_that_is_a_fact_there_is_left_alone(self):
        for sentence in ("Coordinated patient referrals.", "Reviewed patient billing and patient discharge papers.",
                         "Able to calm upset customers.", "Organized, filed, and labeled records.", "Available for a flexible schedule.",
                         "Has reliable transportation.", "Was effectively the shift lead.", "Wrote user friendly instructions."):
            with self.subTest(sentence=sentence):
                self.assertEqual(praise.without_praise(sentence, ["Handled cash."]), (sentence, ""))

    def test_the_same_words_used_of_something_else_do_not_back_praise(self):
        for sentence, own in (("Reliable clerk who filed records.", ["Recommended reliable printers and filed records."]),
                              ("Friendly cashier.", ["Worked with a friendly team at the counter."]),
                              ("Known for friendly service.", ["The shop was known for friendly service."]),
                              ("Patient cashier.", ["Scheduled patient transport."])):
            with self.subTest(sentence=sentence, own=own):
                self.assertTrue(praise.unsupported(sentence, own))
        for sentence, own in (("Reliable cashier.", ["Reliability"]), ("Reliable cashier.", ["Known as a reliable clerk."]),
                              ("Reliable cashier.", ["I am very reliable and punctual."]), ("Accurate cashier.", ["Kept accurate records."]),
                              ("Careful cashier.", ["My supervisor praised me for careful counting."]),
                              ("Patient and calm cashier.", ["Friendly and patient with visitors.", "Calm under pressure"])):
            with self.subTest(sentence=sentence, own=own):
                self.assertEqual(praise.unsupported(sentence, own), "")

    def test_the_persons_own_sentence_is_never_cut(self):
        own = ["Recommended reliable printers and filed records."]
        self.assertEqual(praise.without_praise(own[0], own), (own[0], ""))

    def test_their_own_words_keep_the_praise_one_line_at_a_time(self):
        for sentence, own in (("Dependable cashier.", ["I am dependable."]),
                              ("Detail-oriented cashier.", ["Attention to detail"]),
                              ("Known for accuracy.", ["I was known for accuracy at the register."]),
                              ("Comfortable in a fast-paced environment.", ["I am comfortable working in a fast-paced environment."]),
                              ("Patient with visitors.", ["Showed patience with visitors."]),
                              # two soft skills saved separately back a phrase that names both
                              ("Communication and problem-solving skills.", ["Communication", "Problem solving"])):
            with self.subTest(sentence=sentence):
                self.assertEqual(praise.unsupported(sentence, own), "")
        # the words are there, but not as the person's own praise
        for sentence, own in (("Known for accuracy.", ["Checked totals for accuracy.", "Known for baking."]),
                              ("Comfortable in a fast-paced environment.", ["Worked in a fast-paced kitchen."]),
                              ("Dependable cashier.", ["I am not dependable before 9."]),
                              ("Patient with visitors.", ["Maintained patient records."])):
            with self.subTest(sentence=sentence, own=own):
                self.assertTrue(praise.unsupported(sentence, own))


if __name__ == "__main__":
    unittest.main()
