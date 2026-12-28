"""The local harness serves the approved Cognito SDK copy from loopback only, and fails closed (#508). Offline.

No network is used. The routes are tested over an in-process client. The pinned fingerprint is checked against the real
frontend/career/login.html. A harmless stand-in file, whose hash is swapped into a copy of that page, runs the route tests.
The real SDK is never stored in the repository.
"""
import base64
import hashlib
import os
import pathlib
import re
import sys
import tempfile
import unittest
from unittest import mock

HARNESS = pathlib.Path(__file__).resolve().parent / "harness"
sys.path.insert(0, str(HARNESS))

import local_signed_in as harness  # noqa: E402
from starlette.applications import Starlette  # noqa: E402
from starlette.testclient import TestClient  # noqa: E402

REPO = pathlib.Path(__file__).resolve().parents[2]
LOGIN_REAL = (REPO / "frontend" / "career" / "login.html").read_text(encoding="utf-8")
PINNED_URL = "https://cdn.jsdelivr.net/npm/amazon-cognito-identity-js@6.3.20/dist/amazon-cognito-identity.min.js"
PINNED_SHA384 = "sha384-SVW/JUAWuaFjpcvT65qqpCfy5aD/6+mTPt046MJYXaNbaI70H1WE4fvhVc0iKOvi"
FAKE_SDK = b"/* offline test stand-in: not the Cognito SDK */\nvar AmazonCognitoIdentity = {};\n"
FAKE_SHA384 = "sha384-" + base64.b64encode(hashlib.sha384(FAKE_SDK).digest()).decode("ascii")
# The real page with only its pinned hash replaced by the stand-in's hash. The real tag matching is exercised offline.
FIXTURE_LOGIN = LOGIN_REAL.replace(PINNED_SHA384, FAKE_SHA384)
SCRIPT_TAG = re.compile(r'<script src="[^"]*amazon-cognito[^"]*"[^>]*></script>')


class PinnedFingerprint(unittest.TestCase):
    def test_login_page_pins_exactly_one_sdk_tag_at_the_expected_version(self):
        url, sha = harness.read_pinned_sdk(LOGIN_REAL)
        self.assertEqual(url, PINNED_URL)
        self.assertEqual(sha, PINNED_SHA384)

    def test_a_missing_tag_fails_closed(self):
        with self.assertRaises(harness.SdkError):
            harness.read_pinned_sdk("<!doctype html><title>no tag</title>")

    def test_a_duplicate_tag_fails_closed(self):
        tag = SCRIPT_TAG.search(LOGIN_REAL).group(0)
        with self.assertRaises(harness.SdkError):
            harness.read_pinned_sdk(LOGIN_REAL + tag)


