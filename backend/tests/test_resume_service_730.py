"""#730: saved military and volunteer service prints on a resume under its own headings, with its saved dates, on the general build,
on both job-targeted paths and in the Word file. Volunteer work is never listed as a job, and the member can leave either kind off.
A stand-in writer drafts something; the real routes run. Made-up people and records only; no AI call.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import copy
import itertools
import unittest
from unittest import mock

from sqlalchemy import text

from career import job_match, service_records, term_pipeline
from tests.test_resume_accuracy_720 import CLERK, PATHS, PLAN, POSTING, SAVED_ROLE, Builds, draft, role

TARGETED = PATHS[1:]

ARMY = {"organization": "Example Army", "role": "Supply Specialist", "start_date": "Mar 2012", "end_date": "2016",
        "duties": "Tracked supply requests.\nMaintained the equipment register.", "achievements": "Cleared the backlog of open requests."}
LIBRARY_HELP = {"organization": "City Library", "role": "Tutor", "start_date": "2021", "duties": "Helped adults practice reading."}

ARMY_ENTRY = {"title": "Supply Specialist", "subtitle": "Example Army — Mar 2012 – 2016",
              "bullets": ["Tracked supply requests.", "Maintained the equipment register.", "Cleared the backlog of open requests."]}
LIBRARY_ENTRY = {"title": "Tutor", "subtitle": "City Library — 2021", "bullets": ["Helped adults practice reading."]}

ARMY_TEXT = ("MILITARY SERVICE\nSupply Specialist\nExample Army — Mar 2012 – 2016\nTracked supply requests.\n"
             "Maintained the equipment register.\nCleared the backlog of open requests.")
LIBRARY_TEXT = "VOLUNTEER SERVICE\nTutor\nCity Library — 2021\nHelped adults practice reading."


class Service(Builds):
    # ---- saved records
    def military(self, **fields):
        res = self.call("POST", "/military-services", self.a, json={**ARMY, **fields})
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()["id"]

    def volunteer(self, **fields):
        res = self.call("POST", "/volunteer-services", self.a, json={**LIBRARY_HELP, **fields})
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()["id"]

    # ---- one build on one path, with the member's choice of what to leave off
    def build_choosing(self, path, written, qa=(), **choice):
        who = {"name": "Sam Rivera", "contact": "sam@example.com"}
        if path == "general":
            with mock.patch("career.routes.build_general_resume", return_value={"resume_data": copy.deepcopy(written)}):
                res = self.call("POST", "/build-general-resume", self.a, json={**who, **choice})
        else:
            def stand_in(name, *args, **kwargs):
                if name == "career_term_plan" and path == "targeted with a plan":
                    return {"terms": copy.deepcopy(PLAN)}
                if name == "career_job_build_resume":
                    return {"resume_data": copy.deepcopy(written)}
                raise job_match.JobMatchError("not available in this test")

            with mock.patch.object(job_match, "_call_with_retry", stand_in):
                res = self.call("POST", "/job-build-resume", self.a, json={**who, **choice, "job_description": POSTING, "qa_history": list(qa)})
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def paths(self, written, check, **kwargs):
        for path in PATHS:
            with self.subTest(path=path):
                check(self.build_choosing(path, written, **kwargs))

    @staticmethod
    def sections(body):
        return {s["heading"]: s["entries"] for s in body["resume_data"].get("service_sections") or []}


class OwnHeadings(Service):
    def test_saved_service_prints_under_its_own_headings_with_its_saved_dates(self):
        self.saved_role()
        self.military()
        self.volunteer()

        def check(body):
            self.assertEqual(self.sections(body), {"MILITARY SERVICE": [ARMY_ENTRY], "VOLUNTEER SERVICE": [LIBRARY_ENTRY]})
            self.assertEqual([j[0] for j in self.jobs(body)], ["Records Clerk"])  # neither is a job
            for document in self.documents(body):  # built from the reply, and downloaded from the saved version
                self.assertIn(ARMY_TEXT, document)
                self.assertIn(LIBRARY_TEXT, document)
                order = [document.index(h) for h in ("PROFESSIONAL EXPERIENCE", "MILITARY SERVICE", "VOLUNTEER SERVICE")]
                self.assertEqual(order, sorted(order))
                self.assertNotIn("Present", document)  # a missing end date is not filled in

        self.paths(draft(SAVED_ROLE), check)

    def test_the_member_can_leave_either_kind_off(self):
        self.saved_role()
        self.military()
        self.volunteer()
        choices = (({"include_volunteer": False}, ["MILITARY SERVICE"]), ({"include_military": False}, ["VOLUNTEER SERVICE"]),
                   ({"include_military": False, "include_volunteer": False}, []))
        for choice, headings in choices:
            def check(body, headings=headings):
                self.assertEqual(list(self.sections(body)), headings)
                for document in self.documents(body):
                    self.assertEqual("MILITARY SERVICE" in document, "MILITARY SERVICE" in headings)
                    self.assertEqual("Example Army" in document, "MILITARY SERVICE" in headings)
                    self.assertEqual("VOLUNTEER SERVICE" in document, "VOLUNTEER SERVICE" in headings)
                    self.assertEqual("City Library" in document, "VOLUNTEER SERVICE" in headings)

            with self.subTest(choice=choice):
                self.paths(draft(SAVED_ROLE), check, **choice)

    def test_with_no_service_saved_the_resume_has_no_service_section(self):
        self.saved_role()

        def check(body):
            self.assertNotIn("service_sections", body["resume_data"])
            for document in self.documents(body):
                self.assertNotIn(" SERVICE", document)

        self.paths(draft(SAVED_ROLE), check)

    def test_only_saved_records_can_fill_a_service_section(self):
        self.saved_role()
        invented = [{"heading": "MILITARY SERVICE", "entries": [role("Sergeant", "Example Army — 2010 – 2020", "Led a platoon.")]}]

        def check(body):
            self.assertNotIn("service_sections", body["resume_data"])
            for document in self.documents(body):
                for made_up in ("Sergeant", "platoon", "MILITARY SERVICE"):
                    self.assertNotIn(made_up, document)

        self.paths(draft(SAVED_ROLE, service_sections=invented), check)

    def test_a_voluntary_job_left_off_is_not_reported_as_kept(self):
        self.saved_role()
        self.saved_role(title="Food Bank Volunteer", organization="Example Food Bank", start="2019", end="2020", description="Packed food parcels.")
        written = draft(SAVED_ROLE, role("Food Bank Volunteer", "Example Food Bank — 2019 – 2020", "Packed food parcels."))
        selection = [{"title": "Records Clerk", "organization": "Example Archive", "treatment": "full", "reason": "Closest."},
                     {"title": "Food Bank Volunteer", "organization": "Example Food Bank", "treatment": "full", "reason": "Relevant."}]
        for path in TARGETED:
            with self.subTest(path=path):
                def stand_in(name, *args, path=path, **kwargs):
                    if name == "career_term_plan" and path == "targeted with a plan":
                        return {"terms": copy.deepcopy(PLAN)}
                    if name == "career_job_build_resume":
                        return {"resume_data": copy.deepcopy(written), "role_selection": copy.deepcopy(selection)}
                    raise job_match.JobMatchError("not available in this test")

                with mock.patch.object(job_match, "_call_with_retry", stand_in):
                    res = self.call("POST", "/job-build-resume", self.a, json={
                        "job_description": POSTING, "name": "Sam Rivera", "contact": "sam@example.com", "include_volunteer": False})
                self.assertEqual(res.status_code, 200, res.text)
                self.assertEqual([row["title"] for row in res.json()["role_selection"]], ["Records Clerk"])

    def test_the_build_still_works_when_the_database_has_no_service_tables(self):
        self.saved_role()
        with self.Session() as s:
            s.execute(text("DROP TABLE military_services"))
            s.execute(text("DROP TABLE volunteer_services"))
            s.commit()

        def check(body):
            self.assertNotIn("service_sections", body["resume_data"])
            self.assertEqual([j[0] for j in self.jobs(body)], ["Records Clerk"])
            # a table that cannot be read is said, never passed off as "nothing saved"
            self.assertEqual(body["truth_notice"]["service_message"], service_records.unread_message(["military", "volunteer"]))

        self.paths(draft(SAVED_ROLE), check)

        def left_off(body):  # what was unticked could not be matched to jobs either, and that is said too
            self.assertIn(service_records.STILL_LISTED, body["truth_notice"]["service_message"])

        self.paths(draft(SAVED_ROLE), left_off, include_volunteer=False)


class NeverAPaidJob(Service):
    TUTOR = role("Tutor", "City Library — 2021", "Helped adults practice reading.")

    def test_work_saved_both_as_a_job_and_as_volunteer_service_prints_once_under_volunteer_service(self):
        self.saved_role()
        self.saved_role(title="Volunteer Tutor", organization="City Library", start="2021", end="",
                        description="Helped adults practice reading.\nPrepared the reading sheets.")
        self.volunteer()
        written = draft(SAVED_ROLE, role("Volunteer Tutor", "City Library — 2021", "Helped adults practice reading."))
        entry = {**LIBRARY_ENTRY, "bullets": ["Helped adults practice reading.", "Prepared the reading sheets."]}  # nothing saved is lost

        def check(body):
            self.assertEqual([j[0] for j in self.jobs(body)], ["Records Clerk"])
            self.assertEqual(self.sections(body), {"VOLUNTEER SERVICE": [entry]})
            for document in self.documents(body):
                self.assertEqual(document.count("City Library"), 1)
                self.assertEqual(document.count("Helped adults practice reading."), 1)

        self.paths(written, check)

        def left_off(body):
            self.assertEqual([j[0] for j in self.jobs(body)], ["Records Clerk"])
            for document in self.documents(body):
                self.assertNotIn("City Library", document)

        self.paths(written, left_off, include_volunteer=False)

    def test_work_left_off_is_not_given_to_the_writer_either(self):
        self.saved_role()
        tutor = self.saved_role(title="Volunteer Tutor", organization="City Library", start="2021", end="", description="Helped adults practice reading.")
        self.saved_skill("Reading support", tutor)
        for path in PATHS:
            with self.subTest(path=path):
                seen = []

                def writer(profile_text, *args, seen=seen):
                    seen.append(profile_text)
                    return {"resume_data": draft(SAVED_ROLE)}

                def stand_in(name, system, user_prompt, *args, seen=seen, **kwargs):
                    seen.append(user_prompt)
                    if name == "career_job_build_resume":
                        return {"resume_data": draft(SAVED_ROLE)}
                    raise job_match.JobMatchError("not available in this test")

                choice = {"name": "Sam Rivera", "contact": "sam@example.com", "include_volunteer": False}
                if path == "general":
                    with mock.patch("career.routes.build_general_resume", writer):
                        res = self.call("POST", "/build-general-resume", self.a, json=choice)
                else:
                    with mock.patch.object(job_match, "_call_with_retry", stand_in):
                        res = self.call("POST", "/job-build-resume", self.a, json={**choice, "job_description": POSTING})
                self.assertEqual(res.status_code, 200, res.text)
                self.assertTrue(seen)
                for text_seen in seen:
                    self.assertNotIn("City Library", text_seen)
                    self.assertNotIn("Helped adults practice reading.", text_seen)
                self.assertIn("Reading support", res.json()["resume_data"]["skills"])  # the saved skill is still theirs

    def test_an_internal_skill_label_saved_in_a_description_never_prints(self):
        self.saved_role()
        self.saved_role(title="Food Bank Volunteer", organization="Example Food Bank", start="2019", end="2020", description="Packed food parcels.")
        self.military(duties="Tracked supply requests.\nSkill: Forklift operation", achievements="")

        def check(body):
            for document in self.documents(body):
                self.assertIn("Tracked supply requests.", document)
                self.assertNotIn("Skill:", document)

        self.paths(draft(SAVED_ROLE), check)

    def test_military_work_saved_both_ways_prints_once_under_military_service(self):
        self.saved_role()
        self.saved_role(title="Supply Specialist", organization="Example Army", start="03/2012", end="2016", description="Tracked supply requests.")
        self.military()
        written = draft(SAVED_ROLE, role("Supply Specialist", "Example Army — 03/2012 – 2016", "Tracked supply requests."))

        def check(body):
            self.assertEqual([j[0] for j in self.jobs(body)], ["Records Clerk"])
            self.assertEqual(self.sections(body), {"MILITARY SERVICE": [ARMY_ENTRY]})
            for document in self.documents(body):
                self.assertEqual(document.count("Example Army"), 1)

        self.paths(written, check)

    def test_a_job_whose_own_title_says_volunteer_is_shown_as_volunteer_service(self):
        self.saved_role()
        self.saved_role(title="Food Bank Volunteer", organization="Example Food Bank", start="2019", end="2020", description="Packed food parcels.")
        written = draft(SAVED_ROLE, role("Food Bank Volunteer", "Example Food Bank — 2019 – 2020", "Packed food parcels."))
        entry = {"title": "Food Bank Volunteer", "subtitle": "Example Food Bank — 2019 – 2020", "bullets": ["Packed food parcels."]}

        def check(body):
            self.assertEqual([j[0] for j in self.jobs(body)], ["Records Clerk"])
            self.assertEqual(self.sections(body), {"VOLUNTEER SERVICE": [entry]})
            for document in self.documents(body):
                self.assertIn("VOLUNTEER SERVICE\nFood Bank Volunteer\nExample Food Bank — 2019 – 2020\nPacked food parcels.", document)

        self.paths(written, check)

    def test_a_paid_job_that_manages_volunteers_stays_a_job(self):
        self.saved_role(title="Volunteer Coordinator", organization="Example Food Bank", start="2019", end="2020", description="Planned the shifts.")
        written = draft(role("Volunteer Coordinator", "Example Food Bank — 2019 – 2020", "Planned the shifts."),
                        headline="Volunteer Coordinator", summary="Volunteer coordinator who planned the shifts.")

        def check(body):
            self.assertEqual([j[0] for j in self.jobs(body)], ["Volunteer Coordinator"])
            self.assertNotIn("service_sections", body["resume_data"])

        self.paths(written, check)

    def test_paid_work_at_the_same_place_in_other_years_stays_a_job(self):
        self.volunteer(start_date="2015", end_date="2016")
        self.saved_role(title="Tutor", organization="City Library", start="2019", end="2021", description="Taught the evening class.")
        written = draft(role("Tutor", "City Library — 2019 – 2021", "Taught the evening class."),
                        headline="Tutor", summary="Tutor who taught the evening class.")

        def check(body):
            self.assertEqual([j[0] for j in self.jobs(body)], ["Tutor"])
            self.assertEqual(self.sections(body), {"VOLUNTEER SERVICE": [{**LIBRARY_ENTRY, "subtitle": "City Library — 2015 – 2016"}]})

        self.paths(written, check)

    def test_a_qualification_the_member_said_no_to_stays_off_their_service_lines(self):
        self.saved_role()
        self.military(duties="Tracked supply requests. Completed forklift training.", achievements="")
        no = [{"question": "Do you have forklift training?", "type": "yes_no", "answer": "no", "category": "Forklift training"}]
        for path in TARGETED:
            with self.subTest(path=path):
                body = self.build_choosing(path, draft(SAVED_ROLE), qa=no)
                self.assertEqual(self.sections(body)["MILITARY SERVICE"][0]["bullets"], ["Tracked supply requests."])
                for document in self.documents(body):
                    self.assertNotIn("forklift", document.lower())


class OnlyASupportedLink(Service):
    """A job is moved under a service heading, or left off with it, only when one saved record is clearly the same work."""

    TAUGHT = "Taught the evening math class."
    FLAG = ["Tutor — City Library"]

    def tutor_job(self, start, end):
        self.saved_role()
        self.saved_role(title="Tutor", organization="City Library", start=start, end=end, description=self.TAUGHT)
        return draft(SAVED_ROLE, role("Tutor", f"City Library — {start} – {end}", self.TAUGHT))

    def kept_a_job(self, written, flagged, choices=({}, {"include_volunteer": False})):
        """The job stays a job with its own duties whatever is ticked, and no service entry takes them."""
        for choice in choices:
            def check(body):
                self.assertEqual([j[2] for j in self.jobs(body) if j[0] == "Tutor"], [[self.TAUGHT]])
                for entries in self.sections(body).values():
                    for entry in entries:
                        self.assertNotIn(self.TAUGHT, entry["bullets"])
                for document in self.documents(body):
                    self.assertEqual(document.count(self.TAUGHT), 1)
                    self.assertLess(document.index(self.TAUGHT), document.find("SERVICE") % (len(document) + 1))
                self.assertEqual(body["truth_notice"].get("service_items", []), flagged)
                self.assertEqual(body["resume_data"]["truth_review"]["truth_notice"].get("service_items", []), flagged)  # saved with it

            with self.subTest(choice=choice):
                self.paths(written, check, **choice)

    def moved(self, written, heading, subtitle, duties):
        def check(body):
            self.assertEqual([j[0] for j in self.jobs(body)], ["Records Clerk"])
            entry = next(e for e in self.sections(body)[heading] if self.TAUGHT in e["bullets"])
            self.assertEqual((entry["subtitle"], entry["bullets"]), (subtitle, [duties, self.TAUGHT]))
            self.assertEqual(body["truth_notice"].get("service_items", []), [])

        self.paths(written, check)

    def test_paid_work_in_other_months_of_the_same_year_stays_a_job(self):
        self.volunteer(start_date="Sep 2024", end_date="Dec 2024")
        self.kept_a_job(self.tutor_job("Jan 2024", "Mar 2024"), [])

    def test_a_record_with_no_dates_is_not_matched_to_a_dated_job_and_the_member_is_told(self):
        self.volunteer(start_date=None, end_date=None)
        self.kept_a_job(self.tutor_job("Jan 2024", "Mar 2024"), self.FLAG)

    def test_a_missing_end_date_is_not_matched(self):
        self.volunteer(start_date="Jan 2024", end_date=None)
        self.kept_a_job(self.tutor_job("Jan 2024", "Mar 2024"), self.FLAG)

    def test_a_year_alone_cannot_tell_two_stints_in_that_year_apart(self):
        self.volunteer(start_date="Sep 2024", end_date="Dec 2024")
        self.kept_a_job(self.tutor_job("2024", "2024"), self.FLAG)

    def test_a_military_and_a_volunteer_record_that_both_fit_move_nothing(self):
        self.military(organization="City Library", role="Tutor", start_date="Jan 2024", end_date="Mar 2024", duties="Ran the study hall.",
                      achievements="")
        self.volunteer(start_date="Jan 2024", end_date="Mar 2024")
        written = self.tutor_job("Jan 2024", "Mar 2024")
        self.kept_a_job(written, self.FLAG, choices=({}, {"include_volunteer": False}, {"include_military": False},
                                                     {"include_military": False, "include_volunteer": False}))

    def test_dates_choose_the_record_when_the_matching_one_was_saved_first(self):
        self.volunteer(start_date="Jan 2024", end_date="Mar 2024", duties="Ran the story hour.")
        self.volunteer(start_date="Sep 2024", end_date="Dec 2024")
        self.moved(self.tutor_job("Jan 2024", "Mar 2024"), "VOLUNTEER SERVICE", "City Library — Jan 2024 – Mar 2024", "Ran the story hour.")

    def test_dates_choose_the_record_when_the_matching_one_was_saved_last(self):
        self.volunteer(start_date="Sep 2024", end_date="Dec 2024")
        self.volunteer(start_date="Jan 2024", end_date="Mar 2024", duties="Ran the story hour.")
        self.moved(self.tutor_job("Jan 2024", "Mar 2024"), "VOLUNTEER SERVICE", "City Library — Jan 2024 – Mar 2024", "Ran the story hour.")

    def test_a_year_alone_is_not_taken_for_a_month_even_over_several_years(self):
        self.volunteer(start_date="Mar 2019", end_date="Aug 2021")
        self.kept_a_job(self.tutor_job("2019", "2021"), self.FLAG)

    def test_the_same_dates_written_another_way_still_match(self):
        self.volunteer(start_date="03/2019", end_date="August 2021")
        self.moved(self.tutor_job("Mar 2019", "Aug 2021"), "VOLUNTEER SERVICE", "City Library — 03/2019 – August 2021",
                   "Helped adults practice reading.")

    def test_a_second_record_that_might_fit_blocks_the_move(self):
        self.volunteer(start_date="Jan 2024", end_date="Mar 2024")
        self.military(organization="City Library", role="Tutor", start_date=None, end_date=None, duties="Ran the study hall.", achievements="")
        self.kept_a_job(self.tutor_job("Jan 2024", "Mar 2024"), self.FLAG,
                        choices=({}, {"include_volunteer": False}, {"include_military": False}))

    def test_a_second_job_that_might_fit_blocks_the_move(self):
        self.volunteer(start_date="Jan 2024", end_date="Mar 2024")
        written = self.tutor_job("Jan 2024", "Mar 2024")
        self.saved_role(title="Tutor", organization="City Library", start="", end="", description="Read with adults.")
        written["experience"].append(role("Tutor", "City Library", "Read with adults."))

        def check(body):
            self.assertEqual(sorted(j[2] for j in self.jobs(body) if j[0] == "Tutor"), [["Read with adults."], [self.TAUGHT]])
            self.assertEqual([e["bullets"] for e in self.sections(body)["VOLUNTEER SERVICE"]], [["Helped adults practice reading."]])
            self.assertEqual(body["truth_notice"]["service_items"], self.FLAG * 2)

        self.paths(written, check)

    def test_two_jobs_with_the_same_dates_and_different_duties_are_not_both_moved(self):
        self.volunteer(start_date="Jan 2024", end_date="Mar 2024")
        written = self.tutor_job("Jan 2024", "Mar 2024")
        self.saved_role(title="Tutor", organization="City Library", start="Jan 2024", end="Mar 2024", description="Ran the front desk.")
        written["experience"].append(role("Tutor", "City Library — Jan 2024 – Mar 2024", "Ran the front desk."))
        for choice in ({}, {"include_volunteer": False}):
            def check(body):
                self.assertEqual(sorted(j[2] for j in self.jobs(body) if j[0] == "Tutor"), [["Ran the front desk."], [self.TAUGHT]])
                for entries in self.sections(body).values():
                    self.assertEqual([e["bullets"] for e in entries], [["Helped adults practice reading."]])
                self.assertEqual(body["truth_notice"]["service_items"], self.FLAG * 2)

            with self.subTest(choice=choice):
                self.paths(written, check, **choice)

    def test_a_paid_and_a_voluntary_job_with_the_same_dates_are_not_both_taken_for_one_record(self):
        self.volunteer(start_date="Jan 2024", end_date="Mar 2024")
        written = self.tutor_job("Jan 2024", "Mar 2024")
        self.saved_role(title="Volunteer Tutor", organization="City Library", start="Jan 2024", end="Mar 2024", description="Read with adults.")
        written["experience"].append(role("Volunteer Tutor", "City Library — Jan 2024 – Mar 2024", "Read with adults."))

        def check(body):
            self.assertEqual([j[2] for j in self.jobs(body) if j[0] == "Tutor"], [[self.TAUGHT]])
            self.assertEqual([e["title"] for e in self.sections(body)["VOLUNTEER SERVICE"]], ["Tutor", "Volunteer Tutor"])
            for entry in self.sections(body)["VOLUNTEER SERVICE"]:
                self.assertNotIn(self.TAUGHT, entry["bullets"])
            self.assertEqual(sorted(body["truth_notice"]["service_items"]),
                             ["Tutor — City Library", "Volunteer Tutor — City Library"])

        self.paths(written, check)

    def test_the_same_job_saved_twice_still_matches_its_record(self):
        self.volunteer(start_date="Jan 2024", end_date="Mar 2024")
        written = self.tutor_job("Jan 2024", "Mar 2024")
        self.saved_role(title="Tutor", organization="City Library", start="01/2024", end="March 2024", description=self.TAUGHT)
        self.moved(written, "VOLUNTEER SERVICE", "City Library — Jan 2024 – Mar 2024", "Helped adults practice reading.")

    def test_titles_and_duties_that_differ_only_by_a_plus_or_sharp_are_not_the_same(self):
        self.saved_role()
        self.saved_role(title="C++ Tutor", organization="City Library", start="Jan 2024", end="Mar 2024", description="Taught C++.")
        self.volunteer(role="C# Tutor", start_date="Jan 2024", end_date="Mar 2024", duties="Taught C#.")
        written = draft(SAVED_ROLE, role("C++ Tutor", "City Library \u2014 Jan 2024 \u2013 Mar 2024", "Taught C++."))

        def check(body):
            self.assertEqual([j[2] for j in self.jobs(body) if j[0] == "C++ Tutor"], [["Taught C++."]])
            self.assertEqual([(e["title"], e["bullets"]) for e in self.sections(body)["VOLUNTEER SERVICE"]], [("C# Tutor", ["Taught C#."])])

        def left_off(body):
            self.assertEqual([j[2] for j in self.jobs(body) if j[0] == "C++ Tutor"], [["Taught C++."]])

        self.paths(written, check)
        self.paths(written, left_off, include_volunteer=False)
        self.assertEqual(service_records._lines("Taught C++.", "Taught C#.", "Taught C."), ["Taught C++.", "Taught C#.", "Taught C."])

    def test_paid_work_managing_volunteers_is_not_taken_for_a_record_without_that_word(self):
        self.saved_role()
        self.saved_role(title="Volunteer Coordinator", organization="City Library", start="2019", end="2020", description="Planned the shifts.")
        self.volunteer(role="Coordinator", start_date="2019", end_date="2020")
        written = draft(SAVED_ROLE, role("Volunteer Coordinator", "City Library — 2019 – 2020", "Planned the shifts."))
        for choice in ({}, {"include_volunteer": False}):
            def check(body):
                self.assertEqual([j[2] for j in self.jobs(body) if j[0] == "Volunteer Coordinator"], [["Planned the shifts."]])
                for entries in self.sections(body).values():
                    self.assertEqual([e["bullets"] for e in entries], [["Helped adults practice reading."]])
                self.assertEqual(body["truth_notice"]["service_items"], ["Volunteer Coordinator — City Library"])

            with self.subTest(choice=choice):
                self.paths(written, check, **choice)

    def test_an_explicitly_unpaid_title_is_volunteer_service_and_can_be_left_off(self):
        self.saved_role()
        self.saved_role(title="Unpaid Tutor", organization="Example Food Bank", start="2019", end="2020", description=self.TAUGHT)
        written = draft(SAVED_ROLE, role("Unpaid Tutor", "Example Food Bank — 2019 – 2020", self.TAUGHT))

        def check(body):
            self.assertEqual([j[0] for j in self.jobs(body)], ["Records Clerk"])
            self.assertEqual([e["title"] for e in self.sections(body)["VOLUNTEER SERVICE"]], ["Unpaid Tutor"])

        def left_off(body):
            self.assertEqual([j[0] for j in self.jobs(body)], ["Records Clerk"])
            for document in self.documents(body):
                self.assertNotIn("Example Food Bank", document)

        self.paths(written, check)
        self.paths(written, left_off, include_volunteer=False)


class VoluntaryWorkIsNeverMilitary(Service):
    """The founder's rule for #730: a job whose own title says it was voluntary follows the volunteer choice, whatever military record looks like it."""
    PARCELS = "Packed parcels with local families."
    CHOICES = [dict(include_military=m, include_volunteer=v) for m in (True, False) for v in (True, False)]

    def saved_work(self, title, military_first):
        """One paid job, one job titled as voluntary, and a military record with the same organization, role and dates."""
        saves = [lambda: self.military(organization="Example Relief Corps", role="Tutor", start_date="2019", end_date="2020"),
                 lambda: self.saved_role(title=title, organization="Example Relief Corps", start="2019", end="2020", description=self.PARCELS)]
        self.saved_role()
        for save in saves if military_first else reversed(saves):
            save()
        return draft(SAVED_ROLE, role(title, "Example Relief Corps \u2014 2019 \u2013 2020", self.PARCELS))

    def check_title(self, title, military_first):
        written = self.saved_work(title, military_first)
        for choice in self.CHOICES:
            def check(body, choice=choice):
                expected = {}
                if choice["include_military"]:
                    expected["MILITARY SERVICE"] = [("Tutor", ARMY_ENTRY["bullets"])]  # only its own saved words
                if choice["include_volunteer"]:
                    expected["VOLUNTEER SERVICE"] = [(title, [self.PARCELS])]
                self.assertEqual({h: [(e["title"], e["bullets"]) for e in entries] for h, entries in self.sections(body).items()}, expected)
                self.assertEqual([j[0] for j in self.jobs(body)], ["Records Clerk"])
                for document in self.documents(body):  # built from the reply, and downloaded from the saved version
                    self.assertEqual(document.count(self.PARCELS), int(choice["include_volunteer"]))
                    self.assertEqual(document.count("Tracked supply requests."), int(choice["include_military"]))

            with self.subTest(title=title, military_first=military_first, **choice):
                self.paths(written, check, **choice)

    def test_a_volunteer_title_saved_before_the_military_record(self):
        self.check_title("Volunteer Tutor", military_first=False)

    def test_a_volunteer_title_saved_after_the_military_record(self):
        self.check_title("Volunteer Tutor", military_first=True)

    def test_an_unpaid_title_saved_before_the_military_record(self):
        self.check_title("Unpaid Tutor", military_first=False)

    def test_an_unpaid_title_saved_after_the_military_record(self):
        self.check_title("Unpaid Tutor", military_first=True)

    def test_real_military_work_saved_as_a_job_too_still_prints_once(self):
        """The voluntary job beside it does not stop the real one from being matched."""
        written = self.saved_work("Volunteer Tutor", military_first=True)
        self.saved_role(title="Tutor", organization="Example Relief Corps", start="2019", end="2020", description="Trained new recruits.")
        written["experience"].append(role("Tutor", "Example Relief Corps \u2014 2019 \u2013 2020", "Trained new recruits."))

        def check(body):
            self.assertEqual([j[0] for j in self.jobs(body)], ["Records Clerk"])
            self.assertEqual([e["bullets"] for e in self.sections(body)["MILITARY SERVICE"]], [ARMY_ENTRY["bullets"] + ["Trained new recruits."]])
            self.assertEqual([e["bullets"] for e in self.sections(body)["VOLUNTEER SERVICE"]], [[self.PARCELS]])
            for document in self.documents(body):
                self.assertEqual(document.count("Trained new recruits."), 1)

        def military_off(body):
            for document in self.documents(body):
                self.assertNotIn("Trained new recruits.", document)
                self.assertEqual(document.count(self.PARCELS), 1)

        self.paths(written, check)
        self.paths(written, military_off, include_military=False)


