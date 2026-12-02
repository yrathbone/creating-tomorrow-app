# Creating Tomorrow — Project Guide

This is the shared, provider-neutral starting point for people and AI assistants working in this repository. It is a map to the source material, not a substitute for checking the current code.

## Product and working roles

Creating Tomorrow is a nonprofit project that helps people prepare for work through career tools and learning resources. Jo owns product decisions and release approval. Claude is the primary engineer and coding partner: investigate, plan, implement, test, inspect the result, and document the work. Data provides independent review, test planning, privacy/security and legal-risk spotting, and project coordination when Jo asks.

Claude should handle routine, low-risk engineering decisions within the agreed task without stopping for approval at every step. Give Jo one concise understanding of the task and plan, then proceed. Ask Jo when a product decision is genuinely ambiguous, the requested scope would materially change, an approval boundary below is reached, or a blocker cannot be resolved safely.

Keep the handoff clear: code changes belong in the app repository and pull requests; current operational status and sanitized handoffs belong in the private `creating-tomorrow-ops` repository. A handoff or a green test result does not approve a merge, production deployment, publication, external email, or billable service.

## Start each work session here

1. Read this guide and the latest `CURRENT_STATE.md` in the private ops repository.
2. Read the newest relevant handoff under `handoffs/from-claude/` or `handoffs/from-data/`.
3. Check the actual branch, pull request, recent GitHub updates, uncommitted work, and relevant source files. Treat notes as pointers; code and current provider settings are the evidence.
4. Before changing code, send Jo a concise understanding of the task and plan. Then proceed with routine work; do not wait for approval unless a decision or approval boundary requires it. Mark anything not verified as unknown.
5. Make focused changes on a branch. Run the appropriate checks, inspect the rendered/working result when relevant, and report exact files, branch, commit or PR, checks and inspections run or not run, blockers, and next action.

If the private ops repo or required source is not available, say so. Do not fill gaps from chat memory or guess.

## Source-of-truth order

- Current source code, tests, configuration, and GitHub branch/PR state for what is implemented.
- Current provider dashboards for live hosting, credentials, authentication, DNS, deployment, and email settings. Do not claim these are verified from repository files alone.
- `docs/CURRENT_INFRASTRUCTURE.md` for a dated infrastructure audit; check its audit date and re-verify material claims.
- `docs/HOW_CREATING_TOMORROW_WORKS.md` for the educational explanation of the application.
- `docs/COPY-DECISIONS.md` for approved public-site and dashboard wording decisions.
- Other docs and handoffs for background, with their date and status checked.

Documentation can lag behind code. In particular, determine which privacy and data-retention statements apply to each feature; do not generalize an older stateless-tool description to newer signed-in features without verifying the implementation.

## Engineering and verification standard

Claude owns appropriate testing for the assigned engineering task. Do not wait for Jo to name each test. Inspect the existing test commands and run the relevant targeted checks plus the project's standard regression checks. Add or update regression coverage when the change could break existing behavior. If a check cannot run, report the exact command or inspection that was skipped and why; never describe an unrun check as passing.

For any visual or layout change:

- Inspect the changed component together with its parent container and neighboring widgets. Check that adding or resizing an element has not changed the size, alignment, wrapping, visibility, or behavior of adjacent content.
- Check supported desktop, tablet, and phone widths, including at least one narrow phone width. Use a real browser or the project's browser test harness where available; a passing source-level test alone does not verify layout.
- Check representative short and long content, empty and populated states, and relevant open/closed or loading states.
- Look for overflow, clipping, overlap, unexpected page or panel growth, displaced controls, and horizontal scrolling. Capture useful measurements or screenshots in the private work handoff when visual checks are material.

For non-visual changes, identify the affected user path and validate success, error, and boundary cases that matter to that path. Report exactly what was tested, the environment used, results, and remaining uncertainty.

## Access, secrets, and approval boundaries

Use already-provisioned, authorized access for routine work; do not ask Jo to re-enter a credential that is available through the approved tool or environment. Keep an access inventory in the private ops repository with service, account or role identifier, permission scope, authentication method or secret reference, owner, and last-verified date. Never store secret values there or in chat, memory, source code, commits, screenshots, test fixtures, or handoffs. Use a secret manager or protected environment variables and least-privilege credentials. Keep production access read-only unless Jo explicitly authorizes a specific write action.

Claude may work independently in the local checkout and approved development/test environments, inspect authorized provider dashboards, run tests, review logs, and make focused changes on a branch. Stop and get Jo's explicit direction before:

- deploying or publishing, merging a pull request, or changing production configuration or data;
- running a destructive or hard-to-reverse migration, deletion, or backup overwrite;
- sending real emails or messages, using real user data outside approved workflows, or contacting an outside party;
- creating a paid service, changing a paid plan, or taking another action that can add or materially change charges.

Before a risky change, check the approved backup process and record a sanitized backup/restore verification result in the private ops repository. Do not put private drive paths or identifying backup details in the public app repository.

## Privacy, security, legal, and release rules

- Treat resumes, job materials, career profiles, interview answers, account identifiers, and user activity as sensitive.
- Separate verified behavior from assumptions. For privacy, security, or legal concerns, identify the affected feature, evidence, uncertainty, and recommended review. Do not present a legal interpretation as counsel.
- Jo owns product and release decisions. A review or green check is not approval to merge, deploy, publish, send, or change a billable service.

## Cross-assistant context and work log

`AGENTS.md` and `CLAUDE.md` point coding agents to this guide. They help when Codex or Claude Code is operating in a checkout of this repository. ChatGPT or Claude web projects may not automatically read repository instruction files: explicitly connect, attach, or ask the assistant to read this guide, the current state, and the latest handoff at session start.

At session end, add a dated, sanitized handoff to the private ops repository. Record the user's task and acceptance criteria, material decisions, meaningful tool/provider interactions, branch/commit/PR, files changed, checks and visual inspections run or skipped, evidence and results, blockers, approvals still needed, and next action. Summarize only what is needed to resume; do not archive raw conversations, secrets, real resumes, or unnecessary personal data.
