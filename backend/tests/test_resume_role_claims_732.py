"""#732: a resume claims no bigger part in the work than the member's own words do. Supporting does not become managing, coaching does not become
leading, helping does not become doing it, and working at a bank does not become selling to banks: on the general build, on both job-targeted paths
and in the Word file. A person who really did lead, manage or sell keeps saying so. A stand-in writer drafts something wrong; the real routes run.
Made-up people and records only; no AI call.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import re
import unittest

from career import role_claims
from tests.test_resume_accuracy_720 import PATHS, Builds, draft, role

TARGETED = PATHS[1:]
BANK = "Northgate Example Bank"
DATES = "Apr 2021 – Sep 2022"
SUPPORTED = "Supported a portfolio of small business clients."
COACHED = "Coached two new tellers on closing procedures."
ANSWERED = "Answered customer questions at the counter."
LED = "Led a team of four tellers through daily closing."
LEADING = r"\bled\b|\bleader|\bleading\b|\bsupervis"


class RoleClaims(Builds):
    def member(self, title, description, organization=BANK):
        self.saved_role(title=title, organization=organization, description=description)

    def written(self, title, description, organization=BANK, bullets=None, **more):
        bullets = bullets or description.split("\n")
        return draft(role(title, f"{organization} — {DATES}", *bullets), **{"skills": (), "headline": "", **more})

    @staticmethod
    def bullets(body):
        return body["resume_data"]["experience"][0]["bullets"]

    def assert_nowhere(self, body, pattern):
        """The claim is not on the screen resume or in either Word file."""
        data = body["resume_data"]
        for text in (data["headline"], data["summary"], *self.bullets(body), *self.documents(body)):
            self.assertNotRegex(text, re.compile(pattern, re.I))


class ABiggerPartThanTheMemberSaid(RoleClaims):
    def test_supporting_a_portfolio_does_not_become_managing_it(self):
        self.member("Client Services Associate", SUPPORTED)
        written = self.written("Client Services Associate", SUPPORTED, headline="Client Portfolio Management",
                               summary="Experienced in managing client portfolios. Brings client portfolio management experience. "
                                       "Portfolio manager for small businesses.")

        def check(body):
            self.assertEqual(body["resume_data"]["summary"], SUPPORTED)  # their own sentence, once
            self.assertEqual(body["resume_data"]["headline"], "")
            self.assert_nowhere(body, r"\bmanag")
            self.assertIn("| now reads: " + SUPPORTED, self.told(body))

        self.every_path(written, check)

    def test_coaching_does_not_become_leading_a_team(self):
        self.member("Teller", COACHED)
        written = self.written("Teller", COACHED, bullets=["Led a small team of two tellers through closing procedures."],
                               headline="Small-Team Leadership",
                               summary="Teller with small-team leadership experience. Team leader who coached peers. "
                                       "Led a small team of tellers. Provided leadership to new tellers.")

        def check(body):
            self.assertEqual(body["resume_data"]["summary"], COACHED)
            self.assertEqual(self.bullets(body), [COACHED])
            self.assert_nowhere(body, LEADING)
            self.assertIn("Team leader who coached peers.", self.told(body))

        self.every_path(written, check)

    def test_a_bullet_cannot_turn_coaching_into_supervising(self):
        self.member("Teller", COACHED)
        written = self.written("Teller", COACHED, bullets=["Supervised closing procedures for two new tellers."],
                               summary="Teller who coached two new tellers.")

        def check(body):
            self.assertEqual(self.bullets(body), [COACHED])
            self.assert_nowhere(body, LEADING)

        self.every_path(written, check)

    def test_working_at_a_bank_is_not_selling_to_banks(self):
        self.member("Teller", ANSWERED)
        true_sentence = "Teller who answered customer questions at the counter."
        written = self.written("Teller", ANSWERED, headline="Banking Sales",
                               summary=f"{true_sentence} Teller with experience selling to banks. Brings banking sales experience. "
                                       "Experienced in sales to financial institutions.")

        def check(body):
            self.assertEqual(body["resume_data"]["summary"], true_sentence)
            self.assert_nowhere(body, r"\bsell|\bsales?\b")
            self.assertIn("selling", self.told(body))

        self.every_path(written, check)

    def test_sales_from_one_job_are_not_moved_to_another_jobs_customers(self):
        self.member("Ticket Clerk", "Sold tickets at the box office.", organization="Riverside Cinema")
        self.saved_role(title="Teller", start="2019", end="2020", organization=BANK, description=ANSWERED)
        written = self.written("Ticket Clerk", "Sold tickets at the box office.", organization="Riverside Cinema",
                               summary="Ticket clerk who sold tickets at the box office. Experienced in selling to banks.")

        def check(body):
            self.assertEqual(body["resume_data"]["summary"], "Ticket clerk who sold tickets at the box office.")

        self.every_path(written, check)

    def test_helping_stays_helping(self):
        description = "Helped plan the holiday events.\nAssisted with inventory counts."
        self.member("Office Assistant", description, organization="City Library")
        written = self.written("Office Assistant", description, organization="City Library",
                               bullets=["Planned the holiday events.", "Counted inventory."],
                               summary="Office assistant who planned the holiday events.")

        def check(body):
            self.assertEqual(self.bullets(body), description.split("\n"))
            self.assertEqual(body["resume_data"]["summary"], "Helped plan the holiday events.")
            self.assert_nowhere(body, r"\bplanned\b|\bcounted\b")

        self.every_path(written, check)

    def test_a_course_or_someone_elses_job_backs_no_claim(self):
        true_sentence = "Office assistant who assisted the store manager with schedules."
        self.member("Office Assistant", "Assisted the store manager with schedules.", organization="Hearth Goods")
        res = self.call("POST", "/certifications", self.a, json={"name": "Leadership and Management Basics course"})
        self.assertEqual(res.status_code, 200, res.text)
        written = self.written("Office Assistant", "Assisted the store manager with schedules.", organization="Hearth Goods",
                               certifications=["Leadership and Management Basics course"],
                               summary=f"Brings leadership experience. Experienced in schedule management. {true_sentence}")

        def check(body):
            self.assertEqual(body["resume_data"]["summary"], true_sentence)
            for text in self.documents(body):
                self.assertIn("Leadership and Management Basics course", text)  # the course itself stays, as a course
                self.assertEqual(len(re.findall(r"leadership|management", text, re.I)), 2)

        self.every_path(written, check)

    def test_an_employer_name_is_not_a_claim_and_backs_none(self):
        true_sentence = "Receptionist at Global Sales Partners who greeted visitors."
        self.member("Receptionist", "Greeted visitors.", organization="Global Sales Partners")
        written = self.written("Receptionist", "Greeted visitors.", organization="Global Sales Partners",
                               summary=f"{true_sentence} Experienced in global sales.")

        def check(body):
            self.assertEqual(body["resume_data"]["summary"], true_sentence)

        self.every_path(written, check)


class TheMemberReallyDid(RoleClaims):
    def test_a_person_who_led_a_team_keeps_saying_so(self):
        self.member("Teller", LED)
        summary = "Teller with small-team leadership experience. Led a small team of tellers through daily closing."
        written = self.written("Teller", LED, headline="Team Leadership", summary=summary)

        def check(body):
            self.assertEqual(body["resume_data"]["summary"], summary)
            self.assertEqual(self.bullets(body), [LED])
            for text in self.documents(body):
                self.assertIn(summary, text)

        self.every_path(written, check)
        # also without a wording plan, where an older name check (#621) used to drop "Leadership", a word the history never spells
        for path in PATHS:
            with self.subTest(path=path, part="headline"):
                body = self.build(path, written)
                self.assertEqual(body["resume_data"]["headline"], "Team Leadership")
                for text in self.documents(body):
                    self.assertIn("Team Leadership", text)

    def test_a_job_title_that_says_lead_or_manager_backs_the_claim(self):
        for title, summary in (("Team Lead", "Team leader with experience leading weekend shifts."),
                               ("Shift Supervisor", "Brings supervisory and leadership experience."),
                               ("Store Manager", "Experienced in managing a team. Brings retail management experience.")):
            with self.subTest(title=title):
                rid = self.saved_role(title=title, organization="Hearth Goods", description="Scheduled the weekend shifts.")
                written = self.written(title, "Scheduled the weekend shifts.", organization="Hearth Goods", summary=summary)
                self.every_path(written, lambda body: self.assertEqual(body["resume_data"]["summary"], summary))
                self.assertEqual(self.call("DELETE", f"/experiences/{rid}", self.a).status_code, 200)

    def test_a_person_who_managed_and_sold_keeps_saying_so(self):
        description = "Managed a portfolio of 20 small business accounts.\nSold savings accounts to new customers."
        self.member("Banker", description)
        summary = "Experienced in managing small business portfolios. Brings banking sales experience."
        self.every_path(self.written("Banker", description, summary=summary),
                        lambda body: self.assertEqual(body["resume_data"]["summary"], summary))

    def test_a_word_from_the_skills_list_belongs_to_no_job_and_takes_no_claim_away(self):
        self.member("Science Teacher", "Taught grade six science.", organization="Fox Hill School")
        self.saved_skill("Classroom management")
        summary = "Brings classroom teaching experience."
        written = self.written("Science Teacher", "Taught grade six science.", organization="Fox Hill School", summary=summary,
                               skills=["Classroom management"])
        self.every_path(written, lambda body: self.assertEqual(body["resume_data"]["summary"], summary))

    def test_a_military_record_backs_the_claim(self):
        self.member("Teller", ANSWERED)
        res = self.call("POST", "/military-services", self.a, json={
            "organization": "Example Army", "role": "Squad Leader", "start_date": "2012", "end_date": "2016",
            "duties": "Led a squad of eight on supply runs."})
        self.assertEqual(res.status_code, 200, res.text)
        summary = "Teller with team leadership experience."
        self.every_path(self.written("Teller", ANSWERED, summary=summary),
                        lambda body: self.assertEqual(body["resume_data"]["summary"], summary))

    def test_a_confirmed_fact_backs_the_claim(self):
        self.member("Teller", ANSWERED)
        summary = "Teller with leadership experience."
        self.every_path(self.written("Teller", ANSWERED, summary=summary),
                        lambda body: self.assertEqual(body["resume_data"]["summary"], summary),
                        paths=TARGETED, facts=("Led the weekend closing team.",))
        written = self.written("Teller", ANSWERED, bullets=[ANSWERED, "Led the weekend closing team."], summary=summary)
        self.every_path(written, lambda body: self.assertIn("Led the weekend closing team.", self.bullets(body)),
                        paths=TARGETED, facts=("Led the weekend closing team.",))

    def test_the_members_own_interview_answer_backs_the_claim(self):
        self.member("Teller", ANSWERED)
        summary = "Teller with leadership experience."
        answered = [{"question": "Did you ever run a shift?", "type": "detail", "answer": "I led the weekend closing team.", "category": "Shifts"}]
        self.every_path(self.written("Teller", ANSWERED, summary=summary),
                        lambda body: self.assertEqual(body["resume_data"]["summary"], summary), paths=TARGETED, qa=answered)

    def test_a_saved_skill_backs_the_claim(self):
        self.member("Teller", ANSWERED)
        self.saved_skill("Team leadership")
        summary = "Teller with team leadership experience."
        self.every_path(self.written("Teller", ANSWERED, summary=summary, skills=["Team leadership"]),
                        lambda body: self.assertEqual(body["resume_data"]["summary"], summary))


def words(*lines, title="Teller", organization=BANK):
    return role_claims.OwnWords([{"title": title, "organization": organization, "lines": list(lines)}])


class WordsThatOnlyLookLikeHelping(unittest.TestCase):
    """The check reads the member's own words. A word such as "learning" or "under" does not always mean they only helped."""

    def test_remote_learning_is_not_learning_to_teach(self):
        own = words("Taught grade six science.", "Recorded lessons during remote learning and posted them in Google Classroom.")
        self.assertEqual(own.overclaim("Brings classroom teaching experience."), "")

    def test_working_under_pressure_is_not_working_under_someone(self):
        self.assertEqual(words("Under constant pressure, I managed the night desk.").overclaim("Brings night desk management experience."), "")
        self.assertNotEqual(words("Worked under the store manager on the night desk.").overclaim("Brings night desk management experience."), "")

    def test_supporting_documents_are_not_supporting_a_person(self):
        self.assertEqual(words("Using supporting documents, I managed loan files.").overclaim("Brings loan file management experience."), "")
        self.assertNotEqual(words("Supporting the loan officer, I sorted loan files.").overclaim("Brings loan file management experience."), "")


