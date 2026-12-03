"""The draft sweep job (FOR REVIEW ONLY, two-phase lifecycle, 2026-12-03): phase 1 marks a draft unchanged for 30 days as
expired and keeps it; phase 2 deletes a draft marked at least 7 days ago. It prints counts only.

Run from the backend folder:  python -m unittest tests.test_draft_sweep -v
Uses the in-memory SQLite test database. Nothing is scheduled or deployed by these tests.
"""
import contextlib
import io
import os
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from career import draft_sweep
from models import ResumeIngestionDraft
from tests.test_ownership import SUB_A, SUB_B, OwnershipTestCase

ROOT = os.path.join(os.path.dirname(__file__), "..", "..")


class DraftSweepJob(OwnershipTestCase):
    def put_draft(self, sub, updated_at):
        pid = self.profile_id_for(sub)
        with self.Session() as s:
            s.add(ResumeIngestionDraft(career_profile_id=pid, roles=[], history=[], updated_at=updated_at))
            s.commit()

    def draft_rows(self):
        with self.Session() as s:
            return s.query(ResumeIngestionDraft).count()

    def test_the_job_marks_expired_drafts_on_the_first_run_and_deletes_none(self):
        self.onboard(self.a)
        self.onboard(self.b)
        now = datetime.now(timezone.utc)
        self.put_draft(SUB_A, now - timedelta(days=40))
        self.put_draft(SUB_B, now - timedelta(days=2))
        out = io.StringIO()
        with mock.patch.object(draft_sweep, "get_session", lambda: self.Session()), contextlib.redirect_stdout(out):
            code = draft_sweep.main()
        self.assertEqual(code, 0)
        self.assertEqual(out.getvalue().strip(), "interview drafts marked: 1, deleted: 0")
        self.assertEqual(self.draft_rows(), 2, "the marked draft is kept until the grace period ends")

    def test_the_job_deletes_a_draft_marked_at_least_seven_days_ago(self):
        from career import draft_retention
        self.onboard(self.a)
        now = datetime.now(timezone.utc)
        self.put_draft(SUB_A, now - timedelta(days=40))
        with self.Session() as s:
            draft_retention.sweep_stale_drafts(s, now=now - timedelta(days=7))  # marked 7 days before the run below
        out = io.StringIO()
        with mock.patch.object(draft_sweep, "get_session", lambda: self.Session()), contextlib.redirect_stdout(out):
            draft_sweep.main()
        self.assertEqual(out.getvalue().strip(), "interview drafts marked: 0, deleted: 1")
        self.assertEqual(self.draft_rows(), 0)

    def test_the_job_prints_no_draft_content(self):
        self.onboard(self.a)
        self.put_draft(SUB_A, datetime.now(timezone.utc) - timedelta(days=40))
        out = io.StringIO()
        with mock.patch.object(draft_sweep, "get_session", lambda: self.Session()), contextlib.redirect_stdout(out):
            draft_sweep.main()
        self.assertNotIn("roles", out.getvalue())
        self.assertNotIn("history", out.getvalue())

    def test_a_save_that_lands_after_the_read_stops_the_mark(self):
        # A member saves between the sweep's read and its mark. The mark must not apply, so the fresh draft is not hidden.
        from career import draft_retention
        self.onboard(self.a)
        pid = self.profile_id_for(SUB_A)
        now = datetime.now(timezone.utc)
        self.put_draft(SUB_A, now - timedelta(days=40))
        with self.Session() as reader:
            stale = reader.query(ResumeIngestionDraft).filter_by(career_profile_id=pid).one()
            with self.Session() as writer:
                row = writer.query(ResumeIngestionDraft).filter_by(career_profile_id=pid).one()
                row.roles = [{"title": "Saved just now"}]
                writer.commit()
            marked, notice = draft_retention._mark_expired(reader, stale, now)
        self.assertEqual((marked, notice), (False, False))
        with self.Session() as s:
            row = s.query(ResumeIngestionDraft).filter_by(career_profile_id=pid).one()
            self.assertIsNone(row.expired_at)
            self.assertEqual(row.roles, [{"title": "Saved just now"}])

    def test_the_render_cron_is_not_declared_on_this_branch(self):
        with open(os.path.join(ROOT, "render.yaml"), encoding="utf-8") as f:
            text = f.read()
        self.assertNotIn("creating-tomorrow-draft-sweep", text)
        self.assertNotIn("draft_sweep", text)


class NullTimestampIsExpired(unittest.TestCase):
    """A draft with no recorded last change is treated as expired (defensive). The database column is NOT NULL, so this
    cannot happen in a stored row; the test covers the code path the sweep relies on."""

    def test_a_draft_with_no_updated_at_is_treated_as_expired(self):
        from career.draft_retention import _expired
        now = datetime.now(timezone.utc)
        no_timestamp = type("Row", (), {"updated_at": None})()
        self.assertTrue(_expired(no_timestamp, now))

    def test_a_recent_draft_is_not_expired_by_the_same_rule(self):
        from career.draft_retention import _expired
        now = datetime.now(timezone.utc)
        recent = type("Row", (), {"updated_at": now - timedelta(days=1)})()
        self.assertFalse(_expired(recent, now))

if __name__ == "__main__":
    unittest.main()
