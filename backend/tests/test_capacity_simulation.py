"""Local capacity simulation for the paid AI tools (issue #423): 5, 8, 10, 20 and 50 simultaneous synthetic users.

Everything here is local and synthetic: fake visitors and accounts, mocked AI latency, no network, no real AI calls,
no paid service. "Latency" is a gate that holds each admitted AI call until the driver releases it, so the number of
calls running at the same moment is exact and repeatable, not a matter of timing.

What is exercised is the production guard in backend/abuse_guard.py, through its real ASGI middleware (public tools)
and its real FastAPI dependency (signed-in tools). It measures this one process only. It says nothing about hosted
capacity: the Render instance, Cloudflare, and the AI provider's own limits are not part of it.

Run the assertions:   cd backend && python -m unittest tests.test_capacity_simulation -v
Print the matrix:     cd backend && python -m tests.test_capacity_simulation --matrix
"""
import asyncio
import os
import sys
import threading
import unittest
from types import SimpleNamespace
from unittest import mock

import abuse_guard
import ai_status
from abuse_guard import AbuseGuardMiddleware, IN_FLIGHT, LIMITER, rules_from_env, user_ai_guard
from fastapi import HTTPException

SIZES = (5, 8, 10, 20, 50)
PUBLIC_PATH = "/api/analyze"
SLOTS = abuse_guard.DEFAULT_MAX_CONCURRENT_AI          # production default: 8 AI calls at once
PER_VISITOR_MINUTE = rules_from_env("RATE_LIMIT_PUBLIC_IP")[0][0]   # 10 per minute per address
PER_ACCOUNT_MINUTE = rules_from_env("RATE_LIMIT_USER")[0][0]        # 10 per minute per signed-in account
CLIENT = ("198.51.100.1", 5000)                        # the direct peer address (used when no edge header is present)

# Settings that would change the scenario. Cleared for every run so a developer's shell cannot skew the matrix.
_CLEARED = ("RATE_LIMIT_PUBLIC_IP", "RATE_LIMIT_PUBLIC_GLOBAL", "RATE_LIMIT_USER", "RATE_LIMIT_USER_GLOBAL",
            "RATE_LIMIT_UNVERIFIED_EDGE", "MAX_CONCURRENT_AI", "CT_EDGE_SECRET", "CT_EDGE_MODE",
            "TURNSTILE_SECRET_KEY", "TURNSTILE_SITE_KEY", "AI_PAUSE_SECONDS")


def _clean_env(keep=False, **extra):
    if keep:  # the settings probe sets its own values and they must stay in force
        return mock.patch.dict(os.environ, extra)
    env = {k: v for k, v in os.environ.items() if k not in _CLEARED}
    env.update(extra)
    return mock.patch.dict(os.environ, env, clear=True)


def _reset():
    LIMITER.reset()
    IN_FLIGHT.reset()
    ai_status.reset()


def _visitor_edge(i):
    """A distinct synthetic visitor behind Cloudflare: its own address from our edge header."""
    return {"CF-Ray": f"sim{i:03d}-ORD", "CF-Connecting-IP": f"198.51.100.{i + 10}"}


def _shared_edge(_i):
    """Many visitors behind one address (a classroom or library): one edge address for all."""
    return {"CF-Ray": "sim-shared-ORD", "CF-Connecting-IP": "198.51.100.250"}


def _forged_xff(i):
    """No edge header at all, and a forged X-Forwarded-For per visitor. Must NOT create new buckets."""
    return {"X-Forwarded-For": f"203.0.113.{i + 1}"}


def _forged_cf_without_ray(i):
    """A forged CF-Connecting-IP with no CF-Ray. The guard trusts it only together with CF-Ray, so it must be ignored."""
    return {"CF-Connecting-IP": f"203.0.113.{i + 1}"}


def expected_public(n, scenario):
    """First-principles expectation for one simultaneous burst of n public AI calls.

    Per-address limit: 10 per minute. A refused request is not charged. Admitted requests then take a concurrency
    slot (8). A request that passed the address limit but found no slot gets 503 and is still charged to the address.
    """
    if scenario in ("distinct",):
        return {"200": min(n, SLOTS), "503": max(0, n - SLOTS), "429": 0}
    # shared address, or forged headers with no edge header: everyone is one address
    passed_ip = min(n, PER_VISITOR_MINUTE)
    return {"200": min(passed_ip, SLOTS), "503": max(0, passed_ip - SLOTS), "429": max(0, n - PER_VISITOR_MINUTE)}


