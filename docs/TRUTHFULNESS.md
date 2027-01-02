# Truthful, transferable and keyword-aware résumés (Finding 2)

Principle: **Discover the value. Preserve the truth. Communicate the potential.** None of the three may be traded for another.
A job posting is a source of *relevance*, never of *facts about the candidate*.

## The four evidence categories and what the code does with them

| Category | Example | What the system does |
|---|---|---|
| **A. Confirmed experience** | "Handled cash payments." | Kept; wording may be polished, the facts may not change. |
| **B. Confirmed transferable experience** | Cashier → bank teller: cash handling, customer service, transaction accuracy | Planner support `transferable` (needs a stated real activity). The writer shows the real activity in the candidate's own words and may name the underlying skill. The posting's specialised wording is never claimed. |
| **C. Potential, needs clarification** | A cashier "probably" balanced the register | Not claimed. The gap interview is told to ask one short targeted question ("Did you count or reconcile your cash register at the end of your shifts?"). A skipped or unanswered question is never evidence. |
| **D. Unsupported or explicitly denied** | Said **No** to video editing | Support `none`. Never appears as a qualification; stays visible to the candidate as a gap ("not in your profile"). |

"Related" means the **same** activity in other words, never a similar or lesser one. A lesson video is not an e-learning module,
screen recording is not video editing, mentoring a colleague is not working with subject matter experts.

## Where each rule is enforced

1. **Negative answers reach the planner and the writer.** `routes.job_build_resume` → `denials_from_history(qa_history)` →
   `build_checked_resume(..., denials)` → `plan_terms` (listed in the prompt) and `build_tailored_resume` (listed in the writer's request).
   Only an explicit `no` on a yes/no question is a denial; `skip`, blank and free-text answers are not.
2. **Scope-aware code guard** (`resume_quality.denied_by`). A multi-word posting term is forced to `none` only when every distinctive
   word of it sits inside the *gap the question was about* (its category, e.g. "Video editing"). A contrast such as "(beyond simple screen
   recording)" is not part of the denial. One-word terms are never decided by the guard. Adjacent, genuinely evidenced activity is not removed.
3. **Conflicts are flagged, not overridden.** A confirmed fact that repeats a denied question (3+ distinctive words in common) is held back
   from the writer and returned as `answer_conflicts` for the candidate to clarify.
4. **Writer instructions** (`job_match.BUILD_RESUME_SYSTEM_PROMPT`): accuracy over exact keyword insertion; keep the candidate's own wording;
   never rename a duty to match a posting; never upgrade a basic activity into a specialised one; use transferable activity honestly;
   do not mechanically insert every keyword.
5. **Whole-résumé validation** (plain code, no AI):
   - `find_claim_issues`: a posting term the evidence does not establish (or the candidate denied) appearing in the summary, headline or a bullet
     is flagged and handed to the existing single edit pass, which is told to keep what the evidence *does* say instead of substituting another claim.
   - `sanitize_skills`: a skill is removed only if it matches an unsupported (`none`) posting term, or shares **no** distinctive word with the
     candidate's own evidence (so it cannot be traced to anything they said). Supported, transferable and traceable skills stay.
   - Whatever the checks could not fix is returned as `claim_review` and `skills_removed`, and logged (`[career.truth]`); nothing is hidden.

## Last-resort strike and saved review (added after the PR #33 review)

- `term_pipeline.strike_unsupported_claims` runs after the edit pass. Any **sentence** that still states an unsupported or denied posting
  term is removed by plain code (a bullet with nothing left is dropped; a headline phrase is dropped; nothing is substituted), so a
  flagged claim of that kind cannot reach the saved or downloaded resume even when the edit pass is unavailable or incomplete.
  What was struck is returned as `claims_struck` and logged (`[career.truth] sentences_struck=N`).
- The findings are saved with the resume as `resume_data.truth_review` (`answer_conflicts`, `skills_removed`, `claims_struck`, `claim_review`)
  and are returned by `POST /api/career/job-build-resume` and `GET /api/career/resume-versions`. The Word file ignores them.
- Cost: a sentence is struck whole, so a supported fact that shares a sentence with an unsupported claim is lost with it (for example
  "mentored two student teachers as a subject matter resource" loses the true mentoring). The edit pass is tried first precisely to avoid this.
