"""An identical replacement of a resume interview is detected by a server-owned revision (PR #74, S5).

Defect reproduced on the old head 336723a (synthetic, SQLite, mocked AI): the state token covered the saved content only. An
identical restart returned the same token, a round sent with the old token ran the AI after an identical delete-and-recreate,
and a round in flight across an identical replacement was applied.

The fix: each draft has a random, server-owned revision (migration 0021). It is part of the state token and is replaced on
every start, replacement and successful round, even when the content is the same. Reads and failed rounds leave it alone, so a
page's token stays valid until the interview really changes.

What these tests prove (SQLite, synthetic data, mocked AI): identical restart, identical delete-and-recreate, an identical
replacement during an in-flight round, same-token rounds committing once, fresh tokens after a success, unchanged tokens after
a failure, stable reads, refusal of missing, malformed, cross-account and pre-revision tokens, and the migration's backfill,
single head and downgrade. What they do NOT prove: PostgreSQL row-lock behaviour under real concurrency (SQLite ignores
FOR UPDATE), the migration on PostgreSQL, the browser page, or real AI behaviour.

Run from the backend folder:  python -m unittest tests.test_interview_revision_guard -v
"""
import hashlib
import importlib.util
import io
import json
import os
import pathlib
import re
import unittest
from datetime import datetime, timezone
from unittest import mock

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.pool import StaticPool

import abuse_guard
from elevate import ElevateError
from models import ResumeIngestionDraft, new_interview_revision
from tests.test_ownership import SUB_A, SUB_B, OwnershipTestCase

VERSIONS = pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions"
MIGRATION = VERSIONS / "0021_add_resume_draft_revision.py"

ANSWER = "I opened the register alone on Saturday and balanced the drawer at close"
STALE_CODE = "interview_changed"

ROLES_1 = [{"title": "Cashier", "organization": "Corner Shop", "bullets": []}]
CATEGORIES_1 = ["Customer service"]
PENDING_1 = [{"id": "q1", "category": "Customer service", "question": "Which shift did you cover?", "type": "detail"}]
# What /resume-start saves for this interview: round 1, no facts, no history. The same every time, so a restart is identical.
START_RESULT = {
    "analysis_summary": "Summary", "roles": ROLES_1, "education": [], "certifications": [],
    "categories": CATEGORIES_1, "questions": PENDING_1, "skills": [],
}
STALE_ROLES = [{"title": "Stale page role", "organization": "Old Shop", "bullets": ["Typed in the other tab"]}]
NEXT_QUESTION = {"stage": "questions", "questions": [{"id": "q2", "question": "Who did you train?", "type": "detail"}]}


