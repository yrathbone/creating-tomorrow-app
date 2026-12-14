"""Offline, synthetic pilot validation for the persistent AI budget (issue #430).

Test-only. Builds on backend/tests/budget_model.py (#428). Nothing here is imported by the application,
nothing calls a provider, touches a database, reads member data or uses a real price. Every cost is a
normalized synthetic placeholder and every population is generated.

Corrections to the #428 forecast:
  * Demand is generated ONCE per (population, seed) and does not depend on quota or policy. Each profile and
    policy is applied to the identical request stream (common random numbers), so a difference between
    profiles is caused by the policy, not by a different draw of demand.
  * Arrival order comes from random timestamps within each day, so it changes with the seed.
  * Retries reuse an earlier idempotency key. The ledger must return the original reservation for them.

Not modeled (see docs/PILOT-VALIDATION-430.md): provider failures and unknown outcomes during a run,
per-address limits in abuse_guard.py, PostgreSQL, real latency, real prices, and real provider billing.
"""
from __future__ import annotations

import random
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from tests.budget_model import (
    BUDGET_UNITS, DEFAULT_TZ, SETTLED, SYNTHETIC_MAX_UNITS, UNKNOWN, BudgetLedger, Refused, period_key,
)

JOBS = tuple(SYNTHETIC_MAX_UNITS)  # generated_resume, skill_scan, linkedin_build, job_match
PUBLIC_QUOTA = 1  # per public visitor, per job, per local day. Assumption; public limits live in abuse_guard.py.

# Signed-in daily quotas per member per job. "5/5" and "10/5" are resumes/scans per day; LinkedIn (1) and
# AI matches (3) are held the same in every profile so the only difference between profiles is stated here.
PROFILES = {
    "5/5": {"generated_resume": 5, "skill_scan": 5, "linkedin_build": 1, "job_match": 3},
    "10/5": {"generated_resume": 10, "skill_scan": 5, "linkedin_build": 1, "job_match": 3},
    "3/3": {"generated_resume": 3, "skill_scan": 3, "linkedin_build": 1, "job_match": 3},
}

# Cumulative share of the monthly budget released by local day of month: 20/20/20/30 on days 1/8/15/22.
# The 10% reserve is never released to new admissions. Released-but-unused balances roll forward, because the
# limit is cumulative and only committed units count against it.
RELEASE_SCHEDULE = ((1, 0.20), (8, 0.40), (15, 0.60), (22, 0.90))
CONSERVATION_SHARE = 0.90  # new paid admissions stop at 90% committed; the last 10% is kept for settlement work

THRESHOLDS = (50, 75, 90, 100)
ESCALATE_UNACKNOWLEDGED_AFTER = timedelta(hours=24)
DELIVERY_ATTEMPTS = 3
START = datetime(2027, 1, 1, 6, 0, tzinfo=timezone.utc)  # 00:00 America/Chicago, 1 January 2027 (CST, UTC-6)

COHORTS = {
    "idle": {"jobs": (), "p_active": 0.0, "max_intent": 0, "public": False},  # registered, never uses a paid tool
    "active": {"jobs": JOBS, "p_active": 0.6, "max_intent": 8, "public": False},
    "dashboard_only": {"jobs": ("skill_scan", "job_match"), "p_active": 0.4, "max_intent": 6, "public": False},
    "public_only": {"jobs": ("generated_resume", "job_match"), "p_active": 0.3, "max_intent": 2, "public": True},
}

POPULATIONS = {
    "idle_registrations": {"idle": 30},
    "active_members": {"active": 10},
    "idle_vs_active": {"idle": 20, "active": 10},
    "dashboard_only": {"dashboard_only": 20},
    "public_only": {"public_only": 20},
    "combined": {"idle": 10, "active": 10, "dashboard_only": 5, "public_only": 10},
}


@dataclass(frozen=True)
class Policy:
    name: str
    paced: bool


