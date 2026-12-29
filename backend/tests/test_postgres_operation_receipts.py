"""PostgreSQL checks for operation receipts and the layout revision (migration 0024, #578 and #580).

Runs ONLY against the configured disposable self-hosted test database (tests/harness/pg_test_config.py), with synthetic members only.
Each class that changes data uses its own schema, created for its run and dropped at the end. The migration path test runs Alembic
against the configured database, as the other migration checks do, and always ends at head.

What the database itself guarantees, which the SQLite suite cannot show:
- one receipt per owner and key: a second insert with the same pair is refused by the unique constraint, for any owner pair otherwise;
- deleting an account removes its receipts (ON DELETE CASCADE), and no one else's;
- concurrent duplicate skill saves with one key write one skill and one receipt (barrier-started threads, real row locks);
- concurrent layout saves on one revision: exactly one wins, the others are refused (409) and write nothing;
- concurrent layout saves with one key and one payload: one write, every answer is the same outcome, the revision moves once;
- a receipt stores no member text;
- upgrading from 0023 keeps existing profiles, gives them revision 0 and keeps their layout; downgrading removes only 0024's objects.

PostgreSQL 16 is the server used by the other gated suites here. The 0024 acceptance run is for PostgreSQL 18 and is not recorded by this file.
"""
import os
import re
import subprocess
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
    from sqlalchemy.exc import IntegrityError
    from sqlalchemy.orm import sessionmaker
    import auth.dependencies as deps
    from career import operation_receipts as receipts
    from career.routes import router as career_router
    from db import Base, get_db_session
    from models import CareerOperationReceipt, CareerProfile, Skill, User
    from tests.test_signed_in_harness import CLIENT, POOL, REGION, _jwk, _new_key, access_token

SYNTHETIC_DIGEST_KEY = "synthetic-operation-digest-key-0024-not-a-secret"
ROUNDS = 6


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


