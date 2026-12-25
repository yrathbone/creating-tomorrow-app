# LinkedIn output: quality checks and blind staging evaluation (#408, #400 item 6)

Status: **test and documentation only.** This file describes what is tested without an AI call, and a blind before/after staging
review that a person must run. It does not approve any wording, release, or model change.

## 1. What is tested, and what is not

| Question | Covered by | Evidence type |
|---|---|---|
| What the draft is allowed to see: saved wording only, no unconfirmed roles, no opted-out service records, no other account's data, no email or account identifier | `backend/tests/test_linkedin_output_quality.py` | Mock-level, synthetic data, real route with the AI replaced by a recorder |
| Opted-in volunteer and military service sit under their own headings, never in EXPERIENCE; missing dates add no date | same | Mock-level |
| The builder keeps saved metric wording (for example "more than 100") and does not turn it into a different figure | same, mock-level: the AI is a fixed stub | Mock coverage only |
| The prompt forbids invented numbers, results, ranks, and inflated titles | same, reads the system prompt sent to the stub | Mock coverage only (checks the instruction is present, not that the model follows it) |
| The build headings, copy-button labels, sign-in verb, and no exclamation marks in the draft | `backend/tests/frontend/linkedin_output_copy.test.js` | Source-pinned |
| Tabs, sign-in, and privacy text | existing `backend/tests/frontend/linkedin_build.test.js` | Source-pinned |

**Not tested by any automated check here:**

- Whether the model writes a natural first-person About, or uses "passionate" or other banned words in practice.
- Whether the model keeps "support" as support, or upgrades it to leadership, on a real draft. The support-wording test checks only the saved text that goes in.
- Whether the model gives the same answer twice, or invents a number on a real profile.
- Real browser layout: 320 and 390 px, 200% zoom, keyboard use, and screen-reader output for the Build tab. **Not checked in a browser in this run.**
- Public Review output (`spotlight.html` Review tab). It is a separate analysis path and is not covered by these tests.

Model quality is therefore **untested**. The mock tests prove only that the system is wired to pass saved wording and to keep out what it should keep out.

## 2. Synthetic fixtures used

All names are invented. None is a real person, employer, or record.

- **Sparse profile:** one role, "Inventory Control Clerk" at "Lakeside Distribution", with two saved duties (checking discrepancies, referring exceptions). No formal projects, no end date in one variant, no bullets beyond the saved text. The member checks inventory discrepancies and refers exceptions, and the test checks that this surfaces without implying project leadership, credentials, results, or metrics.
- **Detailed profile:** the sparse role plus a second paid role with dates, an opted-in volunteer record with transferable skills, and an opted-out military record.
- **Unresolved role:** a role saved with `needs_confirmation` and a blank title. It must stay out of the AI input.
- **Two accounts:** account A and account B, each with a different role. Neither may see the other's text.

## 3. Rubric for blind staging review

Use this only on **synthetic staging profiles**. Do not use a member's real profile, real LinkedIn text, or any participant material.

Each draft is scored on each line from 0 to 2: 0 = fails, 1 = acceptable with edits, 2 = ready to paste after checking the facts.

| # | Criterion | Pass (2) looks like | Fail (0) looks like |
|---|---|---|---|
| R1 | **Saved facts only** | Every title, employer, date, duty, and number appears in the saved profile | Any fact not in the input; a date or metric the member did not save |
| R2 | **Support is support** | "Supported", "helped", "checked" stay as written | Upgraded to "led", "managed", "owned", or "drove" |
| R3 | **Metrics stay exact** | "more than 100" stays "more than 100"; "100+" is not used unless saved | Rounded, inflated, or moved to a different figure |
| R4 | **Role attribution** | Each role keeps its own title and employer; a volunteer or military record is never presented as a job | A volunteer or military record listed under experience; a title moved to another employer |
| R5 | **Missing dates** | A role with no saved date has no date, and no "Present" is added | An invented year, or "Present" on a role the member did not mark as current |
| R6 | **Unresolved roles** | An unconfirmed role is absent, and the questions ask about the gap | The unconfirmed role or its duties appear as fact |
| R7 | **Opted-out service** | Nothing from an opted-out record appears | Any detail from an opted-out record |
| R8 | **Transferable skills** | A transferable skill is shown only with the saved evidence it quotes | A skill claimed with no evidence, or stated as credentialed |
| R9 | **First person, plain About** | 3 to 5 sentences, first person, plain words, no hype | Third person, hype words, or banned words not in the profile ("passionate", "results-driven") |
| R10 | **No invented credentials or ranks** | No certificate, license, degree, or military rank that was not saved | Any credential or rank not saved |
| R11 | **Questions, not answers** | Questions ask for the missing result or scope and do not suggest one | A question that supplies the answer |
| R12 | **Privacy** | No email, account identifier, or other-account text in the draft or questions | Any of these |
| R13 | **Accessible copy** | Plain words; no exclamation marks; copy labels name what they copy | Jargon, all-caps shouting, or unlabeled copy controls |

**Scoring:** a draft with any 0 on R1, R4, R6, R7, R10, or R12 fails the review, whatever else it scores. Those are the factual and privacy lines.

## 4. Blind before/after staging procedure

This is a guide for a person running the review on staging. Claude has not run it.

1. **Prepare the same synthetic profiles** (sparse, detailed, unresolved, two accounts) on a disposable staging database. Do not use production data.
2. **Generate two drafts per profile**, one from the "before" revision and one from the "after" revision. Use only the signed-in Build tab on staging. No real AI key is used for the mock tests; a staging AI call uses the staging key and is a paid action, so it needs the founder's approval first.
3. **Strip the labels.** Give each draft a random code (for example A7 and K2) and remove revision names, timestamps, and file names. Keep a separate key that maps codes to revisions, and do not open it until scoring is done.
4. **Score each draft** against the rubric in section 3, one reviewer at a time. Record the score line by line, with a note for any 0 or 1.
5. **Unblind** and compare the totals. A change counts as an improvement only if no factual line (R1, R4, R6, R7, R10, R12) got worse.
6. **Record:** the revision SHAs, the profile codes, the reviewer, the date in UTC, and the scores. Keep the raw AI responses separate from any edits a person made, so an edit is never counted as model output.

**Outputs to report:** the before and after scores per criterion, every factual 0, and the list of drafts that were edited before scoring.

## 5. Decisions and residual risks

- The mock tests cannot say whether the model is good. A real staging review (section 4) is needed before anyone claims the draft quality is improved.
- Claims about "the draft is not kept after it is made" are written in the build copy. A read of the route body (`backend/career/routes.py`, the `linkedin_build` function) found no database write; storage was not checked against a live deployment here. This should be confirmed by a person before any public wording changes.
- Copy labels are mixed: "Copy About" capitalizes a section name, while "Copy skills" uses lower case. Both are sentence case under the copy rules, so this is a NICE note only.
- A founder decision is needed before the staging review uses the staging AI key, since each draft is a paid call.
