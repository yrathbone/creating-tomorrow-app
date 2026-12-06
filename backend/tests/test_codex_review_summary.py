"""Fail-closed checks for the read-only Codex review summary (.github/scripts/codex-review-summary.sh).

Synthetic fixtures only. No network, no API key, no paid call.
"""
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / ".github" / "scripts" / "codex-review-summary.sh"
SHA = "0123456789abcdef0123456789abcdef01234567"


def _message(text):
    return {"type": "message", "content": [{"type": "output_text", "text": text}]}


class CodexReviewSummaryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.summary = os.path.join(self.tmp, "summary.md")
        Path(self.summary).write_text("", encoding="utf-8")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_script(self, body):
        response = os.path.join(self.tmp, "response.json")
        Path(response).write_text(json.dumps(body), encoding="utf-8")
        result = subprocess.run(
            ["bash", str(SCRIPT), response, self.summary, "42", SHA],
            capture_output=True, text=True, timeout=30,
        )
        return result, Path(self.summary).read_text(encoding="utf-8")

    def test_completed_with_text_is_shown(self):
        result, summary = self.run_script(
            {"status": "completed", "output": [_message("Looks fine. No issues.")]}
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Looks fine. No issues.", summary)
        self.assertIn(f"PR #42 at {SHA}", summary)
        self.assertNotIn("FAILED", summary)

    def test_completed_but_empty_text_fails(self):
        result, summary = self.run_script({"status": "completed", "output": [_message("   \n\t ")]})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("FAILED, no review text returned", summary)

    def test_completed_with_no_message_fails(self):
        result, summary = self.run_script({"status": "completed", "output": []})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("FAILED", summary)

    def test_incomplete_with_partial_text_fails(self):
        # The case that could previously be shown as a successful review.
        body = {
            "status": "incomplete",
            "incomplete_details": {"reason": "max_output_tokens"},
            "output": [_message("Partial finding: the first half of the review")],
        }
        result, summary = self.run_script(body)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("Partial finding", summary)
        self.assertIn("status: incomplete", summary)

    def test_incomplete_with_empty_output_fails(self):
        result, summary = self.run_script(
            {"status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"}, "output": []}
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("FAILED", summary)

    def test_failed_status_fails_even_with_text(self):
        result, summary = self.run_script({"status": "failed", "output": [_message("Some text")]})
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("Some text", summary)
        self.assertIn("status: failed", summary)

    def test_cancelled_status_fails(self):
        result, summary = self.run_script({"status": "cancelled", "output": [_message("Some text")]})
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("Some text", summary)

    def test_error_status_fails(self):
        result, summary = self.run_script({"status": "error", "output": [_message("Some text")]})
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("Some text", summary)

    def test_missing_status_fails(self):
        result, summary = self.run_script({"output": [_message("Some text")]})
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("Some text", summary)
        self.assertIn("status: missing-or-unknown", summary)

    def test_unknown_status_is_not_echoed(self):
        result, summary = self.run_script({"status": "SECRET-ish-value-xyz", "output": [_message("Text")]})
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("SECRET-ish-value-xyz", summary)
        self.assertIn("missing-or-unknown", summary)
        self.assertNotIn("SECRET-ish-value-xyz", result.stdout + result.stderr)

    def test_completed_with_error_object_fails(self):
        result, summary = self.run_script(
            {"status": "completed", "error": {"message": "x"}, "output": [_message("Some text")]}
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("Some text", summary)

    def test_unknown_incomplete_reason_is_not_echoed(self):
        result, summary = self.run_script(
            {"status": "incomplete", "incomplete_details": {"reason": "RAW-REASON-zz"}, "output": []}
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("RAW-REASON-zz", result.stdout + result.stderr + summary)
        self.assertIn("reason: other", result.stdout + result.stderr)


class EmbeddedSummaryScriptTests(unittest.TestCase):
    """The workflow runs an embedded copy of the parser (no checkout on the runner). It must match the repo script."""

    WORKFLOW = REPO_ROOT / ".github" / "workflows" / "codex-review.yml"

    def test_embedded_copy_matches_repo_script(self):
        lines = self.WORKFLOW.read_text(encoding="utf-8").split("\n")
        start = lines.index("          cat > \"$RUNNER_TEMP/codex-review-summary.sh\" <<'SCRIPT'")
        end = lines.index("          SCRIPT", start)
        embedded = "\n".join(line[10:] if line.strip() else "" for line in lines[start + 1:end]) + "\n"
        self.assertEqual(embedded, SCRIPT.read_text(encoding="utf-8"))

    def test_workflow_does_not_call_repo_script_path(self):
        text = self.WORKFLOW.read_text(encoding="utf-8")
        self.assertNotIn("bash .github/scripts/", text)


if __name__ == "__main__":
    unittest.main()
