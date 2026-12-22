"""Volunteer service records (migration 0018, #400 item 5a): a separate, optional section for unpaid work.

Covers: save/list/edit/delete; never converted into a paid role; transferable skills must quote saved wording; two accounts
cannot see or change each other's records; a refused or lost sign-in saves nothing; export includes only the member's own
records; account deletion erases them; the LinkedIn draft text includes a record only when the member switched it on and
labels it as unpaid service; a database without migration 0018 says so plainly; the migration adds and removes only its
own table on a disposable SQLite database. Synthetic fixtures only.

Run from the backend folder:  python -m unittest tests.test_volunteer_services -v
"""
import importlib.util
import json
import pathlib
import unittest

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.pool import StaticPool

from career.routes import _build_profile_text
from models import CareerProfile, Experience, VolunteerService
from tests.test_ownership import OwnershipTestCase

MIGRATION_PATH = pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0018_add_volunteer_services.py"


def record(**overrides):
    body = {
        "organization": "Riverside Food Pantry",
        "role": "Shift volunteer",
        "start_date": "03/22",
        "end_date": "09/23",
        "duties": "Sorted and packed donated food for weekly distribution.\nGreeted families at the check-in table.",
        "achievements": "Trained four new volunteers on the intake process.",
        "transferable_skills": [{"skill": "Training others", "evidence": "Trained four new volunteers"}],
        "include_in_linkedin": False,
    }
    body.update(overrides)
    return body