POLICIES = {"unpaced": Policy("unpaced", False), "paced": Policy("paced", True)}


@dataclass(frozen=True)
class Request:
    at: datetime  # UTC arrival time
    key: str  # idempotency key; a retry repeats the key of the attempt it retries
    member: str  # signed-in member id, or "pub:..." for a public visitor
    cohort: str
    job: str
    retry: bool
    burst: bool  # part of an above-quota burst
    late: bool  # member's first activity falls in the last third of the period


def release_share(day_of_month: int) -> float:
    share = 0.0
    for day, cumulative in RELEASE_SCHEDULE:
        if day_of_month >= day:
            share = cumulative
    return share


def generate_demand(population: dict, *, seed: int, days: int = 31, start: datetime = START,
                    late_fraction: float = 0.2, burst_fraction: float = 0.1, retry_rate: float = 0.05,
                    visitors_per_network: int = 4) -> list[Request]:
    """Synthetic arrivals for a population. Independent of quota and policy; reproducible from `seed`."""
    rng = random.Random(seed)
    late_from = int(days * 2 / 3)
    requests: list[Request] = []
    for cohort, count in population.items():
        spec = COHORTS[cohort]
        for i in range(count):
            person = f"pub:{cohort}-{i:03d}" if spec["public"] else f"{cohort}-{i:03d}"
            late = rng.random() < late_fraction
            first_day = late_from if late else 0
            burst_day = rng.randrange(first_day, days) if rng.random() < burst_fraction else None
            if not spec["jobs"]:
                continue
            for day in range(first_day, days):
                if day != burst_day and rng.random() >= spec["p_active"]:
                    continue
                day_start = start + timedelta(days=day)
                burst = day == burst_day
                for job in spec["jobs"]:
                    attempts = rng.randint(0, spec["max_intent"])
                    if burst:
                        attempts += 2 * spec["max_intent"]
                    for k in range(attempts):
                        at = day_start + timedelta(seconds=rng.randrange(86400))
                        key = f"{person}:{day}:{job}:{k}"
                        requests.append(Request(at, key, person, cohort, job, False, burst, late))
                        if rng.random() < retry_rate:
                            # keep a retry inside its own local day so every request belongs to this period
                            retry_at = min(at + timedelta(seconds=rng.randint(1, 900)), day_start + timedelta(seconds=86399))
                            requests.append(Request(retry_at, key, person, cohort, job, True, burst, late))
    requests.sort(key=lambda r: (r.at, r.key, r.retry))
    return requests


