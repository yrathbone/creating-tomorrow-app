"""#662 item 1: the server orders saved-state writes across tabs and devices, refuses stale ones, and never recreates removed text.

Controlled clock; fresh in-memory SQLite per test (inherits the #661 harness and its two synthetic members). SQLite has no row
locks: concurrent ordering on PostgreSQL is covered only by a separate gated run. Synthetic data only.

Run from the backend folder:  python3 -m unittest tests.test_answer_drafts_662 -v
"""
from datetime import timedelta

from tests.test_answer_drafts_658 import T0
from tests.test_answer_drafts_deadline_661 import LIFETIME, SECRET, Base
from tests.test_ownership import SUB_A, SUB_B


class Ordering(Base):
    def setUp(self):
        super().setUp()
        for token, sub in ((self.a, SUB_A), (self.b, SUB_B)):
            self.onboard(token)  # consent and profile, as the members of the #661 tests have them
            self.seed_interview(sub)

    def tok(self, sub):
        """The signed-in request credential for a synthetic member id."""
        return self.a if sub == SUB_A else self.b

    def state(self, who):
        return self.call("GET", "/resume-answer-draft", self.tok(who)).json()

    def version(self, who):
        body = self.state(who)
        return body["version"] if body else None

    def save(self, who, answers, *, window, version):
        body = {
            "state_token": self.call("GET", "/resume-draft", self.tok(who)).json()["state_token"],
            "round_number": 1,
            "answers": answers,
            "known_version": version,
        }
        if window is not None:
            body["window_started_at"] = window
        return self.call("PUT", "/resume-answer-draft", self.tok(who), json=body)

    def open_and_save(self, who, text):
        """The page's first write opens the window (no text), then the text is sent under it, as the page does (#661)."""
        opened = self.save(who, {"q1": text}, window=None, version=self.version(who))
        self.assertEqual(opened.status_code, 200, opened.text)
        self.assertFalse(opened.json()["saved"])
        saved = self.save(who, {"q1": text}, window=opened.json()["window_started_at"], version=opened.json()["version"])
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertTrue(saved.json()["saved"])
        return saved.json()

    def saved_text(self, sub):
        row = self.row_for_sub(sub)
        return None if row is None else row.answers

    def test_every_saved_state_has_a_version_that_moves_with_each_write_and_holds_no_text(self):
        first = self.open_and_save(SUB_A, "first")
        self.assertEqual(self.version(SUB_A), first["version"])
        second = self.save(SUB_A, {"q1": "second"}, window=first["window_started_at"], version=first["version"]).json()
        self.assertTrue(second["saved"])
        self.assertNotEqual(second["version"], first["version"])
        self.assertEqual(self.version(SUB_A), second["version"])
        self.assertEqual(len(second["version"]), 32)
        self.assertNotIn("second", second["version"])

    def test_a_stale_tab_cannot_overwrite_a_newer_save_from_another_tab(self):
        first = self.open_and_save(SUB_A, "first")
        newer = self.save(SUB_A, {"q1": "second"}, window=first["window_started_at"], version=first["version"])
        self.assertEqual(newer.status_code, 200, newer.text)
        stale = self.save(SUB_A, {"q1": "stale tab text"}, window=first["window_started_at"], version=first["version"])
        self.assertEqual(stale.status_code, 409, stale.text)
        body = stale.json()
        self.assertEqual(body["code"], "answers_changed")
        self.assertEqual(body["answers"], {"q1": "second"}, "the page is told the newer saved text")
        self.assertEqual(body["version"], newer.json()["version"])
        self.assertEqual(self.saved_text(SUB_A), {"q1": "second"}, "the stale write is never stored")

    def test_a_delayed_older_save_arriving_after_two_newer_ones_is_refused(self):
        first = self.open_and_save(SUB_A, "one")
        second = self.save(SUB_A, {"q1": "two"}, window=first["window_started_at"], version=first["version"]).json()
        third = self.save(SUB_A, {"q1": "three"}, window=first["window_started_at"], version=second["version"]).json()
        self.assertTrue(third["saved"])
        late = self.save(SUB_A, {"q1": "delayed"}, window=first["window_started_at"], version=second["version"])
        self.assertEqual(late.status_code, 409, late.text)
        self.assertEqual(self.saved_text(SUB_A), {"q1": "three"})

    def test_removal_then_a_stale_window_cannot_revive_the_text(self):
        first = self.open_and_save(SUB_A, "gone soon")
        removed = self.call("DELETE", "/resume-answer-draft", self.tok(SUB_A))
        self.assertEqual(removed.status_code, 200)
        self.assertTrue(removed.json()["removed"])
        stale = self.save(SUB_A, {"q1": "gone soon"}, window=first["window_started_at"], version=first["version"])
        self.assertEqual(stale.status_code, 409, stale.text)
        self.assertEqual(stale.json()["code"], "answers_removed")
        self.assertIsNone(stale.json()["answers"], "a removed row has no text to send back")
        self.assertIsNone(self.row_for_sub(SUB_A), "nothing was recreated")

    def test_a_sent_round_cannot_be_revived_by_a_stale_window(self):
        from career import answer_drafts

        first = self.open_and_save(SUB_A, "sent away")
        with self.Session() as s:
            answer_drafts.discard_answers(s, self.profile_id_for(SUB_A))  # what a successful round does, in its transaction
            s.commit()
        stale = self.save(SUB_A, {"q1": "sent away"}, window=first["window_started_at"], version=first["version"])
        self.assertEqual(stale.status_code, 409, stale.text)
        self.assertEqual(stale.json()["code"], "answers_removed")
        self.assertIsNone(self.row_for_sub(SUB_A))

    def test_an_old_window_after_a_new_one_is_refused_and_does_not_merge(self):
        old = self.open_and_save(SUB_A, "old")
        self.assertEqual(self.call("DELETE", "/resume-answer-draft", self.tok(SUB_A)).status_code, 200)
        self.now = T0 + timedelta(minutes=5)  # a later window: the clock has moved on
        new = self.open_and_save(SUB_A, "new")
        self.assertNotEqual(new["window_started_at"], old["window_started_at"])
        stale = self.save(SUB_A, {"q1": "old again"}, window=old["window_started_at"], version=old["version"])
        self.assertEqual(stale.status_code, 409, stale.text)
        self.assertEqual(stale.json()["code"], "answers_changed")
        self.assertEqual(stale.json()["answers"], {"q1": "new"})
        self.assertEqual(self.saved_text(SUB_A), {"q1": "new"})

    def test_a_write_without_the_current_version_cannot_replace_or_clear_saved_text(self):
        first = self.open_and_save(SUB_A, "keep me")
        cleared = self.save(SUB_A, {}, window=None, version=None)  # an emptying write from a page with no version
        self.assertEqual(cleared.status_code, 409, cleared.text)
        self.assertEqual(cleared.json()["code"], "answers_changed")
        replaced = self.save(SUB_A, {"q1": "replacement"}, window=None, version="0" * 32)
        self.assertEqual(replaced.status_code, 409, replaced.text)
        self.assertEqual(self.saved_text(SUB_A), {"q1": "keep me"})
        self.assertEqual(cleared.json()["window_started_at"], first["window_started_at"], "the window is reported, not restarted")

    def test_a_lost_reply_is_reconciled_without_a_duplicate_or_a_new_window(self):
        first = self.open_and_save(SUB_A, "start")
        committed = self.save(SUB_A, {"q1": "typed"}, window=first["window_started_at"], version=first["version"])
        self.assertEqual(committed.status_code, 200, committed.text)  # committed; the reply is treated as lost by the page
        retry = self.save(SUB_A, {"q1": "typed"}, window=first["window_started_at"], version=first["version"])
        self.assertEqual(retry.status_code, 409, retry.text)
        self.assertEqual(retry.json()["answers"], {"q1": "typed"})
        self.assertEqual(retry.json()["window_started_at"], first["window_started_at"])
        adopted = self.save(SUB_A, {"q1": "typed"}, window=first["window_started_at"], version=retry.json()["version"])
        self.assertEqual(adopted.status_code, 200, adopted.text)
        self.assertEqual(adopted.json()["window_started_at"], first["window_started_at"], "no timestamp change on reconcile")
        self.assertEqual(self.saved_text(SUB_A), {"q1": "typed"})

    def test_genuinely_new_work_after_removal_needs_fresh_state_and_starts_a_new_window(self):
        first = self.open_and_save(SUB_A, "before")
        self.call("DELETE", "/resume-answer-draft", self.tok(SUB_A))
        self.assertEqual(self.save(SUB_A, {"q1": "before"}, window=first["window_started_at"], version=first["version"]).status_code, 409)
        self.assertIsNone(self.state(SUB_A))  # fresh state: nothing saved
        self.now = T0 + timedelta(minutes=5)  # new work happens later
        opened = self.save(SUB_A, {"q1": "after"}, window=None, version=None)
        self.assertEqual(opened.status_code, 200, opened.text)
        self.assertNotEqual(opened.json()["window_started_at"], first["window_started_at"])
        saved = self.save(SUB_A, {"q1": "after"}, window=opened.json()["window_started_at"], version=opened.json()["version"])
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(self.saved_text(SUB_A), {"q1": "after"})

    def test_an_expired_window_is_refused_and_a_stale_page_cannot_restart_it(self):
        first = self.open_and_save(SUB_A, "old text")
        self.now = T0 + LIFETIME  # the window's time has ended
        for _ in range(2):  # a stale page retrying the old window never gets a new one for the same text
            late = self.save(SUB_A, {"q1": "old text"}, window=first["window_started_at"], version=first["version"])
            self.assertEqual(late.status_code, 410, late.text)
        self.assertIsNone(self.row_for_sub(SUB_A), "the expired text is deleted and not kept")
        fresh = self.save(SUB_A, {"q1": "new work"}, window=None, version=None)  # new work: no old window or version
        self.assertEqual(fresh.status_code, 200, fresh.text)
        self.assertFalse(fresh.json()["saved"], "the window opens with no text stored")
        self.assertNotEqual(fresh.json()["window_started_at"], first["window_started_at"])
        self.assertEqual(self.saved_text(SUB_A), {}, "no old text returns under the new window")
        self.assertNotIn(SECRET, str(fresh.json()))

    def test_one_members_version_never_touches_another_members_text(self):
        self.open_and_save(SUB_A, "A text")
        b = self.open_and_save(SUB_B, "B text")
        stale_for_b = self.save(SUB_B, {"q1": "B again"}, window=b["window_started_at"], version=self.version(SUB_A))
        self.assertEqual(stale_for_b.status_code, 409, stale_for_b.text)
        self.assertEqual(self.saved_text(SUB_A), {"q1": "A text"})
        self.assertEqual(self.saved_text(SUB_B), {"q1": "B text"})
