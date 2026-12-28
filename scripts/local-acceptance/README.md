# Local synthetic acceptance package (review only, #505; SDK loading #508)

This package runs the **existing** localhost harness (`backend/tests/harness/local_signed_in.py`) for a manual browser
acceptance pass. It is for review only. It is not a production portal, not a release, and not a route to real member data.

## What it is and is not

- **Is:** the real application on `127.0.0.1` only, a fresh SQLite database in a scratch folder, two synthetic members
  (A and B), mocked AI, three fictional job postings in `fixtures/`, and your approved Cognito SDK copy, served to your
  browser from `127.0.0.1` only.
- **Is not:** Amazon Cognito (no sign-in with a real account), a hosted service, a paid AI call, a microphone test, or anything
  that touches real member records. The harness refuses to run on a hosting platform or when `CT_ENV` is `production`. It
  does not contact Amazon Cognito, the CDN, or any other host.

## How the Cognito SDK is handled

The production sign-in page loads `amazon-cognito-identity-js` 6.3.20 from jsDelivr with a pinned SHA-384 (`integrity`).
The cloud sandbox cannot reach that CDN, and some networks cannot either. For this acceptance run:

1. `-Action start` requires `-SdkPath`, your approved copy of `dist\amazon-cognito-identity.min.js`. Before anything starts,
   the script hashes that file and compares it with the pinned value in `frontend\career\login.html`. A missing or different
   file stops the run, and nothing is started.
2. The harness reads the file once, into memory, and serves it at `http://127.0.0.1:8765/__harness/vendor/amazon-cognito-identity.min.js`.
   The sign-in page, as the harness serves it, points at that path with the same pinned SHA-384. The production page
   (`frontend\career\login.html`), the file on disk, and production itself are unchanged.
3. These harness routes answer only to loopback requests: the connecting address and the `Host` header must both be
   `127.0.0.1` or `localhost`. Anything else gets `403`.

## Verified in the cloud sandbox (Linux, #508)

| Step | Result |
|---|---|
| The pinned SDK tag in `login.html` is found exactly once (URL and SHA-384 are asserted by tests) | yes |
| The npm registry copy of `amazon-cognito-identity-js@6.3.20`, `dist/amazon-cognito-identity.min.js` (112,313 bytes), hashes to the pinned SHA-384 | yes. This is a sandbox fixture, not your copy. |
| No `--sdk-path`, a different file, or a missing file: the harness refuses to start and creates no database | yes (exit 2, exit 1, exit 1) |
| Harness routes refuse a `Host: attacker.example` request, including from loopback (sign-in page, SDK copy, sign-in helper) | yes, 403 each |
| The sign-in page loads the SDK from the loopback path, and the browser resolves the `AmazonCognitoIdentity` global | yes |
| Synthetic browser matrix in headless Chromium at 320, 390, 768 and 1280 px: a signed-out visit and member A and member B visits | 72 of 72 checks passed |
| New unit tests (`backend/tests/test_local_harness_sdk.py`) | 21 passed |
| Full backend suite (`python -m unittest discover -s tests -t .`), Python 3.12 virtual environment in the sandbox | 1215 run, 26 skipped (PostgreSQL-gated), OK |

What the synthetic matrix checks, at each width: the SDK global resolves; the dashboard appears; the member's own profile
count shows (A: 1 role, B: 0 roles); there is no horizontal scrolling; every request goes to `127.0.0.1` only; and there
is no page or console error. The one exception is member B's `404` for the opportunities feature, which the harness allows
for member A only. The browser reports that `404` as a console error, and the script excepts only that exact message from
that exact URL.

Run it with the harness running: `node scripts/local-acceptance/synthetic-browser-check.cjs` (optional `CT_BASE`, default
`http://127.0.0.1:8765`, which must be loopback; optional `CT_CHROMIUM`). It prints one JSON line per check.

## NOT verified (founder-local-required)

1. **The Windows launcher was not run.** No PowerShell interpreter is available in the cloud sandbox. Only a text test
   checks its wiring. Run `check` first and report any error.
2. **Your copy of the SDK.** The cloud run used the npm registry copy, whose hash equals the pin. Run `check` and `start`
   with your own approved file.
3. **Your browser and the full matrix.** The table below is the founder's manual pass. The synthetic script covers only the
   sign-in, dashboard, width and isolation checks. It does not cover résumé upload, the interview, or the other rows.
