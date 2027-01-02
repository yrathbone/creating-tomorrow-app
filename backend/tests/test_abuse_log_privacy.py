"""A refused visitor is never identified in the server logs (#371). Made-up addresses only; nothing is sent anywhere."""
import contextlib
import hashlib
import io
import os
import unittest
from unittest import mock

from fastapi.testclient import TestClient

import abuse_guard
import main
import turnstile

ADDRESS = "203.0.113.7"
RAY = "ray-made-up-1"
AGENT = "made-up-browser/1.0"
TOKEN = "made-up-bot-token"
KEYS = {"TURNSTILE_SITE_KEY": "made-up-site-key", "TURNSTILE_SECRET_KEY": "made-up-secret-key"}
HEADERS = {"CF-Ray": RAY, "CF-Connecting-IP": ADDRESS, "User-Agent": AGENT}


class RefusalLogPrivacyTests(unittest.TestCase):
    def setUp(self):
        abuse_guard.reset()
        self.client = TestClient(main.app)

    def tearDown(self):
        abuse_guard.reset()

    def refused(self, env, calls=1, token=None, verdict=None):
        """Posts as one made-up visitor and returns (the last response, everything printed)."""
        headers = dict(HEADERS, **({turnstile.TOKEN_HEADER: token} if token else {}))
        out = io.StringIO()
        with mock.patch.dict(os.environ, env), mock.patch.object(turnstile, "verify", return_value=verdict), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            for _ in range(calls):
                res = self.client.post("/api/analyze", headers=headers)
        return res, out.getvalue()

    def assert_nobody_is_identified(self, logged):
        digest = hashlib.sha256(ADDRESS.encode()).hexdigest()
        for private in (ADDRESS, digest[:8], RAY, AGENT, TOKEN, *KEYS.values(), "visitor="):
            self.assertNotIn(private, logged)

    def test_rate_limit(self):
        env = {"TURNSTILE_SITE_KEY": "", "TURNSTILE_SECRET_KEY": "", "RATE_LIMIT_PUBLIC_IP": "1/60"}
        res, logged = self.refused(env, calls=2)
        self.assertEqual(res.status_code, 429)
        wait = res.headers["retry-after"]
        self.assertIn(f"[abuse] rate limit on /api/analyze retry_after={wait}s", logged)
        self.assert_nobody_is_identified(logged)

    def test_no_usable_bot_token(self):
        for token in (None, TOKEN * 1000):
            with self.subTest(token="missing" if token is None else "too long"):
                abuse_guard.reset()
                res, logged = self.refused(KEYS, token=token)
                self.assertEqual(res.status_code, 403)
                self.assertIn("[abuse] bot check: no usable token on /api/analyze", logged)
                self.assert_nobody_is_identified(logged)

    def test_failed_bot_check(self):
        for reason, status in (("invalid", 403), ("unreachable", 503)):
            with self.subTest(reason=reason):
                abuse_guard.reset()
                res, logged = self.refused(KEYS, token=TOKEN, verdict=(False, reason))
                self.assertEqual(res.status_code, status)
                self.assertIn(f"[abuse] bot check {reason} on /api/analyze", logged)
                self.assert_nobody_is_identified(logged)


if __name__ == "__main__":
    unittest.main()
