"""Visitor identifiers must not reach the application log (review branch, assignment #371).

The three abuse-guard log lines that once carried a visitor hash now carry only non-identifying details:
the route, the retry time, and a code word for the bot-check result. These tests use synthetic visitors and
headers only. Everything runs in-process; nothing is sent to Cloudflare, Render, Turnstile or any live host.

They also check that the response statuses, Retry-After values and limiter decisions are unchanged.
"""
import hashlib
import io
import os
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

import abuse_guard
import main
import turnstile

ROUTE = "/api/analyze"
VISITOR_IP = "203.0.113.50"                 # RFC 5737 documentation address: synthetic
VISITOR_IPV6 = "2001:db8:abcd:12::50"       # RFC 3849 documentation prefix: synthetic
RAY = "synthetic-ray-7f3a9c"
FORGED_TOKEN = "synthetic-turnstile-token-do-not-log"
CF = {"CF-Ray": RAY, "CF-Connecting-IP": VISITOR_IP}
BASE_ENV = {
    "RATE_LIMIT_PUBLIC_IP": "1/60",          # the second request from one visitor is refused
    "RATE_LIMIT_PUBLIC_GLOBAL": "100000/60",
    "CT_EDGE_SECRET": "",                     # no edge secret: the key is the CF-Connecting-IP value
    "CT_EDGE_MODE": "",
}


def _identifiers_for(ip: str) -> list[str]:
    """Every form in which the visitor's address could have been recorded: the raw address, the key the limiter
    uses, and the hash prefix and full hash the old log line wrote."""
    key = abuse_guard._ip_key(ip)
    return [
        ip,
        key,
        hashlib.sha256(key.encode()).hexdigest(),
        hashlib.sha256(key.encode()).hexdigest()[:8],
    ]


class AbuseLogPrivacyBase(unittest.TestCase):
    def setUp(self):
        abuse_guard.reset()
        self.client = TestClient(main.app)
        self.out = io.StringIO()
        self.env = mock.patch.dict(os.environ, BASE_ENV)
        self.env.start()

    def tearDown(self):
        self.env.stop()
        abuse_guard.reset()

    def post(self, headers=None):
        with redirect_stdout(self.out):
            return self.client.post(ROUTE, headers=headers or CF)

    def log_lines(self):
        return [line for line in self.out.getvalue().splitlines() if "[abuse]" in line]

    def assert_no_visitor_identifier(self, text=None):
        text = self.out.getvalue() if text is None else text
        for needle in _identifiers_for(VISITOR_IP) + [RAY, FORGED_TOKEN, "visitor=", "CF-Connecting-IP", "cf-connecting-ip"]:
            self.assertNotIn(needle, text, f"a log line carries an identifier: {needle!r}")


class RateLimitLogLine(AbuseLogPrivacyBase):
    def test_the_refusal_is_logged_with_the_route_and_retry_time_but_no_visitor(self):
        with mock.patch.object(turnstile, "enabled", return_value=False):
            first = self.post()
            second = self.post()

        self.assertEqual(first.status_code, 422, "the first request is allowed through to the route")
        self.assertEqual(second.status_code, 429, "the limiter decision is unchanged")
        self.assertIn("Please wait a few minutes", second.json()["detail"])
        self.assertTrue(int(second.headers["retry-after"]) >= 1, "Retry-After is still sent")

        lines = self.log_lines()
        self.assertEqual(len(lines), 1, lines)
        self.assertTrue(lines[0].startswith(f"[abuse] rate limit on {ROUTE} retry_after="), lines[0])
        self.assert_no_visitor_identifier()

    def test_the_refusal_log_has_no_identifier_for_an_ipv6_visitor(self):
        headers = {"CF-Ray": RAY, "CF-Connecting-IP": VISITOR_IPV6}
        with mock.patch.object(turnstile, "enabled", return_value=False):
            self.post(headers)
            second = self.post(headers)
        self.assertEqual(second.status_code, 429)
        text = self.out.getvalue()
        self.assertIn("[abuse] rate limit", text)
        for needle in _identifiers_for(VISITOR_IPV6) + [RAY]:
            self.assertNotIn(needle, text)

    def test_the_visitor_hash_is_no_longer_written_in_any_form(self):
        with mock.patch.object(turnstile, "enabled", return_value=False):
            self.post()
            self.post()
        text = self.out.getvalue()
        self.assertNotIn("visitor", text)
        digest8 = hashlib.sha256(abuse_guard._ip_key(VISITOR_IP).encode()).hexdigest()[:8]
        self.assertNotIn(digest8, text, "the old eight-character visitor hash must not replace the address")