def simulate(requests: list[Request], profile: dict, policy: Policy, *, budget: float = BUDGET_UNITS,
             prices: dict | None = None, tz: str = DEFAULT_TZ, days: int = 31, start: datetime = START) -> dict:
    """Apply one quota profile and one release policy to a fixed request stream. Conservative: each admitted
    call settles at its maximum, so units_spent is an upper bound on synthetic spend."""
    prices = dict(SYNTHETIC_MAX_UNITS) if prices is None else dict(prices)
    zone = ZoneInfo(tz)
    ledger = BudgetLedger(budget=budget, tz=tz, prices=prices)
    conservation_ceiling = CONSERVATION_SHARE * budget
    first_local_day = start.astimezone(zone).date()

    used: dict[tuple, int] = {}
    admitted: dict[str, str] = {}
    refusals: dict[str, int] = {}
    cohort_refusals: dict[str, int] = {}
    completed_by_job = {j: 0 for j in JOBS}
    committed_by_day: dict[int, float] = {}
    exhausted_day = None
    period = None
    seen_keys: dict[str, Request] = {}

    def refuse(code: str, req: Request) -> None:
        refusals[code] = refusals.get(code, 0) + 1
        cohort_refusals[req.cohort] = cohort_refusals.get(req.cohort, 0) + 1

    for req in requests:
        seen_keys.setdefault(req.key, req)
        if req.key in admitted:  # retry of an admitted request: idempotent, no charge, no new quota use
            continue
        local = req.at.astimezone(zone)
        period = period_key(req.at, tz)
        day_index = (local.date() - first_local_day).days + 1  # 1-based day of the budget period
        quota = PUBLIC_QUOTA if req.member.startswith("pub:") else profile.get(req.job, 0)
        if used.get((req.member, req.job, local.date().isoformat()), 0) >= quota:
            refuse("daily_quota", req)
            continue
        maximum = prices.get(req.job)
        if maximum is None:
            refuse("price_unavailable", req)
            continue
        limits = {"budget_exhausted": budget, "conservation_stop": conservation_ceiling}
        if policy.paced:
            limits["released_later"] = budget * release_share(local.day)
        code, limit = min(limits.items(), key=lambda kv: kv[1])
        committed = ledger.committed(period)
        if committed + maximum > limit + 1e-9:
            refuse(code, req)
            if code in ("budget_exhausted", "conservation_stop") and exhausted_day is None:
                exhausted_day = day_index  # first day new paid admissions stop for budget reasons
            continue
        try:
            res, _ = ledger.reserve(req.key, req.member, req.job, req.at)
        except Refused as exc:  # ledger is the final gate; its refusal is recorded, never bypassed
            refuse(exc.code, req)
            continue
        ledger.settle(res.id, res.max_units)
        admitted[req.key] = res.id
        used[(req.member, req.job, local.date().isoformat())] = used.get((req.member, req.job, local.date().isoformat()), 0) + 1
        completed_by_job[req.job] += 1
        committed_by_day[day_index] = ledger.committed(period)

    # Committed units change only on admission, so carry the last value forward through each day.
    running = 0.0
    for d in range(1, days + 1):
        running = committed_by_day.get(d, running)
        committed_by_day[d] = running

    demand_keys = set(seen_keys)
    by_cohort: dict[str, dict] = {}
    members_seen: dict[str, set] = {}
    members_served: dict[str, set] = {}
    late_members: set = set()
    late_served: set = set()
    for key, req in seen_keys.items():
        row = by_cohort.setdefault(req.cohort, {"demand": 0, "completed": 0})
        row["demand"] += 1
        members_seen.setdefault(req.cohort, set()).add(req.member)
        if req.late:
            late_members.add(req.member)
        if key in admitted:
            row["completed"] += 1
            members_served.setdefault(req.cohort, set()).add(req.member)
            if req.late:
                late_served.add(req.member)
    for cohort, row in by_cohort.items():
        row["unmet"] = row["demand"] - row["completed"]
        row["members"] = len(members_seen[cohort])
        row["members_served"] = len(members_served.get(cohort, set()))

    signed_served = {m for served in members_served.values() for m in served if not m.startswith("pub:")}
    visitors_served = {m for served in members_served.values() for m in served if m.startswith("pub:")}
    return {
        "policy": policy.name,
        "completions": sum(completed_by_job.values()),
        "completed_by_job": completed_by_job,
        "members_served": len(signed_served),
        "visitors_served": len(visitors_served),
        "demand_keys": len(demand_keys),
        "unmet_keys": len(demand_keys) - sum(completed_by_job.values()),
        "refusals": refusals,
        "cohort_refusals": cohort_refusals,
        "exhausted_day": exhausted_day,
        "units_spent": round(sum(r.actual_units for r in ledger.reservations.values() if r.state == SETTLED), 6),
        "committed_by_day": committed_by_day,
        "by_cohort": by_cohort,
        "late_members": len(late_members),
        "late_members_served": len(late_served),
        "ledger": ledger,
    }


def scenario_matrix(seeds=(428, 429, 430, 431, 432), days: int = 31) -> dict:
    """Every population x profile x policy, over several seeds. Demand is generated once per population and seed."""
    out: dict = {}
    for pop_name, population in POPULATIONS.items():
        for seed in seeds:
            requests = generate_demand(population, seed=seed, days=days)
            for prof_name, profile in PROFILES.items():
                for policy in POLICIES.values():
                    result = simulate(requests, profile, policy, days=days)
                    result.pop("ledger")
                    out.setdefault((pop_name, prof_name, policy.name), []).append(result)
    return out


