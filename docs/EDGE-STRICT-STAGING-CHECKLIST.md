# Edge verification: strict-mode staging checklist (prepared, not run)

Status: **prepared for review only.** This checklist describes steps for a future staging check. Nothing here has been run against
any live or staging host. Strict mode is **not** activated, and the default stays `shadow`. Founder approval is required before
any step that changes a live setting, sends traffic to a live host, or changes a rate-limit value.

Scope: how the public AI tools (`/api/analyze`, `/api/refine`, and the other public AI paths in `backend/abuse_guard.py`)
decide which visitor a request belongs to, when the edge header is present (verified) or absent or wrong (unverified).

Do not record in this repository: real hostnames, account or zone identifiers, secret values, header values, IP addresses or
screenshots of any of them. Put the staging evidence in the private operations record.

## 1. What the code does (verified at review time, offline)

| Setting | Values | Effect |
|---|---|---|
| `CT_EDGE_SECRET` | empty or unset | Edge verification is **off** (intentional). Every visitor is keyed by the connecting address, as before. |
| `CT_EDGE_SECRET` | visible ASCII, no spaces | Verification is **on**. A request carries the edge header only when it matches. |
| `CT_EDGE_SECRET` | anything else (spaces, control or non-ASCII text, whitespace only) | **Refused at startup.** |
| `CT_EDGE_MODE` | unset, blank or `shadow` | Shadow (default). Unverified requests keep their own key, as before. |
| `CT_EDGE_MODE` | `strict` (case and spaces ignored) | Unverified requests share **one** key, limited by `RATE_LIMIT_UNVERIFIED_EDGE`. |
| `CT_EDGE_MODE` | any other text | **Refused at startup.** |
| `CT_EDGE_MODE=strict` with `CT_EDGE_SECRET` empty | | **Refused at startup.** Strict cannot be enforced without the secret. |
| `RATE_LIMIT_UNVERIFIED_EDGE` | unset, or `limit/seconds` list | Unset: the shared unverified key uses the per-address rule (`RATE_LIMIT_PUBLIC_IP`), as before. Set: it is the separate allowance for all unverified traffic together. A value that does not parse is **refused at startup**. |
| `RATE_LIMIT_PUBLIC_IP`, `RATE_LIMIT_PUBLIC_GLOBAL`, `RATE_LIMIT_USER` | unchanged | A value that does not parse is **refused at startup**. The global ceiling applies to verified and unverified traffic alike. |

Startup refusal names the setting and never its value. Deployment validation runs in the application's startup hook before the
AI-key check. A refused startup means the deploy fails, which is the intent.

Aggregate monitoring (public AI tools only): counts of verified requests, unverified requests and refused unverified requests.
The only log line added is a heartbeat every 100 refused unverified requests: `unverified public-AI requests refused so far: N
(aggregate count)`. It carries no address, header value, secret, token or visitor key.

## 2. Proposed values for founder decision (not applied)

| Setting | Current default | Proposal | Trade-off |
|---|---|---|---|
| `RATE_LIMIT_UNVERIFIED_EDGE` | unset (= per-address rule: 10/min, 100/h, 300/day) | `20/60,200/3600,600/86400` | Legitimate traffic without the header gets more room. An attacker who forges addresses gets at most this total, plus the global ceiling still applies. Higher values widen the attacker's throughput. |
| `RATE_LIMIT_PUBLIC_GLOBAL` | `300/3600,1500/86400` | unchanged unless the founder decides otherwise | Still the ceiling on the AI bill for everyone. A flood can use it up, and then every public AI tool is refused for up to an hour (see residual risk). |

**Remaining shared-denial risk (strict mode).** All unverified traffic shares one allowance. If a legitimate route, a cached page, or the
platform hostname does not carry the header, those real visitors share the same refusals. The only way to stop an attacker rotating
forged addresses is to share the key, so this risk is a cost of strict mode, not a defect. Measure the refusal count on staging
before any pilot.

## 3. Staging verification (future; do not run in this assignment)

Preconditions (all must hold before any step):
1. Founder approves a staging check in writing, naming the host and the setting values to test.
2. The build under test is the exact PR head that was reviewed, with the SHA recorded.
3. The staging edge secret is set in the hosting dashboard by the founder, not by an agent, and is never written to a file or a comment.
4. Rollback (section 5) has been rehearsed on staging first.

Steps, for both ingress paths:

