"""Financial safeguards, synthetic validation (issue #424).

Offline only: no provider call, no real price, budget or account. It checks three things:
  1. the offline cost model's arithmetic;
  2. that the model's admission bound matches the real limiter (abuse_guard.SlidingWindowLimiter) under a simulated clock;
  3. the RATE_LIMIT_USER_GLOBAL boundary, fairness, restart and per-process behaviour that the existing suites do not cover.
Characterization tests (named *_is_a_known_gap) pin current behaviour that is a gap for spend, so a future fix must
change them on purpose. They are not approval of that behaviour.
"""
import os
import unittest
from unittest import mock

import abuse_guard
from abuse_guard import PUBLIC_GLOBAL_KEY, SlidingWindowLimiter, aggregate_user_rules, edge_config_problems
from tests import financial_model as fm

DAY = fm.SECONDS_PER_DAY


class ModelArithmeticTests(unittest.TestCase):
    def test_a_synthetic_call_costs_its_token_rates(self):
        self.assertAlmostEqual(fm.CallProfile(3_000, 1_000).cost(rate_in=0.002, rate_out=0.014), 0.02)

    def test_a_bound_takes_the_tightest_window(self):
        # 300 per hour allows 7,200 a day; 1,500 per day is tighter, so the day rule binds
        self.assertEqual(fm.max_admitted([(300, 3600), (1500, DAY)], DAY), 1500)
        # with a loose day rule the hourly rule binds: 300 x 24 hours
        self.assertEqual(fm.max_admitted([(300, 3600), (100_000, DAY)], DAY), 7200)

    def test_a_missing_ceiling_has_no_bound_and_is_refused(self):
        with self.assertRaises(ValueError):
            fm.max_admitted([], DAY)

    def test_monthly_spend_multiplies_workers_restarts_and_retries(self):
        p = fm.CallProfile()  # 0.02 units per call
        self.assertAlmostEqual(fm.monthly_cost(100, p), 60.0)               # 100/day x 30 x 0.02
        self.assertAlmostEqual(fm.monthly_cost(100, p, workers=3), 180.0)   # per-process counters
        self.assertAlmostEqual(fm.monthly_cost(100, p, restarts_per_day=1), 120.0)
        self.assertAlmostEqual(fm.monthly_cost(100, p, retry_factor=1.3), 78.0)

    def test_budget_thresholds_are_derived_not_assumed(self):
        p = fm.CallProfile()
        self.assertEqual(fm.calls_to_exhaust_budget(p), 5000)
        self.assertEqual(fm.max_calls_per_day_within_budget(p), 166)  # 100 / (0.02 x 30), rounded down
        self.assertEqual(fm.utilization(60.0), 60.0)

    def test_scenarios_are_reproducible(self):
        self.assertEqual(fm.scenarios(), fm.scenarios())

    def test_the_request_cap_alone_does_not_keep_spend_under_budget(self):
        # With the synthetic rates, one fully used public day, sustained for a month, exceeds the budget many times over.
        by_label = {row["scenario"][:2]: row for row in fm.scenarios()}
        self.assertLess(by_label["S1"]["utilization_pct"], 100)
        self.assertGreater(by_label["S5"]["utilization_pct"], 100)
        self.assertGreater(by_label["S3"]["utilization_pct"], by_label["S4"]["utilization_pct"])  # aggregate helps


class ModelMatchesRealLimiterTests(unittest.TestCase):
    """The bound is only useful if the real limiter agrees with it. Simulated clock, no sleeping."""

    def _admitted_within(self, rules, horizon, arrival_every_seconds):
        lim = SlidingWindowLimiter()
        admitted = 0
        t = 0.0
        while t < horizon:
            if lim.check(PUBLIC_GLOBAL_KEY, rules, now=t)[0]:
                admitted += 1
            t += arrival_every_seconds
        return admitted

    def test_the_day_rule_binds_at_the_model_bound(self):
        rules = [(300, 3600), (1500, DAY)]
        admitted = self._admitted_within(rules, DAY, arrival_every_seconds=10)  # 8,640 arrivals
        self.assertEqual(admitted, fm.max_admitted(rules, DAY))
        self.assertEqual(admitted, 1500)

    def test_the_hour_rule_binds_at_the_model_bound(self):
        rules = [(300, 3600), (100_000, DAY)]
        six_hours = 6 * 3600
        admitted = self._admitted_within(rules, six_hours, arrival_every_seconds=1)  # steady, faster than the hourly rule
        self.assertEqual(admitted, fm.max_admitted(rules, six_hours))
        self.assertEqual(admitted, 1800)  # 300 per hour x 6 hours


