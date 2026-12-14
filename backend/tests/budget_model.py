"""Offline, synthetic model of a persistent monthly AI budget (issue #428).

Test-only. Nothing here is imported by the application, and nothing here calls a provider.

What it models, in the public record's units (the monthly AI budget is 100 normalized units):
  * a ledger that admits a paid AI call only after an atomic reservation of its conservative maximum cost;
  * idempotent reservations, so a retry of the same request cannot be charged twice;
  * settlement to the provider's reported usage, release only when the call was never sent, and an
    "unknown" state (counted at the full maximum) for timeouts, crashes and lost responses;
  * monthly periods in a configured time zone; a call belongs to the period in which it was reserved;
  * fail-closed behaviour when a price is missing;
  * snapshot and restore, to show that held and unknown reservations survive a restart;
  * a bounded, per-member round-robin queue whose budget is rechecked at dispatch;
  * a deterministic month simulation for pilot-demand forecasts.

What it does NOT model: PostgreSQL row locking, transaction isolation, real prices, real provider
usage reports, or the hosting platform. Those guarantees are untested here; see the design document.
The ledger uses one process-wide lock to stand in for the atomic conditional update that PostgreSQL
would need. Every cost figure below is a synthetic placeholder, not a price.
"""
from __future__ import annotations

import random
import threading
from dataclasses import dataclass, asdict
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

BUDGET_UNITS = 100
DEFAULT_TZ = "America/Chicago"  # assumption: the founder's local zone; a founder decision, not a verified setting

# Synthetic conservative maximum cost per paid action, in units. Placeholders for shape only.
SYNTHETIC_MAX_UNITS = {
    "generated_resume": 0.30,
    "skill_scan": 0.10,
    "linkedin_build": 0.20,
    "job_match": 0.10,
}

HELD, SETTLED, RELEASED, UNKNOWN = "held", "settled", "released", "unknown"


class Refused(Exception):
    """A request the ledger or queue turns away before any provider call. `code` says why."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def period_key(now_utc: datetime, tz: str = DEFAULT_TZ) -> str:
    """The budget month a UTC instant falls in, judged on the local calendar of `tz`."""
    if now_utc.tzinfo is None:
        raise ValueError("naive datetime: pass an aware UTC datetime")
    local = now_utc.astimezone(ZoneInfo(tz))
    return f"{local.year:04d}-{local.month:02d}"


@dataclass
class Reservation:
    id: str
    idem_key: str
    member: str
    job: str
    period: str
    max_units: float
    state: str = HELD
    actual_units: float | None = None
    overrun: bool = False


class BudgetLedger:
    def __init__(self, budget: float = BUDGET_UNITS, tz: str = DEFAULT_TZ, prices: dict | None = None):
        self._lock = threading.Lock()
        self.budget = budget
        self.tz = tz
        self.prices = dict(SYNTHETIC_MAX_UNITS) if prices is None else dict(prices)
        self.reservations: dict[str, Reservation] = {}
        self._by_idem: dict[str, str] = {}
        self._seq = 0

    # --- accounting -------------------------------------------------------
    def committed(self, period: str) -> float:
        """Units that count against the budget in `period`: held and unknown at their maximum, settled at actual."""
        total = 0.0
        for r in self.reservations.values():
            if r.period != period:
                continue
            if r.state in (HELD, UNKNOWN):
                total += r.max_units
            elif r.state == SETTLED:
                total += r.actual_units
        return round(total, 6)

    def headroom(self, period: str) -> float:
        return round(self.budget - self.committed(period), 6)

    # --- admission ---------------------------------------------------------
    def reserve(self, idem_key: str, member: str, job: str, now_utc: datetime) -> tuple[Reservation, bool]:
        """Reserve the conservative maximum before any provider call. Returns (reservation, is_new).

        A repeated idem_key returns the original reservation and charges nothing new.
        """
        with self._lock:
            if idem_key in self._by_idem:
                return self.reservations[self._by_idem[idem_key]], False
            if job not in self.prices or self.prices[job] is None:
                raise Refused("price_unavailable")  # fail closed: no price, no paid call
            period = period_key(now_utc, self.tz)
            maximum = float(self.prices[job])
            if self.committed(period) + maximum > self.budget + 1e-9:
                raise Refused("budget_exhausted")
            self._seq += 1
            res = Reservation(id=f"r{self._seq}", idem_key=idem_key, member=member, job=job, period=period, max_units=maximum)
            self.reservations[res.id] = res
            self._by_idem[idem_key] = res.id
            return res, True

    # --- outcomes ----------------------------------------------------------
    def release(self, res_id: str) -> None:
        """Only for a call that was never sent. Frees the reservation."""
        with self._lock:
            r = self.reservations[res_id]
            if r.state != HELD:
                raise ValueError(f"cannot release a {r.state} reservation")
            r.state = RELEASED

    def settle(self, res_id: str, actual_units: float) -> None:
        """Record the provider's reported usage. A figure above the maximum is kept and flagged, never hidden."""
        with self._lock:
            r = self.reservations[res_id]
            if r.state not in (HELD, UNKNOWN):
                raise ValueError(f"cannot settle a {r.state} reservation")
            r.actual_units = round(float(actual_units), 6)
            r.overrun = r.actual_units > r.max_units + 1e-9
            r.state = SETTLED

    def mark_unknown(self, res_id: str) -> None:
        """Timeout, crash or lost response after the call may have been sent. Counted at the full maximum."""
        with self._lock:
            r = self.reservations[res_id]
            if r.state == HELD:
                r.state = UNKNOWN

    def missing_evidence(self) -> list[str]:
        """Ids of reservations still unknown: they need reconciliation against provider usage before close."""
        return sorted(r.id for r in self.reservations.values() if r.state == UNKNOWN)

    # --- restart -----------------------------------------------------------
    def snapshot(self) -> dict:
        return {
            "budget": self.budget,
            "tz": self.tz,
            "prices": dict(self.prices),
            "seq": self._seq,
            "reservations": [asdict(r) for r in self.reservations.values()],
        }

    @classmethod
    def restore(cls, snap: dict) -> "BudgetLedger":
        ledger = cls(budget=snap["budget"], tz=snap["tz"], prices=snap["prices"])
        ledger._seq = snap["seq"]
        for row in snap["reservations"]:
            r = Reservation(**row)
            ledger.reservations[r.id] = r
            ledger._by_idem[r.idem_key] = r.id
        return ledger


