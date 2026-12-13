"""Q1 (review only): optional edge secret before CF-Connecting-IP is trusted as the rate-limit key.
Off by default: with CT_EDGE_SECRET unset, behaviour is identical to main.
Synthetic in-process requests only; nothing is sent to Cloudflare, Render or any live host."""
import io
import os
import re
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

import abuse_guard
import main
from abuse_guard import UNVERIFIED_EDGE_KEY, client_key

FAKE_A = {"cf-ray": "x", "cf-connecting-ip": "203.0.113.7"}
FAKE_B = {"cf-ray": "x", "cf-connecting-ip": "203.0.113.8"}


class EdgeSecretOnTheVisitorKey(unittest.TestCase):
    def test_without_a_secret_configured_behaviour_is_unchanged(self):
        with mock.patch.dict(os.environ, {"CT_EDGE_SECRET": ""}):
            self.assertEqual(client_key(FAKE_A, ("10.0.0.1", 1)), "203.0.113.7")
            self.assertEqual(client_key(FAKE_B, ("10.0.0.1", 1)), "203.0.113.8")
            self.assertEqual(client_key({}, ("10.0.0.1", 1)), "10.0.0.1")

    def test_shadow_mode_keeps_the_old_key_for_unverified_requests(self):
        with mock.patch.dict(os.environ, {"CT_EDGE_SECRET": "s3cret-synthetic", "CT_EDGE_MODE": "shadow"}):
            self.assertEqual(client_key(FAKE_A, None), "203.0.113.7")

    def test_strict_mode_puts_every_forged_address_in_one_bucket(self):
        with mock.patch.dict(os.environ, {"CT_EDGE_SECRET": "s3cret-synthetic", "CT_EDGE_MODE": "strict"}):
            self.assertEqual(client_key(FAKE_A, None), UNVERIFIED_EDGE_KEY)
            self.assertEqual(client_key(FAKE_B, None), UNVERIFIED_EDGE_KEY)
            self.assertEqual(client_key({**FAKE_A, "x-ct-edge": "wrong"}, None), UNVERIFIED_EDGE_KEY)

    def test_strict_mode_trusts_the_address_when_the_edge_secret_matches(self):
        with mock.patch.dict(os.environ, {"CT_EDGE_SECRET": "s3cret-synthetic", "CT_EDGE_MODE": "strict"}):
            self.assertEqual(client_key({**FAKE_A, "x-ct-edge": "s3cret-synthetic"}, None), "203.0.113.7")
            self.assertEqual(client_key({**FAKE_B, "x-ct-edge": "s3cret-synthetic"}, None), "203.0.113.8")


class ForgedHeadersThroughTheMiddleware(unittest.TestCase):
    """Crafted CF headers against the in-process app: legacy multiplies the allowance, strict does not."""

    def setUp(self):
        abuse_guard.reset()
        self.client = TestClient(main.app)

    def statuses(self, env):
        with mock.patch.dict(os.environ, {"RATE_LIMIT_PUBLIC_IP": "2/60", "RATE_LIMIT_PUBLIC_GLOBAL": "1000/60", **env}):
            abuse_guard.reset()
            return [self.client.post("/api/analyze", headers={"cf-ray": "x", "cf-connecting-ip": f"203.0.113.{i}"}).status_code
                    for i in range(1, 7)]

    def test_default_lets_rotating_forged_addresses_through(self):
        self.assertNotIn(429, self.statuses({"CT_EDGE_SECRET": ""}))

    def test_strict_limits_rotating_forged_addresses_as_one_visitor(self):
        got = self.statuses({"CT_EDGE_SECRET": "s3cret-synthetic", "CT_EDGE_MODE": "strict"})
        self.assertEqual(got[2:], [429] * 4)

    def test_health_and_pages_are_not_rate_limited_in_strict_mode(self):
        with mock.patch.dict(os.environ, {"CT_EDGE_SECRET": "s3cret-synthetic", "CT_EDGE_MODE": "strict"}):
            for _ in range(5):
                self.assertEqual(self.client.get("/api/health").status_code, 200)


