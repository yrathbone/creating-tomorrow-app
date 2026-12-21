"""Offline tests for the synthetic persistent-budget model (issue #428). No provider, database, network or real prices."""
import threading
import unittest
from datetime import datetime, timezone

from tests.budget_model import (
    BUDGET_UNITS, HELD, RELEASED, SETTLED, UNKNOWN, BudgetLedger, DailyAllowance, FairQueue, Refused,
    period_key, simulate_month,
)

NOON = datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc)


def ledger(budget=1.0, prices=None):
    return BudgetLedger(budget=budget, prices=prices or {"generated_resume": 0.3, "skill_scan": 0.1})


class AdmissionTests(unittest.TestCase):
    def test_default_budget_is_100_normalized_units(self):
        self.assertEqual(BudgetLedger().budget, BUDGET_UNITS)
        self.assertEqual(BUDGET_UNITS, 100)

    def test_reserves_maximum_before_any_provider_call(self):
        led = ledger()
        res, new = led.reserve("k1", "m1", "generated_resume", NOON)
        self.assertTrue(new)
        self.assertEqual(res.state, HELD)
        self.assertAlmostEqual(led.committed("2026-12"), 0.3)

    def test_refuses_when_next_maximum_would_exceed_budget(self):
        led = ledger(budget=1.0)
        for i in range(3):  # 3 x 0.3 = 0.9 admitted
            led.reserve(f"k{i}", "m1", "generated_resume", NOON)
        with self.assertRaises(Refused) as cm:
            led.reserve("k3", "m1", "generated_resume", NOON)  # 0.9 + 0.3 > 1.0
        self.assertEqual(cm.exception.code, "budget_exhausted")
        self.assertEqual(len(led.reservations), 3)  # the refused request left no reservation behind

    def test_retry_with_same_idempotency_key_is_not_charged_twice(self):
        led = ledger()
        first, new1 = led.reserve("same", "m1", "generated_resume", NOON)
        second, new2 = led.reserve("same", "m1", "generated_resume", NOON)
        self.assertTrue(new1)
        self.assertFalse(new2)
        self.assertEqual(first.id, second.id)
        self.assertAlmostEqual(led.committed("2026-12"), 0.3)

    def test_missing_price_fails_closed(self):
        led = BudgetLedger(prices={"generated_resume": None})
        with self.assertRaises(Refused) as cm:
            led.reserve("k", "m1", "generated_resume", NOON)
        self.assertEqual(cm.exception.code, "price_unavailable")
        with self.assertRaises(Refused):
            led.reserve("k2", "m1", "unlisted_job", NOON)
        self.assertEqual(led.reservations, {})

    def test_naive_datetime_is_rejected(self):
        with self.assertRaises(ValueError):
            period_key(datetime(2026, 12, 10, 12, 0))


class OutcomeTests(unittest.TestCase):
    def test_release_frees_headroom_only_for_a_call_never_sent(self):
        led = ledger(budget=0.3)
        res, _ = led.reserve("k", "m1", "generated_resume", NOON)
        led.release(res.id)
        self.assertEqual(res.state, RELEASED)
        self.assertAlmostEqual(led.headroom("2026-12"), 0.3)
        with self.assertRaises(ValueError):
            led.release(res.id)

    def test_settlement_to_lower_actual_frees_the_difference(self):
        led = ledger()
        res, _ = led.reserve("k", "m1", "generated_resume", NOON)
        led.settle(res.id, 0.12)
        self.assertEqual(res.state, SETTLED)
        self.assertFalse(res.overrun)
        self.assertAlmostEqual(led.committed("2026-12"), 0.12)

    def test_overrun_above_maximum_is_kept_and_flagged(self):
        led = ledger()
        res, _ = led.reserve("k", "m1", "generated_resume", NOON)
        led.settle(res.id, 0.45)
        self.assertTrue(res.overrun)
        self.assertAlmostEqual(led.committed("2026-12"), 0.45)  # not hidden; reduces what is left

    def test_unknown_outcome_counts_at_full_maximum_and_needs_evidence(self):
        led = ledger()
        res, _ = led.reserve("k", "m1", "generated_resume", NOON)
        led.mark_unknown(res.id)  # timeout or crash after the call may have been sent
        self.assertEqual(res.state, UNKNOWN)
        self.assertAlmostEqual(led.committed("2026-12"), 0.3)
        self.assertEqual(led.missing_evidence(), [res.id])

    def test_reconciling_an_unknown_reservation_clears_missing_evidence(self):
        led = ledger()
        res, _ = led.reserve("k", "m1", "generated_resume", NOON)
        led.mark_unknown(res.id)
        led.settle(res.id, 0.2)  # provider usage later found for this request
        self.assertEqual(led.missing_evidence(), [])
        self.assertAlmostEqual(led.committed("2026-12"), 0.2)


