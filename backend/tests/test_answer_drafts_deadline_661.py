"""#661: unsent interview answers are deleted by the 24-hour deadline with no member request, and late writes cannot bring them back.

Controlled clock; fresh in-memory SQLite per test (OwnershipTestCase, real signed-in tokens for two members). SQLite ignores
FOR UPDATE and SKIP LOCKED: lock behaviour needs PostgreSQL and is not tested here. Synthetic data only.

Run from the backend folder:  python3 -m unittest tests.test_answer_drafts_deadline_661 -v
"""
import io
import json
import unittest
from contextlib import redirect_stdout
from datetime import timedelta, timezone
from unittest import mock

from sqlalchemy import event, text

import db as database
from career import answer_draft_cleanup as cleanup
from career import answer_drafts
from models import CareerProfile, ResumeAnswerDraft, ResumeIngestionDraft, User, new_interview_revision
from tests.test_answer_drafts_658 import QUESTIONS, T0
from tests.harness.answer_storage import switch_storage_on
from tests.test_ownership import SUB_A, SUB_B, OwnershipTestCase

LIFETIME = answer_drafts.ANSWER_DRAFT_LIFETIME
DEADLINE = answer_drafts.HARD_DEADLINE
SECRET = "SECRET-unsent-answer-text"
TICK = timedelta(microseconds=1)


