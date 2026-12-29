"""Process-level wall-clock bound for local disposable validation of the C-52 PostgreSQL suites (#646; signal and parameter rules #647).

Run from backend/ (standard library only; this module opens no database connection):

    python -m tests.harness.bounded_run --timeout-seconds 1500 -- python -m unittest -v tests.test_postgres_delete_guard

Why a separate process: a bound inside the test cannot end a request that is blocked in a synchronous call, such as a database
round trip or a lock wait. A post-return elapsed check runs only after the request returns, and a thread join returns control
while the hung thread keeps running. This parent process waits on the child from outside, so the bound still applies when the
child is stuck. The child's own assertions cannot turn a timeout into a pass.

Parameters. --timeout-seconds and --grace-seconds must be finite numbers of seconds. A value that is not finite (inf, nan, or a
value that overflows, such as 1e400) is a usage error (status 2), and no child is started. The timeout must be positive. The grace
period may be zero.

Exit status. A run passed only with status 0.
    the child's status when it finishes within the bound (a death by signal N is reported as 128 + N);
    124  the bound expired and the child's process group was ended. Not a pass.
    125  the child could not be started, a process survived the kill, or cleanup could not be verified. Not a pass.
    128 + N  the wrapper received termination signal N before the child finished: 130 for SIGINT (Ctrl+C), 143 for SIGTERM (POSIX).
         The child's process group was ended first. Not a pass. A signal received before the child starts starts no child.
    2    usage error, including a non-finite or out-of-range parameter.

What is signalled. Only the child's own process group. On POSIX the child starts as the leader of a new session, so its group id
is its pid: SIGTERM first, then SIGKILL after the grace period. On Windows the child starts in a new process group and
`taskkill /T /F` ends that process tree. No process is matched by name, and the wrapper never signals its own group.
Termination signals are recorded by a handler that only sets a flag, and the wait loop acts on it. The handler never raises, so an
interrupt cannot fall between the child's start and the wrapper's bookkeeping and leave an untracked child running.
Limits: a process that deliberately leaves the group (setsid, or re-parenting out of the group) is outside this bound. A SIGKILL sent
to the wrapper itself cannot be handled, so its child is not ended in that case. Windows and macOS paths are not exercised by the
synthetic tests on Linux.

After a timeout or an interrupt the disposable database is not trusted and must be disposed of before any reuse. Drop and recreate the
disposable database (its name only, never a shared or production database), then re-apply migrations.
"""
from __future__ import annotations

import argparse
import math
import os
import signal
import subprocess
import sys
import time

EXIT_TIMEOUT = 124
EXIT_WRAPPER_ERROR = 125
EXIT_INTERRUPTED = 130  # 128 + SIGINT

POSIX = os.name == "posix"
LINUX = sys.platform.startswith("linux")

# The first termination signal received, or None. Written only by _record_signal; read by the wrapper's main thread.
_received_signal = None


def _record_signal(signum, _frame):
    """Records the first termination signal. It only sets a flag and never raises (see the module docstring)."""
    global _received_signal
    if _received_signal is None:
        _received_signal = signum


def _install_signal_handlers():
    # SIGINT is replaced even when the caller ignored it (for example a background job started by a non-interactive shell).
    signal.signal(signal.SIGINT, _record_signal)
    if POSIX:
        signal.signal(signal.SIGTERM, _record_signal)


def _signal_name(signum):
    try:
        return signal.Signals(signum).name
    except ValueError:
        return f"signal {signum}"


def group_members(pgid):
    """Returns the pids still in process group pgid, excluding zombies and exited processes.

    Linux reads /proc. Elsewhere this is a best-effort probe: it reports the group as occupied while any process in it exists,
    which can include zombies that have not been reaped yet.
    """
    if not POSIX:
        return []
    if LINUX:
        members = []
        for name in os.listdir("/proc"):
            if not name.isdigit():
                continue
            try:
                with open(f"/proc/{name}/stat", "rb") as handle:
                    stat = handle.read().decode("ascii", "replace")
            except OSError:
                continue  # exited between listdir and open
            # Fields follow the last ')' because the command name may itself contain spaces or parentheses.
            fields = stat[stat.rfind(")") + 2:].split()
            state, pgrp = fields[0], int(fields[2])
            if pgrp == pgid and state not in ("Z", "X"):
                members.append(int(name))
        return members
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return []
    except PermissionError:
        pass  # the group exists but belongs to someone else
    return [pgid]


def _signal_group(pgid, sig):
    if pgid <= 1 or pgid == os.getpgrp():
        raise RuntimeError(f"refusing to signal process group {pgid}")
    if not group_members(pgid):
        return  # nothing is left in the group, so there is nothing to signal (and the id may be free for reuse)
    try:
        os.killpg(pgid, sig)
    except ProcessLookupError:
        pass


def _wait_until_empty(proc, pgid, seconds):
    """Waits up to `seconds` for the group to empty. Reaps the leader as soon as it has exited."""
    deadline = time.monotonic() + seconds
    while True:
        proc.poll()
        if not group_members(pgid):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.05)


