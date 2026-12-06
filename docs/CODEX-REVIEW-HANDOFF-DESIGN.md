# Codex review handoff: design (review only, disabled by default)

Status: **prepared, not enabled.** Nothing here activates a workflow, adds a secret or variable, calls a live model, or authorizes a merge or deployment. Tracking: #245 (design) and #243 (original workflow), built on draft PR #244.

## 1. Flow and states

```
Claude PR ready --(owner applies codex-ready)--> QUEUED(sha)
QUEUED(sha) --gates pass--> REVIEWING(sha)
REVIEWING(sha) --model returns--> REVIEWED(sha, advisory)      # summary only, no label change
REVIEWED(sha) --human reads--> human decides: changes requested -> Claude (existing scope)
                                              or ready -> founder/Data review
Any new push --> the reviewed SHA is now stale; a new label is needed to review the new SHA.
```

- **Pinned SHA.** The job reads `pull_request.base.sha` and `pull_request.head.sha` from the labeled event and fetches `compare/BASE...HEAD`. A later push cannot change what was reviewed. The result names the reviewed SHA.
- **Dedup.** One run per PR (`concurrency` on the PR number, cancel-in-progress). Re-labelling the same SHA is a manual choice; automatic re-runs are not allowed. A possible extension is a check on whether the summary for that SHA already exists. Not built yet: it needs state, and the job has read-only permissions.
- **No auto-approval.** A model "pass" is advisory. It never sets `data-review-ready`, never merges, and never counts as founder approval.

## 2. Trigger trust

- Trigger: `pull_request: labeled` only. Issues are excluded (no diff; untrusted body).
- Gates, all required before any secret is read: `CODEX_REVIEW_ENABLED == 'true'`, label exactly `codex-ready`, sender `yrathbone`, head repo equals this repo (no forks).
- **Limitation:** events created by the default `GITHUB_TOKEN` do not start other workflows. That is why the trigger is a human-applied label rather than a bot action. A bot that applies labels would need its own identity (see §4).
- Labels that are not the trigger (`data-review-ready`, changes-requested) are human- or founder-applied. The job never applies labels.

## 3. Return channel

- v1 (current): result goes to the **job summary** only. Nothing is commented or written. Readable by anyone with repo read access to Actions.
- Changes requested: a human posts the finding on the PR and routes it to Claude within existing approved scope. No automatic routing.
- Passing review: a human adds `data-review-ready`, which Data's hourly review reads. Data is not awakened by GitHub events; this is a polled channel.
- Posting results as PR comments requires `pull-requests: write`. Deferred to a founder decision.

## 4. Identities and permissions

| Actor | Permissions | Notes |
|---|---|---|
| Workflow token (`GITHUB_TOKEN`) | `contents: read`, `pull-requests: read` | Only fetches the diff. Never checks out PR code. |
| `OPENAI_API_KEY` | Secret, read in the gated job only | Not created. Founder adds it for a live test only. |
| A bot that applies labels | Not created | If ever needed: a GitHub App limited to `pull-requests: write`, separate from any deploy identity. Founder decision. |

## 5. Cost and limits

- Diff capped at 150 KB (~37k input tokens at ~4 bytes/token); output capped at 2000 tokens; 240 s request timeout; 15 min job timeout.
- One request per labeled event. Cost is per label, not per push.
- Model and price: not chosen. Founder decision, with the key.

## 6. Verified in this preparation (static and synthetic only)

- Workflow YAML parses; trigger, permissions, gate expression and SHA pins asserted.
- All `run:` blocks pass `bash -n`.
- Summary filter tested on synthetic responses: text output, empty output, and API error. It now reads `output[].content[].text`.
- **Not verified:** a live OpenAI call, a real labeled event, or the actual response shape from the live API. The shape is taken from OpenAI's documented Responses API; the earlier `.output_text` field was an SDK convenience and would have shown "No text returned" on success.
- CI status for this branch is in the PR description.

## 7. Founder decisions required (not for Claude to decide)

1. Keep the owner-only gate (`yrathbone`), or widen it?
2. Approve the model and price, and add `OPENAI_API_KEY` and `CODEX_REVIEW_MODEL`, for a separate live test?
3. Should results post as PR comments (adds `pull-requests: write`)?
4. Create a label-applying GitHub App for the return channel, or keep labels human-only?
5. Pin actions to commit SHAs (currently version tags, matching `tests.yml`)?
6. Rate limit beyond one run per label: acceptable, or add a state check?

