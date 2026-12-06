"""Synthetic checks for the Codex review deduplication gate, report script and workflow embedding.

Fixtures only. No network, no API key, no GitHub call, no paid model call.
Covers: duplicate label events, concurrent requests (live attempt), expired claims (recovered only when the original
workflow run is verified completed), partial reviews (never re-run automatically), daily budget cap, fail-closed
inputs, no findings, incomplete output, truncated diff, mismatched SHA, failed API / unreadable listing, and check
publication problems.
"""
import calendar
import json
import re
import os
import shutil
import subprocess
import tempfile
import time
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
# Fixed clock: 10:01:00Z. A claim started at 10:00:00Z is 60 seconds old.
NOW = calendar.timegm((2026, 12, 6, 10, 1, 0, 0, 0, 0))
FRESH = "2026-12-06T10:00:00Z"
OLD = "2026-12-06T08:00:00Z"  # two hours before NOW: expired at STALE_SECONDS=3600


def _run(sha=SHA, status="completed", conclusion="failure", name=NAME, run_id=1,
         started_at=None, external_id=None):
    run = {"id": run_id, "name": name, "head_sha": sha, "status": status, "conclusion": conclusion}
    if status != "completed":
        run["conclusion"] = None
        run["started_at"] = started_at or FRESH
        run["external_id"] = external_id
    return run


def _listing(runs, total=None):
    return {"total_count": len(runs) if total is None else total, "check_runs": runs}


class GateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.stale_out = os.path.join(self.tmp, "stale.txt")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def gate(self, body, sha=SHA, max_attempts="2", raw=None, run_status=None, env=None):
        path = os.path.join(self.tmp, "runs.json")
        Path(path).write_text(raw if raw is not None else json.dumps(body), encoding="utf-8")
        environ = {"PATH": os.environ["PATH"], "NOW_EPOCH": str(NOW), "STALE_SECONDS": "3600",
                   "RECENT_CLAIMS": "0", "DAILY_MAX": "3", "STALE_OUT": self.stale_out}
        if run_status is not None:
            status_path = os.path.join(self.tmp, "run-status.json")
            Path(status_path).write_text(json.dumps(run_status), encoding="utf-8")
            environ["RUN_STATUS_FILE"] = status_path
        for key, value in (env or {}).items():
            if value is None:
                environ.pop(key, None)
            else:
                environ[key] = value
        result = subprocess.run(
            ["bash", str(GATE), path, sha, NAME, max_attempts],
            capture_output=True, text=True, timeout=30, env=environ,
        )
        return result.returncode, result.stdout.strip(), result.stdout + result.stderr

    def stale_ids(self):
        if not os.path.exists(self.stale_out):
            return None
        return [line for line in Path(self.stale_out).read_text().split("\n") if line]

    # --- basic dedup and attempt budget -------------------------------------------------------

    def test_no_prior_runs_proceeds(self):
        code, out, _ = self.gate(_listing([]))
        self.assertEqual((code, out), (0, "proceed"))

    def test_duplicate_label_after_success_is_skipped(self):
        code, out, _ = self.gate(_listing([_run(conclusion="success")]))
        self.assertEqual((code, out), (2, "skip:already-reviewed"))

    def test_duplicate_label_after_neutral_review_is_skipped(self):
        code, out, _ = self.gate(_listing([_run(conclusion="neutral")]))
        self.assertEqual((code, out), (2, "skip:already-reviewed"))

    def test_concurrent_request_sees_fresh_live_attempt_and_skips(self):
        for status in ("queued", "in_progress"):
            with self.subTest(status=status):
                code, out, _ = self.gate(_listing([_run(status=status, external_id="500")]))
                self.assertEqual((code, out), (2, "skip:attempt-in-progress"))

    def test_one_failed_attempt_allows_exactly_one_retry(self):
        code, out, _ = self.gate(_listing([_run(conclusion="failure", run_id=1)]))
        self.assertEqual((code, out), (0, "proceed"))

    def test_retry_budget_is_bounded(self):
        runs = [_run(conclusion="failure", run_id=1), _run(conclusion="failure", run_id=2)]
        code, out, _ = self.gate(_listing(runs))
        self.assertEqual((code, out), (2, "skip:attempt-limit-reached"))

    def test_cancelled_and_timed_out_attempts_count_toward_the_limit(self):
        runs = [_run(conclusion="cancelled", run_id=1), _run(conclusion="failure", run_id=2)]
        code, out, _ = self.gate(_listing(runs))
        self.assertEqual((code, out), (2, "skip:attempt-limit-reached"))

    def test_no_findings_neutral_is_treated_as_done(self):
        code, out, _ = self.gate(_listing([_run(conclusion="neutral")]))
        self.assertEqual(out, "skip:already-reviewed")

    def test_mismatched_sha_runs_do_not_count(self):
        runs = [_run(sha=OTHER_SHA, conclusion="success"), _run(sha=OTHER_SHA, conclusion="failure", run_id=2)]
        code, out, _ = self.gate(_listing(runs))
        self.assertEqual((code, out), (0, "proceed"))

    def test_other_check_names_do_not_count(self):
        runs = [_run(conclusion="success", name="Some other check")]
        code, out, _ = self.gate(_listing(runs))
        self.assertEqual((code, out), (0, "proceed"))

    # --- partial reviews -----------------------------------------------------------------------

    def test_partial_review_is_never_rerun_and_needs_a_human(self):
        code, out, _ = self.gate(_listing([_run(conclusion="action_required")]))
        self.assertEqual((code, out), (2, "skip:partial-review-needs-human"))

    def test_partial_review_wins_over_a_later_failed_attempt(self):
        runs = [_run(conclusion="action_required", run_id=1), _run(conclusion="failure", run_id=2)]
        code, out, _ = self.gate(_listing(runs))
        self.assertEqual(out, "skip:partial-review-needs-human")

    # --- expired claims ------------------------------------------------------------------------

    def test_expired_claim_with_completed_workflow_run_is_recovered_and_closed(self):
        runs = [_run(status="in_progress", started_at=OLD, external_id="500", run_id=7)]
        code, out, _ = self.gate(_listing(runs), run_status={"500": "completed"})
        self.assertEqual((code, out), (0, "proceed"))
        self.assertEqual(self.stale_ids(), ["7"])

    def test_expired_claim_counts_as_an_attempt(self):
        runs = [_run(conclusion="failure", run_id=1),
                _run(status="in_progress", started_at=OLD, external_id="500", run_id=2)]
        code, out, _ = self.gate(_listing(runs), run_status={"500": "completed"})
        self.assertEqual((code, out), (2, "skip:attempt-limit-reached"))

    def test_expired_claim_whose_run_is_still_running_is_escalated_not_recovered(self):
        runs = [_run(status="in_progress", started_at=OLD, external_id="500")]
        code, out, _ = self.gate(_listing(runs), run_status={"500": "in_progress"})
        self.assertEqual((code, out), (2, "skip:expired-claim-needs-review"))
        self.assertIsNone(self.stale_ids())

    def test_expired_claim_without_status_file_is_escalated(self):
        runs = [_run(status="in_progress", started_at=OLD, external_id="500")]
        code, out, _ = self.gate(_listing(runs))
        self.assertEqual((code, out), (2, "skip:expired-claim-needs-review"))

    def test_expired_claim_without_external_id_is_escalated(self):
        runs = [_run(status="in_progress", started_at=OLD, external_id=None)]
        code, out, _ = self.gate(_listing(runs), run_status={"500": "completed"})
        self.assertEqual((code, out), (2, "skip:expired-claim-needs-review"))

    def test_expired_claim_with_unknown_run_id_is_escalated(self):
        runs = [_run(status="in_progress", started_at=OLD, external_id="999")]
        code, out, _ = self.gate(_listing(runs), run_status={"500": "completed"})
        self.assertEqual((code, out), (2, "skip:expired-claim-needs-review"))

    def test_live_claim_beats_expired_claim(self):
        runs = [_run(status="in_progress", started_at=OLD, external_id="500", run_id=1),
                _run(status="in_progress", started_at=FRESH, external_id="501", run_id=2)]
        code, out, _ = self.gate(_listing(runs), run_status={"500": "completed", "501": "in_progress"})
        self.assertEqual((code, out), (2, "skip:attempt-in-progress"))

    def test_clock_skew_in_the_future_is_treated_as_live(self):
        runs = [_run(status="in_progress", started_at="2026-12-06T10:30:00Z", external_id="500")]
        code, out, _ = self.gate(_listing(runs), run_status={"500": "completed"})
        self.assertEqual(out, "skip:attempt-in-progress")

    def test_unreadable_claim_time_fails_closed(self):
        run = _run(status="in_progress", external_id="500")
        run["started_at"] = None
        code, out, _ = self.gate(_listing([run]))
        self.assertEqual((code, out), (1, "error:unreadable-claim-time"))

    def test_malformed_claim_time_fails_closed(self):
        run = _run(status="in_progress", external_id="500")
        run["started_at"] = "yesterday-ish"
        code, out, _ = self.gate(_listing([run]))
        self.assertEqual(code, 1)
        self.assertTrue(out.startswith("error:"))

    # --- daily cap -----------------------------------------------------------------------------

    def test_daily_cap_reached_blocks_a_new_review(self):
        code, out, _ = self.gate(_listing([]), env={"RECENT_CLAIMS": "3", "DAILY_MAX": "3"})
        self.assertEqual((code, out), (2, "skip:daily-budget-reached"))

    def test_below_daily_cap_proceeds(self):
        code, out, _ = self.gate(_listing([]), env={"RECENT_CLAIMS": "2", "DAILY_MAX": "3"})
        self.assertEqual((code, out), (0, "proceed"))

    def test_completed_review_is_skipped_even_when_cap_is_reached(self):
        code, out, _ = self.gate(_listing([_run(conclusion="success")]), env={"RECENT_CLAIMS": "9"})
        self.assertEqual(out, "skip:already-reviewed")

    # --- fail-closed inputs --------------------------------------------------------------------

    def test_incomplete_listing_fails_closed(self):
        code, out, _ = self.gate(_listing([], total=150))
        self.assertEqual((code, out), (1, "error:incomplete-listing"))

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
                self.assertEqual((code, out), (1, "error:bad-max-attempts"))

    def test_missing_or_bad_budget_settings_fail_closed(self):
        cases = [
            ({"STALE_SECONDS": None}, "error:bad-stale-seconds"),
            ({"STALE_SECONDS": "0"}, "error:bad-stale-seconds"),
            ({"RECENT_CLAIMS": None}, "error:bad-recent-claims"),
            ({"RECENT_CLAIMS": "many"}, "error:bad-recent-claims"),
            ({"DAILY_MAX": None}, "error:bad-daily-max"),
            ({"DAILY_MAX": "0"}, "error:bad-daily-max"),
            ({"NOW_EPOCH": "tomorrow"}, "error:bad-now"),
        ]
        for env, expected in cases:
            with self.subTest(env=env):
                code, out, _ = self.gate(_listing([]), env=env)
                self.assertEqual((code, out), (1, expected))

    def test_error_output_never_echoes_the_response(self):
        code, out, combined = self.gate(None, raw='{"message": "SECRET-LOOKING-VALUE-123"}')
        self.assertEqual(code, 1)
        self.assertNotIn("SECRET-LOOKING-VALUE-123", combined)

    def test_expired_claim_is_listed_for_closing_when_attempts_are_exhausted(self):
        runs = [_run(conclusion="failure", run_id=1),
                _run(status="in_progress", started_at=OLD, external_id="500", run_id=2)]
        code, out, _ = self.gate(_listing(runs), run_status={"500": "completed"})
        self.assertEqual((code, out), (2, "skip:attempt-limit-reached"))
        self.assertEqual(self.stale_ids(), ["2"])

    def test_expired_claim_is_listed_for_closing_when_daily_cap_is_reached(self):
        runs = [_run(status="in_progress", started_at=OLD, external_id="500", run_id=9)]
        code, out, _ = self.gate(_listing(runs), run_status={"500": "completed"},
                                 env={"RECENT_CLAIMS": "3"})
        self.assertEqual((code, out), (2, "skip:daily-budget-reached"))
        self.assertEqual(self.stale_ids(), ["9"])