class UserGlobalBoundaryTests(unittest.TestCase):
    """RATE_LIMIT_USER_GLOBAL at its edges. Startup refuses explicit malformed text; runtime never applies it."""

    def _env(self, value):
        return mock.patch.dict(os.environ, {"RATE_LIMIT_USER_GLOBAL": value})

    def test_the_smallest_valid_ceiling_is_one_per_second(self):
        with self._env("1/1"):
            self.assertEqual(aggregate_user_rules(), [(1, 1)])
            self.assertEqual(edge_config_problems(), [])

    def test_zero_limits_or_windows_are_refused_at_startup_and_not_applied(self):
        for bad in ("0/1", "1/0", "0/0"):
            with self.subTest(value=bad), self._env(bad):
                self.assertIsNone(aggregate_user_rules())
                problems = edge_config_problems()
                self.assertEqual(len(problems), 1)
                self.assertIn("RATE_LIMIT_USER_GLOBAL", problems[0])
                self.assertNotIn(bad, problems[0])

    def test_very_large_but_well_formed_values_are_accepted(self):
        with self._env("1000000000/86400"):
            self.assertEqual(aggregate_user_rules(), [(1_000_000_000, 86_400)])
            self.assertEqual(edge_config_problems(), [])

    def test_malformed_shapes_are_refused_and_never_applied(self):
        for bad in ("50/60,", "50", "50/60/5", "abc", "-1/60", "50//60", ",50/60"):
            with self.subTest(value=bad), self._env(bad):
                self.assertIsNone(aggregate_user_rules())
                self.assertTrue(edge_config_problems(), bad)

    def test_surrounding_spaces_around_a_valid_value_are_tolerated_consistently(self):
        with self._env("  50/60 , 400/86400 "):
            self.assertEqual(aggregate_user_rules(), [(50, 60), (400, 86_400)])
            self.assertEqual(edge_config_problems(), [])

    def test_whitespace_only_is_an_explicit_value_refused_at_startup(self):
        with self._env("   "):
            self.assertIsNone(aggregate_user_rules())
            self.assertTrue(any("RATE_LIMIT_USER_GLOBAL" in p for p in edge_config_problems()))


class AccountFairnessTests(unittest.TestCase):
    """The aggregate is shared by every account, so one busy account can use it all."""

    ACCOUNT_RULES = [(3, 60)]
    AGGREGATE = [(3, 60)]

    def _admit(self, lim, account, now):
        scopes = [("account", f"user:{account}", self.ACCOUNT_RULES), ("aggregate", abuse_guard.AGGREGATE_USER_KEY, self.AGGREGATE)]
        return lim.admit(scopes, now=now)

    def test_a_refused_second_account_is_charged_nothing(self):
        lim = SlidingWindowLimiter()
        for t in (0, 1, 2):
            self.assertEqual(self._admit(lim, "A", t), ("ok", 0))
        outcome, wait = self._admit(lim, "B", 3)
        self.assertEqual(outcome, "aggregate")
        self.assertGreater(wait, 0)
        self.assertNotIn("user:B", lim._hits)  # B's own allowance is untouched

    def test_one_busy_account_can_hold_the_shared_ceiling_for_a_whole_window_is_a_known_gap(self):
        lim = SlidingWindowLimiter()
        for t in (0, 1, 2):
            self._admit(lim, "A", t)
        # every other account is refused for as long as A's three hits are inside the window
        for other in ("B", "C", "D"):
            self.assertEqual(self._admit(lim, other, 30)[0], "aggregate", other)
        self.assertEqual(self._admit(lim, "B", 61)[0], "ok")  # they recover only once A's hits age out


class PerProcessCounterTests(unittest.TestCase):
    """Counters live in memory, one set per process. These pin that, since a restart or a second worker grants a new allowance."""

    def test_a_restart_grants_a_fresh_allowance_is_a_known_gap(self):
        rules = [(3, DAY)]
        before = SlidingWindowLimiter()
        for t in range(3):
            self.assertTrue(before.check(PUBLIC_GLOBAL_KEY, rules, now=t)[0])
        self.assertFalse(before.check(PUBLIC_GLOBAL_KEY, rules, now=4)[0])
        after_restart = SlidingWindowLimiter()  # a new process starts with an empty table
        self.assertTrue(after_restart.check(PUBLIC_GLOBAL_KEY, rules, now=5)[0])

    def test_two_workers_each_admit_the_full_ceiling_is_a_known_gap(self):
        rules = [(3, DAY)]
        workers = [SlidingWindowLimiter(), SlidingWindowLimiter()]  # one independent counter table per worker process
        admitted = 0
        for worker in workers:
            admitted += sum(worker.check(PUBLIC_GLOBAL_KEY, rules, now=t)[0] for t in range(10))
        self.assertEqual(admitted, 6)  # 2 x the single-process ceiling


class SharedPublicCeilingTests(unittest.TestCase):
    def test_one_visitor_exhausting_the_public_ceiling_refuses_another_visitor(self):
        lim = SlidingWindowLimiter()
        ip_rules, global_rules = [(100, 60)], [(2, 60)]

        def admit(ip):
            return lim.admit([("ip", f"ip:{ip}", ip_rules), ("global", PUBLIC_GLOBAL_KEY, global_rules)], now=0)

        self.assertEqual(admit("203.0.113.1"), ("ok", 0))
        self.assertEqual(admit("203.0.113.2"), ("ok", 0))
        self.assertEqual(admit("203.0.113.3")[0], "global")  # a third, unrelated visitor is refused by the shared ceiling


if __name__ == "__main__":
    unittest.main()
