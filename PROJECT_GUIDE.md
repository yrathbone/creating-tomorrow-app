# Creating Tomorrow — Project Guide

This is the shared, provider-neutral starting point for people and AI assistants working in this repository. It is a map to the source material, not a substitute for checking the current code.

## Product and working roles

Creating Tomorrow is a nonprofit project that helps people prepare for work through career tools and learning resources. Jo owns product decisions and release approval. Claude is the primary coding partner. Data provides independent review, test planning, privacy/security and legal-risk spotting, and project coordination when Jo asks.

Keep the handoff clear: code changes belong in the app repository and pull requests; current operational status and sanitized handoffs belong in the private `creating-tomorrow-ops` repository. A handoff or a green test result does not approve a merge, production deployment, publication, external email, or billable service.

## Start each work session here

1. Read this guide and the latest `CURRENT_STATE.md` in the private ops repository.
2. Read the newest relevant handoff under `handoffs/from-claude/` or `handoffs/from-data/`.
3. Check the actual branch, pull request, commits, and relevant source files. Treat notes as pointers; code and current provider settings are the evidence.
4. Before changing code, tell Jo what you believe the task, current state, and next step are. Mark anything not verified as unknown.
5. Make focused changes on a branch and report the exact files, branch, commit or PR, checks run and not run, blockers, and next action.

If the private ops repo or required source is not available, say so. Do not fill gaps from chat memory or guess.

## Source-of-truth order

- Current source code, tests, configuration, and GitHub branch/PR state for what is implemented.
- Current provider dashboards for live hosting, credentials, authentication, DNS, deployment, and email settings. Do not claim these are verified from repository files alone.
- `docs/CURRENT_INFRASTRUCTURE.md` for a dated infrastructure audit; check its audit date and re-verify material claims.
- `docs/HOW_CREATING_TOMORROW_WORKS.md` for the educational explanation of the application.
- `docs/COPY-DECISIONS.md` for approved public-site and dashboard wording decisions.
- Other docs and handoffs for background, with their date and status checked.

Documentation can lag behind code. In particular, determine which privacy and data-retention statements apply to each feature; do not generalize an older stateless-tool description to newer signed-in features without verifying the implementation.

## Privacy, security, and release rules

- Treat resumes, job materials, career profiles, interview answers, account identifiers, and user activity as sensitive.
- Never put credentials, API-key values, access tokens, database URLs, private keys, or real user data in chat, code, commits, handoffs, screenshots, or test fixtures.
- Document only secret variable names, where the value is managed, and when/how access was verified. Never record the secret itself.
- Separate verified behavior from assumptions. For privacy, security, or legal concerns, identify the affected feature, evidence, uncertainty, and recommended review. Do not present a legal interpretation as counsel.
- Do not deploy, publish, send real emails, change production settings, or create billable services without Jo's explicit direction.
- Run only the checks Jo requested. Report exact results and environment limits; do not call unrun checks passed.

## Cross-assistant context

`AGENTS.md` and `CLAUDE.md` point coding agents to this guide. They help when Codex or Claude Code is operating in a checkout of this repository. ChatGPT or Claude web projects may not automatically read GitHub files: explicitly connect, attach, or ask the assistant to read this guide, the current state, and the latest handoff at session start.