if __name__ == "__main__":
    unittest.main()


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
        self.assertNotEqual(body["conclusion"], "success")

    def test_model_text_is_not_published_in_the_check_run(self):
        body = self.report("success", f"{HEADER}\n\nSecret-looking-diff-line: abc123\n")
        self.assertNotIn("text", body["output"])
        self.assertNotIn("abc123", json.dumps(body))

    def test_truncated_diff_is_action_required_not_neutral(self):
        body = self.report("success", f"{HEADER}\n\nLooks fine so far.\n", truncated=True)
        self.assertEqual(body["conclusion"], "action_required")
        self.assertIn("PARTIAL", body["output"]["summary"])
        self.assertIn("Human decision required", body["output"]["summary"])

    def test_incomplete_model_output_is_failure(self):
        body = self.report("success", "## Codex review (read-only) for PR #42: FAILED, response not completed\n")
        self.assertEqual(body["conclusion"], "failure")

    def test_failed_review_job_is_failure(self):
        body = self.report("failure", f"{HEADER}\n\nSome text\n")
        self.assertEqual(body["conclusion"], "failure")

    def test_cancelled_or_skipped_review_is_failure(self):
        for result in ("cancelled", "skipped"):
            with self.subTest(result=result):
                self.assertEqual(self.report(result)["conclusion"], "failure")

    def test_missing_review_file_is_failure(self):
        body = self.report("success", review_text=None)
        self.assertEqual(body["conclusion"], "failure")

    def test_mismatched_sha_in_review_is_failure(self):
        body = self.report("success", f"## Codex review (read-only) for PR #42 at {OTHER_SHA}\n\nText\n")
        self.assertEqual(body["conclusion"], "failure")

    def test_mismatched_pr_in_review_is_failure(self):
        body = self.report("success", f"## Codex review (read-only) for PR #7 at {SHA}\n\nText\n")
        self.assertEqual(body["conclusion"], "failure")

    def test_report_never_yields_success_for_any_input(self):
        for result in ("success", "failure", "cancelled", "skipped"):
            for truncated in (False, True):
                with self.subTest(result=result, truncated=truncated):
                    body = self.report(result, f"{HEADER}\n\nText\n", truncated=truncated)
                    self.assertIn(body["conclusion"], {"neutral", "action_required", "failure"})

    def test_model_text_is_data_not_markup_that_runs(self):
        marker_path = os.path.join(self.tmp, "should-not-exist")
        hostile = f"{HEADER}\n\n$(touch {marker_path}) `rm -rf /` </script>\n"
        self.report("success", hostile)
        self.assertFalse(os.path.exists(marker_path))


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

