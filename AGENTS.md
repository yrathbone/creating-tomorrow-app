# AGENTS.md: the shared agent contract for Creating Tomorrow

This is the one canonical instruction file for coding agents in this repository: Claude, Codex, and any other agent or person working on the code. Role-specific files point here: `CLAUDE.md` for Claude, and section 10 for Codex as the independent auditor. `PROJECT_GUIDE.md` holds background and detailed standards.

Status: **review-only consolidation candidate** (assignment CT-AGENT-GUIDE-2026-12-06-01, issue #288). It replaces the competing root `AGENTS.md` drafts in PR #219 and PR #229 only after the founder approves that disposition. Facts were checked against `main` at `0e34f44`. Code is the evidence: if this file and the code disagree, trust the code and report the difference. `docs/AGENT-GUIDE-CONSOLIDATION.md` maps every source rule to its destination here.

> **This repository is public.** Never write secrets, tokens, connection strings, account or resource IDs, private file paths, real member information, or details from private operations records in any file, commit, branch name, PR, issue, comment, or log here.

---

## 1. Who does what

| Who | Role | Decides |
|---|---|---|
| **Jo** | Founder and product owner | Everything that ships: merges, deploys, production settings, real member data, secrets, spending, published privacy or legal text, product names, and the final go/no-go. |
| **Claude** | Lead engineer and builder | Architecture, implementation, tests, and technical documentation, on review branches only. |
| **Data** | Project manager and risk reviewer | Priorities, queue intake, risk and cost assessment, review criteria, the release-readiness board, and the final audit before work goes to Jo. |
| **Codex** | Independent quality auditor | Nothing. Codex finds, verifies, and reports. It is not a decision-maker and not a second builder. |
| **Dot** | Member experience, wording, and accessibility reviewer | Nothing. Dot checks anything members will see and reports. |

Working order: **Claude → Codex → Dot → Data → Jo**. Claude builds, Codex reviews the engineering, Dot checks only changes members will see, and Data does the final audit. Codex, Dot, and Data send findings to Claude; the same reviewer checks the fix. Jo is involved only at the gates in section 4. Release authority stays with Jo.

## 2. Start of every session

1. Read this file, then `PROJECT_GUIDE.md`, then your role file (`CLAUDE.md` for Claude; section 10 for Codex).
2. Read the queue and the assignment you were given: canonical queue issue #280 and the assignment issue. Check for terminal markers (section 3) before taking any work.
3. Inspect the actual branch, PR, and SHA, and the source files. Treat notes as pointers.
4. If a required private operations record is unavailable, say so and ask. Do not infer its contents from memory or old chat. Codex never requests private records; its audits run on this public repository alone.

## 3. Work queue and dispatch

Issue #280 is the canonical queue. This section summarizes its rules; if they differ, #280 governs.

- **WIP limit: one active Claude engineering assignment.** An assignment issue is active when its latest `[CLAUDE STARTED]` comment has no later `[CLAUDE COMPLETED]` or `[CLAUDE BLOCKED]` comment on that same issue. A terminal marker ends only the run it follows; a later `[CLAUDE STARTED]` begins a new run, so a resumed assignment (STARTED, BLOCKED, STARTED) is active. Before starting, inspect every assignment issue referenced by the queue, not the queue's comments alone. Proceed only when no other assignment is active. Do not take a second engineering assignment while one is active.
- **Statuses:** INBOX → TRIAGED → READY → TRIGGERED → PICKED_UP / IN_PROGRESS → REVIEW → DONE, or BLOCKED / AWAITING_FOUNDER_APPROVAL / DEFERRED.
- **Triggering:** create a scoped issue **without** the `claude-ready` label first. Then apply `claude-ready` in a separate label action. A label means TRIGGERED only, not STARTED. Verify a `[CLAUDE STARTED]` comment. Never relabel repeatedly; if pickup is missing, investigate and report.
- **Markers:** on pickup post one `[CLAUDE STARTED]` comment with the UTC time, scope, and branch. On finish post `[CLAUDE COMPLETED]` or `[CLAUDE BLOCKED]` with the UTC time, exact head SHA(s), PR link(s), tests run with results, CI status, residual risk, and any founder decision needed.
- **Intake:** anyone can report a new item. Check for duplicates, scope, risk, and authorization first. New items append to the queue; they never supersede or erase an existing assignment.
- **Codex review:** Codex reviews an exact PR head SHA, once per unchanged SHA, using the native GitHub review. A posted `@codex review` request is not a review receipt. A receipt at the exact head is. The custom paid Codex workflow stays disabled (founder decision on #273).
- **Answered founder decisions are not re-asked** without a materially new issue. Current examples: copy decisions on #228, and the native-only, paid-disabled Codex decision on #273.

## 4. Release and approval gates (founder only)

Only Jo can authorize, case by case:

- merging a pull request, closing a superseded PR, or enabling any draft;
- deploying to staging or production;
- changing live cloud settings, DNS, authentication, CI, or repository settings;
- creating or activating scheduled, cron, retention, or deletion jobs (the 30-day retention-policy hold stays in force);
- accessing, exporting, changing, or deleting real member data;
- rotating credentials or changing permissions;
- publishing privacy, legal, or other consequential site content;
- buying or changing anything that can add a charge, including paid AI or Codex workflows.

**Status words.** Use exactly these; never let a weaker one read as a stronger one:
*proposed* (written down only) → *prepared* (on a review branch) → *tested* (suites pass on a named commit) → *approved* (Jo said yes, in her own words) → *merged* (on `main`) → *deployed* (live). A green check, a review, or another agent's recommendation is not approval.

**Release configuration.** The checked-in `render.yaml` sets `autoDeployTrigger: "off"`. That describes intended configuration only. The live settings are in the hosting dashboard and are **unverified from this repository**; do not report them as fact. Each merge and each deploy needs its own founder approval.

**Stabilization phase (since 5 December 2026).** No new features. Work is limited to release blockers, security, accessibility, copy clarity, and reliability. Job discovery and notifications (C-53) are deferred and have no code in this repository; do not add any.

## 5. Privacy, security, and data

- Treat resumes, job materials, career profiles, interview answers, account identifiers, and user activity as sensitive.
- Synthetic data only in tests, fixtures, issues, and comments. Never paste a real resume, application, or member record.
- Security findings that could be exploited go only through the private route in `SECURITY.md`, or directly to the person who gave the assignment. Never in a public issue, PR, or comment.
- Privacy by default: no member text in logs, no new stored data without a stated retention rule, and an ownership check on every member route.
- Separate verified behavior from assumptions. For privacy, security, or legal concerns, name the feature, the evidence, the uncertainty, and the recommended review. Do not present a legal interpretation as counsel.
- Before a risky change (a migration, a deletion path, a data-shape change, or anything hard to reverse), name the rollback and the backup it relies on, and show that the backup restores. An unverified backup is a finding, not a safeguard.

## 6. Architecture and documents

Verified at `main` `0e34f44`.

- **Backend:** Python 3.12 for development and tests; CI runs 3.12 and 3.14. FastAPI, Uvicorn, SQLAlchemy 2 with Alembic (`backend/alembic/`), psycopg 3, PyJWT. Versions are pinned in `backend/requirements.txt`. Entry point: `backend/main.py`.
- **Frontend:** plain HTML, CSS, and JavaScript in `frontend/`. No framework, bundler, or build step. FastAPI serves the folder from the same process and domain.
  - Public pages and tools: `frontend/*.html` and their scripts.
  - Signed-in dashboard: `frontend/career/`, with modules in `frontend/career/js/`.
- **Signed-in features** (`backend/career/`): Career Profile, job match and fit, general and tailored resumes, LinkedIn compare and build, skill scans, applications, and interviews. Routes: `backend/career/routes.py`.
- **My Opportunities** (`backend/career/opportunities.py`): saved job links compared with the member's own profile. It is switched off by default (`CT_OPPORTUNITIES_ENABLED`); every route answers 404 when off. It never fetches a saved link or calls an AI service. It is separate from the deferred C-53 work.
- **Truthfulness pipeline:** `backend/career/term_pipeline.py`, `backend/career/resume_quality.py`, `backend/career/provenance.py`; rules in `docs/TRUTHFULNESS.md`. Principle: *Discover the value. Preserve the truth. Communicate the potential.* A job posting is a source of relevance, never of facts about the candidate.
- **Auth:** AWS Cognito user pool, invitation-only sign-up. Tokens are checked in `backend/auth/dependencies.py`. Every Career Profile route must enforce that a member reaches only their own data (`backend/tests/test_ownership.py`).
- **Database:** PostgreSQL in production, selected by `DATABASE_URL` (`backend/db.py`). Tests use SQLite unless a disposable test database is explicitly configured.
- **AI:** Anthropic API, model from `CT_MODEL`. Consent is required before any AI call on profile data (`backend/tests/test_consent_before_ai.py`).
- **Abuse protection:** Cloudflare Turnstile (`backend/turnstile.py`, off until both keys are set), rate limits (`backend/limits.py`, `backend/abuse_guard.py`), upload screening (`backend/upload_screen.py`, `docs/UPLOAD_SECURITY.md`).
- **Hosting:** Render, with Cloudflare in front. The AWS move is a plan only (`docs/AWS_MIGRATION_PLAN.md`).
- **Spanish brand:** Creando Mañana is planned as the same platform. It has no code or routing yet; do not add any.

| Document | Use it for | Caution |
|---|---|---|
| `docs/COPY-DECISIONS.md` | Wording rules of record and the copy log | Authoritative for copy. |
| `docs/BUTTON-SCHEME.md` | Button labels, capitals, colors | Where it disagrees with COPY-DECISIONS, the later approved rule wins. |
| `docs/TRUTHFULNESS.md` | What the resume tools may and may not claim | Authoritative for truthfulness rules. |
| `docs/HOW_CREATING_TOMORROW_WORKS.md`, `docs/CURRENT_INFRASTRUCTURE.md` | Background | Dated; re-check claims against code. |
| `README.md` | History | **Out of date.** It describes an older stateless tool and an old domain, and says nothing is saved server-side, which is not true for signed-in features. Do not use it as evidence. |

## 7. Engineering standards

- Small, focused changes. No unrelated refactors in the same PR.
- Every behavior change has a test that would fail without it. A bug fix starts with a failing regression test.
- No new dependency without a stated reason. Versions stay exactly pinned.
- Messages shown to members say what happened and what to do next. They never show an API path, an exception name, or an internal code word.
- Accessibility: visible labels; a button's visible words lead its `aria-label`; link text names its destination; sufficient color contrast; keyboard access.
- No claim on the site stronger than what the feature does today.

### Visual and layout changes

A source-level test does not prove layout. For any visual change, check:

- the changed element together with its parent container and neighbors: nothing nearby changes size, alignment, wrapping, visibility, or behavior;
- desktop, tablet, and at least one narrow phone width, in a real browser where available;
- short and long content, empty and filled states, and open, closed, and loading states where they exist;
- no overflow, clipping, overlap, displaced controls, unexpected growth, or horizontal scrolling.

Report which of these were checked and which were not. Mark anything not checked in a browser as "not checked in a browser".

## 8. Testing

Run from the repository root, with Python 3.12 (CI also runs 3.14) and Node 22:

```
pip install -r backend/requirements-dev.txt
cd backend && python -m unittest discover -s tests -t . && cd ..
node --test backend/tests/frontend/*.test.js
```

- CI (`.github/workflows/tests.yml`) runs the same two suites on every push to `main` and every pull request, on Python 3.12 and 3.14.
- **No real AI calls.** Tests replace the Anthropic client. `backend/tests/harness/ai_stub.py` gives fixed answers for the local signed-in harness, which refuses to run unless `CT_LOCAL_HARNESS=1` is set on localhost with no hosting-platform markers.
- **PostgreSQL tests** are skipped unless a disposable test database is configured through `backend/tests/harness/pg_test_config.py`. That module refuses any host or database name that looks like production. Do not try to configure one; report the skip.
- Report every result with the exact command, the commit SHA, the counts (passed, failed, skipped), and the environment. Never describe an unrun or skipped check as passing. Attribute results to the head SHA, never to the base.

## 9. English-language standards

The rule of record is `docs/COPY-DECISIONS.md`. Report a breach of an **approved** rule as a defect. Items marked *recommended* come from the 5 December copy audit and are not yet approved: report them as NICE suggestions, never as defects.

- **American English.** "resume," no accents, in all text people read, including server messages. Oxford comma in lists of three or more.
- **Reader:** a job seeker who may be new to resumes, may be on a phone, and may use a screen reader. Plain words, short sentences, one idea per sentence. Neutral and welcoming; no hype ("guarantee," "instantly," "perfect").
- **Punctuation:** curly apostrophe (’) in text people read. One mark at the end of a sentence, never "?." or "!.". *Recommended:* an em dash (—) with spaces between clauses, rather than a spaced hyphen; few exclamation marks; progress lines may end in "...".
- **Capitals:** buttons and links in sentence case, except page and tool names (Career Tools, Learn, Career Profile, LinkedIn). Section headings in Title Case. The dashboard line "See Your Value. Build Your Tomorrow." is approved as written.
- *Recommended* for errors: "We couldn’t ..." rather than "failed," and say what to do next.

Approved terms: **Creating Tomorrow** (English brand); **Creando Mañana** (Spanish brand, same platform); **Career Profile** (always capitalized); **general resume** (lower case mid-sentence); **Sign in** (verb), **sign-in** (noun). Never "Login" or "Log in" in member-facing text.

**Pending founder decisions: report, do not resolve.** Do not pick a winner or "fix" these to one form; if you find a new instance, add it to the known item.
- The job-match tool's name (six names in use: "Match," "Right Fit," "Discover Your Fit," "Match a job (Right Fit)," "Job Scans," "Job scan history").
- Other tool names: LinkedIn tool (Spotlight / "Refine My LinkedIn" / "Build my LinkedIn"); interview tool (Prepare / "Interview" / "Interview Prep"); resume tools (Beginning, Elevate, Refine / "Create" / "Improve Your Resume").
- The dashboard "Job Matches" tile ("Coming next," with a disabled "Notify me") for a deferred feature: remove or relabel.
- Card-title capitals, and "Sign In" versus "Sign in" in navigation.
- The AI-provider retention sentence ("typically" versus "normally" for deletion within 30 days), and any other privacy or legal wording.
- "Job Target" as a term: not used in the product; whether it is planned is undecided.

## 10. Codex as independent auditor

Codex audits two things, and only when an assignment names them:

1. **English and UX quality** of first-party text: public pages, sign-in and consent, the signed-in dashboard, Career Profile, resume, job-match, LinkedIn, and interview tools, help, errors, and empty states. Excluded: member-entered content, AI output, and third-party text.
2. **Correctness of selected pull requests:** the change does what its description claims, breaks nothing else, and is tested.

**Codex may:** read any file, branch, or PR it is pointed to; run the test suites in section 8 and throwaway local checks using synthetic data only; report findings in the format below, in the place the assignment names; propose a fix as a suggested diff. Only if the assignment explicitly asks for a patch, put it on its own `codex/<topic>` branch as a **draft** PR marked "review only; do not merge." A patch Codex writes is then reviewed by someone other than Codex.

**Codex must not:** merge, approve for release, close or reopen PRs, or push to a branch it did not create (including `main`, `review/*`, and `claude/*`); deploy or change hosting, DNS, authentication, CI, or repository settings; use, request, print, or guess credentials; connect to a production or staging database, the live site's private APIs, or a real member account; call the real Anthropic API, send email or messages outside the reporting route, or create scheduled jobs, webhooks, workflows, or paid services; start new product features; choose product, privacy, legal, or feature wording (report the problem and leave the decision open); or rewrite large areas for style. If an assignment seems to require any of this, stop and say so in the report.

**Before starting an audit:** record both SHAs (base and head). If either is missing, ask. Inspect the diff. Before running anything, read any test or script the change adds or edits, and run it only in an isolated environment with synthetic data. Check out the **head**, run the suites there, and attribute every result to the head SHA. Read the files the assignment names, and `docs/COPY-DECISIONS.md` and `docs/TRUTHFULNESS.md` when copy or resume output is involved. Stay within scope; list anything important outside it at the end under "Outside scope." Then stop: no merging, deploying, or follow-on work without a new assignment.

**Finding format**, one finding per item, most severe first:

```
[SEVERITY] Short title
Where: path/to/file.ext:line (head SHA; base SHA)
Now: exact current text or behavior
Expected: what it should be, and which rule or claim says so
Evidence: command and output, test name, or "read only"; browser and width if visual
Confidence: verified / likely / unsure
Suggested fix: smallest change, or "decision needed: <who>"
```

Severity: **MUST** = release blocker, data or privacy risk, broken flow, or a possibly untrue claim. **SHOULD** = visible inconsistency or clear correctness gap. **NICE** = polish. Separate what you verified from what you inferred, and say what you did not check. Sign every PR comment or review with a final line: `— Codex (independent audit; not an approval)`.

## 11. Claude's handoffs

Claude posts `[CLAUDE STARTED]`, `[CLAUDE COMPLETED]`, or `[CLAUDE BLOCKED]` on the assignment issue, as section 3 describes. A completion names the branch, the full commit SHA, the PR, the changed files, the checks run and not run, the verified status, blockers, and the next action. Sensitive detail goes to the private operations repository, never into this public one.
