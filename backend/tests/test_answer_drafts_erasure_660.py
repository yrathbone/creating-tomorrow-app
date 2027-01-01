"""#660 (Codex P2): account erasure must keep working after a rollback to the code before #658, with migration 0027 still in place.

The code before #658 does not know the resume_answer_drafts table, so its erasure never deletes a row from it. The table's foreign key
therefore removes the row with its Career Profile (ON DELETE CASCADE). The test deletes the Career Profile the way the earlier erasure
does, with a populated unsent-answer row still present, and foreign-key enforcement turned on so the constraint is actually checked.
Fresh in-memory SQLite database (OwnershipTestCase), synthetic data only. The PostgreSQL rollback demonstration is recorded separately.

Run from the backend folder:  python3 -m unittest tests.test_answer_drafts_erasure_660 -v
"""
import os
import unittest
from datetime import datetime, timedelta, timezone

from sqlalchemy import text

from models import ResumeAnswerDraft
from tests.test_ownership import SUB_A, OwnershipTestCase

T0 = datetime(2026, 12, 27, 12, 0, tzinfo=timezone.utc)
MIGRATION = os.path.join(os.path.dirname(__file__), "..", "alembic", "versions", "0027_add_resume_answer_drafts.py")


class ErasureAfterRollback(OwnershipTestCase):
    def add_unsent_row(self, sub):
        pid = self.profile_id_for(sub)
        with self.Session() as s:
            s.add(ResumeAnswerDraft(career_profile_id=pid, interview_revision="rev-660", round_number=1,
                                    answers={"q1": "synthetic unsent text"}, window_started_at=T0,
                                    expires_at=T0 + timedelta(hours=24), updated_at=T0))
            s.commit()
        return pid

    def rows_for(self, pid):
        with self.Session() as s:
            return s.query(ResumeAnswerDraft).filter_by(career_profile_id=pid).count()

    def test_the_model_and_the_migration_both_cascade_from_the_career_profile(self):
        fks = list(ResumeAnswerDraft.__table__.c.career_profile_id.foreign_keys)
        self.assertEqual([fk.ondelete for fk in fks], ["CASCADE"], "the model declares the cascade")
        with open(MIGRATION, encoding="utf-8") as f:
            source = f.read()
        self.assertIn('sa.ForeignKey("career_profiles.id", ondelete="CASCADE")', source, "migration 0027 declares the same cascade")

    def test_a_career_profile_delete_that_does_not_know_the_table_still_succeeds(self):
        # The child tables that the earlier erasure does know hold no rows in this fixture, so the Career Profile delete is the step
        # under test. A populated unsent-answer row is what would block it without the cascade.
        self.onboard(self.a)
        pid = self.add_unsent_row(SUB_A)
        self.assertEqual(self.rows_for(pid), 1, "the synthetic unsent row exists before the erasure")
        with self.Session() as s:
            s.execute(text("PRAGMA foreign_keys = ON"))
            s.execute(text("DELETE FROM career_profiles WHERE id = :pid"), {"pid": pid})  # raises IntegrityError without the cascade
            s.commit()
        self.assertEqual(self.rows_for(pid), 0, "the unsent row went with its Career Profile")


if __name__ == "__main__":
    unittest.main()
