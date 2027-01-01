"""Skill-scan save: the skill rows and their scan history are written together, and an unclear outcome can be repeated safely (#542).

Defect on the base 84bcd5e2 (synthetic, SQLite, route called directly): POST /skill-scan-save committed the skill rows and then
committed the scan history in a second transaction. A failure between the two left skills without their history. A lost response
after the first commit left the page with no way to tell whether the save happened, and a retry of the same save then wrote every
skill again. The retry was never recognised as a repeat.

The fix: one transaction for the rows and the history. A save from the page carries an operation id; the first attempt's history
record keeps it, together with a fingerprint of what was written. A repeat with the same id and the same content returns the first
result and writes nothing. The same id with different content is refused with 409 and writes nothing. Ids are scoped to the
profile that made them, so another account never sees or replays them. Legitimate repeats of the same skill, with a different id,
are kept, and no name is merged or deleted.

What these tests prove: on SQLite, with the route called directly and the AI not involved. What they do NOT prove: the PostgreSQL
row lock that serialises concurrent saves for one profile (SQLite ignores FOR UPDATE). The C-52 gate runs against PostgreSQL 18
separately. Synthetic data only.

Run from the backend folder:  python -m unittest tests.test_skill_scan_save_integrity -v
"""
import asyncio
import inspect
import unittest
from datetime import datetime, timezone
from unittest import mock

from fastapi import HTTPException
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from career import routes
from career.routes import SkillScanFactAssignment, SkillScanSaveRequest
from db import Base
from models import CareerProfile, Experience, ScanHistory, Skill, User

OP = "op-7b1f0c2e-aaaa-4bbb-8ccc-000000000001"


class StorageFailure(Exception):
    """Stands in for a database write the server refuses."""


def fact(name, experience_id=None, source_text=""):
    return SkillScanFactAssignment(name=name, source_text=source_text, experience_id=experience_id)


