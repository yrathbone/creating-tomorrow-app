"""#734: a job match grade rests on every requirement in the posting, counted once, and only on evidence the person gave.

The comparison's two lists are a proposal: before a grade is shown they are checked against the posting and the profile
(career/requirement_inventory.py), and interview facts are checked against the member's answers. Made-up people and postings only; no AI call.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import copy
import time
import unittest
from unittest import mock

import abuse_guard
from career import requirement_inventory as ri
from career.job_fit import compute_job_fit
from tests.test_ownership import OwnershipTestCase

POSTING = ("Records Clerk at Example Office. This role requires paper indexing and invoice reconciliation. "
           "It prefers spreadsheet reporting and volunteer scheduling.")
DUTIES = "Indexed paper files for the records team.\nProduced spreadsheet reports each week.\nAssisted with volunteer scheduling."
PROFILE = f"""EXPERIENCE:
- Office Clerk at Northgate Example (Jan 2022 – Dec 2024)
""" + "".join(f"  * {line}\n" for line in DUTIES.split("\n")) + """
SKILLS (not tied to one specific role):
(none recorded yet)

EDUCATION:
- Example State College: Certificate, Bookkeeping (2021)

CERTIFICATIONS:
- Forklift certification — Example Safety Council (expired 2023)"""


def met(requirement, importance, evidence, **more):
    return {"requirement": requirement, "importance": importance, "source_excerpt": requirement.lower(), "evidence": evidence, **more}


def gap(requirement, importance, status="missing", evidence="", **more):
    return {"requirement": requirement, "importance": importance, "status": status, "explanation": "The writer's words.",
            "how_to_close": "A course.", "source_excerpt": requirement.lower(), "evidence": evidence, **more}


INDEXING = met("Paper indexing", "required", "Indexed paper files")
REPORTING = met("Spreadsheet reporting", "preferred", "Produced spreadsheet reports")
RECONCILIATION = gap("Invoice reconciliation", "required")
SCHEDULING = gap("Volunteer scheduling", "preferred", "partial", "Assisted with volunteer scheduling")
BASELINE = {"match_level": "Average", "match_rationale": "The writer's sentence.", "strengths": ["Paper indexing"],
            "requirements_met": [INDEXING, REPORTING], "required_qualification_gaps": [RECONCILIATION, SCHEDULING]}


def report(met_rows=None, gaps=None, **more):
    return copy.deepcopy({**BASELINE, "requirements_met": BASELINE["requirements_met"] if met_rows is None else met_rows,
                          "required_qualification_gaps": BASELINE["required_qualification_gaps"] if gaps is None else gaps, **more})


def graded(raw, posting=POSTING, profile=PROFILE):
    """(checked report, fit or None, what the interview should also ask about), as the route does it."""
    checked, also = ri.check(raw, posting, profile)
    fit = compute_job_fit(checked)
    ri.match_the_grade(checked, fit)
    return checked, fit, also


def names(rows):
    return [row["requirement"] for row in rows]


class TheCheckedInventory(unittest.TestCase):
    def test_each_requirement_is_listed_once_and_graded(self):
        checked, fit, also = graded(report())
        self.assertEqual((fit["pct"], fit["letter"]), (60, "D"))  # 3 + 0 + 2 + 1 of 10
        self.assertEqual(checked["inventory"], {"complete": True, "problems": [], "corrected": False})
        self.assertEqual(also, [])

    def test_an_omitted_requirement_gives_no_grade_and_is_listed(self):
        for label, gaps, omitted, importance in (("required", [SCHEDULING], "Invoice reconciliation", "required"),
                                                 ("preferred", [RECONCILIATION], "Volunteer scheduling", "preferred")):
            with self.subTest(label):
                checked, fit, also = graded(report(gaps=gaps))
                self.assertIsNone(fit)  # not 86% or 62%
                self.assertEqual((checked["match_level"], checked["match_rationale"]), (ri.NOT_GRADED_LEVEL, ri.NOT_GRADED))
                self.assertEqual(checked["inventory"]["problems"], ["omitted"])
                row = next(r for r in checked["required_qualification_gaps"] if r["requirement"] == omitted)
                self.assertEqual((row["importance"], row["status"], row["explanation"]), (importance, "missing", ri.NOT_YET))
                self.assertEqual(also, [omitted])
                # no later recalculation invents a grade either
                self.assertIsNone(compute_job_fit(checked, [{"category": omitted, "bullet_text": f"Did {omitted.lower()}."}]))

    def test_the_postings_own_word_settles_required_or_preferred(self):
        checked, fit, _ = graded(report(gaps=[gap("Invoice reconciliation", "preferred"), SCHEDULING]))
        self.assertEqual(fit["pct"], 60)  # not 67%
        self.assertEqual(checked["required_qualification_gaps"][0]["importance"], "required")
        self.assertTrue(checked["inventory"]["corrected"])

    def test_a_repeated_row_counts_once(self):
        checked, fit, _ = graded(report(met_rows=[INDEXING, INDEXING, REPORTING]))
        self.assertEqual(fit["pct"], 60)  # not 69%
        self.assertEqual(names(checked["requirements_met"]), ["Paper indexing", "Spreadsheet reporting"])

    def test_one_requirement_with_two_results_gives_no_grade(self):
        checked, fit, _ = graded(report(met_rows=[INDEXING, REPORTING, met("Invoice reconciliation", "required", "Indexed paper files")]))
        self.assertIsNone(fit)
        self.assertIn("conflict", checked["inventory"]["problems"])
        self.assertNotIn("Invoice reconciliation", names(checked["requirements_met"]))  # the lower result is the one shown

    def test_an_offered_choice_counts_once_and_separate_requirements_separately(self):
        posting = "Requires Python or SQL. Requires report writing and data entry."
        profile = "EXPERIENCE:\n- Analyst at Example Co (2022)\n  * Used SQL for monthly report writing and data entry.\n"
        rows = [met("SQL", "required", "Used SQL", source_excerpt="Python or SQL"),
                met("Report writing", "required", "report writing"), met("Data entry", "required", "data entry")]
        split = report(met_rows=rows, gaps=[gap("Python", "required", source_excerpt="Python or SQL")], strengths=[])
        checked, fit, _ = graded(split, posting, profile)
        self.assertEqual(fit["pct"], 100)
        self.assertEqual(names(checked["requirements_met"]), ["Python or SQL", "Report writing", "Data entry"])
        single = report(met_rows=[met("Python or SQL", "required", "Used SQL"), *rows[1:]], gaps=[], strengths=[])
        self.assertEqual(graded(single, posting, profile)[1]["pct"], 100)

    def test_a_met_row_needs_words_from_the_profile(self):
        for label, evidence in (("no quote", ""), ("the posting's words", "invoice reconciliation"), ("invented", "Reconciled all invoices")):
            with self.subTest(label):
                checked, fit, also = graded(report(met_rows=[INDEXING, REPORTING, met("Invoice reconciliation", "required", evidence)],
                                                   gaps=[SCHEDULING], strengths=["Invoice reconciliation experience", "Paper indexing"]))
                self.assertEqual(fit["pct"], 60)
                row = next(r for r in checked["required_qualification_gaps"] if r["requirement"] == "Invoice reconciliation")
                self.assertEqual((row["status"], row["explanation"]), ("missing", ri.NOT_YET))
                self.assertEqual(checked["strengths"], ["Paper indexing"])
                self.assertEqual(also, ["Invoice reconciliation"])

    def test_what_a_quote_can_show(self):
        lines = ri._profile_lines(PROFILE + "\n- Used forklift; observed stock counts; shadowed the billing clerk")
        for requirement, quote, expected in (
                ("Paper indexing", "Indexed paper files for the records team.", "met"),
                ("Volunteer scheduling", "Assisted with volunteer scheduling.", "partial"),
                ("Assisting volunteers", "Assisted with volunteer scheduling.", "met"),
                ("Office clerk experience", "Office Clerk at Northgate Example", "met"),  # the role itself is what is asked
                ("Invoice reconciliation", "Office Clerk at Northgate Example", "missing"),  # a title shows no duty
                ("Bookkeeping", "Example State College: Certificate, Bookkeeping", "missing"),  # a course is not work done
                ("Bookkeeping certificate", "Example State College: Certificate, Bookkeeping", "met"),
                ("Forklift certification", "Forklift certification — Example Safety Council (expired 2023)", "missing"),
                ("Stock counting", "observed stock counts", "missing"),
                ("Billing", "shadowed the billing clerk", "missing")):
            with self.subTest(requirement=requirement, quote=quote):
                self.assertEqual(ri.evidence_level(requirement, quote, lines), expected)

    def test_a_posting_with_no_priority_words_keeps_the_writers_priorities(self):
        posting = "We work with paper indexing, invoice reconciliation, spreadsheet reporting and volunteer scheduling."
        checked, fit, _ = graded(report(gaps=[gap("Invoice reconciliation", "preferred"), SCHEDULING]), posting)
        self.assertEqual(fit["pct"], 67)
        self.assertFalse(checked["inventory"]["corrected"])

    def test_the_level_and_the_sentence_agree_with_the_grade(self):
        checked, fit, _ = graded(report(match_level="High"))
        self.assertEqual((checked["match_level"], checked["match_rationale"]), ("Low", fit["verdict"]))
        agreeing, _, _ = graded(report(match_level="Low"))
        self.assertEqual(agreeing["match_rationale"], "The writer's sentence.")  # nothing changed and the level agrees

    def test_a_requirement_with_no_words_of_the_posting_behind_it_gives_no_grade(self):
        invented = met("Forklift driving", "required", "Indexed paper files", source_excerpt="drive a forklift")
        self.assertIsNone(graded(report(met_rows=[INDEXING, REPORTING, invented]))[1])

    def test_a_report_that_is_not_one_is_left_alone(self):
        for value in (None, "text", {}, {"required_qualification_gaps": []}):
            self.assertEqual(ri.check(value, POSTING, PROFILE), (value, []))


class ReadingThePosting(unittest.TestCase):
    def test_headed_lists_and_not_the_rest_of_the_posting(self):
        posting = ("Teller\n\nResponsibilities:\n- Balance your drawer daily\n\nRequirements:\n- High school diploma or GED\n"
                   "- Excellent written and verbal communication skills\n- Ability to work weekends and holidays\n\n"
                   "Nice to have\n- Previous bank experience\n\nBenefits:\n- Dental insurance\n\nAbout us: a small credit union.")
        self.assertEqual(ri.posting_items(posting), [("High school diploma or GED", "required"),
                                                     ("Excellent written and verbal communication skills", "required"),
                                                     ("Previous bank experience", "preferred")])

    def test_what_follows_the_postings_words(self):
        self.assertEqual(ri.posting_items("Required: CPR certification; Preferred: childcare experience."),
                         [("CPR certification", "required"), ("childcare experience", "preferred")])
        self.assertEqual(ri.posting_items("Commercial driver's license required. Background check required. A clean driving record is preferred."),
                         [("Commercial driver's license", "required"), ("A clean driving record", "preferred")])
        self.assertEqual(ri.posting_items("Join us! You will greet guests and keep tables clean. No experience needed."), [])

    def test_odd_input_stays_quick(self):
        for posting in ("requires " + "a" + " " * 14000 + "b", "Requirements:\n" + "x and " * 2500, "required " * 1600):
            with self.subTest(start=posting[:20]):
                started = time.perf_counter()
                ri.posting_items(posting)
                self.assertLess(time.perf_counter() - started, 2.0)


class InterviewCredit(unittest.TestCase):
    def fit(self, *facts):
        return compute_job_fit(graded(report())[0], [{"category": c, "bullet_text": t} for c, t in facts])["pct"]

    def test_work_the_member_did_earns_its_requirement(self):
        self.assertEqual(self.fit(("Invoice reconciliation", "Reconciled invoices against payments.")), 90)
        self.assertEqual(self.fit(("Volunteer scheduling", "Scheduled volunteers for weekend events.")), 70)

    def test_the_same_work_in_other_words_and_another_category_counts(self):
        self.assertEqual(self.fit(("Accounts payable", "Balanced billing statements against payments.")), 90)

    def test_watching_or_helping_earns_no_more_than_part(self):
        self.assertEqual(self.fit(("Invoice reconciliation", "Observed invoice reconciliation.")), 60)
        self.assertEqual(self.fit(("Volunteer scheduling", "Assisted with volunteer scheduling.")), 60)  # was already part
        self.assertEqual(self.fit(("Invoice reconciliation", "Helped with invoice reconciliation.")), 75)  # missing to part
        self.assertEqual(self.fit(("Invoice reconciliation", "Helped suppliers by reconciling their invoices.")), 90)
        self.assertEqual(self.fit(("Invoice reconciliation", "Assisted customers and reconciled invoices.")), 90)
        self.assertEqual(self.fit(("Invoice reconciliation", "Assisted the manager with invoice reconciliation.")), 75)
        self.assertEqual(self.fit(("Invoice reconciliation", "Assisted with invoice reconciliation and filing.")), 75)

    def test_one_shared_word_in_another_category_is_not_evidence(self):
        python = {"requirements_met": [], "required_qualification_gaps": [gap("Python", "required")]}
        self.assertEqual(compute_job_fit(python, [{"category": "Reporting", "bullet_text": "Used Python for reports."}])["pct"], 0)


def asked(qid, category, answer, kind="yes_no", follow_up_to=None, question=None):
    return {"id": qid, "category": category, "question": question or f"Have you done {category.lower()}?", "type": kind,
            "follow_up_to": follow_up_to, "answer": answer}


def drafted(text, *ids, category="Invoice reconciliation"):
    return {"id": "f1", "category": category, "bullet_text": text, "source_question_ids": list(ids)}


class InterviewFacts(unittest.TestCase):
    YES = [asked("q1", "Invoice reconciliation", "yes"),
           asked("q2", "Invoice reconciliation", "I matched every supplier invoice to the payment each Friday.", "detail", "q1")]
    SAID = "Reconciled supplier invoices against payments each Friday."

    def kept(self, fact, history):
        return ri.interview_facts([fact], history)

    def test_a_fact_the_answers_state_is_kept(self):
        self.assertEqual(self.kept(drafted(self.SAID, "q2"), self.YES), [drafted(self.SAID, "q2")])

    def test_no_and_skip_and_a_bare_yes_give_nothing(self):
        for answer in ("no", "skip"):
            history = [asked("q1", "Invoice reconciliation", answer), *self.YES[1:]]
            with self.subTest(answer=answer):
                self.assertEqual(self.kept(drafted(self.SAID, "q1"), history), [])
                self.assertEqual(self.kept(drafted(self.SAID, "q2"), history), [])  # the follow-up's question was declined
        self.assertEqual(self.kept(drafted(self.SAID, "q1"), self.YES[:1]), [])

    def test_a_fact_that_cites_nothing_real_or_something_else_gives_nothing(self):
        other = [asked("q3", "Volunteer scheduling", "yes"),
                 asked("q4", "Volunteer scheduling", "I booked weekend helpers.", "detail", "q3")]
        for fact in (drafted(self.SAID), drafted(self.SAID, "q9"), drafted(self.SAID, "q4"), {"bullet_text": self.SAID}):
            with self.subTest(fact=fact):
                self.assertEqual(self.kept(fact, [*self.YES, *other]), [])

    def test_a_denial_in_the_members_words_gives_nothing(self):
        history = [asked("q2", "Invoice reconciliation", "I never did invoice reconciliation, I only filed them.", "detail")]
        self.assertEqual(self.kept(drafted("Reconciled invoices.", "q2"), history), [])

    def test_helping_or_watching_is_not_written_up_as_doing(self):
        helped = [asked("q2", "Invoice reconciliation", "I helped my supervisor reconcile invoices.", "detail")]
        kept = self.kept(drafted("Reconciled invoices.", "q2"), helped)
        self.assertEqual(kept[0]["limited_to"], "Reconciled invoices.")
        base = graded(report())[0]
        self.assertEqual(compute_job_fit(base, kept)["pct"], 75)  # part, not met
        kept[0]["bullet_text"] = "Reconciled invoices every week."  # the member's own edit is their statement
        self.assertEqual(compute_job_fit(base, kept)["pct"], 90)
        watched = [asked("q2", "Invoice reconciliation", "I watched invoice reconciliation.", "detail")]
        self.assertEqual(self.kept(drafted("Reconciled invoices.", "q2"), watched), [])

    def test_a_malformed_history_is_not_an_error(self):
        history = [{"id": "q2", "type": "detail", "answer": "I matched supplier invoices.", "follow_up_to": ["q1"]}, {"id": 5}, "text"]
        self.assertEqual(len(self.kept(drafted("Reconciled supplier invoices.", "q2"), history)), 1)

    def test_the_unsupported_statement_goes_and_the_supported_one_stays(self):
        history = [asked("q1", "Invoice reconciliation", "no"), asked("q3", "Volunteer scheduling", "yes"),
                   asked("q4", "Volunteer scheduling", "I booked volunteers for weekend events.", "detail", "q3")]
        facts = [drafted("Reconciled invoices.", "q1"),
                 drafted("Booked volunteers for weekend events.", "q4", category="Volunteer scheduling")]
        self.assertEqual(ri.interview_facts(facts, history), facts[1:])


def gap_fit(requirement, statement):
    one = {"requirements_met": [], "required_qualification_gaps": [gap(requirement, "required")]}
    return compute_job_fit(one, [{"category": requirement, "bullet_text": statement}])["pct"]


class WhatCodexFoundInRoundOne(unittest.TestCase):
    DENIED = "Never used Python, Java and SQL."
    CLEAN = "Processed returns with no errors and balanced the drawer."

    def test_a_denial_reaches_every_item_listed_after_it(self):
        lines = ri._profile_lines(f"EXPERIENCE:\n- Clerk at Example (2022)\n  * {self.DENIED}\n  * {self.CLEAN}\n")
        for requirement in ("Python", "Java", "SQL"):
            with self.subTest(requirement):
                self.assertEqual(ri.evidence_level(requirement, self.DENIED, lines), "missing")
                self.assertEqual(gap_fit(requirement, self.DENIED), 0)
        # "no errors" denies errors, not what they did next
        self.assertEqual(ri.evidence_level("Cash balancing", self.CLEAN, lines), "met")

    def test_the_question_does_not_state_the_work_for_the_member(self):
        history = [asked("q1", "Invoice reconciliation", "yes"),
                   asked("q2", "Invoice reconciliation", "I filed invoices in folders.", "detail", "q1")]
        for statement in ("Reconciled invoices against payments each Friday.", "Reconciled invoices.", "Filed invoices in folders each Friday.",
                          "Filed 500 invoices."):
            with self.subTest(statement):
                self.assertEqual(ri.interview_facts([drafted(statement, "q2")], history), [])
        self.assertEqual(len(ri.interview_facts([drafted("Filed invoices in folders.", "q2")], history)), 1)
        history[1]["answer"] = "I never reconciled; I filed invoices."
        self.assertEqual(ri.interview_facts([drafted("Reconciled invoices.", "q2")], history), [])

    def test_an_answer_that_only_adds_detail_leaves_the_question_to_name_the_work(self):
        history = [asked("q1", "Invoice reconciliation", "yes", question="Have you done invoice reconciliation?"),
                   asked("q2", "Invoice reconciliation", "Every Friday, for two years.", "detail", "q1")]
        self.assertEqual(len(ri.interview_facts([drafted("Reconciled invoices each Friday for 2 years.", "q2")], history)), 1)
        self.assertEqual(ri.interview_facts([drafted("Reconciled invoices daily.", "q2")], history), [])

    def test_either_side_of_a_choice_meets_it(self):
        posting = "Requires Python or SQL."
        two = report(met_rows=[], gaps=[gap(r, "required", source_excerpt="Python or SQL") for r in ("Python", "SQL")], strengths=[])
        one = report(met_rows=[], gaps=[gap("Python or SQL", "required")], strengths=[])
        for label, raw in (("two rows", two), ("one row", one)):
            checked = graded(raw, posting, "")[0]
            for statement, pct in (("Used SQL to query customer records.", 100), ("Used Python for reports.", 100), ("Filed papers.", 0)):
                with self.subTest(label, statement=statement):
                    fact = {"category": "Python or SQL", "bullet_text": statement}
                    self.assertEqual(compute_job_fit(checked, [fact])["pct"], pct)
        self.assertEqual(gap_fit("Degree or equivalent experience", "Gained equivalent experience."), 0)  # not two choices


def shown(requirement, line, quote):
    return ri.evidence_level(requirement, quote, ri._profile_lines("EXPERIENCE:\n" + line + "\n"))


class WhatCodexFoundInRoundTwo(unittest.TestCase):
    def test_a_certificate_is_not_the_same_requirement_as_experience(self):
        posting = "Requires CPR experience and CPR certification."
        profile = "EXPERIENCE:\n- Aide at Example (2022)\n  * Gave CPR in two emergencies.\n"
        experience, certificate = met("CPR experience", "required", "Gave CPR"), gap("CPR certification", "required")
        checked, fit, _ = graded(report(met_rows=[experience], gaps=[certificate], strengths=[]), posting, profile)
        self.assertEqual((fit["pct"], checked["inventory"]["problems"]), (50, []))
        self.assertEqual(names(checked["required_qualification_gaps"]), ["CPR certification"])
        dropped, none, _ = graded(report(met_rows=[experience], gaps=[], strengths=[]), posting, profile)
        self.assertIsNone(none)  # one row does not answer for both
        self.assertEqual(names(dropped["required_qualification_gaps"]), ["CPR certification"])

    def test_a_quote_is_judged_inside_its_sentence(self):
        for requirement, line, quote, expected in (
                ("Python", "  * Never used Python.", "used Python", "missing"),
                ("Volunteer scheduling", "  * Assisted with volunteer scheduling.", "volunteer scheduling", "partial"),
                ("Billing", "  * Shadowed the billing clerk.", "billing clerk", "missing"),
                ("Forklift certification", "  * Forklift certification, expired 2023.", "Forklift certification", "missing"),
                ("Invoice reconciliation", "  * Completed a course in invoice reconciliation.", "invoice reconciliation", "missing"),
                ("Invoice reconciliation", "  * Completed training in invoice reconciliation.", "invoice reconciliation", "missing"),
                ("SQL", "  * Never used Python and SQL.", "SQL", "missing"),
                ("Office manager experience", "- Assistant to the Office Manager at Acme (2022)", "Office Manager", "missing")):
            with self.subTest(line=line, quote=quote):
                self.assertEqual(shown(requirement, line, quote), expected)

    def test_work_beside_a_course_a_denial_or_help_still_counts(self):
        for requirement, line, quote in (
                ("Invoice reconciliation", "  * Reconciled invoices after completing training.", "Reconciled invoices"),
                ("Invoice reconciliation", "  * Never missed a shift and reconciled invoices daily.", "reconciled invoices daily"),
                ("Forklift operation", "  * Completed a forklift course and drove a forklift daily.", "drove a forklift daily"),
                ("Volunteer scheduling", "  * Helped customers and reconciled the volunteer scheduling board.",
                 "reconciled the volunteer scheduling board"),
                ("Staff training", "  * Responsible for training new staff.", "training new staff"),
                ("Office manager experience", "- Office Manager at Acme (2022)", "Office Manager"),
                ("SQL", "  * Never used Python, I wrote SQL reports.", "wrote SQL reports")):
            with self.subTest(line=line, quote=quote):
                self.assertEqual(shown(requirement, line, quote), "met")


def one_job(*lines):
    return "EXPERIENCE:\n- Aide at Example (2022)\n" + "".join(f"  * {line}\n" for line in lines)


class ACertificateAskedForBelongsToEverySide(unittest.TestCase):
    """The word for the certificate or licence is shared by both sides of "X or Y": doing the work alone meets neither."""

    def test_experience_alone_meets_neither_side(self):
        for requirement, statement in (("CPR or first aid certification", "Performed CPR in two emergencies."),
                                       ("CPR or first aid certification", "Gave first aid at events."),
                                       ("Certification in CPR or first aid", "Gave first aid at events."),
                                       ("Licensed RN or LPN", "Worked alongside LPN staff daily.")):
            with self.subTest(requirement=requirement, statement=statement):
                self.assertEqual(gap_fit(requirement, statement), 0)

    def test_either_certificate_still_meets_it(self):
        for requirement, statement in (("CPR or first aid certification", "Holds a CPR certification."),
                                       ("CPR or first aid certification", "Holds a first aid certification."),
                                       ("Certification in CPR or first aid", "Earned a certification in first aid."),
                                       ("Licensed RN or LPN", "I am a licensed LPN."),
                                       ("Python or SQL", "Used SQL to query customer records."),
                                       ("Forklift experience or CDL certification", "Operated a forklift daily."),
                                       ("Licensed plumber or apprentice", "Worked as an apprentice.")):  # an apprentice holds no licence
            with self.subTest(requirement=requirement, statement=statement):
                self.assertEqual(gap_fit(requirement, statement), 100)

    def test_a_row_for_a_certificate_needs_words_that_name_one(self):
        for label, posting, requirement, excerpt in (
                ("either", "Requires CPR or first aid certification.", "CPR or first aid certification", "CPR or first aid certification"),
                ("row without the word", "Requires CPR certification.", "CPR", "CPR certification"),
                ("shared by and", "Requires CPR and AED certification.", "CPR", "CPR and AED certification")):
            with self.subTest(label):
                row = met(requirement, "required", "Performed CPR", source_excerpt=excerpt)
                rows = [row] + ([met("AED certification", "required", "Holds an AED certification", source_excerpt=excerpt)]
                                if label == "shared by and" else [])
                profile = one_job("Performed CPR in two emergencies.", "Holds an AED certification.")
                checked = graded(report(met_rows=rows, gaps=[], strengths=[]), posting, profile)[0]
                self.assertNotIn(requirement, names(checked["requirements_met"]))
                self.assertIn(requirement, names(checked["required_qualification_gaps"]))

    def test_what_shows_a_certificate_and_what_does_not_need_one(self):
        for requirement, profile, quote in (
                ("CPR certification", one_job("Holds a CPR certification."), "CPR certification"),
                ("CPR certification", one_job("CPR certification"), "CPR certification"),
                ("CPR certification", "CERTIFICATIONS:\n- CPR/AED, Example Red Cross\n", "CPR/AED, Example Red Cross"),
                ("CPR or first aid certification", one_job("I am CPR certified."), "CPR certified"),
                ("Forklift experience or certification", one_job("Drove a forklift daily."), "Drove a forklift daily"),
                ("Software license management", one_job("Managed software licenses for 40 users."), "Managed software licenses"),
                ("CPR certification", one_job("Earned my CPR certification in 2025."), "Earned my CPR certification"),
                ("CPR certification", one_job("My CPR certification is current."), "My CPR certification"),
                ("Experience creating certificates for students", one_job("Created certificates for students."), "Created certificates"),
                ("Experience managing software licenses", one_job("Managed software licenses for 40 users."), "Managed software licenses"),
                ("Manage software licenses", one_job("Managed software licenses for 40 users."), "Managed software licenses"),
                ("Commercial driver's license", one_job("Holds a CDL."), "Holds a CDL"),
                ("PMP certification", one_job("PMP, 2025."), "PMP"),
                ("Notary license", one_job("Commissioned notary public."), "Commissioned notary public"),
                ("Preparing certificates", one_job("Prepared certificates for clients."), "Prepared certificates"),
                ("Experience with forklift certification", one_job("Scheduled forklift certification classes."), "forklift certification")):
            with self.subTest(requirement=requirement, quote=quote):
                posting = f"Requires {requirement}."
                checked = graded(report(met_rows=[met(requirement, "required", quote)], gaps=[], strengths=[]), posting, profile)[0]
                self.assertEqual(names(checked["requirements_met"]), [requirement])

    def test_keeping_or_holding_a_licence_still_asks_for_it(self):
        for requirement in ("Maintain a current RN license", "Holds a valid RN license", "Current RN license", "Experience and an RN license"):
            with self.subTest(requirement=requirement):
                self.assertEqual(shown(requirement, "  * Worked as an RN on nights.", "Worked as an RN"), "missing")

    def test_having_kept_a_certificate_up_is_holding_it(self):
        for line in ("Maintained CPR certification throughout employment.", "I renewed CPR certification.", "I received CPR certification.",
                     "I got CPR certification.", "Completed CPR certification course.", "CPR certification status: active."):
            with self.subTest(line=line):
                self.assertEqual(shown("CPR certification", f"  * {line}", "CPR certification"), "met")

    def test_a_long_certificate_name_is_read_as_one(self):
        held = ("I have an American Red Cross CPR certification.", "Holds an American Red Cross CPR certification.",
                "I currently hold an American Red Cross CPR/AED certification.", "I have also completed a Red Cross CPR certification.",
                "Maintained an active American Heart Association CPR certification.")
        for line in held:
            with self.subTest(held=line):
                self.assertEqual(shown("CPR certification", f"  * {line}", "CPR"), "met")
        for line in ("Pursuing an American Red Cross CPR certification.", "Studying for the American Heart Association CPR certification.",
                     "Completed training for staff on American Red Cross CPR certification.",
                     "Maintained all American Red Cross CPR certifications for staff.",
                     "Completed coursework for the American Red Cross CPR certification."):
            with self.subTest(not_held=line):
                self.assertEqual(shown("CPR certification", f"  * {line}", "CPR"), "missing")

    def test_work_on_other_certificates_is_not_holding_one(self):
        for line, quote in (("Maintained CPR certification records for the office.", "CPR certification records"),
                            ("Maintained staff CPR certification.", "CPR certification"),
                            ("Maintained CPR certification database.", "CPR certification database"),
                            ("Tracked CPR certification renewals.", "CPR certification renewals")):
            with self.subTest(line=line):
                self.assertEqual(shown("CPR certification", f"  * {line}", quote), "missing")

    def test_a_certificate_not_yet_held_does_not_count(self):
        for line in ("Pursuing CPR certification.", "Working toward CPR certification.", "Studying for CPR certification.",
                     "CPR certification (pending).", "CPR certification in progress.", "CPR certification, expected 2027."):
            with self.subTest(line=line):
                self.assertEqual(shown("CPR certification", f"  * {line}", line), "missing")
        entry = ri._profile_lines("CERTIFICATIONS:\n- CPR certification (expected 2027)\n")
        self.assertEqual(ri.evidence_level("CPR certification", "CPR certification", entry), "missing")
        both = "Holds a CPR certification, pursuing an AED certification."
        self.assertEqual(shown("CPR certification", f"  * {both}", "Holds a CPR certification"), "met")
        other = "Holds an AED certification, pursuing CPR certification."
        self.assertEqual(shown("CPR certification", f"  * {other}", "CPR certification"), "missing")
        shared = "Pursuing CPR and studying for AED certification."  # the certificate word comes in the next part
        self.assertEqual(shown("CPR certification", f"  * {shared}", "CPR"), "missing")
        for line in ("Holds a CPR certification, pending renewal.", "CPR certification, expected to renew in 2028.",
                     "Holds a CPR certification and is preparing for an AED course.", "Holds a CPR certification; working toward a promotion.",
                     "Holds a CPR certification and provides training for new hires.", "CPR certification used daily working toward our safety goals."):
            with self.subTest(held=line):
                self.assertEqual(shown("CPR certification", f"  * {line}", "CPR certification"), "met")

    def test_a_shared_certificate_word_is_listed_on_each_side_of_and(self):
        self.assertEqual(ri.posting_items("Requires CPR and AED certification."),
                         [("CPR certification", "required"), ("AED certification", "required")])


class FiguresTellRequirementsApart(unittest.TestCase):
    TWO = "Requires 2 years of warehouse experience. Prefers 5 years of warehouse experience."
    PROFILE = one_job("Worked 2 years in the warehouse.")
    SHORT = met("2 years of warehouse experience", "required", "Worked 2 years in the warehouse")
    LONG = gap("5 years of warehouse experience", "preferred")

    def test_two_figures_are_two_requirements(self):
        checked, fit, _ = graded(report(met_rows=[self.SHORT], gaps=[self.LONG], strengths=[]), self.TWO, self.PROFILE)
        self.assertEqual((fit["pct"], checked["inventory"]["problems"]), (60, []))  # 3 of 5, not "Not graded"
        self.assertEqual(names(checked["requirements_met"]), ["2 years of warehouse experience"])
        self.assertEqual(names(checked["required_qualification_gaps"]), ["5 years of warehouse experience"])

    def test_leaving_one_of_them_out_gives_no_grade(self):
        for first, second in (("2 years of warehouse experience", "5 years of warehouse experience"), ("ISO 9001", "ISO 27001"),
                              ("Level 2 food hygiene", "Level 3 food hygiene"), ("Class A license", "Class B license"),
                              ("two years of driving", "five years of driving")):
            with self.subTest(second):
                raw = report(met_rows=[], gaps=[gap(first, "required")], strengths=[])
                checked, fit, _ = graded(raw, f"Requires {first}. Requires {second}.", "")
                self.assertIsNone(fit)
                listed = [name.lower() for name in names(checked["required_qualification_gaps"])]  # an added row is capitalized
                self.assertEqual(listed, [first.lower(), second.lower()])

    def test_rows_that_lost_their_figure_are_told_apart_by_what_they_quote(self):
        short = met("Warehouse experience", "required", "Worked 2 years in the warehouse", source_excerpt="2 years of warehouse experience")
        long_ = gap("Warehouse experience", "preferred", source_excerpt="5 years of warehouse experience")
        checked, fit, _ = graded(report(met_rows=[short], gaps=[long_], strengths=[]), self.TWO, self.PROFILE)
        self.assertEqual((fit["pct"], checked["inventory"]["problems"]), (60, []))

    def test_a_restatement_that_quotes_only_part_still_counts_once(self):
        posting = "Requires 2 years of warehouse experience. Requires invoice reconciliation."
        profile = one_job("Worked 2 years in warehouse experience roles.")
        full = met("2 years of warehouse experience", "required", "2 years in warehouse experience")
        for excerpt in ("warehouse experience", ""):
            with self.subTest(excerpt=excerpt):
                part = met("Warehouse experience", "required", "warehouse experience roles", source_excerpt=excerpt)
                checked, fit, _ = graded(report(met_rows=[full, part], gaps=[gap("Invoice reconciliation", "required")], strengths=[]),
                                         posting, profile)
                self.assertEqual((fit["pct"], names(checked["requirements_met"])), (50, ["2 years of warehouse experience"]))  # not 67%

    def test_experience_and_a_figure_of_it_are_two_lines_of_a_posting(self):
        posting = "Requires warehouse experience. Prefers 5 years of warehouse experience."
        some = met("Warehouse experience", "required", "Worked 2 years in the warehouse")
        checked, fit, _ = graded(report(met_rows=[some], gaps=[self.LONG], strengths=[]), posting, self.PROFILE)
        self.assertEqual((fit["pct"], checked["inventory"]["problems"]), (60, []))

    def test_a_figure_the_posting_never_gave_is_not_a_requirement(self):
        invented = gap("5 years of warehouse experience", "required", source_excerpt="2 years of warehouse experience")
        checked, fit, _ = graded(report(met_rows=[self.SHORT], gaps=[invented], strengths=[]),
                                 "Requires 2 years of warehouse experience.", self.PROFILE)
        self.assertIsNone(fit)

    def test_one_requirement_restated_without_its_figure_still_counts_once(self):
        posting = "Requires 2 years of warehouse experience."
        restated = met("Warehouse experience", "required", "Worked 2 years in the warehouse", source_excerpt="2 years of warehouse experience")
        checked, fit, _ = graded(report(met_rows=[{**self.SHORT, "source_excerpt": "2 years of warehouse experience"}, restated],
                                        gaps=[], strengths=[]), posting, self.PROFILE)
        self.assertEqual((fit["pct"], names(checked["requirements_met"])), (100, ["2 years of warehouse experience"]))


class NoWordThePersonDidNotSay(unittest.TestCase):
    FILED = [asked("q2", "Invoice reconciliation", "I filed invoices in folders.", "detail")]

    def test_one_added_word_is_too_many(self):
        for statement in ("Filed international invoices.", "Filed invoices, certified.", "Filed multiple invoices.",
                          "Filed invoices in folders for clients.", "Expertly filed invoices."):
            with self.subTest(statement):
                self.assertEqual(ri.interview_facts([drafted(statement, "q2")], self.FILED), [])

    def test_saying_about_how_many_claims_nothing_more(self):
        history = [asked("q1", "Orders", "I processed 50 orders a day.", "detail")]
        self.assertEqual(len(ri.interview_facts([drafted("Processed about 50 orders daily.", "q1")], history)), 1)

    def test_their_words_joined_differently_are_kept(self):
        for statement in ("Filed invoices in folders.", "Filed the invoices into their folders."):
            with self.subTest(statement):
                self.assertEqual(len(ri.interview_facts([drafted(statement, "q2")], self.FILED)), 1)


class ThroughTheRoutes(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        for patcher in (mock.patch.dict("os.environ", {"RATE_LIMIT_USER": "1000/60"}),
                        mock.patch.object(abuse_guard, "LIMITER", abuse_guard.SlidingWindowLimiter())):
            patcher.start()
            self.addCleanup(patcher.stop)
        abuse_guard.IN_FLIGHT.reset()
        self.onboard(self.a)
        res = self.call("POST", "/experiences", self.a, json={"title": "Office Clerk", "organization": "Northgate Example",
                                                             "start_date": "Jan 2022", "end_date": "Dec 2024", "description": DUTIES})
        self.assertEqual(res.status_code, 200, res.text)

    def compare(self, raw):
        stand_in = {"job_title": "Records Clerk", "match_report": raw, "categories": ["Invoice reconciliation (required)"], "questions": []}
        with mock.patch("career.routes.compare_to_job", return_value=copy.deepcopy(stand_in)):
            res = self.call("POST", "/job-compare", self.a, json={"job_description": POSTING})
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def saved(self, scan_id):
        return next(s for s in self.call("GET", "/scan-history", self.a).json() if s["id"] == scan_id)

    def test_the_saved_comparison_is_the_checked_one_and_reopens_the_same(self):
        body = self.compare(report(gaps=[gap("Invoice reconciliation", "preferred"), SCHEDULING], match_level="High"))
        self.assertEqual((body["job_fit"]["pct"], body["match_report"]["match_level"]), (60, "Low"))
        entry = self.saved(body["scan_history_id"])
        self.assertEqual(entry["result_data"]["job_fit"], body["job_fit"])
        self.assertEqual(entry["result_data"]["match_report"], body["match_report"])
        self.assertEqual(entry["summary_text"], body["match_report"]["match_rationale"])
        again = self.call("POST", "/job-fit", self.a, json={"match_report": body["match_report"], "confirmed_facts": []})
        self.assertEqual(again.json()["job_fit"], body["job_fit"])
        self.onboard(self.b)
        self.assertEqual(self.call("GET", f"/scan-history/{body['scan_history_id']}/report", self.b).status_code, 404)
        self.assertEqual(self.call("GET", "/scan-history", self.b).json(), [])

    def test_a_comparison_missing_a_requirement_shows_no_grade(self):
        body = self.compare(report(gaps=[SCHEDULING], match_level="High"))
        self.assertIsNone(body["job_fit"])
        self.assertEqual(body["match_report"]["match_level"], ri.NOT_GRADED_LEVEL)  # no "High" beside a list with a gap in it
        self.assertIsNone(self.saved(body["scan_history_id"])["result_data"]["job_fit"])
        self.assertIn("Invoice reconciliation", body["categories"])  # the interview still asks about it
        self.assertIn("Invoice reconciliation", names(body["match_report"]["required_qualification_gaps"]))
        again = self.call("POST", "/job-fit", self.a, json={"match_report": body["match_report"], "confirmed_facts": []})
        self.assertIsNone(again.json()["job_fit"])

    def test_the_interview_offers_only_facts_the_answers_state(self):
        history = [asked("q1", "Invoice reconciliation", "no"), asked("q3", "Volunteer scheduling", "yes"),
                   asked("q4", "Volunteer scheduling", "I scheduled volunteers for weekend events.", "detail", "q3")]
        facts = [drafted("Reconciled invoices.", "q1"),
                 drafted("Scheduled volunteers for weekend events.", "q4", category="Volunteer scheduling"),
                 drafted("Scheduled international volunteers for weekend events.", "q4", category="Volunteer scheduling")]
        with mock.patch("career.routes.discover", return_value={"stage": "confirm", "discovered_facts": copy.deepcopy(facts)}) as ai:
            res = self.call("POST", "/job-discover", self.a, json={"resume_data": {"job_description": POSTING}, "history": history,
                                                                  "categories": [], "round_number": 2})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual([f["bullet_text"] for f in res.json()["discovered_facts"]], ["Scheduled volunteers for weekend events."])
        self.assertTrue(ai.call_args.kwargs["cite_sources"])
        base = self.compare(report())
        after = self.call("POST", "/job-fit", self.a, json={"match_report": base["match_report"], "confirmed_facts": res.json()["discovered_facts"]})
        self.assertEqual(after.json()["job_fit"]["pct"], 70)


if __name__ == "__main__":
    unittest.main()