class VolunteerServices(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        self.onboard(self.a)

    def create(self, body=None, who=None):
        return self.call("POST", "/volunteer-services", who or self.a, json=body or record())

    def listing(self, who=None):
        return self.call("GET", "/volunteer-services", who or self.a)

    def test_nothing_saved_is_an_empty_list(self):
        res = self.listing()
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), [])

    def test_a_saved_record_comes_back_as_volunteer_service_and_is_off_for_linkedin_by_default(self):
        res = self.create()
        self.assertEqual(res.status_code, 200, res.text)
        saved = res.json()
        self.assertEqual(saved["organization"], "Riverside Food Pantry")
        self.assertEqual(saved["role"], "Shift volunteer")
        self.assertEqual(saved["transferable_skills"], [{"skill": "Training others", "evidence": "Trained four new volunteers"}])
        self.assertFalse(saved["include_in_linkedin"])
        self.assertEqual([r["id"] for r in self.listing().json()], [saved["id"]])

    def test_editing_replaces_the_record_and_it_never_becomes_a_paid_role(self):
        made = self.create().json()
        res = self.call("PUT", f"/volunteer-services/{made['id']}", self.a, json=record(role="Shift lead", include_in_linkedin=True))
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["role"], "Shift lead")
        self.assertTrue(res.json()["include_in_linkedin"])
        self.assertEqual(self.listing().json()[0]["role"], "Shift lead")
        roles = self.call("GET", "/experiences", self.a)
        self.assertEqual(roles.status_code, 200, roles.text)
        self.assertEqual(roles.json(), [], "volunteer service is not added to paid roles")
        with self.Session() as s:
            self.assertEqual(s.query(Experience).count(), 0)

    def test_deleting_removes_only_that_record(self):
        keep = self.create(record(organization="Library Reading Program", role="Tutor", duties=None, achievements=None, transferable_skills=[])).json()
        gone = self.create().json()
        res = self.call("DELETE", f"/volunteer-services/{gone['id']}", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual([r["id"] for r in self.listing().json()], [keep["id"]])

    def test_organization_and_role_are_required(self):
        for body in (record(organization="   "), record(role="")):
            res = self.create(body)
            self.assertEqual(res.status_code, 400, res.text)
            self.assertIn("An organization and a role are needed", res.json()["detail"])
        self.assertEqual(self.listing().json(), [])

    def test_a_transferable_skill_must_quote_wording_from_the_record(self):
        res = self.create(record(transferable_skills=[{"skill": "Logistics", "evidence": "Managed the warehouse"}]))
        self.assertEqual(res.status_code, 400, res.text)
        self.assertIn("has to be words from this record’s duties or achievements", res.json()["detail"])
        self.assertEqual(self.listing().json(), [])

    def test_quotes_match_despite_line_breaks_and_capitals(self):
        res = self.create(record(transferable_skills=[{"skill": "Training others", "evidence": "trained   FOUR new\nvolunteers"}]))
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["transferable_skills"][0]["evidence"], "trained   FOUR new\nvolunteers")

    def test_a_skill_without_a_name_or_evidence_is_refused(self):
        for skill in ({"skill": " ", "evidence": "Trained four new volunteers"}, {"skill": "Training others", "evidence": "  "}):
            res = self.create(record(transferable_skills=[skill]))
            self.assertEqual(res.status_code, 400, (skill, res.text))
        self.assertEqual(self.listing().json(), [])

    def test_length_limits_are_enforced_by_the_server(self):
        self.assertEqual(self.create(record(role="r" * 301)).status_code, 422)
        self.assertEqual(self.create(record(duties="d" * 20_001)).status_code, 422)
        skills = [{"skill": f"Skill {i}", "evidence": "Trained four new volunteers"} for i in range(21)]
        self.assertEqual(self.create(record(transferable_skills=skills)).status_code, 422)
        self.assertEqual(self.listing().json(), [])

    def test_a_refused_or_lost_sign_in_saves_and_reads_nothing(self):
        for who in ({}, {"Authorization": "Bearer not-a-real-token"}):
            res = self.call("POST", "/volunteer-services", who, json=record())
            self.assertIn(res.status_code, (401, 403), res.text)
            res = self.call("GET", "/volunteer-services", who)
            self.assertIn(res.status_code, (401, 403), res.text)
        self.assertEqual(self.listing().json(), [])

    def test_people_cannot_read_change_or_delete_each_others_records(self):
        self.onboard(self.b)
        mine = self.create().json()
        self.assertEqual(self.listing(self.b).json(), [])
        res = self.call("PUT", f"/volunteer-services/{mine['id']}", self.b, json=record(role="Taken over"))
        self.assertEqual(res.status_code, 404, res.text)
        res = self.call("DELETE", f"/volunteer-services/{mine['id']}", self.b)
        self.assertEqual(res.status_code, 404, res.text)
        after = self.listing().json()
        self.assertEqual([(r["id"], r["role"]) for r in after], [(mine["id"], "Shift volunteer")])

    def test_the_data_backup_includes_the_members_records_and_nothing_of_anyone_else(self):
        self.onboard(self.b)
        self.create()
        self.create(record(organization="Other Member Org"), who=self.b)
        export = self.call("GET", "/export", self.a).json()
        self.assertEqual([v["organization"] for v in export["volunteer_services"]], ["Riverside Food Pantry"])
        self.assertNotIn("volunteer_services_unavailable", export)
        self.assertNotIn("Other Member Org", json.dumps(export))
        other = self.call("GET", "/export", self.b).json()
        self.assertEqual([v["organization"] for v in other["volunteer_services"]], ["Other Member Org"])

    def test_deleting_the_account_erases_the_volunteer_records(self):
        self.create()
        res = self.call("POST", "/account/delete", self.a, json={"confirm": "DELETE"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["counts"]["volunteer_services"], 1)
        with self.Session() as s:
            self.assertEqual(s.query(VolunteerService).count(), 0)

    def profile_text(self, linkedin):
        with self.Session() as s:
            profile = s.query(CareerProfile).one()
            return _build_profile_text(s, profile, linkedin=linkedin)

    def test_the_linkedin_draft_includes_only_the_records_switched_on_and_labels_them_unpaid(self):
        self.create(record(organization="Private Pantry", role="Not for LinkedIn", duties="Private duty line.", achievements=None, transferable_skills=[]))
        self.create(record(include_in_linkedin=True))
        text_for_linkedin = self.profile_text(linkedin=True)
        self.assertIn("VOLUNTEER SERVICE (unpaid; the member chose to include these for LinkedIn. Not paid employment.", text_for_linkedin)
        self.assertIn("- Shift volunteer, volunteer with Riverside Food Pantry (03/22 – 09/23)", text_for_linkedin)
        self.assertIn("  * Sorted and packed donated food for weekly distribution.", text_for_linkedin)
        self.assertIn("  * Achievement: Trained four new volunteers on the intake process.", text_for_linkedin)
        self.assertIn('  * Transferable skill: Training others (evidence: "Trained four new volunteers")', text_for_linkedin)
        self.assertNotIn("Private Pantry", text_for_linkedin)
        self.assertNotIn("Private duty line", text_for_linkedin)

    def test_the_other_ai_routes_never_see_volunteer_service(self):
        self.create(record(include_in_linkedin=True))
        self.assertNotIn("VOLUNTEER SERVICE", self.profile_text(linkedin=False))
        self.assertNotIn("Riverside Food Pantry", self.profile_text(linkedin=False))

    def test_switching_off_for_linkedin_removes_it_from_the_draft(self):
        made = self.create(record(include_in_linkedin=True)).json()
        self.assertIn("Riverside Food Pantry", self.profile_text(linkedin=True))
        self.call("PUT", f"/volunteer-services/{made['id']}", self.a, json=record(include_in_linkedin=False))
        self.assertNotIn("VOLUNTEER SERVICE", self.profile_text(linkedin=True))


class BeforeMigration0018(OwnershipTestCase):
    """Production stays on the old schema until `alembic upgrade head` is run."""

    def setUp(self):
        super().setUp()
        self.onboard(self.a)
        with self.Session() as s:
            s.execute(text("DROP TABLE volunteer_services"))
            s.commit()

    def test_listing_and_saving_say_plainly_that_the_upgrade_is_missing(self):
        res = self.call("GET", "/volunteer-services", self.a)
        self.assertEqual(res.status_code, 503, res.text)
        self.assertIn("database upgrade has not been applied", res.json()["detail"])
        res = self.call("POST", "/volunteer-services", self.a, json=record())
        self.assertEqual(res.status_code, 503, res.text)

    def test_the_data_backup_still_works_and_says_so(self):
        export = self.call("GET", "/export", self.a)
        self.assertEqual(export.status_code, 200, export.text)
        body = export.json()
        self.assertEqual(body["volunteer_services"], [])
        self.assertIn("database upgrade has not been applied", body["volunteer_services_unavailable"])

    def test_the_linkedin_text_still_builds_without_the_table(self):
        with self.Session() as s:
            profile = s.query(CareerProfile).one()
            built = _build_profile_text(s, profile, linkedin=True)
        self.assertIn("EXPERIENCE:", built)
        self.assertNotIn("VOLUNTEER SERVICE", built)

    def test_account_deletion_still_works(self):
        res = self.call("POST", "/account/delete", self.a, json={"confirm": "DELETE"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["counts"]["volunteer_services"], 0)


class Migration0018(unittest.TestCase):
    """Runs the migration's own upgrade and downgrade on a disposable in-memory SQLite database."""

    @classmethod
    def load(cls):
        spec = importlib.util.spec_from_file_location("migration_0018", MIGRATION_PATH)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_revision_chain_and_columns_match_the_model(self):
        module = self.load()
        self.assertEqual((module.revision, module.down_revision), ("0018", "0017"))
        engine = create_engine("sqlite://", poolclass=StaticPool)
        with engine.begin() as conn:
            ctx = MigrationContext.configure(conn)
            with Operations.context(ctx):
                module.upgrade()
            columns = {c["name"] for c in inspect(conn).get_columns("volunteer_services")}
        self.assertEqual(columns, {c.name for c in VolunteerService.__table__.columns})

    def test_upgrade_adds_only_its_table_and_downgrade_removes_only_it(self):
        module = self.load()
        engine = create_engine("sqlite://", poolclass=StaticPool)
        with engine.begin() as conn:
            conn.execute(text("CREATE TABLE experiences (id INTEGER PRIMARY KEY)"))
            ctx = MigrationContext.configure(conn)
            with Operations.context(ctx):
                module.upgrade()
            self.assertTrue(inspect(conn).has_table("volunteer_services"))
            self.assertTrue(inspect(conn).has_table("experiences"))
            with Operations.context(ctx):
                module.downgrade()
            self.assertFalse(inspect(conn).has_table("volunteer_services"))
            self.assertTrue(inspect(conn).has_table("experiences"), "downgrade leaves the existing tables alone")


if __name__ == "__main__":
    unittest.main()
