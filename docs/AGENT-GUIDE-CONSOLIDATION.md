# Agent guide consolidation: source-to-destination map

Assignment CT-AGENT-GUIDE-2026-12-06-01 (issue #288). Review-only. This document records how the two competing agent-guide drafts were reconciled into the candidate `AGENTS.md`, `CLAUDE.md`, and `PROJECT_GUIDE.md`. It does not merge, replace, or close PR #219 or PR #229. Those dispositions need the founder's approval.

Sources, as read on 6 December 2026 (UTC):

- PR #219, `project-memory-guide`, head `723ab57b5375e0d612ee054aa10c52b52306e126`, base `main` `c9a4ef7b8f`. Files: `AGENTS.md`, `CLAUDE.md`, `PROJECT_GUIDE.md`.
- PR #229, `claude/project-thread-wnpx5c`, head `2275b92642f4d05d8f7baaa5e18f08a62db309a4`, base `c9a4ef7b8f`. File: `AGENTS.md` (Codex auditor contract).
- `main` has moved to `0e34f44` since both PRs were cut. The candidate is built on `0e34f44`.

## 1. Source-to-destination map

| Source | Rule or content | Destination in candidate | Disposition |
|---|---|---|---|
| #219 `AGENTS.md` | Read PROJECT_GUIDE, ops state, and the newest handoff before work | `AGENTS.md` §2 | Kept; Codex exempted from private records (see conflict C2) |
| #219 `AGENTS.md` | Source-of-truth, privacy, review, and release rules | `AGENTS.md` §4, §5 | Kept |
| #219 `AGENTS.md` | Summarize the task before edits | `AGENTS.md` §2, `PROJECT_GUIDE.md` | Kept, softened to "state briefly in the assignment" (C4) |
| #219 `AGENTS.md` | Record handoffs in the private ops repo | `AGENTS.md` §11, `PROJECT_GUIDE.md` | Changed: GitHub assignment markers are the coordination record; sensitive detail stays private (C9) |
| #219 `CLAUDE.md` | Claude as coding partner, focused branch changes, exact handoff | `CLAUDE.md` | Kept; expanded with queue markers |
| #219 `PROJECT_GUIDE.md` | Roles (Jo, Claude, Data) | `AGENTS.md` §1, `PROJECT_GUIDE.md` | Kept; Codex role added |
| #219 `PROJECT_GUIDE.md` | Start-session checklist | `AGENTS.md` §2, `PROJECT_GUIDE.md` | Kept |
| #219 `PROJECT_GUIDE.md` | Source-of-truth order | `PROJECT_GUIDE.md` | Kept verbatim in substance |
| #219 `PROJECT_GUIDE.md` | Engineering and verification standard | `PROJECT_GUIDE.md`; visual checks in `AGENTS.md` §7 | Kept; visual checklist moved into the shared contract |
| #219 `PROJECT_GUIDE.md` | Visual-change checklist (widths, states, overflow) | `AGENTS.md` §7 | Kept |
| #219 `PROJECT_GUIDE.md` | Access, secrets, and approval boundaries | `PROJECT_GUIDE.md`, `AGENTS.md` §4 | Kept |
| #219 `PROJECT_GUIDE.md` | Privacy, security, legal, release rules | `AGENTS.md` §5, `PROJECT_GUIDE.md` | Kept; retention hold added |
| #219 `PROJECT_GUIDE.md` | Cross-assistant context: web projects need explicit reading | `PROJECT_GUIDE.md` | Dropped as redundant with §2 of AGENTS.md; no instruction lost |
| #229 `AGENTS.md` | Roles table; Codex as auditor, decides nothing | `AGENTS.md` §1 | Kept |
| #229 §2 | Codex scope (English/UX, PR correctness); may / must not lists | `AGENTS.md` §10 | Kept |
| #229 §3 | Status words; founder-only gates; render.yaml off; stabilization phase | `AGENTS.md` §4 | Kept |
| #229 §4 | Architecture and the document-trust table | `AGENTS.md` §6 | Kept; paths made explicit; README marked out of date |
| #229 §4 | Opportunities (C-52) off by default | `AGENTS.md` §6 | Kept; verified against `backend/career/opportunities.py` |
| #229 §5 | Engineering standards | `AGENTS.md` §7 | Kept |
| #229 §6 | Test commands, CI, synthetic-only, no AI calls, PostgreSQL skip | `AGENTS.md` §8 | Kept; commands re-run on `0e34f44` (see §3) |
| #229 §7 | English standards, approved terms, pending founder decisions | `AGENTS.md` §9 | Kept; recommended items labeled NICE, not defects |
| #229 §8 | Finding format and severity | `AGENTS.md` §10 | Kept |
| #229 §9 | Before starting an audit | `AGENTS.md` §10 | Kept |
| #229 (absent) | Queue rules: WIP=1, triggering, markers, native Codex receipt at exact SHA, paid workflow disabled | `AGENTS.md` §3 | Added from #280 (C5); #280 remains canonical |
| #229 (absent) | Founder-answered decisions not re-asked | `AGENTS.md` §3 | Added from #280 |
| #229 (absent) | Assignment handoff markers and completion contents | `AGENTS.md` §3, §11 | Added from #280 |

## 2. Conflicts and gaps found

- **C1. Two root `AGENTS.md` files.** #219 is a short shared instruction; #229 is a long Codex-specific contract. The candidate merges them into one file. #229 says the founder chose its file over #219's on 5 December 2026. **I did not find that founder decision in the issue comments I read** (#280, #287, #288). It is cited only in the #229 description. **Founder or Data to confirm** before the disposition is final.
- **C2. Private-record dependency.** #219 requires reading the private operations repository and asking Jo when it is unavailable. #229 says an auditor must not need or ask for private records. Resolution: Claude and Data may use the private record when they have access. Codex never requests it.
- **C3. Role overlap.** #219 calls Data the "independent reviewer." #229 calls Codex the "independent quality auditor" and Data "project manager and independent reviewer." Resolution: Data is PM and risk reviewer; Codex is the independent QA auditor. Both are non-deciding.
- **C4. Autonomy versus pre-work summary.** #219 asks Claude to send Jo a summary before changing code and then proceed. #280 asks Claude not to wait for approval during routine work. Resolution: state the plan briefly in the assignment or PR, then proceed; ask only at the gates. Consistent with both.
- **C5. Queue rules absent from both drafts.** Neither draft mentions WIP=1, the separate `claude-ready` label, STARTED/COMPLETED/BLOCKED markers, native Codex receipts at an exact head, or the disabled paid Codex workflow. Resolution: summarized from #280 into `AGENTS.md` §3. #280 stays canonical so the rules are not forked.
- **C6. Test commands.** #219 gives none; #229 gives exact commands. Resolution: #229's commands are kept (verified in §3).
- **C7. Stale base.** Both PRs were checked against `c9a4ef7`. `main` is now `0e34f44`, which adds disabled Codex review workflow files and a test. The candidate was validated on `0e34f44`. Neither PR's diff was rebased.
- **C8. Founder-decision wording.** #219's text on the 30-day retention and Codex is consistent with the founder hold. No conflict.
- **C9. Handoff location.** #219 says to record handoffs in the private operations repository. The queue (#280) and the scheduled-run instructions use GitHub issues and PRs as the coordination record. Resolution: GitHub markers are the record; sensitive detail stays private. **Founder to confirm.**
- **C10. "Jo" in a public file.** Both drafts name the founder as "Jo," as existing issues do. No other personal detail is included.

## 3. Verification (synthetic only, no real data, no AI calls)

Run in an isolated worktree of `origin/main` at `0e34f44`, outside the candidate branch. These results validate the test commands in `AGENTS.md` §8 against the current code. They do not test the documentation changes, which are text only.

| Command | Result |
|---|---|
| `pip install -r backend/requirements-dev.txt` | Exit 0 |
| `cd backend && python -m unittest discover -s tests -t .` | 964 tests, OK, skipped=12, exit 0 |
| `node --test backend/tests/frontend/*.test.js` | 412 tests, pass 412, fail 0, skipped 0, exit 0 |

Checks on the candidate documents:

- Every backend and docs path cited in `AGENTS.md`, `CLAUDE.md`, and `PROJECT_GUIDE.md` exists on `origin/main`. Bare filenames were made explicit.
- A scan of the three files for emails, URLs, account-like numbers, and key-like strings found no private detail. The only match was the `@codex review` mention, which is a tool name.
- Claims checked against code: `CT_OPPORTUNITIES_ENABLED` default off with 404 when off (`backend/career/opportunities.py`); `autoDeployTrigger: "off"` in `render.yaml`; CI matrix 3.12 and 3.14 on push and pull request (`.github/workflows/tests.yml`); `CT_LOCAL_HARNESS` gate (`backend/tests/harness/ai_stub.py`, `local_signed_in.py`).

Not checked: the live hosting dashboard settings (outside this repository); browser or visual checks (no UI changed); the founder decision cited in #229 (see C1).

## 4. Open decisions for the founder (not resolved here)

1. Confirm that the candidate `AGENTS.md` replaces both root drafts, and what happens to #219 and #229 (merge, supersede, or close). No PR was closed or merged.
2. Confirm that handoffs live on GitHub, with sensitive detail in the private record (C9).
3. Confirm or correct the 5 December choice cited in #229 (C1).

## 5. Out of scope

- No merge, deployment, PR closure, label change beyond #288's assignment, or cloud, credential, or workflow change.
- No change to the retention hold, cron jobs, or production data.
- Codex review of this candidate is pending and has not been requested or confirmed.