class SkillScanSaveIntegrity(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(engine)
        self.addCleanup(engine.dispose)
        self.Session = sessionmaker(bind=engine)
        now = datetime.now(timezone.utc)
        with self.Session() as s:
            a = User(cognito_sub="skill-scan-member-a", consent_given_at=now)
            b = User(cognito_sub="skill-scan-member-b", consent_given_at=now)
            s.add_all([a, b])
            s.flush()
            pa = CareerProfile(user_id=a.id)
            pb = CareerProfile(user_id=b.id)
            s.add_all([pa, pb])
            s.flush()
            role_a1 = Experience(career_profile_id=pa.id, title="Cashier", organization="Corner Shop")
            role_a2 = Experience(career_profile_id=pa.id, title="Team lead", organization="Depot")
            role_b = Experience(career_profile_id=pb.id, title="Analyst", organization="Office")
            s.add_all([role_a1, role_a2, role_b])
            s.commit()
            self.ids = {
                "a": a.id, "b": b.id, "profile_a": pa.id, "profile_b": pb.id,
                "role_a1": role_a1.id, "role_a2": role_a2.id, "role_b": role_b.id,
            }

    # -- one request through the route, with its own session as get_db_session gives it, closed afterwards --------------
    def save(self, who="a", facts=None, op=OP, summary="Found in my cashier work.", categories=("Customer service",)):
        if facts is None:
            facts = [fact("Customer service", self.ids["role_a1"], "Trained new staff")]
        db = self.Session()
        try:
            req = SkillScanSaveRequest(
                confirmed_facts=facts, analysis_summary=summary, categories=list(categories), operation_id=op
            )
            current_user = db.get(User, self.ids[who])
            return asyncio.run(routes.skill_scan_save(req=req, current_user=current_user, db=db))
        finally:
            db.close()

    def counts(self, who="a"):
        """(skill rows, skill-scan history rows) for one profile, from a fresh session that sees only what was committed."""
        with self.Session() as s:
            pid = self.ids["profile_" + who]
            skills = s.query(Skill).filter_by(career_profile_id=pid).count()
            scans = s.query(ScanHistory).filter_by(career_profile_id=pid, scan_type="skill_scan").count()
            return skills, scans

    # -- pre-commit refusal ---------------------------------------------------------------------------------------------
    def test_refusal_before_the_commit_writes_nothing(self):
        # The first fact is valid and the second names a role that belongs to someone else. Nothing may be left behind.
        facts = [fact("Good skill", self.ids["role_a1"]), fact("Not my role", self.ids["role_b"])]
        with self.assertRaises(HTTPException) as refused:
            self.save(facts=facts)
        self.assertEqual(refused.exception.status_code, 400)
        self.assertEqual(self.counts(), (0, 0))
        # A later, valid save with a new intent works normally
        self.assertEqual(len(self.save(op="op-after-refusal-0001")["skills"]), 1)
        self.assertEqual(self.counts(), (1, 1))

    # -- post-commit lost response --------------------------------------------------------------------------------------
    def test_lost_response_then_the_same_save_again_adds_nothing_twice(self):
        real = routes._skill_to_dict
        calls = {"n": 0}

        def response_lost_after_commit(s):
            calls["n"] += 1
            if calls["n"] == 1:
                raise ConnectionResetError("response lost after the commit")
            return real(s)

        with mock.patch.object(routes, "_skill_to_dict", side_effect=response_lost_after_commit):
            with self.assertRaises(ConnectionResetError):
                self.save()
        self.assertEqual(self.counts(), (1, 1), "the save did commit; only its response was lost")

        retry = self.save()  # the page sends the same save again, with the same operation id
        self.assertEqual(self.counts(), (1, 1), "the repeat must not write the skill or the history again")
        self.assertEqual(len(retry["skills"]), 1)

    def test_repeated_tap_with_the_same_operation_saves_once(self):
        first = self.save()
        second = self.save()
        self.assertEqual(self.counts(), (1, 1))
        self.assertEqual(second["scan_history_id"], first["scan_history_id"])
        self.assertEqual([s["id"] for s in second["skills"]], [s["id"] for s in first["skills"]])

    def test_retry_of_the_same_intent_returns_the_first_result(self):
        first = self.save()
        again = self.save()
        self.assertEqual(again["skills"], first["skills"], "same skill rows, same ids, same content")
        self.assertEqual(again["scan_history_id"], first["scan_history_id"])
        self.assertTrue(again.get("replayed"))

    # -- second commit failure (negative control for the old two-transaction save) ----------------------------------------
    def test_failure_writing_the_history_leaves_no_skills_without_it(self):
        def refuse_history_row(mapper, connection, target):
            raise StorageFailure("history write refused")

        event.listen(ScanHistory, "before_insert", refuse_history_row)
        try:
            with self.assertRaises(StorageFailure):
                self.save()
        finally:
            event.remove(ScanHistory, "before_insert", refuse_history_row)
        self.assertEqual(self.counts(), (0, 0), "the skill rows and the history are one unit: neither is kept")
        self.save()  # the page's retry with the same intent
        self.assertEqual(self.counts(), (1, 1))

    # -- same operation id, different content ----------------------------------------------------------------------------
    def test_same_operation_with_different_content_is_refused_and_writes_nothing(self):
        self.save(facts=[fact("Mentoring", self.ids["role_a1"])])
        with self.assertRaises(HTTPException) as conflict:
            self.save(facts=[fact("Budgeting", self.ids["role_a1"])])
        self.assertEqual(conflict.exception.status_code, 409)
        self.assertEqual(self.counts(), (1, 1))

    # -- separate legitimate intents are kept; nothing is merged by name --------------------------------------------------
    def test_a_separate_intent_for_the_same_skill_is_saved_again(self):
        self.save(op="op-first-intent-0001", facts=[fact("Mentoring", self.ids["role_a1"])])
        self.save(op="op-second-intent-0002", facts=[fact("Mentoring", self.ids["role_a1"])])
        self.assertEqual(self.counts(), (2, 2))

    def test_same_name_for_two_roles_and_look_alike_names_stay_distinct_and_exact(self):
        facts = [
            fact("Customer service", self.ids["role_a1"]),
            fact("Customer service", self.ids["role_a2"]),
            fact("Résumé writing"),
            fact("Resume writing"),
            fact("C++"),
            fact("C"),
        ]
        result = self.save(facts=facts)
        self.assertEqual(sorted(s["name"] for s in result["skills"]), sorted(f.name for f in facts))
        self.assertEqual(self.counts(), (6, 1))

    # -- accounts -------------------------------------------------------------------------------------------------------
    def test_another_account_using_the_same_operation_id_neither_sees_nor_replays_it(self):
        a = self.save("a", facts=[fact("Mentoring", self.ids["role_a1"])])
        b = self.save("b", facts=[fact("Mentoring", self.ids["role_b"])])
        self.assertEqual(self.counts("a"), (1, 1))
        self.assertEqual(self.counts("b"), (1, 1))
        self.assertNotEqual(b["skills"][0]["id"], a["skills"][0]["id"])
        again = self.save("a", facts=[fact("Mentoring", self.ids["role_a1"])])
        self.assertEqual(again["scan_history_id"], a["scan_history_id"], "A's own retry still finds A's record")
        self.assertEqual(self.counts("a"), (1, 1))
        self.assertEqual(self.counts("b"), (1, 1))

    # -- a retry never brings back a skill the person has since removed --------------------------------------------------
    def test_a_retry_does_not_restore_a_skill_removed_since_the_first_save(self):
        first = self.save(facts=[fact("Mentoring", self.ids["role_a1"])])
        with self.Session() as s:
            s.delete(s.get(Skill, first["skills"][0]["id"]))
            s.commit()
        again = self.save(facts=[fact("Mentoring", self.ids["role_a1"])])
        self.assertEqual(again["skills"], [])
        self.assertEqual(self.counts(), (0, 1))

    # -- compatibility and empty input ----------------------------------------------------------------------------------
    def test_a_page_that_sends_no_operation_id_still_saves(self):
        result = self.save(op=None)
        self.assertEqual(len(result["skills"]), 1)
        self.assertIsNotNone(result["scan_history_id"])
        self.assertEqual(self.counts(), (1, 1))

    def test_nothing_to_save_writes_nothing(self):
        result = self.save(facts=[fact("   ")])
        self.assertEqual(result["skills"], [])
        self.assertIsNone(result["scan_history_id"])
        self.assertEqual(self.counts(), (0, 0))

    # -- the lock that serialises concurrent saves with one operation id (its effect is proven only on PostgreSQL) -------
    def test_a_save_with_an_operation_id_takes_the_profile_row_lock_before_it_looks_for_an_earlier_attempt(self):
        source = inspect.getsource(routes.skill_scan_save)
        self.assertIn("with_for_update()", source)
        self.assertLess(source.index("with_for_update()"), source.index("_find_skill_scan_operation("))


if __name__ == "__main__":
    unittest.main()
