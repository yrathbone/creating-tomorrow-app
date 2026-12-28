"""No scheduled or manual draft sweep (founder direction, 2026-12-22, #503).

The sweep deleted interview drafts by age and by a missing timestamp. It is removed, no scheduled job declares it, and the
runbook no longer tells anyone to create it. These tests fail if an age-based deletion path or the cron comes back.

Run from the backend folder:  python -m unittest tests.test_no_draft_sweep -v
"""
import importlib.util
import os
import unittest

from career import draft_retention

ROOT = os.path.join(os.path.dirname(__file__), "..", "..")


class NoDraftSweep(unittest.TestCase):
    def read(self, rel):
        with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
            return f.read()

    def test_the_sweep_module_is_removed(self):
        self.assertIsNone(importlib.util.find_spec("career.draft_sweep"))

    def test_the_retention_module_has_no_age_based_deletion(self):
        self.assertFalse(hasattr(draft_retention, "sweep_stale_drafts"))
        self.assertFalse(hasattr(draft_retention, "DRAFT_RETENTION"))

    def test_render_declares_no_draft_cron_job(self):
        text = self.read("render.yaml")
        self.assertNotIn("type: cron", text)
        self.assertNotIn("draft-sweep", text)
        self.assertNotIn("draft_sweep", text)

    def test_the_runbook_no_longer_tells_anyone_to_create_the_sweep(self):
        text = self.read("docs/jo-manual-steps.md")
        self.assertNotIn("python -m career.draft_sweep", text)
        self.assertNotIn("17 3 * * *", text)


if __name__ == "__main__":
    unittest.main()
