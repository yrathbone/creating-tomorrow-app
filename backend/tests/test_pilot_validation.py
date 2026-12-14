"""Offline synthetic pilot-validation tests (issue #430). No provider, database, network, member data or real prices."""
import unittest
from datetime import datetime, timedelta, timezone

from tests.budget_model import BudgetLedger, SETTLED, UNKNOWN, period_key
from tests.pilot_validation import (
    JOBS, PROFILES, POLICIES, PUBLIC_QUOTA, START, AlertTracker, Request, generate_demand, price_sensitivity,
    reconcile, release_share, simulate,
)

UTC = timezone.utc
PAID = {"generated_resume": 0.3, "skill_scan": 0.1, "linkedin_build": 0.2, "job_match": 0.1}
COMBINED = {"idle": 10, "active": 10, "dashboard_only": 5, "public_only": 10}


def stream(population=COMBINED, seed=428, **kw):
    return generate_demand(population, seed=seed, **kw)


class DemandGenerationTests(unittest.TestCase):
    def test_same_seed_reproduces_identical_demand(self):
        self.assertEqual(stream(seed=428), stream(seed=428))

    def test_different_seeds_change_arrival_order_not_population(self):
        a, b = stream(seed=428), stream(seed=429)
        self.assertNotEqual([r.key for r in a], [r.key for r in b])
        self.assertEqual(len([r for r in a if not r.retry]) > 0, True)

    def test_idle_registrations_generate_no_paid_demand(self):
        self.assertEqual(stream({"idle": 30}), [])

    def test_public_visitors_only_use_public_paths_and_carry_their_own_identity(self):
        reqs = stream({"public_only": 20})
        self.assertTrue(reqs)
        self.assertTrue(all(r.member.startswith("pub:") for r in reqs))
        self.assertTrue(all(r.job in ("generated_resume", "job_match") for r in reqs))

    def test_late_arrivals_start_only_in_the_last_third(self):
        days = 31
        reqs = stream({"active": 40}, late_fraction=0.5, days=days)
        cutoff = START + timedelta(days=int(days * 2 / 3))
        late = [r for r in reqs if r.late]
        self.assertTrue(late, "expected some late arrivals at late_fraction=0.5")
        self.assertTrue(all(r.at >= cutoff for r in late))

    def test_retries_repeat_an_earlier_key_and_arrive_later(self):
        reqs = stream({"active": 20}, retry_rate=1.0, burst_fraction=0.0)
        firsts = {r.key: r for r in reqs if not r.retry}
        retries = [r for r in reqs if r.retry]
        self.assertTrue(retries)
        self.assertTrue(all(r.key in firsts and r.at > firsts[r.key].at for r in retries))

    def test_bursts_exceed_the_profile_quota(self):
        reqs = stream({"active": 30}, burst_fraction=1.0, retry_rate=0.0)
        per_member_day = {}
        for r in reqs:
            if r.burst:
                k = (r.member, r.job, r.at.date())
                per_member_day[k] = per_member_day.get(k, 0) + 1
        over = [k for k, n in per_member_day.items() if n > PROFILES["3/3"][k[1]]]
        self.assertTrue(over, "a burst should exceed the 3/3 daily quota for some member and job")


