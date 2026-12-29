"""C-52 PostgreSQL regression checks for the resume-delete guard on approved saved-job resumes (PR #305, assignment #312).

Runs ONLY against the configured disposable self-hosted C-52 test database (tests/harness/pg_test_config.py). Synthetic members only.
All tables live in a dedicated schema created for this run and dropped at the end. Real token verification is used
(the test signing key is generated at run time, as in test_postgres_concurrency.py). Nothing is printed except results.

Coverage:
- protected refusal keeps the resume, its approval and its stored document;
- removing the approval, then deleting, succeeds once the guard no longer applies;
- both transaction orderings of delete versus approve, forced deterministically by pausing the real request code at its lock point;
- both transaction orderings of delete versus unapprove (the unapprove-first order is forced; the delete-first order is forced too);
- #644: a delete that waits behind an in-flight unapprove fails closed with 503 after the bounded identity-lock wait, with no mutation;
  a committed approval is a 409 business conflict, distinct from that timeout; the delete succeeds only after the committed release;
- barrier-started concurrent rounds for approve/delete and unapprove/delete, asserting invariants on each round;
- cross-member ownership: member B cannot delete or approve member A's resume or saved link.

Deterministic ordering uses threading.Event hooks around one call in the real code path. The hook records its own backend pid and runs while the request
holds its row lock. Before the hook is released, the competing request's backend is verified to be waiting on a lock
(pg_stat_activity wait_event_type = 'Lock') whose pg_blocking_pids() includes that paused backend. Barrier rounds are timing-dependent: they assert invariants, not a particular order.

Execution bound (#646): run this module only through the external process bound, from backend/:
    python -m tests.harness.bounded_run --timeout-seconds 1500 -- python -m unittest -v tests.test_postgres_delete_guard
The waits and the post-return elapsed checks in this module are in-process. They do not bound a hung request; only the process-level bound does.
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
    URL, EXPECTED_DB = CFG["url"], CFG["database"]
    VERIFIED = pg_test_config.verify(CFG)
    SKIP_REASON = ""
except pg_test_config.ConfigError as e:
    CFG, URL, EXPECTED_DB, VERIFIED = None, "", "", None
    SKIP_REASON = str(e)

if VERIFIED is not None:
    import sqlalchemy as sa
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy.orm import sessionmaker

    import auth.dependencies as deps
    from auth.erasure import IDENTITY_LOCK_TIMEOUT_MS
    import career.opportunities as opportunities_module
    import career.routes as routes_module
    from career.opportunities import router as opportunities_router
    from career.routes import APPROVED_VERSION_LOCKED, router as career_router
    from db import Base, get_db_session
    from models import CareerProfile, ResumeVersion, User
    from tests.test_signed_in_harness import CLIENT, POOL, REGION, _jwk, _new_key, access_token

# In-process waits only: thread joins, hook releases and post-return elapsed checks (#646). None of them bounds a hung request, because a
# synchronous call that never returns never reaches the assertion after it. The process-level bound is tests/harness/bounded_run.py.
WAIT_SECONDS = 20


def _code(r):
    return "exc" if isinstance(r, Exception) else r.status_code


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class PostgresResumeDeleteGuard(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = "c52_guard_" + uuid.uuid4().hex[:10]
        url = URL.replace("postgresql://", "postgresql+psycopg://", 1)
        admin = sa.create_engine(url)
        with admin.begin() as c:
            c.execute(sa.text(f'create schema "{cls.schema}"'))
        admin.dispose()
        cls.engine = sa.create_engine(url, connect_args={"options": f"-csearch_path={cls.schema}"}, pool_size=12, max_overflow=4)
        Base.metadata.create_all(cls.engine)
        cls.Session = sessionmaker(bind=cls.engine)
        cls.key = _new_key()
        # Synthetic identifiers. A and B are on the founder-only allowlist for saved links; both are signed-in test members.
        cls.a_sub, cls.b_sub = "pg-guard-a-" + uuid.uuid4().hex[:6], "pg-guard-b-" + uuid.uuid4().hex[:6]
        allowed = ",".join([cls.a_sub, cls.b_sub])
        cls._patches = [
            mock.patch.object(deps, "COGNITO_REGION", REGION),
            mock.patch.object(deps, "COGNITO_USER_POOL_ID", POOL),
            mock.patch.object(deps, "COGNITO_APP_CLIENT_ID", CLIENT),
            mock.patch.object(deps, "_jwks_cache", {"keys": [_jwk(cls.key)]}),
            mock.patch.object(deps, "_jwks_fetched_at", None),
            mock.patch.object(deps, "_jwks_last_attempt", time.monotonic()),
            mock.patch.dict(os.environ, {"CT_OPPORTUNITIES_ENABLED": "1", "CT_OPPORTUNITIES_ALLOWED_SUBS": allowed}),
        ]
        for p in cls._patches:
            p.start()
        app = FastAPI()
        app.include_router(career_router, prefix="/api/career")
        app.include_router(opportunities_router, prefix="/api/career")

        def session():
            s = cls.Session()
            try:
                yield s
            finally:
                s.close()

        app.dependency_overrides[get_db_session] = session
        cls.app = app
        cls.a = {"Authorization": "Bearer " + access_token(cls.key, cls.a_sub)}
        cls.b = {"Authorization": "Bearer " + access_token(cls.key, cls.b_sub)}
        cls._seed_member(cls.a_sub, "Synthetic A")
        cls._seed_member(cls.b_sub, "Synthetic B")

    @classmethod
    def tearDownClass(cls):
        for p in cls._patches:
            p.stop()
        with cls.engine.begin() as c:
            c.execute(sa.text(f'drop schema "{cls.schema}" cascade'))
        cls.engine.dispose()

    @classmethod
    def _seed_member(cls, sub, name):
        db = cls.Session()
        try:
            u = User(cognito_sub=sub, consent_given_at=datetime.now(timezone.utc))
            db.add(u)
            db.commit()
            p = CareerProfile(user_id=u.id)
            db.add(p)
            db.commit()
        finally:
            db.close()

    @classmethod
    def _profile_id(cls, sub):
        db = cls.Session()
        try:
            user = db.query(User).filter_by(cognito_sub=sub).one()
            return db.query(CareerProfile.id).filter_by(user_id=user.id).scalar()
        finally:
            db.close()

    @classmethod
    def _new_version(cls, sub, name="Synthetic resume"):
        db = cls.Session()
        try:
            v = ResumeVersion(career_profile_id=cls._profile_id(sub), resume_data={"name": name, "summary": "Synthetic summary."})
            db.add(v)
            db.commit()
            return v.id
        finally:
            db.close()

    def client(self):
        return TestClient(self.app, raise_server_exceptions=False)

    def _new_opportunity(self, headers=None):
        url = "https://jobs.example-employer.com/guard/" + uuid.uuid4().hex[:8]
        r = self.client().post("/api/career/opportunities", headers=headers or self.a, json={"title": "Guard job", "job_url": url})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()["id"]

    def _approve(self, oid, vid, headers=None):
        return self.client().put(f"/api/career/opportunities/{oid}/approval", headers=headers or self.a, json={"approved_resume_version_id": vid})

    def _unapprove(self, oid, headers=None):
        return self.client().put(f"/api/career/opportunities/{oid}/approval", headers=headers or self.a, json={"approved_resume_version_id": None})

    def _delete_version(self, vid, headers=None):
        return self.client().delete(f"/api/career/resume-versions/{vid}", headers=headers or self.a)

    def _count(self, sql, **params):
        with self.engine.connect() as c:
            return c.execute(sa.text(sql), params).scalar()

    def _version_exists(self, vid):
        return self._count("select count(*) from resume_versions where id = :v", v=vid) == 1

    def _approval_of(self, oid):
        return self._count("select approved_resume_version_id from opportunities where id = :o", o=oid)

    def _doc_count(self, oid):
        return self._count("select count(*) from opportunity_documents where opportunity_id = :o", o=oid)

    def _wait_for_blocked_by(self, blocker_pid, timeout=WAIT_SECONDS):
        """Blocks until a backend is waiting on a lock held by blocker_pid (the paused request's own connection) and returns that waiter's pid.

        Only a session whose pg_blocking_pids() includes the paused backend qualifies, so other concurrent runs in the same
        database cannot satisfy this check. Connection-local pids identify the two participating sessions.
        """
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self.engine.connect() as c:
                rows = c.execute(sa.text(
                    "select pid, pg_blocking_pids(pid) from pg_stat_activity "
                    "where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()"
                )).all()
            for waiter_pid, blockers in rows:
                if blocker_pid in (blockers or []):
                    return waiter_pid
            time.sleep(0.05)
        self.fail("the competing request never blocked on the paused request's lock")

    def _start(self, fn):
        box = {}

        def run():
            try:
                box["r"] = fn(self.client())
            except Exception as e:  # recorded and asserted by the caller
                box["r"] = e

        t = threading.Thread(target=run)
        t.start()
        return t, box

    @staticmethod
    def _pausing(original, paused, release, pid_box):
        """Wraps one real helper so the request pauses while it holds its row lock, before it commits.

        The first argument of every hooked helper is the request's own SQLAlchemy session, so the hook records that
        session's backend pid (the connection that holds the lock) before pausing.
        """
        def wrapper(*args, **kwargs):
            pid_box["pid"] = args[0].execute(sa.text("select pg_backend_pid()")).scalar()
            paused.set()
            if not release.wait(WAIT_SECONDS):
                raise RuntimeError("test hook was never released")
            return original(*args, **kwargs)
        return wrapper

    # ------------------------------------------------------------------ protected refusal and data preservation
    def test_protected_refusal_keeps_resume_approval_and_stored_document(self):
        vid = self._new_version(self.a_sub, "Protected resume")
        oid = self._new_opportunity()
        self.assertEqual(self._approve(oid, vid).status_code, 200)
        self.assertEqual(self._doc_count(oid), 1)
        doc_hash = self._count("select content_sha256 from opportunity_documents where opportunity_id = :o", o=oid)

        r = self._delete_version(vid)
        self.assertEqual(r.status_code, 409, r.text)
        self.assertEqual(r.json()["detail"], APPROVED_VERSION_LOCKED)

        self.assertTrue(self._version_exists(vid))
        self.assertEqual(self._count("select resume_data->>'name' from resume_versions where id = :v", v=vid), "Protected resume")
        self.assertEqual(self._approval_of(oid), vid)
        self.assertEqual(self._doc_count(oid), 1)
        self.assertEqual(self._count("select content_sha256 from opportunity_documents where opportunity_id = :o", o=oid), doc_hash)

    # ------------------------------------------------------------------ approval removal, then eligible deletion
    def test_approval_removal_then_eligible_delete_succeeds(self):
        vid = self._new_version(self.a_sub, "Removable resume")
        oid = self._new_opportunity()
        self.assertEqual(self._approve(oid, vid).status_code, 200)
        self.assertEqual(self._delete_version(vid).status_code, 409)

        removed = self._unapprove(oid)
        self.assertEqual(removed.status_code, 200, removed.text)
        self.assertIsNone(self._approval_of(oid))
        self.assertEqual(self._doc_count(oid), 0)
        self.assertTrue(self._version_exists(vid))

        r = self._delete_version(vid)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertFalse(self._version_exists(vid))
        self.assertIsNone(self._approval_of(oid))

    # ------------------------------------------------------------------ ordering: approve first, delete waits (forced)
    def test_approve_then_delete_ordering_forces_delete_to_wait_and_be_refused(self):
        vid = self._new_version(self.a_sub, "Approve-first resume")
        oid = self._new_opportunity()
        paused, release, paused_pid = threading.Event(), threading.Event(), {}
        original = opportunities_module._freeze_approved_document
        with mock.patch.object(opportunities_module, "_freeze_approved_document", self._pausing(original, paused, release, paused_pid)):
            approve_t, approve_box = self._start(lambda c: c.put(f"/api/career/opportunities/{oid}/approval", headers=self.a, json={"approved_resume_version_id": vid}))
            delete_t = delete_box = None
            try:
                self.assertTrue(paused.wait(WAIT_SECONDS), "approval never reached its lock hook")
                delete_t, delete_box = self._start(lambda c: c.delete(f"/api/career/resume-versions/{vid}", headers=self.a))
                # The delete's own backend must be the one blocked by the paused approval's backend.
                self.assertNotEqual(paused_pid["pid"], None)
                waiter_pid = self._wait_for_blocked_by(paused_pid["pid"])
                self.assertNotEqual(waiter_pid, paused_pid["pid"])
                release.set()
            finally:
                release.set()
                approve_t.join(WAIT_SECONDS)
                if delete_t is not None:
                    delete_t.join(WAIT_SECONDS)
        self.assertEqual(_code(approve_box["r"]), 200, approve_box)
        self.assertEqual(_code(delete_box["r"]), 409, delete_box)
        self.assertEqual(delete_box["r"].json()["detail"], APPROVED_VERSION_LOCKED)
        self.assertTrue(self._version_exists(vid))
        self.assertEqual(self._approval_of(oid), vid)
        self.assertEqual(self._doc_count(oid), 1)

    # ------------------------------------------------------------------ ordering: delete first, approve waits (forced)
    def test_delete_then_approve_ordering_forces_approve_to_wait_and_find_no_resume(self):
        vid = self._new_version(self.a_sub, "Delete-first resume")
        oid = self._new_opportunity()
        paused, release, paused_pid = threading.Event(), threading.Event(), {}
        original = routes_module._version_approved_for_saved_job
        with mock.patch.object(routes_module, "_version_approved_for_saved_job", self._pausing(original, paused, release, paused_pid)):
            delete_t, delete_box = self._start(lambda c: c.delete(f"/api/career/resume-versions/{vid}", headers=self.a))
            approve_t = approve_box = None
            try:
                self.assertTrue(paused.wait(WAIT_SECONDS), "delete never reached its guard hook")
                approve_t, approve_box = self._start(lambda c: c.put(f"/api/career/opportunities/{oid}/approval", headers=self.a, json={"approved_resume_version_id": vid}))
                # The approval's backend must be the one blocked by the paused delete's backend.
                self.assertNotEqual(paused_pid["pid"], None)
                waiter_pid = self._wait_for_blocked_by(paused_pid["pid"])
                self.assertNotEqual(waiter_pid, paused_pid["pid"])
                release.set()
            finally:
                release.set()
                delete_t.join(WAIT_SECONDS)
                if approve_t is not None:
                    approve_t.join(WAIT_SECONDS)
        self.assertEqual(_code(delete_box["r"]), 200, delete_box)
        self.assertEqual(_code(approve_box["r"]), 400, approve_box)
        self.assertEqual(approve_box["r"].json()["detail"], "That resume no longer exists.")
        self.assertFalse(self._version_exists(vid))
        self.assertIsNone(self._approval_of(oid))
        self.assertEqual(self._doc_count(oid), 0)

    # ------------------------------------------------------------------ ordering: unapprove in flight, delete fails closed (forced, #644)
    def test_unapprove_in_flight_makes_delete_fail_closed_with_503_and_no_mutation(self):
        vid = self._new_version(self.a_sub, "Unapprove-first resume")
        oid = self._new_opportunity()
        self.assertEqual(self._approve(oid, vid).status_code, 200)
        paused, release, paused_pid = threading.Event(), threading.Event(), {}
        original = opportunities_module._drop_approved_documents
        with mock.patch.object(opportunities_module, "_drop_approved_documents", self._pausing(original, paused, release, paused_pid)):
            unapprove_t, unapprove_box = self._start(lambda c: c.put(f"/api/career/opportunities/{oid}/approval", headers=self.a, json={"approved_resume_version_id": None}))
            try:
                self.assertTrue(paused.wait(WAIT_SECONDS), "unapprove never reached its hook")
                # The paused unapprove holds this person's identity lock, which the delete must take first (#636). The wait is bounded (#638),
                # so the delete gives up, rolls back and answers 503. That is a timeout, not a business conflict, so it is not 409.
                started = time.monotonic()
                delete_r = self._delete_version(vid)
                waited = time.monotonic() - started
                self.assertEqual(_code(delete_r), 503, delete_r.text)
                self.assertNotEqual(delete_r.json().get("detail"), APPROVED_VERSION_LOCKED)
                self.assertGreaterEqual(waited, IDENTITY_LOCK_TIMEOUT_MS / 1000 - 0.5, "the wait was not the bounded lock wait")
                # Post-return sanity bound only (#646): it runs after the response and cannot end a hung request. See WAIT_SECONDS.
                self.assertLess(waited, WAIT_SECONDS)
                # Nothing is mutated while the unapprove is uncommitted: the resume, the approval and the stored document are unchanged.
                self.assertTrue(self._version_exists(vid))
                self.assertEqual(self._approval_of(oid), vid)
                self.assertEqual(self._doc_count(oid), 1)
            finally:
                release.set()
                unapprove_t.join(WAIT_SECONDS)
        self.assertEqual(_code(unapprove_box["r"]), 200, unapprove_box)
        # Once the unapprove has committed and released the lock, the same delete is eligible and succeeds.
        self.assertIsNone(self._approval_of(oid))
        self.assertEqual(self._doc_count(oid), 0)
        self.assertEqual(self._delete_version(vid).status_code, 200)
        self.assertFalse(self._version_exists(vid))

    def test_delete_waiting_behind_unapprove_proceeds_only_after_the_committed_release(self):
        vid = self._new_version(self.a_sub, "Waiting-delete resume")
        oid = self._new_opportunity()
        self.assertEqual(self._approve(oid, vid).status_code, 200)
        paused, release, paused_pid = threading.Event(), threading.Event(), {}
        original = opportunities_module._drop_approved_documents
        with mock.patch.object(opportunities_module, "_drop_approved_documents", self._pausing(original, paused, release, paused_pid)):
            unapprove_t, unapprove_box = self._start(lambda c: c.put(f"/api/career/opportunities/{oid}/approval", headers=self.a, json={"approved_resume_version_id": None}))
            delete_t = delete_box = None
            try:
                self.assertTrue(paused.wait(WAIT_SECONDS), "unapprove never reached its hook")
                delete_t, delete_box = self._start(lambda c: c.delete(f"/api/career/resume-versions/{vid}", headers=self.a))
                # The delete's own backend waits, inside the bound, on the paused unapprove's lock. Releasing the unapprove lets it through.
                waiter_pid = self._wait_for_blocked_by(paused_pid["pid"])
                self.assertNotEqual(waiter_pid, paused_pid["pid"])
                release.set()
            finally:
                release.set()
                unapprove_t.join(WAIT_SECONDS)
                if delete_t is not None:
                    delete_t.join(WAIT_SECONDS)
        self.assertEqual(_code(unapprove_box["r"]), 200, unapprove_box)
        self.assertEqual(_code(delete_box["r"]), 200, delete_box)
        self.assertFalse(self._version_exists(vid))
        self.assertIsNone(self._approval_of(oid))
        self.assertEqual(self._doc_count(oid), 0)

    def test_committed_approval_conflict_is_a_409_not_a_lock_timeout(self):
        vid = self._new_version(self.a_sub, "Committed conflict resume")
        oid = self._new_opportunity()
        self.assertEqual(self._approve(oid, vid).status_code, 200)
        started = time.monotonic()
        r = self._delete_version(vid)
        waited = time.monotonic() - started
        # No other request holds the lock, so the committed approval is the answer: a business conflict, never the lock timeout.
        self.assertEqual(_code(r), 409, r.text)
        self.assertEqual(r.json()["detail"], APPROVED_VERSION_LOCKED)
        # Post-return elapsed sanity check only (#645, relabelled in #646). It runs after the response returns, so it cannot end a request that
        # hangs, and it is not an execution timeout. The elapsed time includes client startup, authentication and database round trips, not the lock.
        # A hung run is bounded by tests/harness/bounded_run.py (process level) and the 30-minute CI job timeout. The business-conflict evidence is
        # the 409 with APPROVED_VERSION_LOCKED, which a lock timeout (503) never produces.
        self.assertLess(waited, WAIT_SECONDS)
        self.assertTrue(self._version_exists(vid))
        self.assertEqual(self._approval_of(oid), vid)
        self.assertEqual(self._doc_count(oid), 1)

    # ------------------------------------------------------------------ barrier rounds: approve versus delete
    def test_concurrent_approve_and_delete_rounds_leave_exactly_one_winner(self):
        outcomes = []
        for i in range(10):
            vid = self._new_version(self.a_sub, f"Race resume {i}")
            oid = self._new_opportunity()
            barrier = threading.Barrier(2)

            def approve(c, vid=vid, oid=oid):
                barrier.wait()
                return c.put(f"/api/career/opportunities/{oid}/approval", headers=self.a, json={"approved_resume_version_id": vid})

            def delete(c, vid=vid):
                barrier.wait()
                return c.delete(f"/api/career/resume-versions/{vid}", headers=self.a)

            threads = [self._start(approve), self._start(delete)]
            for t, _ in threads:
                t.join(WAIT_SECONDS)
            approve_r, delete_r = threads[0][1]["r"], threads[1][1]["r"]
            a, d = _code(approve_r), _code(delete_r)
            outcomes.append((a, d))
            self.assertNotIn("exc", (a, d), (a, d))
            self.assertNotIn(500, (a, d), (a, d))
            # Exactly one of the two succeeds: approve first (then delete is refused) or delete first (then approve finds no resume).
            self.assertEqual(sorted([a == 200, d == 200]), [False, True], (a, d))
            if d == 200:
                self.assertFalse(self._version_exists(vid))
                self.assertIsNone(self._approval_of(oid))
                self.assertEqual(self._doc_count(oid), 0)
            else:
                self.assertEqual(d, 409, (a, d))
                self.assertTrue(self._version_exists(vid))
                self.assertEqual(self._approval_of(oid), vid)
                self.assertEqual(self._doc_count(oid), 1)
        print(f"\n[pg] approve/delete rounds (approve, delete): {outcomes}")

    # ------------------------------------------------------------------ barrier rounds: unapprove versus delete
    def test_concurrent_unapprove_and_delete_rounds_never_lose_a_protected_resume(self):
        outcomes = []
        for i in range(10):
            vid = self._new_version(self.a_sub, f"Unapprove race {i}")
            oid = self._new_opportunity()
            self.assertEqual(self._approve(oid, vid).status_code, 200)
            barrier = threading.Barrier(2)

            def unapprove(c, oid=oid):
                barrier.wait()
                return c.put(f"/api/career/opportunities/{oid}/approval", headers=self.a, json={"approved_resume_version_id": None})

            def delete(c, vid=vid):
                barrier.wait()
                return c.delete(f"/api/career/resume-versions/{vid}", headers=self.a)

            threads = [self._start(unapprove), self._start(delete)]
            for t, _ in threads:
                t.join(WAIT_SECONDS)
            u, d = _code(threads[0][1]["r"]), _code(threads[1][1]["r"])
            outcomes.append((u, d))
            self.assertEqual(u, 200, (u, d))
            self.assertNotIn("exc", (u, d), (u, d))
            self.assertNotIn(500, (u, d), (u, d))
            if d == 200:
                self.assertFalse(self._version_exists(vid))
                self.assertIsNone(self._approval_of(oid))
                self.assertEqual(self._doc_count(oid), 0)
            else:
                self.assertEqual(d, 409, (u, d))
                self.assertTrue(self._version_exists(vid))
        print(f"\n[pg] unapprove/delete rounds (unapprove, delete): {outcomes}")

    # ------------------------------------------------------------------ cross-member ownership
    def test_member_b_cannot_delete_or_approve_member_a_records(self):
        vid = self._new_version(self.a_sub, "Owned by A")
        oid = self._new_opportunity(self.a)
        self.assertEqual(self._approve(oid, vid).status_code, 200)
        b_version = self._new_version(self.b_sub, "Owned by B")

        r = self._delete_version(vid, headers=self.b)
        self.assertEqual(r.status_code, 404, r.text)
        self.assertNotIn(APPROVED_VERSION_LOCKED, r.text)
        self.assertEqual(self._approve(oid, b_version, headers=self.b).status_code, 404)
        self.assertEqual(self._unapprove(oid, headers=self.b).status_code, 404)

        self.assertTrue(self._version_exists(vid))
        self.assertEqual(self._approval_of(oid), vid)
        self.assertEqual(self._doc_count(oid), 1)
        self.assertTrue(self._version_exists(b_version))


if __name__ == "__main__":
    unittest.main()