class UnusableBotTokenLogLine(AbuseLogPrivacyBase):
    def setUp(self):
        super().setUp()
        self.enabled = mock.patch.object(turnstile, "enabled", return_value=True)
        self.enabled.start()
        self.addCleanup(self.enabled.stop)

    def test_a_missing_token_is_refused_and_logged_without_the_visitor(self):
        res = self.post()
        self.assertEqual(res.status_code, 403)
        self.assertEqual(res.json()["detail"], turnstile.FAILED_MESSAGE)
        lines = self.log_lines()
        self.assertEqual(lines, [f"[abuse] bot check: no usable token on {ROUTE}"])
        self.assert_no_visitor_identifier()

    def test_an_over_long_token_is_refused_and_logged_without_the_token_or_visitor(self):
        huge = FORGED_TOKEN + "x" * turnstile.MAX_TOKEN_LENGTH
        res = self.post({**CF, turnstile.TOKEN_HEADER: huge})
        self.assertEqual(res.status_code, 403)
        self.assertEqual(self.log_lines(), [f"[abuse] bot check: no usable token on {ROUTE}"])
        self.assertNotIn("xxxxxxxxxx", self.out.getvalue())
        self.assert_no_visitor_identifier()


class FailedBotVerificationLogLine(AbuseLogPrivacyBase):
    def setUp(self):
        super().setUp()
        self.enabled = mock.patch.object(turnstile, "enabled", return_value=True)
        self.enabled.start()
        self.addCleanup(self.enabled.stop)

    def verify_returning(self, result):
        return mock.patch.object(turnstile, "verify_async", new=mock.AsyncMock(return_value=result))

    def test_a_rejected_token_is_refused_and_logged_without_the_token_or_visitor(self):
        with self.verify_returning((False, "invalid")) as verify:
            res = self.post({**CF, turnstile.TOKEN_HEADER: FORGED_TOKEN})
        self.assertEqual(res.status_code, 403)
        self.assertEqual(res.json()["detail"], turnstile.FAILED_MESSAGE)
        self.assertEqual(res.headers.get("retry-after"), None, "a rejected token carries no Retry-After")
        verify.assert_awaited_once_with(FORGED_TOKEN)
        self.assertEqual(self.log_lines(), [f"[abuse] bot check invalid on {ROUTE}"])
        self.assert_no_visitor_identifier()

    def test_an_unreachable_check_is_answered_503_with_retry_after_and_logged_without_the_visitor(self):
        with self.verify_returning((False, "unreachable")):
            res = self.post({**CF, turnstile.TOKEN_HEADER: FORGED_TOKEN})
        self.assertEqual(res.status_code, 503)
        self.assertEqual(res.json()["detail"], turnstile.UNAVAILABLE_MESSAGE)
        self.assertEqual(res.headers["retry-after"], "30")
        self.assertEqual(self.log_lines(), [f"[abuse] bot check unreachable on {ROUTE}"])
        self.assert_no_visitor_identifier()

    def test_a_genuine_token_still_reaches_the_route(self):
        with self.verify_returning((True, "ok")):
            res = self.post({**CF, turnstile.TOKEN_HEADER: FORGED_TOKEN})
        self.assertEqual(res.status_code, 422, "a verified token passes; the route then answers 422 with no file sent")
        self.assertEqual(self.log_lines(), [])


class SourceCarriesNoVisitorHash(unittest.TestCase):
    def test_the_guard_source_has_no_visitor_field_or_hash_helper(self):
        source = (Path(__file__).resolve().parents[1] / "abuse_guard.py").read_text(encoding="utf-8")
        self.assertNotIn("visitor=", source)
        self.assertNotIn("_short(", source)
        self.assertNotIn("hashlib", source)


if __name__ == "__main__":
    unittest.main()
