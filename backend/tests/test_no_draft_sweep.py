"""No scheduled or manual draft sweep (founder direction, 2026-12-22, #503).

The sweep deleted interview drafts by age and by a missing timestamp. It is removed, no scheduled job declares it, and no
document tells anyone to create it. These tests fail if an age-based deletion path or the cron comes back.

Run from the backend folder:  python -m unittest tests.test_no_draft_sweep -v
"""
import importlib.util
import os
import tempfile
import unittest

from career import draft_retention

ROOT = os.path.join(os.path.dirname(__file__), "..", "..")
FORBIDDEN_INSTRUCTIONS = ("python -m career.draft_sweep", "17 3 * * *")
SKIPPED_FOLDERS = {"__pycache__", "node_modules", "venv", "site-packages"}


class NoDraftSweep(unittest.TestCase):
    def read(self, rel):
        with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
            return f.read()

    def scan_markdown(self, root):
        """Returns every Markdown document under root, and each forbidden instruction found in one, as (path, instruction)."""
        documents, hits = [], []
        for folder, subfolders, files in os.walk(root):
            subfolders[:] = [d for d in subfolders if not d.startswith(".") and d not in SKIPPED_FOLDERS]
            for name in files:
                if not name.endswith(".md"):
                    continue
                rel = os.path.relpath(os.path.join(folder, name), root).replace(os.sep, "/")
                with open(os.path.join(folder, name), encoding="utf-8") as f:
                    text = f.read()
                documents.append(rel)
                hits += [(rel, instruction) for instruction in FORBIDDEN_INSTRUCTIONS if instruction in text]
        return documents, hits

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
        # The obsolete runbook is removed. The same two checks now cover every Markdown document in the repository, so no
        # document, including a runbook added later, can tell anyone to create the sweep.
        documents, hits = self.scan_markdown(ROOT)
        self.assertIn("README.md", documents)
        self.assertEqual(hits, [])

    def test_control_a_forbidden_instruction_in_a_markdown_document_is_found(self):
        # Positive control: the scan reports the instruction wherever it appears, so the check above cannot pass vacuously.
        with tempfile.TemporaryDirectory() as tmp:
            os.makedirs(os.path.join(tmp, "docs"))
            with open(os.path.join(tmp, "docs", "runbook.md"), "w", encoding="utf-8") as f:
                f.write("Run: python -m career.draft_sweep\n")
            documents, hits = self.scan_markdown(tmp)
        self.assertEqual(documents, ["docs/runbook.md"])
        self.assertEqual(hits, [("docs/runbook.md", "python -m career.draft_sweep")])

    def test_control_a_cron_line_in_a_markdown_document_is_found(self):
        with tempfile.TemporaryDirectory() as tmp:
            with open(os.path.join(tmp, "README.md"), "w", encoding="utf-8") as f:
                f.write("Schedule: 17 3 * * *\n")
            _, hits = self.scan_markdown(tmp)
        self.assertEqual(hits, [("README.md", "17 3 * * *")])

    def test_control_a_clean_document_and_a_non_markdown_file_are_not_flagged(self):
        # Negative control: ordinary runbook text is not reported, and a non-Markdown file is not read by the scan.
        with tempfile.TemporaryDirectory() as tmp:
            with open(os.path.join(tmp, "README.md"), "w", encoding="utf-8") as f:
                f.write("Operations notes: no scheduled jobs.\n")
            with open(os.path.join(tmp, "notes.txt"), "w", encoding="utf-8") as f:
                f.write("python -m career.draft_sweep\n")
            documents, hits = self.scan_markdown(tmp)
        self.assertEqual(documents, ["README.md"])
        self.assertEqual(hits, [])


if __name__ == "__main__":
    unittest.main()