def _scope(i, headers):
    return {
        "type": "http", "method": "POST", "path": PUBLIC_PATH, "client": CLIENT, "ct_id": i,
        "headers": [(k.lower().encode("latin-1"), v.encode("latin-1")) for k, v in headers.items()]
                   + [(b"content-type", b"application/json")],
    }


async def _public_burst(headers_list, mode="ok"):
    """One burst of simultaneous public AI calls, released together.

    mode "ok": each admitted call holds its slot until the driver opens the gate (mocked AI latency).
    mode "error": each admitted call raises at once (a failed AI call).
    mode "cancel": the driver cancels every admitted call while it is still waiting (a caller that goes away).
    mode "timeout": each admitted call is bounded by a 10 ms timeout while it waits (a hung AI call).
    Returns one entry per synthetic visitor: (status, retry_after) or an exception.
    """
    gate = asyncio.Event()
    admitted_ids = set()

    async def ai_app(scope, receive, send):
        admitted_ids.add(scope["ct_id"])
        if mode == "error":
            raise RuntimeError("synthetic AI failure")
        await gate.wait()                                   # mocked AI latency
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"{}"})

    app = AbuseGuardMiddleware(ai_app)

    async def one(i, headers):
        seen = {}

        async def receive():
            return {"type": "http.request", "body": b"{}", "more_body": False}

        async def send(message):
            if message["type"] == "http.response.start":
                seen["status"] = str(message["status"])
                seen["retry_after"] = dict(message["headers"]).get(b"retry-after")

        scope = _scope(i, headers)
        try:
            if mode == "timeout":
                await asyncio.wait_for(app(scope, receive, send), 0.01)
            else:
                await app(scope, receive, send)
        except RuntimeError:
            return ("error", None)
        except asyncio.TimeoutError:
            return ("timeout", None)
        return (seen.get("status", "none"), seen.get("retry_after"))

    tasks = [asyncio.ensure_future(one(i, h)) for i, h in enumerate(headers_list)]
    n = len(tasks)
    for _ in range(100000):                                  # wait until every visitor is either refused or admitted
        settled = {i for i, t in enumerate(tasks) if t.done()} | admitted_ids
        if len(settled) >= n:
            break
        await asyncio.sleep(0)
    if mode == "cancel":
        for t in tasks:
            t.cancel()
    elif mode != "timeout":
        gate.set()
    return await asyncio.gather(*tasks, return_exceptions=True)


def _tally(outcomes):
    counts = {"200": 0, "429": 0, "503": 0, "403": 0, "error": 0, "timeout": 0, "cancelled": 0, "other": 0}
    for o in outcomes:
        if isinstance(o, asyncio.CancelledError):
            counts["cancelled"] += 1
        elif isinstance(o, BaseException):
            counts["other"] += 1
        else:
            status = o[0]
            counts[status if status in counts else "other"] += 1
    return counts


def run_public(headers_fn, n, mode="ok", keep_env=False):
    _reset()
    with _clean_env(keep=keep_env):
        outcomes = asyncio.run(_public_burst([headers_fn(i) for i in range(n)], mode))
    counts = _tally(outcomes)
    counts["slots_left"] = IN_FLIGHT.count
    return counts, outcomes


