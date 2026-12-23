# Optional spoken interview questions (#506)

Status: **prepared on a review branch, mock-tested, off by default.** Not deployed. No live provider call has been made.
Founder approval, Data's independent review and a staging decision are needed before any use with real data or a real key.

## What it does

A signed-in member in the résumé interview can press **Listen to question** to hear one saved question read aloud.
Playback is user-initiated only. Nothing plays on load, on a new question, or after a reply. The typed answer is always
available and is never changed by playback. Controls: Listen / Pause / Resume, Replay, Mute, speed (0.75x, 1x, 1.25x).

## What may leave the server

Only the **text of one saved question**, and only when the question is speakable (see "Speakable rule" below).

Never sent: names, e-mail addresses, résumé or profile text, interview answers, identifiers, the member's audio, or any
other member data. The browser sends a question ID and its current state token. The server reads the question text from
the member's saved interview, so the browser cannot supply text.

Audio is returned for that one request with `Cache-Control: no-store`. Nothing is stored and nothing is logged.

## Off by default

With `CT_INTERVIEW_SPEECH_ENABLED` unset, both routes answer 404 and the page shows no listen controls. A signed-out
caller gets 401 whatever the flag says. A signed-in member without consent gets the consent answer.

## Configuration (names only; values are never written in the repository)

| Name | Where | Purpose |
|---|---|---|
| `CT_INTERVIEW_SPEECH_ENABLED` | server environment | `1`, `true`, `yes` or `on` turns the feature on. Default off. |
| `ELEVENLABS_API_KEY` | server environment only | Provider key. Never printed, returned or logged. |
| `ELEVENLABS_VOICE_ID` | server environment only | The approved voice identifier. The founder's private record holds the reference. It is not in this repository. |
| `ELEVENLABS_MODEL_ID` | server environment, optional | Model identifier. Left out of the request when unset. |
| `CT_INTERVIEW_SPEECH_MAX_CHARS` | server environment, optional | Longest question that may be spoken. Default 400. |
| `CT_INTERVIEW_SPEECH_TIMEOUT_SECONDS` | server environment, optional | Provider timeout. Default 10. |
| `RATE_LIMIT_SPEECH_GLOBAL` | server environment, optional | All members together. Default `300/3600,1000/86400`. |
| `RATE_LIMIT_USER` | existing | Per-account limit, shared with the AI routes (`user_ai_guard`). |

If the feature is on but the key or voice is missing, the member sees a plain message and no provider call is made.

## Routes (under `/api/career`)

- `GET /resume-question-speech/status`: `{"enabled": bool, "max_chars": int}`. Reveals no setting, key or voice.
- `POST /resume-question-speech`: body `{"question_id", "state_token"}`. Order of checks: sign-in, consent, feature flag,
  saved interview and token, question present, speakable, all-members limit, then the provider call.
  - 401 not signed in · 404 consent missing or feature off · 409 `interview_changed` (stale, missing or malformed token) or
    interview gone · 404 question not in the saved interview · 422 `not_speakable` · 429 limit · 503/504 provider problem with
    a plain message · 200 `audio/mpeg`.

## Speakable rule (conservative, fails closed)

A question is spoken only if it has:

- no digits, no e-mail address and no link;
- no name-like capital word (a capital after the first word, other than a lone "I" or a contraction starting "I'"; the first
  word may be a common question opener);
- no word of five or more letters that also appears in the member's own roles, education, certifications, suggested facts
  or summary (common interview words are excluded from this check);
- length within the limit.

A refused question stays on the page as text. **Limit of this rule:** it is a heuristic, not a privacy guarantee, and it can
pass a question that refers to the member's experience in general terms. In a small synthetic check (illustrative only, not
a measurement of real questions) it passed all 8 generic questions and refused 3 of 4 record-specific ones. The fourth,
"How many customers did you serve on a typical day?", passed because it has no digits, names or record terms. **Founder and
Data decision:** accept this rule, or tighten it (for example, speak only a fixed approved question bank).

