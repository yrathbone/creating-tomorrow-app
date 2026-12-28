"""#602: the harness and the journey wrapper accept only a new work folder, or an existing empty one, plus the three files the Windows
launcher writes before the harness starts (and only with --launcher-owned). Any other entry, SQLite journal, WAL or shared-memory
sidecar, link or subfolder is refused before any database or call-log write. A refusal deletes, creates, opens or overwrites nothing.

Offline and synthetic. The SDK check, the served page check, the app and the server are stood in for, so the real preflight order runs.
Entrypoint tests run in a child process, so the journey wrapper's global patches never reach this process. The positive journey case
runs the real seed (the alembic chain and synthetic members) inside its child process.
"""

import os
import pathlib
import sqlite3
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HARNESS = pathlib.Path(__file__).resolve().parent / "harness"
BACKEND = HARNESS.parents[1]
REPO = BACKEND.parent
DIRECT_ENTRY = HARNESS / "local_signed_in.py"
JOURNEY_ENTRY = REPO / "scripts" / "local-acceptance" / "journey_harness.py"
LAUNCHER = REPO / "scripts" / "local-acceptance" / "Invoke-LocalAcceptance.ps1"
sys.path.insert(0, str(HARNESS))

import local_signed_in as harness  # noqa: E402

# Runs one real entrypoint in a child process. Only the SDK check, the served page check, the app factory and the server are replaced,
# so the entrypoint's own preflight, claim, database and log code runs unchanged.
CHILD_DRIVER = r"""
import os, runpy, sys, types
sys.path.insert(0, os.environ["CT_TEST_HARNESS"])
import local_signed_in as h
CALLS = os.environ["CT_TEST_CALLS"]

def note(text):
    with open(CALLS, "a", encoding="utf-8") as fh:
        fh.write(text + "\n")

h.read_pinned_sdk = lambda html: ("", "sha384-stand-in")
h.load_local_sdk = lambda path, pin: b"stand-in"
h.served_auth_js = lambda text, port: ""
h.build_app = lambda *a, **k: (note("build_app"), object())[1]
sys.modules["uvicorn"] = types.SimpleNamespace(run=lambda *a, **k: note("uvicorn.run"))
entry = os.environ["CT_TEST_ENTRY"]
sys.argv = [entry] + sys.argv[1:]
if os.environ["CT_TEST_KIND"] == "direct":
    h.main_cli()
else:
    runpy.run_path(entry, run_name="__main__")
"""


def _snapshot(folder: pathlib.Path) -> dict:
    """Every entry under the folder: bytes for files, the target for links, a marker for folders."""
    out = {}
    for p in sorted(folder.rglob("*")):
        rel = p.relative_to(folder).as_posix()
        if p.is_symlink():
            out[rel] = ("link", os.readlink(p))
        elif p.is_dir():
            out[rel] = ("dir", None)
        else:
            out[rel] = ("file", p.read_bytes())
    return out


