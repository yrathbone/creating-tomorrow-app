"""Account deletion under concurrency and stale sign-ins (#638): the two findings of the independent review of the #636 candidate.

P1 (liveness). A request that waited for a person's identity lock had no bound, and the erasure route ran on the event loop, so one
waiting erasure stalled every other request on a single worker. Now the wait is bounded, the erasure route runs in the thread pool,
and a waiter that runs out of time fails closed: it rolls back, deletes nothing and records nothing.

P2 (stale identity and token). The erasure checked its sign-in before the lock was taken again. A provisioning commit in between
releases the lock, so an erasure and a fresh re-entry could commit in the gap, and the old request could then record a marker from
its stale identity and report success. Now the erasure route checks the verified token and the live account again under the lock,
and refuses a stale sign-in with nothing moved.

Part 1 runs on any database (in-memory SQLite): the lock wrapper, the lock-timeout mapping, the route refusals and the revalidation
rules. Part 2 runs only against a throwaway PostgreSQL database named in CT_TEST_LOCAL_PG_URL (the same guard as
tests/test_erasure_serialization_636.py). It uses real sessions and real advisory locks, one event loop shared by every request on
the same client, and barriers that pause a request at the exact point each finding describes. Without the variable every Part 2
test reports NOT RUN. Not the C-52 self-hosted gate. No real member data, provider or cloud service is used.

Run from backend/ against a disposable local PostgreSQL database:
    CT_TEST_LOCAL_PG_URL=postgresql+psycopg://USER:PASSWORD@127.0.0.1:5432/ct_638_test python -m unittest tests.test_erasure_lifecycle_638 -v
"""
import inspect
import time
import unittest
import uuid
from datetime import timedelta
from types import SimpleNamespace
from unittest import mock

import sqlalchemy as sa
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

import auth.dependencies as deps
from auth import erasure as erasure_mod
from career import routes
from career.routes import router
from db import Base, get_db_session
from models import AccountErasureMarker, CareerProfile, User
from tests.test_erasure_serialization_636 import (  # helpers only: importing the TestCase classes would run them a second time
    Barrier,
    Call,
    _local_pg_url,
    _patches,
    _pause_after_marker,
    fresh_token,
    old_token,
    title_of,
)
from tests.test_ownership import OwnershipTestCase, SUB_A, bearer, make_token

ERASE = {"confirm": "DELETE"}
PG_URL, PG_SKIP_REASON = _local_pg_url()


def as_role(headers, role):
    """Tags a request with the role its database session carries, so a barrier can pause exactly that request."""
    return {**headers, "x-role": role}


def signed_in_at(sub, auth_time):
    """A signed access token whose authenticated time is `auth_time` (whole seconds)."""
    now = int(time.time())
    return bearer(make_token(sub, auth_time=auth_time, iat=now, exp=now + 3000))


def same_instant(a, b):
    return erasure_mod._as_utc(a) == erasure_mod._as_utc(b)


def _pause_before_the_routes_lock(barrier):
    """Pause a request at the start of its erasure route. Its sign-in has provisioned the account and released the lock by then,
    which is the gap P2 describes. The sign-in's own lock is call 1 of the request; the route's is call 2."""
    real = erasure_mod.lock_identity

    def wrapper(db, cognito_sub):
        calls = db.info["lock_calls"] = db.info.get("lock_calls", 0) + 1
        if calls == 2:
            barrier.pause(db)
        return real(db, cognito_sub)

    return mock.patch.object(erasure_mod, "lock_identity", wrapper)


# -- Part 1: any database ----------------------------------------------------------------------------------------------------------------

class _FakeDriverError(Exception):
    """Stands in for the driver's error, carrying the SQLSTATE the way psycopg does."""

    def __init__(self, sqlstate):
        super().__init__(sqlstate)
        self.sqlstate = sqlstate


class _Scalar:
    def __init__(self, value=None):
        self._value = value

    def scalar(self):
        return self._value


