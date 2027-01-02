"""Signed-in aggregate AI ceiling (RATE_LIMIT_USER_GLOBAL), assignment #388, on draft #385.

One optional ceiling shared by every signed-in AI call, across all accounts and all signed-in AI routes. It is on only
when the setting is explicit. Unset, the behaviour is exactly what it was before this change.

Covered: configuration and startup refusal (names the setting, never its value); disabled and enabled behaviour; a shared
ceiling across accounts and routes; isolation from the public ceilings; atomic refusal (a refused request charges nothing);
busy and monthly-pause paths; window expiry; contention across threads; eviction resistance under key churn; privacy of
output; slot recovery; strict-edge settings do not change signed-in admission.

Everything is synthetic and in-process. No Cloudflare, Turnstile, Anthropic, database or network calls.
"""
import io
import os
import threading
import unittest
from contextlib import redirect_stdout
from types import SimpleNamespace
from unittest import mock

from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient

import abuse_guard
import ai_status
from abuse_guard import (
    AGGREGATE_RATE_MESSAGE,
    AGGREGATE_USER_KEY,
    AGGREGATE_USER_RULE_NAME,
    PUBLIC_GLOBAL_KEY,
    EdgeConfigRejected,
    SlidingWindowLimiter,
    aggregate_user_rules,
    edge_config_problems,
    user_ai_guard,
    validate_edge_config,
)
from auth.dependencies import get_current_user

SYNTHETIC_ACCOUNT = "acct-synthetic-77"
SYNTHETIC_SECRET = "edge-secret-synthetic-388"
EDGE_NAMES = ("CT_EDGE_SECRET", "CT_EDGE_MODE", "RATE_LIMIT_USER", AGGREGATE_USER_RULE_NAME, "MAX_CONCURRENT_AI",
              "RATE_LIMIT_PUBLIC_IP", "RATE_LIMIT_PUBLIC_GLOBAL", "RATE_LIMIT_UNVERIFIED_EDGE")


def user(n):
    return SimpleNamespace(id=n)


def env(**values):
    """Replace the relevant settings for one test. Anything not given is unset. Restored afterwards."""
    patcher = mock.patch.dict(os.environ)
    patcher.start()
    for name in EDGE_NAMES:
        os.environ.pop(name, None)
    os.environ.update(values)
    return patcher


def run_guard(account_id):
    """One signed-in AI call through the real dependency. Returns the HTTPException, or None when admitted (slot released)."""
    g = user_ai_guard(user(account_id))
    try:
        next(g)
    except HTTPException as refused:
        return refused
    g.close()
    return None


class ConfigurationTests(unittest.TestCase):
    def setUp(self):
        self.patch = env()

    def tearDown(self):
        self.patch.stop()

    def test_unset_means_no_aggregate_ceiling_and_no_startup_problem(self):
        self.assertIsNone(aggregate_user_rules())
        self.assertEqual(edge_config_problems(), [])

    def test_an_empty_value_means_unset_but_whitespace_is_an_explicit_malformed_value(self):
        os.environ[AGGREGATE_USER_RULE_NAME] = ""
        self.assertIsNone(aggregate_user_rules())
        self.assertEqual(edge_config_problems(), [])
        os.environ[AGGREGATE_USER_RULE_NAME] = "   "
        self.assertIsNone(aggregate_user_rules())  # runtime: no ceiling (startup refuses it first)
        self.assertTrue(any(AGGREGATE_USER_RULE_NAME in p for p in edge_config_problems()))

    def test_a_valid_explicit_value_uses_the_same_grammar_as_the_other_limits(self):
        os.environ[AGGREGATE_USER_RULE_NAME] = "50/60,400/86400"
        self.assertEqual(aggregate_user_rules(), [(50, 60), (400, 86400)])
        self.assertEqual(edge_config_problems(), [])

    def test_malformed_explicit_values_are_refused_at_startup_and_never_echoed(self):
        bad_values = ["0/60", "x/60", "10", "10/0", "-5/60", "10/60/5", "10/60,", "   ", "1.5/60", "10/abc"]
        for bad in bad_values:
            with self.subTest(value=bad):
                os.environ[AGGREGATE_USER_RULE_NAME] = bad
                problems = edge_config_problems()
                self.assertTrue(any(AGGREGATE_USER_RULE_NAME in p for p in problems), problems)
                with self.assertRaises(EdgeConfigRejected) as caught:
                    validate_edge_config()
                message = str(caught.exception)
                self.assertIn(AGGREGATE_USER_RULE_NAME, message)
                self.assertNotIn("garbage", message)  # sanity: the message is built from the setting name, not the value

    def test_a_malformed_value_is_not_used_at_runtime(self):
        os.environ[AGGREGATE_USER_RULE_NAME] = "garbage"
        self.assertIsNone(aggregate_user_rules())


