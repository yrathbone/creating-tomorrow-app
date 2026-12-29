"""#662 item 6: a row whose deletion commits after its 24-hour deadline is a deadline miss, even though the row is gone afterwards.

Controlled clock: the cleanup's own commit moves the clock, so a batch can start before the deadline and commit after it. Fresh
in-memory SQLite per test (inherits the #661 harness). SQLite has no row locks; PostgreSQL behaviour is covered by a separate gated run.
Synthetic data only.

Run from the backend folder:  python3 -m unittest tests.test_answer_draft_late_deletion_662 -v
"""
import json
from dataclasses import asdict
from datetime import timedelta

from career import answer_drafts
from tests.test_answer_drafts_658 import T0
from tests.test_answer_drafts_deadline_661 import DEADLINE, SECRET, Base

BEFORE = T0 + DEADLINE - timedelta(minutes=1)  # a pass that starts and commits before the deadline
AT = T0 + DEADLINE  # the exact deadline: a row is overdue from this instant (as _overdue counts it)
AFTER = T0 + DEADLINE + timedelta(seconds=1)  # a commit that lands one second after the deadline


class LateDeletion(Base):
    def commit_script(self, *steps):
        """Each commit of the cleanup takes the next step, as (clock time, outcome). "ok" commits. "fail" raises before the commit,
        so the rows stay. "lost" commits and then raises, as a lost acknowledgement does. Commits after the steps run normally."""
        pending = list(steps)
        original = self.Session

        def factory():
            db = original()
            real_commit = db.commit

            def commit():
                if not pending:
                    return real_commit()
                at, outcome = pending.pop(0)
                self.now = at  # the moment this commit lands
                if outcome == "fail":
                    raise ConnectionError("lost before the commit")
                real_commit()
                if outcome == "lost":
                    raise ConnectionError("acknowledgement lost")
                return None

            db.commit = commit
            return db

        return factory

    def run_script(self, factory, **kw):
        kw.setdefault("sleep", lambda seconds: None)
        return self.run_cleanup_with(factory, **kw)

    def run_cleanup_with(self, factory, **kw):
        from career import answer_draft_cleanup as cleanup

        return cleanup.run(factory, clock=lambda: self.now, **kw)