**Path 1: the custom domain through the edge.**
- a. With `CT_EDGE_MODE=shadow`, send one request with the correct header and one without. Expect both to reach the route (no 429), and confirm the edge rule adds the header only on the intended zone.
- b. Switch to `strict` only after the founder approves. Repeat (a). Expect the verified request to reach the route and the unverified request to share the unverified allowance.
- c. Confirm the header is removed or rewritten when a request arrives with a forged copy from outside the edge. Expect no change in the visitor's key.

**Path 2: the platform's own hostname, which bypasses the edge.**
- a. Confirm this path is reachable and check which requests carry the header. Expect the platform path to be unverified in strict mode.
- b. Decide whether that path is blocked, redirected, or accepted as unverified. Record the decision for the founder. Do not change routing in this assignment.

Success criteria (all required):
- Startup succeeds with the intended values and fails with a deliberate typo (checked on a throwaway staging deploy, then reverted).
- No verified request from the custom domain is refused because of unverified traffic in the same window.
- The refusal rate for unverified traffic is inside the agreed allowance during a normal day of staging traffic.
- Logs for the window contain no address, header value, secret, or visitor key. Only the aggregate heartbeat appears.
- The global ceiling still refuses traffic when exceeded, and the refusal carries a positive `Retry-After`.

Stop and roll back at once if any of these occur:
- A verified visitor is refused because of the shared unverified allowance.
- The edge header is seen stripped or altered on the intended zone.
- Startup refuses a valid setting, or a log line carries a restricted value.

## 4. Live checks outstanding (not done here)

- Live Cloudflare rule behavior on the intended zone, including forged-header handling. Not verified from the repository.
- The platform hostname's header behavior. Not verified.
- Real traffic mix and refusal rate under strict mode. Not measured.
- The founder decisions in section 2.

## 5. Rollback

1. Set `CT_EDGE_MODE` to `shadow` (or unset it). The code then keys every request as before. No code change is needed.
2. Confirm on staging that a request without the header is no longer refused by the shared allowance.
3. If startup refuses after a setting change, correct the setting to a valid value. The app will not start with an invalid setting, so rolling back a bad value is the same change.
4. Record the time, the setting, and the observed result in the private operations record. Do not paste values into this repository.

Unset `RATE_LIMIT_UNVERIFIED_EDGE` to return the unverified key to the per-address rule.

---

## 6. Signed-in aggregate ceiling: `RATE_LIMIT_USER_GLOBAL` (assignment #388, prepared, not applied)

| Setting | Values | Effect |
|---|---|---|
| `RATE_LIMIT_USER_GLOBAL` | unset or blank (default) | **No aggregate ceiling.** Behaviour is exactly as before: each account has only its own limit (`RATE_LIMIT_USER`) and the shared concurrency cap. |
| `RATE_LIMIT_USER_GLOBAL` | `limit/seconds` list, e.g. `50/60,400/86400` (same grammar as the other limits) | One ceiling shared by **every** signed-in AI call: all accounts and all signed-in AI routes together. |
| `RATE_LIMIT_USER_GLOBAL` | any other text | **Refused at startup.** The message names the setting and never its value. |

How it behaves:
- **Scope.** It applies to the signed-in AI routes only (the shared guard on those routes). Public tools keep `RATE_LIMIT_PUBLIC_IP` and `RATE_LIMIT_PUBLIC_GLOBAL` unchanged, and are not charged against this ceiling, nor are they charged by it.
- **Atomic admission.** The account limit, the aggregate ceiling and the concurrency slot are checked under one lock. Under contention, the number admitted never exceeds the ceiling.
- **No wrongful charge.** A refusal by the aggregate charges no account. A refusal by an account's own limit charges no aggregate. A busy refusal (no free slot) charges the account, as before, and never the aggregate.
- **Answer.** HTTP 429 with a positive `Retry-After` and a member-facing sentence: "Our AI tools have reached their limit for a short time. Please wait a few minutes and try again." **This sentence is new and has not been reviewed under `docs/COPY-DECISIONS.md`.**
- **Eviction.** The aggregate key is pinned, so churn in visitor or account keys cannot erase its history. The public global ceilings are pinned the same way.
- **Pause.** The monthly AI pause is still checked first. A paused request is answered without counting anything.

**Scope and limits of the count (state these in any record).**
- **Per process, in memory.** The count lives in one process. A restart or redeploy resets it to zero. If the site ever runs more than one worker, each keeps its own count, so the real ceiling is a multiple of the setting. The site runs one worker today (`backend/abuse_guard.py` docstring).
- **Requests, not spend.** It counts admitted calls to the signed-in AI routes. It does not measure tokens, cost or provider billing. One call can cost more than another, so a count limit is not a dollar limit.
- **No spend enforcement.** This change does not stop provider charges. Provider spend is limited only by the provider's own cap, which is **unverified from this repository**.
- **Not included.** No fairness across accounts beyond the ceiling, no slot reservation, and no increase in any spend.

