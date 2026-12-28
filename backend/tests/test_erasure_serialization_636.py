"""Serialized sign-in and account erasure for one person (#636, the P1 on the #635 candidate). Fictional identities, real signed tokens.

Part 1 runs on any database (in-memory SQLite): the ordering of the per-person lock, its no-op on SQLite, and the retry after a
lost insert race. SQLite cannot show the race itself.

Part 2 runs on PostgreSQL with independent sessions, threads and controlled barriers. It runs only against a throwaway database
named in CT_TEST_LOCAL_PG_URL: a loopback host, a database name that contains "test", and no production marker. Anything else is
refused. Without the variable every Part 2 test reports NOT RUN. This is not the C-52 self-hosted gate and does not use its founder
confirmation. No real member data, provider or cloud service is used.

Run from backend/ (for example, against a disposable local PostgreSQL 18 database):
    CT_TEST_LOCAL_PG_URL=postgresql+psycopg://USER:PASSWORD@127.0.0.1:5432/ct_636_test python -m unittest tests.test_erasure_serialization_636 -v
"""
import os
import threading
import time
import unittest
import uuid
from datetime import datetime, timezone
from unittest import mock

import sqlalchemy as sa
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

import auth.dependencies as deps
from auth import erasure as erasure_mod
from career.routes import router
from db import Base, get_db_session
from models import AccountErasureMarker, CareerProfile, User
from tests.test_ownership import CLIENT, GOOD_JWK, POOL, REGION, OwnershipTestCase, SUB_A, SUB_B, bearer, make_token

ERASE = {"confirm": "DELETE"}


def fresh_token(sub, auth_time=None):
    """A sign-in stamped now (or at auth_time), so it is fresh once any erasure is older than that second."""
    now = int(time.time())
    return bearer(make_token(sub, auth_time=now if auth_time is None else auth_time, iat=now))


def old_token(sub):
    """A sign-in authenticated ten minutes ago: still valid by its own signature and clock, but before any erasure made now."""
    now = int(time.time())
    return bearer(make_token(sub, auth_time=now - 600, iat=now - 600, exp=now + 3000))


def title_of(sub):
    return "Role " + sub[-6:]


def assert_signed_in(testcase, res):
    """Signed in and provisioned, but the person has no Career Profile yet: the route answers 404, never 401."""
    testcase.assertEqual(res.status_code, 404, res.text)
    testcase.assertIn("Career Profile yet", res.text)


# -- Part 1: any database -----------------------------------------------------------------------------------------------------------