class _Base(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = pathlib.Path(self._tmp.name)
        self.sdk = self.dir / "sdk.js"
        self.sdk.write_bytes(b"stand-in")

    def tearDown(self):
        self._tmp.cleanup()

    def _run_direct(self, work, *extra, seed):
        argv = ["local_signed_in.py", "--workdir", str(work), "--sdk-path", str(self.sdk), *extra]
        with mock.patch.dict(os.environ, {"CT_LOCAL_HARNESS": "1"}, clear=True), mock.patch.object(sys, "argv", argv), \
                mock.patch.object(harness, "read_pinned_sdk", return_value=("", "sha384-stand-in")), \
                mock.patch.object(harness, "load_local_sdk", return_value=b"stand-in"), \
                mock.patch.object(harness, "served_auth_js", return_value=""), \
                mock.patch.object(harness, "seed", seed), \
                mock.patch.object(harness, "build_app", return_value=object()), \
                mock.patch.dict(sys.modules, {"uvicorn": mock.Mock()}):
            harness.main_cli()

    def _run_child(self, kind, entry, *args):
        calls = self.dir / f"calls-{kind}-{len(list(self.dir.iterdir()))}.txt"
        env = {k: os.environ[k] for k in ("PATH", "SYSTEMROOT", "TMPDIR", "HOME") if k in os.environ}
        env.update({
            "CT_LOCAL_HARNESS": "1",
            "PYTHONDONTWRITEBYTECODE": "1",
            "CT_TEST_HARNESS": str(HARNESS),
            "CT_TEST_ENTRY": str(entry),
            "CT_TEST_KIND": kind,
            "CT_TEST_CALLS": str(calls),
        })
        proc = subprocess.run(
            [sys.executable, "-c", CHILD_DRIVER, "--port", "8799", *args],
            env=env, cwd=str(BACKEND), capture_output=True, text=True, timeout=300,
        )
        return proc, calls


class DirectEntrypointRefusals(_Base):
    def test_a_new_folder_is_claimed_and_gets_exactly_one_database(self):
        work = self.dir / "new" / "run"
        seed = mock.Mock()
        self._run_direct(work, seed=seed)
        self.assertEqual(sorted(p.name for p in work.iterdir()), ["harness.sqlite"])
        seed.assert_called_once_with(work / "harness.sqlite")

    def test_an_existing_empty_folder_is_used_as_the_launcher_leaves_it(self):
        work = self.dir / "empty"
        work.mkdir()
        seed = mock.Mock()
        self._run_direct(work, seed=seed)
        self.assertEqual(sorted(p.name for p in work.iterdir()), ["harness.sqlite"])
        seed.assert_called_once()

    def test_an_unrelated_file_refuses_the_run_and_nothing_is_written(self):
        work = self.dir / "work"
        work.mkdir()
        (work / "notes.txt").write_bytes(b"keep me")
        before = _snapshot(work)
        seed = mock.Mock()
        with self.assertRaises(SystemExit) as cm:
            self._run_direct(work, seed=seed)
        self.assertIn("already exists and is not empty", str(cm.exception))
        self.assertEqual(_snapshot(work), before)
        seed.assert_not_called()

    def test_a_sqlite_sidecar_without_its_database_refuses_the_run_before_sqlite_is_opened(self):
        for suffix in ("-journal", "-wal", "-shm"):
            with self.subTest(sidecar=suffix):
                work = self.dir / f"work{suffix}"
                work.mkdir()
                (work / ("harness.sqlite" + suffix)).write_bytes(b"hot journal bytes")
                before = _snapshot(work)
                seed = mock.Mock()
                with self.assertRaises(SystemExit):
                    self._run_direct(work, seed=seed)
                self.assertEqual(_snapshot(work), before)
                self.assertFalse((work / "harness.sqlite").exists())
                seed.assert_not_called()

    def test_a_sqlite_sidecar_beside_the_launcher_files_still_refuses_the_run(self):
        work = self.dir / "work"
        work.mkdir()
        for name in harness.LAUNCHER_FILES:
            (work / name).write_bytes(b"launcher\n")
        (work / "harness.sqlite-wal").write_bytes(b"wal bytes")
        before = _snapshot(work)
        seed = mock.Mock()
        with self.assertRaises(SystemExit):
            self._run_direct(work, "--launcher-owned", seed=seed)
        self.assertEqual(_snapshot(work), before)
        seed.assert_not_called()

    def test_a_subfolder_refuses_the_run_and_is_kept(self):
        work = self.dir / "work"
        (work / "old").mkdir(parents=True)
        (work / "old" / "x.txt").write_bytes(b"x")
        before = _snapshot(work)
        seed = mock.Mock()
        with self.assertRaises(SystemExit):
            self._run_direct(work, seed=seed)
        self.assertEqual(_snapshot(work), before)
        seed.assert_not_called()

    @unittest.skipUnless(hasattr(os, "symlink"), "links are not available on this platform")
    def test_a_link_inside_the_folder_refuses_the_run_and_its_target_is_untouched(self):
        target = self.dir / "target"
        target.mkdir()
        (target / "keep.txt").write_bytes(b"keep")
        work = self.dir / "work"
        work.mkdir()
        try:
            os.symlink(target, work / "link", target_is_directory=True)
        except (OSError, NotImplementedError):
            self.skipTest("this account cannot create links")
        before = _snapshot(work)
        seed = mock.Mock()
        with self.assertRaises(SystemExit):
            self._run_direct(work, seed=seed)
        self.assertEqual(_snapshot(work), before)
        self.assertEqual(sorted(p.name for p in target.iterdir()), ["keep.txt"])
        seed.assert_not_called()

    def test_the_launcher_files_are_accepted_only_with_the_launcher_flag(self):
        work = self.dir / "work"
        work.mkdir()
        for name in harness.LAUNCHER_FILES:
            (work / name).write_bytes(f"launcher {name}\n".encode())
        before = _snapshot(work)
        seed = mock.Mock()
        with self.assertRaises(SystemExit):
            self._run_direct(work, seed=seed)           # without the flag, a direct run gets no allowance
        self.assertEqual(_snapshot(work), before)
        seed.assert_not_called()

        self._run_direct(work, "--launcher-owned", seed=seed)
        after = _snapshot(work)
        for name, value in before.items():
            self.assertEqual(after[name], value, f"{name} must keep its bytes")
        self.assertEqual(set(after) - set(before), {"harness.sqlite"})
        seed.assert_called_once()

    def test_an_unrelated_file_beside_the_launcher_files_refuses_the_run(self):
        work = self.dir / "work"
        work.mkdir()
        (work / "harness.log").write_bytes(b"launcher\n")
        (work / "old-run.txt").write_bytes(b"not the launcher's")
        before = _snapshot(work)
        seed = mock.Mock()
        with self.assertRaises(SystemExit):
            self._run_direct(work, "--launcher-owned", seed=seed)
        self.assertEqual(_snapshot(work), before)
        seed.assert_not_called()

    def test_a_folder_that_appears_after_the_check_is_refused_and_left_alone(self):
        work = self.dir / "race"
        work.mkdir()
        (work / "other-run.txt").write_bytes(b"another run")
        before = _snapshot(work)
        with self.assertRaises(SystemExit) as cm:
            harness.claim_workdir(work, existed=False)
        self.assertIn("created by another process", str(cm.exception))
        self.assertEqual(_snapshot(work), before)

    def test_a_windows_reparse_point_counts_as_a_link_even_when_it_is_not_a_symlink(self):
        fake = mock.Mock(st_mode=stat.S_IFDIR | 0o755, st_file_attributes=0x400)
        with mock.patch.object(harness.os, "lstat", return_value=fake):
            self.assertTrue(harness._is_link_like(pathlib.Path("junction")))
        self.assertFalse(harness._is_link_like(self.dir))


class EntrypointsInChildProcess(_Base):
    def test_the_direct_entrypoint_refuses_an_unrelated_file_and_starts_nothing(self):
        work = self.dir / "work"
        work.mkdir()
        (work / "notes.txt").write_bytes(b"keep me")
        before = _snapshot(work)
        proc, calls = self._run_child("direct", DIRECT_ENTRY, "--workdir", str(work), "--sdk-path", str(self.sdk))
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("already exists and is not empty", proc.stderr)
        self.assertEqual(_snapshot(work), before)
        self.assertFalse(calls.exists(), "the app and the server must not be reached")

    def test_the_direct_entrypoint_seeds_a_fresh_run_once_with_the_launcher_files_kept(self):
        work = self.dir / "run"
        work.mkdir()
        for name in harness.LAUNCHER_FILES:
            (work / name).write_bytes(f"launcher {name}\n".encode())
        before = _snapshot(work)
        proc, calls = self._run_child("direct", DIRECT_ENTRY, "--workdir", str(work), "--sdk-path", str(self.sdk),
                                      "--launcher-owned")
        self.assertEqual(proc.returncode, 0, proc.stderr[-2000:])
        after = _snapshot(work)
        for name, value in before.items():
            self.assertEqual(after[name], value, f"{name} must keep its bytes")
        self.assertEqual(set(after) - set(before), {"harness.sqlite"})
        con = sqlite3.connect(work / "harness.sqlite")
        try:
            members = con.execute("select count(*) from users").fetchone()[0]
        finally:
            con.close()
        self.assertGreaterEqual(members, 2, "the real seed writes the synthetic members")
        self.assertEqual(calls.read_text(encoding="utf-8").split(), ["build_app", "uvicorn.run"])

    def test_the_journey_wrapper_refuses_an_unrelated_file_before_any_write(self):
        work = self.dir / "work"
        work.mkdir()
        (work / "notes.txt").write_bytes(b"keep me")
        before = _snapshot(work)
        proc, calls = self._run_child("journey", JOURNEY_ENTRY, "--workdir", str(work), "--sdk-path", str(self.sdk))
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("already exists and is not empty", proc.stderr)
        self.assertEqual(_snapshot(work), before)
        self.assertFalse(calls.exists())

    def test_the_journey_wrapper_refuses_an_existing_call_log_and_keeps_its_bytes(self):
        work = self.dir / "work"
        work.mkdir()
        log = work / "journey-ai-calls.jsonl"
        log.write_bytes(b'{"prior": true}\n')
        proc, calls = self._run_child("journey", JOURNEY_ENTRY, "--workdir", str(work), "--sdk-path", str(self.sdk))
        self.assertNotEqual(proc.returncode, 0)
        self.assertEqual(log.read_bytes(), b'{"prior": true}\n')
        self.assertFalse((work / "harness.sqlite").exists())
        self.assertFalse(calls.exists())

    def test_the_journey_wrapper_refuses_a_leftover_sqlite_sidecar_before_any_write(self):
        for suffix in ("-journal", "-wal", "-shm"):
            with self.subTest(sidecar=suffix):
                work = self.dir / f"journey{suffix}"
                work.mkdir()
                (work / ("harness.sqlite" + suffix)).write_bytes(b"hot journal bytes")
                before = _snapshot(work)
                proc, calls = self._run_child("journey", JOURNEY_ENTRY, "--workdir", str(work), "--sdk-path", str(self.sdk))
                self.assertNotEqual(proc.returncode, 0)
                self.assertEqual(_snapshot(work), before)
                self.assertFalse((work / "journey-ai-calls.jsonl").exists())
                self.assertFalse(calls.exists())

    def test_the_journey_wrapper_fresh_run_seeds_once_and_creates_an_empty_call_log(self):
        work = self.dir / "fresh"
        proc, calls = self._run_child("journey", JOURNEY_ENTRY, "--workdir", str(work), "--sdk-path", str(self.sdk))
        self.assertEqual(proc.returncode, 0, proc.stderr[-2000:])
        self.assertEqual(sorted(p.name for p in work.iterdir()), ["harness.sqlite", "journey-ai-calls.jsonl"])
        self.assertEqual((work / "journey-ai-calls.jsonl").read_bytes(), b"")
        con = sqlite3.connect(work / "harness.sqlite")
        try:
            members = con.execute("select count(*) from users").fetchone()[0]
        finally:
            con.close()
        self.assertGreaterEqual(members, 3, "two synthetic members plus the fictional journey member")
        self.assertEqual(calls.read_text(encoding="utf-8").split(), ["build_app", "uvicorn.run"])


class LauncherAlignment(unittest.TestCase):
    def _start_harness_body(self):
        ps1 = LAUNCHER.read_text(encoding="utf-8")
        return ps1[ps1.index("function Start-Harness"):ps1.index("function Show-Status")]

    def test_the_launcher_passes_the_flag_the_harness_declares(self):
        src = DIRECT_ENTRY.read_text(encoding="utf-8")
        self.assertIn('"--launcher-owned"', src)
        self.assertIn("--launcher-owned", self._start_harness_body())

    def test_the_files_the_launcher_writes_are_exactly_the_files_the_harness_accepts(self):
        body = self._start_harness_body()
        ps1 = LAUNCHER.read_text(encoding="utf-8")
        # harness.log and harness.err.log are literal redirections; harness.pid is the $PidFile the launcher writes after the start.
        self.assertIn("'harness.log'", body)
        self.assertIn("'harness.err.log'", body)
        self.assertIn("$PidFile", body)
        self.assertIn("Join-Path $WorkDir 'harness.pid'", ps1)
        self.assertEqual(sorted(harness.LAUNCHER_FILES), ["harness.err.log", "harness.log", "harness.pid"])

    def test_the_launcher_checks_the_folder_before_it_starts_the_harness(self):
        body = self._start_harness_body()
        self.assertLess(body.index("Get-ChildItem"), body.index("Start-Process"))
        self.assertLess(body.index("already exists and is not empty"), body.index("Start-Process"))


if __name__ == "__main__":
    unittest.main()
