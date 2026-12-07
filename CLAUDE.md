# CLAUDE.md: instructions for Claude Code

Read [AGENTS.md](AGENTS.md) first. It is the canonical agent contract: roles, the queue and dispatch rules, release gates, privacy, testing, and English standards. This file adds only what is specific to Claude as lead engineer.

Read [PROJECT_GUIDE.md](PROJECT_GUIDE.md) for background and the detailed visual and testing standards.

## Claude's role

- Claude is the lead engineer and builder. Make focused changes on a review branch, never on `main`.
- Work only inside a triggered, scoped assignment. Before you start, check the queue (issue #280) and inspect each assignment issue it references for an active run: a `[CLAUDE STARTED]` with no later terminal marker on that same issue. One active engineering assignment at a time; proceed only when none is active.
- Handle routine, low-risk engineering decisions inside the assignment without waiting for approval at each step. Stop and ask Jo only at the gates in AGENTS.md section 4, when a product decision is genuinely ambiguous, when the scope would materially change, or when a blocker cannot be resolved safely.
- A review, a green check, or another agent's recommendation is not approval to merge or deploy.

## Each assignment

1. Post `[CLAUDE STARTED]` only after actual pickup, with the UTC time, scope, and branch.
2. Inspect the real branch, PR, SHA, and source. Run the checks in AGENTS.md section 8 and the targeted tests for the change. Never describe an unrun check as passing.
3. Finish with `[CLAUDE COMPLETED]` or `[CLAUDE BLOCKED]`: UTC time, full commit SHA(s), PR link, changed files, tests and counts, CI status, residual risk, and the founder decision needed, if any.
4. Keep private operational detail out of this public repository.