class DisabledTests(unittest.TestCase):
    def setUp(self):
        abuse_guard.reset()
        self.patch = env(RATE_LIMIT_USER="2/60")

    def tearDown(self):
        self.patch.stop()
        abuse_guard.reset()

    def test_unset_each_account_keeps_its_own_limit_and_no_aggregate_state_is_created(self):
        for account in (1, 2, 3, 4, 5):
            self.assertIsNone(run_guard(account))
            self.assertIsNone(run_guard(account))
            self.assertIsNotNone(run_guard(account))
        self.assertNotIn(AGGREGATE_USER_KEY, abuse_guard.LIMITER._hits)
        self.assertEqual(abuse_guard.IN_FLIGHT.count, 0)


class SharedCeilingTests(unittest.TestCase):
    def setUp(self):
        abuse_guard.reset()
        self.patch = env(RATE_LIMIT_USER="10/60", RATE_LIMIT_USER_GLOBAL="3/60", MAX_CONCURRENT_AI="8")

    def tearDown(self):
        self.patch.stop()
        abuse_guard.reset()

    def test_the_ceiling_is_shared_across_accounts(self):
        self.assertIsNone(run_guard(1))
        self.assertIsNone(run_guard(2))
        self.assertIsNone(run_guard(3))
        refused = run_guard(4)  # a fourth, different account: the whole signed-in service is at its ceiling
        self.assertIsNotNone(refused)
        self.assertEqual(refused.status_code, 429)
        self.assertEqual(refused.detail, AGGREGATE_RATE_MESSAGE)
        self.assertIn("Retry-After", refused.headers)
        self.assertGreaterEqual(int(refused.headers["Retry-After"]), 1)

    def test_the_ceiling_is_shared_across_routes_that_use_the_same_guard(self):
        app = FastAPI()

        @app.post("/route-a")
        def route_a(current=Depends(user_ai_guard)):
            return {"ok": "a"}

        @app.post("/route-b")
        def route_b(current=Depends(user_ai_guard)):
            return {"ok": "b"}

        app.dependency_overrides[get_current_user] = lambda: user(9)
        client = TestClient(app)
        self.assertEqual(client.post("/route-a").status_code, 200)
        self.assertEqual(client.post("/route-b").status_code, 200)
        self.assertEqual(client.post("/route-a").status_code, 200)
        refused = client.post("/route-b")
        self.assertEqual(refused.status_code, 429)
        self.assertEqual(refused.json(), {"detail": AGGREGATE_RATE_MESSAGE})
        self.assertGreaterEqual(int(refused.headers["retry-after"]), 1)

    def test_the_ceiling_recovers_when_the_window_passes(self):
        limiter = SlidingWindowLimiter()
        rules = [(2, 10)]
        self.assertEqual(limiter.admit([("aggregate", "k", rules)], now=0.0), ("ok", 0))
        self.assertEqual(limiter.admit([("aggregate", "k", rules)], now=0.5), ("ok", 0))
        outcome, wait = limiter.admit([("aggregate", "k", rules)], now=1.0)
        self.assertEqual(outcome, "aggregate")
        self.assertGreaterEqual(wait, 1)
        self.assertEqual(limiter.admit([("aggregate", "k", rules)], now=10.6), ("ok", 0))

    def test_a_refused_request_charges_no_scope(self):
        # RATE_LIMIT_USER=10/60 with a full aggregate: account 7 is refused by the aggregate and must not use its own allowance
        self.assertIsNone(run_guard(1))
        self.assertIsNone(run_guard(2))
        self.assertIsNone(run_guard(3))
        self.assertIsNotNone(run_guard(7))
        self.assertEqual(len(abuse_guard.LIMITER._hits.get("user:7", [])), 0)
        self.assertEqual(len(abuse_guard.LIMITER._hits[AGGREGATE_USER_KEY]), 3)  # the aggregate was not charged for the refusal

    def test_a_per_account_refusal_charges_no_aggregate(self):
        os.environ["RATE_LIMIT_USER"] = "1/60"
        self.assertIsNone(run_guard(5))
        self.assertIsNotNone(run_guard(5))  # refused by the account's own limit
        self.assertEqual(len(abuse_guard.LIMITER._hits[AGGREGATE_USER_KEY]), 1)

    def test_the_aggregate_refusal_is_logged_without_any_account_identifier(self):
        for account in (1, 2, 3):
            run_guard(account)
        captured = io.StringIO()
        with redirect_stdout(captured):
            refused = run_guard(SYNTHETIC_ACCOUNT)
        self.assertIsNotNone(refused)
        self.assertIn("aggregate ceiling", captured.getvalue())
        self.assertNotIn(SYNTHETIC_ACCOUNT, captured.getvalue())
        self.assertNotIn("user:", captured.getvalue())

    def test_the_slot_is_released_after_an_admitted_call_even_on_error(self):
        g = user_ai_guard(user(11))
        next(g)
        self.assertEqual(abuse_guard.IN_FLIGHT.count, 1)
        with self.assertRaises(RuntimeError):
            g.throw(RuntimeError("route failed"))
        self.assertEqual(abuse_guard.IN_FLIGHT.count, 0)
        self.assertEqual(len(abuse_guard.LIMITER._hits[AGGREGATE_USER_KEY]), 1)


