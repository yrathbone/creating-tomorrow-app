# Pilot validation 1/2: matched demand, paced budget and founder reporting design (#430)

**Status: offline synthetic validation and design only. No runtime change. Not approved, not merged, not deployed.**
Builds on #428 (`docs/PERSISTENT-AI-BUDGET-428.md`, PR #429, head `c844e077189be47fac6e6672a6d429fa4057a4e5`).
Units are the public normalized scale (monthly AI budget = 100 units). Every cost is a synthetic placeholder, not a price. Real budget amounts, real prices and the dollar mapping belong in the private operations record.

## 1. What this corrects in the #428 forecast

| #428 limitation | Correction in #430 |
|---|---|
| Demand was drawn inside each policy run, so policies could see different demand. | Demand is generated once per (population, seed), independent of quota or policy. Every profile and policy runs on the identical request stream (common random numbers). |
| Arrival order was fixed. | Arrivals are random timestamps within each day, so order changes with each seed. Five seeds (428–432) are reported. |
| Retries were not modeled in the forecast. | About 5% of attempts are retried with the same idempotency key, 1–900 s later. The ledger must not charge them twice. Retries stay inside their own local day. |
| Above-quota bursts, late arrivals and shared networks were not modeled. | Bursts add 2 × the cohort's daily intent on one day per affected member. Late arrivals begin in the last third of the period. Public visitors are grouped into shared networks (reported; see section 7). |
| One population only. | Six populations: idle registrations, active members, idle vs active, dashboard-only, public-only, combined. |

## 2. Workflows, paid calls and uncovered AI tools

**Modeled budget jobs and synthetic maximum costs (units):** generated resume 0.30, skill scan 0.10, LinkedIn build 0.20, AI job match 0.10.

Provider call sites were located by reading the backend. The per-route call count was **not** verified route by route; each row below names the module that contains a provider call.

| Route (auth) | Provider call site (module) | Modeled as | Status |
|---|---|---|---|
| `skill-scan` (signed-in) | `career/skill_scan.py` | skill scan | Modeled |
| `linkedin-build` (signed-in) | `career/linkedin_build.py` | LinkedIn build | Modeled |
| `job-discover`, `job-compare` (signed-in) | `career/job_match.py` | AI job match | Modeled; which route maps to this call not verified |
| `resume-start`, `resume-discover`, `job-build-resume`, `build-general-resume` (signed-in) | `resume_ingestion.py` / `career/ingestion.py` / `prepare.py` | generated resume | Assumed; per-route mapping not verified |
| `skills-tidy-suggest`, `job-keyword-check` (signed-in) | not located in this pass | **uncovered** | Unmodeled |
| `/api/analyze`, `/api/refine` (public) | not located in this pass | **uncovered** | Unmodeled |
| `/api/elevate-start`, `/api/elevate-discover`, `/api/elevate-finalize` (public) | `elevate.py` | **uncovered** | Unmodeled |
| `/api/profile-review` (public) | `profile_review.py` | **uncovered** | Unmodeled |
| `/api/prepare` (public) | `prepare.py` | generated resume (public) | Assumed; not verified |
| `/api/scratch-entry`, `/api/scratch-finalize` (public) | `scratch.py` | **uncovered** | Unmodeled |
| Coaching and upgrade flows | `coach.py`, `upgrade.py` | **uncovered** | Unmodeled; route mapping not verified |
| Provider health probe | `ai_health.py` | separate system category | Not modeled; whether it runs at startup or on a schedule was not verified |

Deterministic routes (`/job-fit`, `/linkedin-skill-compare`, `/skill-scan-save`, `/api/recap`, `/api/spotlight-recap`, `/api/generate`) make no provider call by reading the code in #428 and are not budgeted.

**Uncovered AI tools are a release blocker**: each one either needs a budget job, an explicit exclusion rule or a separate system category before any paid tool is enabled.

## 3. Demand populations (synthetic, reproducible)

