"""Professional headline and summary (migration 0016): member-written on the dashboard, kept when unrelated saves
happen, cleared only on purpose, included in the data backup, erased with the account, and refused with a plain
message until the upgrade is applied. Synthetic fixtures only. Same real-token harness as the ownership suite.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import json
import unittest

from sqlalchemy import text

from models import CareerProfile
from tests.test_ownership import OwnershipTestCase

HEADLINE = "Data analyst · Spanish–English interpreter"
SUMMARY = "Ada builds reports for small nonprofits.\n\nShe speaks Spanish & English.\r\nCafé-style planning, señora’s favorite."


class ProfileSummary(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        self.onboard(self.a)

    def put_summary(self, body, who=None):
        return self.call("PUT", "/profile/summary", who or self.a, json=body)

    def get_profile(self, who=None):
        return self.call("GET", "/profile", who or self.a)

    def test_nothing_saved_means_empty_fields(self):
        body = self.get_profile().json()
        self.assertIsNone(body["headline"])
        self.assertIsNone(body["summary"])

    def test_saved_text_comes_back_with_line_breaks_and_accents(self):
        res = self.put_summary({"headline": HEADLINE, "summary": SUMMARY})
        self.assertEqual(res.status_code, 200, res.text)
        expected_summary = SUMMARY.replace("\r\n", "\n")
        self.assertEqual(res.json(), {"headline": HEADLINE, "summary": expected_summary})
        body = self.get_profile().json()
        self.assertEqual((body["headline"], body["summary"]), (HEADLINE, expected_summary))

    def test_blank_or_omitted_fields_keep_what_is_saved(self):
        self.put_summary({"headline": HEADLINE, "summary": SUMMARY})
        self.put_summary({"headline": "   ", "summary": "New summary only."})
        body = self.get_profile().json()
        self.assertEqual(body["headline"], HEADLINE)
        self.assertEqual(body["summary"], "New summary only.")
        self.put_summary({"summary": ""})  # blank summary, headline omitted
        self.assertEqual(self.get_profile().json()["summary"], "New summary only.")

    def test_blank_on_both_fields_is_refused_and_nothing_changes(self):
        self.put_summary({"headline": HEADLINE})
        for body in ({}, {"headline": "", "summary": "  "}, {"headline": None, "summary": None}):
            res = self.put_summary(body)
            self.assertEqual(res.status_code, 400, res.text)
            self.assertIn("To remove both, choose Clear", res.json()["detail"])
        self.assertEqual(self.get_profile().json()["headline"], HEADLINE)

    def test_clear_removes_both_on_purpose(self):
        self.put_summary({"headline": HEADLINE, "summary": SUMMARY})
        res = self.put_summary({"clear": True})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {"headline": None, "summary": None})
        body = self.get_profile().json()
        self.assertIsNone(body["headline"])
        self.assertIsNone(body["summary"])

    def test_header_and_links_saves_never_erase_the_headline_or_summary(self):
        self.put_summary({"headline": HEADLINE, "summary": SUMMARY})
        self.call("PUT", "/profile", self.a, json={"display_name": "Ada Lovelace", "contact_line": "London | ada@example.com",
                                                   "links": [{"kind": "github", "url": "github.com/ada"}]})
        self.call("PUT", "/profile", self.a, json={"display_name": "Ada Lovelace"})
        body = self.get_profile().json()
        self.assertEqual(body["display_name"], "Ada Lovelace")
        self.assertEqual(body["headline"], HEADLINE)
        self.assertEqual(body["summary"], SUMMARY.replace("\r\n", "\n"))

    def test_bad_text_is_refused_with_a_plain_message_and_nothing_changes(self):
        self.put_summary({"headline": HEADLINE, "summary": "Kept summary."})
        cases = [
            ({"headline": "Line one\nLine two"}, "Keep the headline to one line."),
            ({"headline": "Tab\there"}, "characters we can’t save"),
            ({"headline": "x" * 121}, "too long (120 characters max)"),
            ({"summary": "x" * 1001}, "too long (1000 characters max)"),
            ({"summary": "bad\x00char"}, "characters we can’t save"),
            ({"summary": "bell\x07"}, "characters we can’t save"),
        ]
        for body, message in cases:
            res = self.put_summary(body)
            self.assertEqual(res.status_code, 400, (body, res.text))
            self.assertIn(message, res.json()["detail"])
        body = self.get_profile().json()
        self.assertEqual(body["headline"], HEADLINE)
        self.assertEqual(body["summary"], "Kept summary.")

    def test_limits_are_inclusive(self):
        res = self.put_summary({"headline": "h" * 120, "summary": "s" * 1000})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(len(res.json()["headline"]), 120)
        self.assertEqual(len(res.json()["summary"]), 1000)

    def test_people_cannot_read_or_change_each_others_text(self):
        self.onboard(self.b)
        self.put_summary({"headline": HEADLINE, "summary": SUMMARY})
        self.assertEqual(self.get_profile(self.b).json()["headline"], None)
        self.put_summary({"clear": True}, who=self.b)  # b clears only b's own (empty) profile
        self.assertEqual(self.get_profile(self.a).json()["headline"], HEADLINE)
        self.put_summary({"headline": "B's headline"}, who=self.b)
        self.assertEqual(self.get_profile(self.a).json()["headline"], HEADLINE)
        self.assertEqual(self.get_profile(self.b).json()["headline"], "B's headline")

    def test_the_data_backup_includes_the_text_and_names_nothing_else(self):
        self.put_summary({"headline": HEADLINE, "summary": SUMMARY})
        self.onboard(self.b)
        export = self.call("GET", "/export", self.a).json()
        self.assertEqual(export["professional_profile"], {"headline": HEADLINE, "summary": SUMMARY.replace("\r\n", "\n")})
        self.assertNotIn("professional_profile_unavailable", export)
        other = self.call("GET", "/export", self.b).json()
        self.assertEqual(other["professional_profile"], {"headline": None, "summary": None})
        self.assertNotIn(HEADLINE, json.dumps(other))

    def test_deleting_the_account_erases_the_profile_row_and_its_text(self):
        self.put_summary({"headline": HEADLINE, "summary": SUMMARY})
        res = self.call("POST", "/account/delete", self.a, json={"confirm": "DELETE"})
        self.assertEqual(res.status_code, 200, res.text)
        with self.Session() as s:
            self.assertEqual(s.query(CareerProfile).count(), 0)


class BeforeMigration0016(OwnershipTestCase):
    """Production stays on the old schema until `alembic upgrade head` is run."""

    def setUp(self):
        super().setUp()
        self.onboard(self.a)
        with self.Session() as s:
            s.execute(text("ALTER TABLE career_profiles DROP COLUMN professional_headline"))
            s.execute(text("ALTER TABLE career_profiles DROP COLUMN professional_summary"))
            s.commit()

    def test_the_name_and_contact_still_load_and_save(self):
        res = self.call("GET", "/profile", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertIsNone(res.json()["headline"])
        self.assertIsNone(res.json()["summary"])
        put = self.call("PUT", "/profile", self.a, json={"display_name": "Ada", "contact_line": "London"})
        self.assertEqual(put.status_code, 200, put.text)

    def test_saving_the_headline_says_plainly_that_the_upgrade_is_missing(self):
        res = self.call("PUT", "/profile/summary", self.a, json={"headline": "Data analyst"})
        self.assertEqual(res.status_code, 503, res.text)
        self.assertIn("database upgrade has not been applied", res.json()["detail"])

    def test_the_backup_says_the_text_was_not_included(self):
        export = self.call("GET", "/export", self.a)
        self.assertEqual(export.status_code, 200, export.text)
        self.assertEqual(export.json()["professional_profile"], {"headline": None, "summary": None})
        self.assertIn("database upgrade has not been applied", export.json()["professional_profile_unavailable"])


if __name__ == "__main__":
    unittest.main()
