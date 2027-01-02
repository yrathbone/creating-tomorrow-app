"""#720: a finished resume stays traceable to what the member saved or confirmed, on the general build and on both job-targeted paths (with a
wording plan, and when planning is unavailable). Each test drafts something wrong with a stand-in writer, runs the real routes, and reads the
text of the Word file twice: the one built from the response and the download of the saved version. Made-up people and records only; no AI call.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import copy
import io
import os
import unittest
from datetime import datetime
from unittest import mock

from docx import Document

import abuse_guard
import resume_builder
from career import job_match, resume_quality as rq
from models import Experience
from tests.test_ownership import OwnershipTestCase

POSTING = ("Operations Director\nLead our records operation. Requires budget ownership, team leadership and equipment inspections. "
           "Experience with welding is a plus. Strong written communication and record keeping.")
PLAN = [
    {"term": "record keeping", "kind": "skill", "importance": "required", "support": "related", "evidence": "Records Clerk"},
    {"term": "equipment inspections", "kind": "skill", "importance": "required", "support": "none", "evidence": ""},
    {"term": "budget ownership", "kind": "skill", "importance": "required", "support": "none", "evidence": ""},
]
PATHS = ("general", "targeted with a plan", "targeted without a plan")
CLERK = "Catalogued incoming folders."
LIBRARY = "Sorted library returns and updated the shelf register."


def role(title, subtitle, *bullets):
    return {"title": title, "subtitle": subtitle, "bullets": list(bullets)}


SAVED_ROLE = role("Records Clerk", "Example Archive — Apr 2021 – Sep 2022", CLERK)


def draft(*experience, headline="Records Clerk", summary="Records clerk who catalogued incoming folders.", skills=("Record keeping",), **more):
    return {"name": "Sam Rivera", "contact": "sam@example.com", "headline": headline, "summary": summary, "skills": list(skills),
            "experience": [copy.deepcopy(j) for j in experience], "education": [], "certifications": [], **more}


def word(data: bytes) -> str:
    return "\n".join(p.text for p in Document(io.BytesIO(data)).paragraphs if p.text.strip())


class Builds(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        for patcher in (mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "10000/60"}),
                        mock.patch.object(abuse_guard, "LIMITER", abuse_guard.SlidingWindowLimiter())):
            patcher.start()
            self.addCleanup(patcher.stop)
        abuse_guard.IN_FLIGHT.reset()
        self.onboard(self.a)

    # ---- saved records
    def saved_role(self, title="Records Clerk", organization="Example Archive", start="Apr 2021", end="Sep 2022", description=CLERK, location=None):
        res = self.call("POST", "/experiences", self.a, json={"title": title, "organization": organization, "start_date": start, "end_date": end,
                                                             "description": description, "location": location})
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()["id"]

    def saved_skill(self, name, role_id=None):
        res = self.call("POST", "/skills", self.a, json={"name": name, "experience_id": role_id})
        self.assertEqual(res.status_code, 200, res.text)

    # ---- one build on one path, with the stand-in writer returning `written`
    def build(self, path, written, facts=(), qa=(), selection=None):
        if path == "general":
            with mock.patch("career.routes.build_general_resume", return_value={"resume_data": copy.deepcopy(written)}):
                res = self.call("POST", "/build-general-resume", self.a, json={"name": "Sam Rivera", "contact": "sam@example.com"})
        else:
            def stand_in(name, *args, **kwargs):
                if name == "career_term_plan" and path == "targeted with a plan":
                    return {"terms": copy.deepcopy(PLAN)}
                if name == "career_job_build_resume":
                    return {"resume_data": copy.deepcopy(written), **({"role_selection": copy.deepcopy(selection)} if selection else {})}
                raise job_match.JobMatchError("not available in this test")

            with mock.patch.object(job_match, "_call_with_retry", stand_in):
                res = self.call("POST", "/job-build-resume", self.a, json={
                    "job_description": POSTING, "name": "Sam Rivera", "contact": "sam@example.com",
                    "confirmed_facts": [{"bullet_text": f} for f in facts], "qa_history": list(qa)})
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def documents(self, body):
        """The text of the two Word files a member can get: built from the response, and downloaded from the saved version."""
        immediate = word(resume_builder.build_resume_bytes(body["resume_data"], ats_mode=False, template="classic"))
        saved = self.call("GET", f"/resume-versions/{body['resume_version_id']}/download?template=classic", self.a)
        self.assertEqual(saved.status_code, 200)
        return immediate, word(saved.content)

    def every_path(self, written, check, paths=PATHS, **kwargs):
        """Runs `check(body)` on the build from each path, each reported on its own."""
        for path in paths:
            with self.subTest(path=path):
                check(self.build(path, written, **kwargs))

    @staticmethod
    def jobs(body):
        return [(j["title"], j["subtitle"], j["bullets"]) for j in body["resume_data"]["experience"]]

    @staticmethod
    def told(body) -> str:
        """Everything the member is told on screen about what was changed or held."""
        notice = body.get("truth_notice") or {}
        provenance = notice.get("provenance") or {}
        parts = [notice.get("message", ""), notice.get("held_message", ""), provenance.get("message", "")]
        parts += [f"{i['text']} | {i['change']} | {i['why']}" for i in provenance.get("items") or []]
        return "\n".join(parts)


class InventedJobs(Builds):
    def test_an_invented_title_cannot_replace_the_saved_job(self):
        self.saved_role()
        written = draft(role("Operations Director", "Example Archive, Springfield, IL — Apr 2021 – Sep 2022", "Owned the department budget.", CLERK),
                        headline="Operations Director | Records", summary="Operations Director with budget ownership. Records clerk who catalogued incoming folders.")
        selection = [{"title": "Operations Director", "organization": "Example Archive", "treatment": "full", "reason": "Relevant."},
                     {"title": "Records Clerk", "organization": "Example Archive", "treatment": "full", "reason": "Closest."}]
        def check(body):
            self.assertEqual(self.jobs(body), [("Records Clerk", "Example Archive — Apr 2021 – Sep 2022", [CLERK])])
            for text in self.documents(body):
                for invented in ("Operations Director", "budget", "Springfield"):
                    self.assertNotIn(invented, text)
                self.assertIn("Records Clerk\nExample Archive — Apr 2021 – Sep 2022", text)
            for row in body.get("role_selection") or []:  # the writer's own note about roles, shown beside a targeted result
                self.assertEqual(row["title"], "Records Clerk")
            self.assertIn("now reads: Records Clerk — Example Archive — Apr 2021 – Sep 2022", self.told(body))

        self.every_path(written, check, selection=selection)

    def test_an_invented_job_beside_the_saved_one_is_left_out_and_named(self):
        self.saved_role()
        written = draft(role("Operations Director", "Example Archive — 2023 – Present", "Owned the department budget."), SAVED_ROLE)
        def check(body):
            self.assertEqual(self.jobs(body), [("Records Clerk", "Example Archive — Apr 2021 – Sep 2022", [CLERK])])
            for text in self.documents(body):
                self.assertNotIn("Operations Director", text)
                self.assertNotIn("budget", text)
            self.assertIn("Operations Director — Example Archive — 2023 – Present | left out", self.told(body))

        self.every_path(written, check)

    def test_a_job_at_an_employer_the_member_never_saved_is_left_out(self):
        self.saved_role()
        written = draft(SAVED_ROLE, role("Warehouse Lead", "Invented Logistics — 2019 – 2020", "Ran the loading dock."))
        def check(body):
            self.assertEqual([j[0] for j in self.jobs(body)], ["Records Clerk"])
            for text in self.documents(body):
                self.assertNotIn("Invented Logistics", text)
                self.assertNotIn("loading dock", text)

        self.every_path(written, check)

    def test_two_saved_jobs_the_writer_merged_are_printed_separately_again(self):
        self.saved_role("Shift Lead", "Hearth Goods", "2021", "Present", "Opened and closed the store.")
        self.saved_role("Sales Associate", "Hearth Goods", "2016", "2021", "Helped shoppers choose products.")
        written = draft(role("Shift Lead and Sales Associate", "Hearth Goods — 2016 – Present", "Ran the store and sold products."),
                        headline="Retail", summary="Opened and closed the store.", skills=())
        def check(body):
            self.assertEqual(sorted(self.jobs(body)), [
                ("Sales Associate", "Hearth Goods — 2016 – 2021", ["Helped shoppers choose products."]),
                ("Shift Lead", "Hearth Goods — 2021 – Present", ["Opened and closed the store."]),
            ])

        self.every_path(written, check)

    def test_one_saved_job_the_writer_split_in_two_is_one_job_again(self):
        self.saved_role(description=CLERK + "\n" + LIBRARY)
        written = draft(role("Records Clerk", "Example Archive — 2019 – 2020", LIBRARY), SAVED_ROLE)
        def check(body):
            (title, line, bullets), = self.jobs(body)
            self.assertEqual((title, line), ("Records Clerk", SAVED_ROLE["subtitle"]))
            self.assertEqual(sorted(bullets), sorted([CLERK, LIBRARY]))

        self.every_path(written, check)

    def test_a_title_two_saved_jobs_share_is_not_enough_to_pick_one(self):
        self.saved_role()
        self.saved_role(organization="City Library", start="2019", end="2020", description=LIBRARY)
        written = draft(SAVED_ROLE, role("Records Clerk", "County Museum — 2011 – 2012", "Ran the museum desk."))
        body = self.build("targeted with a plan", written)
        self.assertEqual(self.jobs(body), [("Records Clerk", SAVED_ROLE["subtitle"], [CLERK])])
        self.assertIn("Records Clerk — County Museum — 2011 – 2012 | left out", self.told(body))

    def test_a_saved_job_the_general_draft_dropped_is_added_back(self):
        self.saved_role()
        self.saved_role("Page", "City Library", "2019", "2020", LIBRARY)
        body = self.build("general", draft(SAVED_ROLE))
        self.assertIn(("Page", "City Library — 2019 – 2020", [LIBRARY]), self.jobs(body))
        self.assertIn("Page — City Library — 2019 – 2020", self.told(body))

    def test_a_title_that_drops_or_reorders_words_is_not_the_saved_title(self):
        # "Assistant to the Manager" is not an "Assistant Manager"
        self.saved_role(title="Assistant to the Manager")
        for drafted in ("Assistant Manager", "Manager Assistant"):
            written = draft(role(drafted, SAVED_ROLE["subtitle"], CLERK), headline=drafted, summary="Catalogued incoming folders.")
            note = [{"title": drafted, "organization": "Example Archive", "treatment": "full", "reason": "Closest."}]

            def check(body):
                self.assertEqual([j[0] for j in self.jobs(body)], ["Assistant to the Manager"])
                for text in self.documents(body):
                    self.assertNotIn(drafted, text)
                self.assertIn("now reads: Assistant to the Manager", self.told(body))
                self.assertEqual([r["title"] for r in body.get("role_selection") or []], ["Assistant to the Manager"] if "role_selection" in body else [])

            self.every_path(written, check, selection=note)

    def test_two_close_titles_at_one_employer_are_not_swapped(self):
        older = self.saved_role(title="Assistant Manager", description="Opened the store.")
        self.saved_role(title="Assistant to the Manager", description="Filed the schedule.")
        with self.Session() as s:
            s.query(Experience).filter_by(id=older).update({"created_at": datetime(2020, 1, 1)})
            s.commit()
        written = draft(role("Assistant Manager", SAVED_ROLE["subtitle"], "Negotiated contracts."),
                        role("Assistant to the Manager", SAVED_ROLE["subtitle"], "Negotiated contracts."), summary="Records clerk.", skills=())

        def check(body):
            self.assertEqual([(title, bullets) for title, _, bullets in self.jobs(body)],
                             [("Assistant Manager", ["Opened the store."]), ("Assistant to the Manager", ["Filed the schedule."])])

        self.every_path(written, check)

    def test_words_the_member_never_saved_are_not_added_to_the_employer(self):
        self.saved_role()
        for drafted in ("Example Archive Inc.", "Archive Example", "The Example Archive Company"):
            written = draft(role("Records Clerk", f"{drafted} — Apr 2021 – Sep 2022", CLERK))

            def check(body):
                self.assertEqual(self.jobs(body), [("Records Clerk", SAVED_ROLE["subtitle"], [CLERK])])

            self.every_path(written, check)

    def test_each_job_is_checked_against_its_own_saved_role(self):
        # "Target" must not be read as "Target Optical", whichever of the two the profile lists first
        optical = self.saved_role(organization="Target Optical", start="2021", end="2022", description="Filed customer prescriptions.")
        self.saved_role(organization="Target", start="2021", end="2022", description="Filed customer returns.")
        with self.Session() as s:
            s.query(Experience).filter_by(id=optical).update({"created_at": datetime(2020, 1, 1)})
            s.commit()
        jobs = [role("Records Clerk", "Target Optical — 2021 – 2022", "Filed customer prescriptions."),
                role("Records Clerk", "Target — 2021 – 2022", "Filed customer returns.")]
        written = draft(*jobs, summary="Records clerk.", skills=())

        def check(body):
            self.assertEqual(self.jobs(body), [("Records Clerk", j["subtitle"], j["bullets"]) for j in jobs])

        self.every_path(written, check)

    def test_a_job_with_nothing_saved_gets_no_duty_from_a_lookalike_employer(self):
        self.saved_role(organization="Target", description="Filed customer returns.")
        self.saved_role(organization="Target Optical", description="")
        written = draft(role("Records Clerk", "Target — Apr 2021 – Sep 2022", "Filed customer returns."),
                        role("Records Clerk", "Target Optical — Apr 2021 – Sep 2022", "Recorded prescriptions."), summary="Records clerk.", skills=())
        body = self.build("general", written)
        self.assertEqual({j[1].split(" — ")[0]: j[2] for j in self.jobs(body)}, {"Target": ["Filed customer returns."], "Target Optical": []})

    def test_two_saved_roles_with_one_heading_keep_their_own_duties(self):
        self.saved_role(description="Filed intake cards.")
        self.saved_role(description=CLERK)
        written = draft(SAVED_ROLE, role("Records Clerk", SAVED_ROLE["subtitle"], "Filed intake cards."), summary="Records clerk.", skills=())

        def check(body):
            self.assertEqual([j[2] for j in self.jobs(body)], [[CLERK], ["Filed intake cards."]])
            self.assertEqual(self.told(body).strip(), "")  # a truthful draft: nothing is changed, so nothing is reported

        self.every_path(written, check)

    def test_wrong_dates_never_move_a_job_to_a_shorter_employer_name(self):
        # A line naming "Target Optical" is that employer, even when it carries the "Target" job's dates, other dates or none
        shorter = self.saved_role(organization="Target", start="2018", end="2019", description="Filed customer returns.")
        self.saved_role(organization="Target Optical", start="2021", end="2022", description="Filed customer prescriptions.")
        optical = ("Records Clerk", "Target Optical — 2021 – 2022", ["Filed customer prescriptions."])
        plain = ("Records Clerk", "Target — 2018 – 2019", ["Filed customer returns."])  # the general résumé prints every saved job

        def check(body):
            jobs = self.jobs(body)
            self.assertIn(optical, jobs)
            self.assertLessEqual({j[1] for j in jobs if j != optical}, {plain[1]})
            for job in jobs:
                if job != optical:
                    self.assertEqual(job, plain)  # no duty moves from one employer to the other
            self.assertIn("Target Optical — 2021 – 2022", self.documents(body)[1])

        for order in ("as saved", "reversed"):
            if order == "reversed":
                with self.Session() as s:
                    s.query(Experience).filter_by(id=shorter).update({"created_at": datetime(2040, 1, 1)})
                    s.commit()
            for drafted in ("Target Optical — 2018 – 2019", "Target Optical — 1999 – 2000", "Target Optical"):
                written = draft(role("Records Clerk", drafted, "Filed customer prescriptions."), summary="Records clerk.", skills=())
                with self.subTest(order=order, drafted=drafted):
                    self.every_path(written, check)

    def test_a_second_entry_with_the_other_jobs_dates_joins_its_own_employer(self):
        self.saved_role(organization="Target", start="2018", end="2019", description="Filed customer returns.")
        self.saved_role(organization="Target Optical", start="2021", end="2022", description="Filed customer prescriptions.\nOrdered lenses.")
        written = draft(role("Records Clerk", "Target Optical — 2021 – 2022", "Filed customer prescriptions."),
                        role("Records Clerk", "Target Optical — 2018 – 2019", "Ordered lenses."), summary="Records clerk.", skills=())
        for path in PATHS[1:]:
            with self.subTest(path=path):
                self.assertEqual(self.jobs(self.build(path, written)),
                                 [("Records Clerk", "Target Optical — 2021 – 2022", ["Filed customer prescriptions.", "Ordered lenses."])])

    def test_a_location_that_completes_a_longer_employer_name_does_not_move_the_job(self):
        self.saved_role(organization="Example Archive", location="North", start="2018", end="2019", description="Filed intake cards.")
        self.saved_role(organization="Example Archive North", start="2021", end="2022", description=CLERK)
        here = ("Records Clerk", "Example Archive, North — 2018 – 2019", ["Filed intake cards."])

        def check(body):
            jobs = self.jobs(body)
            self.assertIn(here, jobs)
            self.assertNotIn("Filed intake cards.", [b for job in jobs if job != here for b in job[2]])

        for drafted in ("Example Archive, North — 2018 – 2019", "Example Archive, North Region — 2018 – 2019"):
            written = draft(role("Records Clerk", drafted, "Filed intake cards."), summary="Records clerk.", skills=())
            with self.subTest(drafted=drafted):
                self.every_path(written, check)

    def test_an_employer_named_in_another_jobs_location_does_not_take_that_job(self):
        north = self.saved_role(organization="North", description=CLERK)
        self.saved_role(location="North", description=CLERK)  # Example Archive, in North
        here = ("Records Clerk", "Example Archive, North — Apr 2021 – Sep 2022", [CLERK])
        written = draft(role("Records Clerk", here[1], CLERK), summary="Records clerk.", skills=())
        for order in ("as saved", "reversed"):
            if order == "reversed":
                with self.Session() as s:
                    s.query(Experience).filter_by(id=north).update({"created_at": datetime(2040, 1, 1)})
                    s.commit()
            for path in PATHS[1:]:
                with self.subTest(order=order, path=path):
                    self.assertEqual(self.jobs(self.build(path, written)), [here])

    def test_the_words_before_the_comma_name_the_employer_when_the_line_is_not_exactly_as_saved(self):
        shorter = self.saved_role(organization="Target", location="Optical District", start="2021", end="2022", description="Filed customer returns.")
        self.saved_role(organization="Target Optical", location="Optical District", start="2021", end="2022", description="Filed customer prescriptions.")
        there = ("Records Clerk", "Target Optical, Optical District — 2021 – 2022", ["Filed customer prescriptions."])
        written = draft(role("Records Clerk", "Target Optical Inc., Optical District — 2021 – 2022", "Filed customer prescriptions."),
                        summary="Records clerk.", skills=())
        for order in ("as saved", "reversed"):
            if order == "reversed":
                with self.Session() as s:
                    s.query(Experience).filter_by(id=shorter).update({"created_at": datetime(2040, 1, 1)})
                    s.commit()
            for path in PATHS[1:]:
                with self.subTest(order=order, path=path):
                    self.assertEqual(self.jobs(self.build(path, written)), [there])

    def test_the_shorter_employer_is_still_found_when_only_it_is_named(self):
        self.saved_role(organization="Target", start="2018", end="2019", description="Filed customer returns.")
        self.saved_role(organization="Target Optical", start="2021", end="2022", description="Filed customer prescriptions.")
        written = draft(role("Records Clerk", "Target — 2021 – 2022", "Filed customer returns."), summary="Records clerk.", skills=())
        for path in PATHS[1:]:
            with self.subTest(path=path):
                self.assertEqual(self.jobs(self.build(path, written)), [("Records Clerk", "Target — 2018 – 2019", ["Filed customer returns."])])

    def test_a_second_entry_for_one_job_leaves_no_bigger_title_in_the_headline_or_summary(self):
        self.saved_role(title="Assistant to the Manager", description=CLERK + "\n" + LIBRARY)
        exact = role("Assistant to the Manager", SAVED_ROLE["subtitle"], CLERK)
        bigger = role("Assistant Manager", SAVED_ROLE["subtitle"], LIBRARY)

        def check(body):
            (title, line, bullets), = self.jobs(body)
            self.assertEqual((title, line, sorted(bullets)), ("Assistant to the Manager", SAVED_ROLE["subtitle"], sorted([CLERK, LIBRARY])))
            self.assertEqual((body["resume_data"]["headline"], body["resume_data"]["summary"]), ("Records", CLERK))
            for text in self.documents(body):
                self.assertNotIn("Assistant Manager", text)
            self.assertIn("now reads: Assistant to the Manager", self.told(body))

        for first, second in ((exact, bigger), (bigger, exact)):
            written = draft(first, second, headline="Assistant Manager | Records", summary=f"Assistant Manager for the archive. {CLERK}", skills=())
            with self.subTest(first=first["title"]):
                self.every_path(written, check)

    def test_a_title_the_member_held_elsewhere_stays_when_a_split_entry_uses_it(self):
        self.saved_role(title="Assistant to the Manager")
        self.saved_role(title="Assistant Manager", organization="City Library", start="2019", end="2020", description=LIBRARY)
        written = draft(role("Assistant to the Manager", SAVED_ROLE["subtitle"], CLERK), role("Assistant Manager", SAVED_ROLE["subtitle"], CLERK),
                        role("Assistant Manager", "City Library — 2019 – 2020", LIBRARY), headline="Assistant Manager", summary=CLERK, skills=())

        def check(body):
            self.assertEqual([j[0] for j in self.jobs(body)], ["Assistant to the Manager", "Assistant Manager"])
            self.assertEqual(body["resume_data"]["headline"], "Assistant Manager")

        self.every_path(written, check)

    def test_two_stints_with_one_title_keep_their_own_dates(self):
        self.saved_role(start="2018", end="2019", description="Filed intake cards.")
        self.saved_role(start="2021", end="2022", description=CLERK)
        written = draft(role("Records Clerk", "Example Archive — 2021 – 2022", CLERK), role("Records Clerk", "Example Archive — 2018 – 2019", "Filed intake cards."),
                        summary="Records clerk.")
        def check(body):
            self.assertEqual(self.jobs(body), [("Records Clerk", "Example Archive — 2021 – 2022", [CLERK]),
                                               ("Records Clerk", "Example Archive — 2018 – 2019", ["Filed intake cards."])])

        self.every_path(written, check)


class Dates(Builds):
    def test_widened_dates_print_as_saved(self):
        self.saved_role()
        written = draft(role("Records Clerk", "Example Archive — Jan 2018 – Dec 2025", CLERK))
        def check(body):
            for text in self.documents(body):
                self.assertIn("Example Archive — Apr 2021 – Sep 2022", text)
                self.assertNotIn("2018", text)
                self.assertNotIn("2025", text)
            self.assertIn("now reads: Records Clerk — Example Archive — Apr 2021 – Sep 2022", self.told(body))

        self.every_path(written, check)

    def test_the_same_dates_written_another_way_are_left_alone(self):
        self.saved_role()
        written = draft(role("Records Clerk", "Example Archive — 04/21 – 09/22", CLERK))
        def check(body):
            self.assertIn("Example Archive — Apr 2021 – Sep 2022", self.documents(body)[0])
            self.assertNotIn("now reads", self.told(body))

        self.every_path(written, check)

    def test_a_missing_end_date_is_not_filled_in_and_the_member_is_told(self):
        self.saved_role(end="")
        written = draft(role("Records Clerk", "Example Archive — Apr 2021 – Present", CLERK))
        def check(body):
            for text in self.documents(body):
                self.assertIn("Example Archive — Apr 2021\n", text)
                self.assertNotIn("Present", text)
            self.assertIn("no end date is saved", self.told(body))

        self.every_path(written, check)

    def test_a_whole_range_typed_as_the_start_date_is_not_reported_as_missing_an_end(self):
        self.saved_role(start="2019 - 2021", end="")
        written = draft(role("Records Clerk", "Example Archive — 2019 – 2021", CLERK))
        def check(body):
            self.assertIn("Example Archive — 2019 – 2021", self.documents(body)[0])
            self.assertNotIn("end date", self.told(body))

        self.every_path(written, check)

    def test_a_saved_present_end_date_stays(self):
        self.saved_role(end="Present")
        written = draft(role("Records Clerk", "Example Archive — Apr 2021 – Present", CLERK))
        def check(body):
            self.assertIn("Example Archive — Apr 2021 – Present", self.documents(body)[0])
            self.assertNotIn("end date", self.told(body))

        self.every_path(written, check)

    def test_a_saved_location_is_kept_when_the_line_is_rebuilt(self):
        self.saved_role(location="Riverton, OH")
        written = draft(role("Records Clerk", "Example Archive, Springfield, IL — Apr 2021 – Sep 2022", CLERK))
        def check(body):
            self.assertEqual(self.jobs(body)[0][1], "Example Archive, Riverton, OH — Apr 2021 – Sep 2022")

        self.every_path(written, check)


class Duties(Builds):
    def test_an_invented_duty_gives_way_to_the_saved_description(self):
        role_id = self.saved_role(description=LIBRARY)
        self.saved_skill("Record keeping", role_id)
        written = draft(role("Records Clerk", SAVED_ROLE["subtitle"], "Managed procurement."), summary="Records clerk.")
        def check(body):
            self.assertEqual(self.jobs(body)[0][2], [LIBRARY])
            for text in self.documents(body):
                self.assertNotIn("procurement", text)
                self.assertIn(LIBRARY, text)

        self.every_path(written, check)

    def test_the_internal_skill_label_is_never_printed_as_a_duty(self):
        role_id = self.saved_role(description=LIBRARY)
        self.saved_skill("Record keeping", role_id)
        written = draft(role("Records Clerk", SAVED_ROLE["subtitle"], "Skill: Record keeping"), summary="Records clerk.", skills=("Skill: Record keeping",))
        def check(body):
            self.assertEqual(self.jobs(body)[0][2], [LIBRARY])
            for text in self.documents(body):
                self.assertNotIn("Skill:", text)
                self.assertIn("Record keeping", text)  # still a normal skill

        self.every_path(written, check)

    def test_a_split_paraphrase_falls_back_to_the_saved_description_not_the_label(self):
        role_id = self.saved_role(description=LIBRARY)
        self.saved_skill("Record keeping", role_id)
        written = draft(role("Records Clerk", SAVED_ROLE["subtitle"], "Maintained record keeping accuracy across procurement.", "Organised shelves efficiently."),
                        summary="Records clerk.")
        def check(body):
            self.assertEqual(self.jobs(body)[0][2], [LIBRARY])
            self.assertNotIn("Skill:", self.documents(body)[0])

        self.every_path(written, check)

    def test_a_saved_line_is_not_lost_when_another_line_of_the_role_is_left_out(self):
        self.saved_role(description=CLERK + "\n" + LIBRARY)
        written = draft(role("Records Clerk", SAVED_ROLE["subtitle"], CLERK, "Negotiated vendor contracts and budgets."), summary="Records clerk.")
        def check(body):
            self.assertEqual(self.jobs(body)[0][2], [CLERK, LIBRARY])

        self.every_path(written, check)

    def test_an_upgraded_verb_is_put_back_on_the_general_resume(self):
        self.saved_role(description="Assisted with file testing.")
        body = self.build("general", draft(role("Records Clerk", SAVED_ROLE["subtitle"], "Managed file testing."), summary="Records clerk."))
        self.assertEqual(self.jobs(body)[0][2], ["Assisted with file testing."])

    def test_an_invented_figure_is_left_out_of_the_general_resume(self):
        self.saved_role()
        body = self.build("general", draft(SAVED_ROLE, summary="Records clerk who catalogued incoming folders. Supervised 12 people."))
        self.assertEqual(body["resume_data"]["summary"], "Records clerk who catalogued incoming folders.")

    def test_a_truthful_draft_is_left_as_written_on_every_path(self):
        self.saved_skill("Record keeping", self.saved_role())
        written = draft(SAVED_ROLE)
        def check(body):
            self.assertEqual(self.jobs(body), [("Records Clerk", SAVED_ROLE["subtitle"], [CLERK])])
            self.assertEqual((body["resume_data"]["headline"], body["resume_data"]["summary"]), (written["headline"], written["summary"]))
            self.assertEqual(self.told(body).strip(), "")

        self.every_path(written, check)


class Answers(Builds):
    NO_INSPECTIONS = [{"question": "Did you conduct equipment inspections?", "type": "yes_no", "answer": "no", "category": "Equipment inspections"},
                      {"question": "Have you done any welding?", "type": "yes_no", "answer": "skip", "category": "Welding"}]

    def test_filing_inspection_forms_is_not_conducting_inspections(self):
        self.saved_role()
        written = draft(role("Records Clerk", SAVED_ROLE["subtitle"], CLERK, "Filed equipment inspection forms."))
        def check(body):
            self.assertEqual(body["answer_conflicts"], [])
            for text in self.documents(body):
                self.assertIn("Filed equipment inspection forms.", text)
                self.assertNotIn("Conducted", text)
                self.assertNotIn("weld", text.lower())

        self.every_path(written, check, paths=PATHS[1:], facts=["Filed equipment inspection forms"], qa=self.NO_INSPECTIONS)

    def test_a_true_conflict_is_held_and_named_to_the_member(self):
        self.saved_role()
        written = draft(role("Records Clerk", SAVED_ROLE["subtitle"], CLERK, "Conducted equipment inspections."))
        def check(body):
            kept = body["resume_data"]["truth_review"]["answer_conflicts"]  # both answers stay for review, with the saved version
            self.assertEqual([(c["fact"], c["denied_question"]) for c in kept], [("Conducted equipment inspections", "Did you conduct equipment inspections?")])
            told = self.told(body)
            self.assertIn("Conducted equipment inspections | held until you clarify it", told)
            self.assertIn("Did you conduct equipment inspections?", told)
            for text in self.documents(body):
                self.assertNotIn("inspect", text.lower())  # neither the claim nor the private question reaches the document

        self.every_path(written, check, paths=PATHS[1:], facts=["Conducted equipment inspections"], qa=self.NO_INSPECTIONS)

    def test_the_general_resume_keeps_a_saved_fact_about_filing_the_forms(self):
        self.saved_role(description=CLERK + "\nFiled equipment inspection forms.")
        body = self.build("general", draft(role("Records Clerk", SAVED_ROLE["subtitle"], CLERK, "Filed equipment inspection forms.")))
        self.assertIn("Filed equipment inspection forms.", self.documents(body)[1])


class PaperworkIsNotTheWork(unittest.TestCase):
    """Handling forms about an activity is not a claim of doing the activity. Anything less clear stays a conflict."""
    DENIAL = [{"question": "Did you conduct equipment inspections?", "category": "Equipment inspections"}]

    def conflicted(self, fact, denial=DENIAL):
        return bool(rq.find_conflicts(denial, [{"bullet_text": fact}]))

    def test_handling_the_paperwork_is_not_a_conflict(self):
        for fact in ("Filed equipment inspection forms", "Sorted and filed the equipment inspection reports", "Scanned equipment inspection records"):
            with self.subTest(fact=fact):
                self.assertFalse(self.conflicted(fact))
        self.assertFalse(self.conflicted("Routed forklift inspection forms to the filing desk",
                                         [{"question": "Did you perform forklift inspections?", "category": "Forklift inspections"}]))

    def test_doing_the_work_or_anything_unclear_stays_a_conflict(self):
        for fact in ("Conducted equipment inspections", "Completed equipment inspection forms", "Filed forms after conducting equipment inspections",
                     "Filed equipment inspection forms and ran equipment inspections", "Managed the equipment inspection files"):
            with self.subTest(fact=fact):
                self.assertTrue(self.conflicted(fact))

    def test_a_no_about_the_paperwork_itself_is_still_a_conflict(self):
        self.assertTrue(self.conflicted("Filed inspection forms", [{"question": "Have you handled inspection forms?", "category": "Inspection forms"}]))


class Qualifications(Builds):
    def test_a_licence_sent_under_another_heading_is_never_printed(self):
        self.saved_role()
        res = self.call("POST", "/certifications", self.a, json={"name": "Archive Handling"})
        self.assertEqual(res.status_code, 200, res.text)
        written = draft(SAVED_ROLE, additional_sections=[{"heading": "Professional qualifications", "items": ["Master Welding License", "Archive Handling"]}])
        written["certifications"] = ["Master Welding License"]
        def check(body):
            for text in self.documents(body):
                self.assertNotIn("Welding", text)
                self.assertNotIn("Professional qualifications", text)
                self.assertIn("Archive Handling", text)  # a saved certification the writer put under the wrong heading is not lost

        self.every_path(written, check)


if __name__ == "__main__":
    unittest.main()