- **Invented figures are struck too** (added after the second PR #33 review): a sentence containing a number, amount or percentage that is not in
  the candidate's profile or confirmed facts is removed, with the reason `figure not in the candidate's evidence` in `claims_struck`. A number
  the evidence spells out ("five sections") also supplies its digit form, so "5 sections" is not mistaken for an invented figure. A true fact in
  the same sentence as the invented figure goes with it.
- Invented **names** (tools, employers) are still only flagged by this strike step, but the provenance check below now puts a bullet that adds
  them back to the candidate's own words, so they no longer reach the resume as written.
- Paraphrases are caught when a sentence uses most of an unsupported term's distinctive words (at least two, and two thirds) and at least one
  of them is not in the candidate's own evidence ("Managed customer bank accounts" for "bank account servicing"; "subject matter resource" for
  "subject matter experts"). A sentence made only of the candidate's own words is never struck by this rule.
- Closed by the provenance check below: a paraphrase that shares too few words with the planned term ("Polished each lesson recording") and
  an invented **duty** that is not a posting term and not a denied topic. A bullet with two or more new content words, or any word borrowed
  from another role or the posting, is put back to the candidate's own sentences for that role or held out; it is never kept as written.

## Provenance: where each statement came from (`career/provenance.py`)

- **The rule:** a substantive claim may appear only if the candidate's own history states it, and a bullet only in the role where it was stated.
- **Bullets** are compared with the saved entry of the same role. A harmless paraphrase (at most one new word, nothing borrowed or from the
  posting) is kept and listed as "kept, not verified". Anything else is a new factual assertion and is put back to all of the candidate's own
  sentences it draws on, or held out. A duplicate of a line already there is dropped.
- **Unmatched roles:** a resume role that cannot be matched to a saved role (title and employer) is kept, named in the notice as not checked
  ("did you mean ..."), and listed in the saved truth review. Nothing true is deleted, and nothing in it is presented as verified.
- **Summary:** a sentence that places the candidate in the posting's role name, or states a requirement the plan marks "none", is left out.
  A sentence that states a TRANSFERABLE plan phrase (for example "customer service" when the history only says "assisted customers") is checked with
  the same evidence decision as a Skills label: the phrase must be stated in the saved history or a confirmed fact. If it is not, the sentence is put
  back to the candidate's ONE matching saved sentence (their words, never reworded; the phrase's own words cannot create the match, exactly one saved
  sentence must qualify, and it must cover every other word the history contains) or, when that is not safe, held with the confirmed-fact path.
  The notice says what changed once per sentence. Descriptive, paraphrased and trait-only summaries are not touched. Limit: only exact plan phrases
  are caught, not a synonym ("customer care"), and words in sentences that do not state a plan phrase are not compared.
- **Skills:** a "none" term, posting wording the history never states, or a transferable term whose words are each in the history but never
  together ("Scheduling Calls") is removed unless the plan backs it. The recombination rule alone leaves a transferable label that has a
  word the history never uses ("Customer Service" for "assisted customers") in place, but **the posting-wording rule removes it when the
  posting names that label and no confirmed fact supports it**: "Customer Service" does not appear in Skills on the strength of "assisted
  customers" alone. The candidate's real experience stays on the resume as their own bullet ("Assisted customers.") and stays in the report
  as transferable experience with its evidence; a confirmed fact that states it puts the skill back. Relaxing this needs a separate review.
- **Headline and Skills group labels:** the same decision as for a Skills item is applied to each headline phrase (between the bars) and to each
  group label; a phrase or label joining several ideas ("A & B") keeps its supported parts. An unsupported phrase or label is left out and
  reported in the notice (once per distinct label, with every place it was left out); an unsupported group label never removes the supported
  skills under it (the line prints without the label); an empty headline is accepted. A confirmed fact that states the label keeps it eligible.
  **Organising headings:** a Skills group label part that is only a generic category word is kept even when the posting uses the word and the
  history does not ("Tools", "Operations & Tools", "Team", "Platforms & Systems"). It must pass four guards: (1) every content word is on the closed
  allowlist (tools, operations, team, platforms, systems, technical, technology, applications, software, core, key, additional, other, general,
  environments; nothing is added automatically and an unknown word never qualifies); (2) it does not equal, contain or sit inside any plan term at
  any support level; (3) a label of two or more words does not appear as a phrase in the posting text (so an untracked "Technical Support" is still
  checked); (4) it is not made only of the posting's job-title words. Matching is on whole words with capitalisation and punctuation normalised.
  Anything else, such as "Customer Service" or "Customer Success", keeps the full evidence decision. This exception applies to Skills group labels
  only, never to headline phrases, summaries, skill items or bullets.
  The summary is not filtered by this label rule; it has its own phrase rule (see "Summary" above).
- **Limits:** a paraphrase with at most one new word is kept (not verified); a single new fact worded with only words from the candidate's own
  history is not seen; the checks compare words, not meaning.

## Known limits (be honest about these)

- **Prose is checked only against planned posting terms and denials.** A fabricated duty that is *not* a posting term and not a denied
  topic (for example an invented achievement in a bullet) is **not** caught by code; it relies on the writer prompt and the existing
  number/name checks. This is a false-negative risk.
- **The guard cannot see synonyms.** A denial whose gap name shares no words with the posting term (for example a "No" to "working with a
  non-teaching expert" versus the posting term "subject matter experts") is only honoured if the planner marks that term `none`, which it is
  told to do. The tests assume a compliant planner; a non-compliant model could still support such a term.
- **Over-removal risk (false positives).** A multi-word term wholly inside a denied gap is removed even if the candidate has a nearby
  genuine activity (for example "video production" after a No to "video editing"). A skill with zero shared words is removed even if it is a
  legitimate derived label. The candidate can restore a term by confirming it.
- **Word matching is simple** (five-letter stems). Rare spelling variants can be missed in either direction.
- **The checks cannot prove a live model's wording.** The automated tests replace the AI with fixed answers and verify the code around it.
  Only a live rerun shows what the model writes under the new instructions.
- **The interface does not yet show `answer_conflicts`, `claims_struck` or `claim_review`** to the candidate; they are returned by the API, saved with the resume as `truth_review`, and logged.
- A **previously saved profile skill** that the candidate later denies for a specific job is overridden for that job's résumé only; it is not
  edited in the profile.

## Job Fit: what a grade rests on (#734, `career/requirement_inventory.py`)

The comparison's requirement lists are the writer's proposal. Plain code checks them before a grade is shown, with no AI.

- **Every requirement, once.** Lines under a "Requirements" or "Preferred" heading, and what follows "requires", "must have", "prefers" and the
  like, must each be named by a row. The posting's own word settles required or preferred. A repeated row counts once, and "X or Y" is one
  requirement that either side meets. Experience and a certificate or degree in the same subject are two requirements, and so are two figures or
  levels of one thing ("2 years" and "5 years", "Class A" and "Class B"). In "X or Y certification" each side needs the certificate. An omitted
  requirement, an invented one, or one listed with two results means **no grade**: the page says it is not graded.
- **Evidence.** A met or partial row needs words from the member's own profile, judged inside the sentence they come from ("used Python" out of
  "Never used Python." shows nothing). A job title alone (unless the requirement is the role itself),
  a course or degree (unless one is asked for), observing, a denial or an expired credential shows nothing. A denial reaches every item listed
  after it ("never used Python, Java and SQL"), also where the scorer reads a confirmed fact. Helping shows part. A certificate or licence that
  is asked for needs a line that names one, or a line under education or certifications: doing the work, or still working towards it, is not
  holding it.
- **Interview answers.** A drafted fact counts, and is offered for printing, only when it names the questions it came from, none was answered
  "no" or skipped, and the member's own words say it: its verb (or an equivalent), figures and days must be theirs, and every other word but
  joining words ("the", "into") and "about" must be theirs or in a question they said yes to. The question supplies the verb only where the answer just adds
  detail ("every Friday"). Where they said they helped, it earns part, until they reword it themselves.
- **One result.** The grade, match level and gap list come from the checked lists. The writer's sentence is kept only when it agrees with them.
- **Limits:** a posting written as plain prose has no requirement line to check, and whether a real quote shows a requirement in other words is
  the writer's judgement. A figure asked for is not compared with how much the member has: "2 years" can still meet "5 years", as it could
  before this check. A job title that only implies a licence ("worked as an EMT") is not a line that names one. In the interview, equivalent
  wording counts only for a short list of word pairs, so a fair rewording is dropped. The three new member-facing strings are not approved
  wording yet.

## Fixes from the live Daniel Reyes rerun (2026-11-03)
The first live run on the deployed code (saved resume version 31) kept every denied claim out and kept the genuine collaboration with fellow
teachers, but four of OUR checks misfired. Each is fixed and has regression tests built from the live facts, answers and writer output
(`backend/tests/test_finding2_live_fixes.py`).
1. **Conflicts compare against the denied subject, not the whole question** (`resume_quality.find_conflicts`). A true fact about assessments tracked in
   Google Sheets was reported as conflicting with a No about "other software to build digital learning content" (shared words: "based", "google",
   "learn"). A fact now conflicts only when it shares two distinctive words with the denial's named gap (one when the gap has one word); without a gap
   name the whole question is used and three words are needed, as before.
2. **K-12 is not a figure** (`resume_quality._numbers`). "K-12", "K12" and "pre-K-12" are school ranges; reading the "12" as an invented number
   struck a true headline phrase and a summary sentence. A bare "12" is still a number.
3. **Never state the target is now enforced in code** (`term_pipeline.posting_title`). The posting's own job title (its short first line) is never
   a supported term, and a sentence that says the candidate IS that title is struck unless the evidence literally says so. The live writer had
   called Daniel an "Instructional Designer" (the false K-12 strike had been hiding this). "Instructional design" as a skill is untouched.
4. **A long gap label no longer denies a general skill** (`resume_quality.denied_by`). The live gap was labelled "ADDIE or SAM instructional design
   models", which made the guard deny the general skill "instructional design". A term must now also make up at least half of the label's distinctive
   words. The things actually denied (video editing, corporate training, subject matter experts) are still denied.
Known limits that remain: the interview can still paraphrase the candidate's verbs upward ("recorded" became "produced", which supported the skill
"Video Production"); that is a wording fix in the interview prompt and is not changed here. Other number-like terms (401(k), 24/7, 3D) are not exempted.

## Label, verb and notice safeguards (2026-11-03)
- **Interview category labels are not evidence.** The text the planner, the writer and the checks read now holds only what the candidate confirmed (`facts_text_for`, `build_tailored_resume`). A label such as "Video Production" can no longer make a "video production" claim look supported.
- **The candidate's verbs keep their strength.** The interview-fact prompt (`elevate.py`) and both writer prompts say "recorded" stays "recorded", "assisted" never becomes "managed". `resume_quality.verb_upgrades` reports a strong verb (produced, managed, led, directed, oversaw, owned, spearheaded) that the evidence never uses next to a weaker one it does (recorded, assisted, helped, supported). It is reported in `truth_review.verb_review`, never rewritten. The interview step can itself upgrade a verb (live Daniel fact: "Produced 60 short instructional videos" from "recorded"); `fact_verb_review` compares each confirmed fact with the profile the candidate wrote and reports it, never rewrites it. Whether the new prompt wording stops the upgrade at the source can only be shown by a separately approved live run.
- **Candidate notice.** `term_pipeline.truth_notice` returns "We left out N statements we couldn't verify. Review your experience to make sure nothing important is missing." N is every distinct sentence struck plus every skill removed that no struck sentence also names, so one claim is counted once (the same sentence struck in two places is one; a skill and the sentence naming it are one). Skills dropped only as duplicates, sentence-like entries or context wording are tidying and are not counted. Transferable, related and literal skills are neither removed nor counted. It is saved in `truth_review.truth_notice` and shown on the finished-resume screen.

## Restore or hold an upgraded verb (2026-11-03, PR #42 final safeguard)
Principle: discover first, verify second, communicate third. A verb stronger than the candidate's own is never presented as verified, and the accomplishment behind it is not thrown away.
- **Evidence for verbs** is only the candidate's own words: the profile they wrote and what they typed in the interview (detail answers). A confirmed fact whose verb is already stronger than those words is not evidence for the stronger verb. Yes/no answers, skips and the tool's own questions say nothing about wording.
- **Restore** (`resume_quality.resolve_verb_upgrades`): when the candidate's own sentences unambiguously cover the line (the weaker verb, every number of the line and at least two other words), the line goes back to their meaning. "Produced" to "recorded" changes only that one word (the only pair that reads the same). Otherwise, when exactly one short sentence of theirs fits, the line becomes their sentence. It is recorded in `truth_review.verbs_restored` (before, after, basis).
- **Hold**: when no single sentence fits (none, two different ones, a figure they never gave, or a sentence too long to substitute safely), the line is removed from the resume and the Word file and recorded word for word in `truth_review.lines_held`. Other sentences of the same bullet stay.
- **Stronger wording the candidate's evidence supports is never touched** (including a verb they typed in an interview answer).
- **The candidate is told**: the finished-resume screen lists held lines word for word ("We held N lines out of your résumé until you confirm them ... not in your Word file yet"). They are counted apart from the left-out statements and once each.
- Limits: there is no confirm button yet (the candidate clarifies and rebuilds); sentence replacement can lose detail from the original line (the figure, tool or place); the check covers only a short list of strong verbs; whether the prompt wording stops upgrades at the source needs a separately approved live run.