## 8. Machine-readable return channel (v2, tracking #268)

Problem: v1 writes only to the job summary. Claude and Data cannot read it through the GitHub connector, so every review needed a human to copy it.

| Option | API-readable | Write permission | Notes |
|---|---|---|---|
| Job summary (v1) | No | none | Current state. Actions UI only. |
| PR comment | Yes | `pull-requests: write` | Posts model text under the PR. Needs dedup and comment-spam control. Rejected for v2. |
| Workflow artifact | Yes, with a download step | `actions: read` | Not visible on the PR. Kept only as the hand-off between jobs (7-day retention). |
| **Check run on the reviewed SHA (chosen)** | Yes, by commit and name | `checks: write` | Pinned to `HEAD_SHA`. Shows on the PR checks list. Advisory conclusion. |

**Chosen design, in `.github/workflows/codex-review.yml`:**
- `codex-review` (read-only, as before) writes the parser output to a file, shows it in the job summary, and uploads it as an artifact.
- `report-check` (`needs: codex-review`, `checks: write` only, no checkout) creates one check run named `Codex review (read-only)` on the pinned head SHA.
  - `neutral`: a review was produced. Advisory only; it neither passes nor blocks.
  - `failure`: no review was produced, or the review job failed. Fail-closed and visible.
- Model text is passed to the API as a file (`--rawfile`) and capped at 60,000 characters. It is never executed.
- The check run is created by `GITHUB_TOKEN`, which does not start other workflows, so it cannot loop.

**Founder decision (new):** accept `checks: write` for the reporting job. It is narrower than `pull-requests: write`, but it is still a write permission.

**Risk (accepted, not solved):** the review can repeat text from the diff, including anything secret-like. A check run is readable by anyone with repository read access, as the job summary already is. A secret scanner before posting is future work.

## 9. Automated triage (proposal, for Data review)

Codex review remains read-only. Claude does not apply labels, and no bot identity is created.

| Finding class | Who handles it |
|---|---|
| Low-risk: docs, copy, test gaps, clear one-line bug | Claude fixes on its own review branch, then asks for one re-review of the **new** SHA. |
| Critical security or privacy, retention, deletion, auth, payments | Escalate to Data and the founder. No automatic fix. |
| Codex and Claude disagree | Escalate to Data. Do not loop. |
| Ambiguous fix or scope change | Escalate to Data. |
| Spend threshold reached | Stop. Founder decides. |
| Release-readiness or any production action | Founder approval, as before. A check run is never approval. |

**Loop limits:** at most one automatic Codex review per commit (one label event, one check run per SHA). A second review of the same SHA needs a human decision. A review of a review is not allowed.

**Who applies the trigger:** `codex-ready` is still applied by a human (the owner). Claude requests the re-review in a handoff; the owner applies the label. This is why Data does not have to route every trigger. Data reads the check runs and the exception summaries instead.

## 10. Cost policy (proposal; founder sets the numbers)

- Target: the founder sets a monthly budget. Suggested starting point: no more than 10 labeled reviews per week until the first live run is measured.
- Per request: diff capped at 150 KB, output at 2,000 tokens, 240 s timeout, one request per label, no retries.
- Alerts are not a stop. A hard stop is a **project spending limit in the OpenAI dashboard**, set by the founder. Claude does not change billing.
- Kill switch: set the repository variable `CODEX_REVIEW_ENABLED` to `false`. That stops all new runs immediately.
- No auto-reload of credits. If the key is missing, the job fails closed without a paid call.
- Deduplication: one run per label event. Not yet built: refusing a repeat review of the same SHA automatically (needs state).

## 11. Cleanup inventory (recommendations only; no label, close, or branch action taken)

| PR | State | Label | Head branch | Recommendation |
|---|---|---|---|---|
| #259 | draft | `codex-ready` | `claude/codex-trigger-test-258` | Close after this draft is reviewed. Delete the branch after closing. |
| #265 | draft | `codex-ready` | `claude/codex-live-test-264` | Same as #259. |
| #267 | draft | `codex-ready` | `claude/loving-hamilton-kx0llr` | Same as #259. |
| #242 | **not a draft** | `codex-ready` | `claude/loving-hamilton-o3v4cw` | **Flag:** a test PR (documentation-only handoff validation) that is open and not a draft. Convert to draft or close, and make sure it is never merged. |
| #244 | draft, no label | none | `claude/loving-hamilton-cq36iq` | Superseded by the consolidated workflow. Close after review. |
| #246 | draft, no label | none | `claude/loving-hamilton-kfv5hm` | Earlier lineage of the same workflow (not an ancestor of this branch). Close after review. |

