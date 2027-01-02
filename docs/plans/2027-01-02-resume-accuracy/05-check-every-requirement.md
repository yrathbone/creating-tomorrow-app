# Job match: check every requirement against real evidence

> **Design for review. Nothing here is built, approved for build, merged or released.** Made-up data only. Card 15 on the team board. Tested against draft #740 at `020e3fc`.

### In plain words

One list. Every requirement in the posting appears on it once, with the person's own words that meet it, or "not yet shown". The score is added up from that list and nothing else.

### What I checked (draft 740, made-up data)

Checks run on their own, not in a full job comparison. I wrote the examples, and picked some to be hard.

**Finding the requirements:** six ways of writing a posting with the same four requirements. Only 1 of 6 was read completely. Plain paragraphs, "About you", "What you bring" and "The ideal candidate" gave none. Under "Qualifications:", it found 1 of 4. When nothing is found, the draft cannot tell that something was left out.

**Matching evidence:** 24 requirement and answer pairs.

- **All 10 true answers in different words got no credit** when given in the interview. "Counted the till at the end of every shift" did not meet "Cash handling experience". The check for saved profile lines did better and refused 3 of the 10.
- **4 of 9 wrong matches got full credit.** "Cleaned the sales floor" met "Sales experience". "Filed project folders for the management office" met "Project management".
- **2 years met "5 years of warehouse experience".**
- Correctly refused: a "never", a course, watching, studying for a certificate, and work the manager did.

The matching compares words, not meaning. That is why every fix opens a new gap.

### How it would work

1. **Account for every line of the posting.** Each sentence is marked as a requirement, or as something else (about the company, pay, duties). Plain code checks that no sentence is left unmarked, so a sentence cannot vanish quietly. No list of headings is needed. Being marked is not proof of being marked correctly, so:
   - one sentence can hold both a duty and a requirement, and each part gets its own mark;
   - a second check reads only the sentences marked "something else" and looks for requirements. Words such as must, required, license, certificate, degree and years also raise a flag. They can only raise a flag, never clear one;
   - if the two checks disagree, the sentence is shown to the person as a possible requirement and no grade is shown until it is settled.
2. **One row per requirement,** with the posting's exact words and whether it is required or preferred.
3. **Each row names its evidence:** the exact saved line or answer, and one of three results: shows it, shows part of it, or not sure.
4. **Plain code checks what it can prove:**
   - the quoted line really exists and belongs to this person;
   - a No or a Skip never earns credit;
   - numbers are compared (2 years is part of 5 years, not all of it);
   - a certificate needs a certificate, and a course is not work.
5. **Credit needs proof or a yes.** The AI's "shows it" or "shows part of it" is only a suggestion, however sure it sounds. Credit without a question is given only where plain code can prove the match: the same certificate, the same saved skill, the same job title, or enough time in work already confirmed as that kind. Sharing a word is not proof. Everything else earns nothing until the person answers: "This job asks for cash handling. You wrote: Counted the till at the end of every shift. Does that fit?" **Yes** · **Partly** · **No**
6. **One score.** The grade, the level, the explanation and the gap list all come from the same rows, so they cannot disagree.
7. **If the list cannot be completed,** say so and show no grade. Draft 740 already does this, and it is worth keeping.

### What is kept from the drafts

No credit after a No or Skip, the level following the grade, no grade on an incomplete list, and separate figures staying separate. The long word lists are not carried forward as judges.

### Done when (made-up data)

- The 24 pairs and 6 postings above, plus at least 40 pairs and 10 postings written by Codex or Dot.
- Leaving out or repeating a requirement never changes the score without being caught.
- The same person and posting, in any order, give the same score.
- Deliberately wrong but confident "shows it" and "shows part of it" replies earn no credit. "Cleaned the sales floor" for "Sales experience" must fail.
- A posting where every sentence is marked but a real requirement is marked as a duty must be caught. Example: "You will manage projects and must hold a current license."
- No more than five "does that fit?" questions at a time, required items first. The rest show as "not confirmed yet", never as a gap, and the person can choose to answer more.
- Keyboard and screen-reader use.

**Stop rule:** one build and one correction round, then back to the founder.

### Limits

- The AI still judges whether different words mean the same thing. The code can prove a quote is real, not that it fits. So its judgment alone never earns credit. The person's answer does, and a person can still answer wrongly.
- A requirement that both checks miss would still be lost. The second check makes that less likely, not impossible.
- More questions than the first version of this plan. Dot to advise whether five at a time is too many.
- A real-AI check is needed before release. It costs money and needs the founder's yes.
- The comparison request gets longer, so each one may cost a little more. Not measured.

### Connected cards, so nothing is built twice

- **15.2** (time in each job) is being worked on now, as ticket 743. This plan uses its result for years of experience.
- **15.4** (same skill, different words) is the same need as step 3. Build it once.
- **15.1 and 15.3** (repeat questions, remembering answers) should use the same rows, so an answer given once is not asked again.
- **16.1** (a B match should not scan as a D) needs the two scores to read from this one list.
