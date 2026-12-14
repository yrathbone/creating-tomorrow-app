# Financial safeguards: synthetic validation of the AI request ceilings

Assignment: issue #424 (third of three after #422 and #423). Offline, synthetic, documentation and tests only.
No provider call, no real price, no real budget, no account, no live traffic, no settings change, no spending.

**Status: prepared on a review branch. Not approved, not merged, not deployed.**

## 1. Refs and scope

| Item | Revision | Note |
|---|---|---|
| Production source | `ffeceb6f03b97798890bf9083fb641e821f589b9` | Read from git; live configuration is not verified from this repository |
| Draft under review | `34eb0c3745c5149d38714a6798ad6438d18dd952` (draft PR #385) | Only this draft adds `RATE_LIMIT_USER_GLOBAL` |
| Review branch | `claude/financial-safeguards-424`, based on the #385 head | Fresh branch; the draft PR was not edited |

The founder's private pilot budget was not supplied to this session. It is normalized to **100 units = 100%**. The per-call rates are **synthetic placeholders**, not provider prices. Real figures belong on a local machine only, never in this repository, issues, logs or CI.

## 2. Version comparison (production vs draft #385)

Read with `git diff ffeceb6f... 34eb0c37... -- backend/abuse_guard.py`.

| Setting | Production `ffeceb6` | Draft `34eb0c37` |
|---|---|---|
| `RATE_LIMIT_PUBLIC_IP` default | `10/60,100/3600,300/86400` | same |
| `RATE_LIMIT_PUBLIC_GLOBAL` default | `300/3600,1500/86400` (all visitors together) | same |
| `RATE_LIMIT_USER` default | `10/60,60/3600,300/86400` (per account) | same |
| `RATE_LIMIT_USER_GLOBAL` | **does not exist** | new. Unset or blank means **no ceiling** (the default) |
| Startup validation of rate settings | none | `edge_config_problems()`, called from `main.py` at startup. Refuses malformed explicit values by name, never echoing the value |
| `RATE_LIMIT_UNVERIFIED_EDGE` | does not exist | new, strict mode only |
| `MAX_CONCURRENT_AI` default | 8 | 8 (caps simultaneous calls, not spend) |

So production has no signed-in aggregate ceiling at all. Merging the draft changes nothing by default until `RATE_LIMIT_USER_GLOBAL` is set.

## 3. `RATE_LIMIT_USER_GLOBAL` behaviour (verified by tests)

| Value | Runtime (`aggregate_user_rules`) | Startup (`edge_config_problems`) | Test |
|---|---|---|---|
| unset | no ceiling | no problem | existing `test_unset_means_no_aggregate_ceiling_and_no_startup_problem` |
| blank `""` | no ceiling | no problem | existing |
| whitespace `"   "` | no ceiling | **refused** (explicit value) | new `test_whitespace_only_is_an_explicit_value_refused_at_startup` |
| valid `50/60,400/86400` | `[(50, 60), (400, 86400)]` | no problem | existing |
| valid, smallest `1/1` | `[(1, 1)]` | no problem | new |
| valid, very large `1000000000/86400` | accepted | no problem | new |
| valid with spaces `  50/60 , 400/86400 ` | accepted | no problem | new (consistent across both) |
| boundary zero `0/1`, `1/0`, `0/0` | no ceiling | **refused** | new |
| malformed `50/60,`, `50`, `50/60/5`, `abc`, `-1/60`, `50//60`, `,50/60` | no ceiling | **refused** | new |

**Fail-open note.** If a malformed value ever reached the running process, the aggregate would silently not apply. This is safe only because `main.py` refuses to start on an invalid explicit value (`validate_edge_config`). Any change that removes that startup call would reopen the gap.

## 4. Request caps versus dollar protection

- A request cap bounds **how many** AI calls are admitted. It does not bound **what they cost**. Nothing in the code tracks spend or stops a call on a dollar figure.
- Converting a cap to dollars needs a per-call cost, which is a private input. Section 5 shows the arithmetic with synthetic rates.
- **No enforceable dollar protection exists in this repository.** Any spend guard would need its own design, tests and founder decision.

## 5. Offline model results (synthetic)

Reproduce with: `cd backend && python -I tests/financial_model.py` (no network, no environment reads).

Synthetic profile: 3,000 input and 1,000 output tokens per call; synthetic rates 0.002 and 0.014 units per 1,000 tokens. That gives **0.02 units per call (0.02% of budget)**.

- Calls that exhaust the whole normalized budget: **5,000**.
- Steady calls per day that stay within the budget for a 30-day month (one worker, no retries): **166**.

| Scenario | Calls/day | Monthly spend (% of budget) |
|---|---|---|
| S1 pilot-like: 20 accounts, 2 flows/day, 3 calls/flow | 120 | 72% |
| S2 busy legitimate: 50 accounts, 10 flows/day, 3 calls/flow | 1,500 | 900% |
| S3 no aggregate, all 50 accounts at their own daily cap | 15,000 | 9,000% |
| S4 aggregate `50/60,400/86400`, all 50 accounts at cap | 400 | 240% |
| S5 public ceiling fully used, 1 worker | 1,500 | 900% |
| S6 public ceiling fully used, 3 workers | 4,500 | 2,700% |
| S7 public ceiling fully used, 1 restart per day | 3,000 | 1,800% |
| S8 public ceiling fully used, 30% provider-failure retries | 1,500 | 1,170% |

These are arithmetic outputs from **synthetic** inputs. They show the shape of the risk, not a real forecast. With the founder's private figures, the same script scales linearly.

**Cross-check against the real limiter** (`abuse_guard.SlidingWindowLimiter`, simulated clock, not sleeping):
- Public ceiling `300/3600,1500/86400`, one arrival every 10 seconds for one day: admitted **1,500**, equal to the model bound.
- `300/3600,100000/86400`, one arrival per second for six hours: admitted **1,800**, equal to the model bound (300 per hour x 6).

The model's bound and the code agree for both binding rules.

## 6. Gaps (recommendations only; no settings changed)

1. **No dollar protection.** Request caps are the only control. The 30-day public ceiling alone can exceed the budget many times over with synthetic rates (S5: 900%).
2. **Signed-in exposure is unbounded by default.** `RATE_LIMIT_USER_GLOBAL` unset means accounts x 300 per day with no shared ceiling (S3). This is the most important gap for spend.
3. **Account fairness.** The aggregate is shared. One busy account can hold it for a full window and refuse every other account (characterized in `test_one_busy_account_can_hold_the_shared_ceiling_for_a_whole_window_is_a_known_gap`). Per-account shares would need a founder decision.
4. **Per-process counters.** Limits are in memory. Each worker keeps its own table, so N workers allow N times the ceiling (S6). A restart grants a fresh window (S7). Both are pinned as known gaps. Render's worker count is not verified from this repository.
5. **Provider-side retries.** A request refused by a limit is not charged, but a call that reached the provider and failed is charged on each retry. The limiter cannot see that cost (S8 is a model assumption, not a measurement).
6. **Refusal copy.** The aggregate refusal says the tools are at their limit, with no account or count named. Good for privacy; it does not help a founder see spend.

## 7. Founder decisions required (not resolved here)

- **Value of `RATE_LIMIT_USER_GLOBAL`** for any environment, derived from the private budget using the local model. Leaving it unset keeps the current behaviour.
- **Whether request caps are an acceptable interim control** given there is no dollar enforcement.
- **Per-account fairness share** within the aggregate, if the aggregate is set.
- **Worker count and restart policy** on the hosting platform (not verified from this repository).
- **Whether to design a spend-tracking control**, which would need its own assignment, tests and approval.

## 8. Commands and results

| Command | Scope | Result |
|---|---|---|
| `cd backend && python -m unittest tests.test_financial_safeguards` | 20 new tests (model arithmetic, real-limiter cross-check, `RATE_LIMIT_USER_GLOBAL` edges, fairness, restart, workers, shared public ceiling) | OK |
| `cd backend && python -m unittest discover -s tests -t .` | full backend suite, head of branch | Ran 1165, OK, skipped 24 |
| `node --test backend/tests/frontend/*.test.js` | full frontend suite | 495 pass, 0 fail |
| `python -I tests/financial_model.py` | offline model output | section 5 values |

Skips: 24 backend skips, not individually inspected in this session. Under AGENTS.md section 8, PostgreSQL suites are skipped without a disposable test database. Those skips are not passes.

## 9. Not checked

- Real provider prices, the real pilot budget, and the live `RATE_LIMIT_*` values on the host. None were available here.
- Render worker count, autoscaling and restart frequency.
- Live traffic, spikes against a deployed service, or multi-step real flows. The spike and concurrency behaviour is covered by the existing #423 capacity simulation, not re-run here.
- Browser behaviour of the refusal messages. No browser was used.