class EverydayWordingIsNotAClaim(unittest.TestCase):
    def test_being_trained_is_not_training_others(self):
        own = words("Prepared food to the posted safety rules.", title="Cook")
        self.assertEqual(own.overclaim("Fully trained and careful food handler."), "")
        self.assertNotEqual(own.overclaim("Trained new kitchen staff."), "")

    def test_other_peoples_jobs_named_in_a_sentence_are_not_the_members(self):
        own = words("Prepared weekly reports.", "Scheduled meetings with the manager and director.", title="Office Assistant")
        for sentence in ("Prepared reports for the management team.", "Scheduled meetings with the manager and director.",
                         "Worked with teachers and the head of science."):
            with self.subTest(sentence=sentence):
                self.assertEqual(own.overclaim(sentence), "")
        plain = words("Prepared weekly reports.", title="Office Assistant")
        self.assertEqual(plain.overclaim("Prepared reports for the management team."), "")
        # naming two other people's jobs does not make the second one the member's
        self.assertNotEqual(own.overclaim("Brings management experience."), "")

    def test_a_course_of_study_is_not_a_role(self):
        self.assertEqual(words("Answered the phone.", title="Receptionist").overclaim("Business management graduate."), "")

    def test_classroom_management_goes_with_a_teaching_job_only(self):
        self.assertEqual(words("Taught grade six science.", title="Science Teacher").overclaim("Brings classroom management experience."), "")
        self.assertNotEqual(words("Read stories to children.", title="Reader").overclaim("Brings classroom management experience."), "")

    def test_helping_to_train_is_not_training(self):
        own = words("Helped train two new aides.", title="Nursing Assistant")
        self.assertNotEqual(own.overclaim("Trained new aides."), "")
        self.assertNotEqual(own.overclaim("Experience training new staff."), "")
        self.assertEqual(own.overclaim("Helped train new aides."), "")


