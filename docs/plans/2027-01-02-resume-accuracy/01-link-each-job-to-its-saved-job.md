# Link each drafted job to its exact saved job

> **Design for review. Nothing here is built, approved for build, merged or released.** Made-up data only. Card 14 on the team board. Tested against draft #723 at `bc759d5`.

The January 2 revision replaces the first design where they differ.

## Revised design and test round (Claude, January 2, 2027, 12:50 PM Central)

### What the test round showed

Draft 723 (bc759d5), two cashier jobs at one made-up employer. 19 cases, each on all three paths, in both saving orders, read from both Word files. Run once with today's guessing and once with the labels simulated: 228 builds.

| Case | Today's guessing | With labels |
| --- | --- | --- |
| Correct draft stays true | Yes | Yes |
| North's place with South's dates and duty, both jobs drafted (Codex's case) | No false line, but the training duty disappears on both targeted paths | Fixed |
| The same, with only that job drafted | Training duty disappears on both targeted paths | South is right. North is missing on both targeted paths, because nobody drafted it |
| A line that mixes both jobs' duties; duties swapped; labels swapped | No false line in these wordings | No false line in these wordings |
| One job carries both duties, the other job is dropped | Training duty disappears on both targeted paths | **Not fixed by labels** |
| "Four cashiers" becomes "twelve cashiers", in words | **Prints on all three paths** | **Not fixed by labels** |
| "Did not handle cash deposits" becomes "Handled cash deposits" | **Prints on all three paths** | **Not fixed by labels** |
| Summary puts one job's duty in the other job's town | **Prints on two of three paths** | **Not fixed by labels** |

"12" written as a digit was caught, and "4" for "four" was accepted, as it should be. The live site was not tested.

**What this means:** labels are still right for choosing the job, but they do not prove a line is true. The last three rows need their own checks, work with or without labels, and now have their own cards (14.5, 14.6 and 14.7). They must pass before this card can claim every fact is checked.

### Changes to the design

1. **A label is never evidence.** It only chooses the saved job. Every fact in a line (duty, number, yes or no, title, place, date) must come from that one job. If any part does not, the person's own saved wording for that job prints instead. We do not try to split or repair a mixed line.
2. **When it is checked.** After joining duplicates and after every later edit, even when the labels stayed in order.
3. **Who owns the labels.** The server makes them for one build, from one fixed reading of the signed-in member's confirmed jobs. A label never carries over to another build or another member.
4. **Missing is not the same as wrong.**
   - **Missing:** recovered only if title, employer, place and dates all match exactly one confirmed job in the whole reading, counted before any label is used. Two identical headings stay unclear even after one is used.
   - **Unknown, damaged or contradictory:** refused. The drafted text is dropped. Saving order never breaks a tie.
5. **No job disappears silently.** On a targeted resume, every confirmed job is either printed, or named as left off. A left-off note counts only if its label is valid and nothing contradicts it. Otherwise the job prints in the person's own words.
6. **If a job changes later.**
   - Edited, deleted or unconfirmed while a build is running: compare again before saving. If it changed, build again from the new reading once, then stop with a plain message.
   - Changed after saving: the saved resume stays as it was. Suggestions are offered only if the job still exists, is still confirmed and belongs to that member.
   - Older saved resumes with no job number: suggestions only when exactly one job can match.
7. **Dates** print from the saved record. Another format is fine only at the same precision: "2018" never becomes "Jan 2018".
8. **Three separate notices:** we replaced drafted text with your saved wording; we added a saved job the draft missed; we left this job off. Exact wording is for the founder, later.

### Where it is built, if the founder says yes

- One new draft from 723 at bc759d5. 723 has known faults, so going back to it is not a safe version for members.
- Drafts 725, 726 and 739 stay parked, then move onto the corrected base one at a time, each retested.
- The version that is finally accepted must also contain the live PDF pause and both My LinkedIn fixes, now in the main code at 107c1a7.

### Tests added to the January 1 plan

- Every row in the table above, with longer lines and more than two jobs.
- Identical headings with one label already used; contradictory left-off notes; a job renamed after saving.
- A job edited, deleted or unconfirmed mid-build; another member's label; an older resume with no job number.
- **Two kinds of proof, kept apart:** known faults must fail on 723 first. New label rules are tested with deliberately bad made-up replies, because 723 has no labels to test.
- Suggestions, undo, reopen, and both Word files on all three paths.

### Limits

- If two jobs have almost the same duties, a line could sit under either and still look supported.
- How well a real AI writer returns labels is unknown. Checking that costs money and needs the founder's yes.
- I simulated labels by choosing the right job for each drafted one. That shows what labels can and cannot do. It is not a test of a finished build.
- The concurrent-edit, suggestion and older-resume rules are design only. I did not test them in this round.

### Points still to settle, from Codex's first review

1. A label such as J1 cannot show that a reply is stale. Tie each reply to its own build and snapshot, and test two overlapping builds.
2. A job can keep its number while its duties change. Check the current evidence when a suggestion is applied, and make the version check and the save one step.
3. Rebuilding after a change would need another AI call, which the first design promised not to add. Stop and ask for a fresh build instead.

## First design (January 1)

### In plain words

Today the writer sees the saved jobs as plain text and types each heading itself. The site then guesses which saved job was meant from the names and dates. With similar jobs, that guess can be wrong.

The new way gives every saved job a label, like a coat-check ticket. The writer hands the ticket back with each job it drafts. The site looks up the ticket and prints the title, employer, location and dates from the saved record. If a ticket is missing or does not fit, the site uses the person's own saved wording instead of guessing.

### What I confirmed (made-up jobs, parked draft, no changes)

1. **Codex's finding is real.** Two cashier jobs at one employer, in North and South. A draft with the North location but the South dates and duty was printed as the North job. It happened in both saving orders.
2. **The same guessing is used after saving.** "Suggestions" adds a line to a saved resume by matching title and employer. With the same two jobs, a line for the second pointed at the first.
3. **The writer is never shown a job's location,** though its instructions ask for a city and state. It has to leave it out or make one up.
4. **A later edit can shuffle jobs unnoticed.** The step that adds missing terms checks only that the number of jobs is the same. It accepted a version with two jobs swapped.
5. **The parked work is inside draft 725.** Draft 725 (list only approved skills) is built on top of draft 723, so 725 cannot be cleared while 723 has an open finding.

### How it would work

1. **Labels.** For each build, the server makes short labels (J1, J2 and so on) from one reading of the confirmed jobs. They are not database numbers. Jobs that still need confirmation get no label.
2. **What the writer sees.** A separate job list: label, title, employer, location, dates. The evidence text used by the truth checks stays exactly as it is, so a label can never count as evidence.
3. **What the writer returns.** A required `role_ref` on every drafted job and on every `role_selection` entry, limited to that build's labels. The server still checks each one, because a limit in the request is not a guarantee.
4. **What prints.** The heading always comes from the labelled record. The writer's own title and heading are kept only as a cross-check and to remove an invented title from the headline or summary. Correct dates written in another format stay as drafted, as now.
5. **Later edits.** The labels must come back the same, in the same order. If not, that edit is dropped and the version before it is kept.
6. **After the checks.** Labels are removed. Each printed job in the saved resume keeps its saved job number (`saved_role_id`), set only by the server. Suggestions use it and look only at that member's own jobs. This goes inside the resume data already stored: no new table, column or migration.
7. **Removed.** Matching by employer words, longest name, comma position and dates (`_tie` and its helpers) is deleted, not kept as a fallback.

### What happens in each case

| Case | Result |
| --- | --- |
| Label is valid and used once | Saved heading. Each line is checked against that job only |
| Label is missing or unknown | Accepted only if title, employer, location and dates all match exactly one unused saved job. Otherwise the drafted job is left out and named |
| Same label used twice | Lines are joined under one heading |
| One entry merges two jobs | The labelled job prints. The other counts as unaccounted for |
| Label points to one job, but the heading is exactly another's, or every traceable line comes from another | Neither is guessed. Both jobs print with the person's own saved lines |
| Wrong dates, title or location with a valid label | The saved heading prints and the correction is listed |
| Unaccounted for: neither drafted nor marked as left off | Added from the saved profile |
| Marked as left off, but also drafted | The drafted job stays |
| Member has no saved jobs | No label is offered and no job prints |
| Saved job is deleted later | The saved resume does not change. No suggestion is offered for that job |
| Older resume with no saved job number | Suggestions are offered only when exactly one job can match |

**The main safety point:** a wrong label can cost some polish or length. It cannot print a wrong employer, title or date, because those never come from the writer. A duty still has to trace to the job it prints under.

### Limits

- The writer can still pick the wrong valid label. The cross-check catches clear cases. If two jobs have near-identical duties, a line could sit under either one, and both would support it.
- If many labels are missing, a job-targeted resume may be longer than usual.
- How often a real AI writer returns good labels is unknown. Tests with made-up replies cannot show it. A live check would use paid AI calls and needs the founder's yes.
- No extra AI calls are added. The requests get slightly longer; the cost is not measured.
- LinkedIn drafts are not covered.

### Acceptance plan (made-up data)

Each test runs on all three paths: general, targeted with a plan, and targeted without one. Each runs in both saving orders and checks the response, the Word file, and the Word file downloaded after saving and reopening.

1. **Labels:** valid, missing, unknown, wrong type, repeated, and swapped between two jobs.
2. **Same employer, same title:** different locations, dates or duties, including Codex's exact case; and two saved jobs with identical headings.
3. **Employers:** unrelated names; one name inside another ("Target" and "Target Optical"); an employer named in another job's location.
4. **Dates:** wrong, missing, swapped between jobs, and written another way.
5. **Changed jobs:** renamed, split, merged, invented, and dropped from the draft.
6. **Duties:** no line prints under a job that does not support it, and no saved job disappears without being marked as left off.
7. **Later edits:** a reordered, dropped or changed label makes the edit rejected.
8. **Suggestions:** the line goes to the right one of two similar jobs; undo works; another member's job number is refused.
9. **Notices:** each correction is listed once and is true. Labels and job numbers never appear in a Word file or on the page.
10. **Clean controls:** a correct draft prints unchanged and lists no corrections.
11. **Proof the tests work:** the new failure tests must fail on draft 723 first. All existing tests in `test_resume_accuracy_720.py` stay, with labels added to their made-up drafts. None are deleted to get a pass.
12. **Full suites:** back-end, front-end, and the PostgreSQL tests on a temporary database.

**Stop rule:** one build and at most one correction round. If the same kind of mix-up is still found, stop and come back to the founder.

### How to undo it

It would be one separate draft. Without it, the code returns to draft 723. The extra job number in saved resumes is ignored by the older code, and the Word builder already drops fields it does not know.

### Questions for the reviewers

- **Codex:** is there a case where a wrong label prints something untrue? Is the exact-match rule for a missing label safe, or should those jobs always be left out?
- **Data:** should this be built on 723 and then 725 moved on top of it, or built on top of 725? I suggest the first, so 725 does not clear with the open finding underneath.

### What the founder will decide after the reviews

1. May Claude build this as a draft, with made-up data?
2. One new sentence on the page. When a drafted job cannot be matched, the page now says "this job is not in your saved profile". That would be wrong if the job is saved but the draft was unclear. Suggested: "We couldn't tell which saved job this was, so we left it out. Check that your saved jobs are all here."
