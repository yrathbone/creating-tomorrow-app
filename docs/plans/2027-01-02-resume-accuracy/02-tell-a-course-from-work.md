# Tell a course from real work

> **Design for review. Nothing here is built, approved for build, merged or released.** Made-up data only. Card 14.1 on the team board. Tested against draft #739 at `3e3df0c`.

### In plain words

Today the site guesses from wording whether something was a course or a job. People describe this in too many ways, so every patch leaves a gap. The plan: **when a sentence mentions learning, ask the person.** Use the answer everywhere, and never guess.

### What I checked

42 made-up sentences, run through the wording rules in draft 739 on their own. This was not a full resume build.

- **14 of them counted a course as work.** Examples: "I learned spreadsheets at night school", "My college taught me bookkeeping", "I took a course on site safety".
- **4 could go either way,** and the site decided without asking. "I used spreadsheets in a training program" counted as work. "I trained in welding" counted as study.
- No real work was lost in this set. Earlier versions did lose some.
- A simple list of learning words (course, class, school, training, learned, certified and so on) flagged every course sentence and every unclear one. It also flagged 8 that were plainly work, such as "I trained new cashiers". Those people would answer one extra question.

I wrote both the sentences and the word list, so this shows the idea is worth reviewing. It does not prove it will catch everything.

### How it would work

1. **Spot, don't decide.** The word list only decides whether to ask. It never decides the answer. A word we missed means a missing question, so the list can grow without breaking anything else.
2. **Ask once,** where the person already reviews and approves the sentence. Draft wording for the founder:

   "Did you do this at work, or learn it in a course?"

   **At work** · **In a course** · **Both** · **Skip**
3. **What each answer does**
   - **At work:** counts as work, like any other approved sentence.
   - **In a course:** never prints as a job duty or as experience. The site offers to save it under Education or Certifications, which it already treats as study.
   - **Both:** the person gets two boxes, one for work and one for the course, filled with their own sentence to edit. The site does not split it for them. Until the person has changed the work box and confirmed that it holds only work, it is treated like Skip: nothing from it prints as work, and the site says so.
   - **Skip, or no answer:** it does not print as work, and the site tells the person it was left off and why.
4. **Volunteer and military work** is real work. "At work" must say so, or people will pick the wrong answer. Dot to advise on the wording.
5. **Skills.** A skill learned in a course can be listed if the person saves it. It is never described as work experience.
6. **Remember the answer.** If the sentence is edited afterwards, ask again, because the old answer may no longer be true.
7. **One answer, used everywhere.** The job match score has its own separate list of course words today. It should use the same answer. That is its own card, after this one.
8. **Remove the guessing.** The long wording patterns in drafts 726 and 739 are not carried forward. The parts that work are kept: only saved or approved skills, and the same rule for what is listed and what is reported as left off.

### Where the answer is kept

- Approved sentences for a job-targeted resume are already sent along with the build, so the answer can travel with them. No database change.
- **In a course** answers go to Education or Certifications, which exist already.
- **Not settled:** sentences already saved inside a job description have nowhere to keep an answer. For the first version I suggest asking when the sentence is added, and listing older saved ones as a known limit. Storing an answer for those would need a database change and the founder's yes.

### Done when (made-up data)

- All 42 sentences, plus at least 40 new ones written by Codex or Dot without seeing the word list.
- "In a course" never appears as a duty, in the summary or in the headline. "At work" always survives.
- Choosing Both and continuing without changing either box never prints the course part as work.
- Skip, Both, an edited sentence, and going back to change an answer all work.
- Checked on the general resume and both targeted ones, in both Word files.
- Keyboard and screen-reader use of the question.
- At most one question per sentence, and none for a sentence with no learning words.

**Stop rule:** one build and one correction round. If a course still prints as work after the person said it was a course, stop and come back to the founder.

### Limits

- A course described with no learning word at all will not trigger the question.
- It adds a tap for some people.
- It relies on the person's answer, as the rest of the site does.
- It sits on the resume design in card 14, so it is built after that one.

### Questions for the reviewers

- **Codex:** is there any path where an unanswered sentence could still print as work?
- **Dot:** is the question clear for someone new to resumes? Is "At work" right for volunteer and military service?
- **Data:** is it right to leave older saved sentences out of the first version?
