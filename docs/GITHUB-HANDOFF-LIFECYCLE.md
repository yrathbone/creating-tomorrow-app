# GitHub handoff lifecycle and comment template

Status: **proposed, review only.** Process documentation. It changes no workflow, schedule, label, credential, Project, or deployment. It consolidates draft PRs #276 and #278 (assignment CT-MISSION-CONTROL-HANDOFF-DOCS-01, issue #315). It is not in force until Jo and Data accept it. Until then, the rules in `AGENTS.md` section 3 and `CLAUDE.md` govern.

Related: the dry-run Agent Stage classifier in PR #297 (`docs/MISSION-CONTROL-SYNC.md`). Section 6 maps this lifecycle to its stages and lists where the two still differ.

## Why

A `claude-ready` label or a webhook event does not prove that an engineering run happened. The GitHub issue or PR thread is the canonical audit record. Every handoff uses the same format so Data and the founder can check what happened without reading a session transcript.

## 1. Trigger sequence (exact)

The trigger label is exactly `claude-ready` (lowercase, hyphen, no spaces). Do not use variants such as `Claude Ready`, `claude_ready`, or `ready`.

Issue a handoff in two separate GitHub API actions:

1. **Create the issue** in `yrathbone/creating-tomorrow-app` with the scoped instructions in its body. Do not add `claude-ready` at creation time.
2. **Apply the label** to the existing issue in a separate call: `POST /repos/yrathbone/creating-tomorrow-app/issues/<number>/labels` with `labels: ["claude-ready"]`.

Why two steps: the Claude task listens for GitHub's `issues.labeled` event. Writing `claude-ready` into the body or a comment, or supplying it at creation, does not reliably produce that event. The label application is **TRIGGERED**, not proof of pickup.

Precedent: issue #275 was triggered by a separate label application, and its own comments record a `[CLAUDE STARTED]` (2026-12-06T03:02:31Z) and a `[CLAUDE COMPLETED]` (03:02:55Z). That is reported by the #275 thread; the event log was not re-checked for this document.

## 2. Assignment ID, duplicate suppression, and changed scope

**Assignment ID.** Each request is one assignment. Its ID is the GitHub comment ID of a comment request, or, for a label-only request, the ID of the `issues.labeled` event that started it. Every `[CLAUDE STARTED]` and terminal comment names the assignment ID it belongs to. Dedupe is keyed on the assignment ID, never on the issue number alone, so a later assignment on the same issue is not suppressed by an earlier one.

**Scope fingerprint.** The `[CLAUDE STARTED]` comment records the SHA-256 of the issue body text at pickup. It is how a re-trigger is told apart from a changed scope.

**Trigger handling.** Before acting on any `issues.labeled` event, read all comments on the issue. Then:

| Thread state at trigger | Decision |
|---|---|
| A `[CLAUDE STARTED]` already names this assignment ID, and no terminal comment follows | **Duplicate.** Post no new STARTED comment. At most, add one short note linking the existing one. Stop. |
| A terminal comment (`COMPLETED` / `BLOCKED`) follows the latest STARTED, and the current body fingerprint equals the one recorded at that pickup | **Closed.** Do not repeat the work. Report that the assignment is closed and link the terminal comment. A re-application of the label does not reopen it. |
| The current body fingerprint differs from the fingerprint recorded at the latest pickup (changed scope) | **New assignment, only with fresh founder authorization.** First look in the thread for a comment from the founder account (`yrathbone`), posted after the latest body edit, that explicitly approves the revised scope. If it exists, post a new `[CLAUDE STARTED]` that names the new assignment ID, the new scope, and that authorization comment, and links the previous STARTED and terminal comments. If it does not exist, post no STARTED comment, change nothing, and report the assignment as `AWAITING_FOUNDER_APPROVAL` (changed scope). A label event, a body edit, a Data or Codex comment, or approval of the old scope does not count as authorization. |
| No `[CLAUDE STARTED]` for this assignment ID | **Pickup needed.** Continue to the pickup check below. |

A trigger that produces no `[CLAUDE STARTED]` is `TRIGGERED`, not `PICKED_UP`. Report it as unverified and investigate. Do not re-apply the label repeatedly.

