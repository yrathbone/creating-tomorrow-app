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


if __name__ == "__main__":
    unittest.main()