class IdentityLockOnSqlite(OwnershipTestCase):
    def user_rows(self, sub):
        with self.Session() as s:
            return s.query(User).filter(User.cognito_sub == sub).count()

    def test_identity_lock_is_taken_before_the_marker_is_read(self):
        order = []
        real_lock, real_marker = erasure_mod.lock_identity, deps.active_erasure_time

        def lock(db, cognito_sub):
            order.append("lock")
            return real_lock(db, cognito_sub)

        def marker(db, cognito_sub, now=None):
            order.append("marker")
            return real_marker(db, cognito_sub, now)

        with mock.patch.object(erasure_mod, "lock_identity", lock), mock.patch.object(deps, "active_erasure_time", marker):
            res = self.call("GET", "/experiences", self.a)
        assert_signed_in(self, res)
        self.assertEqual(order[:2], ["lock", "marker"])

    def test_erasure_takes_the_identity_lock_before_it_writes(self):
        order = []
        real_lock, real_record = erasure_mod.lock_identity, erasure_mod.record_erasure

        def lock(db, cognito_sub):
            order.append("lock")
            return real_lock(db, cognito_sub)

        def record(db, cognito_sub, when):
            order.append("record")
            return real_record(db, cognito_sub, when)

        with mock.patch.object(erasure_mod, "lock_identity", lock), mock.patch.object(erasure_mod, "record_erasure", record):
            res = self.call("POST", "/account/delete", self.a, json=ERASE)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertIn("record", order)
        self.assertIn("lock", order[: order.index("record")], "the erasure wrote before it took the identity lock")

    def test_identity_lock_is_not_taken_on_sqlite(self):
        session = self.Session()
        engine = session.get_bind()
        statements = []

        def capture(conn, cursor, statement, parameters, context, executemany):
            statements.append(statement)

        event.listen(engine, "before_cursor_execute", capture)
        try:
            erasure_mod.lock_identity(session, SUB_A)
        finally:
            event.remove(engine, "before_cursor_execute", capture)
            session.close()
        self.assertEqual([s for s in statements if "advisory" in s.lower()], [])

    def test_identity_lock_keys_are_stable_signed_64_bit_and_separate_identities(self):
        key_a = erasure_mod.identity_lock_key(SUB_A)
        self.assertEqual(key_a, erasure_mod.identity_lock_key(SUB_A))
        self.assertNotEqual(key_a, erasure_mod.identity_lock_key(SUB_B))
        for key in (key_a, erasure_mod.identity_lock_key(SUB_B)):
            self.assertTrue(-(2 ** 63) <= key < 2 ** 63)
        marker_digest_prefix = int.from_bytes(bytes.fromhex(erasure_mod.subject_digest(SUB_A))[:8], "big", signed=True)
        self.assertNotEqual(key_a, marker_digest_prefix, "the lock key must not be the marker digest")

    def _lost_insert_race(self):
        """The first commit of a new account loses to another request, which inserts the row and commits first."""
        real_commit = Session.commit
        commits = {"n": 0}

        def flaky_commit(session):
            commits["n"] += 1
            if commits["n"] == 1:
                other = self.Session()
                other.add(User(cognito_sub=SUB_A))
                other.commit()
                other.close()
                raise IntegrityError("INSERT INTO users", {}, Exception("duplicate key value"))
            return real_commit(session)

        return mock.patch.object(Session, "commit", flaky_commit)

    def test_a_lost_insert_race_with_no_marker_still_signs_the_person_in_once(self):
        with self._lost_insert_race():
            res = self.call("GET", "/experiences", self.a)
        assert_signed_in(self, res)
        self.assertEqual(self.user_rows(SUB_A), 1)

    def test_a_lost_insert_race_is_checked_again_under_a_new_lock_and_refused_when_a_marker_now_applies(self):
        checks = iter([None, datetime.now(timezone.utc)])  # the marker appears between the first check and the retry

        def marker(db, cognito_sub, now=None):
            return next(checks)

        with self._lost_insert_race(), mock.patch.object(deps, "active_erasure_time", marker):
            res = self.call("GET", "/experiences", self.a)
        self.assertEqual(res.status_code, 401, res.text)
        self.assertEqual(self.user_rows(SUB_A), 1, "only the other request's row exists; this request created nothing")


# -- Part 2: PostgreSQL, real sessions and threads ------------------------------------------------------------------------------------

LOOPBACK = ("127.0.0.1", "localhost", "::1")
PRODUCTION_MARKERS = ("prod", "production", "render")


def _local_pg_url():
    raw = os.environ.get("CT_TEST_LOCAL_PG_URL", "").strip()
    if not raw:
        return None, "NOT RUN: CT_TEST_LOCAL_PG_URL is not set (a loopback PostgreSQL test database; see the module docstring)."
    if raw.startswith("postgresql://"):
        raw = "postgresql+psycopg://" + raw[len("postgresql://"):]
    try:
        url = sa.engine.make_url(raw)
    except Exception:
        return None, "REFUSED: CT_TEST_LOCAL_PG_URL could not be parsed."
    if url.drivername != "postgresql+psycopg":
        return None, "REFUSED: CT_TEST_LOCAL_PG_URL is not a PostgreSQL URL."
    if (url.host or "").lower() not in LOOPBACK:
        return None, "REFUSED: CT_TEST_LOCAL_PG_URL must name a loopback host."
    name = (url.database or "").lower()
    if "test" not in name or any(marker in name for marker in PRODUCTION_MARKERS):
        return None, "REFUSED: the database must be a throwaway database whose name contains test."
    return url, ""


PG_URL, PG_SKIP_REASON = _local_pg_url()


class Barrier:
    """Pauses the first request whose database session carries `role`, at the point the test chooses, until the test releases it."""

    def __init__(self, role):
        self.role = role
        self.reached = threading.Event()
        self.release = threading.Event()
        self._armed = True

    def pause(self, db):
        if self._armed and db.info.get("role") == self.role:
            self._armed = False
            self.reached.set()
            if not self.release.wait(60):
                raise RuntimeError("the test barrier was never released")


class Call:
    """One request on its own thread, so the test can pause it, observe the database and resume it. Errors are kept, never swallowed."""

    def __init__(self, fn):
        self._fn = fn
        self.result = None
        self.error = None
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        try:
            self.result = self._fn()
        except BaseException as exc:
            self.error = exc

    def start(self):
        self._thread.start()
        return self

    def done(self):
        return not self._thread.is_alive()

    def join(self, timeout=30):
        self._thread.join(timeout)
        return self