class LocalCopy(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = pathlib.Path(self._tmp.name)
        self.path = self.dir / "amazon-cognito-identity.min.js"
        self.path.write_bytes(FAKE_SDK)

    def tearDown(self):
        self._tmp.cleanup()

    def test_a_matching_copy_is_loaded_unchanged(self):
        self.assertEqual(harness.load_local_sdk(str(self.path), FAKE_SHA384), FAKE_SDK)

    def test_a_copy_with_one_changed_byte_is_refused(self):
        self.path.write_bytes(FAKE_SDK[:-2] + b"X\n")
        with self.assertRaisesRegex(harness.SdkError, "does not match"):
            harness.load_local_sdk(str(self.path), FAKE_SHA384)

    def test_a_missing_file_is_refused(self):
        with self.assertRaisesRegex(harness.SdkError, "not found"):
            harness.load_local_sdk(str(self.dir / "absent.js"), FAKE_SHA384)

    def test_an_empty_path_is_refused(self):
        with self.assertRaisesRegex(harness.SdkError, "not found"):
            harness.load_local_sdk("", FAKE_SHA384)

    def test_a_directory_is_refused(self):
        with self.assertRaisesRegex(harness.SdkError, "not found"):
            harness.load_local_sdk(str(self.dir), FAKE_SHA384)

    def test_a_copy_checked_against_the_real_pin_is_refused_when_it_is_the_stand_in(self):
        with self.assertRaisesRegex(harness.SdkError, "does not match"):
            harness.load_local_sdk(str(self.path), PINNED_SHA384)


class ServedPage(unittest.TestCase):
    def test_the_served_page_loads_the_sdk_only_from_loopback_with_the_same_hash(self):
        served = harness.serve_login_html(FIXTURE_LOGIN)
        self.assertIn(harness.SDK_LOCAL_PATH, served)
        self.assertIn(f'integrity="{FAKE_SHA384}"', served)
        self.assertNotIn("cdn.jsdelivr.net", served)
        self.assertEqual(len(SCRIPT_TAG.findall(served)), 1)

    def test_only_the_sdk_tag_changes_in_the_served_page(self):
        served = harness.serve_login_html(FIXTURE_LOGIN)
        self.assertEqual(SCRIPT_TAG.sub("", served), SCRIPT_TAG.sub("", FIXTURE_LOGIN))

    def test_the_production_page_on_disk_is_not_changed_by_the_harness(self):
        self.assertIn(PINNED_URL, LOGIN_REAL)
        src = (HARNESS / "local_signed_in.py").read_text(encoding="utf-8")
        self.assertNotIn("write_text", src)
        self.assertNotIn("write_bytes", src)


class LoopbackBoundary(unittest.TestCase):
    def test_only_loopback_addresses_and_names_are_accepted(self):
        cases = [
            ("127.0.0.1", "127.0.0.1:8765", True),
            ("127.0.0.1", "localhost:8765", True),
            ("::1", "localhost:8765", True),
            ("::1", "[::1]:8765", False),          # IPv6 Host header is not used by the harness; refused
            ("10.0.0.5", "127.0.0.1:8765", False),  # a remote connecting address
            ("127.0.0.1", "attacker.example:8765", False),  # DNS rebinding: loopback address, foreign Host
            ("127.0.0.1", "127.0.0.1.evil.example", False),
            ("127.0.0.1", "", False),
        ]
        for client, host, expected in cases:
            with self.subTest(client=client, host=host):
                self.assertIs(harness.is_loopback(client, host), expected)


class RoutesOverHttp(unittest.TestCase):
    def setUp(self):
        app = Starlette(routes=harness.sdk_routes(FIXTURE_LOGIN, FAKE_SDK))
        self.local = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 50000))

    def test_the_sign_in_page_points_at_the_loopback_copy_and_is_not_cached(self):
        r = self.local.get(harness.LOGIN_PATH)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.headers.get("cache-control"), "no-store")
        self.assertIn(harness.SDK_LOCAL_PATH, r.text)
        self.assertNotIn("cdn.jsdelivr.net", r.text)

    def test_the_sdk_copy_is_served_byte_for_byte_and_satisfies_the_page_integrity_value(self):
        page = self.local.get(harness.LOGIN_PATH).text
        integrity = re.search(r'integrity="(sha384-[^"]+)"', page).group(1)
        r = self.local.get(harness.SDK_LOCAL_PATH)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.content, FAKE_SDK)
        self.assertEqual("sha384-" + base64.b64encode(hashlib.sha384(r.content).digest()).decode("ascii"), integrity)

    def test_a_remote_client_gets_nothing(self):
        remote = TestClient(Starlette(routes=harness.sdk_routes(FIXTURE_LOGIN, FAKE_SDK)),
                            base_url="http://127.0.0.1:8765", client=("192.0.2.10", 5555))
        for path in (harness.LOGIN_PATH, harness.SDK_LOCAL_PATH):
            with self.subTest(path=path):
                r = remote.get(path)
                self.assertEqual(r.status_code, 403)
                self.assertNotIn(FAKE_SDK, r.content)

    def test_a_rebinding_host_gets_nothing_even_from_loopback(self):
        rebind = TestClient(Starlette(routes=harness.sdk_routes(FIXTURE_LOGIN, FAKE_SDK)),
                            base_url="http://attacker.example:8765", client=("127.0.0.1", 5000))
        for path in (harness.LOGIN_PATH, harness.SDK_LOCAL_PATH):
            with self.subTest(path=path):
                r = rebind.get(path)
                self.assertEqual(r.status_code, 403)
                self.assertNotIn(FAKE_SDK, r.content)


