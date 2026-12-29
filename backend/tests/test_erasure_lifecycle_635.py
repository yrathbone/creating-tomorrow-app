"""Post-erasure sign-in lifecycle (#635). Fictional identities A and B only, the real token check, in-memory SQLite.

A signed token authenticated BEFORE "Delete my data and account" must not be accepted again: it must not re-create the
account row, read, consent, write, or erase again. A fresh, intentional sign-in (the signed auth_time claim is after the
erasure) must still work and must restore nothing. Unrelated members are unaffected.

Run from backend/:  python -m unittest tests.test_erasure_lifecycle_635
"""
import hashlib
import math
import time
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from models import CareerProfile, Experience, User
from tests.test_ownership import OwnershipTestCase, SUB_A, SUB_B, bearer, make_token

NEW_TITLE = "Role A after a fresh sign-in"
NEW_ROLE = {"title": NEW_TITLE, "organization": "Org A after a fresh sign-in"}


def _next_whole_second():
    """Sleep past the next whole second. auth_time has one-second precision, so a sign-in made after an erasure
    must be stamped in a later second to count as fresh. The wait is real time, not a patched clock."""
    now = time.time()
    time.sleep(max(0.0, math.floor(now) + 1.05 - now))


def signed_before_erasure(sub=SUB_A):
    """An access token authenticated ten minutes ago. Still valid by its own clock and signature, but issued before any erasure made now."""
    now = int(time.time())
    return bearer(make_token(sub, auth_time=now - 600, iat=now - 600, exp=now + 3000))


def signed_fresh(sub=SUB_A):
    """An access token from a sign-in stamped now. Call _next_whole_second() after the erasure first."""
    now = int(time.time())
    return bearer(make_token(sub, auth_time=now, iat=now))