def _pause_after_marker(barrier):
    """Pause right after the marker is read, before the account is looked up (the P1 window)."""
    real = deps.active_erasure_time

    def wrapper(db, cognito_sub, now=None):
        result = real(db, cognito_sub, now)
        barrier.pause(db)
        return result

    return mock.patch.object(deps, "active_erasure_time", wrapper)


def _pause_after_erasure_writes(barrier):
    """Pause after the erasure has deleted and recorded its marker, before it commits."""
    real = erasure_mod.record_erasure

    def wrapper(db, cognito_sub, when):
        real(db, cognito_sub, when)
        barrier.pause(db)

    return mock.patch.object(erasure_mod, "record_erasure", wrapper)


def _fail_after_erasure_writes():
    real = erasure_mod.record_erasure

    def wrapper(db, cognito_sub, when):
        real(db, cognito_sub, when)
        raise RuntimeError("injected failure after the erasure writes")

    return mock.patch.object(erasure_mod, "record_erasure", wrapper)


def _patches():
    return [
        mock.patch.object(deps, "COGNITO_REGION", REGION),
        mock.patch.object(deps, "COGNITO_USER_POOL_ID", POOL),
        mock.patch.object(deps, "COGNITO_APP_CLIENT_ID", CLIENT),
        mock.patch.object(deps, "_jwks_cache", {"keys": [GOOD_JWK]}),
        mock.patch.object(deps, "_fetch_jwks", lambda: {"keys": [GOOD_JWK]}),
    ]