class NonAsciiEdgeHeader(unittest.TestCase):
    """A non-ASCII X-CT-Edge value must be a plain mismatch, never an uncaught TypeError (hmac.compare_digest rejects non-ASCII str)."""

    # Headers reach the middleware decoded as latin-1, so a UTF-8 "é" arrives here as two non-ASCII characters.
    NON_ASCII = "\u00c3\u00a9"

    def test_shadow_mode_treats_non_ascii_as_unverified_without_raising(self):
        with mock.patch.dict(os.environ, {"CT_EDGE_SECRET": "s3cret-synthetic", "CT_EDGE_MODE": "shadow"}):
            self.assertEqual(client_key({**FAKE_A, "x-ct-edge": self.NON_ASCII}, None), "203.0.113.7")

    def test_strict_mode_puts_non_ascii_in_the_unverified_bucket(self):
        with mock.patch.dict(os.environ, {"CT_EDGE_SECRET": "s3cret-synthetic", "CT_EDGE_MODE": "strict"}):
            self.assertEqual(client_key({**FAKE_A, "x-ct-edge": self.NON_ASCII}, None), UNVERIFIED_EDGE_KEY)

    def test_unset_secret_ignores_the_header_entirely(self):
        with mock.patch.dict(os.environ, {"CT_EDGE_SECRET": ""}):
            self.assertEqual(client_key({**FAKE_A, "x-ct-edge": self.NON_ASCII}, None), "203.0.113.7")


class PrintableAsciiSecretIsRequired(unittest.TestCase):
    """The secret is compared as ASCII bytes. A configured value that is not printable ASCII is refused, never matched."""

    NON_ASCII = "Ã©"

    def setUp(self):
        abuse_guard._invalid_secret_reported = False

    def test_non_ascii_secret_never_matches_in_strict_mode(self):
        # UTF-8 and Latin-1 spellings of the same text used to disagree; now neither can match.
        for secret in ("s3cr\u00e9t-synthetic", "s3cr\u00c3\u00a9t-synthetic"):
            with self.subTest(secret=secret), mock.patch.dict(os.environ, {"CT_EDGE_SECRET": secret, "CT_EDGE_MODE": "strict"}):
                for header in (secret, "s3cret-synthetic", self.NON_ASCII):
                    self.assertEqual(client_key({**FAKE_A, "x-ct-edge": header}, None), UNVERIFIED_EDGE_KEY)

    def test_secret_with_space_or_control_character_is_refused(self):
        for secret in ("s3cret synthetic", "s3cret\nsynthetic", "\tsynthetic"):
            with self.subTest(secret=secret), mock.patch.dict(os.environ, {"CT_EDGE_SECRET": secret, "CT_EDGE_MODE": "strict"}):
                self.assertEqual(client_key({**FAKE_A, "x-ct-edge": secret}, None), UNVERIFIED_EDGE_KEY)

    def test_invalid_secret_in_shadow_mode_keeps_the_old_key(self):
        with mock.patch.dict(os.environ, {"CT_EDGE_SECRET": "s3cr\u00e9t-synthetic", "CT_EDGE_MODE": "shadow"}):
            self.assertEqual(client_key({**FAKE_A, "x-ct-edge": "s3cr\u00e9t-synthetic"}, None), "203.0.113.7")

    def test_invalid_secret_is_reported_once_without_the_value(self):
        secret = "s3cr\u00e9t-synthetic"
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"CT_EDGE_SECRET": secret, "CT_EDGE_MODE": "shadow"}), redirect_stdout(out):
            client_key(FAKE_A, None)
            client_key(FAKE_B, None)
        reports = [line for line in out.getvalue().splitlines() if "CT_EDGE_SECRET" in line]
        self.assertEqual(len(reports), 1)
        self.assertNotIn("s3cr", out.getvalue())
        self.assertNotIn("synthetic", out.getvalue())

    def test_valid_printable_ascii_secret_with_punctuation_matches(self):
        secret = "Zq!9~ab#$%&'()*+,-./:;<=>?@[]^_`{|}"
        with mock.patch.dict(os.environ, {"CT_EDGE_SECRET": secret, "CT_EDGE_MODE": "strict"}):
            self.assertEqual(client_key({**FAKE_A, "x-ct-edge": secret}, None), "203.0.113.7")
            self.assertEqual(client_key({**FAKE_A, "x-ct-edge": secret + "x"}, None), UNVERIFIED_EDGE_KEY)


