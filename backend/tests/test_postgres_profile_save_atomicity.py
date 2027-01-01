"""C-52 / #572 PostgreSQL checks: a profile save that sends the name, contact line and saved links is ONE transaction.

Runs ONLY against the configured disposable self-hosted C-52 test database (tests/harness/pg_test_config.py). Synthetic members only.
Each class uses a dedicated schema created for its run and dropped at the end. The failure is a real PostgreSQL error: a trigger that
exists only in that schema raises SQLSTATE 57014 when the saved-links column is written. The request goes through the real token check,
the real router, the real ORM session and the real database. Nothing is printed except results.

Coverage (ProfileSaveIsOneTransaction):
- a failing saved-links write leaves the name and contact line sent with it unchanged (the earlier two-commit save left them changed);
- the same save succeeds when nothing fails (positive control);
- a header-only save keeps the saved links with the fault armed (omitted links are kept);
- an intentional clear ([]) that fails keeps the saved links;
- member B is unchanged by member A's failing saves, and A's data is unchanged by B's (synthetic A/B isolation);
- a retry after the fault clears applies the save once, and repeating it changes nothing further;
- concurrent combined saves for one member end in one request's complete state, never a mix (barrier-started rounds; invariant only).

Coverage (ProfileSaveBeforeMigration0013):
- before migration 0013 a combined save is refused as not upgraded and saves neither the name nor the contact line;
- a header-only save still saves (the 0013 contract for the name and contact line).
"""
import os
import sys
import threading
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
    from models import CareerProfile, User
    from tests.test_signed_in_harness import CLIENT, POOL, REGION, _jwk, _new_key, access_token

FAULT_TRIGGER = "ct_fail_profile_links"
FAULT_MESSAGE = "synthetic saved-links write failure"
RETRY_WORDING = "Please try again in a moment"
NOT_UPGRADED_WORDING = "database upgrade has not been applied"

GITHUB_A_IN = {"kind": "github", "url": "github.com/synthetic-a"}
GITHUB_A_SAVED = {"kind": "github", "label": None, "url": "https://github.com/synthetic-a"}
LINKEDIN_A_IN = {"kind": "linkedin", "url": "linkedin.com/in/synthetic-a"}
LINKEDIN_A_SAVED = {"kind": "linkedin", "label": None, "url": "https://linkedin.com/in/synthetic-a"}


def _app(Session):
    app = FastAPI()
    app.include_router(career_router, prefix="/api/career")

    def session():
        s = Session()
        try:
            yield s
        finally:
            s.close()

    app.dependency_overrides[get_db_session] = session
    return app


def _seed(Session, sub, name, contact, links):
    db = Session()
    try:
        u = User(cognito_sub=sub, consent_given_at=datetime.now(timezone.utc))
        db.add(u)
        db.commit()
        db.add(CareerProfile(user_id=u.id, display_name=name, contact_line=contact, profile_links=links))
        db.commit()
    finally:
        db.close()


