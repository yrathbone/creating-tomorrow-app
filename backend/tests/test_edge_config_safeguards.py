"""Edge configuration safeguards (assignment #379, review branch; implements the approved safeguards from #377).

A. Explicit invalid edge or rate-limit settings are refused at deployment validation (startup), with plain messages
   that name the setting and never print its value. Unset and intentionally disabled settings stay valid.
B. Strict mode can give ALL unverified traffic its own bounded allowance (RATE_LIMIT_UNVERIFIED_EDGE). Verified
   visitors keep their own buckets, and the global ceiling still applies to everyone. Nothing is activated by default.
C. Global spending protections are unchanged. Monitoring is aggregate only: counts and one heartbeat line.
D. Rollback: CT_EDGE_MODE back to shadow (or unset) restores the previous keying.

Everything here is synthetic and in-process. Nothing is sent to Cloudflare, Render, Turnstile, Anthropic or any live host.
RFC 5737 addresses only.
"""
import io
import os
import unittest
from contextlib import contextmanager, redirect_stdout
from unittest import mock

from fastapi.testclient import TestClient

import abuse_guard
import main
import turnstile
from abuse_guard import (
    EDGE_COUNTS,
    UNVERIFIED_EDGE_KEY,
    EdgeConfigRejected,
    SlidingWindowLimiter,
    client_key,
    edge_config_problems,
    edge_mode,
    rules_from_env,
    unverified_rules,
    validate_edge_config,
)

ROUTE = "/api/analyze"
SECRET = "s3cret-synthetic"
FORGED = "forged-synthetic-value"
EDGE_NAMES = (
    "CT_EDGE_SECRET", "CT_EDGE_MODE", "RATE_LIMIT_PUBLIC_IP", "RATE_LIMIT_PUBLIC_GLOBAL",
    "RATE_LIMIT_USER", "RATE_LIMIT_UNVERIFIED_EDGE",
)


@contextmanager
def settings(**values):
    """Replaces the edge and rate-limit settings for one test. Anything not given is unset. Restored on exit."""
    with mock.patch.dict(os.environ):
        for name in EDGE_NAMES:
            os.environ.pop(name, None)
        os.environ.update(values)
        yield


def verified(ip, secret=SECRET):
    return {"cf-ray": "synthetic-ray", "cf-connecting-ip": ip, "x-ct-edge": secret}


def unverified(ip):
    return {"cf-ray": "synthetic-ray", "cf-connecting-ip": ip, "x-ct-edge": FORGED}