**Stale labels:** `codex-ready` is on #242, #259, #265, and #267. While `CODEX_REVIEW_ENABLED` is unset, these labels do nothing. Once the feature is enabled, a label event on any of them would start a paid review. Removing the labels is safe, since removing a label does not trigger the workflow. Do it only after approval, and before enabling.

**Safe sequence (for approval):** (1) merge nothing; (2) remove `codex-ready` from #242, #259, #265, #267; (3) close #244, #246, #259, #265, #267 after the consolidated PR is reviewed; (4) delete their branches; (5) fix or close #242.

## 12. Verification of v2 (synthetic and static only)

- The workflow YAML parses. The jobs are `codex-review` and `report-check`. `report-check` has only `actions: read`, `checks: write`, and `contents: read`. The top-level permissions are unchanged.
- Every `run:` block passes `bash -n`.
- The embedded parser still matches `.github/scripts/codex-review-summary.sh` (unit test). All 14 parser tests pass.
- `report-check` ran locally against a fake `gh` with four synthetic cases: produced review gives `neutral` on the pinned SHA; no review gives `failure`; a FAILED parse gives `failure`; a header naming a different SHA gives `failure`.
- **Not verified:** a live OpenAI call (none made); a real labeled event; `checks: write` actually creating a check run in Actions; the artifact hand-off between the two jobs; the action tags (`@v4`, not pinned SHAs; founder decision 5).

## 13. Open founder decisions (add to §7)

7. Accept `checks: write` for the reporting job (§8).
8. Set the OpenAI spending limit and the weekly cap (§10).
9. Approve the cleanup sequence (§11), including converting or closing #242.

## 14. Partial reviews, stale claims, budget, and the autonomous trigger (#274; draft, not enabled)

Status: prepared on review branch only. Nothing here enables the trigger, adds a secret or variable, makes a paid call, or merges. The founder's direction in #274 is that Claude should initiate authorized routine reviews. The label step in §2 and §9 is the v1 design, not a founder decision; §14.4 covers the agent-triggered design, which is not built.

### 14.1 Decision table (enforced in `.github/scripts/codex-review-gate.sh`, first match wins)

| # | Situation on this commit | Gate result | Check-run conclusion | Paid call? |
|---|---|---|---|---|
| 1 | Invalid input (malformed listing, bad env, unreadable claim time) | `error` (exit 1) | none | No |
| 2 | Complete review (`neutral`) or `success` exists | `skip:already-reviewed` | unchanged | No |
| 3 | Partial review (`action_required`) exists | `skip:partial-review-needs-human` | `action_required` | No. Never re-run automatically |
| 4 | Claim in progress and younger than `STALE_SECONDS` (3600) | `skip:attempt-in-progress` | in progress | No |
| 5a | Claim older than `STALE_SECONDS`, and its workflow run is `completed` | `proceed`; the claim is closed first | closed as `failure` (counts as an attempt) | Yes, if within the limits |
| 5b | Claim older than `STALE_SECONDS`, workflow run still running, or status unknown | `skip:expired-claim-needs-review` | unchanged | No. Human decision |
| 6 | Attempts on this SHA reached `MAX_ATTEMPTS` (2) | `skip:attempt-limit-reached` | unchanged | No |
| 7 | Codex-review workflow runs in the last 24 h reached `DAILY_MAX` (3) | `skip:daily-budget-reached` | unchanged | No |
| 8 | None of the above | `proceed` | in progress, then `neutral` / `action_required` / `failure` | Yes (once) |
| — | Review job fails, is cancelled, or its output is unusable | — | `failure` | Already spent; not retried beyond the limit |

**Partial review semantics.** A diff over 150 KB is truncated, and the review covers only part of it. The check run is `action_required`, never `neutral`, and its summary says PARTIAL and that no automatic re-review runs. A human must decide. Bounded continuation (for example, reviewing the next chunk) is not built. It would need a new founder-approved coverage plan, because each chunk is a paid call.

**Success is never written.** Every conclusion from the report script is `neutral`, `action_required`, or `failure`.

### 14.2 Stale and interrupted claims

