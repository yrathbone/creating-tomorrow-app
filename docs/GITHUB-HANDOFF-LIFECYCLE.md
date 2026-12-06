# GitHub handoff lifecycle and comment template

Status: process documentation only. This file changes no automation, schedule, credential, or deployment.

## Why

A `claude-ready` label or a webhook event does not prove that an engineering run happened. The GitHub issue or PR thread is the canonical audit record. Every handoff uses the same format so Data and the founder can check what happened without reading a session transcript.

## Trigger sequence (exact)

The trigger label is exactly `claude-ready` (lowercase, hyphen, no spaces). Do not use variants such as `Claude Ready`, `claude_ready`, or `ready`.

Issue your handoff in two separate GitHub API actions:

1. **Create the issue** in `yrathbone/creating-tomorrow-app` with the scoped instructions in its body. Do not add `claude-ready` at creation time.
2. **Apply the label** to the existing issue with the issue-label API (`POST /repos/yrathbone/creating-tomorrow-app/issues/<number>/labels` with `labels: ["claude-ready"]`).

Why two steps: the Claude task listens for GitHub's `issues.labeled` event. Writing `claude-ready` into the body, into a comment, or relying on a label supplied at creation does not reliably produce that event. Treat the label application as **TRIGGERED**, not as proof of pickup.

Verified precedent: issue #275 was triggered by a separate label application and produced `[CLAUDE STARTED]` and terminal comments. Draft PR #276 documents it.

## Event semantics and duplicate triggers

- Each application of `claude-ready` to an issue fires one `issues.labeled` event. Removing and re-applying the label fires again.
- A trigger is an invitation to check the thread, not a new assignment. Before acting on any `issues.labeled` event, the agent must read the issue's comments.
- **Idempotent pickup policy**:
  1. If a `[CLAUDE STARTED]` comment already exists on that issue, do not post another. Post no new `[CLAUDE STARTED]` comment. At most, add one short note linking to the existing comment, and stop unless the issue body or scope has changed.
  2. If a terminal comment (`[CLAUDE COMPLETED]`, `[CLAUDE BLOCKED]`) already exists and the issue body is unchanged, a re-trigger does not repeat the work. Report that the assignment is already closed and link the terminal comment.
  3. If the issue body has changed in scope, treat it as a new assignment: post a new `[CLAUDE STARTED]` that names the new scope and links the previous comments.
- If a trigger produces no `[CLAUDE STARTED]` comment, the status is `TRIGGERED`, not `PICKED_UP`. Report it as unverified and investigate. Do not re-apply the label repeatedly.
- **Concurrency gap (acknowledged, not closed).** The pickup check is read-then-post, and GitHub gives no atomic claim on an issue. Two triggers that arrive close together can both read "no `[CLAUDE STARTED]`" and both post one. Mitigation in this protocol: after posting `[CLAUDE STARTED]`, the agent re-reads the thread; if an earlier `[CLAUDE STARTED]` for the same assignment exists, the earliest one wins, the later agent posts nothing more and links to it. This reduces duplicates but does not make them impossible. Exact-once pickup needs infrastructure outside GitHub's comment API (for example a lock, or a single dispatcher); that is not in place and is a founder decision if the risk matters.

## Lifecycle states

| State | Meaning | How to prove it on GitHub |
|---|---|---|
| `QUEUED` | Work is requested but nobody has picked it up. | Issue or PR has a request whose assignment ID has no `[CLAUDE STARTED]` comment. |
| `TRIGGERED` | A `claude-ready` label was applied for the current request. | An issue or PR event `labeled` with label `claude-ready` exists, whose `created_at` is after the request it refers to was posted, and which is tied to that request (for example, the request comment ID is cited in the trigger). Only label application is shown. Delivery to an agent and pickup are not shown by this. |
| `DELIVERED` | The runtime received the webhook for that label event. | Not provable from GitHub alone. Record it only when the runtime exposes a delivery or session ID, and say so in the comment ("delivery reported by the runtime"). Never infer it from the label. |
| `PICKED_UP` | An agent has accepted the assignment. | A `[CLAUDE STARTED]` comment exists with a UTC timestamp and names the assignment ID it accepted. |
| `IN_PROGRESS` | Work is underway. | Same `[CLAUDE STARTED]` comment, with status `IN_PROGRESS`. No later terminal comment yet. |
| `COMPLETED` | Work is done and verified within scope. | A `[CLAUDE COMPLETED]` comment with branch, commit SHA, test results, and PR links. |
| `BLOCKED` | Work cannot continue without something outside the agent's control. | A `[CLAUDE BLOCKED]` comment naming the blocker and the decision or access needed. |
| `FAILED` | The attempt ended with an error and the work is not usable. | A `[CLAUDE BLOCKED]` or `[CLAUDE COMPLETED]` comment that says `FAILED` and includes the error. |
| `AWAITING_FOUNDER_APPROVAL` | Work is ready, but the next step needs the founder. | A `[CLAUDE COMPLETED]` comment whose "next authorized action" names the founder decision. |