def end_group(proc, grace):
    """Ends the child and everything still in its process group. Returns the pids that survived; an empty list means none."""
    pgid = proc.pid
    escalated = False
    if POSIX:
        _signal_group(pgid, signal.SIGTERM)
        if not _wait_until_empty(proc, pgid, grace):
            escalated = True
            _signal_group(pgid, signal.SIGKILL)
            _wait_until_empty(proc, pgid, 10.0)
        survivors = group_members(pgid)
    else:
        if proc.poll() is None:  # never ask taskkill about a pid that is already reaped: the number may now belong to another process
            subprocess.run(["taskkill", "/PID", str(pgid), "/T", "/F"], capture_output=True, check=False)
        survivors = []
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        survivors = survivors or [pgid]
    if escalated:
        print(f"bounded_run: the group ignored SIGTERM for {grace:g} s and was ended with SIGKILL.", file=sys.stderr, flush=True)
    return survivors


def _wait_for_child(proc, timeout):
    """Polls the child until it exits, the bound expires or a termination signal is recorded. Returns True if the child exited."""
    deadline = time.monotonic() + timeout
    while True:
        if proc.poll() is not None:
            return True
        if _received_signal is not None or time.monotonic() >= deadline:
            return False
        time.sleep(0.05)


def run_bounded(command, timeout, grace):
    """Runs `command` under a hard wall-clock bound and returns the wrapper's exit status."""
    sys.stdout.flush()
    sys.stderr.flush()
    if _received_signal is not None:
        # A termination signal arrived before the child existed. Start nothing.
        print(f"bounded_run: {_signal_name(_received_signal)} received before the child started; no child was started. "
              "This run did NOT pass.", file=sys.stderr, flush=True)
        return 128 + _received_signal
    options = {"start_new_session": True} if POSIX else {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
    try:
        proc = subprocess.Popen(command, **options)
    except OSError as exc:
        print(f"bounded_run: could not start {command[0]!r}: {exc}", file=sys.stderr, flush=True)
        return EXIT_WRAPPER_ERROR
    pgid = proc.pid
    exited = _wait_for_child(proc, timeout)
    if not exited or _received_signal is not None:
        # The bound expired, or Ctrl+C or SIGTERM arrived. End the child's group whether or not the leader has already exited.
        interrupted = _received_signal
        survivors = end_group(proc, grace)
        if interrupted is not None:
            print(f"bounded_run: {_signal_name(interrupted)} received; the child's process group was ended. This run did NOT pass.",
                  file=sys.stderr, flush=True)
            status = 128 + interrupted
        else:
            print(f"bounded_run: TIMEOUT after {timeout:g} s; process group {pgid} was ended. This run did NOT pass.",
                  file=sys.stderr, flush=True)
            status = EXIT_TIMEOUT
        if survivors:
            print(f"bounded_run: processes survived the kill: {survivors}. Stop and inspect before any further run.",
                  file=sys.stderr, flush=True)
            return EXIT_WRAPPER_ERROR
        return status
    # The leader exited within the bound. Anything it left in its group is ended too, so no stray process keeps a database busy.
    status = proc.returncode
    if POSIX and group_members(pgid):
        survivors = end_group(proc, grace)
        print("bounded_run: the child exited but left processes in its group; they were ended.", file=sys.stderr, flush=True)
        if survivors:
            print(f"bounded_run: processes survived the kill: {survivors}. Stop and inspect before any further run.",
                  file=sys.stderr, flush=True)
            return EXIT_WRAPPER_ERROR
    if _received_signal is not None:
        # A signal arrived while the leftovers were being ended. It is not a pass, whatever the child's own status was.
        print(f"bounded_run: {_signal_name(_received_signal)} received during cleanup. This run did NOT pass.",
              file=sys.stderr, flush=True)
        return 128 + _received_signal
    if POSIX and status < 0:
        return 128 - status  # killed by signal -status
    return status


def _finite_seconds(value):
    number = float(value)  # a value that is not a number is reported by argparse as a usage error
    if not math.isfinite(number):
        raise argparse.ArgumentTypeError("must be a finite number of seconds (inf, nan and values that overflow are refused)")
    return number


def _positive_seconds(value):
    number = _finite_seconds(value)
    if not number > 0:
        raise argparse.ArgumentTypeError("must be a positive number of seconds")
    return number


def _non_negative_seconds(value):
    number = _finite_seconds(value)
    if not number >= 0:
        raise argparse.ArgumentTypeError("must be zero or a positive number of seconds")
    return number


def main(argv=None):
    # Installed first, so that a termination signal is recorded rather than applied by the default action.
    _install_signal_handlers()
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--" in argv:
        cut = argv.index("--")
        own, command = argv[:cut], argv[cut + 1:]
    else:
        own, command = argv, []
    parser = argparse.ArgumentParser(
        prog="python -m tests.harness.bounded_run",
        description="Run one command under a hard wall-clock bound enforced by this parent process (see the module docstring).",
    )
    parser.add_argument("--timeout-seconds", type=_positive_seconds, required=True, help="wall-clock bound for the command")
    parser.add_argument("--grace-seconds", type=_non_negative_seconds, default=5.0,
                        help="time between SIGTERM and SIGKILL for the command's process group (default 5)")
    args = parser.parse_args(own)
    if not command:
        parser.error("a command is required after --")
    return run_bounded(command, args.timeout_seconds, args.grace_seconds)


if __name__ == "__main__":
    sys.exit(main())