**Pickup check (before any work).** Confirm that no other engineering assignment is active across the queue (issue #280: one active Claude assignment at a time). An assignment is active when its latest `[CLAUDE STARTED]` has no later terminal marker on the same issue. Proceed only when no other assignment is active.

## 3. Concurrency limit (acknowledged, not closed)

The pickup check is read-then-post. GitHub gives no atomic claim on an issue. Two trigger handlers that run close together can both read "no `[CLAUDE STARTED]`" and both post one.

Mitigation in this protocol: after posting `[CLAUDE STARTED]`, re-read the thread. If an earlier `[CLAUDE STARTED]` names the same assignment ID, the earliest one wins; the later agent posts nothing more, links to it, and stops.

This reduces duplicates. It does not prevent them. **The protocol is therefore duplicate-suppressing, not idempotent under concurrency.** Exact-once pickup needs an atomic claim or a single dispatcher outside GitHub's comment API (for example a lock). Neither is in place. Whether that risk justifies the infrastructure is a **founder decision**.

## 4. Lifecycle states

| State | Meaning | How to prove it on GitHub |
|---|---|---|
| `QUEUED` | Work is requested but nobody has picked it up. | Issue or PR has a request whose assignment ID has no `[CLAUDE STARTED]` comment and no `claude-ready` label event. |
| `TRIGGERED` | A `claude-ready` label was applied for the current request. | An `issues.labeled` event with label `claude-ready` exists, after the request was created or last changed, and its event ID is recorded as the assignment ID. This shows label application only. It does not show delivery to an agent, or pickup. |
| `DELIVERED` | The runtime received the webhook for that label event. | Not provable from GitHub alone. Record it only when the runtime exposes a delivery or session ID, and say so ("delivery reported by the runtime"). Never infer it from the label. |
| `PICKED_UP` | An agent has accepted the assignment. | A `[CLAUDE STARTED]` comment exists with a UTC timestamp, the assignment ID, and the scope fingerprint. |
| `IN_PROGRESS` | Work is underway. | The same `[CLAUDE STARTED]` comment, with status `IN_PROGRESS`, and no later terminal comment. |
| `COMPLETED` | Work is done and verified within scope. | A `[CLAUDE COMPLETED]` comment with branch, full commit SHA, test results, and PR links. |
| `BLOCKED` | Work cannot continue without something outside the agent's control. | A `[CLAUDE BLOCKED]` comment naming the blocker and the decision or access needed. |
| `FAILED` | The attempt ended with an error and the work is not usable. | A `[CLAUDE BLOCKED]` comment with status `FAILED` and the error. |
| `AWAITING_FOUNDER_APPROVAL` | Work is ready, but the next step needs the founder. | A `[CLAUDE COMPLETED]` comment whose "next authorized action" names the founder decision. This is a status inside the completion comment, not a separate marker. |

A label, a webhook delivery, or a scheduled run by itself is not evidence of execution. Only the agent's own comment, with a commit SHA or PR link, records work.

## 5. Rules

1. Post `[CLAUDE STARTED]` once per assignment ID, after the pickup check. A new assignment ID gets its own STARTED comment and links the earlier ones. A changed scope gets one only after fresh founder authorization of the revised scope is recorded in the thread (section 2, changed-scope row). Until then, report `AWAITING_FOUNDER_APPROVAL`.
2. Post exactly one terminal comment (`COMPLETED`, `BLOCKED`, or `FAILED`) per pickup. If the status changes later, post a new comment and link the earlier one.
3. Use full commit SHAs. Do not invent run IDs. If the runtime exposes no ID, write "none exposed".
4. Keep sensitive detail (credentials, personal data, internal hostnames) out of public threads. Put it in the private operations repository and link to it by name only.
5. Separate what was verified from what another agent reported. Label each line "verified by this run" or "reported by <agent>".
6. A pickup or completion comment never grants approval. Merge, deploy, production change, retention enablement, and credential rotation each need an explicit founder decision recorded in the thread.
7. **Attribution:** every comment this process posts ends with the footer line `_Generated by [Claude Code](https://claude.ai/code)_`. This applies to STARTED, terminal, duplicate, and closed notes alike.
8. Never auto-merge, deploy, delete real user data, change cloud or credential settings, or start paid external reviews without an explicit founder approval recorded in the thread.

## 6. Alignment with the #297 dry-run classifier

PR #297 defines the Agent Stage values a Project field would show. This table maps the lifecycle onto them.

| Lifecycle evidence | #297 Agent Stage |
|---|---|
| No trusted marker, no `claude-ready` label | QUEUED |
| `claude-ready` label, no trusted marker | TRIGGERED |
| `DELIVERED` (not shown on GitHub) | no separate stage; remains TRIGGERED |
| Latest trusted marker is STARTED (`PICKED_UP`, `IN_PROGRESS`) | WORKING |
| Latest trusted marker is BLOCKED (`BLOCKED`, `FAILED`) | BLOCKED |
| Latest is COMPLETED (including `AWAITING_FOUNDER_APPROVAL`), no linked PR | ENGINEERING COMPLETE |
| Latest is COMPLETED, linked PR, no Codex receipt for the current head | AWAITING CODEX |
| Latest is COMPLETED, linked PR, Codex receipt for the current head | REVIEW COMPLETE |

REVIEW COMPLETE means only that a Codex receipt exists for the current head. It does not mean release approved.

**Known differences (not fixed by this document; for Data to triage):**

1. **Assignment IDs are not used by the classifier.** `classify()` in `.github/scripts/mission_control_sync.py` (PR #297) checks the latest marker before the `claude-ready` label. So if an issue already has a COMPLETED or BLOCKED marker and a new `claude-ready` label is applied, the classifier keeps the old stage (for example ENGINEERING COMPLETE or REVIEW COMPLETE) and does not show TRIGGERED. It is a dry run with no write path, but the displayed stage would be wrong for a re-triggered assignment. A fix belongs in a separate assignment on #297.
2. **`FAILED` is not a marker.** It is written inside a `[CLAUDE BLOCKED]` comment, so the classifier reads it as BLOCKED. This is intended.
3. **Duplicate and closed states are not classified.** A duplicate trigger on a STARTED assignment shows WORKING, which is correct, and a closed assignment shows its terminal stage. Neither is distinguished from a new assignment (see item 1).
4. The classifier's Project option labels, its Project ID, and its field IDs are not verified against the live Project (see PR #297, "Not verified yet").

## 7. Comment templates

### Pickup

```
## [CLAUDE STARTED] <issue or PR number>: <short scope>

- Status: `IN_PROGRESS`
- Assignment ID: <request comment ID, or labeled event ID>
- Scope fingerprint: <SHA-256 of the issue body text at pickup>
- Picked up (UTC): <YYYY-MM-DDTHH:MM:SSZ>
- Run identifier: <run ID or link if the runtime exposes one, otherwise "none exposed">
- Scope: <what is in scope, and what is explicitly out of scope>
- Branch: <review branch, if any>
- Links to earlier comments for this issue: <none, or the earlier STARTED and terminal comments>

_Generated by [Claude Code](https://claude.ai/code)_
```

### Completion or blocker

```
## [CLAUDE COMPLETED] or [CLAUDE BLOCKED] <issue or PR number>: <short scope>

- Status: `COMPLETED` | `BLOCKED` | `FAILED` | `AWAITING_FOUNDER_APPROVAL`
- Assignment ID: <the same ID as the pickup comment>
- Finished (UTC): <timestamp>
- Branch and commit: <branch> @ <full commit SHA>
- PR: <link, or "none">
- Tests run (exact commands and results):
  - `<command>`: <pass/fail, counts>
- CI status: <check names and state, or "not checked">
- Changes performed: <list>
- Changes NOT performed: <list, including anything out of scope>
- Outstanding risks: <list>
- Next authorized action: <what is allowed next, and who must approve it>

_Generated by [Claude Code](https://claude.ai/code)_
```

## 8. Canonical instruction (copy and paste)

Use this text in Data's project instructions and in the Claude task instructions. Keep the label string exact. Read the templates in section 7 before posting; this block is the summary.

```
GitHub handoff protocol (Creating Tomorrow):
- Repository: yrathbone/creating-tomorrow-app
- Trigger label: claude-ready (exact; lowercase, hyphen, no spaces)
- To hand off work: (1) create the issue with scoped instructions and no trigger label;
  (2) in a separate call, apply the existing label claude-ready to that issue.
- Treat the label as TRIGGERED, not as proof of pickup. Verify the agent's [CLAUDE STARTED]
  comment for PICKED_UP, and [CLAUDE COMPLETED] or [CLAUDE BLOCKED] for the outcome.
- Assignment ID: the request comment ID, or the labeled event ID for a label-only request.
  Every STARTED and terminal comment names it. Dedupe is per assignment ID, not per issue.
- Before any work, read all comments on the issue and check that no other Claude assignment
  is active (latest STARTED with no later terminal marker on its issue).
- Duplicate: if a STARTED already names this assignment ID with no terminal comment after it,
  post no new STARTED; at most link the existing one.
- Closed: if a terminal comment follows the latest STARTED and the issue body is unchanged,
  do not repeat the work; link the terminal comment.
- Changed scope: if the issue body changed since the latest STARTED (scope fingerprint differs),
  do not post STARTED yet. Require explicit founder authorization of the revised scope recorded in
  the thread: a comment from the founder account (yrathbone) posted after the latest body edit that
  approves it. Only then post a new STARTED for the new scope that names the new assignment ID, the
  authorization comment, and links the previous STARTED and terminal comments. Without that
  authorization, post nothing and report AWAITING_FOUNDER_APPROVAL. A label event or body edit
  alone never authorizes pickup.
- Claude must post [CLAUDE STARTED] (UTC, scope, branch, scope fingerprint) once per assignment,
  and exactly one terminal comment per pickup, with full commit SHAs, exact test commands and
  results, CI status, and the next authorized action.
- Pickup is not exact-once. Two near-simultaneous triggers can both post STARTED. After posting,
  re-read the thread; the earliest STARTED for the same assignment ID wins and later agents stop.
- Label the source of each claim as "verified by this run" or "reported by <agent>".
- Nothing in these comments authorizes a merge, deploy, production change, retention enablement,
  credential rotation, or paid review. Those require explicit founder approval.
- Every comment posted under this protocol, including duplicate and closed notes, ends with the
  footer line: _Generated by [Claude Code](https://claude.ai/code)_
```