class ValidSecretThroughTheMiddleware(unittest.TestCase):
    """Positive path end to end: a matching ASCII header is verified by the middleware and gets its own limiter bucket."""

    def setUp(self):
        abuse_guard.reset()
        self.client = TestClient(main.app)

    def test_matching_secret_gives_each_address_its_own_bucket(self):
        env = {"RATE_LIMIT_PUBLIC_IP": "2/60", "RATE_LIMIT_PUBLIC_GLOBAL": "1000/60",
               "CT_EDGE_SECRET": "s3cret-synthetic", "CT_EDGE_MODE": "strict"}
        with mock.patch.dict(os.environ, env):
            abuse_guard.reset()
            got = [self.client.post("/api/analyze", headers={"cf-ray": "x", "cf-connecting-ip": f"203.0.113.{i}",
                                                             "x-ct-edge": "s3cret-synthetic"}).status_code
                   for i in range(1, 7)]
        self.assertNotIn(429, got)

    def test_matching_secret_still_limits_one_real_address(self):
        env = {"RATE_LIMIT_PUBLIC_IP": "2/60", "RATE_LIMIT_PUBLIC_GLOBAL": "1000/60",
               "CT_EDGE_SECRET": "s3cret-synthetic", "CT_EDGE_MODE": "strict"}
        with mock.patch.dict(os.environ, env):
            abuse_guard.reset()
            got = [self.client.post("/api/analyze", headers={"cf-ray": "x", "cf-connecting-ip": "203.0.113.50",
                                                             "x-ct-edge": "s3cret-synthetic"}).status_code
                   for i in range(4)]
        self.assertEqual(got[2:], [429] * 2)

    def test_invalid_configured_secret_does_not_crash_the_middleware(self):
        env = {"RATE_LIMIT_PUBLIC_IP": "2/60", "RATE_LIMIT_PUBLIC_GLOBAL": "1000/60",
               "CT_EDGE_SECRET": "s3cr\u00e9t-synthetic", "CT_EDGE_MODE": "strict"}
        with mock.patch.dict(os.environ, env):
            abuse_guard.reset()
            got = [self.client.post("/api/analyze", headers={"cf-ray": "x", "cf-connecting-ip": f"203.0.113.{i}",
                                                             "x-ct-edge": b"s3cr\xc3\xa9t-synthetic"}).status_code
                   for i in range(1, 7)]
        self.assertNotIn(500, got)
        self.assertEqual(got[2:], [429] * 4)


class NonAsciiEdgeHeaderThroughTheMiddleware(unittest.TestCase):
    def setUp(self):
        abuse_guard.reset()
        self.client = TestClient(main.app)

    def test_non_ascii_edge_header_is_rate_limited_like_a_forged_one_and_does_not_crash(self):
        env = {"RATE_LIMIT_PUBLIC_IP": "2/60", "RATE_LIMIT_PUBLIC_GLOBAL": "1000/60",
               "CT_EDGE_SECRET": "s3cret-synthetic", "CT_EDGE_MODE": "strict"}
        with mock.patch.dict(os.environ, env):
            abuse_guard.reset()
            got = []
            for i in range(1, 7):
                # raw bytes: the header is UTF-8 "é" on the wire. The TestClient raises server exceptions, so a crash fails the test.
                response = self.client.post("/api/analyze",
                                            headers={"cf-ray": "x", "cf-connecting-ip": f"203.0.113.{i}", "x-ct-edge": b"\xc3\xa9"})
                got.append(response.status_code)
            self.assertNotIn(500, got)
            self.assertEqual(got[2:], [429] * 4)


