# Founder Mission Control: Agent Stage synchronization (dry run, review only)

Status: **prepared, not enabled.** Assignment CT-MISSION-SYNC-2026-12-06-01, issue #296.

## What exists

- `.github/scripts/mission_control_sync.py`: a stdlib-only classifier. It reads a JSON evidence snapshot and prints the `Agent Stage` update it *would* make. It makes no network calls and has no write path. `--write` exits with code 2.
- `backend/tests/test_mission_control_sync.py`: unit tests on synthetic fixtures. They run in the existing backend CI command, with no token and no network. Fixtures copy the native Codex receipt and review-state shapes seen on PRs #290 and #235.

## What does not exist (deliberately)

- No GitHub Actions workflow. Nothing runs on a schedule or on an issue event.
- No code that reads the live GitHub Project or calls the GraphQL Projects V2 API.
- No token, secret, app, or permission change.
- No write path to any Project field.

## Rules enforced in code

| Rule | Where |
|---|---|
| Only `Agent Stage` can ever be planned | `ALLOWED_FIELDS`, `build_plan()` |
| `Founder Decision`, `Agent Owner`, `Status` are never written | same; tested |
| Only the founder account's comments count as Claude markers | `TRUSTED_CLAUDE_AUTHORS` |
| Only the Codex bot's comments count as receipts | `TRUSTED_CODEX_AUTHORS` |
| Codex evidence counts only when it is for the exact current head: a receipt whose `Reviewed commit` is a 10- or 12-character prefix of the head, or a `codex-review-state:v1` block whose full `commit_sha` equals the head with `status=completed` and `has_unresolved_findings=false` | `codex_verdicts_for_head()`, `has_current_codex_receipt()` |
| A receipt is clean only with the "Codex Review: Didn't find any major issues" verdict line. No keyword matching on prose | `RECEIPT_CLEAN_RE` |
| Agreeing duplicate evidence for the head is accepted; disagreeing evidence is ambiguous | `has_current_codex_receipt()` |
| Malformed Codex metadata from a trusted author (bad JSON, missing reviewed-commit line, short `commit_sha`) skips the item with a reason | `codex_verdicts_for_head()` |
| Ordering comes from `created_at`, not delivery order; duplicates by id are dropped | `claude_markers()` |
| Stage to Project option: explicit, case-sensitive display labels (`Queued`, `Triggered`, `Working`, `Engineering complete`, `Awaiting Codex`, `Review complete`, `Blocked`). Option list must be `[{name, id}]`; duplicated names, including case-only duplicates, refuse the whole plan | `DISPLAY_LABELS`, `build_plan()` |
| Same-timestamp contradictions, a malformed SHA, a missing project item, a cross-repo item, a missing exact option label: all skip with a reason | `build_plan()`, `classify()` |

Stage mapping:

| Evidence | Stage |
|---|---|
| No trusted marker, no `claude-ready` label | QUEUED |
| `claude-ready` label, no trusted marker | TRIGGERED |
| Latest trusted marker is STARTED | WORKING |
| Latest trusted marker is BLOCKED | BLOCKED |
| Latest is COMPLETED, no linked PR | ENGINEERING COMPLETE |
| Latest is COMPLETED, linked PR **merged or closed** | ENGINEERING COMPLETE (leaves the active queue; the reason names the PR state) |
| Latest is COMPLETED, linked PR open, no receipt for current head | AWAITING CODEX |
| Latest is COMPLETED, linked PR open, receipt for current head | REVIEW COMPLETE |
| Latest is COMPLETED or BLOCKED, `claude-ready` present, and a verified label application is **after** that marker | TRIGGERED (new dispatch pending pickup) |
| Latest is COMPLETED or BLOCKED, `claude-ready` present, and the verified application is **before** that marker | the stage the marker gives; the label hides nothing |
| Latest is COMPLETED or BLOCKED, `claude-ready` present, no verified label history (or order unknown) | ambiguous: skipped, never guessed |
| No trusted marker, linked PR **merged or closed**, no `claude-ready` (or a verified label applied before the PR ended) | no stage: leaves the active view (bucket `closed`); the plan skips it and writes nothing |
| No trusted marker, linked PR ended, `claude-ready` applied after the PR ended (verified) | TRIGGERED |
| No trusted marker, linked PR ended, `claude-ready` present without verified times | ambiguous: skipped |
| Linked PR state missing, unknown, or contradictory (for example open with a merge time) | ambiguous: skipped |

