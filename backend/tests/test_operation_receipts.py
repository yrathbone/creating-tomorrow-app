"""Owner-bound operation receipts and the layout revision (migration 0024, #578 and #580).

Same real-token harness as the ownership suite, on an in-memory SQLite database with synthetic people and data. SQLite does
not enforce foreign keys here and has no row-lock race, so the concurrency behavior is simulated at the point where it
matters (a duplicate key that committed after the first read). The PostgreSQL checks of the same behavior live in
test_postgres_operation_receipts.py and run only against a disposable, configured database.

Run from the backend folder:  py -3.12 -m unittest tests.test_operation_receipts
"""
import os
import uuid
import unittest
from unittest import mock

from sqlalchemy import event, inspect, text

from career import operation_receipts as receipts
from models import CareerOperationReceipt, CareerProfile, Skill, User
from tests.test_ownership import OwnershipTestCase, SUB_A, SUB_B

SYNTHETIC_DIGEST_KEY = "synthetic-operation-digest-key-0024-not-a-secret"


def new_key() -> str:
    return str(uuid.uuid4())


class OperationReceiptRoutes(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        env = mock.patch.dict(os.environ, {receipts.SECRET_ENV: SYNTHETIC_DIGEST_KEY})
        env.start()
        self.addCleanup(env.stop)

    # -- helpers -------------------------------------------------------
    def keyed(self, who, key):
        return {**who, "Idempotency-Key": key}

    def post_skill(self, who, name, key=None, **extra):
        headers = who if key is None else self.keyed(who, key)
        return self.client.request("POST", "/api/career/skills", headers=headers, json={"name": name, **extra})

    def put_layout(self, who, layout, key=None, expected=None):
        body = {"layout": layout}
        if expected is not None:
            body["expected_revision"] = expected
        headers = who if key is None else self.keyed(who, key)
        return self.client.request("PUT", "/api/career/resume-layout", headers=headers, json=body)

    def lookup(self, who, key):
        return self.client.request("GET", f"/api/career/operations/{key}", headers=who)

    def count(self, model, **filters):
        with self.Session() as s:
            return s.query(model).filter_by(**filters).count()

    def owner_id(self, sub):
        with self.Session() as s:
            return s.query(User.id).filter_by(cognito_sub=sub).scalar()

    def stored_layout(self):
        with self.Session() as s:
            profile = s.query(CareerProfile).one()
            return profile.preferred_resume_layout, profile.preferred_resume_layout_revision

    # -- keyed skill saves ---------------------------------------------
    def test_keyed_save_writes_once_and_a_repeat_returns_the_same_skill(self):
        self.onboard(self.a)
        key = new_key()
        first = self.post_skill(self.a, "Customer care", key=key)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertNotIn("replayed", first.json())
        second = self.post_skill(self.a, "Customer care", key=key)
        self.assertEqual(second.status_code, 200, second.text)
        self.assertEqual(second.json(), {**first.json(), "replayed": True})
        self.assertEqual(self.count(Skill), 1, "a repeat with the same key must not write a second skill")
        self.assertEqual(self.count(CareerOperationReceipt), 1)

    def test_same_key_with_a_different_request_is_refused_and_writes_nothing(self):
        self.onboard(self.a)
        key = new_key()
        self.assertEqual(self.post_skill(self.a, "Scheduling", key=key).status_code, 200)
        res = self.post_skill(self.a, "Bookkeeping", key=key)
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json()["code"], receipts.CODE_KEY_REUSED)
        self.assertEqual(self.count(Skill), 1)
        self.assertEqual(self.count(Skill, name="Bookkeeping"), 0)

    def test_the_source_text_and_role_are_part_of_the_request(self):
        self.onboard(self.a)
        key = new_key()
        self.assertEqual(self.post_skill(self.a, "Scheduling", key=key, source_text="Ran shifts").status_code, 200)
        self.assertEqual(self.post_skill(self.a, "Scheduling", key=key, source_text="Ran other shifts").status_code, 409)
        self.assertEqual(self.count(Skill), 1)

    def test_a_key_belongs_to_one_owner_only(self):
        self.onboard(self.a)
        self.onboard(self.b)
        key = new_key()
        mine = self.post_skill(self.a, "Scheduling", key=key)
        theirs = self.post_skill(self.b, "Bookkeeping", key=key)
        self.assertEqual(mine.status_code, 200, mine.text)
        self.assertEqual(theirs.status_code, 200, "the same key from another person is a separate save, not a replay")
        self.assertNotEqual(mine.json()["id"], theirs.json()["id"])
        self.assertEqual(self.count(CareerOperationReceipt), 2)
        self.assertEqual(self.post_skill(self.b, "Scheduling", key=key).status_code, 409, "B's key does not replay A's save")

    def test_a_malformed_key_is_refused_before_anything_is_written(self):
        self.onboard(self.a)
        for bad in ("short", "has spaces in it at all", "bad/chars/here/for/a/key!", ""):
            res = self.client.request("POST", "/api/career/skills", headers=self.keyed(self.a, bad), json={"name": "Scheduling"})
            self.assertEqual(res.status_code, 400, bad)
        self.assertEqual(self.count(Skill), 0)
        self.assertEqual(self.count(CareerOperationReceipt), 0)

    def test_a_keyed_save_is_refused_when_the_digest_secret_is_not_configured(self):
        self.onboard(self.a)
        with mock.patch.dict(os.environ, {receipts.SECRET_ENV: ""}):
            res = self.post_skill(self.a, "Scheduling", key=new_key())
        self.assertEqual(res.status_code, 503, res.text)
        self.assertEqual(res.json()["code"], receipts.CODE_NOT_CONFIGURED)
        self.assertIn("Nothing was saved", res.json()["detail"])
        self.assertEqual(self.count(Skill), 0)

    def test_a_short_digest_secret_is_refused_the_same_way(self):
        self.onboard(self.a)
        with mock.patch.dict(os.environ, {receipts.SECRET_ENV: "too-short"}):
            self.assertEqual(self.post_skill(self.a, "Scheduling", key=new_key()).status_code, 503)
        self.assertEqual(self.count(Skill), 0)

    def test_an_unkeyed_save_keeps_the_legacy_behavior(self):
        # Legacy clients still create a new skill each time. That is the residual risk the design records; it is not a pilot path.
        self.onboard(self.a)
        first = self.post_skill(self.a, "Scheduling")
        second = self.post_skill(self.a, "Scheduling")
        self.assertEqual((first.status_code, second.status_code), (200, 200))
        self.assertNotIn("replayed", second.json())
        self.assertEqual(self.count(Skill), 2)
        self.assertEqual(self.count(CareerOperationReceipt), 0)

    def test_a_lost_reply_is_resolved_by_the_receipt_not_by_a_second_write(self):
        self.onboard(self.a)
        key = new_key()
        self.assertEqual(self.post_skill(self.a, "Scheduling", key=key).status_code, 200)  # reply lost in transit
        self.assertEqual(self.post_skill(self.a, "Scheduling", key=key).json()["replayed"], True)
        self.assertEqual(self.count(Skill), 1)

    def test_a_concurrent_duplicate_that_commits_first_is_resolved_as_a_replay(self):
        """Simulates the race: the second request reads 'no receipt', the first commits, then the second's insert conflicts."""
        self.onboard(self.a)
        key = new_key()
        winner = self.post_skill(self.a, "Scheduling", key=key)
        self.assertEqual(winner.status_code, 200)
        real_find = receipts.find_receipt
        calls = []

        def racing_find(db, owner_id, op_key):
            calls.append(op_key)
            return None if len(calls) == 1 else real_find(db, owner_id, op_key)

        with mock.patch("career.routes.find_receipt", side_effect=racing_find):
            res = self.post_skill(self.a, "Scheduling", key=key)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {**winner.json(), "replayed": True})
        self.assertEqual(self.count(Skill), 1, "the losing attempt's skill must be rolled back")
        self.assertEqual(self.count(CareerOperationReceipt), 1)

    def test_a_concurrent_duplicate_with_a_different_request_is_refused(self):
        self.onboard(self.a)
        key = new_key()
        self.assertEqual(self.post_skill(self.a, "Scheduling", key=key).status_code, 200)
        real_find = receipts.find_receipt
        calls = []

        def racing_find(db, owner_id, op_key):
            calls.append(op_key)
            return None if len(calls) == 1 else real_find(db, owner_id, op_key)

        with mock.patch("career.routes.find_receipt", side_effect=racing_find):
            res = self.post_skill(self.a, "Bookkeeping", key=key)
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.json()["code"], receipts.CODE_KEY_REUSED)
        self.assertEqual(self.count(Skill), 1)
        self.assertEqual(self.count(Skill, name="Bookkeeping"), 0)

    def test_a_removed_skill_still_reports_as_saved_and_is_not_written_again(self):
        self.onboard(self.a)
        key = new_key()
        skill_id = self.post_skill(self.a, "Scheduling", key=key).json()["id"]
        self.assertEqual(self.client.request("DELETE", f"/api/career/skills/{skill_id}", headers=self.a).status_code, 200)
        replay = self.post_skill(self.a, "Scheduling", key=key)
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.json(), {"id": skill_id, "replayed": True, "removed": True})
        self.assertEqual(self.count(Skill), 0, "replaying a removed save must not bring the skill back")

    # -- receipt lookup ------------------------------------------------
    def test_lookup_reports_a_saved_skill_for_its_owner(self):
        self.onboard(self.a)
        key = new_key()
        skill_id = self.post_skill(self.a, "Scheduling", key=key).json()["id"]
        res = self.lookup(self.a, key)
        self.assertEqual((res.status_code, res.json()), (200, {"route": "skills.create", "saved": True, "skill_id": skill_id, "skill_present": True}))

    def test_lookup_of_an_unknown_key_and_another_owners_key_look_the_same(self):
        self.onboard(self.a)
        self.onboard(self.b)
        key = new_key()
        self.post_skill(self.a, "Scheduling", key=key)
        unknown = self.lookup(self.b, new_key())
        other_owner = self.lookup(self.b, key)
        self.assertEqual(unknown.status_code, 404)
        self.assertEqual((other_owner.status_code, other_owner.json()), (unknown.status_code, unknown.json()))

    def test_lookup_requires_a_token(self):
        self.assertEqual(self.client.request("GET", f"/api/career/operations/{new_key()}").status_code, 401)

    # -- layout revision and compare-and-set ---------------------------
    def test_the_layout_starts_at_revision_zero_and_a_keyed_save_moves_it_to_one(self):
        self.onboard(self.a)
        self.assertEqual(self.client.request("GET", "/api/career/resume-layout", headers=self.a).json(), {"layout": "classic", "revision": 0})
        res = self.put_layout(self.a, "modern", key=new_key(), expected=0)
        self.assertEqual((res.status_code, res.json()), (200, {"layout": "modern", "revision": 1}), res.text)
        self.assertEqual(self.client.request("GET", "/api/career/resume-layout", headers=self.a).json(), {"layout": "modern", "revision": 1})

    def test_a_save_based_on_an_old_revision_is_refused_without_a_write(self):
        self.onboard(self.a)
        self.assertEqual(self.put_layout(self.a, "modern", key=new_key(), expected=0).status_code, 200)
        stale_key = new_key()
        res = self.put_layout(self.a, "traditional", key=stale_key, expected=0)
        self.assertEqual(res.status_code, 409, res.text)
        body = res.json()
        self.assertEqual((body["code"], body["layout"], body["revision"]), (receipts.CODE_LAYOUT_CHANGED, "modern", 1))
        self.assertEqual(self.stored_layout(), ("modern", 1))
        self.assertEqual(self.lookup(self.a, stale_key).status_code, 404, "a refused save leaves no receipt")

    def test_a_delayed_write_cannot_return_the_layout_to_an_earlier_value(self):
        """ABA: the layout goes back to the value it had before, but the revision keeps moving, so the late write is refused."""
        self.onboard(self.a)
        self.assertEqual(self.put_layout(self.a, "modern", key=new_key(), expected=0).status_code, 200)   # rev 1
        self.assertEqual(self.put_layout(self.a, "classic", key=new_key(), expected=1).status_code, 200)  # rev 2, back to classic
        late = self.put_layout(self.a, "modern", key=new_key(), expected=0)                               # sent long ago
        self.assertEqual(late.status_code, 409, late.text)
        self.assertEqual(self.stored_layout(), (None, 2), "classic is stored as no value, at revision 2")

    def test_a_lost_reply_retry_returns_the_recorded_result_even_after_later_changes(self):
        self.onboard(self.a)
        key = new_key()
        self.assertEqual(self.put_layout(self.a, "traditional", key=key, expected=0).json(), {"layout": "traditional", "revision": 1})
        retry = self.put_layout(self.a, "traditional", key=key, expected=0)
        self.assertEqual((retry.status_code, retry.json()), (200, {"layout": "traditional", "revision": 1, "replayed": True}))
        self.assertEqual(self.put_layout(self.a, "modern", key=new_key(), expected=1).status_code, 200)  # someone else moved on
        later = self.put_layout(self.a, "traditional", key=key, expected=0)
        self.assertEqual((later.status_code, later.json()), (200, {"layout": "traditional", "revision": 1, "replayed": True}))
        self.assertEqual(self.stored_layout(), ("modern", 2), "the replay wrote nothing")

    def test_the_same_layout_key_with_a_different_choice_is_refused(self):
        self.onboard(self.a)
        key = new_key()
        self.put_layout(self.a, "modern", key=key, expected=0)
        res = self.put_layout(self.a, "traditional", key=key, expected=0)
        self.assertEqual((res.status_code, res.json()["code"]), (409, receipts.CODE_KEY_REUSED))
        self.assertEqual(self.stored_layout(), ("modern", 1))

    def test_a_layout_key_and_a_revision_must_come_together(self):
        self.onboard(self.a)
        self.assertEqual(self.put_layout(self.a, "modern", key=new_key()).status_code, 400)
        self.assertEqual(self.put_layout(self.a, "modern", expected=0).status_code, 400)
        self.assertEqual(self.stored_layout(), (None, 0))

    def test_the_revision_must_be_a_non_negative_whole_number(self):
        self.onboard(self.a)
        for bad in (-1, True, 1.5, "1", 2_000_000_001):
            res = self.client.request(
                "PUT", "/api/career/resume-layout", headers=self.keyed(self.a, new_key()),
                json={"layout": "modern", "expected_revision": bad},
            )
            self.assertEqual(res.status_code, 422, (bad, res.text))
        self.assertEqual(self.stored_layout(), (None, 0))

    def test_a_legacy_save_still_saves_and_still_advances_the_revision(self):
        self.onboard(self.a)
        self.assertEqual(self.put_layout(self.a, "modern").json(), {"layout": "modern", "revision": 1})
        self.assertEqual(self.put_layout(self.a, "traditional").json(), {"layout": "traditional", "revision": 2})
        self.assertEqual(self.stored_layout(), ("traditional", 2))

    def test_a_layout_key_is_scoped_to_its_owner(self):
        self.onboard(self.a)
        self.onboard(self.b)
        key = new_key()
        self.assertEqual(self.put_layout(self.a, "modern", key=key, expected=0).status_code, 200)
        res = self.put_layout(self.b, "traditional", key=key, expected=0)
        self.assertEqual((res.status_code, res.json()), (200, {"layout": "traditional", "revision": 1}), "B's save is its own write")
        self.assertEqual(self.lookup(self.b, key).json()["layout"], "traditional")
        self.assertEqual(self.lookup(self.a, key).json()["layout"], "modern")

    def test_layout_lookup_reports_the_recorded_revision_and_layout(self):
        self.onboard(self.a)
        key = new_key()
        self.put_layout(self.a, "traditional", key=key, expected=0)
        self.put_layout(self.a, "modern", key=new_key(), expected=1)
        self.assertEqual(
            self.lookup(self.a, key).json(),
            {"route": "resume-layout.set", "saved": True, "revision": 1, "layout": "traditional"},
        )

    # -- corrections from the private review (#582) ---------------------
    def test_a_layout_read_takes_the_layout_and_its_revision_from_one_statement(self):
        # P1: two separate reads of the deferred columns let a save land between them (old layout, new revision).
        self.onboard(self.a)
        self.put_layout(self.a, "traditional", key=new_key(), expected=0)
        engine = self.Session.kw["bind"]
        seen = []

        def capture(conn, cursor, statement, parameters, context, executemany):
            if statement.lstrip().upper().startswith("SELECT") and "preferred_resume_layout" in statement:
                seen.append(statement)

        event.listen(engine, "before_cursor_execute", capture)
        self.addCleanup(event.remove, engine, "before_cursor_execute", capture)
        self.assertEqual(self.call("GET", "/resume-layout", self.a).json(), {"layout": "traditional", "revision": 1})
        self.assertEqual(len(seen), 1, f"expected one SELECT for both columns, saw {len(seen)}: {seen}")
        self.assertIn("preferred_resume_layout_revision", seen[0])

    def test_a_replay_after_its_role_was_deleted_returns_the_saved_skill(self):
        # P2: the receipt is answered before the live role is checked again, so the earlier save is not turned into a 400.
        self.onboard(self.a)
        exp = self.call("POST", "/experiences", self.a, json={"title": "Role", "organization": "Org"}).json()["id"]
        key = new_key()
        first = self.post_skill(self.a, "Scheduling", key=key, experience_id=exp)
        self.assertEqual(first.status_code, 200, first.text)
        skill_id = first.json()["id"]
        self.assertEqual(self.call("DELETE", f"/experiences/{exp}", self.a).status_code, 200)
        before = self.count(Skill)
        replay = self.post_skill(self.a, "Scheduling", key=key, experience_id=exp)
        self.assertEqual(replay.status_code, 200, replay.text)
        self.assertTrue(replay.json()["replayed"])
        self.assertEqual(replay.json()["id"], skill_id)
        self.assertEqual(self.count(Skill), before, "a replay must not write")

    def test_a_new_save_still_checks_the_role_against_the_live_profile(self):
        self.onboard(self.a)
        exp = self.call("POST", "/experiences", self.a, json={"title": "Role", "organization": "Org"}).json()["id"]
        self.assertEqual(self.call("DELETE", f"/experiences/{exp}", self.a).status_code, 200)
        self.assertEqual(self.post_skill(self.a, "Scheduling", experience_id=exp).status_code, 400)
        refused = self.post_skill(self.a, "Scheduling", key=new_key(), experience_id=exp)
        self.assertEqual(refused.status_code, 400)
        self.assertEqual(self.count(Skill), 0)
        self.assertEqual(self.count(CareerOperationReceipt), 0, "a refused new save writes no receipt")

    # -- deletion ------------------------------------------------------
    def test_deleting_the_account_removes_its_receipts_and_no_one_elses(self):
        self.onboard(self.a)
        self.onboard(self.b)
        self.post_skill(self.a, "Scheduling", key=new_key())
        self.put_layout(self.a, "modern", key=new_key(), expected=0)
        self.post_skill(self.b, "Bookkeeping", key=new_key())
        b_id = self.owner_id(SUB_B)
        res = self.client.request("POST", "/api/career/account/delete", headers=self.a, json={"confirm": "DELETE"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["counts"]["operation_receipts"], 2)
        self.assertEqual(self.count(CareerOperationReceipt, owner_user_id=b_id), 1, "other people's receipts stay")
        self.assertEqual(self.count(CareerOperationReceipt), 1)


class OperationReceiptsBeforeTheUpgrade(OwnershipTestCase):
    """Before migration 0024 is applied, keyed saves and the layout revision are refused with the usual plain 503.
    Unkeyed saves keep working, so pre-upgrade clients are not broken by the new table."""

    def setUp(self):
        super().setUp()
        env = mock.patch.dict(os.environ, {receipts.SECRET_ENV: SYNTHETIC_DIGEST_KEY})
        env.start()
        self.addCleanup(env.stop)
        with self.Session() as s:
            s.execute(text("DROP TABLE career_operation_receipts"))
            s.execute(text("ALTER TABLE career_profiles DROP COLUMN preferred_resume_layout_revision"))
            s.commit()

    def test_keyed_saves_wait_for_the_upgrade_and_write_nothing(self):
        self.onboard(self.a)
        res = self.client.request("POST", "/api/career/skills", headers={**self.a, "Idempotency-Key": new_key()}, json={"name": "Scheduling"})
        self.assertEqual(res.status_code, 503, res.text)
        self.assertIn("not available yet", res.json()["detail"])
        with self.Session() as s:
            self.assertEqual(s.query(Skill).count(), 0)

    def test_unkeyed_skill_saves_still_work(self):
        self.onboard(self.a)
        res = self.client.request("POST", "/api/career/skills", headers=self.a, json={"name": "Scheduling"})
        self.assertEqual(res.status_code, 200, res.text)

    def test_the_layout_route_waits_for_the_upgrade_plainly(self):
        self.onboard(self.a)
        self.assertEqual(self.client.request("GET", "/api/career/resume-layout", headers=self.a).status_code, 503)
        self.assertEqual(self.client.request("PUT", "/api/career/resume-layout", headers=self.a, json={"layout": "modern"}).status_code, 503)

    def test_the_account_still_deletes_before_the_upgrade(self):
        self.onboard(self.a)
        res = self.client.request("POST", "/api/career/account/delete", headers=self.a, json={"confirm": "DELETE"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["counts"]["operation_receipts"], 0)


class ReceiptDigest(unittest.TestCase):
    def test_the_digest_binds_the_route_and_the_payload_and_the_secret(self):
        with mock.patch.dict(os.environ, {receipts.SECRET_ENV: SYNTHETIC_DIGEST_KEY}):
            a = receipts.payload_digest(receipts.ROUTE_SKILL_CREATE, {"name": "Scheduling"})
            self.assertEqual(a, receipts.payload_digest(receipts.ROUTE_SKILL_CREATE, {"name": "Scheduling"}))
            self.assertNotEqual(a, receipts.payload_digest(receipts.ROUTE_LAYOUT_SET, {"name": "Scheduling"}))
            self.assertNotEqual(a, receipts.payload_digest(receipts.ROUTE_SKILL_CREATE, {"name": "Bookkeeping"}))
            self.assertEqual(len(a), 64)
            self.assertNotIn("Scheduling", a)
        with mock.patch.dict(os.environ, {receipts.SECRET_ENV: "another-synthetic-secret-value-0024-xx"}):
            self.assertNotEqual(a, receipts.payload_digest(receipts.ROUTE_SKILL_CREATE, {"name": "Scheduling"}))

    def test_a_guessed_name_cannot_be_checked_without_the_secret(self):
        # A plain SHA-256 of the same canonical text is what a database reader could test guesses against. The keyed digest must differ.
        import hashlib, json
        canonical = json.dumps({"route": receipts.ROUTE_SKILL_CREATE, "payload": {"name": "Scheduling"}}, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        with mock.patch.dict(os.environ, {receipts.SECRET_ENV: SYNTHETIC_DIGEST_KEY}):
            self.assertNotEqual(receipts.payload_digest(receipts.ROUTE_SKILL_CREATE, {"name": "Scheduling"}), hashlib.sha256(canonical.encode()).hexdigest())

    def test_keys_are_checked_for_shape_only(self):
        self.assertIsNone(receipts.parse_operation_key(None))
        key = new_key()
        self.assertEqual(receipts.parse_operation_key(f"  {key}  "), key)
        self.assertEqual(receipts.parse_operation_key("a" * 22), "a" * 22)
        self.assertEqual(receipts.parse_operation_key("a" * 64), "a" * 64)
        for bad in ("a" * 21, "a" * 65, "a" * 20 + " b", "a" * 20 + "%%"):
            with self.assertRaises(Exception, msg=bad):
                receipts.parse_operation_key(bad)


class MigrationShape(unittest.TestCase):
    def test_0024_is_additive_and_follows_0023(self):
        import importlib.util, pathlib
        path = pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0024_operation_receipts_layout_revision.py"
        spec = importlib.util.spec_from_file_location("migration_0024", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertEqual((module.revision, module.down_revision), ("0024", "0023"))
        source = path.read_text(encoding="utf-8")
        upgrade_body = source.split("def upgrade")[1].split("def downgrade")[0]
        for forbidden in ("DELETE", "UPDATE", "TRUNCATE", "DROP"):
            self.assertNotIn(forbidden, upgrade_body, forbidden)  # the upgrade only creates; only the downgrade drops

    def test_the_model_matches_the_migration_columns(self):
        names = {c.name for c in CareerOperationReceipt.__table__.columns}
        self.assertEqual(names, {"id", "owner_user_id", "op_key", "route", "payload_digest", "result_ref", "created_at"})
        profile_column = CareerProfile.__mapper__.attrs["preferred_resume_layout_revision"]
        self.assertTrue(profile_column.deferred)


if __name__ == "__main__":
    unittest.main()