class BusyAndPauseTests(unittest.TestCase):
    def setUp(self):
        abuse_guard.reset()
        self.patch = env(RATE_LIMIT_USER="10/60", RATE_LIMIT_USER_GLOBAL="5/60", MAX_CONCURRENT_AI="1")

    def tearDown(self):
        self.patch.stop()
        abuse_guard.reset()

    def test_a_busy_refusal_charges_the_account_as_before_but_never_the_aggregate(self):
        self.assertTrue(abuse_guard.IN_FLIGHT.acquire())  # the one slot is taken by someone else
        refused = run_guard(21)
        self.assertEqual(refused.status_code, 503)
        self.assertEqual(refused.headers.get("Retry-After"), "30")
        self.assertEqual(len(abuse_guard.LIMITER._hits.get("user:21", [])), 1)  # previous behaviour: the account is charged
        self.assertEqual(len(abuse_guard.LIMITER._hits.get(AGGREGATE_USER_KEY, [])), 0)  # never the aggregate

    def test_a_monthly_pause_is_answered_before_anything_is_counted(self):
        with mock.patch.object(ai_status, "pause_response_parts", return_value=(503, "paused", {"Retry-After": "900"})):
            refused = run_guard(31)
        self.assertEqual(refused.status_code, 503)
        self.assertNotIn(AGGREGATE_USER_KEY, abuse_guard.LIMITER._hits)
        self.assertNotIn("user:31", abuse_guard.LIMITER._hits)
        self.assertEqual(abuse_guard.IN_FLIGHT.count, 0)


class IsolationTests(unittest.TestCase):
    def setUp(self):
        abuse_guard.reset()
        self.patch = env(RATE_LIMIT_USER="10/60", RATE_LIMIT_USER_GLOBAL="2/60", RATE_LIMIT_PUBLIC_IP="50/60",
                         RATE_LIMIT_PUBLIC_GLOBAL="50/60", MAX_CONCURRENT_AI="8")

    def tearDown(self):
        self.patch.stop()
        abuse_guard.reset()

    def test_signed_in_calls_do_not_use_the_public_ceiling_and_public_calls_do_not_use_the_signed_in_one(self):
        self.assertIsNone(run_guard(41))
        self.assertIsNone(run_guard(42))
        self.assertIsNotNone(run_guard(43))  # the signed-in aggregate is full
        self.assertNotIn(PUBLIC_GLOBAL_KEY, abuse_guard.LIMITER._hits)

        import main
        client = TestClient(main.app)
        headers = {"CF-Ray": "synthetic-ray", "CF-Connecting-IP": "198.51.100.23"}
        with mock.patch("abuse_guard.ai_status.pause_response_parts", return_value=None):
            for _ in range(3):
                client.post("/api/analyze", headers=headers, json={})
        self.assertEqual(len(abuse_guard.LIMITER._hits[AGGREGATE_USER_KEY]), 2)  # public traffic did not add to it
        self.assertIn(PUBLIC_GLOBAL_KEY, abuse_guard.LIMITER._hits)