class Rules(unittest.TestCase):
    def test_a_voluntary_title_never_links_to_a_military_record(self):
        def found(job_title, record_role, **service):
            job = {"id": 1, "title": job_title, "organization": "City Library", "start_date": "2019", "end_date": "2020"}
            record = {"organization": "City Library", "role": record_role, "start_date": "2019", "end_date": "2020"}
            links, unclear = service_records.match([job], {kind: [record] for kind in service["kinds"]})
            return links.get(1), len(unclear)

        for title in ("Volunteer Tutor", "Unpaid Tutor", "Tutor (unpaid)"):
            with self.subTest(title=title):
                self.assertEqual(found(title, "Tutor", kinds=["military"]), (None, 0))
                # a matching volunteer record still takes it, even beside a military one
                self.assertEqual(found(title, "Tutor", kinds=["military", "volunteer"]), (("volunteer", 0), 0))
                # when the military record itself says it was voluntary, they stay apart and the member is told
                self.assertEqual(found(title, "Volunteer Tutor", kinds=["military"]), (None, 1))
        self.assertEqual(found("Tutor", "Tutor", kinds=["military"]), (("military", 0), 0))

    def test_a_title_word_is_set_aside_only_where_it_says_the_work_was_unpaid(self):
        def linked(job_title, record_role):
            job = {"id": 1, "title": job_title, "organization": "City Library", "start_date": "2019", "end_date": "2020"}
            record = {"organization": "City Library", "role": record_role, "start_date": "2019", "end_date": "2020"}
            links, unclear = service_records.match([job], {"volunteer": [record]})
            return "linked" if links else "ask" if unclear else "apart"

        for job_title, record_role in (("Volunteer Tutor", "Tutor"), ("Tutor", "Volunteer Tutor"), ("Unpaid Tutor", "Tutor"),
                                       ("Volunteer Coordinator", "Volunteer Coordinator"), ("Tutor (unpaid)", "Tutor")):
            with self.subTest(job=job_title, record=record_role):
                self.assertEqual(linked(job_title, record_role), "linked")
        for job_title, record_role in (("Volunteer Coordinator", "Coordinator"), ("Coordinator", "Volunteer Coordinator"),
                                       ("Volunteer Program Director", "Program Director"), ("Voluntary Services Manager", "Services Manager"),
                                       ("Unpaid Claims Clerk", "Claims Clerk")):
            with self.subTest(job=job_title, record=record_role):
                self.assertEqual(linked(job_title, record_role), "ask")
        self.assertEqual(linked("Director of Volunteers", "Director"), "apart")

    def test_the_order_of_jobs_and_records_changes_nothing(self):
        def job(i, title, start, end, description):
            return {"id": i, "title": title, "organization": "City Library", "start_date": start, "end_date": end, "description": description}

        def record(title, start, end):
            return {"organization": "City Library", "role": title, "start_date": start, "end_date": end}

        jobs = [job(1, "Tutor", "Jan 2024", "Mar 2024", "a"), job(2, "C++ Tutor", "2020", "2021", "b"), job(3, "Tutor", "", "", "c"),
                job(4, "Mentor", "2022", "2023", "d")]
        volunteer = [record("Tutor", "Jan 2024", "Mar 2024"), record("C# Tutor", "2020", "2021"), record("Mentor", "2022", "2023")]
        seen = set()
        for ordered_jobs in itertools.permutations(jobs):
            for ordered in itertools.permutations(volunteer):
                links, unclear = service_records.match(list(ordered_jobs), {"volunteer": list(ordered), "military": []})
                seen.add((frozenset((job_id, ordered[i]["role"]) for job_id, (_, i) in links.items()), frozenset(j["id"] for j in unclear)))
        self.assertEqual(seen, {(frozenset({(4, "Mentor")}), frozenset({1, 3}))})

    def test_which_job_titles_say_the_work_was_voluntary(self):
        for title in ("Volunteer", "Food Bank Volunteer", "Volunteer Tutor", "Volunteer Firefighter", "Tutor (Volunteer)",
                      "Youth Mentor - Volunteer", "Youth Mentor, volunteer", "Reading Buddy (unpaid)", "Unpaid Tutor", "Voluntary Tutor",
                      "Tutor, unpaid", "Tutor (unpaid position)", "Unpaid Volunteer Coordinator"):
            with self.subTest(title=title):
                self.assertTrue(service_records.says_volunteer(title))
        for title in ("Volunteer Coordinator", "Volunteer Manager", "Volunteer Services Specialist", "Volunteer Program Director",
                      "Volunteer Recruitment Lead", "Director of Volunteers", "Volunteer Center Receptionist", "Voluntary Services Manager",
                      "Voluntary Sector Adviser", "Voluntary Benefits Advisor", "Unpaid Claims Clerk", "Unpaid Intern",
                      "Unpaid Family Caregiver", "Case Worker", "Tutor", ""):
            with self.subTest(title=title):
                self.assertFalse(service_records.says_volunteer(title))

    def test_keyword_coverage_counts_what_the_service_sections_print(self):
        resume = {**draft(SAVED_ROLE), "service_sections": [{"heading": "MILITARY SERVICE", "entries": [ARMY_ENTRY]}]}
        terms = [{"term": "equipment register", "support": "related"}]
        term_pipeline.check_placement(resume, terms)
        self.assertTrue(terms[0]["on_resume"])


if __name__ == "__main__":
    unittest.main()
