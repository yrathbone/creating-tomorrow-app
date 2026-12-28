"""Download marks (migration 0012): a saved resume is marked when the page confirms it reached the browser.
The dashboard then stops showing its job as unfinished. Same real-token harness as the ownership suite.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import unittest

from sqlalchemy import text

from tests.test_ownership import OwnershipTestCase, SUB_A


class DownloadMarks(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        self.onboard(self.a)
        _, self.resume = self.seed_history_rows(SUB_A)

    def stamp(self, user=None):
        return self.call("POST", f"/resume-versions/{self.resume}/downloaded", user or self.a)

    def listed(self):
        return {v["id"]: v for v in self.call("GET", "/resume-versions", self.a).json()}[self.resume]

    def test_a_new_version_is_not_downloaded_until_it_is(self):
        self.assertIsNone(self.listed()["downloaded_at"])

    def test_the_first_confirmed_download_is_kept_and_listed(self):
        res = self.stamp()
        self.assertEqual(res.status_code, 200, res.text)
        first = res.json()["downloaded_at"]
        self.assertTrue(first)
        self.assertEqual(self.listed()["downloaded_at"], first)
        self.assertEqual(self.stamp().json()["downloaded_at"], first)  # a repeat keeps the first time

    def test_another_person_cannot_mark_it(self):
        self.onboard(self.b)
        self.assertEqual(self.stamp(self.b).status_code, 404)
        self.assertIsNone(self.listed()["downloaded_at"])

    def test_the_mark_does_not_change_the_resume_itself(self):
        before = self.listed()["resume_data"]
        self.stamp()
        self.assertEqual(self.listed()["resume_data"], before)

    def test_requires_a_valid_token(self):
        res = self.client.post(f"/api/career/resume-versions/{self.resume}/downloaded")
        self.assertEqual(res.status_code, 401)


class BeforeMigration0012(OwnershipTestCase):
    """Production stays on the old schema until `alembic upgrade head` is run."""

    def setUp(self):
        super().setUp()
        self.onboard(self.a)
        _, self.resume = self.seed_history_rows(SUB_A)
        with self.Session() as s:
            s.execute(text("ALTER TABLE resume_versions DROP COLUMN downloaded_at"))
            s.commit()

    def test_the_list_still_works_and_reports_no_downloads(self):
        res = self.call("GET", "/resume-versions", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        entry = {v["id"]: v for v in res.json()}[self.resume]
        self.assertNotIn("downloaded_at", entry)  # the page then counts a built resume as finished, as before

    def test_marking_says_plainly_that_the_upgrade_is_missing(self):
        res = self.call("POST", f"/resume-versions/{self.resume}/downloaded", self.a)
        self.assertEqual(res.status_code, 503, res.text)
        self.assertIn("database upgrade has not been applied", res.json()["detail"])

    def test_downloads_still_work(self):
        res = self.call("GET", f"/resume-versions/{self.resume}/download", self.a)
        self.assertEqual(res.status_code, 200, res.text)


if __name__ == "__main__":
    unittest.main()