class SimulationRuleTests(unittest.TestCase):
    def test_daily_quota_caps_each_member_per_job_per_local_day(self):
        reqs = stream({"active": 20}, retry_rate=0.0)
        out = simulate(reqs, PROFILES["3/3"], POLICIES["unpaced"])
        self.assertLessEqual(out["completions"], sum(PROFILES["3/3"][j] * 31 * 20 for j in JOBS))
        self.assertGreater(out["refusals"].get("daily_quota", 0), 0)
        self.assertEqual(sum(out["completed_by_job"].values()), out["completions"])

    def test_public_visitor_quota_is_one_per_job_per_day(self):
        reqs = stream({"public_only": 15}, retry_rate=0.0, burst_fraction=0.0)
        out = simulate(reqs, PROFILES["10/5"], POLICIES["unpaced"])
        self.assertLessEqual(out["completions"], PUBLIC_QUOTA * 2 * 31 * 15)
        self.assertGreater(out["refusals"].get("daily_quota", 0), 0)

    def test_retries_are_never_charged_twice(self):
        reqs = stream({"active": 20}, retry_rate=1.0)
        out = simulate(reqs, PROFILES["10/5"], POLICIES["unpaced"], prices=PAID)
        admitted_units = sum(PAID[j] * n for j, n in out["completed_by_job"].items())
        self.assertAlmostEqual(out["units_spent"], round(admitted_units, 6), places=5)
        self.assertGreater(out["refusals"].get("daily_quota", 0) + out["completions"], 0)

    def test_refused_attempts_do_not_consume_daily_quota(self):
        # Quota 5. Budget 1.0 (conservation ceiling 0.9) admits 3 x 0.3. Attempts 4-6 are refused on the ceiling.
        # If refusals used up quota, attempt 6 would be refused as daily_quota. It must be refused on budget instead.
        reqs = [Request(START + timedelta(hours=h), f"k{h}", "m1", "active", "generated_resume", False, False, False)
                for h in range(1, 7)]
        out = simulate(reqs, {"generated_resume": 5}, POLICIES["unpaced"], budget=1.0, prices=PAID, days=31)
        self.assertEqual(out["completions"], 3)
        self.assertEqual(out["refusals"].get("conservation_stop"), 3)
        self.assertNotIn("daily_quota", out["refusals"])

    def test_budget_exhaustion_is_reported_by_day(self):
        reqs = stream({"active": 50}, retry_rate=0.0)
        out = simulate(reqs, PROFILES["10/5"], POLICIES["unpaced"], prices=PAID)
        self.assertIsNotNone(out["exhausted_day"])
        self.assertLessEqual(out["units_spent"], 100)

    def test_late_members_are_counted_separately(self):
        reqs = stream({"active": 40}, late_fraction=0.5)
        out = simulate(reqs, PROFILES["5/5"], POLICIES["unpaced"])
        self.assertLessEqual(out["late_members_served"], out["late_members"])
        self.assertGreater(out["late_members"], 0)


class ReleaseAndConservationTests(unittest.TestCase):
    def test_release_schedule_is_20_20_20_30_with_ten_percent_reserve(self):
        self.assertEqual([release_share(d) for d in (1, 7, 8, 14, 15, 21, 22, 31)],
                         [0.2, 0.2, 0.4, 0.4, 0.6, 0.6, 0.9, 0.9])

    def test_paced_committed_units_never_exceed_the_released_share(self):
        reqs = stream({"active": 40}, retry_rate=0.0)
        out = simulate(reqs, PROFILES["10/5"], POLICIES["paced"], prices=PAID)
        for day, cap in ((7, 20), (14, 40), (21, 60), (31, 90)):
            self.assertLessEqual(out["committed_by_day"][day], cap + 1e-6, f"day {day}")
        self.assertGreater(out["refusals"].get("released_later", 0), 0)

    def test_unused_released_balance_rolls_forward_within_the_month(self):
        # One member, 0.5-unit jobs. Day 8 uses only 20 jobs (10 units) of the 40 units released by then, so 30 units
        # are unused. Day 15 asks for 200 jobs. The cumulative cap is 60 units, so day 15 admits (60 - 10) / 0.5 = 100
        # jobs. Without roll-forward it would admit only the 20-unit tranche, i.e. 40 jobs.
        def burst(day, n, tag):
            base = START + timedelta(days=day - 1, hours=12)
            return [Request(base + timedelta(seconds=i), f"{tag}{i}", "m1", "active", "skill_scan", False, False, False)
                    for i in range(n)]
        reqs = burst(8, 20, "a") + burst(15, 200, "b")
        out = simulate(reqs, {"skill_scan": 1000}, POLICIES["paced"], prices={"skill_scan": 0.5}, days=31)
        self.assertEqual(out["committed_by_day"][7], 0.0)
        self.assertEqual(out["committed_by_day"][8], 10.0)
        self.assertEqual(out["committed_by_day"][15], 60.0)
        self.assertEqual(out["completions"], 20 + 100)

    def test_conservation_stops_new_admissions_at_ninety_percent(self):
        reqs = stream({"active": 60}, retry_rate=0.0)
        out = simulate(reqs, PROFILES["10/5"], POLICIES["unpaced"], prices=PAID)
        self.assertLessEqual(out["units_spent"], 90 + 1e-6)
        self.assertGreater(out["refusals"].get("conservation_stop", 0), 0)

    def test_retry_of_admitted_request_is_not_refused_above_conservation(self):
        base = START + timedelta(hours=12)
        first = [Request(base + timedelta(seconds=i), f"k{i}", "m1", "active", "generated_resume", False, False, False)
                 for i in range(400)]  # 400 x 0.3 = 120 units wanted; 90 admissible
        retry = [Request(base + timedelta(hours=1), "k0", "m1", "active", "generated_resume", True, False, False)]
        out = simulate(first + retry, {"generated_resume": 1000}, POLICIES["unpaced"], prices=PAID)
        self.assertEqual(out["completions"], 300)  # 90 / 0.3
        self.assertEqual(out["refusals"].get("conservation_stop"), 100)  # the retry adds no refusal
        self.assertLessEqual(out["units_spent"], 90 + 1e-6)