class DiagnosticIsRemoved(unittest.TestCase):
    """The temporary staging-only limiter diagnostic and its hardcoded identifier must not remain in active source."""

    def test_no_diagnostic_function_or_gate_remains(self):
        self.assertFalse(hasattr(abuse_guard, "_log_staging_identity"))

    def test_active_source_has_no_staging_identifier_or_diagnostic_switch(self):
        source = Path(abuse_guard.__file__).read_text(encoding="utf-8")
        self.assertIsNone(re.search(r"srv-[0-9a-z]{10,}", source))
        for needle in ("CT_STAGING_LIMITER_DIAGNOSTIC", "limiter-diagnostic", "rndr-id"):
            self.assertNotIn(needle, source)


class RepeatedUnverifiedRequestsWriteNoPerVisitorLog(unittest.TestCase):
    """Repeated requests without a verified edge header must write no per-request line: no visitor identifier,
    address, header value or secret. Limits are set high so no rate-limit line is printed either."""

    SECRET = "s3cret-synthetic"
    FORGED = "forged-synthetic-value"
    ENV = {"RATE_LIMIT_PUBLIC_IP": "1000/60", "RATE_LIMIT_PUBLIC_GLOBAL": "100000/60"}

    def setUp(self):
        abuse_guard.reset()
        abuse_guard._invalid_secret_reported = False
        self.client = TestClient(main.app)

    def run_requests(self, env, headers_for, count=30):
        out = io.StringIO()
        with mock.patch.dict(os.environ, {**self.ENV, **env}), redirect_stdout(out):
            abuse_guard.reset()
            statuses = [self.client.post("/api/analyze", headers=headers_for(i)).status_code for i in range(1, count + 1)]
        return statuses, out.getvalue()

    def assert_no_identifiers(self, text, forged_value=None):
        self.assertNotIn("without the edge header", text)
        self.assertNotIn("[abuse]", text)
        self.assertNotIn("visitor=", text)
        self.assertNotIn("203.0.113", text)
        self.assertNotIn(self.SECRET, text)
        if forged_value:
            self.assertNotIn(forged_value, text)

    def test_shadow_mode_forged_header_repeated_writes_nothing_per_visitor(self):
        statuses, text = self.run_requests({"CT_EDGE_SECRET": self.SECRET, "CT_EDGE_MODE": "shadow"},
                                           lambda i: {"cf-ray": "x", "cf-connecting-ip": f"203.0.113.{i}", "x-ct-edge": self.FORGED})
        self.assertNotIn(429, statuses)
        self.assertTrue(all(s == 422 for s in statuses), "requests reached the route (422: no file sent)")
        self.assert_no_identifiers(text, self.FORGED)

    def test_strict_mode_forged_header_repeated_writes_nothing_per_visitor(self):
        statuses, text = self.run_requests({"CT_EDGE_SECRET": self.SECRET, "CT_EDGE_MODE": "strict"},
                                           lambda i: {"cf-ray": "x", "cf-connecting-ip": f"203.0.113.{i}", "x-ct-edge": self.FORGED})
        self.assertNotIn(429, statuses)
        self.assert_no_identifiers(text, self.FORGED)

    def test_missing_header_repeated_writes_nothing_per_visitor(self):
        statuses, text = self.run_requests({"CT_EDGE_SECRET": self.SECRET, "CT_EDGE_MODE": "shadow"},
                                           lambda i: {"cf-ray": "x", "cf-connecting-ip": f"203.0.113.{i}"})
        self.assertNotIn(429, statuses)
        self.assert_no_identifiers(text)

    def test_non_ascii_header_repeated_writes_nothing_per_visitor(self):
        statuses, text = self.run_requests({"CT_EDGE_SECRET": self.SECRET, "CT_EDGE_MODE": "strict"},
                                           lambda i: {"cf-ray": "x", "cf-connecting-ip": f"203.0.113.{i}", "x-ct-edge": b"\xc3\xa9"})
        self.assertNotIn(429, statuses)
        self.assert_no_identifiers(text)

    def test_client_key_called_directly_writes_nothing_for_unverified_requests(self):
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"CT_EDGE_SECRET": self.SECRET, "CT_EDGE_MODE": "shadow"}), redirect_stdout(out):
            for i in range(1, 51):
                client_key({"cf-ray": "x", "cf-connecting-ip": f"203.0.113.{i}", "x-ct-edge": self.FORGED}, None)
        self.assertEqual(out.getvalue(), "")

    def test_configuration_warning_is_still_written_once(self):
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"CT_EDGE_SECRET": "s3crét-synthetic", "CT_EDGE_MODE": "strict"}), redirect_stdout(out):
            for i in range(1, 6):
                client_key({"cf-ray": "x", "cf-connecting-ip": f"203.0.113.{i}"}, None)
        reports = [line for line in out.getvalue().splitlines() if "CT_EDGE_SECRET" in line]
        self.assertEqual(len(reports), 1)
        self.assertNotIn("s3cr", out.getvalue())