class PostErasureSignIn(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        self.old_a = signed_before_erasure(SUB_A)

    def erase_a(self):
        self.build_world()
        res = self.call("POST", "/account/delete", self.old_a, json={"confirm": "DELETE"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self.user_rows(SUB_A), 0)

    def user_rows(self, sub):
        with self.Session() as s:
            return s.query(User).filter(User.cognito_sub == sub).count()

    def profile_rows(self, sub):
        with self.Session() as s:
            return s.query(CareerProfile).join(User).filter(User.cognito_sub == sub).count()

    def experience_titles_in_db(self):
        with self.Session() as s:
            return sorted(row.title for row in s.query(Experience).all())

    # -- refused: a session that must no longer be accepted ------------------------------
    def test_a_read_with_a_token_from_before_the_erasure_is_refused_and_creates_no_account(self):
        self.erase_a()
        res = self.call("GET", "/experiences", self.old_a)
        self.assertEqual(res.status_code, 401)
        self.assertEqual(self.user_rows(SUB_A), 0, "the refused read must not re-create the account row")
        self.assertEqual(self.profile_rows(SUB_A), 0)

    def test_consent_with_a_token_from_before_the_erasure_is_refused_and_creates_no_profile(self):
        self.erase_a()
        self.assertEqual(self.call("POST", "/consent", self.old_a).status_code, 401)
        self.assertEqual(self.user_rows(SUB_A), 0)
        self.assertEqual(self.profile_rows(SUB_A), 0)

    def test_a_write_with_a_token_from_before_the_erasure_is_refused_and_stores_nothing(self):
        self.erase_a()
        self.assertEqual(self.call("POST", "/experiences", self.old_a, json=NEW_ROLE).status_code, 401)
        self.assertEqual(self.user_rows(SUB_A), 0)
        self.assertNotIn(NEW_TITLE, self.experience_titles_in_db())

    def test_a_second_erasure_with_the_old_token_is_refused_and_leaves_the_other_member_alone(self):
        self.erase_a()
        res = self.call("POST", "/account/delete", self.old_a, json={"confirm": "DELETE"})
        self.assertEqual(res.status_code, 401)
        b = self.call("GET", "/experiences", signed_before_erasure(SUB_B))
        self.assertEqual([row["title"] for row in b.json()], ["Role B"])

    def test_an_old_token_stays_refused_after_a_fresh_sign_in_has_re_created_the_account(self):
        self.erase_a()
        _next_whole_second()
        fresh = signed_fresh(SUB_A)
        self.assertEqual(self.call("POST", "/consent", fresh).status_code, 200)
        self.assertEqual(self.call("POST", "/experiences", fresh, json=NEW_ROLE).status_code, 200)
        res = self.call("GET", "/experiences", self.old_a)
        self.assertEqual(res.status_code, 401)
        self.assertNotIn(NEW_TITLE, res.text, "the old session must not see the new account's data")

    def test_caller_supplied_freshness_cannot_make_an_old_token_fresh(self):
        self.erase_a()
        later = int(time.time()) + 60
        headers = dict(self.old_a)
        headers.update({"X-Fresh-Sign-In": "true", "X-Auth-Time": str(later)})
        self.assertEqual(self.client.request("GET", "/api/career/experiences", headers=headers).status_code, 401)
        res = self.client.request(
            "POST", "/api/career/consent", headers=dict(self.old_a),
            json={"fresh_sign_in": True, "auth_time": later},
        )
        self.assertEqual(res.status_code, 401)
        self.assertEqual(self.user_rows(SUB_A), 0)

    def test_a_token_with_no_usable_authenticated_time_is_refused_after_the_erasure(self):
        # fail closed: a token that cannot prove a fresh sign-in is treated as an old one
        self.build_world()
        t0 = int(time.time())
        self.assertEqual(self.call("POST", "/account/delete", self.old_a, json={"confirm": "DELETE"}).status_code, 200)
        cases = {
            "no auth_time claim": bearer(make_token(SUB_A)),
            "auth_time as text": bearer(make_token(SUB_A, auth_time="later")),
            "auth_time as a boolean": bearer(make_token(SUB_A, auth_time=True)),
            "auth_time in the second of the erasure": bearer(make_token(SUB_A, auth_time=t0)),
        }
        for label, who in cases.items():
            with self.subTest(label):
                self.assertEqual(self.call("GET", "/experiences", who).status_code, 401)
        self.assertEqual(self.user_rows(SUB_A), 0)

    # -- allowed: a truly fresh, intentional sign-in ---------------------------------------
    def test_a_fresh_intentional_sign_in_after_the_erasure_works_and_restores_nothing(self):
        self.erase_a()
        _next_whole_second()
        fresh = signed_fresh(SUB_A)
        self.assertEqual(self.call("POST", "/consent", fresh).status_code, 200)
        self.assertEqual(self.call("POST", "/experiences", fresh, json=NEW_ROLE).status_code, 200)
        titles = [row["title"] for row in self.call("GET", "/experiences", fresh).json()]
        self.assertEqual(titles, [NEW_TITLE])
        self.assertNotIn("Role A", self.experience_titles_in_db(), "the erased role is never restored")
        self.assertEqual(self.user_rows(SUB_A), 1)

    def test_a_fresh_sign_in_erases_again_and_makes_every_earlier_session_unusable(self):
        self.erase_a()
        _next_whole_second()
        fresh = signed_fresh(SUB_A)
        self.assertEqual(self.call("POST", "/consent", fresh).status_code, 200)
        self.assertEqual(self.call("POST", "/experiences", fresh, json=NEW_ROLE).status_code, 200)
        res = self.call("POST", "/account/delete", fresh, json={"confirm": "DELETE"})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["counts"]["experiences"], 1)
        _next_whole_second()
        self.assertEqual(self.call("GET", "/experiences", fresh).status_code, 401, "the token that erased is now older than that erasure")
        self.assertEqual(self.call("GET", "/experiences", self.old_a).status_code, 401)
        self.assertEqual(self.user_rows(SUB_A), 0)

    # -- unrelated members -------------------------------------------------------------------
    def test_the_other_member_is_unaffected_and_their_token_still_works(self):
        self.erase_a()
        res = self.call("GET", "/experiences", signed_before_erasure(SUB_B))
        self.assertEqual(res.status_code, 200)
        self.assertEqual([row["title"] for row in res.json()], ["Role B"])
        self.assertEqual(self.user_rows(SUB_B), 1)


class ErasureMarkerRules(OwnershipTestCase):
    """Marker storage, lifetime, failure behavior. Imports of the new module are inside the tests on purpose."""

    def erase_a(self):
        self.build_world()
        res = self.call("POST", "/account/delete", self.old_a(), json={"confirm": "DELETE"})
        self.assertEqual(res.status_code, 200, res.text)

    def old_a(self):
        return signed_before_erasure(SUB_A)

    def user_rows(self, sub):
        with self.Session() as s:
            return s.query(User).filter(User.cognito_sub == sub).count()

    def marker_rows(self):
        from models import AccountErasureMarker
        with self.Session() as s:
            return [(row.subject_digest, row.erased_at) for row in s.query(AccountErasureMarker).all()]

    def test_the_marker_keeps_a_digest_of_the_subject_not_the_subject(self):
        self.erase_a()
        rows = self.marker_rows()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0][0], hashlib.sha256(SUB_A.encode("utf-8")).hexdigest())
        self.assertNotIn(SUB_A, repr(rows))

    def test_a_failed_erasure_leaves_no_marker_and_deletes_nothing(self):
        import career.routes as routes
        self.build_world()
        real = routes._delete_rows
        calls = {"n": 0}

        def flaky(db, model, **filters):
            calls["n"] += 1
            if calls["n"] == 5:
                raise RuntimeError("the database went away half-way")
            return real(db, model, **filters)

        with mock.patch.object(routes, "_delete_rows", flaky):
            with self.assertRaises(RuntimeError):
                self.call("POST", "/account/delete", self.old_a(), json={"confirm": "DELETE"})
        self.assertEqual(self.marker_rows(), [])
        self.assertEqual(self.user_rows(SUB_A), 1)

    def expire_all_markers(self):
        from auth.erasure import ERASURE_MARKER_WINDOW
        old_time = datetime.now(timezone.utc) - ERASURE_MARKER_WINDOW - timedelta(days=1)
        with self.Session() as s:
            s.execute(text("UPDATE account_erasure_markers SET erased_at = :t"), {"t": old_time.replace(tzinfo=None)})
            s.commit()
        return old_time

    def test_an_expired_marker_is_no_longer_enforced_and_an_erasure_renews_or_prunes_it(self):
        from auth.erasure import ERASURE_MARKER_WINDOW
        digest_a = hashlib.sha256(SUB_A.encode("utf-8")).hexdigest()
        digest_b = hashlib.sha256(SUB_B.encode("utf-8")).hexdigest()
        self.erase_a()
        self.expire_all_markers()
        # the window has passed, so by design the marker no longer applies (pre-erasure refresh tokens have expired by then)
        self.assertEqual(self.call("GET", "/me", self.old_a()).status_code, 200)
        # the same person erasing again while their old marker has expired: the erasure runs and renews the marker
        self.assertEqual(self.call("POST", "/account/delete", self.old_a(), json={"confirm": "DELETE"}).status_code, 200)
        rows = dict(self.marker_rows())
        self.assertEqual(list(rows), [digest_a])
        renewed = rows[digest_a]
        renewed = renewed if renewed.tzinfo is not None else renewed.replace(tzinfo=timezone.utc)
        self.assertGreater(renewed, datetime.now(timezone.utc) - timedelta(minutes=5), "the erasure renewed the marker")
        # the next erasure, by another member, prunes an expired row so nothing is kept longer than the window
        self.expire_all_markers()
        self.assertEqual(self.call("GET", "/me", signed_before_erasure(SUB_B)).status_code, 200)
        self.assertEqual(self.call("POST", "/account/delete", signed_before_erasure(SUB_B), json={"confirm": "DELETE"}).status_code, 200)
        self.assertEqual([digest for digest, _ in self.marker_rows()], [digest_b])
        self.assertLess(ERASURE_MARKER_WINDOW, timedelta(days=60), "the window stays well short of a year")

    def test_a_database_error_while_checking_the_marker_fails_closed(self):
        self.erase_a()
        _next_whole_second()
        boom = OperationalError("SELECT", {}, Exception("database unavailable"))
        with mock.patch("auth.dependencies.active_erasure_time", side_effect=boom):
            with self.assertRaises(OperationalError):
                self.call("POST", "/consent", signed_fresh(SUB_A))
        self.assertEqual(self.user_rows(SUB_A), 0, "no account may be provisioned while the marker cannot be read")

    def test_without_the_marker_table_sign_in_still_works_and_erasure_refuses_before_deleting(self):
        import auth.erasure as erasure
        self.build_world()
        with self.Session() as s:
            s.execute(text("DROP TABLE account_erasure_markers"))
            s.commit()
        with mock.patch.object(erasure, "_marker_table_seen", False):
            self.assertEqual(self.call("GET", "/me", self.b).status_code, 200, "a database that is not yet migrated must not stop everyone")
            res = self.call("POST", "/account/delete", signed_before_erasure(SUB_A), json={"confirm": "DELETE"})
            self.assertEqual(res.status_code, 503)
            self.assertEqual(self.user_rows(SUB_A), 1, "nothing is erased without the marker")
            self.assertEqual(len(self.call("GET", "/experiences", self.a).json()), 1)