def price_sensitivity(requests: list[Request], profile: dict, policy: Policy,
                      multipliers=(0.5, 1.0, 1.5, 2.0), **kwargs) -> list[dict]:
    """Scale every normalized maximum by each multiplier and rerun the same stream."""
    rows = []
    for m in multipliers:
        prices = {job: round(cost * m, 6) for job, cost in SYNTHETIC_MAX_UNITS.items()}
        result = simulate(requests, profile, policy, prices=prices, **kwargs)
        rows.append({"multiplier": m, "completions": result["completions"],
                     "members_served": result["members_served"], "exhausted_day": result["exhausted_day"],
                     "units_spent": result["units_spent"]})
    return rows


class AlertTracker:
    """Founder-only alerts. Each (period, threshold) is raised once, delivery is retried, and escalation follows
    the rule: 100% is critical and escalates immediately; other thresholds escalate if unacknowledged after 24 h."""

    def __init__(self, budget: float = BUDGET_UNITS):
        self.budget = budget
        self._alerts: dict[tuple, dict] = {}
        self.escalations: list[dict] = []

    def observe(self, period: str, committed: float, at: datetime) -> list[dict]:
        pct = 100.0 * committed / self.budget
        raised = []
        for threshold in THRESHOLDS:
            if pct + 1e-9 >= threshold and (period, threshold) not in self._alerts:
                alert = {"period": period, "threshold": threshold, "raised_at": at, "attempts": 0,
                         "delivered": False, "acked_at": None, "escalated": None}
                self._alerts[(period, threshold)] = alert
                raised.append(alert)
                if threshold == 100:
                    self._escalate(alert, at, "critical_immediate")
        return raised

    def deliver(self, alert: dict, ok: bool, at: datetime) -> None:
        alert["attempts"] += 1
        if ok:
            alert["delivered"] = True
            alert["delivered_at"] = at
        elif alert["attempts"] >= DELIVERY_ATTEMPTS:
            self._escalate(alert, at, "delivery_failed")

    def ack(self, alert: dict, at: datetime) -> None:
        if alert["acked_at"] is None:
            alert["acked_at"] = at

    def check_unacknowledged(self, now: datetime) -> None:
        for alert in self._alerts.values():
            if alert["acked_at"] is None and alert["escalated"] is None and now - alert["raised_at"] >= ESCALATE_UNACKNOWLEDGED_AFTER:
                self._escalate(alert, now, "unacknowledged_24h")

    def _escalate(self, alert: dict, at: datetime, reason: str) -> None:
        if alert["escalated"] is None:
            alert["escalated"] = reason
            alert["escalated_at"] = at
            self.escalations.append({"period": alert["period"], "threshold": alert["threshold"], "reason": reason})


def reconcile(ledger: BudgetLedger, period: str, provider_units: float, tolerance: float = 0.5) -> dict:
    """Compare ledger settlement with synthetic provider usage for a period. Close is blocked by any unknown or
    still-held reservation, or by a variance above tolerance. Clearing needs evidence or a founder decision."""
    rows = [r for r in ledger.reservations.values() if r.period == period]
    settled = round(sum(r.actual_units for r in rows if r.state == SETTLED), 6)
    unknown = sorted(r.id for r in rows if r.state == UNKNOWN)
    held = sorted(r.id for r in rows if r.state == "held")
    overruns = sorted(r.id for r in rows if r.state == SETTLED and r.overrun)
    variance = round(provider_units - settled, 6)
    return {
        "settled_units": settled,
        "provider_units": provider_units,
        "variance": variance,
        "unknown": unknown,
        "held": held,
        "overruns": overruns,
        "close_allowed": not unknown and not held and abs(variance) <= tolerance,
    }