class PeriodTests(unittest.TestCase):
    def test_month_rolls_over_at_local_midnight_not_utc_midnight(self):
        # America/Chicago is UTC-6 in winter: local midnight on 1 January 2027 is 06:00 UTC.
        self.assertEqual(period_key(datetime(2027, 1, 1, 5, 59, tzinfo=timezone.utc)), "2026-12")
        self.assertEqual(period_key(datetime(2027, 1, 1, 6, 0, tzinfo=timezone.utc)), "2027-01")

    def test_in_flight_call_is_charged_to_the_month_it_was_reserved_in(self):
        led = ledger(budget=1.0)
        res, _ = led.reserve("k", "m1", "generated_resume", datetime(2026, 12, 31, 20, 0, tzinfo=timezone.utc))
        led.mark_unknown(res.id)  # still in flight when the month turns
        self.assertEqual(res.period, "2026-12")
        self.assertAlmostEqual(led.committed("2026-12"), 0.3)
        self.assertEqual(led.committed("2027-01"), 0.0)  # the new month starts with full headroom

    def test_new_month_has_fresh_headroom(self):
        led = ledger(budget=0.3)
        led.reserve("k1", "m1", "generated_resume", datetime(2026, 12, 31, 20, 0, tzinfo=timezone.utc))
        res, new = led.reserve("k2", "m1", "generated_resume", datetime(2027, 1, 2, 12, 0, tzinfo=timezone.utc))
        self.assertTrue(new)
        self.assertEqual(res.period, "2027-01")


class RestartAndConcurrencyTests(unittest.TestCase):
    def test_restart_keeps_held_and_unknown_reservations_counted(self):
        led = ledger(budget=1.0)
        a, _ = led.reserve("a", "m1", "generated_resume", NOON)
        b, _ = led.reserve("b", "m2", "generated_resume", NOON)
        led.mark_unknown(b.id)
        restored = BudgetLedger.restore(led.snapshot())
        self.assertAlmostEqual(restored.committed("2026-12"), 0.6)
        again, new = restored.reserve("a", "m1", "generated_resume", NOON)  # a retry after restart
        self.assertFalse(new)
        self.assertEqual(again.id, a.id)

    def test_competing_workers_never_exceed_the_budget(self):
        led = BudgetLedger(budget=10.0, prices={"generated_resume": 0.3})
        admitted, refused = [], []
        barrier = threading.Barrier(60)

        def worker(i):
            barrier.wait()
            try:
                led.reserve(f"w{i}", f"m{i}", "generated_resume", NOON)
                admitted.append(i)
            except Refused:
                refused.append(i)

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(60)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(len(admitted), 33)  # floor(10 / 0.3)
        self.assertLessEqual(led.committed("2026-12"), 10.0 + 1e-9)
        self.assertEqual(len(admitted) + len(refused), 60)


