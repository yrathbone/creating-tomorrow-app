"""Saved-resume list paging (#334): 20 rows per page, newest first, stable order, owner-scoped, reachable past the old 50-row cap.
Synthetic data only, on the in-memory test database, through the real-token harness.

Run from the backend folder:  python -m unittest tests.test_resume_pagination
"""
from datetime import datetime, timedelta, timezone

from models import ResumeVersion, ScanHistory
from tests.test_ownership import OwnershipTestCase, SUB_A, SUB_B

BASE_TIME = datetime(2026, 1, 1, tzinfo=timezone.utc)


class ResumePagination(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        self.onboard(self.a)
        self.onboard(self.b)

    def seed(self, sub, count, *, same_instant=False, scan_id=None):
        """Insert `count` synthetic resume versions for one member; returns their ids, oldest first."""
        pid = self.profile_id_for(sub)
        ids = []
        with self.Session() as s:
            for i in range(count):
                created = BASE_TIME if same_instant else BASE_TIME + timedelta(minutes=i)
                row = ResumeVersion(
                    career_profile_id=pid,
                    scan_history_id=scan_id,
                    resume_data={"name": f"Synthetic {sub[:4]} {i}", "contact": "", "summary": "", "skills": [],
                                 "experience": [], "education": [], "certifications": []},
                    created_at=created,
                )
                s.add(row)
                s.flush()
                ids.append(row.id)
            s.commit()
        return ids

    def page(self, who=None, **params):
        res = self.call("GET", "/resume-versions", who or self.a, params=params)
        self.assertEqual(res.status_code, 200, res.text)
        return res

    def test_a_page_holds_twenty_rows_and_the_total_is_every_saved_resume(self):
        self.seed(SUB_A, 45)
        res = self.page()
        self.assertEqual(len(res.json()), 20)
        self.assertEqual(res.headers["X-Total-Count"], "45")

    def test_every_row_is_reached_once_across_pages_newest_first(self):
        ids = self.seed(SUB_A, 45)
        seen = []
        for offset in (0, 20, 40):
            seen += [v["id"] for v in self.page(offset=offset).json()]
        self.assertEqual(len(seen), 45)
        self.assertEqual(len(set(seen)), 45, "no row appears on two pages")
        self.assertEqual(seen, list(reversed(ids)), "newest first, the same order every time")

    def test_a_row_past_the_old_fifty_row_cap_is_reachable(self):
        ids = self.seed(SUB_A, 55)
        oldest = ids[0]
        last_page = self.page(offset=40).json()
        self.assertEqual(len(last_page), 15)
        self.assertIn(oldest, [v["id"] for v in last_page])

    def test_the_last_page_is_short_and_a_page_past_the_end_is_empty(self):
        self.seed(SUB_A, 45)
        self.assertEqual(len(self.page(offset=40).json()), 5)
        past = self.page(offset=60)
        self.assertEqual(past.json(), [])
        self.assertEqual(past.headers["X-Total-Count"], "45")

    def test_an_empty_list_is_an_empty_list_with_a_zero_total(self):
        res = self.page()
        self.assertEqual(res.json(), [])
        self.assertEqual(res.headers["X-Total-Count"], "0")

    def test_rows_saved_in_the_same_instant_keep_one_stable_order_across_pages(self):
        self.seed(SUB_A, 25, same_instant=True)
        first = [v["id"] for v in self.page(offset=0).json()] + [v["id"] for v in self.page(offset=20).json()]
        again = [v["id"] for v in self.page(offset=0).json()] + [v["id"] for v in self.page(offset=20).json()]
        self.assertEqual(len(set(first)), 25)
        self.assertEqual(first, again)

    def test_a_page_size_above_twenty_is_refused(self):
        self.seed(SUB_A, 3)
        self.assertEqual(self.call("GET", "/resume-versions", self.a, params={"limit": 21}).status_code, 422)
        self.assertEqual(self.call("GET", "/resume-versions", self.a, params={"limit": 0}).status_code, 422)
        self.assertEqual(self.call("GET", "/resume-versions", self.a, params={"offset": -1}).status_code, 422)

    def test_another_members_rows_are_neither_listed_nor_counted(self):
        self.seed(SUB_A, 3)
        self.seed(SUB_B, 30)
        res = self.page(self.a)
        self.assertEqual(len(res.json()), 3)
        self.assertEqual(res.headers["X-Total-Count"], "3")
        b_rows = {v["id"] for v in self.page(self.b).json()}
        self.assertTrue(b_rows.isdisjoint({v["id"] for v in res.json()}))

    def test_the_scan_filter_returns_only_that_scans_resumes(self):
        pid = self.profile_id_for(SUB_A)
        with self.Session() as s:
            scan = ScanHistory(career_profile_id=pid, scan_type="job_comparison", job_title="Synthetic job", summary_text="s", result_data={})
            s.add(scan)
            s.commit()
            scan_id = scan.id
        self.seed(SUB_A, 4, scan_id=scan_id)
        self.seed(SUB_A, 2)  # general resumes, no scan
        res = self.call("GET", "/resume-versions", self.a, params={"scan_history_id": scan_id, "limit": 1})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(len(res.json()), 1)
        self.assertEqual(res.headers["X-Total-Count"], "4")
        self.assertEqual(res.json()[0]["scan_history_id"], scan_id)

    def test_the_page_keeps_the_download_mark_field(self):
        self.seed(SUB_A, 1)
        row = self.page().json()[0]
        self.assertIn("downloaded_at", row)
        self.assertIn("resume_data", row)

    def test_requires_a_valid_token(self):
        res = self.client.get("/api/career/resume-versions")
        self.assertEqual(res.status_code, 401)