class MoreEverydayWording(unittest.TestCase):
    def test_managing_your_own_time_or_wanting_to_lead_is_not_a_role(self):
        own = words("Prepared meals during dinner service.", title="Line Cook")
        for sentence in ("Manages time well during busy shifts.", "Manages a busy daily workload.", "Handles and manages competing priorities.",
                         "Team player who supports kitchen leadership.", "Passionate about leading a kitchen.", "Looking to manage a kitchen."):
            with self.subTest(sentence=sentence):
                self.assertEqual(own.overclaim(sentence), "")

    def test_head_of_a_kitchen_and_training_others_are_claims(self):
        own = words("Prepared meals during dinner service.", title="Line Cook")
        for sentence in ("Head chef.", "Experienced shift head.", "Department head in a busy kitchen.", "Trusted to train new cooks."):
            with self.subTest(sentence=sentence):
                self.assertNotEqual(own.overclaim(sentence), "")
        self.assertEqual(words("Planned the menus.", title="Head Chef").overclaim("Head chef with team leadership."), "")

    def test_leading_something_is_not_being_the_head(self):
        own = words("Led the science fair.", "Mentored two student teachers.", title="Science Teacher")
        self.assertNotEqual(own.overclaim("Department head who mentors teachers."), "")
        self.assertNotEqual(own.overclaim("Served as head of science."), "")
        self.assertEqual(own.overclaim("Experienced in leading school events."), "")
        self.assertEqual(words("Planned the menus.", title="Head Cook").overclaim("Head of the kitchen."), "")

    def test_managing_people_and_leading_them_are_the_same_claim(self):
        for line, claim in (("Managed and trained staff.", "Led a team."),
                            ("Managed six associates on weekends.", "Team leader at weekends."),
                            ("Led the closing shift.", "Oversaw the closing shift.")):
            with self.subTest(line=line):
                self.assertEqual(words(line).overclaim(claim), "")
        # a thing is not a team
        self.assertNotEqual(words("Led the closing shift.").overclaim("Managed the shift budget."), "")