# --- fair daily use and waiting queue ----------------------------------------
class DailyAllowance:
    """Per-member daily quota of paid completions. Counts only completions the ledger admitted."""

    def __init__(self, per_day: dict[str, int]):
        self.per_day = dict(per_day)  # job -> completions per member per local day
        self._used: dict[tuple, int] = {}

    def check(self, member: str, job: str, local_day: str) -> None:
        """Refuse before reserving if the member has used today's quota for this job."""
        if self._used.get((member, job, local_day), 0) >= self.per_day.get(job, 0):
            raise Refused("daily_quota")

    def count(self, member: str, job: str, local_day: str) -> None:
        """Call only after the ledger admitted the job, so refused attempts do not use up the quota."""
        key = (member, job, local_day)
        self._used[key] = self._used.get(key, 0) + 1


class FairQueue:
    """Bounded waiting queue with per-member limits and round-robin dispatch. Budget is rechecked at dispatch."""

    def __init__(self, max_total: int = 50, max_per_member: int = 2, ttl_seconds: int = 120):
        self.max_total = max_total
        self.max_per_member = max_per_member
        self.ttl = ttl_seconds
        self._order: list[str] = []  # member rotation
        self._jobs: dict[str, list[tuple[str, float, str]]] = {}  # member -> [(job_id, enqueued_at, job)]
        self._lock = threading.Lock()

    def __len__(self) -> int:
        return sum(len(v) for v in self._jobs.values())

    def enqueue(self, member: str, job_id: str, job: str, now_ts: float) -> None:
        with self._lock:
            if len(self) >= self.max_total:
                raise Refused("queue_full")  # backpressure: refuse now, say "try again"
            mine = self._jobs.setdefault(member, [])
            if len(mine) >= self.max_per_member:
                raise Refused("member_queue_full")  # one member cannot take the whole queue
            if member not in self._order:
                self._order.append(member)
            mine.append((job_id, now_ts, job))

    def cancel(self, member: str, job_id: str) -> bool:
        with self._lock:
            mine = self._jobs.get(member, [])
            before = len(mine)
            self._jobs[member] = [t for t in mine if t[0] != job_id]
            self._drop_empty(member)
            return len(self._jobs.get(member, [])) < before

    def _drop_empty(self, member: str) -> None:
        if not self._jobs.get(member):
            self._jobs.pop(member, None)
            if member in self._order:
                self._order.remove(member)

    def dispatch_next(self, now_ts: float, ledger: BudgetLedger, now_utc: datetime, prefix: str = "q"):
        """Pick the next member in rotation whose job is still fresh, and reserve for it.

        Returns (member, job_id, reservation), or None when nothing is dispatchable. A job that has waited
        longer than ttl is dropped with no spend. A job the budget now refuses is dropped with no spend.
        """
        with self._lock:
            while self._order:
                member = self._order.pop(0)
                mine = self._jobs.get(member, [])
                while mine:
                    job_id, enqueued, job = mine.pop(0)
                    if now_ts - enqueued > self.ttl:
                        continue  # expired while waiting
                    try:
                        res, _ = ledger.reserve(f"{prefix}:{member}:{job_id}", member, job, now_utc)
                    except Refused:
                        continue  # budget recheck at dispatch: refused, no spend
                    if mine:
                        self._order.append(member)  # member keeps their place in rotation
                    else:
                        self._jobs.pop(member, None)
                    return member, job_id, res
                self._jobs.pop(member, None)
            return None