class InterviewRevisionGuard(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        # Same isolation as the other guard tests: a fresh limiter, so a burst of AI-route calls here is not throttled.
        for patcher in (
            mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "1000/60"}),
            mock.patch.object(abuse_guard, "LIMITER", abuse_guard.SlidingWindowLimiter()),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        abuse_guard.IN_FLIGHT.reset()

    # -- helpers -------------------------------------------------------------------------------------------------
    def put_identical_draft(self, sub):
        """The interview as /resume-start saves it. Calling this twice gives the same content, never the same revision."""
        pid = self.profile_id_for(sub)
        with self.Session() as s:
            s.add(ResumeIngestionDraft(
                career_profile_id=pid, analysis_summary="Summary", roles=ROLES_1, categories=CATEGORIES_1,
                pending_questions=PENDING_1, round_number=1, history=[], discovered_facts=[],
                updated_at=datetime.now(timezone.utc),
            ))
            s.commit()

    def replace_identically(self, sub):
        """Another tab or device overwrites the interview with exactly the same content. Like /resume-start, it rotates the revision."""
        pid = self.profile_id_for(sub)
        with self.Session() as s:
            row = s.query(ResumeIngestionDraft).filter_by(career_profile_id=pid).one()
            row.analysis_summary, row.roles, row.categories = "Summary", ROLES_1, CATEGORIES_1
            row.pending_questions, row.round_number, row.history, row.discovered_facts = PENDING_1, 1, [], []
            row.revision = new_interview_revision()
            s.commit()

    def saved(self, sub):
        with self.Session() as s:
            row = s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile_id_for(sub)).one_or_none()
            if row is None:
                return None
            return {
                "roles": row.roles, "categories": row.categories, "pending": row.pending_questions,
                "round": row.round_number, "facts": row.discovered_facts, "history": row.history,
                "revision": row.revision,
                "updated_at": row.updated_at.replace(tzinfo=None) if row.updated_at else None,
            }

    def experiences(self, sub):
        from models import Experience
        with self.Session() as s:
            return s.query(Experience).filter_by(career_profile_id=self.profile_id_for(sub)).count()

    def read_token(self, who):
        return self.call("GET", "/resume-draft", who).json().get("state_token")

    def start_identically(self, who):
        with mock.patch("career.routes.start_resume_review", return_value=START_RESULT):
            return self.call(
                "POST", "/resume-start", who,
                files={"resume_file": ("resume.txt", io.BytesIO(b"Jane Doe. Cashier at a corner shop for five years."), "text/plain")},
            )

    def discover(self, who, token, *, ai_side_effect=None):
        payload = {
            "resume_data": {"roles": ROLES_1}, "categories": CATEGORIES_1,
            "history": [{"id": "q1", "category": "Customer service", "question": PENDING_1[0]["question"], "type": "detail", "answer": ANSWER}],
            "round_number": 2,
        }
        if token is not None:
            payload["state_token"] = token
        ai_kwargs = {"side_effect": ai_side_effect} if ai_side_effect else {"return_value": NEXT_QUESTION}
        with mock.patch("career.routes.discover", **ai_kwargs) as ai:
            res = self.call("POST", "/resume-discover", who, json=payload)
        return res, ai

    def save(self, who, token):
        payload = {"roles": STALE_ROLES, "education": [], "certifications": []}
        if token is not None:
            payload["state_token"] = token
        return self.call("POST", "/resume-save", who, json=payload)

    # -- an identical restart is a new interview (S5) ------------------------------------------------------------
    def test_an_identical_restart_through_resume_start_refuses_the_old_token_everywhere(self):
        self.onboard(self.a)
        self.put_identical_draft(SUB_A)
        old = self.read_token(self.a)
        before = self.saved(SUB_A)

        res = self.start_identically(self.a)

        self.assertEqual(res.status_code, 200, res.text)
        new = res.json()["state_token"]
        self.assertNotEqual(new, old, "an identical restart is a new interview, so it has a new token")
        self.assertEqual(self.read_token(self.a), new, "the page reads back the token the start returned")
        after = self.saved(SUB_A)
        self.assertEqual(
            {k: after[k] for k in ("roles", "categories", "pending", "round", "facts")},
            {k: before[k] for k in ("roles", "categories", "pending", "round", "facts")},
            "the content really is identical",
        )
        self.assertNotEqual(after["revision"], before["revision"])

        res, ai = self.discover(self.a, old)
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json().get("code"), STALE_CODE)
        ai.assert_not_called()

        res = self.save(self.a, old)
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(self.experiences(SUB_A), 0, "the stale save wrote nothing to the profile")
        self.assertIsNotNone(self.saved(SUB_A), "the restarted draft is not deleted by a stale save")

    def test_an_identical_delete_and_recreate_refuses_the_old_token(self):
        self.onboard(self.a)
        self.put_identical_draft(SUB_A)
        old = self.read_token(self.a)

        # The page's Start over sends the token of the interview it shows (#505); this is that same, current token.
        self.assertEqual(self.call("DELETE", "/resume-draft", self.a, json={"state_token": self.read_token(self.a)}).status_code, 200)
        self.assertIsNone(self.saved(SUB_A))
        res = self.start_identically(self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertNotEqual(res.json()["state_token"], old)

        res, ai = self.discover(self.a, old)
        self.assertEqual(res.status_code, 409, res.text)
        ai.assert_not_called()

    def test_an_identical_replacement_during_an_in_flight_round_is_refused_under_the_lock(self):
        self.onboard(self.a)
        self.put_identical_draft(SUB_A)
        token = self.read_token(self.a)

        def replaced_while_the_ai_was_running(*_args, **_kwargs):
            self.replace_identically(SUB_A)  # another tab finishes first, with the same content
            return NEXT_QUESTION

        res, ai = self.discover(self.a, token, ai_side_effect=replaced_while_the_ai_was_running)

        ai.assert_called_once()
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(res.json().get("code"), STALE_CODE)
        replacement = self.saved(SUB_A)
        self.assertEqual(replacement["round"], 1, "the stale round did not advance the replacement")
        self.assertEqual(replacement["pending"], PENDING_1, "the stale round did not write its question batch")

    def test_a_revision_is_random_and_not_derived_from_the_content(self):
        values = {new_interview_revision() for _ in range(200)}
        self.assertEqual(len(values), 200)
        self.assertTrue(all(len(v) >= 22 for v in values), "at least 16 random bytes, URL-safe encoded")

        self.onboard(self.a)
        self.put_identical_draft(SUB_A)
        self.onboard(self.b)
        self.put_identical_draft(SUB_B)
        self.assertNotEqual(self.saved(SUB_A)["revision"], self.saved(SUB_B)["revision"], "identical content, different revisions")

    # -- rounds: one commit per token, fresh tokens after success, unchanged after failure -----------------------
    def test_two_rounds_with_the_same_token_commit_once(self):
        self.onboard(self.a)
        self.put_identical_draft(SUB_A)
        token = self.read_token(self.a)

        res, ai = self.discover(self.a, token)
        self.assertEqual(res.status_code, 200, res.text)
        ai.assert_called_once()
        self.assertEqual(self.saved(SUB_A)["round"], 3, "round 1, then one round: the round advanced once")

        res, ai = self.discover(self.a, token)
        self.assertEqual(res.status_code, 409, res.text)
        ai.assert_not_called()
        self.assertEqual(self.saved(SUB_A)["round"], 3, "the second copy of the round wrote nothing")

    def test_a_successful_round_returns_a_fresh_token_that_matches_the_next_read(self):
        self.onboard(self.a)
        self.put_identical_draft(SUB_A)
        old = self.read_token(self.a)

        res, _ai = self.discover(self.a, old)

        self.assertEqual(res.status_code, 200, res.text)
        new = res.json()["state_token"]
        self.assertNotEqual(new, old)
        self.assertEqual(self.read_token(self.a), new)
        self.assertEqual(self.read_token(self.a), new, "a second read is stable")

    def test_a_failed_round_keeps_its_token_so_the_retry_succeeds(self):
        self.onboard(self.a)
        self.put_identical_draft(SUB_A)
        token = self.read_token(self.a)
        before = self.saved(SUB_A)

        res, ai = self.discover(self.a, token, ai_side_effect=ElevateError("provider down"))

        ai.assert_called_once()
        self.assertNotEqual(res.status_code, 200)
        self.assertEqual(self.read_token(self.a), token, "a failed round does not rotate the revision")
        self.assertEqual(self.saved(SUB_A), before, "a failed round writes nothing, not even the timestamp")

        res, ai = self.discover(self.a, token)
        self.assertEqual(res.status_code, 200, res.text)
        ai.assert_called_once()

    def test_reads_do_not_rotate_the_revision_or_move_the_retention_clock(self):
        self.onboard(self.a)
        self.put_identical_draft(SUB_A)
        before = self.saved(SUB_A)
        token = self.read_token(self.a)

        self.assertEqual(self.read_token(self.a), token)
        self.assertEqual(self.read_token(self.a), token)

        after = self.saved(SUB_A)
        self.assertEqual(after["revision"], before["revision"])
        self.assertEqual(after["updated_at"], before["updated_at"], "a read does not extend the draft's retention")

    # -- refusals: missing, malformed, cross-account and pre-revision tokens ----------------------------------------
    def test_missing_malformed_and_cross_account_tokens_are_refused_after_a_rotation(self):
        self.onboard(self.a)
        self.onboard(self.b)
        self.put_identical_draft(SUB_A)
        self.put_identical_draft(SUB_B)
        self.assertEqual(self.start_identically(self.a).status_code, 200)  # A's revision rotates
        b_token = self.read_token(self.b)
        a_before = self.saved(SUB_A)

        for presented in (None, "", "x" * 200, "not-a-real-token", b_token):
            with self.subTest(presented=repr(presented)[:24]):
                res, ai = self.discover(self.a, presented)
                self.assertIn(res.status_code, (409, 422), res.text)  # 422: rejected by validation before the route runs
                ai.assert_not_called()
                res = self.save(self.a, presented)
                self.assertIn(res.status_code, (409, 422), res.text)

        self.assertEqual(self.saved(SUB_A), a_before, "refused calls changed nothing")
        self.assertEqual(self.experiences(SUB_A), 0)

    def test_a_token_issued_before_the_revision_existed_is_refused(self):
        self.onboard(self.a)
        self.put_identical_draft(SUB_A)
        pid = self.profile_id_for(SUB_A)
        # The token formula before migration 0021: the same state, without the revision.
        legacy_state = {
            "profile": pid, "analysis_summary": "Summary", "roles": ROLES_1, "education": [], "certifications": [],
            "categories": CATEGORIES_1, "round_number": 1, "pending_questions": PENDING_1, "discovered_facts": [],
        }
        legacy = hashlib.sha256(
            json.dumps(legacy_state, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str).encode("utf-8")
        ).hexdigest()
        self.assertNotEqual(legacy, self.read_token(self.a))

        res, ai = self.discover(self.a, legacy)
        self.assertEqual(res.status_code, 409, res.text)
        ai.assert_not_called()

        res = self.save(self.a, legacy)
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(self.experiences(SUB_A), 0)
        self.assertIsNotNone(self.saved(SUB_A), "the draft is kept, so the member can re-read it")


def load_migration(path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class RevisionMigration(unittest.TestCase):
    def test_0021_follows_0019_and_the_repository_has_exactly_one_head(self):
        module = load_migration(MIGRATION)
        self.assertEqual((module.revision, module.down_revision), ("0021", "0019"))

        revisions, parents = {}, set()
        for path in VERSIONS.glob("*.py"):
            source = path.read_text(encoding="utf-8")
            rev = re.search(r'^revision\s*=\s*"([^"]+)"', source, re.M)
            down = re.search(r'^down_revision\s*=\s*"([^"]+)"', source, re.M)
            if rev:
                revisions[rev.group(1)] = path.name
            if down:
                parents.add(down.group(1))
        heads = set(revisions) - parents
        self.assertEqual(heads, {"0028"}, f"migration heads: {sorted(heads)}")  # #667 adds 0028 (contact boxes) on top of 0027; #658 added 0026 and 0027 on 0025 (#635)
        self.assertNotIn("0020", revisions, "the deferred 0020 (PR #448) must be reconciled before it joins this chain")

    def test_upgrade_gives_each_existing_draft_its_own_revision_and_downgrade_removes_only_the_column(self):
        module = load_migration(MIGRATION)
        engine = create_engine("sqlite://", poolclass=StaticPool)
        with engine.begin() as conn:
            conn.execute(text(
                "CREATE TABLE resume_ingestion_drafts (id INTEGER PRIMARY KEY, career_profile_id INTEGER NOT NULL UNIQUE, "
                "analysis_summary VARCHAR, roles TEXT, round_number INTEGER NOT NULL DEFAULT 1)"
            ))
            for draft_id in (1, 2, 3):  # three drafts with identical content: the backfill must still give each its own value
                conn.execute(
                    text("INSERT INTO resume_ingestion_drafts (id, career_profile_id, analysis_summary, roles, round_number) "
                         "VALUES (:id, :pid, 'Summary', '[]', 1)"),
                    {"id": draft_id, "pid": 100 + draft_id},
                )
            ctx = MigrationContext.configure(conn)
            with Operations.context(ctx):
                module.upgrade()

            values = [r[0] for r in conn.execute(text("SELECT revision FROM resume_ingestion_drafts ORDER BY id")).fetchall()]
            self.assertEqual(len(values), 3)
            self.assertTrue(all(values), "no existing draft is left without a revision")
            self.assertEqual(len(set(values)), 3, "no two existing drafts share a revision")
            columns = {c["name"]: c for c in inspect(conn).get_columns("resume_ingestion_drafts")}
            self.assertFalse(columns["revision"]["nullable"])
            self.assertEqual(conn.execute(text("SELECT COUNT(*) FROM resume_ingestion_drafts")).scalar(), 3)

            with Operations.context(ctx):
                module.downgrade()

            columns = {c["name"] for c in inspect(conn).get_columns("resume_ingestion_drafts")}
            self.assertEqual(columns, {"id", "career_profile_id", "analysis_summary", "roles", "round_number"})
            self.assertEqual(conn.execute(text("SELECT COUNT(*) FROM resume_ingestion_drafts")).scalar(), 3, "downgrade keeps every draft")


if __name__ == "__main__":
    unittest.main()