@unittest.skipUnless(PG_URL is not None, PG_SKIP_REASON)
class SerializedErasureOnPostgres(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = "ct636_" + uuid.uuid4().hex[:10]
        cls.admin = sa.create_engine(PG_URL, pool_size=2)
        with cls.admin.begin() as c:
            c.execute(sa.text(f'CREATE SCHEMA "{cls.schema}"'))
        cls.engine = sa.create_engine(PG_URL, connect_args={"options": f"-csearch_path={cls.schema}"}, pool_size=12, max_overflow=8)
        Base.metadata.create_all(cls.engine)
        cls.Session = sessionmaker(bind=cls.engine)
        cls._patch_objects = _patches()
        for patch in cls._patch_objects:
            patch.start()

    @classmethod
    def tearDownClass(cls):
        for patch in cls._patch_objects:
            patch.stop()
        cls.engine.dispose()
        with cls.admin.begin() as c:
            c.execute(sa.text(f'DROP SCHEMA "{cls.schema}" CASCADE'))
        cls.admin.dispose()

    # -- helpers ---------------------------------------------------------------------------------------------------------------------
    def client(self, role):
        """A client whose every request gets its own database session, tagged with `role` for the barriers."""
        app = FastAPI()
        app.include_router(router, prefix="/api/career")

        def session():
            s = self.Session()
            s.info["role"] = role
            try:
                yield s
            finally:
                s.close()

        app.dependency_overrides[get_db_session] = session
        return TestClient(app, raise_server_exceptions=False)

    def new_sub(self):
        return "pg-636-" + uuid.uuid4().hex[:12]

    def seed(self, sub):
        c = self.client("seed")
        self.assertEqual(c.post("/api/career/consent", headers=fresh_token(sub)).status_code, 200)
        r = c.post("/api/career/experiences", headers=fresh_token(sub), json={"title": title_of(sub), "organization": "Org"})
        self.assertEqual(r.status_code, 200, r.text)

    def user_rows(self, sub):
        with self.Session() as s:
            return s.query(User).filter(User.cognito_sub == sub).count()

    def profile_rows(self, sub):
        with self.Session() as s:
            return s.query(CareerProfile).join(User).filter(User.cognito_sub == sub).count()

    def marker_rows(self, sub):
        with self.Session() as s:
            return s.query(AccountErasureMarker).filter_by(subject_digest=erasure_mod.subject_digest(sub)).count()

    def marker_time(self, sub):
        with self.Session() as s:
            return s.query(AccountErasureMarker).filter_by(subject_digest=erasure_mod.subject_digest(sub)).one().erased_at

    def advisory_waiters(self):
        with self.admin.connect() as c:
            return c.execute(sa.text(
                "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() "
                "AND wait_event_type = 'Lock' AND wait_event = 'advisory'"
            )).scalar()

    @staticmethod
    def wait_until(condition, timeout):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if condition():
                return True
            time.sleep(0.05)
        return condition()

    def assert_waits_for_the_identity_lock(self, call, message):
        """The call must be waiting on a transaction-level advisory lock (not finished) within 10 seconds."""
        observed = self.wait_until(lambda: call.done() or self.advisory_waiters() >= 1, 10)
        self.assertTrue(observed and not call.done(), message)

    def get_experiences(self, who, token):
        return Call(lambda: self.client(who).get("/api/career/experiences", headers=token)).start()

    def erase(self, who, token):
        return Call(lambda: self.client(who).post("/api/career/account/delete", headers=token, json=ERASE)).start()

    # -- scenarios ---------------------------------------------------------------------------------------------------------------------
    def test_1_an_old_request_paused_after_its_marker_check_holds_back_the_erasure(self):
        sub = self.new_sub()
        self.seed(sub)
        old = old_token(sub)
        barrier = Barrier("old")
        with _pause_after_marker(barrier):
            old_call = self.get_experiences("old", old)
            self.assertTrue(barrier.reached.wait(30), "the old request never reached its marker check")
            erase_call = self.erase("erase", fresh_token(sub))
            try:
                self.assert_waits_for_the_identity_lock(
                    erase_call,
                    "the erasure committed while the old request was paused after its marker check: the two are not serialized",
                )
            finally:
                barrier.release.set()
                old_call.join()
                erase_call.join()
        self.assertIsNone(old_call.error)
        self.assertIsNone(erase_call.error)
        self.assertEqual(old_call.result.status_code, 200, old_call.result.text)  # ordered before the erasure, so it may act
        self.assertIn(title_of(sub), old_call.result.text)
        self.assertEqual(erase_call.result.status_code, 200, erase_call.result.text)
        self.assertEqual(self.user_rows(sub), 0)
        self.assertEqual(self.profile_rows(sub), 0)
        again = self.client("late").get("/api/career/experiences", headers=old)
        self.assertEqual(again.status_code, 401, again.text)
        self.assertEqual(self.user_rows(sub), 0, "the refused old token must not re-create the account")

    def test_2_an_old_request_for_a_person_with_no_account_row_cannot_provision_after_an_erasure(self):
        sub = self.new_sub()  # no account row yet, so nothing for an erasure to find
        old = old_token(sub)
        barrier = Barrier("old")
        with _pause_after_marker(barrier):
            old_call = self.get_experiences("old", old)
            self.assertTrue(barrier.reached.wait(30), "the old request never reached its marker check")
            erase_call = self.erase("erase", fresh_token(sub))
            try:
                self.assert_waits_for_the_identity_lock(
                    erase_call,
                    "the erasure ran while an old request, with no account row, was paused after its marker check",
                )
            finally:
                barrier.release.set()
                old_call.join()
                erase_call.join()
        self.assertIsNone(old_call.error)
        self.assertIsNone(erase_call.error)
        assert_signed_in(self, old_call.result)  # provisioned before the erasure, so allowed
        self.assertEqual(erase_call.result.status_code, 200, erase_call.result.text)
        self.assertEqual(self.user_rows(sub), 0)
        again = self.client("late").get("/api/career/experiences", headers=old)
        self.assertEqual(again.status_code, 401, again.text)
        self.assertEqual(self.user_rows(sub), 0, "the refused old token must not provision an account after the erasure")

    def test_3_an_old_request_during_an_erasure_waits_and_is_then_refused_with_nothing_provisioned(self):
        sub = self.new_sub()
        self.seed(sub)
        old = old_token(sub)
        barrier = Barrier("erase")
        with _pause_after_erasure_writes(barrier):
            erase_call = self.erase("erase", fresh_token(sub))
            self.assertTrue(barrier.reached.wait(30), "the erasure never reached its writes")
            old_call = self.get_experiences("old", old)
            try:
                self.assert_waits_for_the_identity_lock(
                    old_call,
                    "the old request read the account while an erasure of that account was still uncommitted",
                )
            finally:
                barrier.release.set()
                erase_call.join()
                old_call.join()
        self.assertIsNone(erase_call.error)
        self.assertIsNone(old_call.error)
        self.assertEqual(erase_call.result.status_code, 200, erase_call.result.text)
        self.assertEqual(old_call.result.status_code, 401, old_call.result.text)
        self.assertNotIn(title_of(sub), old_call.result.text)
        self.assertEqual(self.user_rows(sub), 0)
        self.assertEqual(self.profile_rows(sub), 0)
        # A fresh, intentional sign-in after the erasure works and restores nothing; the old token stays refused.
        erased_at = self.marker_time(sub)
        reentry = fresh_token(sub, auth_time=int(erased_at.timestamp()) + 1)
        late = self.client("late")
        new_title = "Role after fresh sign-in " + sub[-6:]
        self.assertEqual(late.post("/api/career/consent", headers=reentry).status_code, 200)
        self.assertEqual(late.post("/api/career/experiences", headers=reentry, json={"title": new_title, "organization": "Org"}).status_code, 200)
        again = late.get("/api/career/experiences", headers=old)
        self.assertEqual(again.status_code, 401, again.text)
        self.assertNotIn(new_title, again.text, "the old session must not see the new account's data")
        self.assertEqual(self.marker_rows(sub), 1)

    def test_4_a_failed_erasure_rolls_back_everything_and_leaves_the_person_usable(self):
        sub = self.new_sub()
        self.seed(sub)
        old = old_token(sub)
        with _fail_after_erasure_writes():
            res = self.client("erase").post("/api/career/account/delete", headers=fresh_token(sub), json=ERASE)
        self.assertGreaterEqual(res.status_code, 500, res.text)
        self.assertNotIn(title_of(sub), res.text)
        self.assertEqual(self.marker_rows(sub), 0)
        self.assertEqual(self.user_rows(sub), 1)
        self.assertEqual(self.profile_rows(sub), 1)
        # The failed erasure must not leave the person locked: the still-valid pre-erasure sign-in works again, at once.
        call = self.get_experiences("late", old)
        self.assertTrue(call.join(20).done(), "a request for the same person waited on a lock that a failed erasure left behind")
        self.assertEqual(call.result.status_code, 200, call.result.text)
        self.assertIn(title_of(sub), call.result.text)

    def test_5_erasing_one_member_does_not_wait_for_another_members_request(self):
        a, b = self.new_sub(), self.new_sub()
        self.seed(a)
        self.seed(b)
        barrier = Barrier("old")
        with _pause_after_marker(barrier):
            old_a = self.get_experiences("old", old_token(a))
            self.assertTrue(barrier.reached.wait(30), "member A's request never reached its marker check")
            try:
                erase_b = self.erase("erase", fresh_token(b))
                self.assertTrue(erase_b.join(15).done(), "erasing member B waited for member A's request")
                self.assertEqual(erase_b.result.status_code, 200, erase_b.result.text)
            finally:
                barrier.release.set()
                old_a.join()
        self.assertEqual(old_a.result.status_code, 200, old_a.result.text)
        self.assertIn(title_of(a), old_a.result.text)
        self.assertEqual(self.user_rows(a), 1)
        self.assertEqual(self.user_rows(b), 0)

    def test_6_two_first_requests_from_one_new_person_create_exactly_one_account(self):
        sub = self.new_sub()
        token = fresh_token(sub)
        barrier = Barrier("first")
        with _pause_after_marker(barrier):
            first = self.get_experiences("first", token)
            self.assertTrue(barrier.reached.wait(30), "the first request never reached its marker check")
            second = self.get_experiences("second", token)
            try:
                self.wait_until(lambda: second.done() or self.advisory_waiters() >= 1, 10)
            finally:
                barrier.release.set()
                first.join()
                second.join()
        self.assertIsNone(first.error)
        self.assertIsNone(second.error)
        assert_signed_in(self, first.result)
        assert_signed_in(self, second.result)
        self.assertEqual(self.user_rows(sub), 1)

    def test_7_a_second_erasure_made_with_an_old_token_is_refused_after_the_first_commits(self):
        sub = self.new_sub()
        self.seed(sub)
        barrier = Barrier("erase")
        with _pause_after_erasure_writes(barrier):
            first = self.erase("erase", fresh_token(sub))
            self.assertTrue(barrier.reached.wait(30), "the first erasure never reached its writes")
            second = self.erase("erase-again", old_token(sub))
            try:
                self.assert_waits_for_the_identity_lock(second, "a second erasure ran while the first was still uncommitted")
            finally:
                barrier.release.set()
                first.join()
                second.join()
        self.assertIsNone(first.error)
        self.assertIsNone(second.error)
        self.assertEqual(first.result.status_code, 200, first.result.text)
        self.assertEqual(second.result.status_code, 401, second.result.text)
        self.assertEqual(self.user_rows(sub), 0)
        self.assertEqual(self.marker_rows(sub), 1)


if __name__ == "__main__":
    unittest.main()