| Cohort | Behavior | Quota |
|---|---|---|
| idle | Registered, never uses a paid tool | none |
| active | Uses all four jobs on about 60% of days, up to 8 attempts per job | profile quota per member, per job, per local day |
| dashboard-only | Skill scans and job matches on about 40% of days | profile quota |
| public-only | Resume and job match on about 30% of days, up to 2 per job | 1 per visitor, per job, per local day (assumption) |

Quota profiles (per member, per local day): **5/5** = 5 resumes, 5 scans; **10/5** = 10 resumes, 5 scans; **3/3** = 3 resumes, 3 scans. LinkedIn (1) and AI matches (3) are the same in every profile. The notation "5/5" and "10/5" is read as resumes/scans per day; this is an assumption.

Late arrivals: 20% of members start in the last third of the period. Above-quota bursts: 10% of members have one burst day. Retries: 5% of attempts.

## 4. Release policies and conservation

- **Unpaced:** the whole budget is available from day 1.
- **Paced:** cumulative release of 20% (days 1–7), 40% (day 8), 60% (day 15) and 90% (day 22 to month end): 20/20/20/30. The 10% reserve is never released to new admissions. Released balances roll forward, because the limit is cumulative and unused balance stays under it. A test shows this.
- **Conservation (both policies):** new paid admissions stop when committed units would pass 90. The last 10% is kept for settlement, overruns and reconciliation work. Retries of admitted requests are not refused by this rule.

Refusal codes: `daily_quota` (not charged, quota not used), `conservation_stop`, `released_later` (paced only), `budget_exhausted` (ledger, final gate), `price_unavailable` (fail closed).

## 5. Results (synthetic; 31-day period; 5 seeds, 428–432; mean over seeds)

Completions are counted per request. Units are conservative (each admission settles at its maximum). The "units" column is the budget ceiling in use.

| Population | Profile | Policy | Completions (range) | Signed-in members served | Visitors served | Late members served | Units |
|---|---|---|---|---|---|---|---|
| active_members | 5/5 | unpaced | 509 (499–517) | 8.4 | 0 | 0/8 | 90 |
| active_members | 5/5 | paced | 503 (492–507) | 9.8 | 0 | 7/8 | 90 |
| active_members | 10/5 | unpaced | 484 (477–491) | 8.4 | 0 | 0/8 | 90 |
| active_members | 10/5 | paced | 487 (477–497) | 9.8 | 0 | 7/8 | 90 |
| active_members | 3/3 | unpaced | 528 (520–538) | 8.4 | 0 | 0/8 | 90 |
| active_members | 3/3 | paced | 520 (510–529) | 10.0 | 0 | 8/8 | 90 |
| idle_vs_active | 5/5 | unpaced | 515 (508–522) | 8.2 | 0 | 0/9 | 90 |
| idle_vs_active | 5/5 | paced | 513 (507–521) | 10.0 | 0 | 9/9 | 90 |
| dashboard_only | 5/5 | both | 900 (900–900) | 20.0 | 0 | 17/17 | 90 |
| public_only | any | both | 221 (206–242) | 0 | 19.8 of 20 | 22/22 | 45 |
| combined | 5/5 | unpaced | 534 (518–548) | 11.2 | 8.6 | 0/26 | 90 |
| combined | 5/5 | paced | 539 (507–559) | 14.2 | 8.4 | 18/26 | 90 |
| combined | 10/5 | unpaced | 511 (491–525) | 11.2 | 8.2 | 0/26 | 90 |
| combined | 10/5 | paced | 523 (492–544) | 14.2 | 8.4 | 18/26 | 90 |
| combined | 3/3 | unpaced | 546 (530–567) | 11.2 | 8.6 | 0/26 | 90 |
| combined | 3/3 | paced | 549 (531–565) | 14.4 | 8.8 | 20/26 | 90 |

**Workflow breakdown, combined population, mean over seeds (units ceiling 90 in every row):**