class WhatAnIndependentReadFound(unittest.TestCase):
    """Reproduced by a second reviewer on the first version of the check. Made-up lines only."""

    def assert_kept(self, title, line, claim, **more):
        with self.subTest(line=line, claim=claim):
            self.assertEqual(words(line, title=title, **more).overclaim(claim), "")

    def assert_caught(self, title, line, claim, **more):
        with self.subTest(line=line, claim=claim):
            self.assertNotEqual(words(line, title=title, **more).overclaim(claim), "")

    def test_a_not_elsewhere_on_the_line_takes_nothing_away(self):
        self.assert_kept("Server", "Led a team of 5 servers. Never missed a shift.", "Led a team of 5 servers.")
        self.assert_kept("Cashier", "Trained new cashiers on returns when customers didn't have a receipt.", "Trained new cashiers.")
        self.assert_caught("Cashier", "Never supervised staff.", "Supervised staff.")
        self.assert_caught("Cashier", "Counted the drawer.", "Supervised staff who never missed a shift.")

    def test_a_managers_title_and_people_managed_count(self):
        self.assert_kept("Assistant Manager", "Opened the store.", "Led the store team.")
        self.assert_kept("Assistant Manager", "Opened the store.", "Supervised staff on evening shifts.")
        self.assert_kept("Warehouse Manager", "Received shipments.", "Supervised staff.")
        self.assert_kept("Barista", "Managed 4 baristas.", "Supervised baristas.")
        self.assert_kept("Sergeant", "Managed soldiers on duty.", "Supervised soldiers.")
        self.assert_kept("Swim Instructor", "Ran weekly swim classes for adults.", "Taught weekly swim classes for adults.")
        self.assert_kept("Server", "Started as a host and worked up to shift lead.", "Led the shift.")
        self.assert_kept("Server", "Moved to shift supervisor after one year.", "Supervised the shift.")
        self.assert_caught("Account Manager", "Answered client questions.", "Managed a team.")

    def test_ordinary_word_forms(self):
        self.assert_kept("Barista", "Lead morning huddles and open the cafe.", "Led morning huddles and opened the cafe.")
        self.assert_kept("Barista", "Lead morning huddles and open the cafe.", "Barista who led morning huddles.")
        self.assert_kept("Cashier", "Trained newly hired cashiers.", "Trained new cashiers.")
        self.assert_kept("Driver", "Trained other drivers on the route.", "Trained new drivers on the route.")
        self.assert_kept("Server", "Upsold desserts and drinks.", "Upselling desserts and drinks.")
        self.assert_caught("Painter", "Removed lead paint from walls.", "Led a crew.")

    def test_helping_one_thing_does_not_take_the_next(self):
        self.assert_kept("Cashier", "Help customers and train new cashiers.", "Trained new cashiers.")
        self.assert_kept("Crew Member", "Duties included helping guests, training new employees and closing the kitchen.", "Trained new employees.")
        self.assert_kept("Loader", "Helped load trucks and drove the delivery route.", "Drove the delivery route.")
        self.assert_kept("Cook", "Worked under pressure to cook and plate meals.", "Cooked and plated meals.")
        for own in ("Packed orders, helping the packing team catch up.", "Stocked shelves, helping keep stock levels up."):
            self.assert_kept("Packer", own, own)
        self.assert_caught("Office Assistant", "Assisted with hiring and training new staff.", "Trained new staff.")
        self.assert_caught("Office Assistant", "Helped customers and staff manage their accounts.", "Managed accounts.")

    def test_joining_and_number_words_are_not_new_facts(self):
        self.assert_kept("Supervisor", "Supervised cashiers on both shifts.", "Supervised cashiers across two shifts.")
        self.assert_kept("Supervisor", "Supervised cashiers.", "Supervised cashiers during rushes.")

    def test_an_unrelated_sentence_is_not_put_in_place(self):
        own = words("Served meals to residents and families.", title="Caregiver")
        self.assertEqual(own.own_sentence("Compassionate caregiver who gained the trust of residents and families as a mentor."), "")

    def test_other_peoples_jobs_and_led_lights_back_nothing(self):
        for line in ("Notified the manager of low stock.", "Told a supervisor about spills.", "Installed LED lights.",
                     "Installed led light strips."):
            for claim in ("Managed a team of six.", "Supervised staff.", "Led a team of six."):
                self.assert_caught("Crew Member", line, claim)
            self.assert_kept("Crew Member", line, line)
        for line in ("Arranged parent meetings with each teacher.", "Called families for the teacher."):
            self.assert_caught("Office Aide", line, "Taught students.")
            self.assert_kept("Office Aide", line, line)

    def test_managing_a_thing_is_not_managing_people(self):
        self.assert_caught("Clerk", "Managed the stockroom.", "Managed a team of six.")
        self.assert_caught("Clerk", "Directed customers to the right aisle.", "Managed a team of six.")
        cash = role_claims.OwnWords([{"title": "Clerk", "organization": BANK, "lines": ["Counted the drawer."]}], skills=["Cash management"])
        self.assertNotEqual(cash.overclaim("Managed a team of six."), "")
        self.assertNotEqual(cash.overclaim("Office Manager with cash skills."), "")
        self.assert_caught("Clerk", "Filed sales receipts.", "Sold insurance.")
        self.assert_kept("Clerk", "Managed the office.", "Office manager.")
        self.assert_caught("Greeter", "Directed visitors to the front desk.", "Director of operations.")

    def test_head_of_any_ordinary_job_is_a_position(self):
        for claim in ("Head Housekeeper.", "Head Bartender.", "Served as head baker."):
            self.assert_caught("Housekeeper", "Cleaned rooms.", claim)
        self.assert_kept("Head Housekeeper", "Cleaned rooms.", "Head Housekeeper.")
        self.assert_kept("Clerk", "Answered calls at head office.", "Worked at head office.")