class QueueTests(unittest.TestCase):
    def test_queue_is_bounded_in_total_and_per_member(self):
        q = FairQueue(max_total=3, max_per_member=2)
        q.enqueue("a", "j1", "skill_scan", 0)
        q.enqueue("a", "j2", "skill_scan", 0)
        with self.assertRaises(Refused) as cm:
            q.enqueue("a", "j3", "skill_scan", 0)
        self.assertEqual(cm.exception.code, "member_queue_full")
        q.enqueue("b", "j4", "skill_scan", 0)
        with self.assertRaises(Refused) as cm:
            q.enqueue("c", "j5", "skill_scan", 0)
        self.assertEqual(cm.exception.code, "queue_full")

    def test_dispatch_rotates_between_members(self):
        q = FairQueue(max_total=10, max_per_member=3)
        for j in ("a1", "a2"):
            q.enqueue("a", j, "skill_scan", 0)
        q.enqueue("b", "b1", "skill_scan", 0)
        led = BudgetLedger(budget=100, prices={"skill_scan": 0.1})
        order = [q.dispatch_next(1, led, NOON)[0] for _ in range(3)]
        self.assertEqual(order, ["a", "b", "a"])
        self.assertIsNone(q.dispatch_next(1, led, NOON))

    def test_budget_is_rechecked_at_dispatch_with_no_spend_for_refused_jobs(self):
        q = FairQueue()
        q.enqueue("a", "j1", "skill_scan", 0)
        led = BudgetLedger(budget=0.0, prices={"skill_scan": 0.1})  # budget spent since enqueue
        self.assertIsNone(q.dispatch_next(1, led, NOON))
        self.assertEqual(led.reservations, {})

    def test_jobs_that_waited_past_ttl_are_dropped_without_spend(self):
        q = FairQueue(ttl_seconds=60)
        q.enqueue("a", "j1", "skill_scan", 0)
        led = BudgetLedger(budget=100, prices={"skill_scan": 0.1})
        self.assertIsNone(q.dispatch_next(120, led, NOON))
        self.assertEqual(led.reservations, {})

    def test_cancel_removes_only_that_members_job(self):
        q = FairQueue()
        q.enqueue("a", "j1", "skill_scan", 0)
        q.enqueue("b", "j2", "skill_scan", 0)
        self.assertTrue(q.cancel("a", "j1"))
        self.assertFalse(q.cancel("a", "j1"))
        self.assertEqual(len(q), 1)


class DailyAllowanceTests(unittest.TestCase):
    def test_daily_quota_is_per_member_per_local_day(self):
        allow = DailyAllowance({"generated_resume": 2})
        for _ in range(2):
            allow.check("m1", "generated_resume", "d1")
            allow.count("m1", "generated_resume", "d1")
        with self.assertRaises(Refused) as cm:
            allow.check("m1", "generated_resume", "d1")
        self.assertEqual(cm.exception.code, "daily_quota")
        allow.check("m1", "generated_resume", "d2")  # next day, fresh quota
        allow.check("m2", "generated_resume", "d1")  # another member is unaffected

    def test_check_without_count_does_not_use_up_the_quota(self):
        # A budget refusal happens after check() and before count(): the member keeps today's quota.
        allow = DailyAllowance({"skill_scan": 1})
        for _ in range(5):
            allow.check("m1", "skill_scan", "d1")
        allow.count("m1", "skill_scan", "d1")
        with self.assertRaises(Refused):
            allow.check("m1", "skill_scan", "d1")


class MonthSimulationTests(unittest.TestCase):
    QUOTA = {"generated_resume": 5, "skill_scan": 5}

    def test_simulation_is_deterministic_and_never_overspends(self):
        a = simulate_month(8, self.QUOTA, seed=428)
        b = simulate_month(8, self.QUOTA, seed=428)
        self.assertEqual(a, b)
        self.assertLessEqual(a["units_spent"], BUDGET_UNITS)

    def test_more_members_exhaust_the_budget_no_later(self):
        days = {n: simulate_month(n, self.QUOTA, days=31)["exhausted_on_day"] for n in (5, 8, 10, 20, 50)}
        present = [d for d in days.values() if d is not None]
        self.assertTrue(present, "expected exhaustion at 20 or 50 members in this synthetic setup")
        exhausted_sizes = [n for n in (5, 8, 10, 20, 50) if days[n] is not None]
        self.assertEqual(exhausted_sizes, sorted(exhausted_sizes))
        self.assertEqual(exhausted_sizes[-1], 50)
        # Larger pilots never exhaust later than smaller ones.
        seq = [days[n] or 32 for n in (5, 8, 10, 20, 50)]
        self.assertEqual(seq, sorted(seq, reverse=True))

    def test_daily_quota_binds_for_heavy_members(self):
        out = simulate_month(1, {"generated_resume": 2}, heaviness=1.0, days=10)
        self.assertLessEqual(out["completions"], 2 * 10)
        self.assertGreater(out["refused"]["daily_quota"], 0)

    def test_late_joiners_get_nothing_once_the_budget_is_spent_before_they_arrive(self):
        # Seed 428: the budget is spent on day 18, before the late group (the first half of 20 members) becomes active on day 20.
        out = simulate_month(20, self.QUOTA, heaviness=0.3, late_joiners=0.5, days=31)
        self.assertLessEqual(out["units_spent"], BUDGET_UNITS)
        self.assertEqual(out["exhausted_on_day"], 18)
        self.assertEqual(out["members_with_any"], 10)  # only the early half completed anything


if __name__ == "__main__":
    unittest.main()