class DeploymentValidationRefusesInvalidSettings(unittest.TestCase):
    def test_unset_settings_are_valid(self):
        with settings():
            self.assertEqual(edge_config_problems(), [])
            validate_edge_config()

    def test_empty_secret_is_intentionally_disabled_and_valid(self):
        with settings(CT_EDGE_SECRET="", CT_EDGE_MODE=""):
            self.assertEqual(edge_config_problems(), [])

    def test_shadow_and_blank_modes_are_valid_with_or_without_a_secret(self):
        for mode in ("", "shadow", " Shadow "):
            with self.subTest(mode=mode):
                with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE=mode):
                    self.assertEqual(edge_config_problems(), [])
                with settings(CT_EDGE_SECRET="", CT_EDGE_MODE=mode):
                    self.assertEqual(edge_config_problems(), [])

    def test_strict_with_a_valid_secret_is_valid_and_normalized(self):
        for mode in ("strict", " Strict ", "STRICT"):
            with self.subTest(mode=mode), settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE=mode):
                self.assertEqual(edge_config_problems(), [])
                self.assertEqual(edge_mode(), "strict")

    def test_a_mode_typo_is_refused_and_the_value_is_not_printed(self):
        with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="stict-synthetic"):
            problems = edge_config_problems()
            self.assertEqual(len(problems), 1)
            self.assertIn("CT_EDGE_MODE", problems[0])
            self.assertNotIn("stict-synthetic", problems[0])

    def test_a_typo_never_silently_becomes_strict_or_shadow_at_validation(self):
        with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="stict"):
            with self.assertRaises(EdgeConfigRejected):
                validate_edge_config()

    def test_strict_without_a_secret_is_refused(self):
        with settings(CT_EDGE_MODE="strict"):
            problems = edge_config_problems()
            self.assertEqual(len(problems), 1)
            self.assertIn("CT_EDGE_SECRET", problems[0])

    def test_shadow_without_a_secret_is_valid(self):
        with settings(CT_EDGE_MODE="shadow"):
            self.assertEqual(edge_config_problems(), [])

    def test_an_unusable_secret_is_refused_without_its_value(self):
        for secret in ("s3cret synthetic", "   ", "s3crét-synthetic", "s3cret\nsynthetic"):
            with self.subTest(secret=repr(secret)), settings(CT_EDGE_SECRET=secret, CT_EDGE_MODE="strict"):
                problems = edge_config_problems()
                self.assertTrue(any("CT_EDGE_SECRET" in p for p in problems), problems)
                self.assertFalse(any(secret.strip() and secret.strip() in p for p in problems))

    def test_bad_rate_limit_text_is_refused_for_every_rate_setting(self):
        bad_values = ("10/0", "x/60", "10", "10/60,", "   ", "-1/60", "10/60;100/3600")
        for name in ("RATE_LIMIT_PUBLIC_IP", "RATE_LIMIT_PUBLIC_GLOBAL", "RATE_LIMIT_USER", "RATE_LIMIT_UNVERIFIED_EDGE"):
            for value in bad_values:
                with self.subTest(name=name, value=value), settings(**{name: value}):
                    problems = edge_config_problems()
                    self.assertEqual(len(problems), 1, problems)
                    self.assertIn(name, problems[0])

    def test_good_rate_limit_lists_are_accepted(self):
        with settings(RATE_LIMIT_PUBLIC_IP="10/60,100/3600", RATE_LIMIT_PUBLIC_GLOBAL="300/3600,1500/86400",
                      RATE_LIMIT_USER="10/60", RATE_LIMIT_UNVERIFIED_EDGE="20/60, 200/3600"):
            self.assertEqual(edge_config_problems(), [])

    def test_validation_message_names_settings_and_no_secret_value(self):
        with settings(CT_EDGE_SECRET="s3cret synthetic", CT_EDGE_MODE="stict"):
            with self.assertRaises(EdgeConfigRejected) as caught:
                validate_edge_config()
        message = str(caught.exception)
        self.assertIn("CT_EDGE_MODE", message)
        self.assertIn("CT_EDGE_SECRET", message)
        self.assertNotIn("s3cret", message)
        self.assertNotIn("stict", message)

    def test_startup_refuses_to_serve_with_an_invalid_setting(self):
        with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="stict"), \
                mock.patch.object(main, "log_at_startup") as log_mock:
            with self.assertRaises(Exception) as caught:
                with TestClient(main.app):
                    pass
            log_mock.assert_not_called()
        self.assertIn("CT_EDGE_MODE", str(caught.exception) + repr(caught.exception.__cause__))

    def test_startup_starts_normally_with_valid_settings(self):
        with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="strict"), \
                mock.patch.object(main, "log_at_startup") as log_mock:
            with TestClient(main.app) as client:
                self.assertEqual(client.get("/api/health").status_code, 200)
            log_mock.assert_called_once()


class DefaultsAndRollback(unittest.TestCase):
    def setUp(self):
        abuse_guard.reset()

    def test_unset_mode_is_shadow(self):
        with settings(CT_EDGE_SECRET=SECRET):
            self.assertEqual(edge_mode(), "shadow")
            self.assertEqual(client_key(unverified("203.0.113.7"), None), "203.0.113.7")

    def test_unset_unverified_allowance_equals_the_per_address_rule(self):
        with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="strict"):
            self.assertEqual(unverified_rules(), rules_from_env("RATE_LIMIT_PUBLIC_IP"))
            self.assertEqual(unverified_rules(), [(10, 60), (100, 3600), (300, 86400)])

    def test_invalid_unverified_allowance_falls_back_to_the_tighter_per_address_rule(self):
        with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="strict", RATE_LIMIT_UNVERIFIED_EDGE="bogus"):
            self.assertEqual(unverified_rules(), rules_from_env("RATE_LIMIT_PUBLIC_IP"))

    def test_rollback_to_shadow_restores_the_previous_keying(self):
        with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="strict"):
            self.assertEqual(client_key(unverified("203.0.113.7"), None), UNVERIFIED_EDGE_KEY)
        with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="shadow"):
            self.assertEqual(client_key(unverified("203.0.113.7"), None), "203.0.113.7")
        with settings(CT_EDGE_SECRET=SECRET):
            self.assertEqual(client_key(unverified("203.0.113.7"), None), "203.0.113.7")

    def test_verified_visitors_keep_their_own_key_in_strict_mode(self):
        with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="strict"):
            self.assertEqual(client_key(verified("203.0.113.7"), None), "203.0.113.7")
            self.assertEqual(client_key(verified("203.0.113.8"), None), "203.0.113.8")


