"""R1: an expiry delete must not remove a draft that a member saved after the expiry check read it. SQLite; synthetic only.

Deterministic interleaving: the member's save is injected at the moment the code under test has read the row and decided
it is expired, i.e. between the read and the delete. Covers the GET access path (check_draft, used by GET
/resume-draft and, through live_draft, by every write route) and the by-hand sweep.
"""
from datetime import datetime, timedelta, timezone
from unittest import mock

from sqlalchemy import text, update

import career.draft_retention as dr
from models import ResumeIngestionDraft
from tests.test_ownership import SUB_A, OwnershipTestCase


class ExpiryDeleteIsCompareAndSet(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        self.onboard(self.a)
        self.pid = self.profile_id_for(SUB_A)
        self.now = datetime.now(timezone.utc)

    def put_draft(self, updated_at):
        with self.Session() as s:
            s.add(ResumeIngestionDraft(career_profile_id=self.pid, roles=[{"title": "synthetic"}], history=[], updated_at=updated_at))
            s.commit()

    def member_saves_now(self):
        with self.Session() as s:
            s.execute(update(ResumeIngestionDraft).where(ResumeIngestionDraft.career_profile_id == self.pid)
                      .values(history=[{"q": "fresh answer"}], updated_at=self.now))
            s.commit()

    def save_after_the_read(self):
        """Patch _expired so the first expiry decision is followed by a member save, before the code deletes."""
        real = dr._expired
        state = {"fired": False}

        def expired_then_member_saves(draft, now):
            result = real(draft, now)
            if result and not state["fired"]:
                state["fired"] = True
                self.member_saves_now()
            return result
        return mock.patch.object(dr, "_expired", side_effect=expired_then_member_saves)

    def row(self):
        with self.Session() as s:
            return s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.pid).one_or_none()

    def test_get_path_keeps_a_draft_saved_between_read_and_delete(self):
        self.put_draft(self.now - timedelta(days=31))
        with self.save_after_the_read(), self.Session() as s:
            draft, expired_now = dr.check_draft(s, self.pid, self.now)
            self.assertIsNotNone(draft, "the fresh draft must be returned, not deleted")
            self.assertFalse(expired_now, "no expiry notice for a draft the member just saved")
        row = self.row()
        self.assertIsNotNone(row)
        self.assertEqual(row.history, [{"q": "fresh answer"}])

    def test_write_route_path_keeps_a_draft_saved_between_read_and_delete(self):
        self.put_draft(self.now - timedelta(days=31))
        with self.save_after_the_read(), self.Session() as s:
            self.assertIsNotNone(dr.live_draft(s, self.pid, self.now))
        self.assertIsNotNone(self.row())

    def test_sweep_keeps_a_draft_saved_between_read_and_delete(self):
        self.put_draft(self.now - timedelta(days=31))
        with self.save_after_the_read(), self.Session() as s:
            removed = dr.sweep_stale_drafts(s, self.now)
        self.assertEqual(removed, 0, "the sweep counts only rows it actually removed")
        self.assertIsNotNone(self.row())

    def test_unchanged_expired_draft_is_still_removed_on_get(self):
        self.put_draft(self.now - timedelta(days=31))
        with self.Session() as s:
            draft, expired_now = dr.check_draft(s, self.pid, self.now)
        self.assertIsNone(draft)
        self.assertTrue(expired_now)
        self.assertIsNone(self.row())

    def test_unchanged_expired_draft_is_still_removed_by_the_sweep(self):
        self.put_draft(self.now - timedelta(days=31))
        with self.Session() as s:
            self.assertEqual(dr.sweep_stale_drafts(s, self.now), 1)
        self.assertIsNone(self.row())

    def test_a_row_already_removed_by_another_request_is_not_an_error_and_not_a_second_notice(self):
        self.put_draft(self.now - timedelta(days=31))
        real = dr._expired

        def expired_then_other_request_deletes(draft, now):
            result = real(draft, now)
            with self.Session() as other:
                other.query(ResumeIngestionDraft).filter_by(career_profile_id=self.pid).delete()
                other.commit()
            return result
        with mock.patch.object(dr, "_expired", side_effect=expired_then_other_request_deletes), self.Session() as s:
            draft, expired_now = dr.check_draft(s, self.pid, self.now)
        self.assertIsNone(draft)
        self.assertFalse(expired_now, "only the request that removed the row shows the notice")

    def test_a_new_draft_can_be_created_after_an_expiry_delete_in_the_same_session(self):
        self.put_draft(self.now - timedelta(days=31))
        with self.Session() as s:
            self.assertIsNone(dr.live_draft(s, self.pid, self.now))
            s.add(ResumeIngestionDraft(career_profile_id=self.pid, roles=[], history=[]))
            s.commit()
        self.assertIsNotNone(self.row())