class ContentionTests(unittest.TestCase):
    def test_under_contention_exactly_the_ceiling_is_admitted(self):
        limiter = SlidingWindowLimiter()
        threads, per_thread, ceiling = 20, 10, 37
        results = []
        lock = threading.Lock()
        barrier = threading.Barrier(threads)

        def worker(n):
            barrier.wait()
            for i in range(per_thread):
                outcome, _ = limiter.admit([("account", f"user:{n}:{i}", [(100, 60)]),
                                            ("aggregate", AGGREGATE_USER_KEY, [(ceiling, 60)])])
                with lock:
                    results.append(outcome)

        workers = [threading.Thread(target=worker, args=(n,)) for n in range(threads)]
        for t in workers:
            t.start()
        for t in workers:
            t.join()
        self.assertEqual(results.count("ok"), ceiling)
        self.assertEqual(results.count("aggregate"), threads * per_thread - ceiling)
        self.assertEqual(len(limiter._hits[AGGREGATE_USER_KEY]), ceiling)

    def test_under_contention_the_slot_cap_is_never_exceeded(self):
        limiter = SlidingWindowLimiter()
        slot = abuse_guard.InFlight()
        with mock.patch.dict(os.environ, {"MAX_CONCURRENT_AI": "3"}):
            held = []
            lock = threading.Lock()
            barrier = threading.Barrier(12)

            def worker(n):
                barrier.wait()
                outcome, _ = limiter.admit([("account", f"user:{n}", [(10, 60)]),
                                            ("aggregate", AGGREGATE_USER_KEY, [(100, 60)])], slot=slot)
                with lock:
                    held.append(outcome)

            ts = [threading.Thread(target=worker, args=(n,)) for n in range(12)]
            for t in ts:
                t.start()
            for t in ts:
                t.join()
        self.assertEqual(held.count("ok"), 3)
        self.assertEqual(held.count("busy"), 9)
        self.assertEqual(slot.count, 3)
        self.assertEqual(len(limiter._hits[AGGREGATE_USER_KEY]), 3)  # busy refusals never charged the aggregate


class EvictionTests(unittest.TestCase):
    def test_key_churn_cannot_evict_the_aggregate_ceiling(self):
        limiter = SlidingWindowLimiter()
        limiter.pin(AGGREGATE_USER_KEY)
        with mock.patch.object(SlidingWindowLimiter, "MAX_KEYS", 50):
            for _ in range(10):
                limiter.admit([("aggregate", AGGREGATE_USER_KEY, [(1000, 3600)])], now=100.0)
            for n in range(2000):  # a flood of distinct keys, each recent
                limiter.check(f"churn:{n}", [(5, 3600)], now=100.0)
            self.assertIn(AGGREGATE_USER_KEY, limiter._hits)
            self.assertEqual(len(limiter._hits[AGGREGATE_USER_KEY]), 10)
            outcome, _ = limiter.admit([("aggregate", AGGREGATE_USER_KEY, [(10, 3600)])], now=101.0)
            self.assertEqual(outcome, "aggregate")  # the ceiling still holds after the churn

    def test_pinned_keys_are_never_dropped_even_when_older_than_their_window(self):
        limiter = SlidingWindowLimiter()
        limiter.pin("pinned")
        with mock.patch.object(SlidingWindowLimiter, "MAX_KEYS", 20):
            limiter.check("pinned", [(5, 60)], now=0.0)
            for n in range(100):
                limiter.check(f"new:{n}", [(5, 60)], now=1000.0)
        self.assertIn("pinned", limiter._hits)


class StrictEdgeTests(unittest.TestCase):
    def setUp(self):
        abuse_guard.reset()
        self.patch = env(RATE_LIMIT_USER="10/60", RATE_LIMIT_USER_GLOBAL="2/60", CT_EDGE_SECRET=SYNTHETIC_SECRET,
                         CT_EDGE_MODE="strict")

    def tearDown(self):
        self.patch.stop()
        abuse_guard.reset()

    def test_the_signed_in_ceiling_is_keyed_by_account_so_edge_settings_do_not_change_it(self):
        self.assertIsNone(run_guard(51))
        self.assertIsNone(run_guard(52))
        refused = run_guard(53)
        self.assertIsNotNone(refused)
        self.assertEqual(refused.status_code, 429)
        self.assertEqual(edge_config_problems(), [])


