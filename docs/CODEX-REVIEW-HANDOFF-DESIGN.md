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
