"""Roles that need confirmation (Career Profile 3/6, #406 for #400 item 4).

A role can be saved as incomplete or disputed with its title or organization still blank. Nothing is filled in for the member.
While it is flagged, it is kept out of AI context, the résumé-building inputs, the resume suggestions, the saved term plans'
inputs, the readable Word copy, and the skills tied to it. The owner-only data backup keeps it, with its flag. Resolving a role
needs a title and an organization. Synthetic fixtures only. Same real-token harness as the ownership suite.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import io
import unittest

from docx import Document
from sqlalchemy import text

from career import routes as career_routes
from models import CareerProfile
from tests.test_ownership import SUB_A, OwnershipTestCase

DRAFT = {
    "title": "",
    "organization": "",
    "start_date": "Spring 2019 (month not known)",
    "end_date": "",
    "description": "Synthetic draft bullet about volunteer tutoring.",
    "needs_confirmation": True,
    "confirmation_reason": "incomplete",
}
CONFIRMED = {
    "title": "Program Coordinator",
    "organization": "Example Nonprofit",
    "location": "Springfield",
    "start_date": "01/20",
    "end_date": "Present",
    "description": "Ran synthetic workshops for job seekers.",
    "needs_confirmation": False,
}


class RoleConfirmation(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        self.onboard(self.a)

    # helpers
    def create(self, body, who=None):
        return self.call("POST", "/experiences", who or self.a, json=body)

    def update(self, role_id, body, who=None):
        return self.call("PUT", f"/experiences/{role_id}", who or self.a, json=body)

    def roles(self, who=None):
        return self.call("GET", "/experiences", who or self.a).json()

    def ai_text(self, sub=SUB_A):
        pid = self.profile_id_for(sub)
        with self.Session() as s:
            return career_routes._build_profile_text(s, s.get(CareerProfile, pid))

    def fingerprint(self, sub=SUB_A):
        pid = self.profile_id_for(sub)
        with self.Session() as s:
            return career_routes._plan_fingerprint(s, s.get(CareerProfile, pid), "Synthetic posting for a program role, long enough to be a real posting.")

    # the state itself
    def test_a_confirmed_role_is_saved_and_reads_back_unflagged(self):
        res = self.create(CONFIRMED)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertFalse(res.json()["needs_confirmation"])
        self.assertIsNone(res.json()["confirmation_reason"])
        self.assertEqual(res.json()["title"], "Program Coordinator")

    def test_an_unflagged_role_still_needs_a_title_and_organization(self):
        res = self.create({**DRAFT, "needs_confirmation": False, "confirmation_reason": None})
        self.assertEqual(res.status_code, 400, res.text)
        self.assertEqual(res.json()["detail"], "Title and organization are both required.")
        self.assertEqual(self.roles(), [])

    def test_a_draft_keeps_blank_fields_blank_and_never_invents_a_title_or_date(self):
        res = self.create(DRAFT)
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertEqual((body["title"], body["organization"]), ("", ""))
        self.assertTrue(body["needs_confirmation"])
        self.assertEqual(body["confirmation_reason"], "incomplete")
        self.assertEqual(body["start_date"], "Spring 2019 (month not known)")  # kept as typed, not parsed or completed
        self.assertIsNone(body["end_date"])

    def test_flagging_needs_a_reason_from_the_list(self):
        res = self.create({**DRAFT, "confirmation_reason": None})
        self.assertEqual(res.status_code, 400, res.text)
        self.assertIn("Choose why", res.json()["detail"])
        res = self.create({**DRAFT, "confirmation_reason": "guessed"})
        self.assertEqual(res.status_code, 422, res.text)
        self.assertEqual(self.roles(), [])

    def test_mixed_confirmed_and_draft_roles_are_listed_with_their_own_state(self):
        self.create(CONFIRMED)
        self.create(DRAFT)
        by_flag = {r["needs_confirmation"]: r for r in self.roles()}
        self.assertEqual(by_flag[False]["title"], "Program Coordinator")
        self.assertEqual(by_flag[True]["title"], "")

    def test_date_uncertainty_is_recorded_as_typed_without_guessing(self):
        res = self.create({**DRAFT, "start_date": "2018?", "end_date": "around 2020", "confirmation_reason": "dates_uncertain"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual((res.json()["start_date"], res.json()["end_date"]), ("2018?", "around 2020"))
        self.assertEqual(res.json()["confirmation_reason"], "dates_uncertain")

    def test_reflagging_and_resolution(self):
        role_id = self.create(CONFIRMED).json()["id"]
        # flag it as disputed, leave the title blank: allowed
        res = self.update(role_id, {**CONFIRMED, "title": "", "needs_confirmation": True, "confirmation_reason": "disputed"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual((res.json()["needs_confirmation"], res.json()["confirmation_reason"]), (True, "disputed"))
        # resolving with the title still blank is refused and nothing changes
        res = self.update(role_id, {**CONFIRMED, "title": "", "needs_confirmation": False})
        self.assertEqual(res.status_code, 400, res.text)
        self.assertEqual(self.roles()[0]["needs_confirmation"], True)
        # resolving with a title and organization clears the flag and the reason
        res = self.update(role_id, {**CONFIRMED, "title": "Program Lead", "needs_confirmation": False})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual((res.json()["needs_confirmation"], res.json()["confirmation_reason"]), (False, None))
        # reflagging later is allowed again, with a new reason
        res = self.update(role_id, {**CONFIRMED, "needs_confirmation": True, "confirmation_reason": "dates_uncertain"})
        self.assertEqual((res.json()["needs_confirmation"], res.json()["confirmation_reason"]), (True, "dates_uncertain"))

    def test_a_draft_can_be_edited_and_deleted_by_its_owner(self):
        role_id = self.create(DRAFT).json()["id"]
        res = self.update(role_id, {**DRAFT, "description": "Edited synthetic bullet."})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["description"], "Edited synthetic bullet.")
        self.assertEqual(self.call("DELETE", f"/experiences/{role_id}", self.a).status_code, 200)
        self.assertEqual(self.roles(), [])

    # two accounts
    def test_another_account_cannot_see_edit_or_delete_a_draft(self):
        self.onboard(self.b)
        role_id = self.create(DRAFT).json()["id"]
        self.assertEqual(self.roles(self.b), [])
        self.assertEqual(self.update(role_id, {**CONFIRMED}, who=self.b).status_code, 404)
        self.assertEqual(self.call("DELETE", f"/experiences/{role_id}", self.b).status_code, 404)
        self.assertTrue(self.roles()[0]["needs_confirmation"])

    # AI context and the output paths
    def add_skill(self, name, experience_id=None):
        body = {"name": name}
        if experience_id is not None:
            body["experience_id"] = experience_id
        res = self.call("POST", "/skills", self.a, json=body)
        self.assertEqual(res.status_code, 200, res.text)

    def test_drafts_and_the_skills_tied_to_them_stay_out_of_the_ai_context(self):
        self.create(CONFIRMED)
        draft_id = self.create(DRAFT).json()["id"]
        self.add_skill("Confirmed Skill")
        self.add_skill("Draft Skill", experience_id=draft_id)
        text_for_ai = self.ai_text()
        self.assertIn("Program Coordinator", text_for_ai)
        self.assertIn("Ran synthetic workshops", text_for_ai)
        self.assertIn("Confirmed Skill", text_for_ai)
        self.assertNotIn("volunteer tutoring", text_for_ai)
        self.assertNotIn("Draft Skill", text_for_ai)

    def test_drafts_are_not_offered_as_sources_for_a_general_resume(self):
        self.create(CONFIRMED)
        self.create(DRAFT)
        with self.Session() as s:
            sources = career_routes._bullet_sources(s, s.get(CareerProfile, self.profile_id_for(SUB_A)))
        self.assertEqual([r["title"] for r in sources], ["Program Coordinator"])

    def test_resolving_a_draft_puts_it_back_into_the_ai_context(self):
        role_id = self.create(DRAFT).json()["id"]
        self.assertNotIn("volunteer tutoring", self.ai_text())
        self.update(role_id, {**DRAFT, "title": "Tutor", "organization": "Library", "needs_confirmation": False, "confirmation_reason": None})
        self.assertIn("volunteer tutoring", self.ai_text())

    def test_a_saved_term_plan_is_stale_once_a_role_is_flagged(self):
        role_id = self.create(CONFIRMED).json()["id"]
        before = self.fingerprint()
        self.update(role_id, {**CONFIRMED, "needs_confirmation": True, "confirmation_reason": "disputed"})
        self.assertNotEqual(before, self.fingerprint())

    def test_the_owner_backup_keeps_drafts_with_their_flag(self):
        self.create(CONFIRMED)
        self.create(DRAFT)
        export = self.call("GET", "/export", self.a)
        self.assertEqual(export.status_code, 200, export.text)
        roles = {r["needs_confirmation"]: r for r in export.json()["experiences"]}
        self.assertEqual(roles[True]["confirmation_reason"], "incomplete")
        self.assertEqual(roles[True]["description"], DRAFT["description"])
        self.assertIsNone(roles[False]["confirmation_reason"])

    def test_the_readable_copy_leaves_out_drafts_and_the_skills_tied_to_them(self):
        self.create(CONFIRMED)
        draft_id = self.create(DRAFT).json()["id"]
        self.add_skill("Confirmed Skill")
        self.add_skill("Draft Skill", experience_id=draft_id)
        res = self.call("GET", "/export/readable", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        doc = Document(io.BytesIO(res.content))
        body = "\n".join([p.text for p in doc.paragraphs] + [c.text for t in doc.tables for row in t.rows for c in row.cells])
        self.assertIn("Program Coordinator", body)
        self.assertIn("Confirmed Skill", body)
        self.assertNotIn("volunteer tutoring", body)
        self.assertNotIn("Draft Skill", body)

    def test_linkedin_skill_compare_does_not_count_skills_tied_to_a_draft(self):
        draft_id = self.create(DRAFT).json()["id"]
        self.add_skill("Draft Skill", experience_id=draft_id)
        self.add_skill("Confirmed Skill")
        review = {"skills": {"clearly_demonstrated": ["Draft Skill"]}}
        res = self.call("POST", "/linkedin-skill-compare", self.a, json={"review": review})
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        # The draft-tied skill is not treated as already in the profile, so it is never offered as a "saved" skill to put on LinkedIn.
        self.assertIn("Draft Skill", body["on_review_not_in_profile"])
        self.assertNotIn("Draft Skill", body["in_profile_not_on_linkedin"])
        self.assertIn("Confirmed Skill", body["in_profile_not_on_linkedin"])


class BeforeMigration0017(OwnershipTestCase):
    """Production stays on the old schema until `alembic upgrade head` is run. Roles must keep working there."""

    def setUp(self):
        super().setUp()
        self.onboard(self.a)
        with self.Session() as s:
            s.execute(text("ALTER TABLE experiences DROP COLUMN needs_confirmation"))
            s.execute(text("ALTER TABLE experiences DROP COLUMN confirmation_reason"))
            s.commit()

    def test_roles_still_load_and_save_unflagged(self):
        res = self.call("GET", "/experiences", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), [])
        created = self.call("POST", "/experiences", self.a, json=CONFIRMED)
        self.assertEqual(created.status_code, 200, created.text)
        self.assertFalse(created.json()["needs_confirmation"])
        self.assertEqual(self.call("GET", "/experiences", self.a).json()[0]["title"], "Program Coordinator")

    def test_flagging_a_role_says_plainly_that_the_upgrade_is_missing(self):
        res = self.call("POST", "/experiences", self.a, json=DRAFT)
        self.assertEqual(res.status_code, 503, res.text)
        self.assertIn("until the database upgrade is applied", res.json()["detail"])
        self.assertNotIn("migration", res.json()["detail"])

    def test_the_backup_and_the_readable_copy_still_work(self):
        self.call("POST", "/experiences", self.a, json=CONFIRMED)
        self.assertEqual(self.call("GET", "/export", self.a).status_code, 200)
        self.assertEqual(self.call("GET", "/export/readable", self.a).status_code, 200)
        with self.Session() as s:
            self.assertEqual(career_routes._flagged_role_ids(s, s.get(CareerProfile, self.profile_id_for(SUB_A))), set())


if __name__ == "__main__":
    unittest.main()
