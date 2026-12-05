"""Q1 (review only): optional edge secret before CF-Connecting-IP is trusted as the rate-limit key.
Off by default: with CT_EDGE_SECRET unset, behaviour is identical to main.
Synthetic in-process requests only; nothing is sent to Cloudflare, Render or any live host."""
import os
import unittest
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


if __name__ == "__main__":
    unittest.main()
