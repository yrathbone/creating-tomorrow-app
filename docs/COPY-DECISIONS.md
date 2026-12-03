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
| Dashboard hero | "See Your Value. Build Your Tomorrow." is the approved brand line. Title Case. | 0ebcda9, 3 Nov 2026 |

## Log

Newest first. Commit hashes are on main unless marked as pending.

| Date | Change | Where | Source and approval |
|---|---|---|---|
| 3 Dec 2026 (proposed, not on the site) | Account deletion and backups. The live pages say the provider "does not keep backup copies" and that deletion is "straight away". Render's documentation (read 2 Dec) says paid databases keep point-in-time recovery for 3 days on the Hobby workspace, which Creating Tomorrow is on, and logical exports for 7 days. Proposed wording for both pages: "If you delete your account, your saved information is removed from our live database straight away. Copies in our hosting provider’s database backups are kept for a limited time and then expire. The provider currently keeps these backups for three days." Not approved. Still to decide: whether an encrypted copy kept outside the hosting provider is made, and how long it is kept; and whether manual database exports are kept, since Render keeps those for 7 days. The wording must cover any of these that happen. | frontend/privacy.html line 74; frontend/career/login.html line 132. Nothing changed on the pages. | Claude draft on branch review/privacy-copy-proposal, from ops handoff 2026-12-03 (Render backup check). Not published. Founder decision needed in chat before any change to the pages. |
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
- Privacy page, free tools: the short version says "we don’t keep a copy" of what is pasted or uploaded, but the section on free tools says "we keep a copy of what you paste into a job comparison". These cannot both be right for the same user. Check the anonymous-tool code paths before any privacy wording is changed. Not yet checked.
- Privacy page, free tools: "the provider typically deletes it from its systems within 30 days" describes the AI provider's retention, not ours. Not verified in this pass. Check the provider’s current terms before the sentence stays on the page.
- Privacy page, drafts: "until you save or discard that draft" is accurate on main today, because nothing expires drafts yet. Once PR #75 is merged and a member route calls live_draft() or the sweep cron runs, the page must say drafts are removed 30 days after the last change. Do not change this copy before that decision.

## How to add an entry

1. Add the change to the log with the date, the place, the source and the commit or PR.
2. If the change sets a new rule, add it to the rules table with its source.
3. If a change reverses an earlier one, keep the earlier entry and add the reversal below it.