class RerunAndPreCallGuardTests(unittest.TestCase):
    """Synthetic, static checks of the workflow wiring that stops a re-run from making a paid call (review #273 P1)."""

    @classmethod
    def setUpClass(cls):
        cls.text = WORKFLOW.read_text(encoding="utf-8")
        cls.jobs = {}
        current = None
        in_jobs = False
        for line in cls.text.split("\n"):
            if line == "jobs:":
                in_jobs = True
                continue
            if not in_jobs:
                continue
            match = re.match(r"^  ([a-z-]+):$", line)
            if match:
                current = match.group(1)
                cls.jobs[current] = []
            elif current is not None:
                cls.jobs[current].append(line)

    def job(self, name):
        return "\n".join(self.jobs[name])

    def test_paid_job_refuses_every_re_run_attempt(self):
        self.assertIn("github.run_attempt == 1", self.job("codex-review").split("steps:")[0])

    def test_paid_job_is_gated_on_the_live_feature_switch_too(self):
        self.assertIn("CODEX_REVIEW_ENABLED: ${{ vars.CODEX_REVIEW_ENABLED }}", self.job("codex-review"))

    def test_pre_call_guard_runs_after_diff_prep_and_immediately_before_the_model_call(self):
        # Authorization must be re-checked after the diff is prepared (the diff fetch can take time and change
        # nothing about authorization), and no step may sit between the guard and the paid request.
        job = self.job("codex-review")
        steps = [line for line in job.split("\n") if line.startswith("      - name: ")]
        names = [s[len("      - name: "):] for s in steps]
        guard = names.index("Pre-call guard (live authorization check, no paid call)")
        model = names.index("Ask the model for a read-only review")
        diff = names.index("Fetch the pull request diff through the REST API (no checkout)")
        self.assertLess(diff, guard)
        self.assertEqual(model, guard + 1)
        self.assertLess(names.index("Check that the model and key are configured"), guard)
        # The guard is not allowed to run before the gate step decides the model is configured.
        self.assertIn("if: steps.gate.outputs.ready == 'true'", job.split("- name: Pre-call guard")[1].split("- name:")[0])
        # The paid key is only ever in the model step's env, never in the guard.
        self.assertNotIn("secrets.OPENAI_API_KEY", job.split("- name: Pre-call guard")[1].split("- name:")[0])

    def test_pre_call_guard_requires_the_open_claim_on_this_commit(self):
        guard = self.job("codex-review")
        self.assertIn('"$CHECK_NAME|$HEAD_SHA|in_progress"', guard)
        self.assertIn('-lt "$DAILY_MAX"', guard)

    def test_expired_claims_are_closed_for_every_gate_decision(self):
        self.assertIn("steps.gate.outputs.decided == 'true'", self.job("claim"))
        self.assertNotIn("steps.gate.outputs.proceed == 'true'\n        env:\n          STALE_OUT",
                         self.job("claim"))

    def test_report_never_overwrites_a_finished_claim(self):
        self.assertIn('if [ "$status" != "in_progress" ]', self.job("report-check"))

    def test_daily_cap_counts_only_first_attempts(self):
        # Re-runs never pay, so counting workflow runs by creation date is correct.
        self.assertIn("created=>=$since", self.job("claim"))
