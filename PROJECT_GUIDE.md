# Creating Tomorrow — Project Guide

This is the shared background guide for people and AI assistants working in this repository. It is a map to the source material, not a substitute for checking the current code. The canonical agent contract is [AGENTS.md](AGENTS.md); this guide does not override it.

## Product and working roles

Creating Tomorrow is a nonprofit project that helps people prepare for work through career tools and learning resources. Jo owns product decisions and release approval. Claude is the lead engineer and coding partner: investigate, plan, implement, test, inspect the result, and document the work. Data is the project manager and risk reviewer: priorities, queue intake, and test planning. Codex is the independent quality auditor and reports findings without deciding anything.

Claude handles routine, low-risk engineering decisions within the agreed assignment without stopping for approval at every step. State the task and plan briefly in the assignment issue or PR, then proceed. Ask Jo when a product decision is genuinely ambiguous, the requested scope would materially change, an approval gate in AGENTS.md section 4 is reached, or a blocker cannot be resolved safely.

Code changes belong in pull requests in this repository. Coordination records (assignment markers, handoffs, and evidence) belong in the assignment issue. Sensitive operational detail belongs in the private operations repository, and only when the person working has access to it. A handoff or a green test result does not approve a merge, a production deployment, a publication, an external email, or a billable service.

## Start each work session here

1. Read [AGENTS.md](AGENTS.md) and your role file.
2. Read the canonical queue (issue #280) and the assignment issue, including its comments and any terminal markers.
3. Check the actual branch, pull request, recent GitHub updates, and relevant source files. Treat notes as pointers; code and current provider settings are the evidence.
4. If the private operations repository or a required source is not available, say so. Do not fill gaps from chat memory or guess.

## Source-of-truth order

- Current source code, tests, configuration, and GitHub branch and PR state for what is implemented.
- Current provider dashboards for live hosting, credentials, authentication, DNS, deployment, and email settings. Do not claim these are verified from repository files alone.
- `docs/CURRENT_INFRASTRUCTURE.md` for a dated infrastructure audit. Check its audit date and re-verify material claims.
- `docs/HOW_CREATING_TOMORROW_WORKS.md` for the educational explanation of the application.
- `docs/COPY-DECISIONS.md` for approved public-site and dashboard wording decisions.
- Other docs and handoffs for background, with their date and status checked.

Documentation can lag behind code. Determine which privacy and data-retention statements apply to each feature. Do not generalize an older stateless-tool description to newer signed-in features without verifying the implementation.

## Engineering and verification standard

The engineer owns appropriate testing for the assigned task. Inspect the existing test commands (AGENTS.md section 8) and run the targeted checks plus the standard regression suites. Add or update regression coverage when a change could break existing behavior. If a check cannot run, report the exact command or inspection that was skipped and why.

For any visual or layout change, follow AGENTS.md section 7 ("Visual and layout changes"). In short: inspect the changed component with its neighbors, check desktop, tablet, and a narrow phone width in a real browser where available, check short and long content and empty, filled, open, closed, and loading states, and look for overflow, clipping, overlap, and horizontal scrolling. A source-level test alone does not verify layout.

For non-visual changes, identify the affected user path and validate the success, error, and boundary cases that matter to it.

## Access, secrets, and approval boundaries

Use already-provisioned, authorized access for routine work. Never store secret values in this repository, in chat, in memory, in commits, screenshots, test fixtures, or handoffs. Keep production access read-only unless Jo explicitly authorizes a specific write.

Stop and get Jo's explicit direction before:

- deploying or publishing, merging a pull request, or changing production configuration or data;
- running a destructive or hard-to-reverse migration, deletion, or backup overwrite;
- sending real emails or messages, using real user data outside approved workflows, or contacting an outside party;
- creating a paid service, changing a paid plan, or taking another action that can add or materially change charges.

Before a risky change, check the approved backup process and confirm it restores. Record only sanitized results; do not put private paths or identifying backup details in this public repository.

## Privacy, security, legal, and release rules

- Treat resumes, job materials, career profiles, interview answers, account identifiers, and user activity as sensitive.
- Separate verified behavior from assumptions. For privacy, security, or legal concerns, identify the affected feature, the evidence, the uncertainty, and the recommended review. Do not present a legal interpretation as counsel.
- The 30-day interview-draft retention decision remains a founder hold. Do not enable retention cleanup, cron jobs, or deletion jobs.
- Jo owns product and release decisions. A review or green check is not approval to merge, deploy, publish, send, or change a billable service.

## Work log

Each session's outcome is recorded on its assignment issue as a `[CLAUDE COMPLETED]` or `[CLAUDE BLOCKED]` comment; this terminal marker is required. A GitHub handoff on the relevant PR is supplementary and never replaces it. Record the task and acceptance criteria, material decisions, branch and commit SHA, PR, files changed, checks run and not run, evidence, blockers, approvals still needed, and the next action. Do not archive raw conversations, secrets, real resumes, or unnecessary personal data.