class PeriodTests(unittest.TestCase):
    def test_period_lengths_of_28_29_30_and_31_days_run_cleanly(self):
        cases = {
            "2027-02": datetime(2027, 2, 1, 6, 0, tzinfo=UTC),  # 28 days
            "2028-02": datetime(2028, 2, 1, 6, 0, tzinfo=UTC),  # 29 days (leap)
            "2027-04": datetime(2027, 4, 1, 5, 0, tzinfo=UTC),  # 30 days; CDT
            "2027-01": datetime(2027, 1, 1, 6, 0, tzinfo=UTC),  # 31 days
        }
        lengths = {"2027-02": 28, "2028-02": 29, "2027-04": 30, "2027-01": 31}
        for name, start in cases.items():
            n = lengths[name]
            reqs = generate_demand({"active": 10}, seed=430, days=n, start=start)
            out = simulate(reqs, PROFILES["5/5"], POLICIES["paced"], days=n, start=start)
            self.assertEqual(len(out["committed_by_day"]), n, name)
            for r in reqs:
                self.assertEqual(period_key(r.at), name)

    def test_chicago_month_boundaries_follow_local_midnight_across_dst(self):
        # 1 Nov 2026: DST ends at 2:00 CDT (07:00 UTC), so local midnight is still CDT (05:00 UTC).
        self.assertEqual(period_key(datetime(2026, 11, 1, 4, 59, tzinfo=UTC)), "2026-10")
        self.assertEqual(period_key(datetime(2026, 11, 1, 5, 0, tzinfo=UTC)), "2026-11")
        # 1 Feb 2027: local midnight is CST (06:00 UTC); 31 Jan 22:30 CST is still January.
        self.assertEqual(period_key(datetime(2027, 2, 1, 5, 59, tzinfo=UTC)), "2027-01")
        self.assertEqual(period_key(datetime(2027, 2, 1, 6, 0, tzinfo=UTC)), "2027-02")
        # 1 Apr 2027: DST started 14 March, so local midnight is CDT (05:00 UTC).
        self.assertEqual(period_key(datetime(2027, 4, 1, 4, 59, tzinfo=UTC)), "2027-03")
        self.assertEqual(period_key(datetime(2027, 4, 1, 5, 0, tzinfo=UTC)), "2027-04")

    def test_release_day_uses_local_calendar_not_utc(self):
        # 2027-02-01 04:30 UTC is 31 Jan 22:30 CST: day 31 (share 90%), not day 1 of February.
        req = Request(datetime(2027, 2, 1, 4, 30, tzinfo=UTC), "x", "m1", "active", "skill_scan", False, False, False)
        out = simulate([req], {"skill_scan": 5}, POLICIES["paced"], prices={"skill_scan": 0.1}, days=31,
                       start=datetime(2027, 1, 1, 6, 0, tzinfo=UTC))
        self.assertEqual(out["completions"], 1)
        self.assertAlmostEqual(out["committed_by_day"][31], 0.1)  # recorded on local day 31 (31 Jan), not UTC day 32


class AlertTests(unittest.TestCase):
    T0 = datetime(2027, 1, 10, 12, 0, tzinfo=UTC)

    def test_each_threshold_is_raised_once_per_period(self):
        t = AlertTracker(budget=100)
        self.assertEqual([a["threshold"] for a in t.observe("2027-01", 60, self.T0)], [50])
        self.assertEqual([a["threshold"] for a in t.observe("2027-01", 80, self.T0)], [75])
        self.assertEqual(t.observe("2027-01", 80, self.T0), [])
        self.assertEqual(t.observe("2027-01", 79, self.T0), [])
        self.assertEqual([a["threshold"] for a in t.observe("2027-01", 100, self.T0)], [90, 100])
        self.assertEqual([a["threshold"] for a in t.observe("2027-02", 55, self.T0)], [50])

    def test_critical_100_percent_escalates_immediately_even_if_acknowledged(self):
        t = AlertTracker(budget=100)
        (alert,) = [a for a in t.observe("2027-01", 100, self.T0) if a["threshold"] == 100]
        self.assertEqual(alert["escalated"], "critical_immediate")
        t.ack(alert, self.T0)
        self.assertEqual(len(t.escalations), 1)

    def test_unacknowledged_warnings_escalate_only_after_24_hours(self):
        t = AlertTracker(budget=100)
        (warn,) = t.observe("2027-01", 50, self.T0)
        t.deliver(warn, True, self.T0)
        t.check_unacknowledged(self.T0 + timedelta(hours=23))
        self.assertIsNone(warn["escalated"])
        t.check_unacknowledged(self.T0 + timedelta(hours=24))
        self.assertEqual(warn["escalated"], "unacknowledged_24h")

    def test_acknowledged_warning_is_not_escalated(self):
        t = AlertTracker(budget=100)
        t.observe("2027-01", 50, self.T0)
        warn = next(a for a in t.observe("2027-01", 75, self.T0) if a["threshold"] == 75)
        t.deliver(warn, True, self.T0)
        t.ack(warn, self.T0 + timedelta(hours=2))
        t.check_unacknowledged(self.T0 + timedelta(days=3))
        self.assertIsNone(warn["escalated"])

    def test_failed_delivery_escalates_after_three_attempts(self):
        t = AlertTracker(budget=100)
        warn = next(a for a in t.observe("2027-01", 90, self.T0) if a["threshold"] == 90)
        t.deliver(warn, False, self.T0)
        t.deliver(warn, False, self.T0)
        self.assertIsNone(warn["escalated"])
        t.deliver(warn, False, self.T0)
        self.assertEqual(warn["escalated"], "delivery_failed")