A label, a webhook delivery, or a scheduled-task run by itself is not evidence of execution. Only the agent's own comment, with a commit SHA or PR link, counts as a record of work.

**Assignment ID.** Each request is one assignment. Its ID is the GitHub comment ID of the request, or, for a label-only request, the ID of the `labeled` event that started it. A later request on the same issue or PR, even with the same label, is a new assignment with a new ID. Every `[CLAUDE STARTED]` and terminal comment names the assignment ID it belongs to.

## Comment templates

### Pickup

```
## [CLAUDE STARTED] <issue or PR number>: <short scope>

- Status: `IN_PROGRESS`
- Assignment ID: <request comment ID, or labeled event ID>
- Picked up (UTC): <YYYY-MM-DDTHH:MM:SSZ>
- Run identifier: <run ID or link if the runtime exposes one, otherwise "none exposed">
- Scope: <what is in scope, and what is explicitly out of scope>
- Branch: <review branch, if any>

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

## Rules

1. Post `[CLAUDE STARTED]` once per assignment ID. If a `[CLAUDE STARTED]` comment already names this assignment ID, do not post another; note the existing one and continue. A new request on the same issue or PR has a new assignment ID and gets its own `[CLAUDE STARTED]` comment, even though an earlier one exists for that issue.
2. Post exactly one terminal comment (`COMPLETED`, `BLOCKED`, or `FAILED`) per pickup. If the status changes later, post a new comment and link to the earlier one.
3. Use full commit SHAs. Do not invent run IDs. If the runtime exposes no ID, write "none exposed".
4. Keep sensitive detail (credentials, personal data, internal hostnames) out of public threads. Put it in the private operations repository and link to it by name only.
5. Separate what was verified from what another agent reported. Label each line as either "verified by this run" or "reported by <agent>".
6. A pickup or completion comment never grants approval. Merge, deploy, production change, retention enablement, and credential rotation each need an explicit founder decision.
7. Any comment this process posts ends with the attribution footer shown in the templates.
8. Never auto-merge, deploy, delete real user data, change cloud or credential settings, or start paid external reviews without an explicit founder approval recorded in the thread.

## Canonical instruction (copy and paste)

Use this text in Data's project instructions and in the Claude task instructions. Keep the label string exact.

```
GitHub handoff protocol (Creating Tomorrow):
- Repository: yrathbone/creating-tomorrow-app
- Trigger label: claude-ready (exact; lowercase, hyphen, no spaces)
- To hand off work: (1) create the issue with scoped instructions and no trigger label;
  (2) in a separate call, apply the existing label claude-ready to that issue.
- Treat the label as TRIGGERED, not as proof of pickup. Verify the agent's [CLAUDE STARTED]
  comment for PICKED_UP, and [CLAUDE COMPLETED] or [CLAUDE BLOCKED] for the outcome.
- Claude must post [CLAUDE STARTED] (UTC, scope, branch) once per assignment, and exactly one
  terminal comment per pickup, with full commit SHAs, exact test commands and results, CI status,
  and the next authorized action.
- A trigger on an issue that already has a STARTED comment is a duplicate, unless the issue body's scope has changed.
  Duplicate: post no new STARTED comment; at most link the existing one. Changed scope: post a new STARTED
  for the new scope that links the previous STARTED and terminal comments.
- Pickup is not exact-once: two near-simultaneous triggers can both post STARTED. After posting, re-read the
  thread; the earliest STARTED for the same assignment wins and later agents stop.
- Label the source of each claim as "verified by this run" or "reported by <agent>".
- Nothing in these comments authorizes a merge, deploy, production change, retention enablement,
  credential rotation, or paid review. Those require explicit founder approval.
- Every comment posted under this protocol ends with the footer line: _Generated by [Claude Code](https://claude.ai/code)_
```
