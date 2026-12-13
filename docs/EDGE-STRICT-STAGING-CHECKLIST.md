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
