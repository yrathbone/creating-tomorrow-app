"""Synthetic checks for the #647 corrections to the process-level bound (tests/harness/bounded_run.py).

Two defects, each reproduced on the #646 runner:
1. --timeout-seconds and --grace-seconds accepted inf, so a non-finite bound was used and the child was started.
2. SIGTERM to the wrapper ended the wrapper at once and left its child running.

Every case starts small Python children only. The cases open no database connection, read no database setting and need no network.
The outer subprocess timeouts are safety nets only. Each child is ended from its recorded pid in a finally block, so a failed case
does not leave a process running. The elapsed time of a run is never the pass criterion.
"""
import os
import signal
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tests.harness import bounded_run
from tests.test_bounded_run import BACKEND, POSIX, _alive, _environment, _python, _read_when_written

EXIT_SIGTERM = 143  # 128 + SIGTERM

NON_FINITE_TIMEOUTS = ("inf", "+inf", "-inf", "infinity", "1e400", "nan")
NON_FINITE_OR_NEGATIVE_GRACE = ("inf", "+inf", "-inf", "1e400", "nan", "-1")

# Writes a marker file. If it exists afterwards, a child was started.
SENTINEL_CODE = "import pathlib, sys; pathlib.Path(sys.argv[1]).write_text('child ran')"

# Prints a line, starts a grandchild in the same group, and writes both pids (child, grandchild) to the file.
PIDS_CODE = (
    "import os, pathlib, subprocess, sys, time\n"
    "print('armed', flush=True)\n"
    "grandchild = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(600)'])\n"
    "pathlib.Path(sys.argv[1]).write_text(f'{os.getpid()} {grandchild.pid}')\n"
    "time.sleep(600)\n"
)

# Ignores SIGTERM. The grandchild inherits the ignored disposition through exec, so it ignores SIGTERM too.
RESISTANT_CODE = (
    "import os, pathlib, signal, subprocess, sys, time\n"
    "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
    "print('armed', flush=True)\n"
    "grandchild = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(600)'])\n"
    "pathlib.Path(sys.argv[1]).write_text(f'{os.getpid()} {grandchild.pid}')\n"
    "time.sleep(600)\n"
)


def _wrap(own, child, timeout=120):
    command = [sys.executable, "-m", "tests.harness.bounded_run", *own, "--", *child]
    return subprocess.run(command, cwd=BACKEND, env=_environment(), capture_output=True, text=True, timeout=timeout)


def _spawn_wrapper(own, child):
    command = [sys.executable, "-m", "tests.harness.bounded_run", *own, "--", *child]
    return subprocess.Popen(command, cwd=BACKEND, env=_environment(), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, start_new_session=True)


def _read_pids(path):
    child, grandchild = _read_when_written(path).split()
    return int(child), int(grandchild)


def _end_survivors(process, *pids):
    """Safety net for a failed case: ends the wrapper and any recorded pid that is still alive."""
    if process.poll() is None:
        process.kill()
    for pid in pids:
        if _alive(pid):
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass


class FiniteParameterTests(unittest.TestCase):
    # The = form is used so that a leading minus sign (-inf, -1) reaches the validator. A bare "-inf" after an option is
    # refused earlier by argparse, with exit 2 and no child, which the non-finite cases below also exercise as a separate fact.
    def _assert_refused_before_any_child(self, own):
        with tempfile.TemporaryDirectory() as directory:
            sentinel = Path(directory) / "child-started"
            result = _wrap(own, _python(SENTINEL_CODE, str(sentinel)), timeout=120)
            self.assertEqual(result.returncode, 2, f"{own}: {result.stderr}")
            self.assertIn("must be", result.stderr, f"{own}: {result.stderr}")
            self.assertFalse(sentinel.exists(), f"{own}: a child was started with a refused parameter")

    def test_non_finite_timeout_is_refused_before_any_child_starts(self):
        for value in NON_FINITE_TIMEOUTS:
            with self.subTest(timeout=value):
                self._assert_refused_before_any_child([f"--timeout-seconds={value}"])

    def test_non_finite_or_negative_grace_is_refused_before_any_child_starts(self):
        for value in NON_FINITE_OR_NEGATIVE_GRACE:
            with self.subTest(grace=value):
                self._assert_refused_before_any_child(["--timeout-seconds=30", f"--grace-seconds={value}"])

    def test_bare_negative_infinity_is_refused_by_argparse_before_any_child_starts(self):
        with tempfile.TemporaryDirectory() as directory:
            sentinel = Path(directory) / "child-started"
            result = _wrap(["--timeout-seconds", "-inf"], _python(SENTINEL_CODE, str(sentinel)), timeout=120)
            self.assertEqual(result.returncode, 2, result.stderr)
            self.assertFalse(sentinel.exists(), "a child was started with a refused parameter")

    def test_finite_positive_timeout_and_zero_grace_are_still_accepted(self):
        result = _wrap(["--timeout-seconds", "30", "--grace-seconds", "0"], _python("print('synthetic ok')"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("synthetic ok", result.stdout)
        result = _wrap(["--timeout-seconds", "30", "--grace-seconds", "2.5"], _python("print('synthetic ok 2')"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("synthetic ok 2", result.stdout)


class TerminationSignalTests(unittest.TestCase):
    @unittest.skipUnless(POSIX, "SIGTERM handling and group kill are POSIX-only")
    def test_sigterm_to_the_wrapper_ends_the_child_group_and_exits_143(self):
        with tempfile.TemporaryDirectory() as directory:
            pids_file = Path(directory) / "pids"
            process = _spawn_wrapper(["--timeout-seconds", "60", "--grace-seconds", "1.0"], _python(PIDS_CODE, str(pids_file)))
            child = grandchild = None
            try:
                child, grandchild = _read_pids(pids_file)  # the child is armed before SIGTERM is sent
                process.send_signal(signal.SIGTERM)  # to the wrapper only; the child is in its own session
                stdout, stderr = process.communicate(timeout=120)
            finally:
                _end_survivors(process, *(p for p in (child, grandchild) if p))
            self.assertEqual(process.returncode, EXIT_SIGTERM, stderr)
            self.assertIn("armed", stdout, "the child's output was not preserved")
            self.assertIn("SIGTERM received", stderr)
            self.assertIn("did NOT pass", stderr)
            self.assertNotIn("survived", stderr)
            self.assertFalse(_alive(child), "the child survived SIGTERM to the wrapper")
            self.assertFalse(_alive(grandchild), "the grandchild survived SIGTERM to the wrapper")

    @unittest.skipUnless(POSIX, "SIGTERM handling and group kill are POSIX-only")
    def test_sigterm_escalates_when_the_child_and_grandchild_ignore_sigterm(self):
        with tempfile.TemporaryDirectory() as directory:
            pids_file = Path(directory) / "pids"
            process = _spawn_wrapper(["--timeout-seconds", "60", "--grace-seconds", "1.0"], _python(RESISTANT_CODE, str(pids_file)))
            child = grandchild = None
            try:
                child, grandchild = _read_pids(pids_file)  # both are armed: SIG_IGN is set before the grandchild starts
                process.send_signal(signal.SIGTERM)
                stdout, stderr = process.communicate(timeout=120)
            finally:
                _end_survivors(process, *(p for p in (child, grandchild) if p))
            self.assertEqual(process.returncode, EXIT_SIGTERM, stderr)
            self.assertIn("ended with SIGKILL", stderr)
            self.assertNotIn("survived", stderr)
            self.assertFalse(_alive(child), "the resistant child survived the escalation")
            self.assertFalse(_alive(grandchild), "the resistant grandchild survived the escalation")

    @unittest.skipUnless(POSIX, "SIGTERM handling and group kill are POSIX-only")
    def test_zero_grace_still_escalates_to_sigkill_on_sigterm(self):
        with tempfile.TemporaryDirectory() as directory:
            pids_file = Path(directory) / "pids"
            process = _spawn_wrapper(["--timeout-seconds", "60", "--grace-seconds", "0"], _python(RESISTANT_CODE, str(pids_file)))
            child = grandchild = None
            try:
                child, grandchild = _read_pids(pids_file)
                process.send_signal(signal.SIGTERM)
                stdout, stderr = process.communicate(timeout=120)
            finally:
                _end_survivors(process, *(p for p in (child, grandchild) if p))
            self.assertEqual(process.returncode, EXIT_SIGTERM, stderr)
            self.assertIn("ended with SIGKILL", stderr)
            self.assertFalse(_alive(child), "the resistant child survived a zero grace period")
            self.assertFalse(_alive(grandchild), "the resistant grandchild survived a zero grace period")

    def test_a_termination_signal_before_the_child_starts_starts_no_child(self):
        # In-process: the wrapper's pre-start guard is the unit under test. The flag is restored afterwards.
        with tempfile.TemporaryDirectory() as directory:
            sentinel = Path(directory) / "child-started"
            previous = getattr(bounded_run, "_received_signal", None)
            bounded_run._received_signal = signal.SIGTERM
            try:
                status = bounded_run.run_bounded(_python(SENTINEL_CODE, str(sentinel)), 30.0, 1.0)
            finally:
                bounded_run._received_signal = previous
            self.assertEqual(status, EXIT_SIGTERM)
            self.assertFalse(sentinel.exists(), "a child was started after a termination signal had been received")


if __name__ == "__main__":
    unittest.main()