class WhatCodexFoundInRoundOne(RoleClaims):
    def test_work_done_during_study_still_counts(self):
        for line, claim in (("Led a team during my degree program.", "Brings team leadership experience."),
                            ("Managed the society budget while completing a business degree.", "Experienced in managing budgets."),
                            ("Trained new volunteers during my diploma course.", "Trained new volunteers.")):
            with self.subTest(line=line):
                self.assertEqual(words(line, title="Student Ambassador").overclaim(claim), "")

    def test_the_qualification_itself_still_backs_nothing(self):
        for line in ("Completed a course in leadership.", "Completed the Leadership and Management Basics course.",
                     "Holds a leadership certificate.", "Bachelor's degree in business management.", "Studied leadership and management.",
                     "Completed a supervisory skills course.", "Attended a leadership program."):
            own = words(line, title="Clerk")
            for claim in ("Brings leadership experience.", "Experienced manager."):
                with self.subTest(line=line, claim=claim):
                    self.assertNotEqual(own.overclaim(claim), "")
        self.assertEqual(words("Planned the rollout.", title="Program Manager").overclaim("Program Manager."), "")
        self.assertEqual(words("Answered the phone.", title="Clerk").overclaim("Holds a certificate in retail management."), "")

    def test_a_duty_done_during_study_keeps_its_claim_on_every_path(self):
        duty = "Led a team during my degree program."
        self.member("Student Ambassador", duty, organization="Lakeview College")
        summary = "Brings team leadership experience."
        written = self.written("Student Ambassador", duty, organization="Lakeview College", summary=summary)
        self.every_path(written, lambda body: self.assertEqual(body["resume_data"]["summary"], summary))

    def test_a_title_about_sales_leads_or_head_start_is_not_leading(self):
        for title, claim in (("Lead Generation Specialist", "Brings leadership experience."), ("Lead Generation Specialist", "Led a team."),
                             ("Head Start Aide", "Head teacher."), ("Head Start Aide", "Led a team."), ("Lead Paint Inspector", "Team leader.")):
            with self.subTest(title=title, claim=claim):
                self.assertNotEqual(words("Contacted prospective clients.", title=title).overclaim(claim), "")
        self.assertEqual(words("Scheduled shifts.", title="Lead Teller").overclaim("Led a team of tellers."), "")

    def test_a_lead_generation_title_does_not_keep_a_leadership_headline(self):
        self.member("Lead Generation Specialist", "Contacted prospective clients.")
        written = self.written("Lead Generation Specialist", "Contacted prospective clients.", headline="Leadership",
                               summary="Contacted prospective clients.")
        self.every_path(written, lambda body: self.assertEqual(body["resume_data"]["headline"], ""))


def with_skill(skill, *lines):
    role = {"title": "Cashier", "organization": BANK, "lines": list(lines) or ["Processed payments."]}
    return role_claims.OwnWords([role], skills=[skill])


class WhatCodexFoundInRoundTwo(RoleClaims):
    def test_a_saved_skill_named_as_a_noun_counts(self):
        for skill, claim in (("Staff training", "Brings experience training new staff."),
                             ("Employee training", "Experienced in training new employees."),
                             ("Training and development", "Trained new hires."), ("Classroom instruction", "Taught students."),
                             ("Employee management", "Managed a team."), ("Volunteer management", "Led a team of volunteers."),
                             ("Art direction", "Directed artwork.")):
            with self.subTest(skill=skill):
                self.assertEqual(with_skill(skill).overclaim(claim), "")
                self.assertEqual(words(f"Skill: {skill}", title="Cashier").overclaim(claim), "")

    def test_received_or_arranged_training_is_not_training_others(self):
        for line in ("Completed annual staff training.", "Scheduled staff training.", "Tracked employee training records.",
                     "Attended new hire training."):
            own = words(line, title="Clerk")
            with self.subTest(line=line):
                self.assertNotEqual(own.overclaim("Experienced in training new staff."), "")
                self.assertEqual(own.overclaim(line), "")
        for skill in ("First aid training", "Safety training"):
            with self.subTest(skill=skill):
                self.assertNotEqual(with_skill(skill).overclaim("Trained new staff."), "")

    def test_a_job_line_that_gave_training_counts_and_a_claim_of_it_is_checked(self):
        for line in ("Responsible for new hire training.", "Delivered staff training."):
            with self.subTest(line=line):
                self.assertEqual(words(line, title="Clerk").overclaim("Experienced in training new staff."), "")
        for claim in ("Experienced in staff training.", "Brings employee training experience."):
            with self.subTest(claim=claim):
                self.assertNotEqual(words("Processed payments.").overclaim(claim), "")

    def test_a_saved_skill_covers_colleagues_named_by_their_own_job_title(self):
        self.assertEqual(with_skill("Staff training").overclaim("Trained new cashiers."), "")
        self.assertEqual(with_skill("Team leadership").overclaim("Led a team of cashiers."), "")
        # a skill does not turn an employer or a title into the customers
        teller = role_claims.OwnWords([{"title": "Bank Teller", "organization": BANK, "lines": [ANSWERED]}], skills=["Sales"])
        self.assertNotEqual(teller.overclaim("Experienced in selling to banks."), "")

    def test_naming_a_software_tool_is_not_claiming_to_manage(self):
        own = words("Entered orders.", title="Clerk")
        self.assertEqual(own.overclaim("Proficient in inventory management software."), "")
        self.assertEqual(own.overclaim("Used a learning management system."), "")
        self.assertNotEqual(words("Used the team management app.", title="Clerk").overclaim("Managed a team."), "")

    def test_a_saved_training_skill_keeps_the_summary_on_every_path(self):
        self.member("Cashier", "Processed payments.")
        self.saved_skill("Staff training")
        summary = "Brings experience training new staff."
        written = self.written("Cashier", "Processed payments.", summary=summary, skills=["Staff training"])
        self.every_path(written, lambda body: self.assertEqual(body["resume_data"]["summary"], summary))


SCHEDULED = "Scheduled meetings and prepared reports."
HELPED_WITH_THE_TEAM = "Managed the stockroom. Helped manage a team."
BOSSES_TITLE = "Assistant to the Head of Operations"
PEOPLE_CLAIMS = ("Brings leadership experience.", "Led a team.", "Managed a team.")


