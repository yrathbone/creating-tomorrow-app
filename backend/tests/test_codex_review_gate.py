"""Synthetic checks for the Codex review deduplication gate, report script and workflow embedding.

Fixtures only. No network, no API key, no GitHub call, no paid model call.
Covers: duplicate label events, concurrent requests (the gate sees a live attempt), no findings, incomplete
output, truncated diff, mismatched SHA, failed API / unreadable listing, and check publication problems.
"""
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = REPO_ROOT / ".github" / "scripts"
WORKFLOW = REPO_ROOT / ".github" / "workflows" / "codex-review.yml"
GATE = SCRIPTS / "codex-review-gate.sh"
REPORT = SCRIPTS / "codex-review-report.sh"
SUMMARY = SCRIPTS / "codex-review-summary.sh"
SHA = "0123456789abcdef0123456789abcdef01234567"
OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98"
NAME = "Codex review (read-only)"
HEADER = f"## Codex review (read-only) for PR #42 at {SHA}"


def _run(sha, status="completed", conclusion="failure", name=NAME, run_id=1):
    return {"id": run_id, "name": name, "head_sha": sha, "status": status, "conclusion": conclusion}


def _listing(runs, total=None):
    return {"total_count": len(runs) if total is None else total, "check_runs": runs}


class GateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def gate(self, body, sha=SHA, max_attempts="2", raw=None):
        path = os.path.join(self.tmp, "runs.json")
        Path(path).write_text(raw if raw is not None else json.dumps(body), encoding="utf-8")
        result = subprocess.run(
            ["bash", str(GATE), path, sha, NAME, max_attempts],
            capture_output=True, text=True, timeout=30,
        )
        return result.returncode, result.stdout.strip(), result.stdout + result.stderr

    def test_no_prior_runs_proceeds(self):
        code, out, _ = self.gate(_listing([]))
        self.assertEqual((code, out), (0, "proceed"))

    def test_duplicate_label_after_success_is_skipped(self):
        code, out, _ = self.gate(_listing([_run(SHA, conclusion="success")]))
        self.assertEqual((code, out), (2, "skip:already-reviewed"))

    def test_duplicate_label_after_neutral_review_is_skipped(self):
        code, out, _ = self.gate(_listing([_run(SHA, conclusion="neutral")]))
        self.assertEqual((code, out), (2, "skip:already-reviewed"))

    def test_concurrent_request_sees_live_attempt_and_skips(self):
        for status in ("queued", "in_progress"):
            with self.subTest(status=status):
                code, out, _ = self.gate(_listing([_run(SHA, status=status, conclusion=None)]))
                self.assertEqual((code, out), (2, "skip:attempt-in-progress"))

    def test_one_failed_attempt_allows_exactly_one_retry(self):
        code, out, _ = self.gate(_listing([_run(SHA, conclusion="failure", run_id=1)]))
        self.assertEqual((code, out), (0, "proceed"))

    def test_retry_budget_is_bounded(self):
        runs = [_run(SHA, conclusion="failure", run_id=1), _run(SHA, conclusion="failure", run_id=2)]
        code, out, _ = self.gate(_listing(runs))
        self.assertEqual((code, out), (2, "skip:attempt-limit-reached"))

    def test_cancelled_and_timed_out_attempts_count_toward_the_limit(self):
        runs = [_run(SHA, conclusion="cancelled", run_id=1), _run(SHA, conclusion="failure", run_id=2)]
        code, out, _ = self.gate(_listing(runs))
        self.assertEqual((code, out), (2, "skip:attempt-limit-reached"))

    def test_no_findings_neutral_is_treated_as_done(self):
        # A completed review with no findings is still a review: the same SHA must not be paid for again.
        code, out, _ = self.gate(_listing([_run(SHA, conclusion="neutral")]))
        self.assertEqual(out, "skip:already-reviewed")

    def test_mismatched_sha_runs_do_not_count(self):
        runs = [_run(OTHER_SHA, conclusion="success"), _run(OTHER_SHA, conclusion="failure", run_id=2)]
        code, out, _ = self.gate(_listing(runs))
        self.assertEqual((code, out), (0, "proceed"))

    def test_other_check_names_do_not_count(self):
        runs = [_run(SHA, conclusion="success", name="Some other check")]
        code, out, _ = self.gate(_listing(runs))
        self.assertEqual((code, out), (0, "proceed"))

    def test_incomplete_listing_fails_closed(self):
        # total_count says more runs exist than were returned (for example, more than one page).
        code, out, _ = self.gate(_listing([], total=150))
        self.assertEqual(code, 1)
        self.assertEqual(out, "error:incomplete-listing")

    def test_malformed_response_fails_closed(self):
        for raw in ("", "not json", '{"check_runs": []}', '{"total_count": "1", "check_runs": []}'):
            with self.subTest(raw=raw):
                code, out, _ = self.gate(None, raw=raw)
                self.assertEqual(code, 1)
                self.assertTrue(out.startswith("error:"))

    def test_bad_attempt_limit_fails_closed(self):
        for bad in ("0", "", "two", "-1"):
            with self.subTest(bad=bad):
                code, out, _ = self.gate(_listing([]), max_attempts=bad)
                self.assertEqual(code, 1)
                self.assertEqual(out, "error:bad-max-attempts")

    def test_error_output_never_echoes_the_response(self):
        code, out, combined = self.gate(None, raw='{"message": "SECRET-LOOKING-VALUE-123"}')
        self.assertEqual(code, 1)
        self.assertNotIn("SECRET-LOOKING-VALUE-123", combined)


class ReportTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.review = os.path.join(self.tmp, "review.md")
        self.marker = os.path.join(self.tmp, "truncated")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def report(self, result, review_text=None, truncated=False, sha=SHA):
        if review_text is not None:
            Path(self.review).write_text(review_text, encoding="utf-8")
        if truncated:
            Path(self.marker).write_text("", encoding="utf-8")
        proc = subprocess.run(
            ["bash", str(REPORT), result, self.review, self.marker, "42", sha],
            capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        return json.loads(proc.stdout)

    def test_complete_review_is_neutral_never_success(self):
        body = self.report("success", f"{HEADER}\n\n_Advisory._\n\nNo issues found.\n")
        self.assertEqual(body["conclusion"], "neutral")
        self.assertIn("No issues found.", body["output"]["text"])
        self.assertNotIn("success", body["conclusion"])

    def test_no_findings_review_is_still_neutral(self):
        body = self.report("success", f"{HEADER}\n\nNo issues found.\n")
        self.assertEqual(body["conclusion"], "neutral")

    def test_truncated_diff_is_reported_as_partial(self):
        body = self.report("success", f"{HEADER}\n\nLooks fine so far.\n", truncated=True)
        self.assertEqual(body["conclusion"], "neutral")
        self.assertIn("PARTIAL", body["output"]["summary"])

    def test_incomplete_model_output_is_failure(self):
        # The summary script writes a FAILED line instead of the header when the response was incomplete.
        body = self.report("success", f"## Codex review (read-only) for PR #42: FAILED, response not completed\n")
        self.assertEqual(body["conclusion"], "failure")
        self.assertIn("FAILED", body["output"]["text"])

    def test_failed_review_job_is_failure(self):
        body = self.report("failure", f"{HEADER}\n\nSome text\n")
        self.assertEqual(body["conclusion"], "failure")

    def test_cancelled_or_skipped_review_is_failure(self):
        for result in ("cancelled", "skipped"):
            with self.subTest(result=result):
                body = self.report(result)
                self.assertEqual(body["conclusion"], "failure")

    def test_missing_review_file_is_failure_with_no_text(self):
        body = self.report("success", review_text=None)
        self.assertEqual(body["conclusion"], "failure")
        self.assertNotIn("text", body["output"])

    def test_mismatched_sha_in_review_is_failure(self):
        body = self.report("success", f"## Codex review (read-only) for PR #42 at {OTHER_SHA}\n\nText\n")
        self.assertEqual(body["conclusion"], "failure")

    def test_mismatched_pr_in_review_is_failure(self):
        body = self.report("success", f"## Codex review (read-only) for PR #7 at {SHA}\n\nText\n")
        self.assertEqual(body["conclusion"], "failure")

    def test_long_review_is_capped_under_the_api_limit(self):
        body = self.report("success", f"{HEADER}\n\n" + ("x" * 100000) + "\n")
        self.assertLessEqual(len(body["output"]["text"]), 60000)

    def test_model_text_is_data_not_markup_that_runs(self):
        hostile = f"{HEADER}\n\n$(touch /tmp/should-not-exist) `rm -rf /` </script>\n"
        body = self.report("success", hostile)
        self.assertIn("$(touch /tmp/should-not-exist)", body["output"]["text"])
        self.assertFalse(os.path.exists("/tmp/should-not-exist"))


class EmbeddingTests(unittest.TestCase):
    """The workflow embeds each helper script; the embedded copy must match the file exactly."""

    def test_gate_script_is_embedded_identically(self):
        self.assertEqual(self._block("codex-review-gate.sh"), GATE.read_text(encoding="utf-8"))

    def test_report_script_is_embedded_identically(self):
        self.assertEqual(self._block("codex-review-report.sh"), REPORT.read_text(encoding="utf-8"))

    def test_summary_script_is_embedded_identically(self):
        self.assertEqual(self._block("codex-review-summary.sh"), SUMMARY.read_text(encoding="utf-8"))

    def _block(self, filename):
        lines = WORKFLOW.read_text(encoding="utf-8").split("\n")
        target = f'cat > "$RUNNER_TEMP/{filename}" <<\'SCRIPT\''
        start = next(i for i, l in enumerate(lines) if l.strip() == target)
        end = next(i for i in range(start + 1, len(lines)) if lines[i].strip() == "SCRIPT")
        return "\n".join(l[10:] for l in lines[start + 1:end]) + "\n"


if __name__ == "__main__":
    unittest.main()