class ErasureRules(unittest.TestCase):
    """Pure rules, no database: the freshness boundary and the window."""

    def test_a_sign_in_is_fresh_only_when_its_second_is_later_than_the_erasure_second(self):
        from auth.erasure import is_fresh_sign_in
        erased = datetime(2026, 12, 26, 12, 0, 0, 500000, tzinfo=timezone.utc)
        floor = int(erased.timestamp())
        self.assertFalse(is_fresh_sign_in({"auth_time": floor}, erased), "same second as the erasure")
        self.assertFalse(is_fresh_sign_in({"auth_time": floor - 1}, erased), "before the erasure")
        self.assertTrue(is_fresh_sign_in({"auth_time": floor + 1}, erased))
        self.assertTrue(is_fresh_sign_in({"auth_time": float(floor + 1)}, erased))
        for bad in (None, "", "1", True, False, [], {}):
            with self.subTest(bad):
                self.assertFalse(is_fresh_sign_in({"auth_time": bad}, erased))
        self.assertFalse(is_fresh_sign_in({}, erased), "no claim at all")

    def test_the_window_is_at_least_as_long_as_a_thirty_day_refresh_token(self):
        from auth.erasure import ERASURE_MARKER_WINDOW
        self.assertGreaterEqual(ERASURE_MARKER_WINDOW, timedelta(days=30))