class ValidRequestWithMockedDownstream(unittest.TestCase):
    """A valid multipart request reaches the mocked analysis and returns 200 with its result. A missing file is a 422 and never reaches the analysis."""

    ANALYSIS = {"match_level": "strong", "summary": "synthetic result"}
    ENV = {"RATE_LIMIT_PUBLIC_IP": "1000/60", "RATE_LIMIT_PUBLIC_GLOBAL": "100000/60",
           "CT_EDGE_SECRET": "s3cret-synthetic", "CT_EDGE_MODE": "strict"}
    HEADERS = {"cf-ray": "x", "cf-connecting-ip": "203.0.113.9", "x-ct-edge": "s3cret-synthetic"}
    JOB = "Synthetic job posting text that is long enough to pass the minimum length check."

    def setUp(self):
        abuse_guard.reset()
        self.client = TestClient(main.app)

    def test_valid_request_returns_the_mocked_result_with_200(self):
        extract = mock.AsyncMock(return_value="Synthetic resume text")
        with mock.patch.dict(os.environ, self.ENV), \
                mock.patch.object(main, "extract_text_async", new=extract), \
                mock.patch.object(main, "analyze", return_value=self.ANALYSIS) as analyze_mock:
            abuse_guard.reset()
            res = self.client.post("/api/analyze", headers=self.HEADERS,
                                   files={"resume_file": ("resume.txt", b"synthetic", "text/plain")},
                                   data={"job_posting": self.JOB})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), self.ANALYSIS)
        extract.assert_awaited_once()
        analyze_mock.assert_called_once_with("Synthetic resume text", self.JOB)

    def test_missing_file_is_an_invalid_payload_422_and_never_reaches_the_analysis(self):
        with mock.patch.dict(os.environ, self.ENV), mock.patch.object(main, "analyze", return_value=self.ANALYSIS) as analyze_mock:
            abuse_guard.reset()
            res = self.client.post("/api/analyze", headers=self.HEADERS, data={"job_posting": self.JOB})
        self.assertEqual(res.status_code, 422)
        self.assertNotEqual(res.status_code, 200)
        analyze_mock.assert_not_called()

    def test_valid_request_with_an_empty_posting_is_400_not_success(self):
        with mock.patch.dict(os.environ, self.ENV), \
                mock.patch.object(main, "extract_text_async", new=mock.AsyncMock(return_value="Synthetic resume text")), \
                mock.patch.object(main, "analyze", return_value=self.ANALYSIS) as analyze_mock:
            abuse_guard.reset()
            res = self.client.post("/api/analyze", headers=self.HEADERS,
                                   files={"resume_file": ("resume.txt", b"synthetic", "text/plain")},
                                   data={"job_posting": "   "})
        self.assertEqual(res.status_code, 400)
        analyze_mock.assert_not_called()


if __name__ == "__main__":
    unittest.main()