def _profile_query(db, sub):
    return db.query(CareerProfile).join(User, User.id == CareerProfile.user_id).filter(User.cognito_sub == sub).one()


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class ProfileSaveIsOneTransaction(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = "c52_profile_save_" + uuid.uuid4().hex[:10]
        url = URL.replace("postgresql://", "postgresql+psycopg://", 1)
        admin = sa.create_engine(url)
        with admin.begin() as c:
            c.execute(sa.text(f'create schema "{cls.schema}"'))
        admin.dispose()
        cls.engine = sa.create_engine(url, connect_args={"options": f"-csearch_path={cls.schema}"}, pool_size=8, max_overflow=4)
        Base.metadata.create_all(cls.engine)
        with cls.engine.begin() as c:
            c.execute(sa.text(
                f"CREATE FUNCTION \"{cls.schema}\".{FAULT_TRIGGER}() RETURNS trigger LANGUAGE plpgsql AS $fn$ "
                f"BEGIN RAISE EXCEPTION '{FAULT_MESSAGE}' USING ERRCODE = '57014'; END $fn$"
            ))
            c.execute(sa.text(
                f'CREATE TRIGGER {FAULT_TRIGGER} BEFORE UPDATE OF profile_links ON "{cls.schema}".career_profiles '
                f'FOR EACH ROW EXECUTE FUNCTION "{cls.schema}".{FAULT_TRIGGER}()'
            ))
        cls.Session = sessionmaker(bind=cls.engine)
        cls.key = _new_key()
        cls.a_sub = "pg-profile-a-" + uuid.uuid4().hex[:6]
        cls.b_sub = "pg-profile-b-" + uuid.uuid4().hex[:6]
        _seed(cls.Session, cls.a_sub, "Synthetic A", "London | synthetic-a@example.test", [GITHUB_A_SAVED])
        _seed(cls.Session, cls.b_sub, "Synthetic B", "Berlin | synthetic-b@example.test", [])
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
        cls.app = _app(cls.Session)
        cls.a = {"Authorization": "Bearer " + access_token(cls.key, cls.a_sub)}
        cls.b = {"Authorization": "Bearer " + access_token(cls.key, cls.b_sub)}

    @classmethod
    def tearDownClass(cls):
        for p in cls._patches:
            p.stop()
        with cls.engine.begin() as c:
            c.execute(sa.text(f'drop schema "{cls.schema}" cascade'))
        cls.engine.dispose()

    def setUp(self):
        self.client = TestClient(self.app, raise_server_exceptions=False)
        self._arm(False)
        self._reset(self.a_sub, "Synthetic A", "London | synthetic-a@example.test", [GITHUB_A_SAVED])
        self._reset(self.b_sub, "Synthetic B", "Berlin | synthetic-b@example.test", [])

    def _arm(self, on):
        with self.engine.begin() as c:
            c.execute(sa.text(f'ALTER TABLE "{self.schema}".career_profiles {"ENABLE" if on else "DISABLE"} TRIGGER {FAULT_TRIGGER}'))

    def _reset(self, sub, name, contact, links):
        db = self.Session()
        try:
            p = _profile_query(db, sub)
            p.display_name, p.contact_line, p.profile_links = name, contact, links
            db.commit()
        finally:
            db.close()

    def _state(self, sub):
        db = self.Session()
        try:
            p = _profile_query(db, sub)
            return {"display_name": p.display_name, "contact_line": p.contact_line, "links": p.profile_links}
        finally:
            db.close()

    def _put(self, headers, body, client=None):
        return (client or self.client).put("/api/career/profile", json=body, headers=headers)

    def test_a_a_failing_links_write_rolls_back_the_name_and_contact_sent_with_it(self):
        self._arm(True)
        before = self._state(self.a_sub)
        res = self._put(self.a, {"display_name": "Changed A", "contact_line": "Paris", "links": [LINKEDIN_A_IN]})
        self.assertEqual(self._state(self.a_sub), before, "a failed save changed the name or contact line it should not have")
        self.assertEqual(res.status_code, 503, res.text)
        self.assertIn(RETRY_WORDING, res.json().get("detail", ""))
        self.assertNotIn("Changed A", res.text)

    def test_b_control_the_same_save_succeeds_when_nothing_fails(self):
        res = self._put(self.a, {"display_name": "Changed A", "contact_line": "Paris", "links": [LINKEDIN_A_IN]})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self._state(self.a_sub), {"display_name": "Changed A", "contact_line": "Paris", "links": [LINKEDIN_A_SAVED]})
        self.assertEqual(res.json()["links"], [LINKEDIN_A_SAVED])

    def test_c_control_a_header_only_save_keeps_the_saved_links_with_the_fault_armed(self):
        self._arm(True)
        res = self._put(self.a, {"display_name": "Changed A", "contact_line": "Paris"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self._state(self.a_sub), {"display_name": "Changed A", "contact_line": "Paris", "links": [GITHUB_A_SAVED]})
        self.assertEqual(res.json()["links"], [GITHUB_A_SAVED])

    def test_d_an_intentional_clear_that_fails_keeps_the_saved_links(self):
        self._arm(True)
        before = self._state(self.a_sub)
        res = self._put(self.a, {"display_name": "Changed A", "contact_line": "Paris", "links": []})
        self.assertEqual(self._state(self.a_sub), before, "a failed clear changed the saved links or the header")
        self.assertEqual(res.status_code, 503, res.text)

    def test_e_member_a_failing_saves_do_not_touch_member_b(self):
        b_before = self._state(self.b_sub)
        self._arm(True)
        self._put(self.a, {"display_name": "Changed A", "contact_line": "Paris", "links": [LINKEDIN_A_IN]})
        self.assertEqual(self._state(self.b_sub), b_before)
        self._arm(False)
        res = self._put(self.b, {"display_name": "Changed B", "contact_line": "Oslo", "links": [GITHUB_A_IN]})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self._state(self.a_sub), {"display_name": "Synthetic A", "contact_line": "London | synthetic-a@example.test", "links": [GITHUB_A_SAVED]})
        self.assertEqual(self._state(self.b_sub)["display_name"], "Changed B")

    def test_f_a_retry_after_the_fault_clears_applies_the_save_once(self):
        payload = {"display_name": "Retry A", "contact_line": "Rome", "links": [LINKEDIN_A_IN, GITHUB_A_IN]}
        expected = {"display_name": "Retry A", "contact_line": "Rome", "links": [LINKEDIN_A_SAVED, GITHUB_A_SAVED]}
        self._arm(True)
        self.assertEqual(self._put(self.a, payload).status_code, 503)
        self._arm(False)
        first = self._put(self.a, payload)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(self._state(self.a_sub), expected)
        second = self._put(self.a, payload)
        self.assertEqual(second.status_code, 200, second.text)
        self.assertEqual(self._state(self.a_sub), expected)

    def test_g_concurrent_combined_saves_end_in_one_requests_complete_state(self):
        self._arm(False)
        for r in range(6):
            first = {"display_name": f"Round {r} first", "contact_line": f"City {r} first",
                     "links": [{"kind": "website", "url": f"first{r}.example.test"}]}
            second = {"display_name": f"Round {r} second", "contact_line": f"City {r} second",
                      "links": [{"kind": "website", "url": f"second{r}.example.test"}]}
            allowed = [
                {"display_name": f"Round {r} {tag}", "contact_line": f"City {r} {tag}",
                 "links": [{"kind": "website", "label": None, "url": f"https://{tag}{r}.example.test"}]}
                for tag in ("first", "second")
            ]
            barrier = threading.Barrier(2)
            results = {}

            def send(tag, body):
                client = TestClient(self.app, raise_server_exceptions=False)
                barrier.wait(timeout=20)
                results[tag] = self._put(self.a, body, client=client)

            threads = [threading.Thread(target=send, args=("first", first)), threading.Thread(target=send, args=("second", second))]
            for t in threads:
                t.start()
            for t in threads:
                t.join(timeout=60)
                self.assertFalse(t.is_alive(), "a save request did not finish")
            for tag in ("first", "second"):
                self.assertEqual(results[tag].status_code, 200, results[tag].text)
            self.assertIn(self._state(self.a_sub), allowed, f"round {r} ended in a mix of two saves")


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class ProfileSaveBeforeMigration0013(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = "c52_profile_0013_" + uuid.uuid4().hex[:10]
        url = URL.replace("postgresql://", "postgresql+psycopg://", 1)
        admin = sa.create_engine(url)
        with admin.begin() as c:
            c.execute(sa.text(f'create schema "{cls.schema}"'))
        admin.dispose()
        cls.engine = sa.create_engine(url, connect_args={"options": f"-csearch_path={cls.schema}"}, pool_size=4, max_overflow=2)
        Base.metadata.create_all(cls.engine)
        cls.Session = sessionmaker(bind=cls.engine)
        cls.key = _new_key()
        cls.a_sub = "pg-profile-0013-" + uuid.uuid4().hex[:6]
        _seed(cls.Session, cls.a_sub, "Synthetic A", "London", None)
        # Seeded first, then the column is removed: this is the schema of a database where migration 0013 is not applied.
        with cls.engine.begin() as c:
            c.execute(sa.text(f'ALTER TABLE "{cls.schema}".career_profiles DROP COLUMN profile_links'))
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
        cls.app = _app(cls.Session)
        cls.a = {"Authorization": "Bearer " + access_token(cls.key, cls.a_sub)}

    @classmethod
    def tearDownClass(cls):
        for p in cls._patches:
            p.stop()
        with cls.engine.begin() as c:
            c.execute(sa.text(f'drop schema "{cls.schema}" cascade'))
        cls.engine.dispose()

    def _basics(self):
        db = self.Session()
        try:
            p = _profile_query(db, self.a_sub)
            return (p.display_name, p.contact_line)
        finally:
            db.close()

    def test_a_a_combined_save_is_refused_as_not_upgraded_and_saves_neither_part(self):
        client = TestClient(self.app, raise_server_exceptions=False)
        before = self._basics()
        res = client.put("/api/career/profile", json={"display_name": "Changed A", "contact_line": "Paris",
                                                       "links": [GITHUB_A_IN]}, headers=self.a)
        self.assertEqual(self._basics(), before, "a refused combined save changed the name or contact line")
        self.assertEqual(res.status_code, 503, res.text)
        self.assertIn(NOT_UPGRADED_WORDING, res.json().get("detail", ""))

    def test_b_control_a_header_only_save_still_saves_before_migration_0013(self):
        client = TestClient(self.app, raise_server_exceptions=False)
        res = client.put("/api/career/profile", json={"display_name": "Changed A", "contact_line": "Paris"}, headers=self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self._basics(), ("Changed A", "Paris"))
        self.assertIsNone(res.json()["links"])


if __name__ == "__main__":
    unittest.main()
