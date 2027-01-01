"""Profile links (migration 0013): LinkedIn, GitHub, a website or another link. They are checked when saved, kept when a
save does not send them, shown as plain text on the resume header and the profile copy, and refused with a plain message
until the upgrade is applied. Same real-token harness as the ownership suite.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import io
import unittest

from docx import Document
from sqlalchemy import text

from career.routes import header_contact
from tests.test_ownership import OwnershipTestCase


class ProfileLinks(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        self.onboard(self.a)

    def put(self, body, user=None):
        return self.call("PUT", "/profile", user or self.a, json=body)

    def test_nothing_saved_means_no_links(self):
        self.assertEqual(self.call("GET", "/profile", self.a).json()["links"], [])

    def test_links_are_checked_saved_and_shown_back(self):
        res = self.put({"display_name": "Ada", "contact_line": "London", "links": [
            {"kind": "linkedin", "url": "linkedin.com/in/ada"},
            {"kind": "github", "url": "https://github.com/ada"},
            {"kind": "other", "label": "Portfolio", "url": "ada.dev"},
        ]})
        self.assertEqual(res.status_code, 200, res.text)
        expected = [
            {"kind": "linkedin", "label": None, "url": "https://linkedin.com/in/ada"},
            {"kind": "github", "label": None, "url": "https://github.com/ada"},
            {"kind": "other", "label": "Portfolio", "url": "https://ada.dev"},
        ]
        self.assertEqual(res.json()["links"], expected)
        self.assertEqual(self.call("GET", "/profile", self.a).json()["links"], expected)

    def test_a_save_that_does_not_send_links_keeps_the_saved_ones(self):
        self.put({"links": [{"kind": "github", "url": "github.com/ada"}]})
        self.put({"display_name": "Ada Lovelace", "contact_line": "London"})  # the header-only save
        self.assertEqual(self.call("GET", "/profile", self.a).json()["links"][0]["url"], "https://github.com/ada")

    def test_an_empty_list_clears_them(self):
        self.put({"links": [{"kind": "github", "url": "github.com/ada"}]})
        self.assertEqual(self.put({"links": []}).json()["links"], [])

    def test_bad_links_are_refused_and_nothing_changes(self):
        self.put({"links": [{"kind": "github", "url": "github.com/ada"}]})
        cases = [
            ([{"kind": "myspace", "url": "myspace.com/ada"}], "Choose LinkedIn"),
            ([{"kind": "github", "url": "javascript:alert(1)"}], "web address"),
            ([{"kind": "github", "url": "https://github.com/a b"}], "web address"),
            ([{"kind": "other", "url": "ada.dev"}], "Name the other link"),
            ([{"kind": "github", "url": "https://x.example/" + "a" * 300}], "too long"),
            ([{"kind": "other", "label": "x" * 41, "url": "ada.dev"}], "too long"),
            ([{"kind": "website", "url": f"site{i}.example"} for i in range(6)], "Keep up to 5"),
        ]
        for links, message in cases:
            res = self.put({"links": links})
            self.assertEqual(res.status_code, 400, res.text)
            self.assertIn(message, res.json()["detail"])
        self.assertEqual(self.call("GET", "/profile", self.a).json()["links"][0]["url"], "https://github.com/ada")

    def test_the_same_address_is_kept_once(self):
        res = self.put({"links": [{"kind": "github", "url": "github.com/ada"}, {"kind": "github", "url": "https://github.com/ada"}]})
        self.assertEqual(len(res.json()["links"]), 1)

    def test_people_cannot_see_each_others_links(self):
        self.onboard(self.b)
        self.put({"links": [{"kind": "github", "url": "github.com/ada"}]})
        self.assertEqual(self.call("GET", "/profile", self.b).json()["links"], [])

    def test_the_profile_copy_prints_the_contact_line_with_the_links(self):
        self.put({"display_name": "Ada", "contact_line": "London | ada@example.com", "links": [{"kind": "github", "url": "https://github.com/ada"}]})
        res = self.call("GET", "/export/readable", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        text_in_copy = "\n".join(p.text for p in Document(io.BytesIO(res.content)).paragraphs)
        self.assertIn("London | ada@example.com | github.com/ada", text_in_copy)


class HeaderContact(unittest.TestCase):
    def test_links_join_the_contact_line_as_plain_text(self):
        self.assertEqual(
            header_contact("London | ada@example.com", [{"url": "https://linkedin.com/in/ada"}, {"url": "https://github.com/ada/"}]),
            "London | ada@example.com | linkedin.com/in/ada | github.com/ada",
        )

    def test_a_link_already_in_the_contact_line_is_not_repeated(self):
        self.assertEqual(header_contact("London | linkedin.com/in/ada", [{"url": "https://linkedin.com/in/ada"}]), "London | linkedin.com/in/ada")

    def test_no_contact_line_and_no_links_gives_nothing(self):
        self.assertIsNone(header_contact(None, []))
        self.assertEqual(header_contact(None, [{"url": "https://github.com/ada"}]), "github.com/ada")


class BeforeMigration0013(OwnershipTestCase):
    """Production stays on the old schema until `alembic upgrade head` is run."""

    def setUp(self):
        super().setUp()
        self.onboard(self.a)
        with self.Session() as s:
            s.execute(text("ALTER TABLE career_profiles DROP COLUMN profile_links"))
            s.commit()

    def test_the_name_and_contact_still_load_and_save(self):
        res = self.call("GET", "/profile", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertIsNone(res.json()["links"])
        put = self.call("PUT", "/profile", self.a, json={"display_name": "Ada", "contact_line": "London"})
        self.assertEqual(put.status_code, 200, put.text)
        self.assertEqual(put.json()["contact_line"], "London")

    def test_links_say_plainly_that_the_upgrade_is_missing(self):
        res = self.call("PUT", "/profile", self.a, json={"links": [{"kind": "github", "url": "github.com/ada"}]})
        self.assertEqual(res.status_code, 503, res.text)
        self.assertIn("database upgrade has not been applied", res.json()["detail"])


if __name__ == "__main__":
    unittest.main()
