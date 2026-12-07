"""CT-Q8: interview rows go when their application goes, and when the account goes (PostgreSQL, synthetic only).

Runs ONLY against the configured disposable self-hosted test database (tests/harness/pg_test_config.py); skipped
otherwise. Tables live in a schema created for this run and dropped at the end.

Setup is direct ORM inserts (synthetic members, applications and interviews). The deletions under test run through the
real routes, DELETE /api/career/applications/{id} and POST /api/career/account/delete, with real token verification
against a run-time test key. The interview rows are removed by the database's ON DELETE CASCADE on
application_interviews.application_id (migration 0014): neither route deletes interviews itself.
"""
import os
import sys
import time
import unittest
import uuid
from datetime import datetime, timezone
from unittest import mock

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(BACKEND, "tests", "harness"))
sys.path.insert(0, BACKEND)
import pg_test_config  # noqa: E402

try:
    CFG = pg_test_config.load()
    URL = CFG["url"]
    VERIFIED = pg_test_config.verify(CFG)
    SKIP_REASON = ""
except pg_test_config.ConfigError as e:
    CFG, URL, VERIFIED = None, "", None
    SKIP_REASON = str(e)

if VERIFIED is not None:
    import sqlalchemy as sa
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy.orm import sessionmaker

    import auth.dependencies as deps
    from career.routes import router as career_router
    from db import Base, get_db_session
    from models import Application, ApplicationInterview, CareerProfile, User
    from tests.test_signed_in_harness import CLIENT, POOL, REGION, _jwk, _new_key, access_token


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class InterviewDeletionOnPostgresql(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = "ctq8_test_" + uuid.uuid4().hex[:10]
        url = URL.replace("postgresql://", "postgresql+psycopg://", 1)
        admin = sa.create_engine(url)
        with admin.begin() as c:
            c.execute(sa.text(f'create schema "{cls.schema}"'))
        admin.dispose()
        cls.engine = sa.create_engine(url, connect_args={"options": f"-csearch_path={cls.schema}"})
        Base.metadata.create_all(cls.engine)
        cls.Session = sessionmaker(bind=cls.engine)
        cls.key = _new_key()
        cls._patches = [
            mock.patch.object(deps, "COGNITO_REGION", REGION),
            mock.patch.object(deps, "COGNITO_USER_POOL_ID", POOL),
            mock.patch.object(deps, "COGNITO_APP_CLIENT_ID", CLIENT),
            mock.patch.object(deps, "_jwks_cache", {"keys": [_jwk(cls.key)]}),
            mock.patch.object(deps, "_jwks_fetched_at", None),
            mock.patch.object(deps, "_jwks_last_attempt", time.monotonic()),
        ]
        for p in cls._patches:
            p.start()
        app = FastAPI()
        app.include_router(career_router, prefix="/api/career")

        def session():
            s = cls.Session()
            try:
                yield s
            finally:
                s.close()

        app.dependency_overrides[get_db_session] = session
        cls.client = TestClient(app, raise_server_exceptions=False)

    @classmethod
    def tearDownClass(cls):
        for p in cls._patches:
            p.stop()
        cls.engine.dispose()
        admin = sa.create_engine(URL.replace("postgresql://", "postgresql+psycopg://", 1))
        with admin.begin() as c:
            c.execute(sa.text(f'drop schema if exists "{cls.schema}" cascade'))
        admin.dispose()

    def _member(self, n_apps=2, interviews_each=2):
        """Direct ORM setup: one synthetic member with applications at Interview, each with interview rounds."""
        sub = "ctq8-synthetic-" + uuid.uuid4().hex[:8]
        with self.Session() as s:
            u = User(cognito_sub=sub, consent_given_at=datetime.now(timezone.utc))
            s.add(u)
            s.flush()
            p = CareerProfile(user_id=u.id)
            s.add(p)
            s.flush()
            app_ids = []
            for i in range(n_apps):
                a = Application(career_profile_id=p.id, job_title=f"Synthetic role {i}", applied_on="2026-11-01", status="interview")
                s.add(a)
                s.flush()
                app_ids.append(a.id)
                for j in range(interviews_each):
                    s.add(ApplicationInterview(application_id=a.id, scheduled_on="2026-12-10", scheduled_time=f"1{j}:00",
                                               interviewer="Synthetic interviewer", notes="synthetic note"))
            s.commit()
            return {"Authorization": "Bearer " + access_token(self.key, sub)}, u.id, p.id, app_ids

    def _interviews(self, app_ids):
        with self.Session() as s:
            return s.query(ApplicationInterview).filter(ApplicationInterview.application_id.in_(app_ids)).count()

    def test_the_foreign_key_cascades_in_this_schema(self):
        with self.engine.connect() as c:
            kind = c.execute(sa.text(
                "select confdeltype from pg_constraint where conrelid = 'application_interviews'::regclass and contype = 'f'"
            )).scalar()
        self.assertEqual(kind, "c", "application_interviews.application_id must be ON DELETE CASCADE")

    def test_deleting_an_application_removes_its_interviews_only(self):
        headers, _, _, (first, second) = self._member()
        other_headers, _, _, other_apps = self._member()
        self.assertEqual(self._interviews([first, second]), 4)
        r = self.client.delete(f"/api/career/applications/{first}", headers=headers)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self._interviews([first]), 0, "the deleted application's interviews must be gone")
        self.assertEqual(self._interviews([second]), 2, "the member's other application keeps its interviews")
        self.assertEqual(self._interviews(other_apps), 4, "another member's interviews are untouched")

    def test_another_member_cannot_delete_the_application_or_its_interviews(self):
        _, _, _, (target, _) = self._member()
        other_headers, _, _, _ = self._member()
        r = self.client.delete(f"/api/career/applications/{target}", headers=other_headers)
        self.assertEqual(r.status_code, 404)
        self.assertEqual(self._interviews([target]), 2)

    def test_deleting_the_account_removes_every_interview_row(self):
        headers, user_id, profile_id, app_ids = self._member(n_apps=3, interviews_each=2)
        _, _, _, other_apps = self._member()
        self.assertEqual(self._interviews(app_ids), 6)
        r = self.client.post("/api/career/account/delete", headers=headers, json={"confirm": "DELETE"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self._interviews(app_ids), 0)
        with self.Session() as s:
            self.assertEqual(s.query(Application).filter_by(career_profile_id=profile_id).count(), 0)
            self.assertIsNone(s.get(User, user_id))
        self.assertEqual(self._interviews(other_apps), 4, "another member's interviews are untouched")


if __name__ == "__main__":
    unittest.main()
