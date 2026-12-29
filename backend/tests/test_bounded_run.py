"""Synthetic checks for the process-level bound used for local disposable C-52 validation (#646).

Every case starts small Python children only. They open no database connection, read no database setting and need no network.
The bound is enforced by the wrapper, so a hung child is ended by the wrapper, not by these tests. The outer subprocess timeout is a
safety net only; a timeout is never a pass, and the elapsed time of a run is never the pass criterion.
"""
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from tests.harness import bounded_run

BACKEND = Path(__file__).resolve().parent.parent
POSIX = os.name == "posix"
DATABASE_VARIABLES = ("DATABASE_URL", "CT_TEST_POSTGRES_URL")

# Parent and child: the child starts a grandchild in the same process group, records its pid, then sleeps.
TREE_CODE = (
    "import subprocess, sys, time\n"
    "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(600)'])\n"
    "open(sys.argv[1], 'w').write(str(child.pid))\n"
    "time.sleep(600)\n"
)


def _environment():
    """The inherited environment without database settings. The synthetic runs must never see a database."""
    return {name: value for name, value in os.environ.items() if name not in DATABASE_VARIABLES}


def _wrapper_command(timeout, grace, child):
    return [sys.executable, "-m", "tests.harness.bounded_run", "--timeout-seconds", str(timeout), "--grace-seconds", str(grace), "--", *child]


def _run_wrapper(timeout, child, grace=1.0):
    return subprocess.run(_wrapper_command(timeout, grace, child), cwd=BACKEND, env=_environment(),
                          capture_output=True, text=True, timeout=120)


def _python(code, *arguments):
    return [sys.executable, "-c", code, *arguments]


def _alive(pid):
    """True while pid exists and is not a zombie. Linux reads /proc; elsewhere it uses kill(0)."""
    if bounded_run.LINUX:
        try:
            with open(f"/proc/{pid}/stat", "rb") as handle:
                stat = handle.read().decode("ascii", "replace")
        except OSError:
            return False
        return stat[stat.rfind(")") + 2:].split()[0] not in ("Z", "X")
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def _ignore_sigint():
    signal.signal(signal.SIGINT, signal.SIG_IGN)  # the wrapper inherits this disposition through exec


def _read_when_written(path, seconds=20.0):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if path.exists() and path.read_text().strip():
            return path.read_text().strip()
        time.sleep(0.05)
    raise AssertionError(f"{path.name} was never written by the synthetic child")


