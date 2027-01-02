"""#724: a finished resume lists only skills the member saved or approved, on the general build, on both job-targeted paths (with a wording
plan, and when planning is unavailable) and in the Word file. A course is not shown as work experience, and every saved skill is still there.
A stand-in writer drafts something wrong; the real routes run. Made-up people and records only; no AI call.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import copy
import unittest
from unittest import mock

from career import job_match, provenance, term_pipeline
from tests.test_resume_accuracy_720 import CLERK, PATHS, POSTING, SAVED_ROLE, Builds, draft, role

TARGETED = PATHS[1:]
COURSE = "Spreadsheet Basics course"


def listed(body) -> list[str]:
    """Each skill printed in the Skills section, one by one."""
    items = []
    for line in body["resume_data"]["skills"]:
        label, sep, rest = line.partition(":")
        items += [i.strip() for i in (rest if sep else label).split(",") if i.strip()]
    return items


class ListedSkills(Builds):
    def build_with_facts(self, path, written, facts, qa=()):
        """A job-targeted build whose approved facts carry the category and source the page sends."""
        def stand_in(name, *args, **kwargs):
            if name == "career_term_plan" and path == "targeted with a plan":
                return {"terms": []}
            if name == "career_job_build_resume":
                return {"resume_data": copy.deepcopy(written)}
            raise job_match.JobMatchError("not available in this test")

        with mock.patch.object(job_match, "_call_with_retry", stand_in):
            res = self.call("POST", "/job-build-resume", self.a, json={
                "job_description": POSTING, "name": "Sam Rivera", "contact": "sam@example.com", "confirmed_facts": facts, "qa_history": list(qa)})
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def test_a_skill_the_member_never_saved_is_not_listed(self):
        self.saved_role()
        self.saved_skill("Record keeping")
        self.saved_skill("Customer service")
        written = draft(SAVED_ROLE, skills=["Record keeping, Cash Management, Banking", "Office: Operations Director, Customer service, Folder cataloguing"])

        def check(body):
            self.assertEqual(sorted(listed(body)), ["Customer service", "Record keeping"])
            for text in self.documents(body):
                for unsaved in ("Cash Management", "Banking", "Operations Director", "Folder cataloguing"):  # Operations Director is the posting's title
                    self.assertNotIn(unsaved, text)
            # a label derived from their own work is recorded for review with the saved version, not reported as a statement of theirs
            self.assertIn("Folder cataloguing", body["resume_data"]["truth_review"]["skills_not_saved"])
            self.assertNotIn("Folder cataloguing", self.told(body))

        self.every_path(written, check)

    def test_a_group_heading_cannot_list_a_skill_the_member_never_saved(self):
        self.saved_role()
        self.saved_skill("Record keeping")
        self.saved_skill("Scheduling")
        self.saved_skill("Alphabetising")
        written = draft(SAVED_ROLE, skills=["Banking & Cash Management: Record keeping", "Tools: Scheduling", "Record keeping: Alphabetising"])

        def check(body):
            self.assertEqual(body["resume_data"]["skills"][:3], ["Record keeping", "Tools: Scheduling", "Record keeping: Alphabetising"])
            for text in self.documents(body):
                self.assertNotIn("Banking", text)
                self.assertNotIn("Cash Management", text)
            self.assertIn("Banking", body["resume_data"]["truth_review"]["skills_not_saved"])
            self.assertNotIn("Banking", self.told(body))  # the writer's heading, not a statement of the member's

        self.every_path(written, check)

    def test_every_saved_skill_is_listed_even_when_the_draft_left_it_out(self):
        role_id = self.saved_role()
        saved = ["Record keeping", "Scheduling", "Working at heights", "Point of sale system operation", "C#"]
        for name in saved[:-1]:
            self.saved_skill(name)
        self.saved_skill(saved[-1], role_id)  # tied to a role
        written = draft(SAVED_ROLE, skills=["Records: Scheduling Calls, C++"])

        def check(body):
            self.assertEqual(sorted(listed(body)), sorted(saved))
            for text in self.documents(body):
                for name in saved:
                    self.assertIn(name, text)
                self.assertNotIn("C++", text)

        self.every_path(written, check)

    def test_a_skill_saved_as_a_whole_sentence_is_still_not_printed(self):
        self.saved_role()
        sentence = "Answered questions from visitors at the front desk and helped them find the right form"
        self.saved_skill(sentence)
        self.saved_skill("Record keeping")
        self.every_path(draft(SAVED_ROLE, skills=[sentence]), lambda body: self.assertEqual(listed(body), ["Record keeping"]))

    def test_with_nothing_saved_there_is_no_skills_section(self):
        self.saved_role()

        def check(body):
            self.assertEqual(body["resume_data"]["skills"], [])
            for text in self.documents(body):
                self.assertNotIn("CORE SKILLS", text)
                self.assertNotIn("Banking", text)

        self.every_path(draft(SAVED_ROLE, skills=["Banking"]), check)

    def test_a_course_is_not_work_experience(self):
        self.saved_role()
        res = self.call("POST", "/certifications", self.a, json={"name": COURSE})
        self.assertEqual(res.status_code, 200, res.text)
        written = draft(role("Records Clerk", SAVED_ROLE["subtitle"], CLERK, "Used spreadsheets daily."),
                        summary="Records clerk who catalogued incoming folders. Experienced with spreadsheets.",
                        skills=["Spreadsheets"], certifications=[COURSE])
        no = [{"question": "Have you used spreadsheets at work?", "type": "yes_no", "answer": "no", "category": "Spreadsheets"}]

        def check(body):
            self.assertEqual(listed(body), [])
            self.assertEqual(self.jobs(body), [("Records Clerk", SAVED_ROLE["subtitle"], [CLERK])])
            self.assertNotIn("spreadsheet", body["resume_data"]["summary"].lower())
            for text in self.documents(body):
                self.assertIn(COURSE, text)  # the course itself stays, as a course
                self.assertEqual(text.lower().count("spreadsheet"), 1)

        for path in PATHS:
            with self.subTest(path=path):
                check(self.build(path, written, qa=no if path != "general" else ()))
            with self.subTest(path=path, asked="no question"):
                check(self.build(path, written))

    def test_a_qualification_named_after_a_true_claim_does_not_remove_the_sentence(self):
        self.saved_role()
        self.saved_skill("Record keeping")
        res = self.call("POST", "/certifications", self.a, json={"name": "Welding certificate"})
        self.assertEqual(res.status_code, 200, res.text)
        kept = ["Experienced with record keeping and certified in welding.", "Skilled in record keeping and holds a welding certificate.",
                "Experienced with record keeping and a welding certificate.", "Used record keeping software during a welding course."]
        claimed = ["Experienced with record keeping and welding.", "Experienced with certified welding.",
                   "Experienced with record keeping, and used welding daily.", "Used welding daily after completing a course."]
        # Without a wording plan, an older name check already removed the first two before #724 (it reads "certified" and "holds" as new names).
        for sentence in kept + claimed:
            written = draft(SAVED_ROLE, summary="Records clerk. " + sentence)
            expected = "Records clerk. " + sentence if sentence in kept else "Records clerk."
            with self.subTest(sentence=sentence):
                self.every_path(written, lambda body: self.assertEqual(body["resume_data"]["summary"], expected),
                                paths=PATHS[:2] if sentence in kept[:2] else PATHS)

    def test_a_school_name_or_an_empty_list_is_not_a_course_subject(self):
        # "(none recorded yet)" under Certifications and the school's own name are not things the person studied
        self.saved_role(description="Filed intake cards.")
        res = self.call("POST", "/education", self.a, json={"institution": "Riverside College", "degree": "BA", "field_of_study": "Economics"})
        self.assertEqual(res.status_code, 200, res.text)
        for bullet in ("Recorded intake cards.", "Filed Riverside intake cards."):
            written = draft(role("Records Clerk", SAVED_ROLE["subtitle"], bullet), summary="Records clerk.", skills=())
            with self.subTest(bullet=bullet):
                self.every_path(written, lambda body: self.assertEqual(self.jobs(body)[0][2], [bullet]))

    def test_the_headline_lists_only_what_is_the_members_own(self):
        self.saved_role()
        self.saved_skill("Record keeping")
        written = draft(SAVED_ROLE, headline="Records Clerk | Record keeping | Cash Management | Banking & Scheduling")
        res = self.call("POST", "/certifications", self.a, json={"name": COURSE})  # a subject only studied is not a headline strength
        self.assertEqual(res.status_code, 200, res.text)
        written["headline"] += " | Spreadsheets"

        def check(body):
            self.assertEqual(body["resume_data"]["headline"], "Records Clerk | Record keeping")
            for text in self.documents(body):
                for unsaved in ("Cash Management", "Banking", "Scheduling"):
                    self.assertNotIn(unsaved, text)

        self.every_path(written, check)

    def test_a_term_the_member_approved_for_this_resume_is_listed(self):
        self.saved_role()
        facts = [{"category": "Label printing", "bullet_text": "I printed shelf labels for the reading room.", "source": "keyword_check"},
                 {"category": "Microfilm", "bullet_text": "Has real hands-on experience with Microfilm.", "source": "typed_term"},
                 {"category": "Front desk", "bullet_text": "Covered the visitor sign-in sheet on Fridays.", "source": ["not a name"]}]
        written = draft(SAVED_ROLE, skills=["Label printing, Microfilm, Visitor sign-in, Front desk"])
        for path in TARGETED:
            with self.subTest(path=path):
                body = self.build_with_facts(path, written, facts)
                # only the terms the member picked; neither a topic label ("Front desk") nor words inside an approved sentence are a pick
                self.assertEqual(sorted(listed(body)), ["Label printing", "Microfilm"])

    def test_words_in_an_approved_sentence_are_not_an_approved_skill(self):
        # facts as the interview sends them, with no pick behind them: a negation, a course, and words said in passing
        self.saved_role()
        self.saved_skill("Record keeping")
        facts = [{"category": c, "bullet_text": s} for c, s in (
            ("Microfilm", "I have not used Microfilm."), ("Cash", "Never handled cash."), ("Laminating", "I took a course on Laminating."),
            ("Front desk", "Covered for the front desk manager on Fridays."))]
        written = draft(SAVED_ROLE, headline="Records Clerk | Cash", skills=["Cash: Record keeping", "Microfilm, Cash, Laminating, Manager"])
        for path in TARGETED:
            with self.subTest(path=path):
                body = self.build_with_facts(path, written, facts)
                self.assertEqual(listed(body), ["Record keeping"])
                self.assertEqual(body["resume_data"]["skills"], ["Record keeping"])  # no "Cash:" heading from "Never handled cash"
                self.assertEqual(body["resume_data"]["headline"], "Records Clerk")
                for text in self.documents(body):
                    for word in ("Microfilm", "Cash", "Laminating", "Manager"):
                        self.assertNotIn(word, text)

    def test_the_posting_title_is_listed_only_when_the_member_saved_it(self):
        self.saved_role()
        self.saved_skill("Record keeping")
        written = draft(SAVED_ROLE, skills=["Operations Director, Record keeping", "Operations Director: Record keeping"])
        picked = [{"category": "Operations Director", "bullet_text": "Has real hands-on experience with Operations Director.", "source": "typed_term"}]

        def absent(body):
            self.assertEqual(listed(body), ["Record keeping"])
            for text in self.documents(body):
                self.assertNotIn("Operations Director", text.split("CORE SKILLS")[1].split("PROFESSIONAL EXPERIENCE")[0])

        self.every_path(written, absent)
        for path in TARGETED:  # picked for one resume only, never saved
            with self.subTest(path=path, picked=True):
                absent(self.build_with_facts(path, written, picked))

        self.saved_skill("Operations director")  # now it is the member's own skill: listed, once
        self.every_path(draft(SAVED_ROLE, skills=["Record keeping"]),
                        lambda body: self.assertEqual(sorted(listed(body)), ["Operations director", "Record keeping"]))
        self.every_path(written, lambda body: self.assertEqual(sorted(s.lower() for s in listed(body)), ["operations director", "record keeping"]))

    def test_a_long_saved_skill_name_is_listed(self):
        self.saved_role()
        long_names = ["Secure file transfer setup and monitoring for outside partner offices",
                      "Cleaning and sanitizing food preparation areas to health code standards"]
        for name in long_names:
            self.saved_skill(name)

        def check(body):
            for name in long_names:
                self.assertEqual(body["resume_data"]["skills"].count(name), 1)
                for text in self.documents(body):  # built from the response, and re-downloaded from the saved version
                    self.assertEqual(text.count(name), 1)
            self.assertNotIn("saved_skills_not_printed", body["resume_data"].get("truth_review", {}))

        for drafted in ((), long_names):  # left out by the writer, and drafted by the writer
            self.every_path(draft(SAVED_ROLE, skills=drafted), check)

    def test_a_long_saved_sentence_is_left_off_and_recorded(self):
        self.saved_role()
        self.saved_skill("Record keeping")
        sentences = ["I answer the front desk phone and take messages for staff",
                     "Kept the visitor log up to date at the front desk.",
                     "Responsible for ordering supplies and keeping the stock room in order"]
        for sentence in sentences:
            self.saved_skill(sentence)

        def check(body):
            self.assertEqual(listed(body), ["Record keeping"])
            self.assertEqual(body["resume_data"]["truth_review"]["saved_skills_not_printed"], sentences)

        self.every_path(draft(SAVED_ROLE), check)

    def test_which_long_saved_names_read_as_sentences(self):
        for name in ("Answered questions from visitors at the front desk and helped them find forms",
                     "I sort the incoming mail and deliver it to every office",
                     "Filed and retrieved folders for staff whenever they asked for them",
                     "Kept the visitor log up to date at the front desk.",
                     "Responsible for ordering supplies and keeping the stock room in order"):
            with self.subTest(name=name):
                self.assertTrue(term_pipeline.reads_as_sentence(name))
        for name in ("Point of sale system operation",
                     "I sort mail.",  # eight words or fewer are always listed
                     "Electrical maintenance and troubleshooting for Class I hazardous locations",
                     "Cleaning floors, windows, counters, sinks and bins in shared offices, etc.",
                     "Preparing quarterly sales tax filings for small businesses across the U.S.",
                     "Secure file transfer setup and monitoring (I and II) for partner offices"):
            with self.subTest(name=name):
                self.assertFalse(term_pipeline.reads_as_sentence(name))

    def test_a_picked_term_the_member_said_no_to_stays_off(self):
        self.saved_role()
        self.saved_skill("Record keeping")
        picked = [{"category": "Equipment inspections", "bullet_text": "Has real hands-on experience with Equipment inspections.",
                   "source": "typed_term"}]
        no = [{"question": "Did you conduct equipment inspections?", "type": "yes_no", "answer": "no", "category": "Equipment inspections"}]
        for path in TARGETED:
            with self.subTest(path=path):
                body = self.build_with_facts(path, draft(SAVED_ROLE, skills=["Equipment inspections, Record keeping"]), picked, no)
                self.assertEqual(listed(body), ["Record keeping"])

    def test_a_saved_skill_the_member_said_no_to_for_this_job_stays_off(self):
        self.saved_role()
        self.saved_skill("Equipment inspections")
        self.saved_skill("Record keeping")
        written = draft(SAVED_ROLE, skills=["Equipment inspections, Record keeping"])
        no = [{"question": "Did you conduct equipment inspections?", "type": "yes_no", "answer": "no", "category": "Equipment inspections"}]
        for path in TARGETED:
            with self.subTest(path=path):
                self.assertEqual(listed(self.build(path, written, qa=no)), ["Record keeping"])
        self.assertEqual(sorted(listed(self.build("general", written))), ["Equipment inspections", "Record keeping"])

    def test_a_skill_of_a_role_still_to_be_confirmed_is_not_listed(self):
        self.saved_role()
        res = self.call("POST", "/experiences", self.a, json={"title": "Page", "organization": "", "description": "", "needs_confirmation": True,
                                                             "confirmation_reason": "incomplete"})
        self.assertEqual(res.status_code, 200, res.text)
        self.saved_skill("Shelf reading", res.json()["id"])
        self.saved_skill("Record keeping")
        self.every_path(draft(SAVED_ROLE, skills=["Shelf reading, Record keeping"]),
                        lambda body: self.assertEqual(listed(body), ["Record keeping"]))

    def test_a_saved_sentence_the_writer_echoes_is_left_off_and_the_record_matches(self):
        # Short parts joined by "and" or "&" got past the earlier tidy step, so the sentence printed while the record said it was left off.
        self.saved_role()
        self.saved_skill("Record keeping")
        sentences = ["I answer the front desk phone and take messages for staff",
                     "I sort the mail and file forms and help them",
                     "I check the log & sweep the hall & help my team",
                     "Responsible for stamps and logs and keys and the mail"]
        for sentence in sentences:
            self.saved_skill(sentence)

        def check(body):
            review = body["resume_data"]["truth_review"]
            self.assertEqual(body["resume_data"]["skills"], ["Record keeping"])
            self.assertEqual(review["saved_skills_not_printed"], sentences)
            self.assertNotIn("skills_not_saved", review)  # a saved sentence is not also recorded as never saved
            for text in self.documents(body):
                for sentence in sentences:
                    self.assertNotIn(sentence, text)

        self.every_path(draft(SAVED_ROLE, skills=sentences + ["Record keeping"]), check)

    def test_the_skills_filter_treats_a_drafted_sentence_like_one_left_out(self):
        sentence = "I answer the front desk phone and take messages for staff"
        long_name = "Secure file transfer setup and monitoring for outside partner offices"
        for drafted in ([sentence, long_name, "Cash"], ["Cash"]):
            with self.subTest(drafted=drafted):
                resume, removed = term_pipeline.listed_skills({"skills": drafted}, [sentence, long_name], [])
                self.assertEqual((resume["skills"], removed), ([long_name], ["Cash"]))
        # the same words also saved without the full stop read as a skill, so they print and nothing is recorded as left off
        both = ["Kept the visitor log up to date at the front desk.", "Kept the visitor log up to date at the front desk"]
        resume, removed = term_pipeline.listed_skills({"skills": []}, both, [])
        self.assertEqual((resume["skills"], removed), ([both[1]], []))

    def test_an_approved_sentence_that_only_mentions_a_course_is_not_work(self):
        self.saved_role()
        written = draft(role("Records Clerk", SAVED_ROLE["subtitle"], CLERK, "Laminated documents."), headline="Records Clerk | Laminating",
                        summary="Records clerk who catalogued incoming folders. Experienced with laminating.")
        facts = ["I took a course on laminating.", "Completed a course in laminating.", "Completed laminating training.",
                 "Studied laminating at college.", "I have a certificate in laminating.", "Laminating course.",
                 "Used a laminator in a course.", "I took a laminating course but never used it at work.",
                 "I took a course in filing and laminating.", "As part of my coursework, I practiced laminating."]
        for fact in facts:
            for path in TARGETED:
                with self.subTest(path=path, fact=fact):
                    body = self.build_with_facts(path, written, [{"category": "Laminating", "bullet_text": fact}])
                    self.assertEqual(self.jobs(body)[0][2], [CLERK])
                    self.assertEqual(body["resume_data"]["summary"], "Records clerk who catalogued incoming folders.")
                    self.assertEqual(body["resume_data"]["headline"], "Records Clerk")
                    for text in self.documents(body):
                        self.assertNotIn("laminat", text.lower())

    def test_a_sentence_about_work_still_counts_when_it_also_names_a_course(self):
        self.saved_role()
        written = draft(role("Records Clerk", SAVED_ROLE["subtitle"], CLERK, "Laminated badges."), headline="Records Clerk | Laminating",
                        summary="Records clerk who catalogued incoming folders. Experienced with laminating.")
        facts = ["Has real hands-on experience with Laminating.",
                 "I laminate badges at work, which I learned in a course.",
                 "I took a course on laminating and now I laminate badges daily.",
                 "I completed a laminating course and then laminated badges for the library.",
                 "I taught a course on laminating badges.",
                 "I ran laminating training for new starters, badges included.",
                 "I looked after the golf course and laminated its badges."]
        for fact in facts:
            for path in TARGETED:
                with self.subTest(path=path, fact=fact):
                    body = self.build_with_facts(path, written, [{"category": "Laminating", "bullet_text": fact}])
                    self.assertEqual(self.jobs(body)[0][2], [CLERK, "Laminated badges."])
                    self.assertEqual(body["resume_data"]["summary"], written["summary"])
                    self.assertEqual(body["resume_data"]["headline"], "Records Clerk | Laminating")

    def test_only_the_subject_of_a_course_is_set_aside(self):
        # the rest of the same sentence is still the member's own account of what they did
        self.saved_role()
        written = draft(role("Records Clerk", SAVED_ROLE["subtitle"], CLERK, "Cooked meals.", "Maintained food hygiene."))
        fact = [{"category": "Food", "bullet_text": "I completed a food hygiene course and cooked meals for residents."}]
        for path in TARGETED:
            with self.subTest(path=path):
                self.assertEqual(self.jobs(self.build_with_facts(path, written, fact))[0][2], [CLERK, "Cooked meals."])

    def test_what_else_the_person_did_in_the_same_sentence_still_counts(self):
        # the course's subject ends where the sentence goes on, and only the clause that happened in a course is set aside
        self.saved_role()
        cases = [("I completed a course in laminating and wrote reports for residents.", "Wrote reports."),
                 ("I completed a course in laminating and sent letters to residents.", "Sent letters."),
                 ("I took a course in laminating and cook meals for residents.", "Cooked meals."),
                 ("I took a course in laminating, built shelves for the library.", "Built shelves."),
                 ("After practicing laminating in a course, I cooked meals for residents.", "Cooked meals."),
                 ("I practiced laminating in a course and cook meals for residents.", "Cooked meals."),
                 ("I used a laminator in a course and later sold tickets at the door.", "Sold tickets."),
                 ("In my course I practiced laminating and then wrote reports for residents.", "Wrote reports."),
                 ("I took a course in laminating after cooking meals for residents.", "Cooked meals."),
                 ("I took a course in laminating before writing reports for residents.", "Wrote reports.")]
        for fact, bullet in cases:
            written = draft(role("Records Clerk", SAVED_ROLE["subtitle"], CLERK, bullet, "Laminated documents."))
            for path in TARGETED:
                with self.subTest(path=path, fact=fact):
                    body = self.build_with_facts(path, written, [{"category": "Laminating", "bullet_text": fact}])
                    self.assertEqual(self.jobs(body)[0][2], [CLERK, bullet])

    def test_a_course_subject_does_not_swallow_what_the_person_did(self):
        # the check alone, so that many ways of going on from a course to real work stay quick to run
        profile = "EXPERIENCE:\n- Records Clerk at Example Archive (Apr 2021 – Sep 2022)\n  * " + CLERK

        def kept(fact, bullet):
            resume = {"experience": [role("Records Clerk", SAVED_ROLE["subtitle"], bullet)]}
            return provenance.audit_and_repair(resume, profile, "", "- " + fact)[0]["experience"][0]["bullets"] == [bullet]

        worked = [("I took a course in laminating since cooking meals every weekend.", "Cooked meals."),
                  ("I took a course in laminating as a kitchen porter.", "Cleaned kitchens."),
                  ("I took a course in laminating plus cooking meals.", "Cooked meals."),
                  ("I took a course in laminating following two years of cooking.", "Cooked meals."),
                  ("I took a course in laminating, cleaning floors between sessions.", "Cleaned floors."),
                  ("I took a course in laminating and cleaning floors was my job.", "Cleaned floors."),
                  ("I took a course in laminating - cooked meals for residents too.", "Cooked meals."),
                  ("I took a course in laminating now cooking is my job.", "Cooked meals."),
                  ("I took a course on site and swept the yard.", "Swept the site."),
                  ("I took a course in the library where I shelve books.", "Shelved library books."),
                  ("I was trained in the kitchen to cook meals.", "Cooked kitchen meals."),
                  ("I cooked meals before practicing laminating in a course.", "Cooked meals."),
                  ("I cooked meals after practicing laminating in a course.", "Cooked meals."),
                  ("I cooked meals while practicing laminating in a course.", "Cooked meals."),
                  ("In my course, I practiced laminating after cooking meals for residents.", "Cooked meals."),
                  ("In my course, I practiced laminating while working as a cleaner.", "Cleaned offices."),
                  ("I completed delivery runs requiring certification.", "Made delivery runs."),
                  ("I completed cleaning - forklift course booked next.", "Cleaned floors.")]
        for fact, bullet in worked:
            with self.subTest(fact=fact):
                self.assertTrue(kept(fact, bullet))
        studied = [("I took a course in filing and bookkeeping.", "Kept bookkeeping records."),
                   ("I took a course in health and safety.", "Wrote safety reports."),
                   ("In my course, I learned to look after laminating machines.", "Maintained laminating machines.")]
        for fact, bullet in studied:
            with self.subTest(fact=fact):
                self.assertFalse(kept(fact, bullet))


if __name__ == "__main__":
    unittest.main()
