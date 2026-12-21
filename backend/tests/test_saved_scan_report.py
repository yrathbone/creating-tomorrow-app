"""Downloading a saved job comparison as Word: the report sections, the file name, and who may download it. Runs against a
throwaway in-memory SQLite database with the login dependency replaced - no real database, token or AI call.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import io
import unittest

from docx import Document
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from auth.dependencies import get_current_user
from career.routes import router
from db import Base, get_db_session
from models import CareerProfile, ScanHistory, User

WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
REPORT = {
    "match_level": "Average",
    "match_rationale": "Strong treasury background; the consulting depth is not yet shown.",
    "strengths": ["Led cross-functional payments projects"],
    "required_qualification_gaps": [{"status": "not yet shown", "requirement": "Consulting engagements", "explanation": "No consulting role on record."}],
    "growth_suggestions": ["Take a client-facing project"],
}


class SavedScanReport(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(engine)
        self.Session = sessionmaker(bind=engine)
        db = self.Session()
        self.me = User(cognito_sub="me")
        self.other = User(cognito_sub="other")
        db.add_all([self.me, self.other])
        db.commit()
        self.my_profile = CareerProfile(user_id=self.me.id, display_name="Jordan Lee")
        self.other_profile = CareerProfile(user_id=self.other.id, display_name="Sam Other")
        db.add_all([self.my_profile, self.other_profile])
        db.commit()
        self.comparison = ScanHistory(career_profile_id=self.my_profile.id, scan_type="job_comparison", job_title="Solutions Consultant", summary_text="s", result_data={"match_report": REPORT})
        self.skill = ScanHistory(career_profile_id=self.my_profile.id, scan_type="skill_scan", summary_text="s", result_data={})
        self.empty = ScanHistory(career_profile_id=self.my_profile.id, scan_type="job_comparison", summary_text="s", result_data={"job_description": "JD"})
        self.theirs = ScanHistory(career_profile_id=self.other_profile.id, scan_type="job_comparison", summary_text="s", result_data={"match_report": REPORT})
        db.add_all([self.comparison, self.skill, self.empty, self.theirs])
        db.commit()
        self.ids = {"comparison": self.comparison.id, "skill": self.skill.id, "empty": self.empty.id, "theirs": self.theirs.id}
        self.me_id = self.me.id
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
            u = s.get(User, self.me_id)
            s.close()
            return u

        app.dependency_overrides[get_db_session] = session
        app.dependency_overrides[get_current_user] = user
        self.client = TestClient(app)

    def test_a_saved_comparison_downloads_as_word_with_its_sections_and_name(self):
        res = self.client.get(f"/api/career/scan-history/{self.ids['comparison']}/report")
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.headers["content-type"], WORD)
        self.assertIn("Jordan_Lee_Right_Fit_Recap.docx", res.headers["content-disposition"])
        text = "\n".join(p.text for p in Document(io.BytesIO(res.content)).paragraphs)
        self.assertIn("Jordan Lee — Right Fit Recap", text)
        self.assertIn("Average", text)
        self.assertIn("Strong treasury background", text)
        self.assertIn("Led cross-functional payments projects", text)
        self.assertIn("Consulting engagements", text)
        self.assertIn("Take a client-facing project", text)

    def test_a_skill_scan_or_a_comparison_without_a_report_has_nothing_to_download(self):
        self.assertEqual(self.client.get(f"/api/career/scan-history/{self.ids['skill']}/report").status_code, 404)
        self.assertEqual(self.client.get(f"/api/career/scan-history/{self.ids['empty']}/report").status_code, 404)

    def test_someone_elses_scan_is_not_found(self):
        self.assertEqual(self.client.get(f"/api/career/scan-history/{self.ids['theirs']}/report").status_code, 404)


if __name__ == "__main__":
    unittest.main()
