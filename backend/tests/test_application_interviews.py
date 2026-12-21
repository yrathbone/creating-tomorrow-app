"""Interviews for a tracked application, and the paged saved-scan list, run against a throwaway in-memory SQLite database
with the login dependency replaced - no real database, token or AI call.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from auth.dependencies import get_current_user
from career.routes import MAX_INTERVIEWS_PER_APPLICATION, router
from db import Base, get_db_session
from models import CareerProfile, ScanHistory, User


class InterviewRoutes(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(engine)
        self.Session = sessionmaker(bind=engine)
        db = self.Session()
        self.me = User(cognito_sub="me")
        self.other = User(cognito_sub="other")
        db.add_all([self.me, self.other])
        db.commit()
        self.my_profile = CareerProfile(user_id=self.me.id)
        self.other_profile = CareerProfile(user_id=self.other.id)
        db.add_all([self.my_profile, self.other_profile])
        db.commit()
        self.me_id, self.other_id = self.me.id, self.other.id
        self.current_id = self.me_id
        self.my_profile_id = self.my_profile.id
        db.close()

        app = FastAPI()
        app.include_router(router, prefix="/api/career")

        def session():
            s = self.Session()
            try:
                yield s
            finally:
                s.close()

        def user():
            s = self.Session()
            u = s.get(User, self.current_id)
            s.close()
            return u

        app.dependency_overrides[get_db_session] = session
        app.dependency_overrides[get_current_user] = user
        self.client = TestClient(app)

    def make_application(self, title="CSM, Enterprise"):
        made = self.client.post("/api/career/applications", json={"job_title": title, "applied_on": "2026-11-02", "status": "interview"})
        self.assertEqual(made.status_code, 200, made.text)
        return made.json()["id"]

    def test_interviews_are_added_listed_in_date_order_and_removed(self):
        app_id = self.make_application()
        later = self.client.post(f"/api/career/applications/{app_id}/interviews", json={"scheduled_on": "2026-12-09", "scheduled_time": "14:30", "notes": "Panel"})
        earlier = self.client.post(f"/api/career/applications/{app_id}/interviews", json={"scheduled_on": "2026-12-02", "scheduled_time": "09:00"})
        self.assertEqual((later.status_code, earlier.status_code), (200, 200), later.text + earlier.text)

        listing = self.client.get("/api/career/applications").json()
        held = listing[0]["interviews"]
        self.assertEqual([(i["scheduled_on"], i["scheduled_time"]) for i in held], [("2026-12-02", "09:00"), ("2026-12-09", "14:30")])
        self.assertEqual(held[1]["notes"], "Panel")
        self.assertIsNone(held[0]["notes"])

        removed = self.client.delete(f"/api/career/applications/{app_id}/interviews/{earlier.json()['id']}")
        self.assertEqual(removed.status_code, 200)
        self.assertEqual([i["scheduled_time"] for i in self.client.get("/api/career/applications").json()[0]["interviews"]], ["14:30"])

    def test_a_date_or_time_that_is_not_real_is_refused(self):
        app_id = self.make_application()
        url = f"/api/career/applications/{app_id}/interviews"
        for body in (
            {"scheduled_on": "2026-02-30", "scheduled_time": "10:00"},  # no such day
            {"scheduled_on": "10/12/2026", "scheduled_time": "10:00"},  # not YYYY-MM-DD
            {"scheduled_on": "2026-12-02", "scheduled_time": "25:00"},  # no such hour
            {"scheduled_on": "2026-12-02", "scheduled_time": "9:30"},  # the time input always sends two digits
            {"scheduled_on": "", "scheduled_time": "10:00"},
        ):
            res = self.client.post(url, json=body)
            self.assertEqual(res.status_code, 400, body)
        self.assertEqual(self.client.get("/api/career/applications").json()[0]["interviews"], [])

    def test_someone_elses_application_cannot_take_or_lose_interviews(self):
        self.current_id = self.other_id
        theirs = self.make_application("Theirs")
        self.current_id = self.me_id
        self.assertEqual(self.client.post(f"/api/career/applications/{theirs}/interviews", json={"scheduled_on": "2026-12-02", "scheduled_time": "10:00"}).status_code, 404)

        mine = self.make_application("Mine")
        added = self.client.post(f"/api/career/applications/{mine}/interviews", json={"scheduled_on": "2026-12-02", "scheduled_time": "10:00"}).json()
        # my interview cannot be removed through another application's address
        self.assertEqual(self.client.delete(f"/api/career/applications/{theirs}/interviews/{added['id']}").status_code, 404)
        self.assertEqual(self.client.delete(f"/api/career/applications/{mine}/interviews/{added['id']}").status_code, 200)

    def test_an_application_holds_at_most_the_set_number_of_interviews(self):
        app_id = self.make_application()
        url = f"/api/career/applications/{app_id}/interviews"
        for n in range(MAX_INTERVIEWS_PER_APPLICATION):
            ok = self.client.post(url, json={"scheduled_on": "2026-12-02", "scheduled_time": f"{n % 24:02d}:00"})
            self.assertEqual(ok.status_code, 200, ok.text)
        full = self.client.post(url, json={"scheduled_on": "2026-12-02", "scheduled_time": "23:59"})
        self.assertEqual(full.status_code, 400)
        self.assertIn("Remove one first", full.json()["detail"])

    def test_the_saved_scan_list_comes_in_pages_and_counts_every_scan(self):
        db = self.Session()
        for n in range(5):
            db.add(ScanHistory(career_profile_id=self.my_profile_id, scan_type="job_comparison", summary_text=f"scan {n}", result_data={}))
        db.commit()
        db.close()

        first = self.client.get("/api/career/scan-history", params={"limit": 2, "offset": 0})
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.headers["X-Total-Count"], "5")
        self.assertEqual(len(first.json()), 2)

        last = self.client.get("/api/career/scan-history", params={"limit": 2, "offset": 4})
        self.assertEqual(len(last.json()), 1)
        self.assertEqual({s["id"] for s in first.json()} & {s["id"] for s in last.json()}, set())

        self.assertEqual(self.client.get("/api/career/scan-history", params={"limit": 500}).status_code, 422)

    def test_the_saved_scan_list_can_be_asked_for_job_scans_only(self):
        db = self.Session()
        db.add(ScanHistory(career_profile_id=self.my_profile_id, scan_type="job_comparison", summary_text="job", result_data={}))
        db.add(ScanHistory(career_profile_id=self.my_profile_id, scan_type="skill_scan", summary_text="skill", result_data={}))
        db.commit()
        db.close()

        jobs = self.client.get("/api/career/scan-history", params={"scan_type": "job_comparison"})
        self.assertEqual(jobs.status_code, 200)
        self.assertEqual(jobs.headers["X-Total-Count"], "1")
        self.assertEqual([s["scan_type"] for s in jobs.json()], ["job_comparison"])

        everything = self.client.get("/api/career/scan-history")
        self.assertEqual(everything.headers["X-Total-Count"], "2")

        self.assertEqual(self.client.get("/api/career/scan-history", params={"scan_type": "other"}).status_code, 422)


    def test_an_interview_records_who_it_is_with_and_its_time_can_be_changed(self):
        app_id = self.make_application()
        url = f"/api/career/applications/{app_id}/interviews"
        made = self.client.post(url, json={"scheduled_on": "2026-12-02", "scheduled_time": "10:00", "interviewer": "  Dana Ruiz  ", "notes": "Panel"}).json()
        self.assertEqual(made["interviewer"], "Dana Ruiz")
        changed = self.client.put(f"{url}/{made['id']}", json={"scheduled_on": "2026-12-03", "scheduled_time": "14:30", "interviewer": "Dana Ruiz", "notes": "Panel"})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual((changed.json()["scheduled_on"], changed.json()["scheduled_time"]), ("2026-12-03", "14:30"))
        listed = self.client.get("/api/career/applications").json()[0]["interviews"]
        self.assertEqual([(i["scheduled_on"], i["scheduled_time"], i["interviewer"]) for i in listed], [("2026-12-03", "14:30", "Dana Ruiz")])

    def test_only_the_owner_can_change_an_interview_and_a_bad_time_is_refused(self):
        app_id = self.make_application()
        url = f"/api/career/applications/{app_id}/interviews"
        made = self.client.post(url, json={"scheduled_on": "2026-12-02", "scheduled_time": "10:00"}).json()
        self.current_id = self.other_id
        other = self.client.put(f"{url}/{made['id']}", json={"scheduled_on": "2026-12-05", "scheduled_time": "09:00"})
        self.current_id = self.me_id
        self.assertEqual(other.status_code, 404)
        self.assertEqual(self.client.put(f"{url}/{made['id']}", json={"scheduled_on": "2026-02-30", "scheduled_time": "09:00"}).status_code, 400)


if __name__ == "__main__":
    unittest.main()