class Counting(LateDeletion):
    def test_a_commit_after_the_deadline_is_counted_even_though_the_row_is_gone(self):
        self.seed_drafts(1, T0)
        self.now = BEFORE
        report = self.run_script(self.commit_script((AFTER, "ok")))
        self.assertEqual(report.deleted, 1)
        self.assertEqual(report.deleted_after_deadline, 1)
        self.assertEqual(report.overdue_remaining, 0, "the row is gone, so only the late count shows the miss")
        self.assertEqual(report.exit_code, 2)
        self.assertEqual(self.rows(), 0)
        self.assertNotIn(SECRET, json.dumps(asdict(report)))

    def test_a_commit_before_the_deadline_is_not_counted_and_the_pass_is_clean(self):
        self.seed_drafts(1, T0)
        self.now = BEFORE
        report = self.run_script(self.commit_script((BEFORE, "ok")))
        self.assertEqual(report.deleted, 1)
        self.assertEqual(report.deleted_after_deadline, 0)
        self.assertEqual(report.exit_code, 0)
        self.assertEqual(self.rows(), 0)

    def test_a_commit_at_the_exact_deadline_is_counted(self):
        self.seed_drafts(1, T0)
        self.now = BEFORE
        report = self.run_script(self.commit_script((AT, "ok")))
        self.assertEqual(report.deleted_after_deadline, 1)
        self.assertEqual(report.exit_code, 2)

    def test_several_batches_count_only_the_rows_whose_commit_was_late(self):
        self.seed_drafts(3, T0)
        self.now = BEFORE
        report = self.run_script(self.commit_script((BEFORE, "ok"), (AFTER, "ok")), batch=2)
        self.assertEqual(report.batches, 2)
        self.assertEqual(report.deleted, 3)
        self.assertEqual(report.deleted_after_deadline, 1, "only the second batch committed after the deadline")
        self.assertEqual(report.exit_code, 2)
        self.assertEqual(self.rows(), 0)

    def test_a_failed_commit_before_the_deadline_then_a_retry_after_it_is_counted_once(self):
        self.seed_drafts(1, T0)
        self.now = BEFORE
        report = self.run_script(self.commit_script((BEFORE, "fail"), (AFTER, "ok")))
        self.assertEqual(report.failed_attempts, 1)
        self.assertEqual(report.deleted, 1)
        self.assertEqual(report.deleted_after_deadline, 1, "the retry is late; the failed attempt was not")
        self.assertEqual(report.exit_code, 2)
        self.assertEqual(self.rows(), 0)

    def test_a_failure_after_the_deadline_is_counted_and_the_retry_that_finds_nothing_keeps_the_count(self):
        self.seed_drafts(1, T0)
        self.now = BEFORE
        report = self.run_script(self.commit_script((AFTER, "lost")))  # the row is deleted, then the reply is lost
        self.assertEqual(report.failed_attempts, 1)
        self.assertEqual(report.deleted_after_deadline, 1, "a commit that may have landed late is not lost in the retry")
        self.assertEqual(report.exit_code, 2)
        self.assertEqual(self.rows(), 0)

    def test_a_failed_batch_past_the_deadline_is_counted_once_even_if_its_retry_deletes_it(self):
        self.seed_drafts(1, T0)
        self.now = BEFORE
        report = self.run_script(self.commit_script((AFTER, "fail"), (AFTER, "ok")))
        self.assertEqual(report.deleted, 1)
        self.assertEqual(report.deleted_after_deadline, 1, "the row was seen late twice; it is counted once")
        self.assertEqual(self.rows(), 0)

    def test_a_younger_row_in_the_same_pass_is_untouched_and_not_counted(self):
        self.seed_drafts(1, T0)
        self.seed_drafts(1, T0 + timedelta(hours=2))  # its own deadline is two hours later
        self.now = BEFORE
        report = self.run_script(self.commit_script((AFTER, "ok")))
        self.assertEqual(report.deleted, 1)
        self.assertEqual(report.deleted_after_deadline, 1)
        self.assertEqual(self.rows(), 1, "the younger row is kept")

    def test_a_restore_purge_does_not_count_late_deletions_as_deadline_misses(self):
        self.seed_drafts(1, T0)
        self.now = BEFORE
        report = self.run_script(self.commit_script((AFTER, "ok")), mode="restore-purge")
        self.assertEqual(report.deleted, 1)
        self.assertEqual(report.deleted_after_deadline, 0)
        self.assertEqual(report.exit_code, 0)

    def test_a_status_report_deletes_nothing_and_counts_no_late_deletions(self):
        self.seed_drafts(1, T0)
        self.now = AFTER
        report = self.run_script(self.commit_script(), mode="status")
        self.assertEqual(report.deleted, 0)
        self.assertEqual(report.deleted_after_deadline, 0)
        self.assertEqual(report.overdue_at_start, 1)
        self.assertEqual(report.exit_code, 2)
        self.assertEqual(self.rows(), 1)

    def test_two_late_rows_in_one_batch_are_counted_as_a_plain_number_with_no_identifiers(self):
        self.seed_drafts(2, T0)
        self.now = BEFORE
        report = self.run_script(self.commit_script((AFTER, "ok"), (AFTER, "ok")))
        payload = asdict(report)
        self.assertIsInstance(payload["deleted_after_deadline"], int)
        self.assertEqual(payload["deleted_after_deadline"], 2)
        for hidden in [SECRET, "synthetic-", str(T0.isoformat())]:
            self.assertNotIn(hidden, json.dumps(payload))
        self.assertEqual(answer_drafts.CLEANUP_MARGIN, timedelta(hours=1))
