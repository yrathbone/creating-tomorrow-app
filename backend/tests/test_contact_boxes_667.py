"""Contact boxes (#667): City, Phone and Email saved in their own columns (migration 0028), with the contact line kept for compatibility.

The form sends the three boxes with the joined line. A save that sends only contact_line (an older client) stores that line as it is and
leaves the boxes alone. A line saved before the migration is not confirmed and is shown exactly as saved. GET and the save reply return the
boxes only as the confirmed identity of the saved line. The shared cases are in tests/frontend/fixtures/contact_boxes_667.json, the same file
the frontend tests read. Synthetic data only. Same real-token harness as the ownership suite.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import itertools
import json
import pathlib
import unittest

from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import text

from career.routes import contact_join
from models import CareerProfile
from tests.test_ownership import OwnershipTestCase

BACKEND = pathlib.Path(__file__).resolve().parents[1]
FIXTURE = json.loads((BACKEND / "tests" / "frontend" / "fixtures" / "contact_boxes_667.json").read_text(encoding="utf-8"))
SAMPLE = FIXTURE["sample"]
BOX_COLUMNS = ("contact_city", "contact_phone", "contact_email", "contact_fields_confirmed")


class ContactBoxes(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        self.onboard(self.a)

    def put(self, body, who=None):
        return self.call("PUT", "/profile", who or self.a, json=body)

    def get(self, who=None):
        res = self.call("GET", "/profile", who or self.a)
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    @staticmethod
    def boxes_body(city="", phone="", email="", name="Ada"):
        return {
            "display_name": name,
            "contact_line": contact_join(city, phone, email),
            "contact_city": city,
            "contact_phone": phone,
            "contact_email": email,
        }

    def assert_legacy(self, body):
        """A legacy or never-saved line: the response adds no contact field, so it keeps the shape it had before migration 0028."""
        for key in ("contact_confirmed", "contact_city", "contact_phone", "contact_email"):
            self.assertNotIn(key, body)

    def assert_boxes(self, body, city, phone, email):
        self.assertIs(body["contact_confirmed"], True)
        self.assertEqual((body["contact_city"], body["contact_phone"], body["contact_email"]), (city or None, phone or None, email or None))

    def test_every_presence_combination_is_saved_and_read_back_in_its_own_box(self):
        for city, phone, email in itertools.product(["", SAMPLE["city"]], ["", SAMPLE["phone"]], ["", SAMPLE["email"]]):
            with self.subTest(city=bool(city), phone=bool(phone), email=bool(email)):
                res = self.put(self.boxes_body(city, phone, email))
                self.assertEqual(res.status_code, 200, res.text)
                self.assert_boxes(res.json(), city, phone, email)
                self.assertEqual(res.json()["contact_line"], contact_join(city, phone, email))
                got = self.get()
                self.assert_boxes(got, city, phone, email)
                self.assertEqual(got["contact_line"], contact_join(city, phone, email))

    def test_a_value_with_the_separator_stays_whole(self):
        case = next(c for c in FIXTURE["join_cases"] if c["id"] == "separator_inside_city")
        res = self.put(self.boxes_body(case["boxes"]["city"], case["boxes"]["phone"], case["boxes"]["email"]))
        self.assertEqual(res.status_code, 200, res.text)
        got = self.get()
        self.assertEqual((got["contact_city"], got["contact_phone"], got["contact_email"]), ("Synthetic | Town", "555-0100", None))
        self.assertEqual(got["contact_line"], case["line"])

    def test_the_compatibility_line_matches_the_shared_fixture(self):
        for case in FIXTURE["join_cases"]:
            with self.subTest(case=case["id"]):
                boxes = case["boxes"]
                self.assertEqual(contact_join(boxes["city"], boxes["phone"], boxes["email"]), case["line"])

    def test_values_are_trimmed_and_blank_boxes_are_stored_as_none(self):
        res = self.put(self.boxes_body("  Synthetic Town  ", "   ", "", name="  Ada  "))
        self.assertEqual(res.status_code, 200, res.text)
        got = self.get()
        self.assertEqual(got["display_name"], "Ada")
        self.assertEqual((got["contact_city"], got["contact_phone"], got["contact_email"]), ("Synthetic Town", None, None))
        self.assertEqual(got["contact_line"], "Synthetic Town")

    def test_a_box_over_its_limit_is_refused_with_a_plain_message_and_nothing_is_saved(self):
        self.put(self.boxes_body(SAMPLE["city"], SAMPLE["phone"], SAMPLE["email"]))
        limits = (("contact_city", "City", 100), ("contact_phone", "Phone", 40), ("contact_email", "Email", 200))
        for field, label, limit in limits:
            with self.subTest(field=field):
                body = self.boxes_body(SAMPLE["city"], SAMPLE["phone"], SAMPLE["email"])
                body[field] = "x" * (limit + 1)
                res = self.put(body)
                self.assertEqual(res.status_code, 400, res.text)
                self.assertEqual(res.json()["detail"], f"{label} is too long ({limit} characters max).")
                self.assert_boxes(self.get(), SAMPLE["city"], SAMPLE["phone"], SAMPLE["email"])

    def test_a_save_that_sends_only_the_line_stores_it_as_it_is_and_confirms_no_box(self):
        res = self.put({"display_name": "Ada", "contact_line": "555-0100 | synthetic@example.invalid"})
        self.assertEqual(res.status_code, 200, res.text)
        got = self.get()
        self.assertEqual(got["contact_line"], "555-0100 | synthetic@example.invalid")
        self.assert_legacy(got)

    def test_a_line_changed_by_a_save_without_boxes_is_read_as_legacy_not_as_the_old_boxes(self):
        self.put(self.boxes_body(SAMPLE["city"], SAMPLE["phone"], SAMPLE["email"]))
        self.put({"display_name": "Ada", "contact_line": "Changed elsewhere"})
        got = self.get()
        self.assertEqual(got["contact_line"], "Changed elsewhere")
        self.assert_legacy(got)

    def test_a_deliberate_empty_contact_is_confirmed_and_differs_from_a_never_saved_one(self):
        self.onboard(self.b)
        self.assert_legacy(self.get(self.b))  # nothing saved yet: a response with the earlier shape
        self.put(self.boxes_body())  # the member saves the three boxes empty on purpose
        got = self.get()
        self.assertIs(got["contact_confirmed"], True)
        self.assertIsNone(got["contact_line"])

    def test_boxes_are_saved_together_with_links_in_one_save(self):
        body = self.boxes_body(SAMPLE["city"], "", SAMPLE["email"])
        body["links"] = [{"kind": "github", "url": "github.com/ada"}]
        res = self.put(body)
        self.assertEqual(res.status_code, 200, res.text)
        self.assert_boxes(res.json(), SAMPLE["city"], None, SAMPLE["email"])
        self.assertEqual(res.json()["links"][0]["url"], "https://github.com/ada")
        got = self.get()
        self.assert_boxes(got, SAMPLE["city"], None, SAMPLE["email"])
        self.assertEqual(got["links"][0]["url"], "https://github.com/ada")

    def test_another_member_never_sees_these_boxes(self):
        self.onboard(self.b)
        self.put(self.boxes_body(SAMPLE["city"], SAMPLE["phone"], SAMPLE["email"]))
        got_b = self.get(self.b)
        self.assertIsNone(got_b["contact_line"])
        self.assert_legacy(got_b)

    def test_a_database_without_the_migration_still_reads_the_profile_and_refuses_a_box_save(self):
        engine = self.Session.kw["bind"]
        with engine.begin() as conn:
            for column in BOX_COLUMNS:
                conn.execute(text(f"ALTER TABLE career_profiles DROP COLUMN {column}"))
        res = self.put({"display_name": "Ada", "contact_line": "London"})
        self.assertEqual(res.status_code, 200, res.text)
        got = self.get()
        self.assertEqual(got["contact_line"], "London")
        self.assert_legacy(got)
        refused = self.put(self.boxes_body(SAMPLE["city"], SAMPLE["phone"], SAMPLE["email"]))
        self.assertEqual(refused.status_code, 503, refused.text)
        self.assertIn("upgrade", refused.json()["detail"].lower())

    def test_the_model_declares_the_boxes_as_nullable_columns(self):
        columns = CareerProfile.__table__.columns
        for name in BOX_COLUMNS:
            with self.subTest(column=name):
                self.assertTrue(columns[name].nullable)

    def test_migration_0028_follows_0027_and_is_the_only_head(self):
        config = Config(str(BACKEND / "alembic.ini"))
        config.set_main_option("script_location", str(BACKEND / "alembic"))
        script = ScriptDirectory.from_config(config)
        self.assertEqual(script.get_heads(), ["0028"])
        self.assertEqual(script.get_revision("0028").down_revision, "0027")


if __name__ == "__main__":
    unittest.main()
