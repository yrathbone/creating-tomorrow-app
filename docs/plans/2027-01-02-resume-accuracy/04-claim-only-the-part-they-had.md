# Claim only the part the person really had

> **Design for review. Nothing here is built, approved for build, merged or released.** Made-up data only. Card 14.4 on the team board. Tested against draft #738 at `0aeed1f`.

### In plain words

A resume may say "led", "managed", "trained" or "sold" only when one of the person's own job lines says so. If it is unclear, the site asks. It does not guess from a list of words.

### What I checked

36 made-up claims, run through draft 738's role check on its own. This was not a full resume build.

- **7 of 14 true claims were removed.** "Was in charge of six cashiers" did not allow "Supervised cashiers". "Ran the closing shift with four people" did not allow "Led a closing team".
- **7 of 20 false claims were allowed.** "Cleaned the sales floor" allowed "Sales experience". "Filed folders" allowed "Ran the filing department".
- 2 were unclear, such as "Filled in when the supervisor was out". Both were removed without asking.

I wrote these examples, and picked some wordings to be hard. They show the word lists fail both ways. They do not show how often it happens.

### A cause upstream of the checks

The AI writer's own instructions invite this. They say a job title "is itself proof" of its skills, and that a title with Sales, Account, Client, Relationship or Consultant supports stating them "plainly and confidently". An Account Clerk who posts invoices would count. **The same text is in the live version (ede4d72).** So the writer is told to claim it, and the checks then try to take it back out.

### How it would work

1. **Fix the instructions first.** A title shows the job they held. It does not prove what they did in it.
2. **The writer shows its source.** For each headline, summary sentence and skills label that claims a role, it names the saved job line it came from. This reuses the job labels designed in card 14.
3. **Plain code checks the source.** The line must exist, belong to that job, and not be about someone else, about studying, or about a "no".
4. **A real line is not proof of the claim.** A role claim prints without a question only when it keeps the saved line's own wording. Any other wording is treated as unproven, whether or not a word list noticed it. The person is asked, or their own words print. If the line says "ran the closing shift with four people" and the draft says "led a team", the person sees both:

   "You wrote: Ran the closing shift with four people. Is it right to say you led a team?"

   **Yes** · **No** · **Keep my words**
5. **No answer means their own words print.** A true strength is never silently dropped, and a bigger claim never prints without a yes.
6. **The word lists shrink to one job:** spotting claims worth checking. They choose which questions to ask first. They never decide that a claim is safe, and a claim they miss still falls back to the person's own words.

### Done when (made-up data)

- All 36 examples, plus at least 40 new ones written by Codex or Dot without seeing the lists.
- No role claim in new wording prints without a yes, even when it names a real saved line. "Ran the filing department" naming "Filed folders" must fail.
- Tests include made-up replies that name a real but wrong line.
- Every true claim prints in the person's own words, or is offered as a question.
- No more than three questions for one resume, so it does not become a quiz. Anything beyond that keeps the person's own words.
- All three ways of building a resume, both Word files, keyboard and screen reader.

**Stop rule:** one build and one correction round, then back to the founder.

### Limits

- The writer can name the wrong line. The code checks that the line is real, not that it means the same thing. That is why any new wording for a role goes to the person. The cost is plainer resumes when questions are skipped or the limit of three is reached.
- It depends on card 14's job labels, so it is built after that.
- How a real AI writer behaves is unknown. Testing that costs money and needs the founder's yes.

### One build, several cards

Cards 14, 14.2, 14.4 and 14.7 all need the same thing: "which saved line backs this sentence?" I suggest building that check once, in card 14, and each card then adds only its own rule. Otherwise we build it four times and they disagree.