class StartupRefusals(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = pathlib.Path(self._tmp.name)
        self.work = self.dir / "work"

    def tearDown(self):
        self._tmp.cleanup()

    def _run(self, *extra):
        argv = ["local_signed_in.py", "--workdir", str(self.work), *extra]
        with mock.patch.dict(os.environ, {"CT_LOCAL_HARNESS": "1"}, clear=True), mock.patch.object(sys, "argv", argv):
            harness.main_cli()

    def test_refused_without_an_sdk_argument(self):
        with self.assertRaises(SystemExit) as cm:
            self._run()
        self.assertNotEqual(cm.exception.code, 0)
        self.assertFalse((self.work / "harness.sqlite").exists())

    def test_refused_with_a_different_file_and_the_database_is_not_touched(self):
        bad = self.dir / "other.js"
        bad.write_bytes(b"not the pinned copy")
        with self.assertRaises(SystemExit) as cm:
            self._run("--sdk-path", str(bad))
        self.assertIn("does not match the pinned fingerprint", str(cm.exception))
        self.assertFalse((self.work / "harness.sqlite").exists())

    def test_refused_with_a_missing_file_and_the_database_is_not_touched(self):
        with self.assertRaises(SystemExit) as cm:
            self._run("--sdk-path", str(self.dir / "missing.js"))
        self.assertIn("not found", str(cm.exception))
        self.assertFalse((self.work / "harness.sqlite").exists())


class LauncherIsWired(unittest.TestCase):
    def test_start_checks_the_sdk_before_starting_and_passes_it_to_the_harness(self):
        ps1 = (REPO / "scripts" / "local-acceptance" / "Invoke-LocalAcceptance.ps1").read_text(encoding="utf-8")
        body = ps1[ps1.index("function Start-Harness"):ps1.index("function Show-Status")]
        self.assertIn("if (-not $SdkPath)", body)
        self.assertLess(body.index("Test-Sdk"), body.index("Start-Process"))
        self.assertIn('--sdk-path "{3}"', body)


class ScratchNeverDestroyed(unittest.TestCase):
    """#600: a run refuses an existing owned file or folder before any write, and never deletes or overwrites one. Offline: the SDK
    check, the served page check, the database seed, the app and the server are stood in for, so the real preflight order runs."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = pathlib.Path(self._tmp.name)
        self.sdk = self.dir / "sdk.js"
        self.sdk.write_bytes(b"stand-in")

    def tearDown(self):
        self._tmp.cleanup()

    def _run(self, work, seed):
        argv = ["local_signed_in.py", "--workdir", str(work), "--sdk-path", str(self.sdk)]
        with mock.patch.dict(os.environ, {"CT_LOCAL_HARNESS": "1"}, clear=True), mock.patch.object(sys, "argv", argv), \
                mock.patch.object(harness, "read_pinned_sdk", return_value=("", "sha384-stand-in")), \
                mock.patch.object(harness, "load_local_sdk", return_value=b"stand-in"), \
                mock.patch.object(harness, "served_auth_js", return_value=""), \
                mock.patch.object(harness, "seed", seed), \
                mock.patch.object(harness, "build_app", return_value=object()), \
                mock.patch.dict(sys.modules, {"uvicorn": mock.Mock()}):
            harness.main_cli()

    def test_an_existing_database_is_refused_before_any_write_and_its_bytes_are_kept(self):
        work = self.dir / "work"
        work.mkdir()
        db = work / "harness.sqlite"
        db.write_bytes(b"prior run data")
        seed = mock.Mock()
        with self.assertRaises(SystemExit) as cm:
            self._run(work, seed)
        self.assertIn("already exists", str(cm.exception))
        self.assertEqual(db.read_bytes(), b"prior run data")
        seed.assert_not_called()

    def test_an_existing_journey_log_is_refused_before_the_database_is_created(self):
        work = self.dir / "work"
        work.mkdir()
        log = work / "journey-ai-calls.jsonl"
        log.write_bytes(b'{"prior": true}\n')
        seed = mock.Mock()
        with mock.patch.object(harness, "OWNED_FILES", ("harness.sqlite", "journey-ai-calls.jsonl")):
            with self.assertRaises(SystemExit):
                self._run(work, seed)
        self.assertEqual(log.read_bytes(), b'{"prior": true}\n')
        self.assertFalse((work / "harness.sqlite").exists())
        seed.assert_not_called()

    def test_a_work_folder_that_is_a_file_is_refused_and_the_file_is_kept(self):
        work = self.dir / "work"
        work.write_bytes(b"not a folder")
        seed = mock.Mock()
        with self.assertRaises(SystemExit) as cm:
            self._run(work, seed)
        self.assertIn("is not a folder", str(cm.exception))
        self.assertEqual(work.read_bytes(), b"not a folder")
        seed.assert_not_called()

    @unittest.skipUnless(hasattr(os, "symlink"), "links are not available on this platform")
    def test_a_work_folder_that_is_a_link_is_refused_and_the_target_is_untouched(self):
        target = self.dir / "target"
        target.mkdir()
        (target / "keep.txt").write_bytes(b"keep")
        link = self.dir / "link"
        try:
            os.symlink(target, link, target_is_directory=True)
        except (OSError, NotImplementedError):
            self.skipTest("this account cannot create links")
        seed = mock.Mock()
        with self.assertRaises(SystemExit) as cm:
            self._run(link, seed)
        self.assertIn("is a link", str(cm.exception))
        self.assertEqual(sorted(p.name for p in target.iterdir()), ["keep.txt"])
        seed.assert_not_called()

    def test_a_fresh_folder_gets_one_new_database_file_and_is_seeded_once(self):
        work = self.dir / "fresh"
        seed = mock.Mock()
        self._run(work, seed)
        self.assertTrue((work / "harness.sqlite").is_file())
        seed.assert_called_once()
        self.assertEqual(seed.call_args[0][0], work / "harness.sqlite")

    def test_create_new_file_never_truncates_an_existing_file(self):
        path = self.dir / "existing.bin"
        path.write_bytes(b"do not truncate")
        with self.assertRaises(SystemExit):
            harness.create_new_file(path)
        self.assertEqual(path.read_bytes(), b"do not truncate")

    def test_the_harness_and_journey_sources_contain_no_delete_of_a_run_file(self):
        harness_src = (HARNESS / "local_signed_in.py").read_text(encoding="utf-8")
        journey_src = (REPO / "scripts" / "local-acceptance" / "journey_harness.py").read_text(encoding="utf-8")
        for src in (harness_src, journey_src):
            self.assertNotIn(".unlink(", src)
            self.assertNotIn("os.remove(", src)
            self.assertNotIn("rmtree", src)
        self.assertNotIn("os.remove(LOG_PATH)", journey_src)


class LauncherRefusesNonEmptyFolder(unittest.TestCase):
    def test_start_refuses_an_existing_non_empty_folder_before_it_writes_anything(self):
        ps1 = (REPO / "scripts" / "local-acceptance" / "Invoke-LocalAcceptance.ps1").read_text(encoding="utf-8")
        body = ps1[ps1.index("function Start-Harness"):ps1.index("function Show-Status")]
        self.assertIn("already exists and is not empty", body)
        self.assertIn("$existing.Count -gt 0", body, "the refusal is tied to the folder having entries")
        self.assertLess(body.index("already exists and is not empty"), body.index("New-Item"))
        self.assertLess(body.index("already exists and is not empty"), body.index("Start-Process"))
        self.assertLess(body.index("Get-ChildItem"), body.index("New-Item"))
        self.assertNotIn("-Recurse", ps1, "the launcher never deletes a folder tree")
        self.assertNotIn("Remove-Item -LiteralPath $WorkDir", ps1)


class ServedAuthJs(unittest.TestCase):
    """The harness serves its own pool, client and loopback origins. Nothing else changes, and the file on disk is not changed (#599)."""

    AUTH = pathlib.Path(__file__).resolve().parents[2] / "frontend" / "career" / "js" / "auth.js"
    LOOPBACK_TAIL = ', "http://127.0.0.1:8765", "http://localhost:8765"]'

    def setUp(self):
        self.text = self.AUTH.read_text(encoding="utf-8")

    def test_the_served_copy_adds_only_this_harness_loopback_origins_and_its_pool(self):
        served = harness.served_auth_js(self.text, 8765)
        self.assertIn('"https://creatingtomorrow.net"' + self.LOOPBACK_TAIL, served)
        self.assertIn(f'userPoolId: "{harness.POOL}"', served)
        self.assertNotIn(harness.PROD_POOL, served)
        self.assertNotIn(harness.PROD_CLIENT, served)
        undone = served.replace(self.LOOPBACK_TAIL, "]").replace(harness.POOL, harness.PROD_POOL).replace(harness.CLIENT, harness.PROD_CLIENT)
        self.assertEqual(undone, self.text)

    def test_the_loopback_origins_follow_the_port_the_harness_is_started_on(self):
        served = harness.served_auth_js(self.text, 9123)
        self.assertIn('"http://127.0.0.1:9123", "http://localhost:9123"]', served)
        self.assertNotIn(":8765", served)

    def test_a_changed_origin_table_is_refused_rather_than_served(self):
        changed = self.text.replace('"https://creatingtomorrow.net"]', '"https://www.example.invalid"]')
        with self.assertRaises(RuntimeError):
            harness.served_auth_js(changed, 8765)

    def test_a_second_copy_of_a_production_identifier_is_refused(self):
        with self.assertRaises(RuntimeError):
            harness.served_auth_js(self.text + '\nconst copy = "us-east-2_uLhNvjpep";\n', 8765)

    def test_serving_the_file_does_not_change_it_on_disk(self):
        before = self.AUTH.read_bytes()
        harness.served_auth_js(self.text, 8765)
        self.assertEqual(self.AUTH.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
