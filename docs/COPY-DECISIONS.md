# Copy decisions

The wording rules for the public site and the signed-in dashboard, and a dated log of every copy decision. Read this before changing any words on the site. Every copy change gets a line in the log, with the commit or PR and who approved it.

Button labels and their capitals are also covered in [BUTTON-SCHEME.md](BUTTON-SCHEME.md). Where the two disagree, this file says which rule was approved later.

## Rules in force

These are the rules as they stand on main. Where a rule was agreed in more than one place, the source is named.

| Area | Rule | Source |
|---|---|---|
| Button labels and links | Sentence case. Keep capitals only on page names (Career Tools, Learn) and proper names (LinkedIn, Career Profile). | BUTTON-SCHEME.md, 3 Nov 2026 |
| Section headings | Title Case. "Shape Your Future.", "Start With The Basics.", "Career Tools." | PR #90, 22 Nov 2026 |
| Lines under headings and card descriptions | Sentence case, ending with a full stop. "Learn how careers, resumes, and interviews work." | Review and PR #90, 3 and 22 Nov 2026 |
| Badges and short phrases | Sentence case, no mid-phrase capitals. "No cost. No barriers." | Review, 3 Nov 2026 |
| Punctuation | Curly apostrophes (’). One full stop at the end of a sentence, never "?." or "!." | Review, 3 Nov 2026 |
| Spelling | American style. "resume" with no accent. Oxford comma. | Review, 3 Nov 2026 |
| Server and script messages | The same rules apply to messages the server or scripts show: curly apostrophes, "resume", no API paths. Checked by backend/tests/test_member_message_copy.py and backend/tests/frontend/copy_pass.test.js. | Proposed 5 Dec 2026, pending review |
| Dashboard hero | "See Your Value. Build Your Tomorrow." is the approved brand line. Title Case. | 0ebcda9, 3 Nov 2026 |

## Log

Newest first. Commit hashes are on main unless marked as pending.

| Date | Change | Where | Source and approval |
|---|---|---|---|
| 1 Jan 2027 (pending review) | One privacy statement across the site. Public footers all say: "Our AI tools send what you choose to share to our AI provider, Anthropic. See our Privacy page for details." Removed the 30-day, "securely", "don’t keep" and "fully anonymous" promises. The home page lock line became "Our free tools don’t need an account." The consent screen and the account-deleted message use the Privacy page’s deletion wording. | Public footers, home page, My LinkedIn, Privacy, consent screen, sign-in and register footers, account-deleted message | Draft PR #715 (#714). Founder asked for one statement on 1 Jan 2027; the exact words are not approved, merged or published. |
| 5 Dec 2026 (pending review) | Copy pass 1, no behavior change: "resume" without accents in saved-job and application messages; curly apostrophes in about 35 server messages and 2 download messages; Oxford comma in 9 lists and the file-type hint "(.docx, .pdf, or .txt)"; em dash for 2 spaced hyphens on Spotlight; "Login failed." became "We couldn’t sign you in. Please try again."; the no-profile message no longer shows an API path; "interview prep" error became "interview questions". Privacy and Terms pages not touched. | Server messages, dashboard, Spotlight, Learn, Accessibility, About | Review branch claude/project-thread-ujm12m, release-readiness pivot (ops PR #26 comment 7441564442). Not approved or merged. |
| 30 Nov 2026 | Hero copy and buttons changed to "Free career tools that help you create resumes…", "Start Free Tools", "Learn Career Skills", "Free to use". | Homepage hero | PR #215 (74efd3e), from the task set 2 PDF |
| 30 Nov 2026 | Hero copy reverted to "Career tools to build your tomorrow.", "Career Tools", "Learn", "No cost. No barriers.", and the lock line. | Homepage hero | PR #216 (e0b9c87), founder's request. Founder chose to keep the homepage subline in sentence case. |
| 30 Nov 2026 | Dashboard "My User ID" card added. Name, email and user ID shown. | Dashboard, bottom | PR #214 (89c72b6), from the task set 2 PDF. Not copy-reviewed; check the card wording. |
| 22 Nov 2026 | Headings in Title Case ("Shape Your Future.", "Start With The Basics."). Hero line given a full stop. Guide descriptions shortened and given full stops. | Homepage | PR #90 (ec7c494). Title Case applied to headings only. |
| 3 Nov 2026 | Dashboard hero subtitle set to "See Your Value. Build Your Tomorrow." | Dashboard hero | 0ebcda9, founder-approved brand line |
| 3 Nov 2026 | Button labels set to sentence case across the pages (40 labels). | All pages | bff3781, rule in BUTTON-SCHEME.md |
| 3 Nov 2026 | Homepage subline "Build your tomorrow!" changed to "Build your tomorrow." The hero buttons matched the header ("Career Tools", "Learn"). | Homepage | 2d221d2, from the copy review |
| 3 Nov 2026 | Copy review of the homepage: "No Barriers" to "No barriers"; "?." removed from guide labels; periods made consistent. Recommendations only, no changes made in the review itself. | Homepage | Review in the 3 Nov 2026 session; items above were applied in later commits |

## Open questions

- Decided 30 Nov 2026: the homepage subline under "Career Tools." stays "Build your tomorrow." (sentence case). It is not "Build Your Tomorrow." (Title Case, as on the dashboard).
- Decided 30 Nov 2026: hero buttons are "Career Tools" and "Learn", matching the header. "Start Free Tools" and "Learn Career Skills" were reverted.
- Are card titles such as "Improve Your Resume" Title Case (like headings) or sentence case (like buttons)? Not decided.

## How to add an entry

1. Add the change to the log with the date, the place, the source and the commit or PR.
2. If the change sets a new rule, add it to the rules table with its source.
3. If a change reverses an earlier one, keep the earlier entry and add the reversal below it.
