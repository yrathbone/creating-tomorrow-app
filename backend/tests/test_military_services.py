"""Military service records (migration 0019, #407 / #400 item 5b): an optional section, separate from paid roles and volunteer service.

Covers: save/list/edit/delete; never converted into a paid role or a volunteer record; no rank field; transferable skills must
quote saved wording; two accounts cannot see or change each other's records; a refused or lost sign-in saves nothing; export
includes only the member's own records under their own key; account deletion erases them; the LinkedIn draft includes a record
only when the member switched it on, under its own heading, and volunteer and military entries stay distinct; the other AI routes
never see it; a database without migration 0019 says so plainly; the migration adds and removes only its own table on a disposable
SQLite database. Synthetic fixtures only.

Run from the backend folder:  python -m unittest tests.test_military_services -v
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
from models import CareerProfile, Experience, MilitaryService, VolunteerService
from tests.test_ownership import OwnershipTestCase

MIGRATION_PATH = pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0019_add_military_services.py"


def record(**overrides):
    body = {
        "organization": "Example Signal Company",
        "role": "Communications specialist",
        "start_date": "06/15",
        "end_date": "06/19",
        "duties": "Maintained radio equipment for the training unit.\nBriefed new team members on equipment checks.",
        "achievements": "Cut equipment check time in half across the training unit.",
        "transferable_skills": [{"skill": "Equipment maintenance", "evidence": "Maintained radio equipment"}],
        "include_in_linkedin": False,
    }
    body.update(overrides)
    return body


def volunteer_record(**overrides):
    body = {
        "organization": "Riverside Food Pantry",
        "role": "Shift volunteer",
        "start_date": "03/22",
        "end_date": "09/23",
        "duties": "Sorted and packed donated food for weekly distribution.",
        "achievements": "Trained four new volunteers on the intake process.",
        "transferable_skills": [{"skill": "Training others", "evidence": "Trained four new volunteers"}],
        "include_in_linkedin": True,
    }
    body.update(overrides)
    return body


class MilitaryServices(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        self.onboard(self.a)

    def create(self, body=None, who=None):
        return self.call("POST", "/military-services", who or self.a, json=body or record())

    def listing(self, who=None):
        return self.call("GET", "/military-services", who or self.a)

    def test_nothing_saved_is_an_empty_list(self):
        res = self.listing()
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), [])

    def test_a_saved_record_comes_back_as_military_service_and_is_off_for_linkedin_by_default(self):
        res = self.create()
        self.assertEqual(res.status_code, 200, res.text)
        saved = res.json()
        self.assertEqual(saved["organization"], "Example Signal Company")
        self.assertEqual(saved["role"], "Communications specialist")
        self.assertEqual(saved["transferable_skills"], [{"skill": "Equipment maintenance", "evidence": "Maintained radio equipment"}])
        self.assertFalse(saved["include_in_linkedin"])
        self.assertEqual([r["id"] for r in self.listing().json()], [saved["id"]])

    def test_there_is_no_rank_field_and_a_rank_sent_by_the_browser_is_not_stored(self):
        res = self.create(record(rank="Sergeant", leadership="Led a team of twelve"))
        self.assertEqual(res.status_code, 200, res.text)
        self.assertNotIn("rank", res.json())
        self.assertNotIn("leadership", res.json())
        self.assertNotIn("Sergeant", json.dumps(self.listing().json()))

    def test_editing_replaces_the_record_and_it_never_becomes_a_paid_role(self):
        made = self.create().json()
        res = self.call("PUT", f"/military-services/{made['id']}", self.a, json=record(role="Team lead", include_in_linkedin=True))
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["role"], "Team lead")
        self.assertTrue(res.json()["include_in_linkedin"])
        self.assertEqual(self.listing().json()[0]["role"], "Team lead")
        roles = self.call("GET", "/experiences", self.a)
        self.assertEqual(roles.status_code, 200, roles.text)
        self.assertEqual(roles.json(), [], "military service is not added to paid roles")
        with self.Session() as s:
            self.assertEqual(s.query(Experience).count(), 0)

    def test_a_military_record_is_never_turned_into_a_volunteer_record_or_the_reverse(self):
        self.create(record(include_in_linkedin=True))
        self.call("POST", "/volunteer-services", self.a, json=volunteer_record(include_in_linkedin=False))
        self.assertEqual([m["organization"] for m in self.listing().json()], ["Example Signal Company"])
        volunteers = self.call("GET", "/volunteer-services", self.a).json()
        self.assertEqual([v["organization"] for v in volunteers], ["Riverside Food Pantry"])
        with self.Session() as s:
            self.assertEqual(s.query(VolunteerService).count(), 1)
            self.assertEqual(s.query(MilitaryService).count(), 1)

    def test_deleting_removes_only_that_record(self):
        keep = self.create(record(organization="Training Unit Records", role="Records clerk", duties=None, achievements=None, transferable_skills=[])).json()
        gone = self.create().json()
        res = self.call("DELETE", f"/military-services/{gone['id']}", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual([r["id"] for r in self.listing().json()], [keep["id"]])

    def test_organization_and_role_are_required(self):
        for body in (record(organization="   "), record(role="")):
            res = self.create(body)
            self.assertEqual(res.status_code, 400, res.text)
            self.assertIn("An organization and a role are needed for a military service record", res.json()["detail"])
        self.assertEqual(self.listing().json(), [])

    def test_a_transferable_skill_must_quote_wording_from_the_record(self):
        res = self.create(record(transferable_skills=[{"skill": "Logistics", "evidence": "Managed the warehouse"}]))
        self.assertEqual(res.status_code, 400, res.text)
        self.assertIn("has to be words from this record’s duties or achievements", res.json()["detail"])
        self.assertEqual(self.listing().json(), [])

    def test_quotes_match_despite_line_breaks_and_capitals(self):
        res = self.create(record(transferable_skills=[{"skill": "Equipment maintenance", "evidence": "maintained   RADIO\nequipment"}]))
        self.assertEqual(res.status_code, 200, res.text)

    def test_a_skill_without_a_name_or_evidence_is_refused(self):
        for skill in ({"skill": " ", "evidence": "Maintained radio equipment"}, {"skill": "Equipment maintenance", "evidence": "  "}):
            res = self.create(record(transferable_skills=[skill]))
            self.assertEqual(res.status_code, 400, (skill, res.text))
        self.assertEqual(self.listing().json(), [])

    def test_length_limits_are_enforced_by_the_server(self):
        self.assertEqual(self.create(record(role="r" * 301)).status_code, 422)
        self.assertEqual(self.create(record(duties="d" * 20_001)).status_code, 422)
        skills = [{"skill": f"Skill {i}", "evidence": "Maintained radio equipment"} for i in range(21)]
        self.assertEqual(self.create(record(transferable_skills=skills)).status_code, 422)
        self.assertEqual(self.listing().json(), [])

    def test_a_refused_or_lost_sign_in_saves_and_reads_nothing(self):
        for who in ({}, {"Authorization": "Bearer not-a-real-token"}):
            res = self.call("POST", "/military-services", who, json=record())
            self.assertIn(res.status_code, (401, 403), res.text)
            res = self.call("GET", "/military-services", who)
            self.assertIn(res.status_code, (401, 403), res.text)
        self.assertEqual(self.listing().json(), [])

    def test_people_cannot_read_change_or_delete_each_others_records(self):
        self.onboard(self.b)
        mine = self.create().json()
        self.assertEqual(self.listing(self.b).json(), [])
        res = self.call("PUT", f"/military-services/{mine['id']}", self.b, json=record(role="Taken over"))
        self.assertEqual(res.status_code, 404, res.text)
        res = self.call("DELETE", f"/military-services/{mine['id']}", self.b)
        self.assertEqual(res.status_code, 404, res.text)
        after = self.listing().json()
        self.assertEqual([(r["id"], r["role"]) for r in after], [(mine["id"], "Communications specialist")])

    def test_the_data_backup_includes_the_members_records_under_their_own_key_and_nothing_of_anyone_else(self):
        self.onboard(self.b)
        self.create()
        self.create(record(organization="Other Member Unit"), who=self.b)
        export = self.call("GET", "/export", self.a).json()
        self.assertEqual([m["organization"] for m in export["military_services"]], ["Example Signal Company"])
        self.assertNotIn("military_services_unavailable", export)
        self.assertNotIn("Other Member Unit", json.dumps(export))
        self.assertEqual(export["experiences"], [])
        self.assertEqual(export["volunteer_services"], [], "military records are not exported as volunteer service")
        other = self.call("GET", "/export", self.b).json()
        self.assertEqual([m["organization"] for m in other["military_services"]], ["Other Member Unit"])

    def test_deleting_the_account_erases_the_military_records(self):
        self.create()
        res = self.call("POST", "/account/delete", self.a, json={"confirm": "DELETE"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["counts"]["military_services"], 1)
        with self.Session() as s:
            self.assertEqual(s.query(MilitaryService).count(), 0)

    def profile_text(self, linkedin):
        with self.Session() as s:
            profile = s.query(CareerProfile).one()
            return _build_profile_text(s, profile, linkedin=linkedin)

    def test_the_linkedin_draft_includes_only_the_records_switched_on_under_its_own_heading(self):
        self.create(record(organization="Private Unit Name", role="Not for LinkedIn", duties="Private duty line.", achievements=None, transferable_skills=[]))
        self.create(record(include_in_linkedin=True))
        text_for_linkedin = self.profile_text(linkedin=True)
        self.assertIn("MILITARY SERVICE (optional; the member chose to include these for LinkedIn.", text_for_linkedin)
        self.assertIn("Do not add a rank, leadership, qualification or date that is not written here.", text_for_linkedin)
        self.assertIn("- Communications specialist, Example Signal Company (06/15 – 06/19)", text_for_linkedin)
        self.assertIn("  * Maintained radio equipment for the training unit.", text_for_linkedin)
        self.assertIn("  * Achievement: Cut equipment check time in half across the training unit.", text_for_linkedin)
        self.assertIn('  * Transferable skill: Equipment maintenance (evidence: "Maintained radio equipment")', text_for_linkedin)
        self.assertNotIn("Private Unit Name", text_for_linkedin)
        self.assertNotIn("Private duty line", text_for_linkedin)

    def test_military_and_volunteer_entries_stay_distinct_in_the_linkedin_text(self):
        self.create(record(include_in_linkedin=True))
        self.call("POST", "/volunteer-services", self.a, json=volunteer_record())
        text_for_linkedin = self.profile_text(linkedin=True)
        volunteer_at = text_for_linkedin.index("VOLUNTEER SERVICE (unpaid;")
        military_at = text_for_linkedin.index("MILITARY SERVICE (optional;")
        self.assertLess(volunteer_at, military_at, "volunteer block is built first, military second")
        volunteer_block = text_for_linkedin[volunteer_at:military_at]
        military_block = text_for_linkedin[military_at:]
        self.assertIn("Riverside Food Pantry", volunteer_block)
        self.assertNotIn("Example Signal Company", volunteer_block)
        self.assertIn("Example Signal Company", military_block)
        self.assertNotIn("Riverside Food Pantry", military_block)
        self.assertNotIn("Communications specialist", text_for_linkedin[:volunteer_at], "military service is not listed under EXPERIENCE")

    def test_the_other_ai_routes_never_see_military_service(self):
        self.create(record(include_in_linkedin=True))
        self.assertNotIn("MILITARY SERVICE", self.profile_text(linkedin=False))
        self.assertNotIn("Example Signal Company", self.profile_text(linkedin=False))

    def test_switching_off_for_linkedin_removes_it_from_the_draft(self):
        made = self.create(record(include_in_linkedin=True)).json()
        self.assertIn("Example Signal Company", self.profile_text(linkedin=True))
        self.call("PUT", f"/military-services/{made['id']}", self.a, json=record(include_in_linkedin=False))
        self.assertNotIn("MILITARY SERVICE", self.profile_text(linkedin=True))


class BeforeMigration0019(OwnershipTestCase):
    """Production stays on the old schema until `alembic upgrade head` is run."""

    def setUp(self):
        super().setUp()
        self.onboard(self.a)
        with self.Session() as s:
            s.execute(text("DROP TABLE military_services"))
            s.commit()

    def test_listing_and_saving_say_plainly_that_the_upgrade_is_missing(self):
        res = self.call("GET", "/military-services", self.a)
        self.assertEqual(res.status_code, 503, res.text)
        self.assertIn("database upgrade has not been applied", res.json()["detail"])
        res = self.call("POST", "/military-services", self.a, json=record())
        self.assertEqual(res.status_code, 503, res.text)

    def test_the_data_backup_still_works_and_says_so(self):
        export = self.call("GET", "/export", self.a)
        self.assertEqual(export.status_code, 200, export.text)
        body = export.json()
        self.assertEqual(body["military_services"], [])
        self.assertIn("database upgrade has not been applied", body["military_services_unavailable"])

    def test_the_linkedin_text_still_builds_without_the_table(self):
        with self.Session() as s:
            profile = s.query(CareerProfile).one()
            built = _build_profile_text(s, profile, linkedin=True)
        self.assertIn("EXPERIENCE:", built)
        self.assertNotIn("MILITARY SERVICE", built)

    def test_account_deletion_still_works(self):
        res = self.call("POST", "/account/delete", self.a, json={"confirm": "DELETE"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["counts"]["military_services"], 0)


class Migration0019(unittest.TestCase):
    """Runs the migration's own upgrade and downgrade on a disposable in-memory SQLite database."""

    @classmethod
    def load(cls):
        spec = importlib.util.spec_from_file_location("migration_0019", MIGRATION_PATH)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_revision_chain_and_columns_match_the_model(self):
        module = self.load()
        self.assertEqual((module.revision, module.down_revision), ("0019", "0018"))
        engine = create_engine("sqlite://", poolclass=StaticPool)
        with engine.begin() as conn:
            ctx = MigrationContext.configure(conn)
            with Operations.context(ctx):
                module.upgrade()
            columns = {c["name"] for c in inspect(conn).get_columns("military_services")}
        self.assertEqual(columns, {c.name for c in MilitaryService.__table__.columns})

    def test_upgrade_adds_only_its_table_and_downgrade_removes_only_it(self):
        module = self.load()
        engine = create_engine("sqlite://", poolclass=StaticPool)
        with engine.begin() as conn:
            conn.execute(text("CREATE TABLE experiences (id INTEGER PRIMARY KEY)"))
            conn.execute(text("CREATE TABLE volunteer_services (id INTEGER PRIMARY KEY)"))
            ctx = MigrationContext.configure(conn)
            with Operations.context(ctx):
                module.upgrade()
            self.assertTrue(inspect(conn).has_table("military_services"))
            self.assertTrue(inspect(conn).has_table("experiences"))
            self.assertTrue(inspect(conn).has_table("volunteer_services"))
            with Operations.context(ctx):
                module.downgrade()
            self.assertFalse(inspect(conn).has_table("military_services"))
            self.assertTrue(inspect(conn).has_table("experiences"), "downgrade leaves the existing tables alone")
            self.assertTrue(inspect(conn).has_table("volunteer_services"), "downgrade leaves the volunteer table alone")


if __name__ == "__main__":
    unittest.main()