class HttpBase(unittest.TestCase):
    """Synthetic requests through the real middleware. 422 means the request got past the limiter and reached the route
    (no file was sent); 429 means refused."""

    def setUp(self):
        abuse_guard.reset()
        self.client = TestClient(main.app)
        turnstile_patch = mock.patch.object(turnstile, "enabled", return_value=False)
        turnstile_patch.start()
        self.addCleanup(turnstile_patch.stop)

    def post(self, headers):
        return self.client.post(ROUTE, headers=headers)


class UnverifiedAllowanceIsIsolated(HttpBase):
    STRICT = dict(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="strict", RATE_LIMIT_PUBLIC_GLOBAL="100000/60")

    def test_an_unverified_flood_does_not_block_a_verified_visitor(self):
        with settings(**self.STRICT, RATE_LIMIT_PUBLIC_IP="2/60", RATE_LIMIT_UNVERIFIED_EDGE="3/60"):
            flood = [self.post(unverified(f"203.0.113.{i}")).status_code for i in range(1, 11)]
            self.assertEqual(flood, [422] * 3 + [429] * 7)
            honest = [self.post(verified("203.0.113.50")).status_code for _ in range(2)]
            self.assertEqual(honest, [422, 422])

    def test_two_unrelated_verified_visitors_have_separate_buckets(self):
        with settings(**self.STRICT, RATE_LIMIT_PUBLIC_IP="2/60", RATE_LIMIT_UNVERIFIED_EDGE="1/60"):
            first = [self.post(verified("203.0.113.60")).status_code for _ in range(3)]
            second = [self.post(verified("203.0.113.61")).status_code for _ in range(2)]
            self.assertEqual(first, [422, 422, 429])
            self.assertEqual(second, [422, 422])

    def test_the_unverified_allowance_is_separate_from_the_per_address_rule(self):
        with settings(**self.STRICT, RATE_LIMIT_PUBLIC_IP="2/60", RATE_LIMIT_UNVERIFIED_EDGE="5/60"):
            got = [self.post(unverified(f"203.0.113.{i}")).status_code for i in range(1, 8)]
        self.assertEqual(got, [422] * 5 + [429] * 2)

    def test_unset_allowance_keeps_the_previous_strict_behaviour(self):
        with settings(**self.STRICT, RATE_LIMIT_PUBLIC_IP="2/60"):
            got = [self.post(unverified(f"203.0.113.{i}")).status_code for i in range(1, 6)]
        self.assertEqual(got, [422, 422, 429, 429, 429])

    def test_a_verified_visitor_still_has_their_own_limit(self):
        with settings(**self.STRICT, RATE_LIMIT_PUBLIC_IP="2/60", RATE_LIMIT_UNVERIFIED_EDGE="5/60"):
            got = [self.post(verified("203.0.113.70")).status_code for _ in range(4)]
        self.assertEqual(got, [422, 422, 429, 429])


class GlobalCeilingStillApplies(HttpBase):
    def test_the_global_ceiling_covers_verified_and_unverified_traffic_together(self):
        with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="strict", RATE_LIMIT_PUBLIC_IP="10/60",
                      RATE_LIMIT_UNVERIFIED_EDGE="10/60", RATE_LIMIT_PUBLIC_GLOBAL="4/60"):
            got = [
                self.post(unverified("203.0.113.1")).status_code,
                self.post(unverified("203.0.113.2")).status_code,
                self.post(verified("203.0.113.3")).status_code,
                self.post(verified("203.0.113.4")).status_code,
            ]
            self.assertEqual(got, [422] * 4)
            fifth = self.post(verified("203.0.113.5"))
            self.assertEqual(fifth.status_code, 429)
            self.assertTrue(int(fifth.headers["retry-after"]) >= 1)

    def test_the_global_ceiling_also_applies_in_shadow_mode(self):
        with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="shadow", RATE_LIMIT_PUBLIC_IP="10/60",
                      RATE_LIMIT_PUBLIC_GLOBAL="2/60"):
            got = [self.post(unverified(f"203.0.113.{i}")).status_code for i in range(1, 4)]
        self.assertEqual(got, [422, 422, 429])