class FakePostgresSession:
    """Records the statements lock_identity sends. The advisory lock fails with `lock_error` when one is given."""

    def __init__(self, lock_error=None, lock_timeout="0"):
        self.statements = []
        self.lock_error = lock_error
        self.lock_timeout = lock_timeout

    def get_bind(self):
        return SimpleNamespace(dialect=SimpleNamespace(name="postgresql"))

    def execute(self, statement, params=None):
        sql = str(statement)
        self.statements.append((sql, dict(params or {})))
        if "current_setting('lock_timeout')" in sql:
            return _Scalar(self.lock_timeout)
        if "pg_advisory_xact_lock" in sql and self.lock_error:
            raise OperationalError(sql, params, _FakeDriverError(self.lock_error))
        return _Scalar()


class BoundedWaitAndRevalidationOnAnyDatabase(OwnershipTestCase):
    def sub(self):
        return "sqlite-638-" + uuid.uuid4().hex[:10]

    def raw(self):
        """A client that returns a 500 instead of raising, so a server error is an assertion failure, not an exception."""
        return TestClient(self.client.app, raise_server_exceptions=False)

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

    def seed(self, sub):
        self.onboard(fresh_token(sub))
        r = self.call("POST", "/experiences", fresh_token(sub), json={"title": title_of(sub), "organization": "Org"})
        self.assertEqual(r.status_code, 200, r.text)

    # -- the lock wrapper: a bounded wait, restored afterwards, and a timeout that is recognized as one ------------------------------

    def test_the_lock_wait_is_bounded_for_the_lock_and_the_previous_bound_is_restored(self):
        db = FakePostgresSession(lock_timeout="0")
        erasure_mod.lock_identity(db, SUB_A)
        statements = [sql for sql, _ in db.statements]
        bound_at = next(i for i, sql in enumerate(statements) if "set_config('lock_timeout', :bound" in sql)
        lock_at = next(i for i, sql in enumerate(statements) if "pg_advisory_xact_lock" in sql)
        restore_at = next(i for i, sql in enumerate(statements) if "set_config('lock_timeout', :previous" in sql)
        self.assertLess(bound_at, lock_at, "the bound must be in place before the wait starts")
        self.assertLess(lock_at, restore_at, "the previous bound must come back only after the lock is held")
        params = dict(db.statements[bound_at][1])
        self.assertEqual(params["bound"], f"{erasure_mod.IDENTITY_LOCK_TIMEOUT_MS}ms")
        self.assertGreater(erasure_mod.IDENTITY_LOCK_TIMEOUT_MS, 0)
        self.assertEqual(dict(db.statements[restore_at][1])["previous"], "0")
        self.assertEqual(dict(db.statements[lock_at][1])["key"], erasure_mod.identity_lock_key(SUB_A))

    def test_a_wait_that_runs_out_is_an_identity_lock_timeout(self):
        with self.assertRaises(erasure_mod.IdentityLockTimeout):
            erasure_mod.lock_identity(FakePostgresSession(lock_error="55P03"), SUB_A)

    def test_any_other_lock_error_is_not_mistaken_for_a_timeout(self):
        with self.assertRaises(OperationalError):
            erasure_mod.lock_identity(FakePostgresSession(lock_error="40P01"), SUB_A)  # deadlock_detected

    def test_the_erasure_route_and_the_sign_in_are_plain_functions_so_their_waits_leave_the_event_loop_free(self):
        route = next(r for r in router.routes if getattr(r, "path", "").endswith("/account/delete"))
        self.assertFalse(inspect.iscoroutinefunction(route.endpoint), "an async erasure route waits on the event loop")
        self.assertFalse(inspect.iscoroutinefunction(deps.get_current_user))
        self.assertFalse(inspect.iscoroutinefunction(routes.delete_my_account))

    # -- sign-in and erasure fail closed when the lock wait runs out --------------------------------------------------------------------

    def test_a_sign_in_whose_lock_wait_runs_out_answers_503_and_provisions_nothing(self):
        sub = self.sub()
        with mock.patch.object(erasure_mod, "lock_identity", side_effect=erasure_mod.IdentityLockTimeout("test")):
            res = self.raw().get("/api/career/experiences", headers=fresh_token(sub))
        self.assertEqual(res.status_code, 503, res.text)
        self.assertEqual(self.user_rows(sub), 0)

    def test_an_erasure_whose_own_lock_wait_runs_out_answers_503_and_deletes_nothing(self):
        sub = self.sub()
        self.seed(sub)
        real = erasure_mod.lock_identity

        def time_out_on_the_routes_lock(db, cognito_sub):
            calls = db.info["lock_calls"] = db.info.get("lock_calls", 0) + 1
            if calls == 2:  # call 1 is the sign-in's; the account already exists, so the route's is the second
                raise erasure_mod.IdentityLockTimeout("test")
            return real(db, cognito_sub)

        with mock.patch.object(erasure_mod, "lock_identity", time_out_on_the_routes_lock):
            res = self.raw().request("POST", "/api/career/account/delete", headers=fresh_token(sub), json=ERASE)
        self.assertEqual(res.status_code, 503, res.text)
        self.assertIn("Nothing was deleted", res.text)
        self.assertEqual(self.profile_rows(sub), 1)
        self.assertEqual(self.user_rows(sub), 1)
        self.assertEqual(self.marker_rows(sub), 0)

    # -- revalidation under the lock (P2) -----------------------------------------------------------------------------------------------

    def test_a_stale_erasure_in_the_gap_after_provisioning_is_refused_and_moves_nothing(self):
        sub = self.sub()
        t1 = erasure_mod.utc_now() - timedelta(seconds=60)  # the erasure that commits in the gap
        stale = old_token(sub)  # signed in ten minutes ago: before that erasure
        real = erasure_mod.lock_identity

        def erased_and_re_entered_in_the_gap(db, cognito_sub):
            calls = db.info["lock_calls"] = db.info.get("lock_calls", 0) + 1
            if calls == 2:
                # what an erasure that committed in the gap, followed by a fresh re-entry, leaves behind
                db.query(User).filter_by(cognito_sub=cognito_sub).delete(synchronize_session=False)
                erasure_mod.record_erasure(db, cognito_sub, t1)
                db.commit()
                db.add(User(cognito_sub=cognito_sub))
                db.commit()
            return real(db, cognito_sub)

        with mock.patch.object(erasure_mod, "lock_identity", erased_and_re_entered_in_the_gap):
            res = self.raw().request("POST", "/api/career/account/delete", headers=stale, json=ERASE)
        self.assertEqual(res.status_code, 401, res.text)
        self.assertTrue(same_instant(self.marker_time(sub), t1), "the stale erasure moved the marker")
        self.assertEqual(self.user_rows(sub), 1, "only the re-entry account should exist")
        reentry = self.raw().get("/api/career/experiences", headers=signed_in_at(sub, int(t1.timestamp()) + 1))
        self.assertEqual(reentry.status_code, 404, reentry.text)  # signed in: the re-entry account has no Career Profile yet
        self.assertIn("Career Profile yet", reentry.text)
        self.assertEqual(self.raw().get("/api/career/experiences", headers=stale).status_code, 401)

    def test_revalidation_refuses_a_stale_sign_in_and_moves_nothing(self):
        sub = self.sub()
        t1 = erasure_mod.utc_now() - timedelta(seconds=60)
        with self.Session() as s:
            s.add(User(cognito_sub=sub))
            erasure_mod.record_erasure(s, sub, t1)
            s.commit()
            account_id = s.query(User.id).filter_by(cognito_sub=sub).scalar()
        before = self.marker_time(sub)
        with self.Session() as s:
            with self.assertRaises(erasure_mod.StaleSignIn):
                erasure_mod.revalidate_erasure_request(s, sub, {"auth_time": int(t1.timestamp()) - 10}, account_id)
        self.assertEqual(self.marker_time(sub), before)

    def test_revalidation_accepts_a_fresh_sign_in_for_the_live_account(self):
        sub = self.sub()
        t1 = erasure_mod.utc_now() - timedelta(seconds=60)
        with self.Session() as s:
            s.add(User(cognito_sub=sub))
            erasure_mod.record_erasure(s, sub, t1)
            s.commit()
            account_id = s.query(User.id).filter_by(cognito_sub=sub).scalar()
        with self.Session() as s:
            live = erasure_mod.revalidate_erasure_request(s, sub, {"auth_time": int(t1.timestamp()) + 1}, account_id)
            self.assertEqual(live.id, account_id)

    def test_revalidation_refuses_when_the_live_account_is_not_the_one_the_request_was_checked_against(self):
        sub = self.sub()
        with self.Session() as s:
            s.add(User(cognito_sub=sub))
            s.commit()
            live_id = s.query(User.id).filter_by(cognito_sub=sub).scalar()
        with self.Session() as s:
            with self.assertRaises(erasure_mod.StaleSignIn):
                erasure_mod.revalidate_erasure_request(s, sub, {"auth_time": int(time.time())}, live_id + 1000)
            self.assertIsNotNone(s.query(User).filter_by(cognito_sub=sub).one_or_none(), "the refusal must not touch the row")

    def test_revalidation_refuses_when_there_is_no_live_account_or_it_is_deleted(self):
        sub = self.sub()
        with self.Session() as s:
            with self.assertRaises(erasure_mod.StaleSignIn):
                erasure_mod.revalidate_erasure_request(s, sub, {"auth_time": int(time.time())}, 1)
        sub_deleted = self.sub()
        with self.Session() as s:
            s.add(User(cognito_sub=sub_deleted, deleted_at=erasure_mod.utc_now()))
            s.commit()
            account_id = s.query(User.id).filter_by(cognito_sub=sub_deleted).scalar()
        with self.Session() as s:
            with self.assertRaises(erasure_mod.StaleSignIn):
                erasure_mod.revalidate_erasure_request(s, sub_deleted, {"auth_time": int(time.time())}, account_id)

    def test_revalidation_refuses_when_there_is_no_verified_sign_in(self):
        sub = self.sub()
        with self.Session() as s:
            s.add(User(cognito_sub=sub))
            s.commit()
            account_id = s.query(User.id).filter_by(cognito_sub=sub).scalar()
        with self.Session() as s:
            with self.assertRaises(erasure_mod.StaleSignIn):
                erasure_mod.revalidate_erasure_request(s, sub, None, account_id)

    def test_a_fresh_erasure_still_erases_everything_on_any_database(self):
        sub = self.sub()
        self.seed(sub)
        res = self.raw().request("POST", "/api/career/account/delete", headers=fresh_token(sub), json=ERASE)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self.user_rows(sub), 0)
        self.assertEqual(self.profile_rows(sub), 0)
        self.assertEqual(self.marker_rows(sub), 1)