- Each claim now records the workflow run id as `external_id`. The claim job reads the status of that run with `actions: read` (read-only).
- A live claim blocks everything else for that SHA. Live wins over expired.
- An expired claim is recovered only when its workflow run has **completed**. A completed run cannot still start its paid review job, because each job has a timeout and the run is finished. Recovery closes the stale check run as `failure`, so it counts toward the attempt limit. Retries stay bounded at two attempts per SHA.
- If the run is not completed, or its status cannot be read, the gate stops and escalates. It never guesses.
- Two label events for the same SHA: the claim job's concurrency group (`cancel-in-progress: false`) runs the claims one at a time, and the second sees the first's check run. A failure to publish the report leaves the claim open, and §14.2 recovers it after the expiry window, bounded as above.

### 14.3 Budget

- **Repository-side cap (enforced by the gate):** `DAILY_MAX` = 3 codex-review workflow runs per rolling 24 hours, across all commits. The count is conservative: runs for other labels also count, so the real number of paid reviews is at most the count. This is a placeholder; the founder sets the number.
- **Provider-side hard limit (not set by Claude):** the OpenAI project spending limit in the dashboard. Only the founder can set it. Alerts are not a cap.
- **Off switch:** `CODEX_REVIEW_ENABLED` = `false` stops all new runs. No auto-reload. A missing key fails closed without a paid call.
- **Actions-based count:** the cap needs `actions: read` on the claim job. Before this is enabled, the founder should confirm the count matches the intended volume.

### 14.4 Autonomous trigger (proposal, not built)

Goal (per #274): Claude starts an authorized review of a specific SHA without a human applying a label, with identity validation, per-SHA dedup, budget enforcement, and an audit trail. Two options:

| Option | How it starts | Identity check | Credential needed | Recommendation |
|---|---|---|---|---|
| A. `workflow_dispatch` | A new workflow trigger with inputs `pr_number` and `expected_head_sha`. The job re-reads the PR head and **fails closed** if it differs from `expected_head_sha` | `github.actor` must be the approved App bot; the gate's per-SHA and daily rules still apply | A GitHub App with `actions: write` on this repository, token minted per run. Not a personal token | **Recommended** |
| B. Label by an App | A GitHub App applies `codex-ready` | The sender must equal the App's bot login exactly (today the gate checks `yrathbone`) | A GitHub App with `pull-requests: write` | Works, but changes the owner-only gate |

Neither option is built. Both need a new credential, which is a founder decision (§14.6). The session that prepared this draft could not dispatch workflows or apply labels. Claude's current GitHub access is read-only for Actions.

The `GITHUB_TOKEN` cannot start a new workflow, so a loop cannot form through it. The per-SHA attempt limit and the daily cap bound any other path.

### 14.5 Security and quality changes in this draft

- **Model text is no longer copied into the check run.** It stays in the job summary and the 7-day artifact, as before. The check run shows only the conclusion and a short summary. This keeps the review text (which can echo a secret-like line from the diff) out of a second place. It is not a new privacy boundary: the job summary was already readable by anyone with repository access.
- **Check-run permission isolation:** `report-check` has `checks: write` and runs only the embedded report script. It never checks out or runs PR code.
- **Pagination:** the check-run listing is 100 per page. If `total_count` exceeds the listed count, the gate fails closed.
- **Publication failure:** a failed claim publication stops before any paid call. A failed report leaves an open claim, which §14.2 recovers.
- **Clean SHA validation:** the head SHA is taken from the labeled event and pinned for the whole run.

### 14.6 Founder decisions required (new)

10. Set `DAILY_MAX` (the placeholder is 3) and the OpenAI project spending limit.
11. Choose the autonomous trigger: option A (App with `actions: write`, recommended), option B (App label), or keep the human label.
12. Approve `actions: read` on the claim job (for the daily count and expired-claim checks).
13. Approve the partial-review rule: partial reviews are `action_required` and never re-run automatically, and continuation is a separate decision.

### 14.7 Verification (synthetic only; no paid call, no GitHub write)

- `python3 -m unittest` over `backend/tests/test_codex_review_gate.py` and `test_codex_review_summary.py`: 58 tests, all passing. They cover the whole decision table in §14.1, including each expired-claim branch, partial reviews, the daily cap, and fail-closed env values.
- The embedded copies of the gate, report, and summary scripts in the workflow match the files exactly (unit tests).
- Every `run:` script passes `bash -n`; the workflow YAML parses.
- **Not verified:** a live GitHub Actions run, the `actions: read` count and run-status calls against the real API (their query syntax is untested), a real expired claim, a live OpenAI call, and any real label event.