| Policy | Profile | Resumes | Scans | LinkedIn | AI matches |
|---|---|---|---|---|---|
| unpaced | 5/5 | 164 | 189 | 39 | 143 |
| unpaced | 10/5 | 177 | 170 | 34 | 129 |
| unpaced | 3/3 | 153 | 166 | 48 | 180 |
| paced | 5/5 | 159 | 187 | 42 | 150 |
| paced | 10/5 | 169 | 174 | 39 | 141 |
| paced | 3/3 | 149 | 168 | 52 | 180 |

**Cohort detail, combined, 5/5, seed 428:**

| Policy | Cohort | Demand | Completed | Members with demand | Members served |
|---|---|---|---|---|---|
| unpaced | active | 2228 | 407 | 10 | 7 |
| unpaced | dashboard_only | 393 | 108 | 5 | 5 |
| unpaced | public_only | 178 | 33 | 10 | 9 |
| paced | active | 2228 | 416 | 10 | 10 |
| paced | dashboard_only | 393 | 101 | 5 | 5 |
| paced | public_only | 178 | 27 | 10 | 7 |

Committed units by local day (seed 428, combined, 5/5): unpaced reaches 9.9 by day 1, 69.5 by day 8 and 90 by day 15. Paced is 9.9, 26.3, 49.6, 74.9 and 90 on days 1, 8, 15, 22 and 31.

**Price sensitivity** (combined, seed 428, same stream; all maxima scaled):

| Multiplier | 5/5 paced completions | 5/5 paced exhausted day | 10/5 unpaced completions | 10/5 unpaced exhausted day |
|---|---|---|---|---|
| 0.5 | 1097 | 28 | 1056 | 19 |
| 1.0 | 544 | 24 | 525 | 10 |
| 1.5 | 355 | 23 | 341 | 6 |
| 2.0 | 267 | 23 | 249 | 5 |

### Reading the results (synthetic; shape only, not cost)

- **The ceiling binds in almost every active scenario.** Units settle at 90 in nearly all runs. The quota profile therefore changes who is served and the mix of jobs, but not total units. 10 resumes a day does not buy more total access than 5 at this budget: 10/5 completes fewer jobs in the combined population under both policies.
- **Unpaced exhausts early and serves late members in no case.** Under unpaced, the late group (members who start in the last third) received nothing in every active or combined run. Paced release gave most late members some service. Paced total completions stayed within the seed-to-seed range of unpaced in every combined row. This is the strongest finding and the main case for pacing.
- **Completions are not comparable across profiles without weighting.** A profile that admits cheaper jobs completes more jobs at the same units. Use the workflow breakdown, members served and units for comparison.
- **Dashboard-only members** receive 900 completions in every row. That is the 90-unit ceiling filled with 0.10-unit jobs, not a sign of demand.
- **Public visitors** are limited by their own quota of 1 per job per day; total public spend is 45 units. The public per-address limit in `abuse_guard.py` is not modeled.
- **Price sensitivity** is roughly inverse: doubling every maximum about halves completions and brings exhaustion forward by 1–5 days. Any quota choice must be rerun against the private budget and the verified price table.

## 6. Founder reporting, alerts and reconciliation (design, tested offline)

`AlertTracker` and `reconcile()` are in `backend/tests/pilot_validation.py`. Nothing is scheduled and nothing is delivered anywhere.

- **Alerts** at 50%, 75%, 90% and 100% of the monthly budget. Each (period, threshold) is raised once. Re-checks do not resend.
- **Escalation:** 100% is critical and escalates immediately, even if acknowledged. Warning thresholds escalate if unacknowledged after 24 hours. Three failed delivery attempts escalate as `delivery_failed`.
- **Reporting content (aggregate only):** committed units and percentage; units by job; completions, refusals by code; overruns; freshness timestamp; forecast exhaustion day. No member identifiers, text or request contents.
- **Monthly reconciliation:** ledger settlement against synthetic provider usage. Close is blocked by any unknown reservation, any still-held reservation, or a variance above tolerance (default 0.5 units). Overruns are listed. Clearing a block needs evidence or a founder decision.
- **No automatic top-ups.** Raising the budget is a founder action.

