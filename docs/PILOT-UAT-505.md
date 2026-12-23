# Pilot UAT evidence and plans (#505)

**Status: prepared on a review branch. Not approved for release. Not merged. Not deployed. No PR was opened (#505 forbids PR creation).**

Who may read what: this file is public and contains no credentials, account or resource identifiers, or member data. Synthetic data only.

## 1. Refs

| Item | Ref |
|---|---|
| Review branch (new, review only) | `claude/loving-hamilton-mhnwjy` |
| Baseline candidate | `claude/loving-hamilton-utteep` at `7d40a0fa32a5222f66b2b09275b2044a94ef4d4d` (#503, reviewed in #504) |
| This run's product fix | `2543280` (interview discard and first start) |
| This run's launcher, fixtures, README | `485a65b` |
| `main` | `a719129625911f66b29a2085f054140d041ba21c` (unchanged) |
| #458 head (draft, not modified) | `ef02f360f57fbb08611865f0049914db656427a1` |
| #425 head (draft, not modified) | `cdec9a5ad243a8f00b3e27153896e28497689557` |
| #415 head (draft, not modified) | `c71ef156e67a594bbe954fe0523db199f19259b2` |

Product code at `2543280` and `485a65b` is identical. `485a65b` adds only `scripts/local-acceptance/`.

## 2. Deliverable B: corrections, reproduced first

Each defect was reproduced on the candidate with a failing test before the fix (AGENTS.md section 7).

| # | Defect | Reproduced on `7d40a0f` | Fix | Tests |
|---|---|---|---|---|
| B1 | **Stale-tab Start over deletes a newer interview.** `DELETE /api/career/resume-draft` ignored the page's state token and deleted whatever draft existed. | Stale token, missing token, malformed token and another member's token each returned **200** and deleted the interview. | The body carries the page's `state_token`. The draft is read under the row lock. A stale, missing or malformed token is refused with `interview_changed` (409), and nothing is deleted. The page resets only after the server confirms, and a refused page shows the latest saved interview. | `test_interview_discard_and_first_start.py` (SQLite); three new frontend tests |
| B2 | **Simultaneous first start returns a server error.** Two first starts can both find no draft. The unique `career_profile_id` then fails the second commit with an unhandled `IntegrityError`. | A forced interleaving raised `IntegrityError` (a 500 to the member) after the AI call. | The losing start rolls back, re-reads the winner's draft under the lock, and replaces it. Both starts end with one draft; the later start is the saved interview, as two sequential starts would be. | SQLite test (forced interleave); gated PostgreSQL test (section 4, not run) |
| B3 | **Misleading copy.** "This interview has expired" describes an age-based expiry that no longer exists (drafts are kept until saved or discarded, #503). | Text present in `DRAFT_GONE_MESSAGE` and in the frontend test. | New text: "This interview was discarded or already saved, so it is no longer available. Start again from your resume." | Copy assertion in the SQLite file; frontend test updated |

**Red and green evidence.** On `7d40a0f`, 5 of the 8 new SQLite tests fail or error (B1 stale, B1 missing token, B1 cross-member, B2 race, B3 copy). The other 3 pass on both versions and act as controls (current token discards; nothing saved; the discover message matches the constant). Three new frontend tests fail on the candidate's `resumeReview.js` and pass with the fix.

**Existing tests updated, not weakened.** `test_draft_retention.py` (5 calls) and `test_interview_revision_guard.py` (1 call) now send the current page token on Start over, which is what the page sends. Their assertions are unchanged.

**Not changed, by design:** no sweep, no scheduled job, no retention activation, no 0020 migration, no change to the draft-retention hold.

## 3. Test evidence

All runs are local, synthetic and mocked. No real AI call, no Cognito call, no PostgreSQL run.

| Run | Command | Result |
|---|---|---|
| Backend, Python 3.13.18 (sandbox) | `cd backend && python3 -m unittest discover -s tests -t . -v` on `485a65b` | Ran 1194, **OK**, skipped 26, 0 failures or errors |
| Backend, Python 3.12.3 (CI lane, pinned requirements in a venv) | same command, 3.12 interpreter, on `485a65b` | Ran 1194, **OK**, skipped 26, 0 failures or errors |
| Backend, Python 3.14 | not available in this sandbox | **NOT RUN** |
| Frontend, Node 22.24.0 (CI version) | `node --test backend/tests/frontend/*.test.js` on `485a65b` | 648 pass, **0 fail**, 0 skipped |
| Gated PostgreSQL (new file) | `python -m unittest -v tests.test_postgres_interview_discard_and_start` | 2 **NOT RUN** (gate refused; reason below) |

**The 26 skips, by reason:** 25 are the C-52 PostgreSQL gate (`REFUSED: CT_TEST_HOST_MODE=selfhosted is required`), which is 23 existing tests plus the 2 new ones. The other is the CI-only pin check. No skip was hidden as a pass.

**Trial merges (scratch worktrees, detached, not pushed; they show integration risk, not a release):**

| Trial | Backend | Frontend |
|---|---|---|
| `2543280` + #425 (`cdec9a5`), clean merge | Ran 1194, OK, skipped 26 | 728 pass, 0 fail |
| `2543280` + #458 (`ef02f360`) with the one-line resolution in section 5 | Ran 1198, OK, skipped 26 | 779 pass, 0 fail |

**Not verified:**
- **CI:** the review branch has no pull request, so no CI workflow runs for it. CI for this head is **unverified**.
- **Browser:** no signed-in browser test was run (section 6).
- **Visual widths:** 320, 390, tablet and 1280 px were **not checked in a browser**.

## 4. PostgreSQL gated tests

Two new tests in `backend/tests/test_postgres_interview_discard_and_start.py` cover what SQLite cannot: a first-start race forced to interleave on PostgreSQL, and a stale Start over refused under the real row lock. They use the same gate as the other C-52 suites and report **NOT RUN** here. Each run needs the founder's disposable, self-hosted database and the founder's personal confirmation (`CT_TEST_DISPOSABLE_CONFIRMED`). Claude does not set it. The Windows checklist posted on #504 (comment 7972993316) applies unchanged. Stop on any `REFUSED` or `NOT CONFIGURED` message.

## 5. Integration assessment: #458 and #425 against the candidate (read-only)

Facts from `git merge-base`, `git rev-list` and `git merge-tree`. No branch was changed.

| Pair | Unique commits | Trial merge | Notes |
|---|---|---|---|
| Candidate `7d40a0f` vs #425 `cdec9a5` | #425: 6 | **Clean** (exit 0); `login.html` auto-merged | Public-site and Privacy Note work (#419, #422, #425 series). |
| Candidate vs #458 `ef02f360` | #458: 15, including the #450, #455 and #453 chain beneath it | **One conflict**: `frontend/career/js/myUserId.js`, one hunk | Auto-merged without conflict: `jobMatch.js`, `login.html`, `login.js`. |
| #425 vs #458 | | **Clean** | |

**The one hunk.** The candidate adds `if (window.careerPrefsApi) window.careerPrefsApi.setOwner(me.id);`, which starts Career Preferences blank for a different account in the same tab. #458 changes `myUserIdState.id = me.id || null;`. Both lines are needed. The trial resolved them as the `id` assignment first, then the `setOwner` call, and both trials passed (section 3). This resolution is a proposal. It was applied only in a scratch worktree, so #458's owner must apply it on its own review branch.

**Missing fixes in each direction.** The candidate lacks #458's sign-in and recovery fixes: Discover unsent text, Review sign-in lock, Compare intent, Spotlight focus and announcements. #458 lacks the candidate's interview work: S5 revision, Career Preferences (#415, #498, #499, #503) and this run's B1 to B3 fixes. The candidate also has 445 commits that #458 does not contain.

**Proposed order (Data decides; no merge performed):**
1. Use the candidate plus `2543280` as the base.
2. Integrate #425. It is a clean merge, and its public copy must still match the founder's approved Privacy Note decision.
3. Integrate the #458 stack only after its owner applies the one-line resolution on its own branch, the stack is reviewed as one unit, and the exact head is audited again. Do not merge its 15 commits blind.

## 6. Local acceptance package (Deliverable A)

Location: `scripts/local-acceptance/`. Contents: `Invoke-LocalAcceptance.ps1` (check, start, status, stop), `README.md` (founder steps and the browser matrix), and fictional fixtures (three job postings and synthetic skill statements).

| Verified in the cloud | Founder-local required |
|---|---|
| The existing harness starts on `127.0.0.1` only, with `CT_LOCAL_HARNESS=1`. Alembic reaches head. | Run `check`, `start` and `stop` on Windows PowerShell. The script was **not executed** (no PowerShell on the cloud host). |
| Member A and B sign-in helpers return 200. Unknown member returns 404. Login page returns 200. API with no token returns 401. | **Signed-in browser matrix** (320, 390, tablet, 1280 px). The Cognito SDK is loaded from a CDN with an SRI pin. The cloud cannot reach it (`ERR_TUNNEL_CONNECTION_FAILED`), so **no signed-in browser test has run anywhere in this pass.** |
| Stop by process ID, and the port closes. | `start` requires `-SdkPath`. The script hashes the copy against the pinned fingerprint and stops if it differs. The harness then serves that one file on `127.0.0.1` only; the production page is unchanged (#508). |

**Automated browser UAT was not produced.** Its selectors cannot be validated without the signed-in page, so the matrix is a manual recording sheet in `scripts/local-acceptance/README.md`. This is a gap against #505, not a pass.

## 7. Deliverable C: staging and UAT plan (read-only; no staging action taken)

No hosting-platform query, deployment, binding change or configuration change was made in this run. Staging bindings, health and the deployed SHA are **unverified**.

**Reuse is acceptable only if all of these are verified first:**
1. The staging database is separate from production and from every test database.
2. Staging sign-in uses only fictional test identities, never the members' real user pool.
3. Storage is isolated from production.
4. Pilot rate limits are configured.
5. TLS is on, and the existing staging address is reused. No new host or domain is created.
6. No production data or production credentials are present.

**Founder approvals required, each separately:**
1. Deploy a named candidate SHA to staging.
2. Any staging configuration or binding change.
3. Test-pilot access for named testers.
4. Any real applicant onboarding. Not authorized here. A synthetic onboarding checklist is provided below for a later, approved pilot.
5. Any production release. This is a separate gate.

**Synthetic onboarding checklist (for a later, approved pilot):** create two fictional accounts; give consent; upload a fictional résumé; answer the interview with typed answers; check three job matches against the fixtures; save; export; sign out and confirm the other account's data is absent.

**Rollback and restore plan.** Rollback means returning to the last production release. The candidate includes migration `0021` (a revision column, NOT NULL, with a backfill). Reverting it needs either a downgrade to `0019` or a restore from a backup. **The restore is not verified.** The backup audit is still open (#280), so no staging migration should run until a backup is taken and a restore has been rehearsed on a disposable database and recorded.

## 8. Release readiness (review only)

| Status word | Where it stands |
|---|---|
| Proposed | This document, and the integration order in section 5 |
| Prepared | `claude/loving-hamilton-mhnwjy` at `485a65b` (plus this docs commit) |
| Tested | Backend and frontend suites pass on `485a65b` (sections 3 and 4). Browser: not run. CI: not verified. Gated PostgreSQL: not run. |
| Approved | **No.** |
| Merged / deployed | **No.** |

## 9. Founder decisions requested

1. **Member-facing copy.** Approve, amend or reject the two new strings: the Start over refusal ("This interview was changed in another tab or on another device, so nothing was discarded. Check the latest interview below.") and the gone-interview message in section 2, B3. Copy review by Dot or Data is recommended.
2. **PostgreSQL run.** Decide whether to run the 25 gated PostgreSQL tests on a disposable database. If yes, the founder sets the confirmation personally for that run.
3. **Browser route for the SDK.** Resolved in #508: the harness serves the approved, hash-checked copy from `127.0.0.1` only. The founder runs the signed-in matrix with their own copy (see `scripts/local-acceptance/README.md`).
4. **Integration order.** Accept or change the order in section 5, and direct the #458 owner to apply the one-line resolution.
5. **Staging.** Approve staging only after every check in section 7 passes, and only for a named SHA.

## 10. Residual risks

- **Real PostgreSQL behaviour** for the race and the row-locked discard is unproven until the gated run. SQLite forces the interleaving but does not model row locks.
- **Browser behaviour** of the new Start over flow is covered only by the mocked frontend harness.
- **Python 3.14** is not run.
- **The DELETE now requires a JSON body.** An old cached page script would get a 409 and show the refusal message. This is safe, but it is a visible change for such a page.
- **Copy** is pending the decision in section 9.