def run_signed_in_burst(n, keep_env=False):
    """n different signed-in accounts call the AI route at the same moment (real threads, two barriers)."""
    _reset()
    start = threading.Barrier(n, timeout=20)
    settle = threading.Barrier(n, timeout=20)
    results = [None] * n

    def worker(i):
        gen = user_ai_guard(current_user=SimpleNamespace(id=f"synthetic-acct-{i:02d}"))
        start.wait()
        admitted = False
        try:
            next(gen)
            admitted = True
            results[i] = "200"
        except HTTPException as e:
            results[i] = str(e.status_code)
        settle.wait()                                        # hold every admitted slot until all attempts are made
        if admitted:
            gen.close()                                      # releases the slot

    with _clean_env(keep=keep_env):
        threads = [threading.Thread(target=worker, args=(i,)) for i in range(n)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(60)
    counts = {"200": 0, "503": 0, "429": 0, "other": 0}
    for r in results:
        counts[r if r in counts else "other"] += 1
    counts["slots_left"] = IN_FLIGHT.count
    return counts


def run_one_account(calls):
    """One signed-in account making sequential calls: the per-account limit, not the slot cap."""
    _reset()
    counts = {"200": 0, "429": 0, "503": 0, "other": 0}
    with _clean_env():
        for _ in range(calls):
            gen = user_ai_guard(current_user=SimpleNamespace(id="synthetic-acct-solo"))
            try:
                next(gen)
                counts["200"] += 1
                gen.close()
            except HTTPException as e:
                key = str(e.status_code)
                counts[key if key in counts else "other"] += 1
    counts["slots_left"] = IN_FLIGHT.count
    return counts


MATRIX_SCENARIOS = [
    ("distinct visitors (edge header)", _visitor_edge, "distinct"),
    ("one shared address (classroom)", _shared_edge, "shared"),
    ("forged X-Forwarded-For, no edge header", _forged_xff, "shared"),
    ("forged CF-Connecting-IP, no CF-Ray", _forged_cf_without_ray, "shared"),
]


def matrix_rows():
    rows = []
    for name, headers_fn, kind in MATRIX_SCENARIOS:
        for n in SIZES:
            counts, _ = run_public(headers_fn, n)
            rows.append((name, n, counts, expected_public(n, kind)))
    for n in SIZES:
        rows.append(("signed-in accounts, one each", n, run_signed_in_burst(n), {"200": min(n, SLOTS), "503": max(0, n - SLOTS), "429": 0}))
    return rows


class PublicBurstTests(unittest.TestCase):
    def assert_matches(self, counts, expected):
        for key, value in expected.items():
            self.assertEqual(counts[key], value, f"{key}: got {counts}")

    def test_distinct_visitors_each_size(self):
        for n in SIZES:
            with self.subTest(users=n):
                counts, _ = run_public(_visitor_edge, n)
                self.assert_matches(counts, expected_public(n, "distinct"))
                self.assertEqual(counts["slots_left"], 0)

    def test_shared_address_each_size(self):
        for n in SIZES:
            with self.subTest(users=n):
                counts, _ = run_public(_shared_edge, n)
                self.assert_matches(counts, expected_public(n, "shared"))
                self.assertEqual(counts["slots_left"], 0)

    def test_busy_responses_carry_retry_guidance(self):
        _, outcomes = run_public(_visitor_edge, 20)
        busy = [o for o in outcomes if isinstance(o, tuple) and o[0] == "503"]
        self.assertEqual(len(busy), 12)
        for _status, retry_after in busy:
            self.assertEqual(retry_after, b"30")

    def test_refusals_carry_retry_guidance(self):
        _, outcomes = run_public(_shared_edge, 20)
        limited = [o for o in outcomes if isinstance(o, tuple) and o[0] == "429"]
        self.assertEqual(len(limited), 10)
        for _status, retry_after in limited:
            self.assertIsNotNone(retry_after)
            self.assertGreater(int(retry_after), 0)

    def test_forged_xff_does_not_create_buckets(self):
        for n in SIZES:
            with self.subTest(users=n):
                counts, _ = run_public(_forged_xff, n)
                self.assert_matches(counts, expected_public(n, "shared"))

    def test_forged_cf_without_ray_is_ignored(self):
        for n in SIZES:
            with self.subTest(users=n):
                counts, _ = run_public(_forged_cf_without_ray, n)
                self.assert_matches(counts, expected_public(n, "shared"))

    def test_slots_are_released_after_ai_errors(self):
        counts, _ = run_public(_visitor_edge, 8, mode="error")
        self.assertEqual(counts["error"], 8)
        self.assertEqual(counts["slots_left"], 0)
        follow_up, _ = run_public(_visitor_edge, 8)            # no slot leaked: a fresh burst of 8 is all admitted
        self.assert_matches(follow_up, {"200": 8, "503": 0})

    def test_slots_are_released_after_cancellation(self):
        counts, _ = run_public(_visitor_edge, 20, mode="cancel")
        self.assertEqual(counts["cancelled"], SLOTS)
        self.assertEqual(counts["slots_left"], 0)
        follow_up, _ = run_public(_visitor_edge, 8)
        self.assert_matches(follow_up, {"200": 8, "503": 0})

    def test_slots_are_released_after_timeouts(self):
        counts, _ = run_public(_visitor_edge, 20, mode="timeout")
        self.assertEqual(counts["timeout"], SLOTS)
        self.assertEqual(counts["slots_left"], 0)
        follow_up, _ = run_public(_visitor_edge, 8)
        self.assert_matches(follow_up, {"200": 8, "503": 0})

    def test_slot_cap_follows_the_setting(self):
        _reset()
        with _clean_env(MAX_CONCURRENT_AI="20"):
            outcomes = asyncio.run(_public_burst([_visitor_edge(i) for i in range(20)]))
        self.assertEqual(_tally(outcomes)["200"], 20)


class PerVisitorRollingLimitTests(unittest.TestCase):
    def test_per_minute_limit_rolls_forward(self):
        lim = abuse_guard.SlidingWindowLimiter()
        rules = rules_from_env("RATE_LIMIT_PUBLIC_IP")
        for t in range(PER_VISITOR_MINUTE):
            self.assertTrue(lim.check("ip:a", rules, now=t)[0])
        allowed, wait = lim.check("ip:a", rules, now=PER_VISITOR_MINUTE)
        self.assertFalse(allowed)
        self.assertGreater(wait, 0)
        self.assertTrue(lim.check("ip:a", rules, now=60)[0], "the first hit ages out after one minute")
        self.assertFalse(lim.check("ip:a", rules, now=60)[0], "the window is full again at the same instant")


class SignedInBurstTests(unittest.TestCase):
    def test_distinct_accounts_each_size(self):
        for n in SIZES:
            with self.subTest(users=n):
                counts = run_signed_in_burst(n)
                self.assertEqual(counts["200"], min(n, SLOTS))
                self.assertEqual(counts["503"], max(0, n - SLOTS))
                self.assertEqual(counts["429"], 0)
                self.assertEqual(counts["slots_left"], 0)

    def test_one_account_hits_its_own_limit_not_the_slot_cap(self):
        counts = run_one_account(PER_ACCOUNT_MINUTE + 2)
        self.assertEqual(counts["200"], PER_ACCOUNT_MINUTE)
        self.assertEqual(counts["429"], 2)
        self.assertEqual(counts["slots_left"], 0)


def settings_probe():
    """Comparison probe for the draft (#385), not a pass/fail check. The same settings are applied to whichever tree is
    checked out; settings a tree does not know are ignored, so the production tree shows its own behaviour."""
    print("edge strict mode, 20 visitors whose requests lack the edge secret header:")
    with mock.patch.dict(os.environ, {"CT_EDGE_SECRET": "probe-secret-value", "CT_EDGE_MODE": "strict"}):
        c, _ = run_public(_visitor_edge, 20, keep_env=True)
    print(f"  200={c['200']} 429={c['429']} 503={c['503']} slots_left={c['slots_left']}")
    print("signed-in aggregate ceiling 50/hour, 60 accounts called one after another:")
    with mock.patch.dict(os.environ, {"RATE_LIMIT_USER_GLOBAL": "50/3600"}):
        c = run_sequential_accounts(60, keep_env=True)
    print(f"  200={c['200']} 429={c['429']} 503={c['503']} slots_left={c['slots_left']}")
    print("signed-in aggregate ceiling 50/hour, 60 accounts at the same moment:")
    with mock.patch.dict(os.environ, {"RATE_LIMIT_USER_GLOBAL": "50/3600"}):
        c = run_signed_in_burst(60, keep_env=True)
    print(f"  200={c['200']} 429={c['429']} 503={c['503']} slots_left={c['slots_left']}")


def run_sequential_accounts(n, keep_env=False):
    """n different signed-in accounts, one call each, one after another (each call releases its slot first)."""
    _reset()
    counts = {"200": 0, "429": 0, "503": 0, "other": 0}
    with _clean_env(keep=keep_env):
        for i in range(n):
            gen = user_ai_guard(current_user=SimpleNamespace(id=f"synthetic-acct-{i:02d}"))
            try:
                next(gen)
                counts["200"] += 1
                gen.close()
            except HTTPException as e:
                key = str(e.status_code)
                counts[key if key in counts else "other"] += 1
    counts["slots_left"] = IN_FLIGHT.count
    return counts


def _print_matrix():
    print(f"{'scenario':<42}{'users':>6}  {'200':>5} {'429':>5} {'503':>5} {'slots_left':>10}  matches first-principles")
    for name, n, counts, expected in matrix_rows():
        ok = all(counts[k] == v for k, v in expected.items()) and counts["slots_left"] == 0
        print(f"{name:<42}{n:>6}  {counts['200']:>5} {counts['429']:>5} {counts['503']:>5} {counts['slots_left']:>10}  "
              f"{'PASS' if ok else 'FAIL'}")


if __name__ == "__main__":
    if "--matrix" in sys.argv:
        _print_matrix()
    elif "--settings-probe" in sys.argv:
        settings_probe()
    else:
        unittest.main(argv=[sys.argv[0]])