## 7. Limits of this validation (not tested here)

- **Provider failures and unknown outcomes** are not simulated in pilot runs. The unit tests in #428 cover the ledger rules; the runs assume every admitted call completes.
- **Shared networks:** visitors are tagged with a network, but per-address limits are not modeled. A classroom or library shares one address, so public limits in `abuse_guard.py` could block visitors before the budget does. Not verified.
- **PostgreSQL:** the ledger uses a Python lock. Atomic conditional updates and isolation are untested.
- **Real latency, queueing under load and multi-worker behavior** are not covered (capacity simulation #426 is single-process, mocked AI).
- **Time zone database and DST** were checked only at the dates in `tests/test_pilot_validation.py`.
- **Billing semantics:** whether failed or truncated calls are billed, and whether usage reports are timely, remain unverified.
- Settlement uses the maximum cost, so the synthetic spend is an upper bound. Real settlement to usage will change the figures.

## 8. Remaining release blockers

1. **Uncovered AI tools** (section 2) must each be budgeted, excluded by a stated rule or placed in a separate category.
2. **PostgreSQL ledger** with atomic reservation, tested against a disposable database. The 24 PostgreSQL tests remain skipped in this environment.
3. **Per-address and shared-network limits** interact with the budget and must be tested together.
4. **Provider billing semantics** (failed calls, retries, usage report timeliness) must be verified from the provider's documentation and a real usage report, which this session cannot access.
5. **Alert delivery channel and escalation owner** are not chosen.
6. **Reservation keys are new stored data about members.** The 30-day retention decision remains on hold (AGENTS.md section 5). Nothing here stores member data.
7. **Member-facing copy** for limits and reset requires founder approval before use.

## 9. Founder decisions required

1. Monthly budget amount and the time zone for rollover (the model uses `America/Chicago`, an assumption).
2. Release policy: **paced (20/20/20/30) or unpaced.** The synthetic results favor pacing for late-arriving members, with total completions inside the seed-to-seed range. This is evidence, not a decision.
3. Quota profile: 5/5, 10/5 or 3/3, read with the workflow breakdown. The evidence shows that 10/5 does not buy more total access at this budget.
4. Conservation ceiling at 90%: keep, change or drop.
5. Public visitor quota (1 per job per day assumed) and how it interacts with per-address limits.
6. Escalation owner and delivery channel for alerts, and the 24-hour interval.
7. Whether to add a provider-side spend limit as a second, independent control. Its current setting is unverified.
8. Member-key storage and retention, under the 30-day hold.

## 10. Tests and checks run for this document

Environment: the sandbox's default Python 3 and Node (versions not recorded here). Dev dependencies installed with `pip install -r backend/requirements-dev.txt` before the backend run.

| Check | Command (from repo root unless noted) | Result |
|---|---|---|
| New pilot tests | `cd backend && python3 -m unittest tests.test_pilot_validation` | 33 tests, OK |
| Full backend suite | `cd backend && python3 -m unittest discover -s tests -t .` | 1071 tests, OK, 24 skipped (PostgreSQL tests, no disposable database) |
| Frontend suite | `node --test backend/tests/frontend/*.test.js` | 476 pass, 0 fail, 0 skipped |
| Scenario matrix | run from `backend/` using `tests.pilot_validation.scenario_matrix()` | 6 populations × 3 profiles × 2 policies × 5 seeds, figures in section 5 |

- The backend run before dependencies were installed produced import errors (missing `fastapi`, `anthropic`, `sqlalchemy`, `ftfy`). Those are environment gaps, not test failures; the result above is after installing `requirements-dev.txt`.
- Not run: PostgreSQL; any provider call; any browser check; any load test; the #385, #426 or #427 branches; CI for this PR head (see the handoff for the CI status at the time of posting).
- Results from another agent (PR #429 head `c844e07`, #428 counts) are cited as reported, not re-verified.