class ReconciliationTests(unittest.TestCase):
    def ledger_with(self, *settled, unknown=(), held=()):
        led = BudgetLedger(budget=100, prices={"generated_resume": 0.3})
        for i, units in enumerate(settled):
            res, _ = led.reserve(f"s{i}", "m1", "generated_resume", START + timedelta(hours=1))
            led.settle(res.id, units)
        for i in range(len(unknown)):
            res, _ = led.reserve(f"u{i}", "m1", "generated_resume", START + timedelta(hours=1))
            led.mark_unknown(res.id)
        for i in range(len(held)):
            led.reserve(f"h{i}", "m1", "generated_resume", START + timedelta(hours=1))
        return led

    def test_clean_month_with_matching_usage_allows_close(self):
        led = self.ledger_with(0.3, 0.2)
        r = reconcile(led, "2027-01", provider_units=0.5)
        self.assertTrue(r["close_allowed"])
        self.assertEqual(r["variance"], 0.0)

    def test_unknown_reservation_blocks_close(self):
        led = self.ledger_with(0.3, unknown=[1])
        r = reconcile(led, "2027-01", provider_units=0.3)
        self.assertFalse(r["close_allowed"])
        self.assertEqual(len(r["unknown"]), 1)

    def test_in_flight_reservation_blocks_close(self):
        led = self.ledger_with(0.3, held=[1])
        self.assertFalse(reconcile(led, "2027-01", provider_units=0.3)["close_allowed"])

    def test_variance_above_tolerance_blocks_close_and_overrun_is_listed(self):
        led = self.ledger_with(0.3)
        r = reconcile(led, "2027-01", provider_units=2.0)
        self.assertFalse(r["close_allowed"])
        self.assertEqual(r["variance"], 1.7)
        led2 = self.ledger_with(0.45)
        self.assertEqual(len(reconcile(led2, "2027-01", provider_units=0.45)["overruns"]), 1)


class SensitivityAndCohortTests(unittest.TestCase):
    def test_higher_prices_never_increase_completions(self):
        reqs = stream({"active": 40}, retry_rate=0.0)
        rows = price_sensitivity(reqs, PROFILES["10/5"], POLICIES["unpaced"])
        completions = [r["completions"] for r in rows]
        self.assertEqual(completions, sorted(completions, reverse=True))

    def test_cohort_totals_add_up_and_idle_cohort_has_no_demand(self):
        reqs = stream(COMBINED)
        out = simulate(reqs, PROFILES["5/5"], POLICIES["paced"])
        self.assertNotIn("idle", out["by_cohort"])
        self.assertEqual(sum(row["completed"] for row in out["by_cohort"].values()), out["completions"])
        self.assertEqual(sum(row["demand"] for row in out["by_cohort"].values()), out["demand_keys"])

    def test_both_policies_respect_the_ninety_unit_ceiling_on_the_same_stream(self):
        # Completion counts are not ordered by policy: both policies spend against the same ceiling, but the job mix
        # admitted differs. The guarantee tested here is the unit ceiling, not a completion ordering.
        reqs = stream(COMBINED)
        unpaced = simulate(reqs, PROFILES["10/5"], POLICIES["unpaced"], prices=PAID)
        paced = simulate(reqs, PROFILES["10/5"], POLICIES["paced"], prices=PAID)
        self.assertLessEqual(unpaced["units_spent"], 90 + 1e-6)
        self.assertLessEqual(paced["units_spent"], 90 + 1e-6)


if __name__ == "__main__":
    unittest.main()