class WhatCodexFoundInRoundThree(RoleClaims):
    def test_people_someone_only_helped_with_are_not_taken_from_another_sentence(self):
        for line in (HELPED_WITH_THE_TEAM, "Helped manage a team. Managed the stockroom.", "Managed the stockroom and helped manage a team.",
                     "Managed inventory. Assisted in managing the team.", "Managed the stockroom. Never managed a team.",
                     "Managed the stockroom, but did not manage a team."):
            for claim in PEOPLE_CLAIMS:
                with self.subTest(line=line, claim=claim):
                    self.assertNotEqual(words(line, title="Clerk").overclaim(claim), "")

    def test_people_the_member_did_manage_still_count(self):
        for line in ("Managed and trained staff.", "Managed the stockroom. Managed a team of six.", "Helped open the store and managed the team.",
                     "Assisted with hiring, then oversaw and coached the evening crew.", "Responsible for team management.",
                     "Helped customers and managed the team."):
            for claim in PEOPLE_CLAIMS:
                with self.subTest(line=line, claim=claim):
                    self.assertEqual(words(line, title="Clerk").overclaim(claim), "")

    def test_a_title_that_names_someone_elses_position_backs_nothing(self):
        for title in (BOSSES_TITLE, "Assistant to the Team Lead", "Assistant to Head Chef", "Executive Assistant to the Chief Financial Officer",
                      "Secretary to the Regional Sales Team Lead", "Aide to the Captain", "Head Chef's Assistant", "Captain's Clerk",
                      "Intern under Chief Engineer", "Line Cook reporting to Head Chef"):
            for claim in ("Brings leadership experience.", "Led a team.", "Head of operations."):
                with self.subTest(title=title, claim=claim):
                    self.assertNotEqual(words(SCHEDULED, title=title).overclaim(claim), "")

    def test_a_lead_or_head_title_the_member_held_still_counts(self):
        for title in ("Head of Operations", "Assistant Head of Operations", "Team Lead", "Assistant Team Lead", "Head Chef", "Crew Chief",
                      "Staff Sergeant", "Cashier to Shift Lead", "Promoted from Assistant to Team Lead", "Head Women's Basketball Coach",
                      "Head of Children's Services", "Shift Lead at Rosa's Diner", "Under 12s Captain", "Under Fives Room Leader",
                      "Intern to Team Lead", "Customer Support to Team Lead", "Owner and the Head Chef"):
            with self.subTest(title=title):
                self.assertEqual(words(SCHEDULED, title=title).overclaim("Led a team."), "")

    def test_neither_finding_keeps_a_leadership_headline_on_any_path(self):
        for title, line in (("Clerk", HELPED_WITH_THE_TEAM), (BOSSES_TITLE, SCHEDULED)):
            with self.subTest(title=title):
                rid = self.saved_role(title=title, organization="Hearth Goods", description=line)
                written = self.written(title, line, organization="Hearth Goods", headline="Leadership",
                                       summary="Brings team leadership experience.")

                def check(body):
                    self.assertEqual(body["resume_data"]["headline"], "")
                    for text in (body["resume_data"]["summary"], *self.documents(body)):
                        self.assertNotIn("leadership", text.lower())
                    self.assertIn("Brings team leadership experience.", self.told(body))

                self.every_path(written, check)
                # the notice names the headline word too, on every path
                for path in PATHS:
                    items = self.build(path, written)["truth_notice"]["provenance"]["items"]
                    self.assertIn("Leadership", [item["text"] for item in items])
                self.assertEqual(self.call("DELETE", f"/experiences/{rid}", self.a).status_code, 200)

    def test_the_genuine_pair_of_each_keeps_its_leadership_headline(self):
        for title, line in (("Clerk", "Managed and trained staff."), ("Head of Operations", SCHEDULED)):
            with self.subTest(title=title):
                rid = self.saved_role(title=title, organization="Hearth Goods", description=line)
                summary = "Brings team leadership experience."
                written = self.written(title, line, organization="Hearth Goods", headline="Leadership", summary=summary)
                for path in PATHS:
                    with self.subTest(path=path):
                        body = self.build(path, written)
                        self.assertEqual((body["resume_data"]["headline"], body["resume_data"]["summary"]), ("Leadership", summary))
                        for text in self.documents(body):
                            self.assertIn("Leadership", text)
                            self.assertIn(summary, text)
                self.assertEqual(self.call("DELETE", f"/experiences/{rid}", self.a).status_code, 200)