# -- Part 2: disposable PostgreSQL, real sessions, one shared event loop ----------------------------------------------------------------

@unittest.skipUnless(PG_URL is not None, PG_SKIP_REASON)
class ConcurrentDeletionOnPostgres(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = "ct638_" + uuid.uuid4().hex[:10]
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

    # -- helpers ------------------------------------------------------------------------------------------------------------------------

    def app(self):
        """One application for every request in a test. Each request's database session is tagged with its x-role header."""
        app = FastAPI()
        app.include_router(router, prefix="/api/career")

        @app.get("/probe")
        async def probe():  # runs on the event loop itself, so it can only be answered while that loop is free
            return {"alive": True}

        def session(request: Request):
            s = self.Session()
            s.info["role"] = request.headers.get("x-role", "")
            try:
                yield s
            finally:
                s.close()

        app.dependency_overrides[get_db_session] = session
        return app

    @staticmethod
    def raw(app):
        """A client with its own event loop, one per request: used where a test must not share a loop."""
        return TestClient(app, raise_server_exceptions=False)

    def new_sub(self):
        return "pg-638-" + uuid.uuid4().hex[:12]

    def seed(self, sub, app):
        c = self.raw(app)
        self.assertEqual(c.post("/api/career/consent", headers=as_role(fresh_token(sub), "seed")).status_code, 200)
        r = c.post("/api/career/experiences", headers=as_role(fresh_token(sub), "seed"), json={"title": title_of(sub), "organization": "Org"})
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

    @staticmethod
    def erase_request(app, headers):
        return Call(lambda: TestClient(app, raise_server_exceptions=False).post(
            "/api/career/account/delete", headers=as_role(headers, "erase"), json=ERASE)).start()

    # -- P1: liveness and bounded waits -------------------------------------------------------------------------------------------------

    def test_p1_a_the_event_loop_stays_live_while_an_erasure_route_waits_for_the_lock(self):
        """The deletion/provisioning sequence on one shared event loop. The delete's sign-in provisions the account and releases the
        lock; the delete route then takes the lock again. A holder takes the lock in that gap and keeps it. The route's wait must not
        hold the loop: a probe on the same loop must be answered while the erasure waits, and the erasure must give up on its bound."""
        sub = self.new_sub()  # no account row yet, so the delete's sign-in provisions one
        app = self.app()
        holder_paused = Barrier("holder")
        holders = []
        real = erasure_mod.lock_identity

        def hold_the_lock_in_the_gap(db, cognito_sub):
            calls = db.info["lock_calls"] = db.info.get("lock_calls", 0) + 1
            if db.info.get("role") == "delete" and calls == 2 and not holders:
                # the delete has provisioned and released the lock; a holder for the same person takes it now and keeps it
                holders.append(Call(lambda: self.raw(app).get("/api/career/experiences", headers=as_role(fresh_token(sub), "holder"))).start())
                holder_paused.reached.wait(30)
            return real(db, cognito_sub)

        deleting = probe = None
        with mock.patch.object(erasure_mod, "lock_identity", hold_the_lock_in_the_gap), _pause_after_marker(holder_paused), \
                mock.patch.object(erasure_mod, "IDENTITY_LOCK_TIMEOUT_MS", 1500, create=True):
            with TestClient(app, raise_server_exceptions=False) as shared:  # one event loop serves the delete and the probe
                deleting = Call(lambda: shared.post("/api/career/account/delete", headers=as_role(fresh_token(sub), "delete"), json=ERASE)).start()
                try:
                    waiting = self.wait_until(lambda: deleting.done() or self.advisory_waiters() >= 1, 10)
                    probe = Call(lambda: shared.get("/probe")).start()
                    probe.join(5)
                    answered_while_waiting = probe.done() and not deleting.done()
                    # the holder stays paused until the erasure has given up on its own bound (the margin is 10 seconds)
                    erased_within_bound = deleting.join(10).done()
                finally:
                    holder_paused.release.set()
                    for call in [deleting, probe] + holders:
                        if call is not None:
                            call.join(30)
        self.assertTrue(holders, "the holder never started in the gap")
        self.assertTrue(waiting, "the erasure route never waited for the identity lock")
        self.assertTrue(answered_while_waiting, "the event loop stalled: /probe was not answered while the erasure route waited for the identity lock")
        self.assertTrue(erased_within_bound, "the waiting erasure route did not give up within its bound")
        self.assertIsNone(deleting.error)
        self.assertEqual(deleting.result.status_code, 503, deleting.result.text)
        self.assertIn("Nothing was deleted", deleting.result.text)
        self.assertEqual(probe.result.status_code, 200)
        self.assertEqual(holders[0].result.status_code, 404, holders[0].result.text)  # signed in; no Career Profile yet
        self.assertEqual(self.user_rows(sub), 1, "the account the delete provisioned was touched")
        self.assertEqual(self.marker_rows(sub), 0)

    def test_p1_b_a_waiting_sign_in_is_bounded_and_fails_closed(self):
        sub = self.new_sub()
        app = self.app()
        self.seed(sub, app)
        holder_paused = Barrier("holder")
        holder = second = None
        with _pause_after_marker(holder_paused), mock.patch.object(erasure_mod, "IDENTITY_LOCK_TIMEOUT_MS", 1500, create=True):
            with TestClient(app, raise_server_exceptions=False) as shared:
                holder = Call(lambda: shared.get("/api/career/experiences", headers=as_role(fresh_token(sub), "holder"))).start()
                try:
                    self.assertTrue(holder_paused.reached.wait(30), "the holding request never reached its paused point")
                    second = Call(lambda: shared.get("/api/career/experiences", headers=as_role(fresh_token(sub), "second"))).start()
                    bounded = second.join(10).done()
                finally:
                    holder_paused.release.set()
                    for call in (holder, second):
                        if call is not None:
                            call.join(30)
        self.assertTrue(bounded, "a sign-in waiting for the identity lock was not bounded")
        self.assertIsNone(second.error)
        self.assertEqual(second.result.status_code, 503, second.result.text)
        self.assertEqual(holder.result.status_code, 200, holder.result.text)

    def test_p1_c_after_a_bounded_wait_nothing_is_left_behind_and_a_later_erasure_succeeds(self):
        sub = self.new_sub()
        app = self.app()
        self.seed(sub, app)
        holder_paused = Barrier("holder")
        holder = erase = None
        with _pause_after_marker(holder_paused), mock.patch.object(erasure_mod, "IDENTITY_LOCK_TIMEOUT_MS", 1500, create=True):
            with TestClient(app, raise_server_exceptions=False) as shared:
                holder = Call(lambda: shared.get("/api/career/experiences", headers=as_role(fresh_token(sub), "holder"))).start()
                try:
                    self.assertTrue(holder_paused.reached.wait(30), "the holding request never reached its paused point")
                    erase = Call(lambda: shared.post("/api/career/account/delete", headers=as_role(fresh_token(sub), "erase"), json=ERASE)).start()
                    bounded = erase.join(10).done()
                    self.assertTrue(bounded, "the waiting erasure was not bounded")
                    self.assertEqual(erase.result.status_code, 503, erase.result.text)
                    self.assertEqual(self.profile_rows(sub), 1)
                    self.assertEqual(self.marker_rows(sub), 0)
                finally:
                    holder_paused.release.set()
                    for call in (holder, erase):
                        if call is not None:
                            call.join(30)
        self.assertEqual(holder.result.status_code, 200, holder.result.text)
        later = self.raw(app).post("/api/career/account/delete", headers=as_role(fresh_token(sub), "later"), json=ERASE)
        self.assertEqual(later.status_code, 200, later.text)
        self.assertEqual(self.user_rows(sub), 0)
        self.assertEqual(self.profile_rows(sub), 0)
        self.assertEqual(self.marker_rows(sub), 1)

    def test_p1_d_without_contention_the_erasure_and_the_probe_both_complete_on_the_shared_loop(self):
        sub = self.new_sub()
        app = self.app()
        self.seed(sub, app)
        with TestClient(app, raise_server_exceptions=False) as shared:
            erase = Call(lambda: shared.post("/api/career/account/delete", headers=as_role(fresh_token(sub), "erase"), json=ERASE)).start()
            probe = Call(lambda: shared.get("/probe")).start()
            self.assertTrue(erase.join(30).done())
            self.assertTrue(probe.join(30).done())
        self.assertIsNone(erase.error)
        self.assertEqual(erase.result.status_code, 200, erase.result.text)
        self.assertEqual(probe.result.status_code, 200)
        self.assertEqual(self.user_rows(sub), 0)

    def test_p1_e_the_bound_is_restored_once_the_lock_is_held(self):
        sub = self.new_sub()
        s = self.Session()
        try:
            before = s.execute(sa.text("SELECT current_setting('lock_timeout')")).scalar()
            erasure_mod.lock_identity(s, sub)
            self.assertEqual(s.execute(sa.text("SELECT current_setting('lock_timeout')")).scalar(), before)
        finally:
            s.rollback()
            s.close()

    # -- P2: stale identity and token across erasure and re-entry ---------------------------------------------------------------------

    def test_p2_a_a_stale_erasure_in_the_gap_after_provisioning_is_refused_and_moves_nothing(self):
        sub = self.new_sub()  # no account row yet, so the sign-in provisions one
        app = self.app()
        stale = old_token(sub)  # signed in ten minutes ago: before the erasure below
        barrier = Barrier("delete")
        deleting = None
        t1 = reentry = None
        with _pause_before_the_routes_lock(barrier):
            deleting = Call(lambda: self.raw(app).post("/api/career/account/delete", headers=as_role(stale, "delete"), json=ERASE)).start()
            try:
                self.assertTrue(barrier.reached.wait(30), "the delete request never reached its erasure route")
                # the gap: the sign-in has provisioned and released the lock. An erasure, then a fresh re-entry, commit now.
                erased = self.raw(app).post("/api/career/account/delete", headers=as_role(fresh_token(sub), "erase"), json=ERASE)
                self.assertEqual(erased.status_code, 200, erased.text)
                t1 = self.marker_time(sub)
                reentry = signed_in_at(sub, int(t1.timestamp()) + 1)
                first = self.raw(app).get("/api/career/experiences", headers=as_role(reentry, "reentry"))
                self.assertEqual(first.status_code, 404, first.text)  # signed in: no Career Profile yet
                self.assertIn("Career Profile yet", first.text)
                self.assertEqual(self.raw(app).post("/api/career/consent", headers=as_role(reentry, "reentry")).status_code, 200)
                added = self.raw(app).post("/api/career/experiences", headers=as_role(reentry, "reentry"), json={"title": title_of(sub), "organization": "Org"})
                self.assertEqual(added.status_code, 200, added.text)
                time.sleep(2)  # a marker recorded now would be clearly later than the re-entry sign-in
            finally:
                barrier.release.set()
                if deleting is not None:
                    deleting.join(30)
        self.assertIsNone(deleting.error)
        self.assertEqual(deleting.result.status_code, 401, deleting.result.text)
        self.assertEqual(self.marker_time(sub), t1, "the stale erasure moved the marker")
        self.assertEqual(self.user_rows(sub), 1)
        self.assertEqual(self.profile_rows(sub), 1, "the fresh re-entry account lost its data")
        still = self.raw(app).get("/api/career/experiences", headers=as_role(reentry, "reentry"))
        self.assertEqual(still.status_code, 200, still.text)
        self.assertIn(title_of(sub), still.text)
        self.assertEqual(self.raw(app).get("/api/career/experiences", headers=as_role(stale, "stale")).status_code, 401)
        final = self.raw(app).post("/api/career/account/delete", headers=as_role(reentry, "reentry"), json=ERASE)
        self.assertEqual(final.status_code, 200, final.text)  # the fresh re-entry can still erase its own account
        self.assertEqual(self.user_rows(sub), 0)

    def test_p2_b_a_stale_erasure_after_provisioning_is_refused_when_nobody_re_entered(self):
        sub = self.new_sub()
        app = self.app()
        stale = old_token(sub)
        barrier = Barrier("delete")
        deleting = None
        t1 = None
        with _pause_before_the_routes_lock(barrier):
            deleting = Call(lambda: self.raw(app).post("/api/career/account/delete", headers=as_role(stale, "delete"), json=ERASE)).start()
            try:
                self.assertTrue(barrier.reached.wait(30), "the delete request never reached its erasure route")
                erased = self.raw(app).post("/api/career/account/delete", headers=as_role(fresh_token(sub), "erase"), json=ERASE)
                self.assertEqual(erased.status_code, 200, erased.text)
                t1 = self.marker_time(sub)
                time.sleep(1.1)
            finally:
                barrier.release.set()
                if deleting is not None:
                    deleting.join(30)
        self.assertIsNone(deleting.error)
        self.assertEqual(deleting.result.status_code, 401, deleting.result.text)
        self.assertEqual(self.marker_time(sub), t1, "the stale erasure moved the marker")
        self.assertEqual(self.user_rows(sub), 0, "the refused erasure re-created or kept an account")

    def test_p2_c_without_a_gap_a_first_sign_in_can_still_erase_its_account(self):
        sub = self.new_sub()
        app = self.app()
        first = self.raw(app).post("/api/career/account/delete", headers=as_role(fresh_token(sub), "first"), json=ERASE)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(self.user_rows(sub), 0)
        self.assertEqual(self.marker_rows(sub), 1)


if __name__ == "__main__":
    unittest.main()