class Base(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        switch_storage_on(self)  # #695: the deadline, ordering and late-deletion cases test kept answers; off is the default
        self.now = T0
        clock = mock.patch.object(answer_drafts, "utc_now", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)

    def seed_interview(self, sub):
        with self.Session() as s:
            s.add(ResumeIngestionDraft(career_profile_id=self.profile_id_for(sub), roles=[{"title": "Teacher"}], history=[],
                                       pending_questions=QUESTIONS, round_number=1, updated_at=T0))
            s.commit()

    def seed_drafts(self, count, started):
        """Synthetic rows for members who never come back, written directly."""
        with self.Session() as s:
            for i in range(count):
                user = User(cognito_sub=f"synthetic-{started.isoformat()}-{i}")
                profile = CareerProfile(user=user)
                s.add_all([user, profile])
                s.flush()
                s.add(ResumeAnswerDraft(career_profile_id=profile.id, interview_revision=new_interview_revision(), round_number=1,
                                        answers={"q1": SECRET}, window_started_at=started, expires_at=started + LIFETIME, updated_at=started))
            s.commit()

    def rows(self):
        with self.Session() as s:
            return s.query(ResumeAnswerDraft).count()

    def row_for_sub(self, sub):
        with self.Session() as s:
            return s.query(ResumeAnswerDraft).filter_by(career_profile_id=self.profile_id_for(sub)).one_or_none()

    def known_version(self, who):
        """The version a page holds after a fresh read (#662). None when there is no saved row."""
        body = self.call("GET", "/resume-answer-draft", who).json()
        return body["version"] if body else None

    def raw_put(self, who, answers, window=None):
        token = self.call("GET", "/resume-draft", who).json()["state_token"]
        body = {"state_token": token, "round_number": 1, "answers": answers, "known_version": self.known_version(who)}
        if window is not None:
            body["window_started_at"] = window
        return self.call("PUT", "/resume-answer-draft", who, json=body)

    def open_and_save(self, who, words):
        window = self.raw_put(who, {"q1": words}).json()["window_started_at"]
        res = self.raw_put(who, {"q1": words}, window)
        self.assertTrue(res.json()["saved"], res.text)
        return window

    def run_cleanup(self, **kw):
        kw.setdefault("sleep", lambda seconds: None)
        return cleanup.run(self.Session, clock=lambda: self.now, **kw)

    def fail_commits(self, times, from_commit=1):
        """Makes `times` commits fail, starting at the given commit, as a lost database connection would."""
        seen = {"commits": 0, "failed": 0}

        def boom(session):
            seen["commits"] += 1
            if seen["commits"] >= from_commit and seen["failed"] < times:
                seen["failed"] += 1
                raise ConnectionError(f"lost while committing {SECRET}")

        event.listen(self.Session, "before_commit", boom)
        self.addCleanup(lambda: event.contains(self.Session, "before_commit", boom) and event.remove(self.Session, "before_commit", boom))
        return lambda: event.remove(self.Session, "before_commit", boom)


class Deadline(Base):
    def test_recovery_time_and_cleanup_margin_add_up_to_the_24_hour_deadline(self):
        self.assertEqual(DEADLINE, timedelta(hours=24))
        self.assertEqual(LIFETIME + answer_drafts.CLEANUP_MARGIN, DEADLINE)
        self.assertGreater(answer_drafts.CLEANUP_MARGIN, timedelta(0), "a cleanup that starts only at the deadline misses it")

    def test_with_no_member_request_the_cleanup_deletes_expired_rows_and_keeps_a_younger_one_and_the_interview(self):
        self.onboard(self.a)
        self.onboard(self.b)
        self.seed_interview(SUB_A)
        self.seed_interview(SUB_B)
        self.open_and_save(self.a, "A old")
        self.now = T0 + timedelta(hours=10)
        self.open_and_save(self.b, "B younger control")
        self.now = T0 + LIFETIME
        report = self.run_cleanup()
        self.assertEqual((report.deleted, report.remaining, report.overdue_at_start, report.overdue_remaining, report.exit_code), (1, 0, 0, 0, 0))
        self.assertIsNone(self.row_for_sub(SUB_A), "deleted before any application read, well inside the deadline")
        self.assertEqual(self.row_for_sub(SUB_B).answers, {"q1": "B younger control"})
        with self.Session() as s:
            self.assertEqual(s.query(ResumeIngestionDraft).count(), 2, "interviews are preserved")
            self.assertEqual(s.query(User).count(), 2)

    def test_a_row_one_microsecond_inside_its_time_is_kept(self):
        self.seed_drafts(1, T0)
        self.now = T0 + LIFETIME - TICK
        self.assertEqual(self.run_cleanup().deleted, 0)
        self.assertEqual(self.rows(), 1)
        self.now = T0 + LIFETIME
        self.assertEqual(self.run_cleanup().deleted, 1)

    def test_multiple_batches_clear_401_expired_rows_and_keep_the_live_control(self):
        self.seed_drafts(401, T0)
        self.seed_drafts(1, T0 + timedelta(hours=2))
        self.now = T0 + LIFETIME
        report = self.run_cleanup()
        self.assertEqual((report.deleted, report.batches, report.remaining, report.exit_code), (401, 3, 0, 0))
        self.assertEqual(self.rows(), 1)

    def test_one_failed_commit_is_retried_and_the_pass_completes(self):
        self.seed_drafts(3, T0)
        self.now = T0 + LIFETIME
        self.fail_commits(1)
        waits = []
        report = self.run_cleanup(sleep=waits.append)
        self.assertEqual((report.deleted, report.failed_attempts, report.error, report.exit_code), (3, 1, None, 0))
        self.assertEqual(waits, [cleanup.RETRY_DELAYS_SECONDS[0]])

    def test_a_pass_that_keeps_failing_deletes_nothing_says_so_and_a_later_pass_recovers(self):
        self.seed_drafts(3, T0)
        self.now = T0 + LIFETIME
        stop_failing = self.fail_commits(100)
        report = self.run_cleanup()
        self.assertEqual((report.deleted, report.failed_attempts, report.error, report.remaining, report.exit_code),
                         (0, cleanup.ATTEMPTS_PER_BATCH, "ConnectionError", 3, 1))
        self.assertNotIn(SECRET, json.dumps(vars(report)), "the error message is not reported: it can carry stored values")
        self.assertEqual(self.rows(), 3, "a failed commit rolls the batch back")
        stop_failing()
        again = self.run_cleanup()
        self.assertEqual((again.deleted, again.remaining, again.exit_code), (3, 0, 0))

    def test_a_failure_in_a_later_batch_keeps_the_batches_already_committed(self):
        self.seed_drafts(401, T0)
        self.now = T0 + LIFETIME
        stop_failing = self.fail_commits(100, from_commit=2)
        report = self.run_cleanup()
        self.assertEqual((report.deleted, report.batches, report.remaining, report.exit_code), (200, 1, 201, 1))
        stop_failing()
        self.assertEqual(self.run_cleanup().deleted, 201)
        self.assertEqual(self.rows(), 0)

    def test_a_pass_that_runs_out_of_time_reports_what_is_left(self):
        self.seed_drafts(401, T0)
        self.now = T0 + LIFETIME
        ticks = iter([0.0, 0.0, cleanup.MAX_RUN_SECONDS + 1])
        report = self.run_cleanup(monotonic=lambda: next(ticks))
        self.assertEqual((report.deleted, report.remaining, report.exit_code), (200, 201, 1))

    def test_after_downtime_past_the_deadline_the_miss_is_reported_even_once_the_rows_are_deleted(self):
        self.seed_drafts(2, T0)
        self.now = T0 + DEADLINE + timedelta(minutes=5)
        status = self.run_cleanup(mode="status")
        self.assertEqual((status.deleted, status.remaining, status.overdue_at_start, status.oldest_overdue_seconds, status.exit_code),
                         (0, 2, 2, 300, 2))
        self.assertEqual(self.rows(), 2, "status deletes nothing")
        report = self.run_cleanup()
        self.assertEqual((report.deleted, report.overdue_at_start, report.overdue_remaining, report.exit_code), (2, 2, 0, 2))

    def test_the_report_holds_counts_only(self):
        self.seed_drafts(2, T0)
        self.now = T0 + DEADLINE
        with self.Session() as s:
            row = s.query(ResumeAnswerDraft).first()
            identifiers = [row.interview_revision, row.updated_at.isoformat()]
        out = io.StringIO()
        with mock.patch.object(cleanup, "get_session", self.Session), redirect_stdout(out):
            code = cleanup.main([])
        printed = json.loads(out.getvalue())
        self.assertEqual(code, 2)
        self.assertEqual(printed["deleted"], 2)
        self.assertEqual(set(printed), {"mode", "deleted", "batches", "failed_attempts", "remaining", "overdue_at_start",
                                        "oldest_overdue_seconds", "overdue_remaining", "deleted_after_deadline", "error"})
        for hidden in [SECRET, "synthetic-", *identifiers]:
            self.assertNotIn(hidden, out.getvalue())

    def test_a_missing_table_is_a_failure_not_a_clean_pass(self):
        with self.Session() as s:
            s.execute(text("DROP TABLE resume_answer_drafts"))
            s.commit()
        report = self.run_cleanup()
        self.assertEqual((report.error, report.exit_code), ("TableMissing", 1))

    def test_a_restore_purge_deletes_every_unsent_row_and_nothing_else(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        self.open_and_save(self.a, "restored, still inside its time")
        self.seed_drafts(3, T0 - timedelta(days=30))  # as an old backup would hold them
        report = self.run_cleanup(mode="restore-purge")
        self.assertEqual((report.deleted, report.remaining, report.exit_code), (4, 0, 0))
        self.assertEqual(self.rows(), 0, "a restored copy can also hold text the member had removed, so live rows go too")
        with self.Session() as s:
            self.assertEqual(s.query(ResumeIngestionDraft).count(), 1)

    def test_the_application_refuses_and_deletes_an_expired_restored_row_even_without_the_purge(self):
        self.onboard(self.a)
        self.seed_interview(SUB_A)
        self.open_and_save(self.a, "old")
        self.now = T0 + timedelta(days=30)
        self.assertIsNone(self.call("GET", "/resume-answer-draft", self.a).json())
        self.assertEqual(self.rows(), 0)


class LateWrites(Base):
    def setUp(self):
        super().setUp()
        for who, sub in ((self.a, SUB_A), (self.b, SUB_B)):
            self.onboard(who)
            self.seed_interview(sub)

    def test_a_save_without_a_window_stores_no_text(self):
        first = self.raw_put(self.a, {"q1": SECRET})
        self.assertEqual(first.status_code, 200, first.text)
        self.assertFalse(first.json()["saved"])
        self.assertEqual(self.row_for_sub(SUB_A).answers, {})
        self.now = T0 + timedelta(hours=1)
        again = self.raw_put(self.a, {"q1": SECRET})  # the reply above was lost
        self.assertEqual(again.json()["window_started_at"], first.json()["window_started_at"], "the same window, not a later one")
        self.assertEqual(self.row_for_sub(SUB_A).answers, {})

    def test_a_late_write_after_a_lost_reply_and_a_zero_traffic_cleanup_is_refused(self):
        window = self.open_and_save(self.a, "old text")  # the page holds the window; the reply to the text save is lost
        self.now = T0 + DEADLINE + timedelta(hours=1)
        self.run_cleanup()
        res = self.raw_put(self.a, {"q1": "old text plus edit"}, window)
        self.assertEqual(res.status_code, 410, res.text)
        self.assertEqual(self.rows(), 0, "expired content gets no second window")

    def test_an_expired_page_cannot_write_into_a_newer_window(self):
        window = self.open_and_save(self.a, "tab A, old")
        self.now = T0 + DEADLINE
        self.run_cleanup()
        newer = self.open_and_save(self.a, "tab B, new")
        res = self.raw_put(self.a, {"q1": "tab A, old"}, window)
        self.assertEqual(res.status_code, 410, res.text)
        self.assertEqual(self.row_for_sub(SUB_A).answers, {"q1": "tab B, new"}, "the newer text is left alone")
        self.assertTrue(self.raw_put(self.a, {"q1": "tab B, more"}, newer).json()["saved"])

    def test_a_save_carrying_an_older_window_moves_the_end_earlier_never_later(self):
        older = self.open_and_save(self.a, "tab A")
        self.call("DELETE", "/resume-answer-draft", self.a)
        self.now = T0 + timedelta(hours=10)
        newer = self.open_and_save(self.a, "tab B")
        res = self.raw_put(self.a, {"q1": "tab A again"}, older)
        self.assertTrue(res.json()["saved"], res.text)
        self.assertEqual(res.json()["window_started_at"], older)
        self.assertEqual(self.row_for_sub(SUB_A).expires_at.replace(tzinfo=timezone.utc), T0 + LIFETIME)
        later = self.raw_put(self.a, {"q1": "tab B again"}, newer)
        self.assertEqual(later.json()["window_started_at"], older, "a newer page cannot push the end back out")

    def test_emptying_the_boxes_removes_the_text_and_typing_again_does_not_extend_the_window(self):
        window = self.open_and_save(self.a, "first")
        self.now = T0 + timedelta(hours=10)
        res = self.raw_put(self.a, {"q1": ""}, window)
        self.assertEqual((res.json()["saved"], res.json()["window_started_at"]), (False, window))
        self.assertEqual(self.row_for_sub(SUB_A).answers, {})
        again = self.open_and_save(self.a, "typed again, or undone")  # even a page that dropped its window gets the same one
        self.assertEqual(again, window)
        self.now = T0 + LIFETIME
        self.run_cleanup()
        self.assertIsNone(self.row_for_sub(SUB_A))

    def test_new_work_is_possible_after_expiry_and_other_accounts_are_unchanged(self):
        window = self.open_and_save(self.a, "A old")
        self.now = T0 + timedelta(hours=12)
        self.open_and_save(self.b, "B live")
        self.now = T0 + DEADLINE
        self.run_cleanup()
        self.assertEqual(self.raw_put(self.a, {"q1": "A old"}, window).status_code, 410)
        self.open_and_save(self.a, "A genuinely new")
        self.assertEqual(self.row_for_sub(SUB_A).answers, {"q1": "A genuinely new"})
        self.assertEqual(self.row_for_sub(SUB_B).answers, {"q1": "B live"})

    def test_an_expired_row_not_yet_cleaned_up_is_deleted_and_the_new_window_holds_no_text(self):
        self.open_and_save(self.a, "old")
        self.now = T0 + LIFETIME
        res = self.raw_put(self.a, {"q1": "typed now"})
        self.assertFalse(res.json()["saved"], res.text)
        self.assertEqual(self.row_for_sub(SUB_A).answers, {})

    def test_an_interview_replaced_elsewhere_does_not_break_the_next_save(self):
        self.open_and_save(self.a, "old interview")
        with self.Session() as s:
            s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.profile_id_for(SUB_A)).update({"revision": "replaced-elsewhere"})
            s.commit()
        self.open_and_save(self.a, "new interview text")  # was a unique-key error: delete and insert in one flush
        self.assertEqual(self.row_for_sub(SUB_A).answers, {"q1": "new interview text"})


class ServerLogs(unittest.TestCase):
    def test_database_errors_do_not_carry_stored_values_into_the_log(self):
        with mock.patch.object(database, "_engine", None), mock.patch.object(database, "create_engine") as create, \
                mock.patch.dict("os.environ", {"DATABASE_URL": "postgresql://synthetic.invalid/none"}):
            database._get_engine()
        self.assertIs(create.call_args.kwargs["hide_parameters"], True)


if __name__ == "__main__":
    unittest.main()