class BoundedRunTests(unittest.TestCase):
    def test_normal_completion_passes_output_and_status(self):
        result = _run_wrapper(30, _python("print('synthetic ok')"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("synthetic ok", result.stdout)
        self.assertNotIn("TIMEOUT", result.stderr)

    def test_child_failure_status_is_preserved_and_is_not_a_pass(self):
        result = _run_wrapper(30, _python("import sys; print('synthetic failure'); sys.exit(3)"))
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn("synthetic failure", result.stdout)

    def test_timeout_is_enforced_by_the_parent_and_is_never_a_pass(self):
        started = time.monotonic()
        result = _run_wrapper(1.0, _python("import time; time.sleep(600)"))
        elapsed = time.monotonic() - started
        self.assertEqual(result.returncode, bounded_run.EXIT_TIMEOUT, result.stderr)
        self.assertIn("TIMEOUT", result.stderr)
        self.assertIn("did NOT pass", result.stderr)
        # Sanity only, not the pass criterion: the wrapper must come back long before the 120 s safety net.
        self.assertLess(elapsed, 60)

    @unittest.skipUnless(POSIX, "signal-based group kill is POSIX-only")
    def test_child_that_ignores_sigterm_is_killed_after_the_grace_period(self):
        with tempfile.TemporaryDirectory() as directory:
            ready = Path(directory) / "ready"
            code = (
                "import pathlib, signal, sys, time\n"
                "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
                "pathlib.Path(sys.argv[1]).write_text('armed')\n"
                "time.sleep(600)\n"
            )
            process = subprocess.Popen(_wrapper_command(20, 1.0, _python(code, str(ready))), cwd=BACKEND, env=_environment(),
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                _read_when_written(ready)  # the child ignores SIGTERM before the bound can fire
                stdout, stderr = process.communicate(timeout=120)
            finally:
                if process.poll() is None:
                    process.kill()
            self.assertEqual(process.returncode, bounded_run.EXIT_TIMEOUT, stderr)
            self.assertIn("ended with SIGKILL", stderr)

    @unittest.skipUnless(POSIX, "signal-based group kill is POSIX-only")
    def test_timeout_ends_the_grandchild_in_the_same_group(self):
        with tempfile.TemporaryDirectory() as directory:
            pid_file = Path(directory) / "grandchild.pid"
            result = _run_wrapper(1.5, _python(TREE_CODE, str(pid_file)))
            self.assertEqual(result.returncode, bounded_run.EXIT_TIMEOUT, result.stderr)
            grandchild = int(_read_when_written(pid_file))
            self.assertFalse(_alive(grandchild), "the grandchild survived the process-group kill")
            self.assertNotIn("survived", result.stderr)

    @unittest.skipUnless(POSIX, "signal-based group kill is POSIX-only")
    def test_interrupt_ends_the_child_group_and_exits_130(self):
        with tempfile.TemporaryDirectory() as directory:
            pid_file = Path(directory) / "grandchild.pid"
            process = subprocess.Popen(_wrapper_command(60, 1.0, _python(TREE_CODE, str(pid_file))), cwd=BACKEND, env=_environment(),
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                grandchild = int(_read_when_written(pid_file))
                process.send_signal(signal.SIGINT)  # to the wrapper only; the child is in its own session
                stdout, stderr = process.communicate(timeout=120)
            finally:
                if process.poll() is None:
                    process.kill()
            self.assertEqual(process.returncode, bounded_run.EXIT_INTERRUPTED, stderr)
            self.assertFalse(_alive(grandchild), "the grandchild survived the interrupt")

    @unittest.skipUnless(POSIX, "signal-based group kill is POSIX-only")
    def test_interrupt_still_ends_the_group_when_the_caller_ignored_sigint(self):
        with tempfile.TemporaryDirectory() as directory:
            pid_file = Path(directory) / "grandchild.pid"
            process = subprocess.Popen(_wrapper_command(60, 1.0, _python(TREE_CODE, str(pid_file))), cwd=BACKEND, env=_environment(),
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, preexec_fn=_ignore_sigint)
            try:
                grandchild = int(_read_when_written(pid_file))
                process.send_signal(signal.SIGINT)
                stdout, stderr = process.communicate(timeout=120)
            finally:
                if process.poll() is None:
                    process.kill()
            self.assertEqual(process.returncode, bounded_run.EXIT_INTERRUPTED, stderr)
            self.assertFalse(_alive(grandchild), "the grandchild survived the interrupt")

    @unittest.skipUnless(POSIX, "signal-based group kill is POSIX-only")
    def test_leftover_group_member_after_a_normal_exit_is_ended(self):
        with tempfile.TemporaryDirectory() as directory:
            pid_file = Path(directory) / "leftover.pid"
            code = (
                "import subprocess, sys, time\n"
                "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(600)'])\n"
                "open(sys.argv[1], 'w').write(str(child.pid))\n"
            )
            result = _run_wrapper(30, _python(code, str(pid_file)))
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("left processes in its group", result.stderr)
            self.assertFalse(_alive(int(_read_when_written(pid_file))), "a leftover process survived a normal exit")

    def test_no_database_setting_reaches_the_child(self):
        code = "import os, sys; sys.exit(9 if any(n in os.environ for n in ('DATABASE_URL', 'CT_TEST_POSTGRES_URL')) else 0)"
        result = _run_wrapper(30, _python(code))
        self.assertEqual(result.returncode, 0, "a database setting reached the synthetic child")

    def test_usage_errors_exit_2_and_a_missing_program_exits_125(self):
        for own in (["--timeout-seconds", "0"], ["--timeout-seconds", "nan"], ["--timeout-seconds", "5"]):
            command = [sys.executable, "-m", "tests.harness.bounded_run", *own]
            if "5" not in own:
                command += ["--", *_python("pass")]
            result = subprocess.run(command, cwd=BACKEND, env=_environment(), capture_output=True, text=True, timeout=120)
            self.assertEqual(result.returncode, 2, f"{own}: {result.stderr}")
        result = _run_wrapper(30, ["/nonexistent/synthetic-program-646"])
        self.assertEqual(result.returncode, bounded_run.EXIT_WRAPPER_ERROR, result.stderr)


if __name__ == "__main__":
    unittest.main()
