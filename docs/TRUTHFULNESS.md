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
   from the writer and returned as `answer_conflicts` for the candidate to clarify. The finished-resume notice names each held statement and
   the No it conflicts with (#720). Handling paperwork about a denied activity does not count (see "A printed job is a saved job").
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
  ("did you mean ..."), and listed in the saved truth review. Nothing true is deleted, and nothing in it is presented as verified. Since #720
  the build routes tie every job to a saved role first (below), so this applies only to direct callers that pass no saved roles.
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
- **The interface does not yet show `claims_struck` or `claim_review`** item by item to the candidate; they are returned by the API, saved with the resume as `truth_review`, and logged. (`answer_conflicts` are named in the notice since #720.)
- A **previously saved profile skill** that the candidate later denies for a specific job is overridden for that job's résumé only; it is not
  edited in the profile.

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

## A printed job is a saved job (#720, `career/saved_roles.py`)

Both build routes, general and job-targeted, tie every drafted job to one of the member's confirmed roles before the resume is saved.

- **Heading:** title, employer, location, and dates come from the saved record. A renamed title, a widened date, or an added city is replaced
  and listed in the notice, and a made-up title is also removed from the headline and summary. The same date written another way (04/21 for
  April 2021) is left as it is. A missing end date is never filled in, and the notice says so. A drafted title or employer stays as written
  only when it uses the saved words in the saved order: "Assistant Manager" is not "Assistant to the Manager", and an added "Inc." is removed.
  Which saved employer a drafted line is about is settled before dates are compared: a saved heading written out exactly, otherwise the words
  before the comma, otherwise the longest name ("Target Optical" is not "Target").
- **Jobs the member never saved** are left out and named. A saved job the writer renamed or merged is put back. The general resume prints every
  saved job.
- **Saved lines are not lost to a check:** when a role ends with fewer lines than were drafted for it, the member's own saved sentences that
  nothing left on the role draws on are put back. The internal "Skill:" label is evidence only and never prints.
- **Extra sections** the builders never ask for are folded into Education or Certifications when they match a saved record, and removed otherwise.
- **The general resume** gets the same bullet, verb, figure, and credential checks as the job-targeted one. It has no posting, so the
  posting-wording rules do not apply. The name check is not applied to it, because it would strip ordinary headlines.
- **Filed paperwork:** "Filed equipment inspection forms" is not treated as conducting inspections. The exception needs a plain handling verb
  (filed, sorted, scanned, routed, and the like) and no other mention of the activity. "Completed" or "managed" still counts as a conflict.
- **Limits:** a renamed job is tied to a saved role only when one role can be meant, and is left out otherwise. A posting title that is long or
  ends in a period is still not detected, so a job-targeted summary can repeat it (headline and skills are still screened). Matching compares
  words, not meaning.

## Skills are the member's own (#724)

Applies to the general and job-targeted builds and their Word files, after every other check. Where it differs from the Skills rules above, this one holds.

- **Skills lists only saved or approved items.** An item stays when it is a saved skill (same words; case, punctuation and plurals aside, but "C#"
  is not "C++") or a term the member chose to add for that resume. Words inside a sentence they approved are not a skill they chose: "I never
  handled cash" does not list Cash. A label the writer derived from their work, or copied from the posting, is left off and recorded in
  `truth_review.skills_not_saved`.
- **The posting's job title** is never added by the tool, also not as a term picked for one resume. A skill the member saved with the same words
  is theirs and stays.
- **Every saved skill is there,** however long its name. One the draft left out is added in the member's own wording. Not added: a name longer than
  eight words that reads as a sentence (it ends with a full stop, says I, me, my, we, they or them, or opens "Responsible for"), recorded in
  `truth_review.saved_skills_not_printed`; a skill tied to a role that still needs confirmation; and one a No answer rules out for that job.
- **Headline and group headings** name only what one line of the member's own says. An approved sentence with "not" or "never" vouches for
  neither. A heading of plain organising words ("Tools") needs no history.
- **A course is not work experience.** A subject word that only a degree or certification holds may not become a job duty, a summary claim of
  experience, or a one-word headline strength. The course itself still prints under Education or Certifications.
- **Limits:** only saved skills count, not the transferable skills of volunteer or military records (those records print their duties and
  achievements, not a skill list). A summary can still name
  a strength in other words (a bigger part in the work is checked separately, #732 below). Skill names are matched word for word, so a reworded label is
  left off and the saved wording is listed instead; headline and heading words are matched loosely, by their first five letters.
- **Also not covered:** an approved sentence that only mentions a course ("Completed a course in laminating.") still counts as evidence for the
  summary, job duties, headline and headings, because these compare words, not meaning. A long duty with no full stop and none of the words
  above is listed as the member saved it.

## A bigger part in the work than the member said (#732, `career/role_claims.py`)

Applies to the summary, headline, group headings and bullets on the general and job-targeted builds and their Word files. Plain code, no AI.

- **The member's own words** are job titles and descriptions, saved service, saved skills, confirmed facts, picked terms and interview answers.
  An employer's or school's name, a course, another person's job ("assisted the store manager", "told a supervisor", or a title such as
  "Assistant to the Head of Operations" or "Head Chef's Assistant") and what follows "not" or "never" back nothing. Work done during study
  ("Led a team during my degree program") still counts; only the words naming the course do not. A job title about sales leads, lead paint or
  Head Start is not a leading role.
- **Studying, being trained or watching is not doing it.** Read as the member's own words, these back no claim: what follows "how to", "ways to",
  "studied", "learned about", "read about", "in training to", "trained in" or "was taught to"; training or coaching they completed, attended or
  received ("Completed management training"); and what someone else did ("The manager led the team", "Saw how my supervisor managed it"). The member's own activity
  beside it still counts ("Studied business while leading the closing shift"), and their own sentence can still be printed as they wrote it.
- **A helper's or learner's title is not the position.** "Head Chef Assistant", "Team Lead Support" or "Trainee Manager" back no leading or
  managing claim, and the member's own title still prints. A title that puts the word the other way round does ("Assistant Team Lead", "Lead
  Medical Assistant", "Support Team Lead").
- **Saved skills named as nouns** back the same kind of claim: "Staff training" or "Classroom instruction" is training others, "Employee
  management" is managing people, "Art direction" is managing. Training they received or arranged is not training others, and in a job
  description "staff training" counts only where the words say they gave it ("Delivered staff training").
- **Kinds of claim** (closed word lists): leading or supervising; being a head; managing; teaching or training others; selling; negotiating;
  owning or founding; and broad reach ("global", "strategic"). The member's own words must make the same kind of claim. When the statement names
  something a job is about ("selling to banks"), that job must make it. "Led" or "Supervisor" also backs managing people, and the reverse.
  Managing a thing ("the stockroom") does not back managing people, also when the same line says they helped manage a team.
- **Positions:** "director" and a head of something need a title or their own words that name it. "Manager" needs that, or people they led or
  managed, or managing the very thing it names ("office manager" after "Managed the office").
- **Helping stays helping:** a past-tense action ("planned", "counted") that their words have only as helping ("Helped plan", "Assisted with
  inventory counts") is not kept. Aspirations ("passionate about leading") and self-management ("manages time well") are not claims.
- **What happens:** a summary sentence is put back to their one matching saved sentence or left out; a bullet is put back to their sentences for
  that job or left out; a headline phrase or group heading is left off. The existing notice lists each one. No new wording was added to it.
- **All three build paths** give the same answer. Without a wording plan the older name check (#621) leaves these claim words in the headline and
  summary to this check, which keeps what the history backs and names what it leaves out.
- **Limits:** only the listed words are checked. "Ran the desk", "drove results", "expert in" and "knows how banks buy software" are not. Words
  are compared, not meaning, so some wording is still read wrong either way: "Will lead a team", "Delivered management training",
  "Apprentice to Head Gardener" and "Assistant, Head of Operations" still count as leading or managing, and "Supported the front desk as shift
  lead" or "Took over as lead" may not. A job title backs a sales claim
  only when it says sales, account executive or business development.

## Military and volunteer service (#730)

Applies to the general and job-targeted builds and their Word files.

- **Own headings, saved words.** Every saved military and volunteer record prints under MILITARY SERVICE or VOLUNTEER SERVICE with its saved
  organization, role, dates, duties and achievements. Plain code builds these lines after the other checks; the writer never sees or writes
  them, and a section it drafts itself is dropped. A missing date is left missing. A qualification the member answered No to is still struck.
- **Not listed as a job.** A saved job that is the same work as a saved record (same organization and role, no year that disagrees) prints
  only under that heading, with anything extra saved on the job. A job whose own title says it was voluntary ("Food Bank Volunteer",
  "Volunteer Tutor", "(unpaid)") prints under VOLUNTEER SERVICE. "Volunteer Coordinator" and other paid work about volunteers stays a job.
- **The member chooses.** Both boxes on the build forms start ticked. Unticking one leaves that kind off: no section, and the matching jobs
  are not given to the writer, so the summary is not written from them either. A saved skill tied to one is still listed. The choice applies
  to that build.
- **Limits:** voluntary work saved as a job that neither says so in its title nor has a volunteer record still prints as a job (getting it into
  the right place on import is separate work). The summary and headline are written without the service records. A record with only a start
  date prints that date alone.
