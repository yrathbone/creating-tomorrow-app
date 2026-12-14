# Persistent AI budget, fair daily use, waiting queue and founder reporting (#428)

**Status: proposed design, offline model and tests only. No runtime change. Not approved, not merged, not deployed.**
Units are the public normalized scale (monthly AI budget = 100 units). Every cost in this repository is a synthetic placeholder, not a price. Real amounts, real bills and the mapping from dollars to units belong in the private operations record.

## 1. Revisions compared (exact)

| Item | Revision | Relation | Verified here |
|---|---|---|---|
| `main` | `75e650c679f181720112eebd35058013bc81f502` | base of this PR | yes (checked out) |
| Production source | `ffeceb6f03b97798890bf9083fb641e821f589b9` | diverged from `main`: merge base `9ddb536`; live is 2 commits ahead (`7d09854` #398, `ffeceb6` #399, both spotlight files only), `main` is 4 commits ahead | yes (GitHub compare) |
| Draft #385 | `34eb0c3745c5149d38714a6798ad6438d18dd952` | RC on `main`; contains `backend/abuse_guard.py` changes (strict edge mode, signed-in aggregate ceiling) | PR body and head read; not re-run |
| Draft #426 (#423, capacity) | `af6fd561ff5b883b6f0d34e92358eee992b72231` | based on `main` | PR body read; not re-run |
| Draft #427 (#424, financial) | `7bd20c8b323599693e0c164b8a167ce6caf9b2e1` | based on #385 head `34eb0c3` | PR body read; not re-run |

**Integration gap, verified:** the budget-relevant files (`backend/abuse_guard.py`, `backend/ai_status.py`, `backend/career/routes.py`) are identical between production `ffeceb6` and `main`. The only production-only files are two spotlight files and their tests. Any budget change must therefore be made on the reconciled line (`main` plus the approved RC), and the production-only spotlight commits must be preserved during that reconciliation (the queue already flags this).

## 2. Paid workflows (verified by reading `main`)

- **Signed-in AI routes** (guarded by `user_ai_guard`, a per-account in-memory rate limit): `skills-tidy-suggest`, `resume-start`, `resume-discover`, `job-compare`, `job-keyword-check`, `job-discover`, `job-build-resume`, `build-general-resume`, `skill-scan`, `linkedin-build`. That is 10 routes in `backend/career/routes.py`.
- **Public AI paths** (per-address and global in-memory limits in `PUBLIC_AI_PATHS`): `/api/analyze`, `/api/refine`, `/api/elevate-start`, `/api/elevate-discover`, `/api/elevate-finalize`, `/api/profile-review`, `/api/prepare`, `/api/scratch-entry`, `/api/scratch-finalize`.
- **Not paid, by reading the code:** `/job-fit` (deterministic), `/linkedin-skill-compare` (deterministic), `/skill-scan-save` (stores results only), `/api/recap`, `/api/spotlight-recap`, `/api/generate` (document builders). Free editing, saved downloads and educational access stay outside the budget.
- **Non-member provider call:** `backend/ai_health.py` makes a probe request. Whether it runs at startup or on a schedule was not verified here. It must be budgeted as a separate, bounded system category or excluded by a stated rule.
- **Existing controls and their limits:** `ai_status.py` pauses AI steps after a provider spend-limit or billing refusal, but the pause is a process-local variable. It is lost on restart and not shared across workers. `RATE_LIMIT_*` counters are also per process. Neither is a spend control.

## 3. Budget model: what it guarantees (and what it does not)

Implemented as an offline model in `backend/tests/budget_model.py` (test-only, no application import).

1. **Admission before any provider call.** `reserve()` books the conservative maximum cost for the job type. A request whose maximum would exceed the remaining headroom is refused with no provider call and no reservation.
2. **Idempotency.** Each paid request carries an idempotency key (member, job, client request id). A retry returns the original reservation and charges nothing new.
3. **Settlement.** On success the reservation settles to the provider's reported usage. A figure above the maximum is kept and flagged (`overrun`), never hidden; it reduces the headroom that remains.
4. **Release only when never sent.** `release()` is allowed only for a reservation whose call was never dispatched.
5. **Unknown outcomes stay counted.** A timeout, crash or lost response marks the reservation `unknown`. It counts at the full maximum until reconciled against provider usage. `missing_evidence()` lists these for the monthly reconciliation.
6. **Periods.** A month is judged on the calendar of a configured time zone. The default in the model is `America/Chicago` (**assumption; founder decision**). A reservation belongs to the period in which it was reserved, so an in-flight call at rollover is charged to the old month.
7. **Fail closed.** A missing or null price refuses the call (`price_unavailable`). An unavailable ledger should refuse paid calls while free features keep working. This is a design rule, not yet implemented.
8. **Restart.** The ledger snapshot preserves held and unknown reservations and their idempotency keys; a retry after restart is not charged again.
9. **Competing workers.** The model uses one process-wide lock. A 60-thread race against a budget of 10 admits exactly 33 reservations of 0.3 units.

**Hard-cap claim: what can be said.** The ledger enforces a ceiling on its own reservations: committed units (held and unknown at maximum, settled at actual) never exceed the budget for calls that pass through `reserve()`. It is **not** a guarantee on the provider invoice. Spend can exceed the ceiling if: a provider charges above the maximum (overrun is flagged, not prevented); a call is made outside `reserve()`; prices change mid-month; or a request is billed but its reservation was lost. A provider-side spend limit would be a second, separate control; its existence and setting are **not verified** here.

## 4. Daily per-member use and the waiting queue

- **Daily quota** counts admitted completions only, per member, per job, per local day. A refused attempt does not use up quota (tested).
- **Queue:** bounded (synthetic defaults: 50 total, 2 per member, 120 s wait). Round-robin across members so one member cannot take the queue. Refused when full (`queue_full` / `member_queue_full`), with a "try again" answer and `Retry-After`.
- **Budget recheck at dispatch.** A queued job is reserved only when it is dispatched. If the budget is now spent, it is dropped with no spend. Expired jobs are dropped with no spend.
- **Cancellation** removes a queued job. A job already in flight cannot be un-spent; it becomes `unknown` until the provider answers or times out.
- **Per-member isolation:** a member's queue entries, quota and reservations are keyed by account, not by network address. Shared-network address limits remain in `abuse_guard.py`; they are not changed here.
- **Bursts and recovery:** the model covers rotation and refusal; burst and recovery behavior under real concurrency is covered by the capacity simulation in #426 and is **not re-verified** here.

## 5. Forecast (synthetic; one process; conservative maximum cost)

Synthetic maximum costs (units): resume 0.30, skill scan 0.10, LinkedIn build 0.20, job match 0.10. Budget 100. Each member, each day, attempts each job between 0 and 2 × quota × heaviness times (heaviness 1.0 = people who try to use everything; 0.3 = typical). Seed 428. 31 days.

Scenarios:
- **A:** 5 generated resumes + 5 scans per day.
- **B:** 10 generated resumes + 5 scans per day.
- **C (lower cost):** 3 generated resumes + 3 scans per day.

| Scenario | Heaviness | 5 users | 8 users | 10 users | 20 users | 50 users |
|---|---|---|---|---|---|---|
| A | 1.0 | 504 done; exhausted day 14 | 504; day 9 | 504; day 7 | 504; day 4 | 504; day 2 |
| B | 1.0 | 438; day 9 | 438; day 6 | 438; day 5 | 438; day 3 | 438; day 1; **only 41 of 50 members got anything; fairness index 0.73** |
| C | 1.0 | 504; day 24 | 504; day 15 | 504; day 12 | 504; day 6 | 504; day 3 |
| A | 0.3 | 89 units; no exhaustion | 512; day 22 | 512; day 18 | 512; day 9 | 512; day 4 |
| B | 0.3 | 430; day 21 | 430; day 13 | 430; day 11 | 430; day 6 | 430; day 3 |
| C | 0.3 | 315; no exhaustion | 500; no exhaustion | 504; day 26 | 504; day 13 | 504; day 6 |

Reading the table:
- Under heavy use, the **budget** binds before the quota does, so the total completions barely change between 5 and 10 resumes. The quota mainly changes **who** is served. The 5- vs 10-resume choice does not buy more total access at this budget.
- Exhaustion arrives earlier as the pilot grows. At 50 heavy users, the budget is gone by day 1–3 in every scenario.
- A late-month arrival loses out if the budget is already spent. In a test (20 members, half arriving in the last third, typical use) none of the late group completed anything.
- These numbers show shape, not cost. They must be re-run with the founder's private budget and the verified price table before any quota is chosen.
- In the simulation, `daily_quota` refusals stop accruing once the budget is spent, because attempts refused by the budget do not consume quota. Compare `budget_exhausted` counts across sizes, not `daily_quota` counts.

## 6. Founder reporting, reconciliation and alerts

Design only; nothing is scheduled.

- **Aggregate only, no personal data:** committed units and percentage of budget; units by job type; completions, refusals (by code), failed and unknown counts; overrun count; source freshness timestamp; forecast exhaustion day. No member identifiers, no text, no request contents.
- **Alerts at 50%, 75%, 90% and 100%.** Each threshold fires once per period, keyed by (period, threshold), so a repeated check does not resend (deduplication). A failed delivery is retried, and an unacknowledged alert is escalated after a stated interval (value to be set by the founder).
- **Conservation at 90% (proposal):** the daily quota per member is reduced (to at least one per job); new paid admissions stop at 90 units, leaving the last 10 units for in-flight and retry work; free features are unaffected. At 100% the ceiling is enforced in the ledger, and new paid commitments are refused even if no message is read.
- **Monthly reconciliation:** compare ledger settled units with the provider's usage report for the period. Report variance, unknown reservations (`missing_evidence`), and overruns. Each exception is listed once in a short digest. Missing evidence blocks closing the month until resolved or accepted by the founder.
- **Separation:** website usage (members, visits, counts) is reported separately from operating costs (provider and hosting spend). Neither report contains member content.
- **No automatic top-ups.** Raising the budget is a founder action.

## 7. Untested guarantees (must be verified before any claim)

- PostgreSQL atomicity: the model uses a Python lock. A real implementation needs a conditional update or row lock on the period row, with a tested isolation level. **Not tested here.** The 24 PostgreSQL suites are skipped without a disposable database.
- Crash between provider response and settlement; clock skew; time zone database updates.
- Provider billing semantics: whether failed or truncated calls are billed; whether usage reports are timely and complete; whether retries are billed separately.
- Multi-worker and restart behavior on the hosting platform (worker count not verified).
- Real latency and provider rate limits under load (capacity simulation #426 is one process with mocked AI).

## 8. Retention and privacy

The reservation table holds a member key, a job type, units and a state. That is new stored data about members. AGENTS.md section 5 requires a stated retention rule before it is stored. **The 30-day retention-policy decision remains on hold**; this design stores nothing and proposes no deletion job. Options for the founder: store a keyed hash of the member id; tie deletion to account deletion; or keep only aggregate counts.

## 9. Founder decisions required

1. The monthly budget amount and the time zone for rollover (the model assumes `America/Chicago`).
2. Daily quota: 5 vs 10 generated resumes (or the lower option C). The forecast says the budget, not the quota, sets total access at this size.
3. Conservation at 90%: whether to reduce quotas, pause new paid starts, or both.
4. Whether to add a provider-side spend limit as a second, independent control (its current setting is unverified).
5. The member-key storage choice and its retention rule (section 8). The 30-day hold stays in force.
6. The escalation interval for unacknowledged alerts.

## 10. Proposed follow-up PR plan (each small, each off by default, each needs its own founder approval to merge or deploy)

1. **Ledger schema and migration.** Tables for period and reservation, with a unique index on the idempotency key. Tests against a disposable PostgreSQL only. No behavior change.
2. **Admission wrapper.** Route the 10 signed-in and 9 public AI paths through `reserve()` / `settle()` behind a flag that defaults to off. Fix the fail-closed rule for a missing price.
3. **Bounded fair queue** with per-member isolation, dispatch-time recheck and cancellation, behind the same flag.
4. **Aggregate reporting and reconciliation** (no scheduler; the founder enables any schedule).
5. **Member-facing copy for limits and reset**, submitted for founder approval before use.

## 11. What was run for this document

- `python3 -m unittest tests.test_budget_model`: 27 tests, OK (offline, synthetic, no provider).
- `python3 -m unittest discover -s tests -t .` from `backend/`, on this branch: 1038 tests, OK, 24 skipped (PostgreSQL, no disposable database configured).
- `node --test backend/tests/frontend/*.test.js`: 476 pass, 0 fail.
- Not run: the #385, #426 and #427 branches themselves (their results are reported by their authors, not re-verified); PostgreSQL; any provider call; any browser check; any hosted or load test.
- CI status for this branch: **not verified from this session** at the time of writing.
