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
- **Merged PR and the active queue (#355).** Founder rule: merged linked work leaves the active queue, and its last outcome stays in history. The view now buckets a WORKING or BLOCKED row on a verifiably merged PR as `history`, and the stage value (the last outcome) is still written. The stage itself is unchanged, so a merged PR never invents a completion. A PR closed **without** merge is not covered by this rule and stays in its bucket. Whether closed-without-merge rows should also leave the queue is still a founder/Data decision.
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
| history | WORKING or BLOCKED on a PR **verifiably merged** (founder queue rule, #355): the row leaves the active queue, and its last outcome (for example #345's BLOCKED) stays as the stage value. TRIGGERED is never moved here, so a newer verified dispatch stays visible. A merged PR is read from `merged_at`. If the PR state cannot be read, the row stays visible. |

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

## On-demand read-only collector (#355)

`.github/scripts/mission_control_collect.py` builds the evidence snapshot that the classifier reads. It is prepared, not enabled. It is run by hand, never on a schedule.

- **Read only.** Every request is `gh api <path>` with no method, field, or body flag. A test asserts this. The Projects V2 (GraphQL) API is never called.
- **One target.** `--issue N` names the one assignment issue. `--pr M` names the one linked PR, and only when given. Nothing is discovered from comment text. A pull request given as the assignment is refused.
- **Project values** come only from an explicit `--board` file that a person prepared. The file is never guessed or fetched. Without it, the snapshot has no project, and the planner refuses to plan.
- **Pagination** is bounded at 2,000 rows per list. A longer list, or a page that is not a list, stops the run. Partial history is never presented as complete.
- **Unknown evidence.** If the label-event feed cannot be read (for example HTTP 403), the key is omitted and recorded as a gap. The planner then fails closed wherever label order matters. An unreadable label event for the claim label stops the run.
- **Malformed rows** pass through unchanged, so the planner marks only that row ambiguous. A malformed issue record or PR record stops the run.

```
python3 .github/scripts/mission_control_collect.py --issue 351 --pr 297 [--board board.json] --out snapshot.json
python3 .github/scripts/mission_control_sync.py --evidence snapshot.json
```

Snapshots contain issue and PR comment bodies. Keep them out of the repository (for example, write them to a scratch directory).

## Disposable write test (staged for Data; not run, not approved)

This is the proposed first write test. It does not run until the founder approves it.

- **Target.** One synthetic issue, created for the test only, with a title that starts `SYNTHETIC — Agent Stage write test`. Its body and comments hold synthetic text only. It is not a real assignment. It is added to a disposable test item in the Project, not to a live assignment item. The issue number and project item ID are to be recorded by Data when created. They are not guessed here.
- **Expected result.** Exactly one write: the test item's `Agent Stage` is set to one exact option, `Queued`. Read back, it shows `Queued`. No other field changes, and `Founder Decision`, `Agent Owner`, and `Status` are untouched.
- **Rollback.** Set the test item's `Agent Stage` back to its prior value (empty if none), or delete the disposable item from the Project, then close the synthetic issue. Nothing live is touched.
- **Preconditions (founder).** A Project URL or number, a write credential approved by the founder (the options are in the founder decisions above), and an explicit approval of this test in writing. No token goes into an issue or chat.

## Local check

```
cd backend
python -m unittest tests.test_mission_control_sync tests.test_mission_control_collect -v
python ../.github/scripts/mission_control_sync.py --evidence <snapshot.json>   # dry run, prints a plan
```