class ExpiryDeleteWithDatabaseDefaultTimestamp(OwnershipTestCase):
    """Codex audit of aedc138 (P2): a draft whose updated_at came from the database default (whole seconds on SQLite)
    must still be removed once it is 30 days old. Exact timestamp equality missed it."""
    def setUp(self):
        super().setUp()
        self.onboard(self.a)
        self.pid = self.profile_id_for(SUB_A)
        with self.Session() as s:
            s.add(ResumeIngestionDraft(career_profile_id=self.pid, roles=[{"title": "synthetic"}], history=[]))
            s.commit()
        with self.Session() as s:
            stored = dr._utc(s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.pid).one().updated_at)
        self.at_expiry = stored + dr.DRAFT_RETENTION

    def row(self):
        with self.Session() as s:
            return s.query(ResumeIngestionDraft).filter_by(career_profile_id=self.pid).one_or_none()

    def test_get_removes_a_default_timestamp_draft_at_exactly_thirty_days(self):
        with self.Session() as s:
            draft, expired_now = dr.check_draft(s, self.pid, self.at_expiry)
        self.assertIsNone(draft)
        self.assertTrue(expired_now)
        self.assertIsNone(self.row(), "the expired draft must not stay stored")

    def test_sweep_removes_a_default_timestamp_draft_at_exactly_thirty_days(self):
        with self.Session() as s:
            self.assertEqual(dr.sweep_stale_drafts(s, self.at_expiry), 1)
        self.assertIsNone(self.row())

    def test_a_default_timestamp_draft_one_microsecond_short_of_thirty_days_is_kept(self):
        with self.Session() as s:
            draft, expired_now = dr.check_draft(s, self.pid, self.at_expiry - timedelta(microseconds=1))
        self.assertIsNotNone(draft)
        self.assertFalse(expired_now)
        self.assertIsNotNone(self.row())

    def test_an_orm_update_after_the_read_still_keeps_the_draft(self):
        # Backdate with the database's own clock (whole seconds, as a default would store it), then let an ordinary ORM
        # save land between the expiry read and the delete.
        with self.Session() as c:
            c.execute(text("update resume_ingestion_drafts set updated_at = datetime('now', '-31 days')"))
            c.commit()
        real = dr._expired
        state = {"fired": False}

        def expired_then_member_saves(draft, now):
            result = real(draft, now)
            if result and not state["fired"]:
                state["fired"] = True
                with self.Session() as m:  # reassignment, updated_at from onupdate=func.now()
                    d = m.query(ResumeIngestionDraft).filter_by(career_profile_id=self.pid).one()
                    d.history = [{"q": "fresh answer"}]
                    m.commit()
            return result
        with mock.patch.object(dr, "_expired", side_effect=expired_then_member_saves), self.Session() as s:
            draft, expired_now = dr.check_draft(s, self.pid, datetime.now(timezone.utc))
        self.assertTrue(state["fired"])
        self.assertIsNotNone(draft, "the member's fresh save must be returned")
        self.assertFalse(expired_now)
        self.assertEqual(self.row().history, [{"q": "fresh answer"}])