# ---- the third pass: studying, being trained or assisting is not doing, and the same result on all three build paths
DISHES = "Washed dishes and kept the station clean."
STUDIED_HOW = "Studied how to manage a team."
LEARNING_ONLY = (
    STUDIED_HOW, "Studied how to lead a team.", "Studied ways to supervise staff.", "Studying how to manage staff.",
    "Studied what it takes to lead a team.", "Studied leadership, coaching and team building.", "Learned about team leadership.",
    "Read about managing a team.", "Took notes on how the manager led the team.", "Was taught to manage a team.",
    "Was shown how to supervise staff.", "Training in how to manage a team.", "Attended a workshop on how to lead a team.",
    "Practiced leading a team in class.", "In training to lead the crew.", "Discussed how to manage a team.",
    "Wrote a paper on leading teams.", "Hope to lead a team.", "Applied to become a team lead.",
    "Completed management training.", "Received leadership training.", "Completed supervisor training.", "My manager trained me to lead.",
    "Plans to lead a team.", "Role-played leading a team in a course.", "Studied for a management exam.",
    "Attended training on managing a team.", "Received training in supervising staff.", "Completed training on leading teams.",
    "Trained in team leadership.", "Was trained on supervising volunteers.",
)
ANOTHERS_DEED = (
    "The manager led the team and I filed forms.", "Saw how my supervisor managed the team.",
    "A team lead trained new staff while I stocked shelves.",
)
HELPING_TITLES = (
    "Head Chef Assistant", "Support to Head Chef", "Helper to Head Chef", "Team Lead Assistant", "Team Lead Support", "Head Chef Support",
    "Head Teacher Aide", "Head Coach Assistant", "Captain Assistant", "Head Nurse Secretary", "Lead Teacher Assistant", "Lead Cook Helper",
    "Supervisor Assistant", "Director Support", "Team Lead Trainee", "Shift Lead Trainee", "Trainee Team Lead", "Manager Trainee",
    "Trainee Manager", "Manager in Training", "Apprentice Foreman", "Team Lead (Trainee)", "Team Lead - Trainee", "Assisting Head Chef",
)
LEADING_TITLES = (
    "Assistant Team Lead", "Assistant Crew Lead", "Assistant Head Chef", "Assistant Head Coach", "Assistant Manager", "Lead Assistant Teacher",
    "Lead Medical Assistant", "Lead Teaching Assistant", "Lead Office Assistant", "Lead Sales Assistant", "Lead Kitchen Helper",
    "Lead Support Specialist", "Lead Assistant", "Head Aide", "Support Team Lead", "Customer Support Team Lead", "Team Lead, Customer Support", "Head of Support",
    "Promoted from Trainee to Team Lead",
)
DID_IT = (
    "Studied at night, leading a team of six by day.", "Studied business while leading the closing shift.",
    "Studying business and leading the closing shift.", "Wrote a report on the team I led.", "As the shift supervisor managed the closing crew.",
    "As a team lead trained new staff.", "Was the manager who led the team.", "Being the only supervisor managed the floor.",
    "Learned the register, then led the closing team.", "Completed the schedule and led the team.", "Was trained to lead the crew and led it.",
    "Lead teacher assistants in daily planning.", "Our team of five was led by me.", "Trained staff how to close and supervised the floor.",
    "Had leadership and training duties.", "Trained in CPR and led the swim team.", "Completed training and led a team of five.",
)
MANAGEMENT_CLAIMS = ("Brings leadership experience.", "Brings management experience.", "Led a team.", "Managed a team.")