class RetryBehaviour(HttpBase):
    def test_a_refused_unverified_request_sends_a_positive_retry_after(self):
        with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="strict", RATE_LIMIT_PUBLIC_GLOBAL="100000/60",
                      RATE_LIMIT_UNVERIFIED_EDGE="1/60"):
            self.post(unverified("203.0.113.1"))
            refused = self.post(unverified("203.0.113.2"))
        self.assertEqual(refused.status_code, 429)
        self.assertTrue(1 <= int(refused.headers["retry-after"]) <= 60)

    def test_refused_requests_are_not_counted_so_the_window_frees_on_time(self):
        limiter = SlidingWindowLimiter()
        rules = [(1, 60)]
        self.assertEqual(limiter.check("ip:unverified-edge", rules, now=0), (True, 0))
        for t in (10, 20, 30):
            allowed, wait = limiter.check("ip:unverified-edge", rules, now=t)
            self.assertFalse(allowed)
            self.assertEqual(wait, 60 - t + 1)
        self.assertEqual(limiter.check("ip:unverified-edge", rules, now=61), (True, 0))

    def test_retry_timing_for_a_verified_visitor_is_unchanged(self):
        limiter = SlidingWindowLimiter()
        self.assertEqual(limiter.check("ip:203.0.113.9", [(2, 60)], now=0), (True, 0))
        self.assertEqual(limiter.check("ip:203.0.113.9", [(2, 60)], now=5), (True, 0))
        allowed, wait = limiter.check("ip:203.0.113.9", [(2, 60)], now=6)
        self.assertFalse(allowed)
        self.assertEqual(wait, 60 - 6 + 1)


class MonitoringIsAggregateOnly(HttpBase):
    def test_counts_cover_verified_unverified_and_refused_unverified_requests(self):
        with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="strict", RATE_LIMIT_PUBLIC_GLOBAL="100000/60",
                      RATE_LIMIT_UNVERIFIED_EDGE="2/60"):
            for i in range(1, 5):
                self.post(unverified(f"203.0.113.{i}"))
            self.post(verified("203.0.113.90"))
            self.post(verified("203.0.113.91"))
        self.assertEqual(EDGE_COUNTS.snapshot(), {"verified": 2, "unverified": 4, "unverified_refused": 2})

    def test_one_heartbeat_per_hundred_refusals_with_no_identifiers(self):
        out = io.StringIO()
        with settings(CT_EDGE_SECRET=SECRET, CT_EDGE_MODE="strict", RATE_LIMIT_PUBLIC_GLOBAL="100000/60",
                      RATE_LIMIT_UNVERIFIED_EDGE="1/60"), redirect_stdout(out):
            for i in range(1, 102):
                self.post(unverified(f"203.0.113.{i}"))
        text = out.getvalue()
        heartbeats = [line for line in text.splitlines() if "unverified public-AI requests refused" in line]
        self.assertEqual(heartbeats, ["[abuse] unverified public-AI requests refused so far: 100 (aggregate count)"])
        for forbidden in ("203.0.113", FORGED, SECRET, "x-ct-edge", "cf-connecting-ip", "visitor="):
            self.assertNotIn(forbidden, text)

    def test_the_counters_reset_with_the_limiter_state(self):
        abuse_guard.reset()
        self.assertEqual(EDGE_COUNTS.snapshot(), {"verified": 0, "unverified": 0, "unverified_refused": 0})


class ValidatorMatchesRuntimeParsing(unittest.TestCase):
    def test_every_value_the_validator_accepts_is_parsed_without_falling_back(self):
        for value in ("10/60", "10/60,100/3600", " 10/60 , 100/3600 ", "1/1"):
            with self.subTest(value=value), settings(RATE_LIMIT_PUBLIC_IP=value):
                self.assertEqual(edge_config_problems(), [])
                self.assertEqual(rules_from_env("RATE_LIMIT_PUBLIC_IP"),
                                 [tuple(map(int, p.strip().split("/"))) for p in value.split(",")])


if __name__ == "__main__":
    unittest.main()