## Cost ceiling (proposal; the founder sets the provider budget)

- Worst case with the defaults: 1,000 requests a day × 400 characters = 400,000 characters a day, across all members.
- Proposed pilot values for staging before any live use: `RATE_LIMIT_SPEECH_GLOBAL=20/3600,100/86400`, and a monthly spend
  cap set in the provider's dashboard by the founder. Price per character is not verified here; no paid call was made.

## Verification performed (commit recorded in the handoff)

- Python, Python 3.13 (local): full suite `cd backend && python -m unittest discover -s tests -t .`. Ran 1211, OK, 24 skipped
  (the 24 are the existing PostgreSQL gated tests). Baseline on the candidate: 1184, OK, 24 skipped.
- Python, Python 3.12.3 (CI lane, pinned requirements in a venv): see the handoff for the count.
- Python 3.14: not available in this environment, not run.
- New backend tests: `backend/tests/test_interview_speech.py`, 27 tests. Mock provider only. A guard makes any live call fail.
  Covers off-by-default, auth, consent, cross-account and stale tokens, unknown question, not-speakable refusals, limits,
  provider failure kinds, no secrets in replies, no printing or logging, and the exact provider payload.
- Existing guard tests updated on purpose for the two new routes: the signed-in AI route list, the consent route list, the
  count of release-before-provider calls (10 → 11), and the total career route count (73 → 75).
- Node frontend: `node --test backend/tests/frontend/*.test.js`, 662 pass, 0 fail (candidate: 645 pass). New:
  `backend/tests/frontend/question_speech.test.js`, 17 tests, mocked Web Audio, no network.
- Mutation checks (each breaks one guard and confirms a test fails): removing the speakable gate, the token check, the
  all-members limit, the decode-stage late-reply guard, and both late-reply guards. Each was caught.
- Synthetic browser check (not in CI): `node backend/tests/browser/question_speech_browser.js [screenshot-folder]`. Real
  Chromium, real stylesheet, real `questionSpeech.js`, a synthetic tone. 68 checks at 320, 390, 768 and 1280 px: no horizontal
  scrolling, controls inside the card and not overlapping, buttons at least 24 px, nothing plays before Listen, pause/resume,
  mute, speed, replay with no second request, keyboard focus, typed text unchanged, and no playback after leaving the list
  while a reply is pending. No console errors.

## Not verified (say so before relying on it)

- **Provider contract.** The endpoint path, the `xi-api-key` header, the request fields and the audio format were written from
  knowledge of the provider's API. They have not been checked against current provider documentation, and no live call has
  been made. Check them against the provider's current docs before any live test.
- **Signed-in résumé page.** The integration in `resumeReview.js` is covered by code review and the mocked suites, not by a
  signed-in browser run. The local signed-in harness needs the Cognito SDK, which this sandbox cannot load (see #505).
- **Browser support.** Playback uses the Web Audio API. Behaviour on older mobile browsers and in private modes is not tested.
- **Speed.** Changing speed with Web Audio also changes pitch.
- **Provider data handling.** How the provider stores or uses request text is not verified. Check its terms before staging.
- **PostgreSQL.** This feature writes nothing to the database. No migration was added. Not applicable here.

## Staging plan (no deployment performed)

1. Data reviews the review branch and the verification above.
2. Founder approves the staging environment change for `CT_INTERVIEW_SPEECH_ENABLED`, `ELEVENLABS_VOICE_ID` and the pilot
   limits on the existing staging service only. The key is already set there per the founder's note; its value is not read here.
3. One synthetic test account asks for speech on synthetic questions, then the founder decides on any live provider test,
   with a stated character budget. No real member is involved.
4. Production stays off until a separate founder decision.

## Rollback

Set `CT_INTERVIEW_SPEECH_ENABLED` to off or remove it. Both routes return 404 and the page shows no controls. There is no
migration and no stored data to undo.