REVIEW COMPLETE means only "a Codex receipt exists for this head". It does not mean release approved.
"ENGINEERING COMPLETE" for a merged PR is the existing rule for a row that also has a COMPLETED marker. A merged or closed PR with **no** completion marker is never shown as completed; it gets no stage.

## Lifecycle rules (dry run, #349)

- **Assignment closure and PR state are different facts.** A merged or closed linked PR ends the PR's review wait. An obsolete `[CLAUDE COMPLETED]` or a receipt for an older head cannot keep a row in AWAITING CODEX once the PR is merged or closed. The plan's reason keeps the PR state visible, so the audit trail is preserved.
- **A merged PR does not, by itself, end a `[CLAUDE STARTED]` run.** If the latest trusted marker is STARTED, the row stays WORKING with its reason. Only a terminal marker ends a run. This is deliberate, so a planner never invents a completion.
- **`claude-ready` is a trigger, not pickup.** A label with no trusted marker is TRIGGERED. A `[CLAUDE STARTED]` from the founder account is the only pickup evidence the planner accepts. A label that sits next to a terminal marker is decided only by verified `label_events` (see the evidence contract below). Without them it still fails closed.
- **Merged or closed PR with no marker leaves the active view (#352).** The authoritative PR state, not a missing or stale marker, ends that row. The reason says "merged" or "closed without merge", so the two cases stay distinct. A `claude-ready` applied after the PR ended is a new dispatch and is not overridden.
- **Open decision, not decided here:** a row whose latest trusted marker is STARTED stays WORKING even when its linked PR is merged, per the rule above. A BLOCKED row also keeps its stage when its PR ends. Whether a merged or closed PR should also end those rows is a founder/Data decision.
- **Founder Decision "Approved" is a decision, not a dispatch.** It is distinct from both the label and verified pickup. The planner never reads Founder Decision, and an approval alone yields QUEUED. Any dispatch still needs the trigger label and a trusted STARTED.
- **Issue-only label, Codex pickup gap.** Codex does not leave a pickup marker on an assignment issue. An issue-only label therefore shows TRIGGERED with no independent evidence that anyone started. The planner cannot close that gap, and it says so in the reason.

## Read-only active-view proposal

`active_view()` buckets the same classifier output without writing anything. It is a proposal for a Project filter, not a live view.

| Bucket | Stages |
|---|---|
| in-flight | TRIGGERED, WORKING |
| needs-action | BLOCKED, AWAITING CODEX |
| queued | QUEUED |
| done | ENGINEERING COMPLETE, REVIEW COMPLETE |
| closed | no stage: merged or closed PR with no trusted completion marker (out of the active view) |

## Evidence contract for a read-only snapshot (#352)

The planner reads only what a snapshot supplies. It never calls GitHub. A snapshot builder, which is a separate step and not in this change, must collect the fields below with **read-only** access. No new credential, permission, or workflow is part of this contract.

| Field | Source (read-only REST) | Verified here |
|---|---|---|
| `comments[].created_at`, `comments[].id`, `comments[].author`, `comments[].body` | `GET repos/{repo}/issues/{n}/comments` | Yes: `created_at` is returned on issue #352's comments, server-set and not the body text. |
| `labels` (current names) | `GET repos/{repo}/issues/{n}` | Yes (names only). |
| `label_events[]` = `{id, label, action, created_at}` | `GET repos/{repo}/issues/{n}/events`, filtered to `labeled` (`applied`) and `unlabeled` (`removed`) | Yes: `labeled` events with `id`, `created_at`, and label name returned for issue #296 with existing read access. Paginate (`per_page=100`, `page=N`) and collect every page before classifying. |
| `pr.state`, `pr.merged_at`, `pr.closed_at` | `GET repos/{repo}/pulls/{n}` | Yes: PR #344 returns `state: "closed"` with `merged_at` set. **GitHub never returns `state: "merged"`**, so "merged" is derived from `merged_at`. |
| `pr.head_sha`, `pr.comments` | `GET` on the PR and its comments | As in the Codex section above. |

Rules the contract enforces in code:

- **Body-reported times are never used.** Order comes from `created_at` and `label_events[].created_at`. A time printed inside a comment body is ignored.
- **Order is never invented.** A label event without a time, two claude-ready events at one time, a label event that shares a time with a terminal marker or a PR end, or a label history that disagrees with the current `labels` list: all ambiguous, so the row is skipped or shown as unknown. A label applied after a terminal marker is a new dispatch only when it is also after the linked PR's end; a label applied before that end is stale. Repeated copies of one event id collapse only when their action and time agree; conflicting copies are ambiguous regardless of array order. A linked PR value that is not an object is row-level ambiguous and never hides neighboring rows.
- **A label alone is not evidence of order.** Without `label_events` (or with malformed ones), a label next to a terminal marker stays ambiguous.
- **Naive timestamps (no `Z` or offset) are ambiguous**, because they cannot be ordered against UTC times.
- **Link provenance is outside the planner.** The planner trusts the `pr` object it is given. The snapshot builder must link a PR by an authoritative field (for example, the PR's own record), not by reading a number from comment text. The #347 case links to #344 through the issue body; that link is a builder decision to verify, not something this contract proves.

Evidence gaps, not verified here: whether the events feed is complete for issues older than the page limit, and whether any event type is retained for a limited period. A snapshot builder must report a gap rather than assume a full history.
| unknown | ambiguous evidence (never guessed into a stage) |

Representative rows, as covered by `LifecycleFixtureTests`: queued (no label), triggered (label only), working (label and STARTED), blocked (STARTED then BLOCKED), completed with an open PR awaiting Codex, completed with a merged PR (done), completed with a lingering label (unknown), and re-triggered (STARTED, COMPLETED, STARTED is working again). Re-triggers need a fresh label event time before a board can show them with confidence.

## Not verified yet

- **Live Project option labels.** The display labels above come from the founder's report of Project https://github.com/users/yrathbone/projects/2. They have not been re-read from the live Project here, and the Project was not contacted.
- **Review-submission Codex format.** Only the receipt comment and the review-state comment are handled. A review-submission format is not handled at all.
- **Native receipt format on new heads.** The shapes are copied from two observed comments (PRs #290 and #235). Other verdict wording fails closed as "not clean".
- **GitHub permission facts.** The issue cites GitHub documentation that the default `GITHUB_TOKEN` cannot write user-owned Projects V2, and that fine-grained PATs do not cover user-owned Projects. Those statements have not been independently re-verified here.
- **Project ID and field IDs.** These must be discovered from GitHub with an authorized token. They were not guessed and are not in this repository.

## Founder decisions required before any write mode

1. Confirm the Project URL or number, so the discovery step can target it exactly.
2. Choose the write credential. The options named in the issue are a classic PAT with only `project` scope, short expiration, stored as a repository secret, or a GitHub App. Either one is a credential or app-permission change, so it needs your explicit approval. Claude will not create it, and no one should paste a token into an issue or chat.
3. Approve a separate, dedicated synthetic-issue test of field read and write, with rollback, before any real item is touched.
4. Approve enabling any workflow. This prototype does not add one.

## Rollout and rollback (for later, not now)

- Rollout would be: dry-run output reviewed on real evidence, then a single-item write on a synthetic issue, then a `workflow_dispatch`-only reconcile. Scheduled runs need a separate approval.
- Rollback: delete the workflow, or revoke the credential. Because only `Agent Stage` is written, a stale stage can be reset by hand. Founder Decision is never touched.

## Local check

```
cd backend
python -m unittest tests.test_mission_control_sync -v
python ../.github/scripts/mission_control_sync.py --evidence <snapshot.json>   # dry run, prints a plan
```