**Founder decision (not made here).** Whether to set `RATE_LIMIT_USER_GLOBAL`, and to what value. Inputs the founder needs: the expected signed-in AI requests per hour and per day; the per-call cost measured on staging with synthetic data (not assumed); and the provider cap and alert level as set in the provider's own dashboard. Leaving it unset keeps the current behaviour.

## 7. Offline preflight: `backend/cloudflare_preflight.py` (assignment #388)

Run from the backend folder, with the settings for the environment being checked in the process environment:

```
python3 cloudflare_preflight.py
```

- **Offline.** It opens no connection and calls no Cloudflare, Turnstile, Anthropic or other host. It reads only the local environment and runs the application's own logic on synthetic requests (RFC 5737 addresses; RFC 2606 names in tests).
- **What it checks.** Every explicit edge, rate-limit and aggregate setting parses. Edge mode and secret pairing. Turnstile keys set as a pair, and the hostname allowlist explicitly set and well formed. The ingress contract: custom-domain requests with and without the edge header, platform requests, forged address headers, and direct requests carrying both Cloudflare headers.
- **Output.** It names settings and states check results. It never prints a setting value, a secret, a hostname, a header value, an address or a visitor key. Hostnames are counted, not named.
- **Exit status.** `0` when no check failed (warnings allowed). `1` when any check failed. A `fail` means do not start the step that depends on it.
- **Known warning it reports, not hides.** In shadow mode, a direct request carrying both Cloudflare headers chooses its own visitor key (see section 1 and #387 O1). The preflight reports this as a warning until the platform path is decided.

The preflight is **not** evidence of live behaviour. It proves only what the repository's code does with the given settings.

## 8. Live evidence still required (founder or operator; no agent runs these)

Required before any strict-mode or signed-in-ceiling pilot. Record the results in the private operations record, not here.

1. The live Cloudflare rule on the intended zone adds the edge header only for that zone, and overwrites a forged copy from outside. (Rule identifier stays private.)
2. The platform hostname: which requests reach it, whether the edge header is present, and the decision to accept, block or redirect it.
3. Turnstile keys for the staging environment only; hostnames explicitly listed; one genuine token accepted by the staging host, observed by a person.
4. The preflight run against the staging settings, exiting `0` with no `fail`, and each `warn` either fixed or decided by the founder.
5. The unverified refusal rate on staging over a normal day, measured against the proposed `RATE_LIMIT_UNVERIFIED_EDGE`.
6. For the signed-in ceiling: the per-call cost measured on staging with synthetic data, and the provider cap confirmed in the provider's dashboard. No paid calls are made to measure this from an agent.
7. A log sample from the window showing no address, header value, secret, token, visitor key or account identifier.

## 9. Provider budget decisions (founder)

| Decision | Current state | Owner |
|---|---|---|
| `RATE_LIMIT_USER_GLOBAL` value, or leave unset | Unset (no aggregate ceiling) | Founder |
| `RATE_LIMIT_UNVERIFIED_EDGE` (section 2) | Unset (per-address rule); proposal not applied | Founder |
| Provider monthly cap and alert threshold | Set in the provider dashboard; **not verified from the repository** | Founder |
| Whether the platform hostname is accepted as unverified | Undecided (section 3, path 2) | Founder |

## 10. Stop conditions (add to section 3)

Stop and roll back at once if any of these occur:
- A signed-in member is refused by the aggregate while the measured count is below the agreed value (counter or setting mismatch).
- Any `429` or `503` from a signed-in AI route arrives without a positive `Retry-After`.
- Any log line carries an account identifier, a secret, a token, a header value or an address.
- The preflight reports `fail` for the environment being checked.
- Provider spend approaches the agreed alert level. This change does not enforce spend. Follow the provider's own controls as the founder decides.

## 11. Rollback for section 6 and 7

1. Unset `RATE_LIMIT_USER_GLOBAL` and restart. The previous behaviour is restored exactly; no code change is needed.
2. Set `CT_EDGE_MODE` to `shadow` (or unset it), as in section 5.
3. The preflight is read-only and changes nothing, so it needs no rollback.
4. Code rollback, if ever needed, is to the parent commit of the change on the draft branch, and only with founder approval. Record the time, the setting and the observed result in the private operations record.
