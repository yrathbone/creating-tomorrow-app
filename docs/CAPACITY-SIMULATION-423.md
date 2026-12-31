# Capacity simulation: 5, 8, 10, 20 and 50 simultaneous synthetic users (#423)

Local, synthetic, repeatable. Tests and documentation only. No production limit was changed.

## What this proves, and what it does not

- **Proves (this one process, mocked AI):** how the current abuse guard in `backend/abuse_guard.py` admits, slows, and refuses simultaneous public AI calls and signed-in AI calls; that slots are released after errors, cancellations and timeouts; and that the rolling per-address and per-account limits behave as their rules say.
- **Does not prove hosted capacity.** The AI latency is a gate (a held call), not a measured provider response. Render instance size, instance count, Cloudflare behaviour, and the AI provider's own rate limits are not part of this run. The guard keeps its counts in memory, so with more than one worker each worker enforces its own limit and the real limit is a multiple of the numbers below.

## Reference versions

| Role | Commit |
|---|---|
| Production source (as briefed) | `ffeceb6f03b97798890bf9083fb641e821f589b9` |
| Draft release candidate #385 (head) | `34eb0c3745c5149d38714a6798ad6438d18dd952` |
| Base for this branch (`main`) | `75e650c679f181720112eebd35058013bc81f502` |

`main` is not an ancestor of production: production is 4 commits ahead and 2 behind `main`, so the branch is based on `main` to keep the PR diff to this assignment only. The guard code and this simulation's results are the same on `main` and on production `ffeceb6` (see the determinism check below).

## Repeatable commands

Run from the repository root with Python 3.12 or 3.14.

```
cd backend && python -m unittest tests.test_capacity_simulation -v      # assertions (13 tests)
cd backend && python -m tests.test_capacity_simulation --matrix         # pass/fail matrix below
cd backend && python -m tests.test_capacity_simulation --settings-probe # draft-only settings comparison
```

Full project checks, run on this branch:

```
cd backend && python -m unittest discover -s tests -t .        # full backend suite
node --test backend/tests/frontend/*.test.js                    # frontend suite
```

## Scenarios

- **Distinct visitors (edge header):** each synthetic visitor has its own address from our edge header (`CF-Ray` plus `CF-Connecting-IP`).
- **One shared address (classroom):** all visitors share one edge address.
- **Forged X-Forwarded-For, no edge header:** ingress trust case. The guard must ignore it, so every visitor falls into the direct peer's bucket.
- **Forged CF-Connecting-IP, no CF-Ray:** ingress trust case. Trusted only together with `CF-Ray`, so it must be ignored.
- **Signed-in accounts, one each:** real threads with two barriers, so all calls are attempted at the same moment. Each call holds its slot until every attempt has been made.
- **Failure modes:** 8 calls that raise, 20 calls cancelled while waiting, 20 calls that time out (10 ms). Each followed by a fresh burst of 8 to prove no slot leaked.
- **Rolling limits:** per-address and per-account per-minute limits, checked with explicit timestamps; a refused call is not charged.

Expected counts come from first principles (`expected_public` in the test module): 8 concurrent AI slots; 10 calls per minute per address and per account; a refused call is not charged; a call that passed the address limit but found no slot gets 503 and is charged to the address.

## Pass/fail matrix (production behaviour, `main` base; identical on production `ffeceb6`)

Burst of simultaneous calls, mocked AI latency held open. `slots_left` must be 0 afterwards.

| Scenario | Users | 200 | 429 | 503 | slots_left | Result |
|---|---:|---:|---:|---:|---:|---|
| distinct visitors (edge header) | 5 | 5 | 0 | 0 | 0 | PASS |
| distinct visitors (edge header) | 8 | 8 | 0 | 0 | 0 | PASS |
| distinct visitors (edge header) | 10 | 8 | 0 | 2 | 0 | PASS |
| distinct visitors (edge header) | 20 | 8 | 0 | 12 | 0 | PASS |
| distinct visitors (edge header) | 50 | 8 | 0 | 42 | 0 | PASS |
| one shared address (classroom) | 5 | 5 | 0 | 0 | 0 | PASS |
| one shared address (classroom) | 8 | 8 | 0 | 0 | 0 | PASS |
| one shared address (classroom) | 10 | 8 | 0 | 2 | 0 | PASS |
| one shared address (classroom) | 20 | 8 | 10 | 2 | 0 | PASS |
| one shared address (classroom) | 50 | 8 | 40 | 2 | 0 | PASS |
| forged X-Forwarded-For, no edge header | 5 | 5 | 0 | 0 | 0 | PASS |
| forged X-Forwarded-For, no edge header | 8 | 8 | 0 | 0 | 0 | PASS |
| forged X-Forwarded-For, no edge header | 10 | 8 | 0 | 2 | 0 | PASS |
| forged X-Forwarded-For, no edge header | 20 | 8 | 10 | 2 | 0 | PASS |
| forged X-Forwarded-For, no edge header | 50 | 8 | 40 | 2 | 0 | PASS |
| forged CF-Connecting-IP, no CF-Ray | 5 | 5 | 0 | 0 | 0 | PASS |
| forged CF-Connecting-IP, no CF-Ray | 8 | 8 | 0 | 0 | 0 | PASS |
| forged CF-Connecting-IP, no CF-Ray | 10 | 8 | 0 | 2 | 0 | PASS |
| forged CF-Connecting-IP, no CF-Ray | 20 | 8 | 10 | 2 | 0 | PASS |
| forged CF-Connecting-IP, no CF-Ray | 50 | 8 | 40 | 2 | 0 | PASS |
| signed-in accounts, one each | 5 | 5 | 0 | 0 | 0 | PASS |
| signed-in accounts, one each | 8 | 8 | 0 | 0 | 0 | PASS |
| signed-in accounts, one each | 10 | 8 | 0 | 2 | 0 | PASS |
| signed-in accounts, one each | 20 | 8 | 0 | 12 | 0 | PASS |
| signed-in accounts, one each | 50 | 8 | 0 | 42 | 0 | PASS |

