# Local synthetic acceptance package (review only, #505)

This package runs the **existing** localhost harness (`backend/tests/harness/local_signed_in.py`) for a manual browser
acceptance pass. It is for review only. It is not a production portal, not a release, and not a route to real member data.

## What it is and is not

- **Is:** the real application on `127.0.0.1` only, a fresh SQLite database in a scratch folder, two synthetic members
  (A and B), mocked AI, and three fictional job postings in `fixtures/`.
- **Is not:** Amazon Cognito (no sign-in with a real account), a hosted service, a paid AI call, a microphone test, or anything
  that touches real member records. The harness refuses to run on a hosting platform or when `CT_ENV` is `production`.

## Verified in the cloud sandbox (Linux, this checkout)

| Step | Result |
|---|---|
| Harness starts on `127.0.0.1` with `CT_LOCAL_HARNESS=1`, alembic runs to head | yes |
| Sign-in helper for member A and member B | HTTP 200 |
| Unknown member value | HTTP 404 |
| Sign-in page | HTTP 200 |
| Career API with no token | HTTP 401 |
| Stop by process ID; port closed afterwards | yes |

The harness log shows `[ai-key] error class=AttributeError`. This is a known harness-only artifact of the AI stub. It fails before
any network call and does not affect the checks above.

## NOT verified in the cloud (founder-local-required)

1. **The Windows launcher was not executed.** `Invoke-LocalAcceptance.ps1` was written for Windows PowerShell 5.1 and later,
   but no PowerShell interpreter is available in the cloud sandbox. Run `check` first and report any error.
2. **Signed-in browser pages.** The sign-in page loads the Amazon Cognito SDK from a CDN, pinned with an SRI hash. The cloud
   sandbox cannot reach that CDN (`ERR_TUNNEL_CONNECTION_FAILED`), so the signed-in dashboard cannot load there. The browser
   matrix below has therefore **not been run anywhere**. It must be run on the founder machine with the approved SDK copy.
3. **Widths 320, 390, tablet and 1280 px** were not checked in a real browser in this run.
4. **PostgreSQL gated tests** were not run (see `docs/PILOT-UAT-505.md`, section 4).

## Founder steps (Windows PowerShell, from the checkout's `scripts\local-acceptance` folder)

1. Confirm the environment. This changes nothing and starts nothing:

   ```powershell
   .\Invoke-LocalAcceptance.ps1 -Action check -SdkPath "<path to your approved amazon-cognito-identity.min.js>"
   ```

   It stops with a clear message if Python, the dependencies, the guards, or the SDK fingerprint fail. The SDK file is read
   and hashed only. It is compared with the pinned `sha384` in `frontend\career\login.html`.

2. Start the harness on loopback only:

   ```powershell
   .\Invoke-LocalAcceptance.ps1 -Action start
   ```

   Open `http://127.0.0.1:8765/__harness/signin?member=a` in a browser. Member B is at `?member=b`.

3. Run the browser matrix below and record each result in the table.

4. Stop, and confirm the port is closed:

   ```powershell
   .\Invoke-LocalAcceptance.ps1 -Action stop
   .\Invoke-LocalAcceptance.ps1 -Action status
   ```

Do not change the harness, the guards, or the pinned fingerprint. Do not put a real résumé, a real job, or a real account
into this run. Use the fixtures.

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

- a console error about `AmazonCognitoIdentity`, or any request that leaves `127.0.0.1` other than the pinned SDK;
- a sign-in prompt for a real account, or any real member data on screen;
- any text on screen that says a draft expired (drafts are kept until saved or discarded);
- horizontal scrolling, clipped text, or an overlapping control at any width.

Record each stop in your evidence with the exact step and width. Do not continue past a stop condition.
