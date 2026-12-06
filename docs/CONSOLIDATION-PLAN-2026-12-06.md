# 35-PR consolidation inventory and no-merge release plan (2026-12-06)

Assignment: CT-CONSOLIDATE-2026-12-05-PR35-01 (issue #281). Review-only. This document does not merge, close, deploy, or change any production, cloud, or retention setting. It is a proposal for founder and independent review.

Evidence basis: GitHub REST reads on 2026-12-06 (about 03:57–04:05 UTC) against `main` @ `0e34f44187026ad10300db284024511319a9e145`. File lists come from the PR files API. CI status comes from check runs at each PR head SHA. Stack and containment checks come from the compare API. No test suite was run locally for this document. Codex review and the #279 completion record are reported from GitHub comments and are not independently re-verified here.

## 1. Corrections to the existing queue (#280)

- Issue #279 (the previous remediation) has a `[CLAUDE COMPLETED]` comment. Its four draft PRs (#273, #271, #276, #278) are at the SHAs listed in that comment and are awaiting founder approval. Nothing was merged.
- Six diagnostic PRs are closed, as #281 asked: #242, #244, #246, #259, #265, #267 (all closed 2026-12-06T01:48Z). They are not current work.
- Lane F (retention) is not a set of independent PRs. The compare API shows that #225 (`f673f93`) contains the commit history of #75, #220, #222 and #223 (`behind_by = 0` for each). #224 is the exception. It has one commit that #225 does not contain (`106ca71`, "render.yaml without the sweep cron block"). That commit must be checked before any retention PR is called superseded.
- #228 is marked non-draft and titled "review only; do not merge". Its title and description say "no behavior change", but it spans 45 files (23 backend non-test files). See section 4.

## 2. Inventory: 35 open PRs

Disposition values are proposals only. No PR is closed or merged by this plan.

| PR | Head (short) | Base ref | Draft | Lane | CI at head | Proposed disposition |
|---|---|---|---|---|---|---|
| 269 | 78937741 | main | yes | A | all success | Parent of #271 and #273. Keep. |
| 271 | 45d7d9e9 | #269 head | yes | A | tests success | Doc child of #269. Overlaps #273 on `docs/CODEX-REVIEW-HANDOFF-DESIGN.md`. |
| 273 | ed6fb728 | #269 head | yes | A | tests success | Carries the #279 P1 fix. Needs fresh independent review on this SHA. Still labelled `claude-ready`. |
| 276 | 5dea3c7a | main | yes | A | all success | Parent of #278. Survivor candidate for the handoff template. |
| 278 | b8ba30ee | #276 head | yes | A | tests success | Child of #276 (includes its commit). Sequence after #276. |
| 219 | 723ab57b | main | yes | B | all success | Adds `AGENTS.md`, `CLAUDE.md`, `PROJECT_GUIDE.md`. Conflicts with #229 on `AGENTS.md`. |
| 229 | 2275b926 | main | yes | B | all success | `AGENTS.md` only. Needs one canonical merged version with #219. |
| 221 | fe96b8d6 | main | yes | C | all success | API-doc and health-detail safety. Shares `backend/main.py` with #237 and #228, and `test_turnstile.py` with #228. |
| 236 | adf6d0ed | main | yes | C | all success | Safe Markdown link schemes. Independent. |
| 237 | 506bb783 | main | yes | C | all success | `round_number` bound. Shares `backend/main.py` with #221 and #228. |
| 238 | 58817f90 | main | yes | C | all success | Turnstile hostname required. Shares `backend/turnstile.py` with #228. |
| 239 | 0bd6b1aa | main | yes | C | all success | Optional edge secret, off by default. Shares `backend/abuse_guard.py` with #228. |
| 228 | 760f7e03 | main | **no** | D | all success | Hold. Broad scope needs audit before any consolidation (section 4). Should be draft. |
| 234 | b4658af2 | #228 head | yes | D | tests success | One commit, tests only, stacked on #228. Do not consolidate before #228 is decided. |
| 233 | 77a3d7fa | main | yes | D | all success | Dashboard tile ARIA and reduced motion. Shares `frontend/career/login.js` with #228. |
| 235 | ae12bb24 | main | yes | D | all success | Dashboard empty-state contrast. Independent. |
| 226 | d3a28e3d | main | yes | E | all success | Privacy disclosure revision. Shares `frontend/privacy.html` with #232. Founder and legal gate. |
| 232 | afade65e | main | yes | E | all success | Privacy interview records copy. Shares `frontend/privacy.html` with #226. Founder and legal gate. |
| 230 | df2c4450 | main | yes | G | all success | Lighter images (4 WebP files, 11 files total). Shares `frontend/learn.html` with #228. |
| 65 | 98f29517 | main | yes | H | all success | E2E and tooling tests. Shares `test_upload_security.py` with #228. |
| 231 | 80682aa8 | main | yes | F | all success | PostgreSQL interview-deletion test. Test only. |
| 75 | 008bde0a | main | yes | F | all success | Ancestor of #220 chain. Superseded candidate by #225 only after the #224 check. Do not close. |
| 220 | 0aec888e | #75 head | yes | F | all success | PostgreSQL validation. Ancestor of #222. |
| 222 | 951ae7fe | #220 head | yes | F | tests + postgres success | Wires live draft. Ancestor of #223. |
| 223 | ea531fe1 | #222 head | yes | F | tests success | Expiry notice. Stacked on #222. |
| 224 | 106ca71b | #75 head | yes | F | tests success | Holds one commit not in #225 (cron block removal). Verify before any supersession. |
| 225 | f673f936 | main | yes | F | all success incl. postgres | Unified no-cron candidate. Contains history of #75/#220/#222/#223. Hold for retention policy. |
| 227 | aa44c3ba | #225 head | yes | F | tests + postgres success | Compare-and-set expiry fix. Two commits stacked on #225. |
| 74 | c42d7de9 | main | yes | J | all success | On-device speech. Touches `routes.py` and retention files. Deferred. |
| 7 | a134ca40 | main | no | I | tests success, CodeQL neutral | `actions/setup-node` 6 → 7 (major). Workflow change. |
| 47 | e28261e7 | main | no | I | tests success, CodeQL neutral | `pydantic` 2.14.0 → 2.14.2 (patch). |
| 48 | 877e60a7 | main | no | I | tests success, CodeQL neutral | `anthropic` 1.12.1 → 2.4.0 (**major**). Touches LLM client behavior. Needs independent review. |
| 49 | ef28203b | main | no | I | tests success, CodeQL neutral | `fastapi` 0.142.2 → 0.162.0 (large minor). |
| 50 | 0496ebaa | main | no | I | tests success, CodeQL neutral | `pillow` requirement to ≥13.0.0 in `requirements-dev.txt`. |
| 51 | c095c9f5 | main | no | I | tests success, CodeQL neutral | `sqlalchemy` 2.1.3 → 2.1.6. |

Point-in-time inventory: the 35 PRs below were open at the read time above. The live open-PR count at 2026-12-06 is 36, because PR #282 (this document) is itself open. Counts: 35 open PRs (5 lane A, 2 lane B, 5 lane C, 4 lane D, 2 lane E, 8 lane F, 1 lane G, 1 lane H, 6 lane I, 1 lane J). Lane assignments follow #280.

Note on CI: "success" means the listed check runs passed at that head SHA. It is not review, and it does not show that the PR is safe to merge or that its base is current.

## 3. Stack and containment map

- Automation: `main` → #269 → {#271, #273}. `main` → #276 → #278.
- Copy: `main` → #228 → #234.
- Retention: `main` → #75 → #220 → #222 → #223; #75 → #224. Separately, `main` → #225 → #227.
- #225 contains the #75/#220/#222/#223 history. #224 has one unique commit not in #225.
- The base SHA of #75 (`1937cb00`) is stale. `main` has moved since.

## 4. Findings that need attention

1. **#228 scope.** Titled "Copy pass 1: US English consistency (no behavior change)". The sampled patches on `backend/abuse_guard.py`, `backend/turnstile.py` and `backend/main.py` change only string literals, mostly straight to curly apostrophes. These are user-visible error and rate-limit messages. Some tests or frontend code may match on the old text, and CI does not prove otherwise. PR #228 also touches `backend/scratch.py`, which already exists at the baseline and implements the existing "Start From Scratch" resume tool. It is not a new or stray file. The only change to it in #228 is two `ScratchError` message literals, where a straight apostrophe in "couldn't" becomes a curly one. That is a user-visible string change, and no test or frontend match on the old text has been checked. The PR is also non-draft. Recommendation: audit the 23 backend files individually, and split out any non-copy change before the PR is consolidated.
2. **#224 vs #225.** #224's unique commit removes the sweep cron block from `render.yaml`. This has not been checked against #225's `render.yaml`. Confirm that #225 carries the same effect before treating #224 as superseded.
3. **#227 is not standalone.** Its compare-and-set fix sits on #225. Consolidating retention without #227 would drop the fix.
4. **Shared-file collisions.** `backend/main.py` (#221, #228, #237); `backend/career/routes.py` (#74, #222, #223, #225, #228, #237); `backend/requirements.txt` (#47, #48, #49, #51, serial rebase needed); `frontend/privacy.html` (#226 vs #232, mutually exclusive wording); `AGENTS.md` (#219 vs #229).
5. **Independent review gap.** #273 is at `ed6fb728`. The native Codex review requested in #281 has no receipt visible in the GitHub reads I made. Its status is "requested, not confirmed". No new SHA has been independently audited.
6. **Major upgrades.** #48 (`anthropic` 1.x → 2.x) and #49 (`fastapi`) change runtime libraries. #7 changes a CI action. These should not be bundled with security or copy work.

## 5. Proposed no-merge sequence

Each wave is a proposal. Nothing is merged or closed by this document.

- **Wave 0 (verification only):** Codex review of #273 at `ed6fb728` (native, once per SHA). Data triage of #228 scope (finding 1). Verify #224 vs #225 (finding 2).
- **Wave 1 (docs and agent contract):** Produce one canonical `AGENTS.md` that combines #219 and #229 without changing roles, approval gates, or privacy rules. Lane B.
- **Wave 2 (security, review-only):** Review #236, #239, #238, then #237, then #221 in that order, because #237 and #221 share `main.py`. #228 is excluded until finding 1 is resolved.
- **Wave 3 (accessibility and copy):** #235 and #233 independently. #234 only after the #228 decision.
- **Wave 4 (retention, HOLD):** No action. Founder retention hold stays in force. If and when released: #225 first, then #227. Decide on #224 and the older chain only after the finding 2 check.
- **Wave 5 (dependencies):** One at a time, rebased serially. #51 → #50 → #47 → #49 → #48 (major, independent review) → #7 (workflow, CodeQL check). Do not bundle.
- **Deferred:** #74 (product feature, after stabilization and founder priority). #230 and #65 need independent smoke or test checks, not merges.

## 6. Founder decisions required

1. **30-day retention policy.** Hold remains. No retention PR is to be merged, cron enabled, or live data deleted under this plan.
2. **Privacy wording.** Choose one of #226 or #232, or neither. Publication needs legal review. This document does not give legal advice or propose final wording.
3. **Provider backup and point-in-time recovery.** Still unresolved. Needed before any release that touches data.
4. **#228.** Approve a split (copy-only) or a hold. The `backend/scratch.py` change is an existing file with two apostrophe changes in its error messages, so it falls under the copy audit rather than a stray-file question.
5. **Superseded-PR closures.** None authorized. Any closure needs the verifications in section 4 and explicit approval.
6. **Major dependency upgrades.** Approve or defer #48 and #49 individually.
7. **Speech feature (#74).** Priority decision.
8. **Paid Codex pilot.** Remains blocked (no enforceable dollar cap). Not started by this plan.

## 7. Limits of this review

- No code was changed or tested locally. The CI results are the check runs reported by GitHub at each head SHA.
- Full diffs were read for #228 (sampled) and for the stack relationships. The other PRs were assessed from file lists, base refs, and check runs.
- The private operations repository was not accessed. Nothing from it is included here.
- The #279 completion record and any Codex review receipts are taken from GitHub comments and are not re-verified.
- Mergeability was not checked (the list API did not return it).
