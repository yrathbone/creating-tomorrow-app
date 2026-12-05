"""PostgreSQL checks for the interview-draft sweep and live_draft() (PR #75, review branch only).

Runs ONLY against the configured disposable test database (tests/harness/pg_test_config.py). Synthetic members only.
Tables live in a schema created for this run and dropped at the end. Nothing is printed except results and timings;
no draft content is printed.
"""
import os
import sys
import time
import unittest
import uuid
from unittest import mock
from datetime import datetime, timedelta, timezone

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
    from sqlalchemy.orm import sessionmaker

    from career import draft_retention as dr
    from db import Base
    from models import CareerProfile, ResumeIngestionDraft, User


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class DraftSweepOnPostgresql(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = "pr75_test_" + uuid.uuid4().hex[:10]
        cls.url = URL.replace("postgresql://", "postgresql+psycopg://", 1)
        admin = sa.create_engine(cls.url)
        with admin.begin() as c:
            c.execute(sa.text(f'create schema "{cls.schema}"'))
        admin.dispose()
        cls.engine = sa.create_engine(cls.url, connect_args={"options": f"-csearch_path={cls.schema}"})
        Base.metadata.create_all(cls.engine)
        cls.Session = sessionmaker(bind=cls.engine)

    @classmethod
    def tearDownClass(cls):
        cls.engine.dispose()
        admin = sa.create_engine(cls.url)
        with admin.begin() as c:
            c.execute(sa.text(f'drop schema if exists "{cls.schema}" cascade'))
        admin.dispose()

    def setUp(self):
        # Each test starts from empty tables so the counts it checks are its own.
        with self.engine.begin() as c:
            c.execute(sa.text("truncate users, career_profiles, resume_ingestion_drafts restart identity cascade"))

    def _profile(self, s):
        user = User(cognito_sub="pr75-synthetic-" + uuid.uuid4().hex)
        s.add(user)
        s.flush()
        profile = CareerProfile(user_id=user.id)
        s.add(profile)
        s.flush()
        return profile.id

    def _draft(self, s, profile_id, updated_at=None):
        draft = ResumeIngestionDraft(career_profile_id=profile_id, roles=[{"title": "synthetic"}])
        if updated_at is not None:
            draft.updated_at = updated_at
        s.add(draft)
        s.flush()
        return draft.id

    def test_insert_without_a_timestamp_gets_the_database_time(self):
        with self.Session() as s:
            did = self._draft(s, self._profile(s))
            s.commit()
        with self.Session() as s:
            row = s.get(ResumeIngestionDraft, did)
            age = datetime.now(timezone.utc) - row.updated_at
            self.assertLess(abs(age.total_seconds()), 300)

    def test_an_ordinary_update_moves_updated_at_forward(self):
        old = datetime.now(timezone.utc) - timedelta(days=5)
        with self.Session() as s:
            did = self._draft(s, self._profile(s), updated_at=old)
            s.commit()
        with self.Session() as s:
            row = s.get(ResumeIngestionDraft, did)
            row.roles = [{"title": "changed"}]  # reassignment, as routes.py does
            s.commit()
            s.refresh(row)
            self.assertGreater(row.updated_at, old + timedelta(days=4))

    def test_limit_an_in_place_list_change_does_not_move_updated_at_today(self):
        # Documents the current limit, not a wanted behaviour: SQLAlchemy only writes a JSON column it sees reassigned,
        # so an in-place append leaves updated_at alone. No route in this branch edits the draft in place.
        old = datetime.now(timezone.utc) - timedelta(days=5)
        with self.Session() as s:
            did = self._draft(s, self._profile(s), updated_at=old)
            s.commit()
        with self.Session() as s:
            row = s.get(ResumeIngestionDraft, did)
            row.roles.append({"title": "in place"})
            s.commit()
            s.refresh(row)
            self.assertLess(row.updated_at, old + timedelta(days=1))

    def test_updated_at_is_not_null_in_the_database(self):
        with self.Session() as s:
            did = self._draft(s, self._profile(s))
            s.commit()
        with self.engine.begin() as c:
            with self.assertRaises(sa.exc.IntegrityError):
                c.execute(sa.text("update resume_ingestion_drafts set updated_at = null where id = :id"), {"id": did})

    def test_sweep_removes_only_drafts_past_thirty_days(self):
        now = datetime.now(timezone.utc)
        with self.Session() as s:
            expired = [
                self._draft(s, self._profile(s), now - timedelta(days=31)),
                self._draft(s, self._profile(s), now - timedelta(days=60)),
                self._draft(s, self._profile(s), now - timedelta(days=30, minutes=1)),
            ]
            kept = [
                self._draft(s, self._profile(s), now - timedelta(days=29, hours=23)),
                self._draft(s, self._profile(s), now - timedelta(days=1)),
            ]
            s.commit()
        with self.Session() as s:
            removed = dr.sweep_stale_drafts(s, now=now)
        self.assertEqual(removed, 3)
        with self.Session() as s:
            remaining = {r[0] for r in s.query(ResumeIngestionDraft.id).all()}
        self.assertEqual(remaining, set(kept))
        self.assertTrue(remaining.isdisjoint(expired))

    def test_sweep_on_an_empty_table_removes_nothing(self):
        with self.Session() as s:
            self.assertEqual(dr.sweep_stale_drafts(s), 0)

    def test_live_draft_deletes_an_expired_row_and_returns_nothing(self):
        now = datetime.now(timezone.utc)
        with self.Session() as s:
            pid = self._profile(s)
            did = self._draft(s, pid, now - timedelta(days=40))
            s.commit()
        with self.Session() as s:
            self.assertIsNone(dr.live_draft(s, pid, now=now))
        with self.Session() as s:
            self.assertIsNone(s.get(ResumeIngestionDraft, did))

    def test_live_draft_returns_a_recent_row_unchanged(self):
        now = datetime.now(timezone.utc)
        with self.Session() as s:
            pid = self._profile(s)
            did = self._draft(s, pid, now - timedelta(days=2))
            s.commit()
        with self.Session() as s:
            found = dr.live_draft(s, pid, now=now)
            self.assertIsNotNone(found)
            self.assertEqual(found.id, did)

    def test_sweep_timing_on_synthetic_rows(self):
        # Measures the sweep as written (it loads every draft, then compares in Python). Prints a count and a time only.
        n = 1000
        now = datetime.now(timezone.utc)
        with self.Session() as s:
            users = [User(cognito_sub="pr75-synthetic-" + uuid.uuid4().hex) for _ in range(n)]
            s.add_all(users)
            s.flush()
            profiles = [CareerProfile(user_id=u.id) for u in users]
            s.add_all(profiles)
            s.flush()
            drafts = [
                ResumeIngestionDraft(
                    career_profile_id=p.id,
                    roles=[{"title": "synthetic"}],
                    updated_at=now - timedelta(days=40 if i % 2 == 0 else 1),
                )
                for i, p in enumerate(profiles)
            ]
            s.add_all(drafts)
            s.commit()
        with self.Session() as s:
            started = time.perf_counter()
            removed = dr.sweep_stale_drafts(s, now=now)
            elapsed_ms = (time.perf_counter() - started) * 1000
        print(f"sweep timing: {n} synthetic rows, {removed} removed, {elapsed_ms:.0f} ms")
        self.assertEqual(removed, n // 2)


    # R1 compare-and-set (PR #227), two real connections: the member's ordinary ORM save commits on its own connection
    # between the expiry read and the conditional delete.
    def _save_after_the_read(self, profile_id):
        real = dr._expired
        state = {"fired": False}

        def expired_then_member_saves(draft, now):
            result = real(draft, now)
            if result and not state["fired"]:
                state["fired"] = True
                with self.Session() as member:
                    d = member.query(ResumeIngestionDraft).filter_by(career_profile_id=profile_id).one()
                    d.history = [{"q": "fresh answer"}]  # reassignment; updated_at from onupdate=func.now()
                    member.commit()
            return result
        return state, mock.patch.object(dr, "_expired", side_effect=expired_then_member_saves)

    def _seed_expired(self):
        with self.Session() as s:
            pid = self._profile(s)
            self._draft(s, pid, datetime.now(timezone.utc) - timedelta(days=31))
            s.commit()
        return pid

    def test_r1_get_path_keeps_a_save_committed_on_another_connection(self):
        pid = self._seed_expired()
        state, patch = self._save_after_the_read(pid)
        with patch, self.Session() as s:
            draft, expired_now = dr.check_draft(s, pid, datetime.now(timezone.utc))
        self.assertTrue(state["fired"])
        self.assertIsNotNone(draft)
        self.assertFalse(expired_now)
        with self.Session() as s:
            self.assertEqual(s.query(ResumeIngestionDraft).filter_by(career_profile_id=pid).one().history, [{"q": "fresh answer"}])

    def test_r1_sweep_keeps_a_save_committed_on_another_connection(self):
        pid = self._seed_expired()
        state, patch = self._save_after_the_read(pid)
        with patch, self.Session() as s:
            removed = dr.sweep_stale_drafts(s, datetime.now(timezone.utc))
        self.assertTrue(state["fired"])
        self.assertEqual(removed, 0)
        with self.Session() as s:
            self.assertIsNotNone(s.query(ResumeIngestionDraft).filter_by(career_profile_id=pid).one_or_none())

    def test_a_database_default_timestamp_expires_at_exactly_thirty_days(self):
        with self.Session() as s:
            pid = self._profile(s)
            did = self._draft(s, pid)  # updated_at from the database default
            s.commit()
        with self.Session() as s:
            stored = s.get(ResumeIngestionDraft, did).updated_at
        with self.Session() as s:
            draft, _ = dr.check_draft(s, pid, stored + dr.DRAFT_RETENTION - timedelta(microseconds=1))
            self.assertIsNotNone(draft)
        with self.Session() as s:
            draft, expired_now = dr.check_draft(s, pid, stored + dr.DRAFT_RETENTION)
            self.assertIsNone(draft)
            self.assertTrue(expired_now)
        with self.Session() as s:
            self.assertIsNone(s.get(ResumeIngestionDraft, did))


if __name__ == "__main__":
    unittest.main()