4. **Real sign-in.** Synthetic sign-in says nothing about Amazon Cognito. Real sign-in is not validated by this package.
5. **PostgreSQL gated tests** were not run (see `docs/PILOT-UAT-505.md`, section 4).
6. **CI** has not run on this branch. No pull request was opened (#508 forbids one), and the Tests workflow runs on pushes
   to `main` and on pull requests.

## Founder steps (Windows PowerShell, from the checkout's `scripts\local-acceptance` folder)

1. Confirm the environment. This changes nothing and starts nothing:

   ```powershell
   .\Invoke-LocalAcceptance.ps1 -Action check -SdkPath "<path to your approved amazon-cognito-identity.min.js>"
   ```

2. Start the harness on loopback only. `start` needs the same `-SdkPath`. It stops before starting if the file is missing or
   different:

   ```powershell
   .\Invoke-LocalAcceptance.ps1 -Action start -SdkPath "<path to your approved amazon-cognito-identity.min.js>"
   .\Invoke-LocalAcceptance.ps1 -Action status
   ```

   Open `http://127.0.0.1:8765/__harness/signin?member=a` in a browser. Member B is at `?member=b`. Logs and the process ID
   are in `%LOCALAPPDATA%\CreatingTomorrow\acceptance-run\` (`harness.log`, `harness.err.log`, `harness.pid`).

3. Run the browser matrix below, and record each result in the table.

4. Stop, then confirm the port is closed:

   ```powershell
   .\Invoke-LocalAcceptance.ps1 -Action stop
   .\Invoke-LocalAcceptance.ps1 -Action status
   ```

Do not change the harness, the guards, or the pinned fingerprint. Do not put a real résumé, a real job, or a real account into
this run. Use the fixtures.

## Browser matrix (founder-run; record the actual width shown in your browser's developer tools)

Use the three job postings in `fixtures/job-postings/` and the synthetic skill statements in
`fixtures/synthetic-transferable-skills.txt`. Use no microphone. Use the typed answer path.

| # | Check | 320 px | 390 px | Tablet (768 px) | 1280 px | Notes |
|---|---|---|---|---|---|---|
| 1 | Member A sees only A's data; sign-out, then B sees only B's data | | | | | |
| 2 | Résumé upload with synthetic text; typed answers when voice is unavailable | | | | | |
| 3 | Edit an answer; the follow-up question appears once | | | | | |
| 4 | Stale tab: start over from an old page is refused and the newer interview stays | | | | | |
| 5 | Discard with the current page; save to the Career Profile succeeds | | | | | |
| 6 | Three job matches appear for postings 01 to 03 | | | | | |
| 7 | Before and after suggestions: two columns on desktop, stacked on narrow widths, no clipping | | | | | |
| 8 | Accept, skip and undo a suggestion; a stale response does not change the page | | | | | |
| 9 | Career Preferences are separate and do not persist after reload | | | | | |
| 10 | Profile export and document export download without an error | | | | | |
| 11 | Keyboard only: focus order is visible, and an error message can be recovered from | | | | | |

**Stop and report immediately** if any of these happen:

- a console error about `AmazonCognitoIdentity`, or any request that leaves `127.0.0.1` (the SDK is served from `127.0.0.1` too);
- a sign-in prompt for a real account, or any real member data on screen;
- any text on screen that says a draft expired (drafts are kept until saved or discarded);
- horizontal scrolling, clipped text, or an overlapping control at any width.

Record each stop in your evidence with the exact step and width. Do not continue past a stop condition.

## Offline browser guard and scratch folders (#600, review only)

- Every browser check in this folder starts its browser through `offline-guard.cjs`. Plain-HTTP traffic is forced through an allowlist proxy that forwards only to the one loopback origin the check was given. Other requests get 403 and are counted, redirects included. Route aborts, WebSocket refusal and blocked service workers are added on top. Any refusal fails the check.
- `offline-guard-check.cjs` runs positive and negative controls against loopback stubs and a reserved `.invalid` name. It contacts no external host. Limits: the guard covers only the browser it launches, it is not an operating-system firewall, and WebSockets are refused in full.
- `account-binding-browser-check.cjs` answers every request from its own route handler, so it uses a mock-only guard with nothing forwarded.
- `docx-text-check.cjs` runs synthetic offline controls for the `.docx` text reader that `job-journey-check.cjs` uses. It checks that tags are removed in one scan and that each entity is decoded once. It needs no browser, network or database.
- The harness and the journey wrapper refuse an existing `harness.sqlite` or `journey-ai-calls.jsonl`, and create the database and call log with an exclusive create. They never delete or truncate a file. The launcher refuses a non-empty `-WorkDir` before it writes anything.
- **#602 work-folder rule.** Both entrypoints accept only a work folder that does not exist yet (claimed with an atomic create), or an existing real folder with no entries. Before any write they refuse, with nothing deleted, created, opened or overwritten: a file, a link or Windows junction, a subfolder, any other entry, and a leftover SQLite `-journal`, `-wal` or `-shm` file. The launcher's own `harness.log`, `harness.err.log` and `harness.pid` are accepted only when the launcher passes `--launcher-owned`; a direct run gets no such allowance.
- **#602 limits.** Another process could still change the folder between the check and the first write; the atomic create covers only a folder that did not exist. A junction is recognized by its reparse-point attribute, which is a Windows code path that was not run here. The launcher and PowerShell were not executed (no PowerShell in the sandbox); the launcher checks are text tests only.

## Synthetic job journey (#522, review only)

`journey_harness.py` runs the existing harness unchanged, plus one fictional member (C, fictional military transferable skills) and
fixed mock answers written for the three fictional postings in `fixtures/job-postings/`. `job-journey-check.cjs` then drives the real
UI through: a comparison, the typed interview, the facts review (an edit then Remove on the same answer, counting recomputation
requests), a tailored résumé, the `.docx` download (checked for the member's own evidence and for invented employers, titles or
tools), the tracker, a reload, a stale-response check, the AI rate limit (11 requests in a minute, expecting a plain 429), and account
isolation for members A and B. A keyboard-only pass covers the second posting.

Run it from the repository root, with the harness started on loopback and the approved SDK copy, then the check:

```
CT_LOCAL_HARNESS=1 python scripts/local-acceptance/journey_harness.py --port 8765 --workdir <scratch folder> --sdk-path <approved copy>
CT_WIDTH=390 CT_OUT=<scratch folder> node scripts/local-acceptance/job-journey-check.cjs
```

Restart the harness before each run: its database and its AI rate limiter live in memory. The check waits out the one-minute window
between postings, because the application limits each account to 10 AI requests a minute.

What it does not cover: real AI output (every answer is a fixed mock, so it tests the application's handling of answers, not a
model's judgement); Amazon Cognito (sign-in is synthetic); a real database beyond the disposable SQLite file; screen readers; tablet
or desktop widths unless `CT_WIDTH` is set; and the founder's own browser and SDK copy.