class _FullSlot:
    """A concurrency slot that is always busy (synthetic)."""
    def acquire(self):
        return False


class RefusalStateBoundTests(unittest.TestCase):
    """Regression for #389: refused and busy admissions must not grow the limiter table with uncharged keys."""

    ACCOUNT_RULES = [(10, 60)]
    AGGREGATE_RULES = [(1, 60)]

    def test_refused_aggregate_admissions_store_no_account_keys(self):
        limiter = SlidingWindowLimiter()
        limiter.pin(AGGREGATE_USER_KEY)
        self.assertEqual(limiter.admit([("aggregate", AGGREGATE_USER_KEY, self.AGGREGATE_RULES)], now=1000.0), ("ok", 0))
        for n in range(20010):  # 20010 distinct accounts, all refused by the shared 1/60 aggregate at the same instant
            outcome, wait = limiter.admit(
                [("account", f"user:{n}", self.ACCOUNT_RULES), ("aggregate", AGGREGATE_USER_KEY, self.AGGREGATE_RULES)],
                now=1000.0)
            self.assertEqual(outcome, "aggregate")
            self.assertGreaterEqual(wait, 1)
        self.assertEqual(set(limiter._hits), {AGGREGATE_USER_KEY})  # no uncharged account keys retained
        self.assertEqual(len(limiter._hits[AGGREGATE_USER_KEY]), 1)  # the aggregate was not charged for any refusal

    def test_refused_single_scope_checks_store_no_extra_keys(self):
        limiter = SlidingWindowLimiter()
        self.assertEqual(limiter.check("seed", [(1, 60)], now=0.0), (True, 0))
        for _ in range(2000):  # every call is refused: the key is already at its limit
            allowed, wait = limiter.check("seed", [(1, 60)], now=0.0)
            self.assertFalse(allowed)
            self.assertGreaterEqual(wait, 1)
        self.assertEqual(set(limiter._hits), {"seed"})
        self.assertEqual(len(limiter._hits["seed"]), 1)  # refused hits are not counted

    def test_busy_charges_respect_the_key_cap_and_never_charge_the_aggregate(self):
        limiter = SlidingWindowLimiter()
        limiter.pin(AGGREGATE_USER_KEY)
        for n in range(20010):  # every request finds the concurrency cap full; only its own account is charged
            outcome, wait = limiter.admit(
                [("account", f"user:{n}", self.ACCOUNT_RULES), ("aggregate", AGGREGATE_USER_KEY, [(10**6, 60)])],
                slot=_FullSlot(), charge_on_busy=(f"user:{n}",), now=1000.0)
            self.assertEqual((outcome, wait), ("busy", 30))
        self.assertLessEqual(len(limiter._hits), SlidingWindowLimiter.MAX_KEYS + 1)
        self.assertNotIn(AGGREGATE_USER_KEY, limiter._hits)  # a busy refusal never charges the shared aggregate

    def test_admission_succeeds_again_after_the_window_expires(self):
        limiter = SlidingWindowLimiter()
        limiter.pin(AGGREGATE_USER_KEY)
        self.assertEqual(limiter.admit([("aggregate", AGGREGATE_USER_KEY, self.AGGREGATE_RULES)], now=1000.0), ("ok", 0))
        self.assertEqual(
            limiter.admit([("account", "user:x", self.ACCOUNT_RULES), ("aggregate", AGGREGATE_USER_KEY, self.AGGREGATE_RULES)],
                          now=1030.0)[0],
            "aggregate")
        self.assertNotIn("user:x", limiter._hits)  # refused by the aggregate: the account was not stored
        outcome = limiter.admit(
            [("account", "user:x", self.ACCOUNT_RULES), ("aggregate", AGGREGATE_USER_KEY, self.AGGREGATE_RULES)],
            now=1060.5)
        self.assertEqual(outcome, ("ok", 0))
        self.assertEqual(len(limiter._hits["user:x"]), 1)
        self.assertEqual(len(limiter._hits[AGGREGATE_USER_KEY]), 1)  # the 1000.0 hit has expired; only the new one is held


if __name__ == "__main__":
    unittest.main()