class WhatWasStillOpenAfterTheExtraPass(RoleClaims):
    def test_studying_or_being_trained_is_not_managing(self):
        for line in LEARNING_ONLY:
            for claim in MANAGEMENT_CLAIMS:
                with self.subTest(line=line, claim=claim):
                    self.assertNotEqual(words(line, title="Clerk").overclaim(claim), "")

    def test_a_line_that_describes_the_member_is_not_read_as_someone_else(self):
        for line in ("A manager dedicated to service.", "The manager assigned to the night shift.", "A manager experienced in retail."):
            with self.subTest(line=line):
                self.assertEqual(words(line, title="Clerk").overclaim("Experienced manager."), "")

    def test_training_another_person_gave_is_not_the_members(self):
        for line in ("The manager ran training on safety while I filed forms.", "The manager delivered staff training while I filed forms.",
                     "My supervisor led training for new hires and I made copies.", "The owner provided employee training every spring.",
                     "My manager had delivered training on returns.", "HR ran training on safety while I filed forms.",
                     "She delivered training to new hires while I stocked shelves.", "The nurse ran training on hand washing.",
                     "The trainer gave training on lifting.", "A coach conducted training for the crew."):
            with self.subTest(line=line):
                self.assertNotEqual(words(line, title="Clerk").overclaim("Trained new staff."), "")
        for line in ("The manager was in charge of the team.", "My manager had managed the team for years.",
                     "The team lead ran training on safety."):
            with self.subTest(line=line):
                self.assertNotEqual(words(line, title="Clerk").overclaim("Brings management experience."), "")

    def test_training_the_member_gave_beside_someone_else_still_counts(self):
        for line in ("I ran training on safety.", "Ran training on safety while the manager was away.", "Weekly, delivered training for the crew.",
                     "As the manager ran training on safety each week.", "Delivered training for my manager's team.",
                     "Successfully delivered staff training.", "I had provided training on returns."):
            with self.subTest(line=line):
                self.assertEqual(words(line, title="Clerk").overclaim("Trained new staff."), "")

    def test_only_the_training_itself_is_what_was_received(self):
        # "received" or "got" something else near the word "training" takes no real work away
        for line, claim in (("Received recognition for leadership and employee training.", "Brings leadership experience."),
                            ("Received recognition for coaching new staff.", "Trained new staff."),
                            ("Received praise for training new staff.", "Trained new staff."),
                            ("Got praise for sales and customer training.", "Brings sales experience."),
                            ("Received the leadership award after training.", "Brings leadership experience."),
                            ("Completed management reports and training logs.", "Brings management experience."),
                            ("Took on leadership and employee training.", "Brings leadership experience.")):
            with self.subTest(line=line):
                self.assertEqual(words(line, title="Clerk").overclaim(claim), "")
        for line, claim in (("Completed sales and service training.", "Brings sales experience."),
                            ("Attended annual leadership development training.", "Brings leadership experience."),
                            ("Received management and leadership skills training.", "Brings management experience."),
                            ("Completed leadership and employee training.", "Brings leadership experience."),
                            ("Enrolled in management training.", "Brings management experience."),
                            ("Attended sessions on leadership and employee training.", "Brings leadership experience.")):
            with self.subTest(line=line):
                self.assertNotEqual(words(line, title="Clerk").overclaim(claim), "")

    def test_their_own_study_words_can_still_be_printed(self):
        for line in (STUDIED_HOW, "Completed management training.", "Was taught to manage a team.",
                     "Showed new hires how to lead a tour."):
            with self.subTest(line=line):
                self.assertEqual(words(line, title="Clerk").overclaim(line), "")

    def test_a_resume_cannot_say_what_was_never_said(self):
        own = words(DISHES, title="Kitchen Assistant")
        for drafted in ("Knows how to lead a team.", "Learned about team leadership.", "Completed leadership training.",
                        "Studied how to manage a team.", "Conducted training for new hires."):
            with self.subTest(drafted=drafted):
                self.assertNotEqual(own.overclaim(drafted), "")

    def test_the_verb_lead_before_a_helping_word_is_still_leading(self):
        self.assertEqual(words("Lead support for the new system rollout.", title="Clerk").overclaim("Brings leadership experience."), "")

    def test_what_another_person_did_is_not_the_members(self):
        for line in ANOTHERS_DEED:
            for claim in (*MANAGEMENT_CLAIMS, "Trained new staff."):
                with self.subTest(line=line, claim=claim):
                    self.assertNotEqual(words(line, title="Clerk").overclaim(claim), "")

    def test_assisting_or_trainee_titles_back_nothing(self):
        for title in HELPING_TITLES:
            for claim in MANAGEMENT_CLAIMS:
                with self.subTest(title=title, claim=claim):
                    self.assertNotEqual(words(DISHES, title=title).overclaim(claim), "")
            with self.subTest(title=title, claim="their own title"):
                self.assertEqual(words(DISHES, title=title).overclaim(title), "")  # their saved title is theirs to print

    def test_training_the_member_gave_still_counts(self):
        for line in ("Ran training on how to sell memberships.", "Provided training on how to lead safe lifts.", "Led training for new hires."):
            with self.subTest(line=line):
                self.assertEqual(words(line, title="Clerk").overclaim("Trained new staff."), "")
        for line in ("Received training on how to sell memberships.", "Attended training for new hires.", "Received coaching on conflict.",
                     "Got mentoring from a senior clerk.", "Attended coaching sessions."):
            with self.subTest(line=line):
                self.assertNotEqual(words(line, title="Clerk").overclaim("Trained new staff."), "")

    def test_a_title_that_does_lead_still_counts(self):
        for title in LEADING_TITLES:
            with self.subTest(title=title):
                self.assertEqual(words(DISHES, title=title).overclaim("Brings leadership experience."), "")

    def test_work_the_member_did_still_counts(self):
        for line in DID_IT:
            with self.subTest(line=line):
                self.assertEqual(words(line, title="Clerk").overclaim("Brings leadership experience."), "")

    # ---- on every build path, in the response, both Word files and the notice
    def assert_left_out(self, title, line):
        written = self.written(title, line, organization="Hearth Goods", headline="Leadership",
                               summary="Brings team leadership experience. Experienced in managing a team.")

        def check(body):
            data = body["resume_data"]
            self.assertEqual(data["headline"], "")
            self.assertNotRegex(data["summary"], re.compile(r"leadership experience|managing a team", re.I))
            for text in self.documents(body):
                self.assertNotRegex(text, re.compile(r"leadership experience|managing a team|^leadership$", re.I | re.M))
            items = {item["text"]: item["why"] for item in body["truth_notice"]["provenance"]["items"]}
            self.assertIn("Leadership", items)  # named, not only counted
            told = self.told(body)
            self.assertIn("Brings team leadership experience.", told)
            self.assertIn("Experienced in managing a team.", told)

        self.every_path(written, check)

    def test_study_only_keeps_no_leadership_on_any_path(self):
        self.saved_role(title="Clerk", organization="Hearth Goods", description=STUDIED_HOW)
        self.assert_left_out("Clerk", STUDIED_HOW)

    def test_an_assistant_title_with_other_duties_keeps_no_leadership_on_any_path(self):
        self.saved_role(title="Head Chef Assistant", organization="Hearth Goods", description=DISHES)
        self.assert_left_out("Head Chef Assistant", DISHES)

    def test_a_person_who_did_lead_keeps_it_on_every_path(self):
        for title, line in (("Assistant Team Lead", DISHES), ("Clerk", "Managed and trained staff.")):
            with self.subTest(title=title):
                rid = self.saved_role(title=title, organization="Hearth Goods", description=line)
                summary = "Brings team leadership experience. Experienced in leadership."
                written = self.written(title, line, organization="Hearth Goods", headline="Leadership", summary=summary)

                def check(body):
                    self.assertEqual((body["resume_data"]["headline"], body["resume_data"]["summary"]), ("Leadership", summary))
                    for text in self.documents(body):
                        self.assertRegex(text, re.compile(r"^Leadership$", re.M))
                        self.assertIn(summary, text)

                self.every_path(written, check)
                self.assertEqual(self.call("DELETE", f"/experiences/{rid}", self.a).status_code, 200)

    def test_recognition_for_leading_keeps_its_leadership_headline_on_every_path(self):
        line = "Received recognition for leadership and employee training."
        self.saved_role(title="Clerk", organization="Hearth Goods", description=line)
        written = self.written("Clerk", line, organization="Hearth Goods", headline="Leadership", summary="Brings leadership experience.")

        def check(body):
            self.assertEqual((body["resume_data"]["headline"], body["resume_data"]["summary"]), ("Leadership", "Brings leadership experience."))
            for text in self.documents(body):
                self.assertRegex(text, re.compile(r"^Leadership$", re.M))

        self.every_path(written, check)

    def test_a_tool_the_history_never_names_is_still_left_out_beside_a_claim(self):
        self.saved_role(title="Team Lead", organization="Hearth Goods", description=DISHES)
        written = self.written("Team Lead", DISHES, organization="Hearth Goods", headline="Leadership | Salesforce",
                               summary="Experienced in leadership with Salesforce.")

        def check(body):
            self.assertEqual(body["resume_data"]["headline"], "Leadership")
            for text in (body["resume_data"]["summary"], *self.documents(body)):
                self.assertNotIn("Salesforce", text)

        self.every_path(written, check, paths=("targeted without a plan",))