# --- deterministic month simulation -------------------------------------------
def simulate_month(users: int, quota: dict[str, int], heaviness: float = 1.0, days: int = 31,
                   budget: float = BUDGET_UNITS, prices: dict | None = None, seed: int = 428,
                   late_joiners: float = 0.0, tz: str = DEFAULT_TZ) -> dict:
    """Synthetic forecast. Each member, each day, attempts each job a random number of times, up to
    2 x quota x heaviness (heaviness 1.0 = people who try to use everything; 0.3 = typical).
    The daily quota and the ledger decide what runs. Cost is the conservative maximum, so units_spent
    is an upper bound on the synthetic spend. `late_joiners` is the fraction of members who arrive
    in the last third of the month.
    """
    rng = random.Random(seed)
    prices = dict(SYNTHETIC_MAX_UNITS) if prices is None else prices
    ledger = BudgetLedger(budget=budget, tz=tz, prices=prices)
    allowance = DailyAllowance(quota)
    jobs = [j for j in quota if quota[j] > 0]
    start = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)
    late_from = int(days * 2 / 3)
    done = {m: 0 for m in range(users)}
    refused = {"budget_exhausted": 0, "daily_quota": 0}
    exhausted_day = None
    for day in range(days):
        local_day = f"d{day}"
        now = start + timedelta(days=day)
        for m in range(users):
            if m < users * late_joiners and day < late_from:
                continue  # a late joiner has no activity before the last third
            for job in jobs:
                attempts = rng.randint(0, max(1, round(2 * quota[job] * heaviness)))
                for _ in range(attempts):
                    try:
                        allowance.check(f"m{m}", job, local_day)
                    except Refused:
                        refused["daily_quota"] += 1
                        continue
                    try:
                        res, _ = ledger.reserve(f"sim:{m}:{day}:{job}:{len(ledger.reservations)}", f"m{m}", job, now)
                    except Refused as e:
                        refused[e.code] = refused.get(e.code, 0) + 1
                        if e.code == "budget_exhausted" and exhausted_day is None:
                            exhausted_day = day + 1
                        continue
                    ledger.settle(res.id, res.max_units)
                    allowance.count(f"m{m}", job, local_day)
                    done[m] += 1
    counts = list(done.values())
    total = sum(counts)
    jain = (total ** 2) / (users * sum(c * c for c in counts)) if total and users else 0.0
    return {
        "users": users,
        "completions": total,
        "members_with_any": sum(1 for c in counts if c),
        "units_spent": round(sum(r.actual_units for r in ledger.reservations.values() if r.state == SETTLED), 3),
        "exhausted_on_day": exhausted_day,
        "refused": refused,
        "jain_fairness": round(jain, 3),
    }