def _member(Session, sub, layout=None):
    db = Session()
    try:
        u = User(cognito_sub=sub, consent_given_at=datetime.now(timezone.utc))
        db.add(u)
        db.commit()
        db.add(CareerProfile(user_id=u.id, preferred_resume_layout=layout))
        db.commit()
        return u.id
    finally:
        db.close()


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class ReceiptsOnPostgres(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = "c580_receipts_" + uuid.uuid4().hex[:10]
        url = URL.replace("postgresql://", "postgresql+psycopg://", 1)
        admin = sa.create_engine(url)
        with admin.begin() as c:
            c.execute(sa.text(f'create schema "{cls.schema}"'))
        admin.dispose()
        cls.engine = sa.create_engine(url, connect_args={"options": f"-csearch_path={cls.schema}"}, pool_size=12, max_overflow=8)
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
            mock.patch.dict(os.environ, {receipts.SECRET_ENV: SYNTHETIC_DIGEST_KEY}),
        ]
        for p in cls._patches:
            p.start()
        cls.app = _app(cls.Session)

    @classmethod
    def tearDownClass(cls):
        for p in cls._patches:
            p.stop()
        with cls.engine.begin() as c:
            c.execute(sa.text(f'drop schema "{cls.schema}" cascade'))
        cls.engine.dispose()

    def member(self, layout=None):
        sub = "pg-receipts-" + uuid.uuid4().hex[:8]
        user_id = _member(self.Session, sub, layout)
        return user_id, {"Authorization": "Bearer " + access_token(self.key, sub)}

    def count(self, model, **filters):
        with self.Session() as s:
            return s.query(model).filter_by(**filters).count()

    def race(self, requests):
        """Starts every request at once, behind a barrier, and returns (status, body) for each in the order given."""
        barrier = threading.Barrier(len(requests))
        results = [None] * len(requests)

        def run(i, fn):
            client = TestClient(self.app)
            barrier.wait()
            res = fn(client)
            results[i] = (res.status_code, res.json())

        threads = [threading.Thread(target=run, args=(i, fn)) for i, fn in enumerate(requests)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=60)
        self.assertTrue(all(r is not None for r in results), "every request finished")
        return results

    # -- the database itself -------------------------------------------
    def test_one_receipt_per_owner_and_key(self):
        user_a, _ = self.member()
        user_b, _ = self.member()
        key = str(uuid.uuid4())
        with self.Session() as s:
            s.add(CareerOperationReceipt(owner_user_id=user_a, op_key=key, route="skills.create", payload_digest="0" * 64, result_ref="1"))
            s.commit()
        with self.Session() as s:
            s.add(CareerOperationReceipt(owner_user_id=user_a, op_key=key, route="skills.create", payload_digest="1" * 64, result_ref="2"))
            with self.assertRaises(IntegrityError):
                s.commit()
        with self.Session() as s:  # another owner may use the same key
            s.add(CareerOperationReceipt(owner_user_id=user_b, op_key=key, route="skills.create", payload_digest="1" * 64, result_ref="3"))
            s.commit()

    def test_deleting_an_account_cascades_to_its_receipts_only(self):
        # Users without a profile, so the only thing the delete removes is the receipts (the profile foreign key has no cascade).
        with self.Session() as s:
            ua, ub = User(cognito_sub="pg-cascade-a-" + uuid.uuid4().hex[:6]), User(cognito_sub="pg-cascade-b-" + uuid.uuid4().hex[:6])
            s.add_all([ua, ub])
            s.commit()
            user_a, user_b = ua.id, ub.id
        with self.Session() as s:
            s.add_all([
                CareerOperationReceipt(owner_user_id=user_a, op_key=str(uuid.uuid4()), route="skills.create", payload_digest="a" * 64, result_ref="1"),
                CareerOperationReceipt(owner_user_id=user_a, op_key=str(uuid.uuid4()), route="resume-layout.set", payload_digest="b" * 64, result_ref="2:modern"),
                CareerOperationReceipt(owner_user_id=user_b, op_key=str(uuid.uuid4()), route="skills.create", payload_digest="c" * 64, result_ref="3"),
            ])
            s.commit()
        with self.engine.begin() as c:
            c.execute(sa.text(f'DELETE FROM "{self.schema}".users WHERE id = :id'), {"id": user_a})
        self.assertEqual(self.count(CareerOperationReceipt, owner_user_id=user_a), 0)
        self.assertEqual(self.count(CareerOperationReceipt, owner_user_id=user_b), 1)

    # -- real requests on the real database ----------------------------
    def test_a_keyed_save_commits_its_skill_and_receipt_together_and_a_repeat_writes_nothing(self):
        user_id, headers = self.member()
        key = str(uuid.uuid4())
        client = TestClient(self.app)
        first = client.post("/api/career/skills", headers={**headers, "Idempotency-Key": key}, json={"name": "Race Skill Alpha"})
        second = client.post("/api/career/skills", headers={**headers, "Idempotency-Key": key}, json={"name": "Race Skill Alpha"})
        self.assertEqual((first.status_code, second.status_code), (200, 200), first.text + second.text)
        self.assertEqual(second.json(), {**first.json(), "replayed": True})
        self.assertEqual(self.count(Skill, career_profile_id=self.profile_id(user_id)), 1)
        self.assertEqual(self.count(CareerOperationReceipt, owner_user_id=user_id, op_key=key), 1)

    def profile_id(self, user_id):
        with self.Session() as s:
            return s.query(CareerProfile.id).filter_by(user_id=user_id).scalar()

    def test_receipts_hold_no_member_text(self):
        user_id, headers = self.member()
        key = str(uuid.uuid4())
        secret_text = "Zebra Synthetic Skill " + uuid.uuid4().hex[:6]
        TestClient(self.app).post("/api/career/skills", headers={**headers, "Idempotency-Key": key}, json={"name": secret_text, "source_text": "Sentence " + secret_text})
        with self.engine.connect() as c:
            row = c.execute(sa.text(f'SELECT owner_user_id, op_key, route, payload_digest, result_ref FROM "{self.schema}".career_operation_receipts WHERE op_key = :k'), {"k": key}).one()
        stored = " ".join(str(v) for v in row)
        self.assertNotIn("Zebra", stored)
        self.assertNotIn("Synthetic", stored)
        self.assertRegex(row.payload_digest, r"^[0-9a-f]{64}$")

    def test_concurrent_duplicate_skill_saves_write_one_skill(self):
        user_id, headers = self.member()
        key = str(uuid.uuid4())
        results = self.race([
            (lambda c: c.post("/api/career/skills", headers={**headers, "Idempotency-Key": key}, json={"name": "Race Skill Beta"}))
            for _ in range(ROUNDS)
        ])
        self.assertTrue(all(status == 200 for status, _ in results), results)
        ids = {body["id"] for _, body in results}
        self.assertEqual(len(ids), 1, "every answer names the same skill")
        self.assertEqual(sum(1 for _, body in results if not body.get("replayed")), 1, "exactly one request made the save")
        self.assertEqual(self.count(Skill, career_profile_id=self.profile_id(user_id), name="Race Skill Beta"), 1)
        self.assertEqual(self.count(CareerOperationReceipt, owner_user_id=user_id, op_key=key), 1)

    def test_concurrent_same_key_different_skills_write_one(self):
        user_id, headers = self.member()
        key = str(uuid.uuid4())
        names = [f"Race Skill Gamma {i}" for i in range(ROUNDS)]
        results = self.race([
            (lambda c, n=n: c.post("/api/career/skills", headers={**headers, "Idempotency-Key": key}, json={"name": n}))
            for n in names
        ])
        winners = [body for status, body in results if status == 200]
        refused = [body for status, body in results if status == 409]
        self.assertEqual(len(winners), 1, "the key is used once: the first request to commit wins (names differ, so no replay)")
        self.assertEqual(len(refused), ROUNDS - 1, results)
        self.assertEqual(self.count(CareerOperationReceipt, owner_user_id=user_id, op_key=key), 1)
        self.assertEqual(self.count(Skill, career_profile_id=self.profile_id(user_id)), 1, "one skill, whichever request won")
        self.assertTrue(all(b.get("code") == receipts.CODE_KEY_REUSED for b in refused), refused)

    def test_concurrent_layout_saves_on_one_revision_let_exactly_one_win(self):
        user_id, headers = self.member()
        layouts = ["modern", "traditional", "modern", "traditional", "modern", "traditional"]
        results = self.race([
            (lambda c, layout=layout: c.put("/api/career/resume-layout", headers={**headers, "Idempotency-Key": str(uuid.uuid4())}, json={"layout": layout, "expected_revision": 0}))
            for layout in layouts
        ])
        wins = [body for status, body in results if status == 200]
        refusals = [body for status, body in results if status == 409]
        self.assertEqual(len(wins), 1, results)
        self.assertEqual(len(refusals), ROUNDS - 1, results)
        self.assertTrue(all(b["code"] == receipts.CODE_LAYOUT_CHANGED and b["revision"] == 1 for b in refusals), refusals)
        with self.Session() as s:
            profile = s.query(CareerProfile).filter_by(user_id=user_id).one()
            self.assertEqual(profile.preferred_resume_layout_revision, 1)
            self.assertEqual(profile.preferred_resume_layout, wins[0]["layout"])

    def test_concurrent_layout_saves_with_one_key_move_the_revision_once(self):
        user_id, headers = self.member()
        key = str(uuid.uuid4())
        results = self.race([
            (lambda c: c.put("/api/career/resume-layout", headers={**headers, "Idempotency-Key": key}, json={"layout": "traditional", "expected_revision": 0}))
            for _ in range(ROUNDS)
        ])
        self.assertTrue(all(status == 200 for status, _ in results), results)
        self.assertTrue(all(body == {"layout": "traditional", "revision": 1, **({"replayed": True} if body.get("replayed") else {})} for _, body in results), results)
        self.assertEqual(sum(1 for _, body in results if not body.get("replayed")), 1)
        with self.Session() as s:
            self.assertEqual(s.query(CareerProfile).filter_by(user_id=user_id).one().preferred_resume_layout_revision, 1)
        self.assertEqual(self.count(CareerOperationReceipt, owner_user_id=user_id, op_key=key), 1)


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class ReceiptMigrationPath(unittest.TestCase):
    """Runs Alembic against the configured database, as the other migration checks do. Always ends at head."""

    def _alembic(self, *args):
        env = dict(os.environ, DATABASE_URL=URL)
        return subprocess.run([sys.executable, "-m", "alembic", *args], cwd=BACKEND, env=env, capture_output=True, text=True, check=True)

    def _objects(self):
        eng = sa.create_engine(URL.replace("postgresql://", "postgresql+psycopg://", 1))
        try:
            with eng.connect() as c:
                table = c.execute(sa.text("select to_regclass('public.career_operation_receipts') is not null")).scalar()
                column = c.execute(sa.text(
                    "select exists (select 1 from information_schema.columns where table_schema='public' "
                    "and table_name='career_profiles' and column_name='preferred_resume_layout_revision')"
                )).scalar()
            return bool(table), bool(column)
        finally:
            eng.dispose()

    def test_downgrade_removes_only_0024_and_upgrade_restores_it_with_existing_rows_intact(self):
        self._alembic("upgrade", "head")
        self._alembic("downgrade", "0023")
        self.assertEqual(self._objects(), (False, False), "0023 has neither object")
        sub = "pg-migration-" + uuid.uuid4().hex[:8]
        eng = sa.create_engine(URL.replace("postgresql://", "postgresql+psycopg://", 1))
        try:
            with sessionmaker(bind=eng)() as s:
                u = User(cognito_sub=sub, consent_given_at=datetime.now(timezone.utc))
                s.add(u)
                s.commit()
                s.add(CareerProfile(user_id=u.id, preferred_resume_layout="modern"))
                s.commit()
                user_id = u.id
            self._alembic("upgrade", "head")
            self.assertEqual(self._objects(), (True, True))
            with eng.connect() as c:
                row = c.execute(sa.text("select preferred_resume_layout, preferred_resume_layout_revision from career_profiles where user_id = :u"), {"u": user_id}).one()
            self.assertEqual(tuple(row), ("modern", 0), "existing layout kept, revision starts at 0")
            with eng.begin() as c:
                c.execute(sa.text("delete from career_profiles where user_id = :u"), {"u": user_id})
                c.execute(sa.text("delete from users where id = :u"), {"u": user_id})
        finally:
            eng.dispose()
        self.assertEqual(self._objects(), (True, True), "head keeps both objects")


if __name__ == "__main__":
    unittest.main()