Failure-mode and rolling-limit checks (all PASS in the unit run): after 8 AI errors, 20 cancellations and 20 timeouts, `slots_left` is 0 and a fresh burst of 8 is admitted in full. Busy 503 responses carry `Retry-After: 30`; refusals carry a positive `Retry-After`. One account making 12 sequential calls gets 10 admitted and 2 refused (429) with `slots_left` 0.

Determinism: the matrix output was identical across repeated runs (checked by hash).

### What the matrix shows, for the founder

1. **Concurrency binds first.** Above 8 simultaneous AI calls in one process, the rest get an immediate 503 ("busy, try again in about 30 seconds"). There is no queue, so the first 8 to arrive win; with 50 at the same moment, 42 are turned away at once. This is the designed behaviour, but it is what a real burst will feel like.
2. **A shared address is limited to 10 calls a minute.** A classroom or library behind one address has 10 AI calls per minute in total. With 20 people at once, 10 are refused with 429. The code comments call this "generous on purpose", but the matrix shows the cap a shared network actually hits. This is a founder decision if the audience includes shared networks.
3. **Forged headers do not widen the limits.** Forged `X-Forwarded-For`, and a `CF-Connecting-IP` sent without `CF-Ray`, both fall into the direct peer's bucket, as designed.
4. **Signed-in accounts are not limited by address.** Each account is its own bucket, so 50 accounts at once hit only the 8-slot cap.

## Draft #385 comparison (`--settings-probe`, observational)

The same test module, unchanged, was run against draft #385 (`34eb0c3`). Its matrix is identical to production for the default settings (all 25 rows PASS, same counts). The differences only appear with its extra settings, which are off by default in #385 and absent from production:

| Probe | Production (`main` / `ffeceb6`) | Draft #385 (`34eb0c3`) |
|---|---|---|
| Edge strict mode (`CT_EDGE_MODE=strict` with `CT_EDGE_SECRET` set), 20 visitors without the edge secret header | 200=8, 429=0, 503=12 | 200=8, **429=10**, 503=2 |
| Signed-in aggregate ceiling `RATE_LIMIT_USER_GLOBAL=50/3600`, 60 accounts one after another | 200=60, 429=0 | 200=50, **429=10** |
| Same ceiling, 60 accounts at the same moment | 200=8, 503=52 | 200=8, 503=52 (the 8-slot cap binds first) |

Reading: in strict mode, every unverified visitor shares one allowance, so 20 people without the edge header get 10 calls a minute between them. The aggregate ceiling limits sustained use, not bursts, and only counts calls that were actually admitted.

These are draft behaviours. They are not in production, and nothing here approves enabling them.

## Not tested

- Real AI latency, real provider rate limits, real paid calls (none made, by design).
- Hosted capacity: Render instance count and size, Cloudflare edge behaviour, multi-worker counting.
- PostgreSQL-backed paths (skipped in the standard run).
- Browser-visible messages during a burst (covered by separate browser smoke work, not this run).

## Founder decisions raised by this run

1. Whether a shared address capped at 10 AI calls a minute is acceptable for classrooms, libraries and similar networks.
2. Whether the 8-slot concurrency cap, with immediate 503s and no queue, is acceptable for launch-day style bursts.
3. Before any draft #385 settings are enabled: whether strict edge mode's shared 10-per-minute allowance for unverified traffic, and the 50-per-hour signed-in ceiling, are wanted. Neither is covered by production today.
4. The per-process counting caveat: if production ever runs more than one worker, every number above multiplies by the worker count.

No production limits, settings, deployments or live traffic were changed.
