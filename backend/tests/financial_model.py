"""Offline, synthetic model of the AI spend that the request limits can and cannot bound (review aid for issue #424).

Nothing here calls a provider, reads the environment, or holds a real price or budget. Every rate and the budget are
synthetic placeholders. The budget is normalized to 100 units, so every result reads as a percentage of the pilot budget.
Replace the synthetic rates with privately supplied figures only on a local machine, never in this repository.

Two different kinds of protection are modelled and must not be confused:
  * a REQUEST cap (abuse_guard rules) limits how many AI calls are admitted in a window;
  * a DOLLAR protection would limit spend. Nothing in the code enforces that. A request cap converts to dollars only
    through a per-call cost, which this module makes explicit.
"""
import math
from dataclasses import dataclass

SECONDS_PER_DAY = 86_400
DAYS_PER_MONTH = 30
SYNTHETIC_BUDGET_UNITS = 100.0          # normalized: 100 units = 100% of the pilot budget (real figure not supplied)

# Synthetic rates, in budget units per 1,000 tokens. Placeholders only: they are not real prices.
SYNTHETIC_RATE_IN_PER_1K = 0.002
SYNTHETIC_RATE_OUT_PER_1K = 0.014


@dataclass(frozen=True)
class CallProfile:
    """One AI call, described only by synthetic token counts."""
    input_tokens: int = 3_000
    output_tokens: int = 1_000

    def cost(self, rate_in=SYNTHETIC_RATE_IN_PER_1K, rate_out=SYNTHETIC_RATE_OUT_PER_1K) -> float:
        return self.input_tokens / 1000 * rate_in + self.output_tokens / 1000 * rate_out


def max_admitted(rules: list[tuple[int, int]], horizon_seconds: int) -> int:
    """Upper bound on requests admitted in any interval of `horizon_seconds` by a sliding-window limiter with `rules`.

    Any interval of length H splits into ceil(H / W) consecutive windows of length W, and each window admits at most L,
    so the bound is the smallest L * ceil(H / W) over all rules. It is a bound, not a prediction: steady traffic reaches
    it, bursty traffic may not.
    """
    if not rules:
        raise ValueError("no rules: a missing ceiling admits everything, so it has no bound")
    return min(limit * math.ceil(horizon_seconds / window) for limit, window in rules)


def monthly_cost(calls_per_day: float, profile: CallProfile, *, workers: int = 1, restarts_per_day: int = 0,
                 retry_factor: float = 1.0, days: int = DAYS_PER_MONTH) -> float:
    """Spend over `days`. `workers` multiplies the allowance because limit counters are per process.
    `restarts_per_day` adds one fresh allowance per restart, because counters reset on restart.
    `retry_factor` multiplies cost for calls that reach the provider again after a failure."""
    per_day = calls_per_day * workers * (1 + restarts_per_day) * retry_factor
    return per_day * days * profile.cost()


def utilization(monthly: float, budget: float = SYNTHETIC_BUDGET_UNITS) -> float:
    """Monthly spend as a percentage of the (normalized) budget."""
    return monthly / budget * 100


def scenarios(profile: CallProfile | None = None) -> list[dict]:
    """Reproducible threshold scenarios. Each row is plain numbers; nothing here is a real account, traffic or price."""
    p = profile or CallProfile()
    public_day = max_admitted([(300, 3600), (1500, SECONDS_PER_DAY)], SECONDS_PER_DAY)          # RATE_LIMIT_PUBLIC_GLOBAL defaults
    account_day = max_admitted([(10, 60), (60, 3600), (300, SECONDS_PER_DAY)], SECONDS_PER_DAY)  # RATE_LIMIT_USER defaults
    aggregate_day = max_admitted([(50, 60), (400, SECONDS_PER_DAY)], SECONDS_PER_DAY)           # example value used in tests
    rows = [
        ("S1 pilot-like: 20 accounts, 2 flows/day, 3 calls/flow", 20 * 2 * 3, None),
        ("S2 busy legitimate: 50 accounts, 10 flows/day, 3 calls/flow", 50 * 10 * 3, None),
        ("S3 no aggregate, all 50 accounts at their own daily cap", 50 * account_day, None),
        ("S4 aggregate 50/60,400/day, all 50 accounts at cap", min(50 * account_day, aggregate_day), None),
        ("S5 public ceiling fully used, 1 worker", public_day, None),
        ("S6 public ceiling fully used, 3 workers (per-process counters)", public_day, {"workers": 3}),
        ("S7 public ceiling fully used, 1 restart per day", public_day, {"restarts_per_day": 1}),
        ("S8 public ceiling fully used, 30% provider-failure retries", public_day, {"retry_factor": 1.3}),
    ]
    out = []
    for label, calls_day, extra in rows:
        monthly = monthly_cost(calls_day, p, **(extra or {}))
        out.append({"scenario": label, "calls_per_day": calls_day, "monthly_units": round(monthly, 4),
                    "utilization_pct": round(utilization(monthly), 2)})
    return out


def calls_to_exhaust_budget(profile: CallProfile | None = None, budget: float = SYNTHETIC_BUDGET_UNITS) -> int:
    """How many calls one month's whole budget buys at the synthetic per-call cost."""
    return math.floor(budget / (profile or CallProfile()).cost())


def max_calls_per_day_within_budget(profile: CallProfile | None = None, budget: float = SYNTHETIC_BUDGET_UNITS,
                                    days: int = DAYS_PER_MONTH) -> int:
    """The steady daily call count that keeps one month's spend at or under the budget (one worker, no retries)."""
    return math.floor(budget / ((profile or CallProfile()).cost() * days))


def main() -> None:
    p = CallProfile()
    print(f"Synthetic per-call cost: {p.cost():.4f} units ({p.cost() / SYNTHETIC_BUDGET_UNITS * 100:.4f}% of budget)")
    print(f"Calls that exhaust the budget: {calls_to_exhaust_budget(p)}")
    print(f"Steady calls/day that stay within the budget for a month: {max_calls_per_day_within_budget(p)}")
    for row in scenarios(p):
        print(f"{row['utilization_pct']:>9.2f}%  {row['calls_per_day']:>7} calls/day  {row['scenario']}")


if __name__ == "__main__":
    main()
