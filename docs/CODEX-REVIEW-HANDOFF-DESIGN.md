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

**Who applies the trigger (proposal; the current code does not do this):** the founder does not want to apply `codex-ready` by hand, so the design moves toward Claude applying the label itself. This is a proposal, not the implemented behaviour. The workflow as it exists today accepts a `codex-ready` label only when the event sender is the repository owner (`yrathbone`), and it starts a paid review only when `CODEX_REVIEW_ENABLED` is `true`. Nothing in the current code lets an agent apply the label on its own.

**Prerequisites before any autonomous trigger (all must hold; none is in place yet):**
1. A founder-set cost policy (§10), approved in writing.
2. The owner-only sender check is either kept (so the label must be applied under the owner's identity) or deliberately widened by a founder decision, with the trust consequences written down. Applying the label under another identity fails this check today, so an agent cannot simply apply it.
3. The live pre-call guard and the rerun block, so a repeat or re-run cannot pay. These are in the remediation of #273 (branch `claude/loving-hamilton-8qnmlf`, commit `ed6fb72`), which is not yet independently reviewed.
4. Data's review of this proposal.

Until all four hold, no autonomous trigger is enabled and no new paid review is started. Data reads the check runs and the exception summaries instead of routing each trigger.

**Duplicate reviews of one SHA:** the workflow on the #269 head does not refuse a second label event on the same SHA; each `codex-ready` event posts another `Codex review (read-only)` check run. The #273 gate (claim job) refuses a repeat review of the same SHA once a review exists, is in progress, or the attempt limit is reached. That behaviour is in the #273 branch, not in #269, and it is not yet independently reviewed.

## 10. Cost policy (proposal; founder sets the numbers)

- Target: the founder sets a monthly budget. Suggested starting point: no more than 10 labeled reviews per week until the first live run is measured.
- Per request: diff capped at 150 KB, output at 2,000 tokens, 240 s timeout, one request per label, no retries.
- Alerts are not a stop. A hard stop is a **project spending limit in the OpenAI dashboard**, set by the founder. Claude does not change billing.
- Kill switch: set the repository variable `CODEX_REVIEW_ENABLED` to `false`. That stops all new runs immediately.
- No auto-reload of credits. If the key is missing, the job fails closed without a paid call.
- Deduplication: one run per label event on the #269 head. Refusing a repeat review of the same SHA is implemented on the #273 branch (claim gate, `ed6fb72`), pending independent review.

## 11. Cleanup inventory (historical; the actions below were taken in #270, and no further action is pending)

The table records the state before #270 so the audit trail is clear. Recommendations in the last column were carried out in #270, except where noted.

| PR | State before #270 | Label before #270 | Head branch | Outcome |
|---|---|---|---|---|
| #259 | draft | `codex-ready` | `claude/codex-trigger-test-258` | Label removed; PR closed with a note. Branch kept as evidence. |
| #265 | draft | `codex-ready` | `claude/codex-live-test-264` | Label removed; PR closed with a note. Branch kept as evidence. |
| #267 | draft | `codex-ready` | `claude/loving-hamilton-kx0llr` | Label removed; PR closed with a note. Branch kept as evidence. |
| #242 | **not a draft** | `codex-ready` | `claude/loving-hamilton-o3v4cw` | Label removed; PR closed with a note. Branch kept as evidence. |
| #244 | draft, no label | none | `claude/loving-hamilton-cq36iq` | Closed with a note (superseded by #269). Branch kept. |
| #246 | draft, no label | none | `claude/loving-hamilton-kfv5hm` | Closed with a note. Branch kept. |

**Stale labels (historical):** `codex-ready` was on #242, #259, #265 and #267 before #270. Removing those labels was safe because removing a label does not trigger the workflow. No label is on any of them now.

**Status after #270:** steps (1) to (3) are done. Nothing was merged. All six PRs (#242, #244, #246, #259, #265, #267) were closed with a note, since they were disposable tests or superseded by #269. Branch deletion is optional and was not done. Whether the #270 steps matched founder decision 9 is for the founder to confirm; this document does not record that confirmation.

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