class MarkerMigration(unittest.TestCase):
    """Migration 0025 applies and reverses on an empty SQLite database, and its table matches the model."""

    def test_0025_creates_exactly_the_marker_table_and_its_downgrade_removes_it(self):
        import importlib.util
        from pathlib import Path
        from alembic.migration import MigrationContext
        from alembic.operations import Operations
        from sqlalchemy import create_engine
        from sqlalchemy import inspect as sa_inspect
        from sqlalchemy.pool import StaticPool
        from models import AccountErasureMarker

        path = Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0025_account_erasure_markers.py"
        spec = importlib.util.spec_from_file_location(path.stem, path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertEqual((module.revision, module.down_revision), ("0025", "0024"))

        engine = create_engine("sqlite://", poolclass=StaticPool)
        with engine.begin() as conn:
            with Operations.context(MigrationContext.configure(conn)):
                module.upgrade()
            inspector = sa_inspect(conn)
            self.assertEqual({c["name"] for c in inspector.get_columns("account_erasure_markers")}, {"subject_digest", "erased_at"})
            self.assertEqual({c.name for c in AccountErasureMarker.__table__.columns}, {"subject_digest", "erased_at"}, "migration and model agree")
            self.assertEqual(inspector.get_pk_constraint("account_erasure_markers")["constrained_columns"], ["subject_digest"])
            with Operations.context(MigrationContext.configure(conn)):
                module.downgrade()
            self.assertFalse(sa_inspect(conn).has_table("account_erasure_markers"))
        engine.dispose()


if __name__ == "__main__":
    unittest.main()
