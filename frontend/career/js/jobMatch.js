// Career-Profile-driven job comparison: paste a job -> compare against the
// whole Career Profile -> gap interview (mirrors resumeReview.js's
// question-batch pattern, itself mirroring elevate.js) -> build a tailored
// resume from real profile evidence -> download via the existing
// /api/generate endpoint (unchanged). Relies on authedFetch()/escapeHtml()/
// makeTextField() from login.js/resumeReview.js and
// startProcessingState()/stopProcessingState() from loading.js, all loaded
// before this file.

const jobState = {
  jobDescription: "",
  categories: [],
  history: [],
  roundNumber: 1,
  discoveredFacts: [],
  matchReport: null,
  tailoredResumeData: null,
  scanHistoryId: null,
  jobFit: null,
  jobTitle: "",
  resumeVersionId: null,
  opportunityId: null,
};
let currentJobQuestions = [];
let jobFitBaseline = null; // the fit from the comparison itself, before any answers
let jobFitSeq = 0; // bumped by every edit, removal, or job switch; replies to older requests are ignored
let jobTargetGen = 0; // bumped whenever the job on screen changes; a discovery reply made under an earlier generation is dropped (#525)
// (#614) A targeted build or download is bound to the account, the comparison and the posting it started for. Every await is checked against
// that snapshot before anything is shown, focused, saved or marked. A new comparison, a lock, or a job change makes the snapshot stale.
let jobCompareSerial = 0; // bumped by every comparison sent from this page
let jobDraftGen = 0; // (#632) bumped when the member starts a new draft (Add a job) or cancels one; a build for the draft being left is not shown under the next
let jobDownloadTicket = 0; // the newest targeted download on this page; only it may re-enable the download button
// (#615) Moves on whenever the saved resume version, the result content, or the job on screen changes. A download keeps the value it started under.
let jobResultGen = 0;
const JOB_SIGN_IN_MESSAGE = "Your sign-in could not be confirmed, so nothing was sent. Sign in again, then build your resume.";
const JOB_DOWNLOAD_SIGN_IN_MESSAGE = "Your sign-in could not be confirmed, so nothing was downloaded. Sign in again, then download your resume.";
const JOB_MAX_ROUNDS = 4;

const jobTargetEmpty = document.getElementById("job-target-empty");
const jobInputState = document.getElementById("job-input-state");
const jobLoadingState = document.getElementById("job-loading-state");
const jobMatchState = document.getElementById("job-match-state");
const jobQuestionsState = document.getElementById("job-questions-state");
const jobBuildFormState = document.getElementById("job-build-form-state");
const jobKeywordsState = document.getElementById("job-keywords-state");
const jobBuildLoadingState = document.getElementById("job-build-loading-state");
const jobBuildDoneState = document.getElementById("job-build-done-state");
// (#656) Approved passive notice for an automatically kept draft. Shown only after a confirmed build (see the success path below).
const jobDraftNotice = document.getElementById("job-draft-notice");

// Speak-your-answer controllers for the targeted-job question cards (js/voiceAnswer.js). Same rules as the resume questions: opt-in,
// on-device only, transcript into the typed box, explicit Continue. Gated by the same module flag; off in the committed source.
const jobVoiceCards = (typeof window !== "undefined" && window.VoiceAnswer)
  ? window.VoiceAnswer.createVoiceRegistry()
  : { add: (controller) => controller, cancelAll: () => {}, disposeAll: () => {} };
function cancelJobVoiceInput(opts) { jobVoiceCards.cancelAll(opts); }
// (#571) A locked page stops listening quietly, with no transcript and no status change. Leaving the page stops listening too.
// The guard only matters for script sandboxes that load this file without a window event target; browsers always have one.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("ct:page-locked", () => cancelJobVoiceInput({ quiet: true }));
  window.addEventListener("pagehide", () => cancelJobVoiceInput());
}
// (#36) The job card, or any element around it, being hidden stops listening at once, whichever control hid it. Only a hidden card cancels.
(function stopSpeechWhenJobCardHidden() {
  const card = typeof document !== "undefined" ? document.getElementById("job-card") : null;
  if (!card || typeof MutationObserver !== "function" || typeof window === "undefined" || !window.VoiceAnswer) return;
  const observer = new MutationObserver(() => {
    if (!window.VoiceAnswer.isShown(card)) cancelJobVoiceInput({ quiet: true });
  });
  for (let n = card; n && n.nodeType === 1; n = n.parentElement) {
    observer.observe(n, { attributes: true, attributeFilter: ["hidden"] });
  }
})();

// Keyboard focus and announcements (Phase 02 batch 2.6B), the same pattern as generalResume.js. A button that is pressed and then
// hidden would leave focus on the page body, so focus stays inside this card, and a persistent polite status region says what happened.
const jobStatus = document.getElementById("job-status");
const jobHeading = document.getElementById("job-card-heading");
const JOB_BUILD_FORM_MESSAGE = "Add your name and contact line, then build your resume.";

function focusJob(el) {
  if (el && typeof el.focus === "function") el.focus({ preventScroll: true });
}

function announceJob(text) {
  if (jobStatus) jobStatus.textContent = text;
}

// True only when the button was pressed from the keyboard (it shows a keyboard focus ring, :focus-visible). A mouse or touch tap, or a
// script's click, must not move focus into a field (a phone would pop up its on-screen keyboard).
function jobKeyboardPress(event) {
  const button = event && event.currentTarget;
  return !!(button && typeof button.matches === "function" && button.matches(":focus-visible"));
}

// A slow step starts: empty the status (so the next message is announced again) and park focus on the progress card.
function jobStepStarted(panel) {
  announceJob("");
  focusJob(panel);
}

// A step finished: say so once, and put focus on the card heading.
function jobStepDone(message) {
  announceJob(message);
  focusJob(jobHeading);
}

// Whatever is typed here prints at the top of the resume exactly as written
// (a version label like "Yovana Rathbone 3" or a missing email both hurt a
// resume), so ask once before building. Also used by generalResume.js.
function confirmHeaderDetails(name, contact) {
  const problems = [];
  if (/\d/.test(name)) problems.push('Your name contains a number ("' + name + '") and it will print on the resume exactly like that.');
  if (!contact.includes("@")) problems.push("Your contact line has no email address. Recruiters and applicant tracking systems look for one.");
  if (problems.length === 0) return true;
  return window.confirm(problems.join("\n\n") + "\n\nBuild the resume anyway?\n(Cancel to go back and fix it.)");
}

// (#631, N11, N12) A comparison still out is retired when the member closes the Discover card, starts a new draft, or cancels the draft. Its reply,
// error, progress and focus are dropped (stillOnScreen in the submit handler), so a late answer never appears under a newer draft. A comparison
// sent from the new draft is a different request and is not affected.
// (#632) Only the comparison still out is retired. The shared serial is not moved: a build or download started for an earlier comparison keeps
// its own guard, so closing the card does not discard its result. With nothing out, nothing changes.
function retireJobComparison() {
  if (!jobCompareInFlight) return;
  jobCompareInFlight = null;
  stopProcessingState(jobLoadingState);
}

// The job on screen is changing: a saved job is opened, reopened, or reset (#525). A discovery reply still out for the job being left is
// dropped (see submitJobAnswers), and that job's progress card stops, so it cannot keep rotating messages under the next job.
// (#614) A build or download still out for the job being left is retired the same way: its progress card stops, and the download button is free.
function retireJobTarget() {
  jobTargetGen += 1;
  jobCompareInFlight = null; // (#618) a comparison still out for the job being left no longer blocks the same posting
  jobResultGen += 1; // (#615) a download made for the job being left is not saved, marked, or messaged
  cancelJobVoiceInput();
  stopProcessingState(jobLoadingState);
  stopProcessingState(jobBuildLoadingState);
  jobDownloadTicket += 1;
  const downloadButton = document.getElementById("job-download-btn");
  if (downloadButton) downloadButton.disabled = false;
}

// (#615) The saved resume version, the result content (a build, or a suggestion added or undone on the same version), or the selected template
// has changed. A download still out was made for the earlier state, so its file, error, browser handoff, and confirmation are retired, and the
// download button is free for the current state. Both counters only move forward, so an earlier state that comes back (A, B, A) cannot revive
// a request started before it.
function jobResultChanged() {
  jobResultGen += 1;
  jobDownloadTicket += 1;
  const downloadButton = document.getElementById("job-download-btn");
  if (downloadButton) downloadButton.disabled = false;
}

// (#614) What a targeted build or download was started for: the verified account, the job generation, the comparison, the draft and the posting.
function jobRequestSnapshot(owner) {
  return { owner, gen: jobTargetGen, serial: jobCompareSerial, draft: jobDraftGen, scanId: jobState.scanHistoryId, description: jobState.jobDescription };
}

// Current only while the same verified account still has that same job on screen. A null account (locked or unverified) is never current.
// A lock bumps the job generation, so a same-owner sign-in afterward does not bring back a reply that was started before the lock.
// (#632) A build for the draft the member left (Add a job, or Cancel) is not current under the next draft; closing the card does not change the draft.
function jobRequestIsCurrent(snap) {
  return !!snap && snap.owner !== null && snap.owner === currentPageAccount() && snap.gen === jobTargetGen && snap.serial === jobCompareSerial
    && snap.draft === jobDraftGen
    && snap.scanId === jobState.scanHistoryId && snap.description === jobState.jobDescription;
}

// (#625) A save that finished after the job on screen changed still happened, for the account that made it. Its list is refreshed only while
// that same account is signed in. Nothing is shown on the current job, and a refused read changes nothing here.
async function refreshForStaleSave(snap, refresh) {
  if (!snap || snap.owner === null || snap.owner !== currentPageAccount() || typeof refresh !== "function") return;
  try {
    await refresh();
  } catch (err) {
    // A refused or failed read leaves the list as it was. Nothing on the current job depends on it.
  }
}

// (#614) A lock or sign-out ends a targeted build in progress and any download still out. The build card returns to its form, because
// the reply to it will not be shown.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("ct:page-locked", () => {
    if (!jobBuildLoadingState.hidden) {
      jobBuildLoadingState.hidden = true;
      jobBuildFormState.hidden = false;
    }
    for (const id of ["job-include-military", "job-include-volunteer"]) { // (#730) the next account starts with both ticked
      const box = document.getElementById(id);
      if (box) box.checked = true;
    }
    retireJobTarget();
  });
}

function hideAllJobStates() {
  cancelJobVoiceInput(); // a hidden question card must not keep listening
  jobTargetEmpty.hidden = true;
  jobInputState.hidden = true;
  jobLoadingState.hidden = true;
  jobMatchState.hidden = true;
  jobQuestionsState.hidden = true;
  jobBuildFormState.hidden = true;
  jobKeywordsState.hidden = true;
  jobBuildLoadingState.hidden = true;
  jobBuildDoneState.hidden = true;
}

document.getElementById("job-target-add-btn").addEventListener("click", (event) => {
  const fromKeyboard = jobKeyboardPress(event); // read first: once the button is hidden the browser no longer says it had a keyboard focus ring
  retireJobComparison(); // (#631, N11) a comparison still out for the draft being left is not shown under this new draft
  jobDraftGen += 1; // (#632) a build still out for the draft being left is not shown under this new one (its save still happens, as #625 keeps it)
  clearOpportunityContext(); // a plain "Add a job" is not linked to any saved link
  hideAllJobStates();
  jobInputState.hidden = false;
  if (fromKeyboard) focusJob(document.getElementById("job-description-input"));
});

document.getElementById("job-cancel-btn").addEventListener("click", () => {
  retireJobComparison(); // (#631, N11) a comparison still out is not shown on the empty tile after the draft is cancelled
  jobDraftGen += 1; // (#632) a build still out for the cancelled draft is not shown on the empty tile
  hideAllJobStates();
  jobTargetEmpty.hidden = false;
  focusJob(document.getElementById("job-target-add-btn"));
});

// (#617, #618) The comparison still out for this page: its posting text, verified account, and job generation. A second submit sends nothing
// new only while all three still match the page. A job change or a lock retires it (retireJobTarget), so the same posting can be sent again.
let jobCompareInFlight = null;
const JOB_COMPARE_UNFINISHED = "We couldn’t finish comparing this job. Please try again.";
// (#618) An outcome the page cannot confirm: the server may have saved or processed the request. The member is told to check, and nothing is
// resent. The build wording is the founder-approved text. The comparison wording is the same pattern for a saved comparison, and is awaiting
// the founder's confirmation of its exact words.
const JOB_COMPARE_UNCERTAIN = "We couldn’t confirm whether this job comparison was saved. Check your saved results before trying again.";
function uncertainOutcome(message) {
  const err = new Error(message);
  err.uncertain = true;
  return err;
}
// A request whose reply never arrives may still have been processed. Its failure is an uncertain outcome, not a refusal. A reply that does
// arrive is judged by its status and body below.
function uncertainIfNoReply(request, message) {
  return Promise.resolve(request).catch(() => { throw uncertainOutcome(message); });
}
// (#619) A 4xx reply is a refusal the server gave before any write: bad input, not signed in, not found, or rate limited. A 408 timeout and every
// 5xx may have happened after a save, so they are uncertain outcomes, never a known failure.
function isPreWriteRefusal(status) {
  return status >= 400 && status < 500 && status !== 408;
}
// (#619) Shown when a request is not sent because no verified account is on the page. Nothing is sent and no state changes.
const JOB_SEND_SIGN_IN_MESSAGE = "Your sign-in could not be confirmed, so nothing was sent. Sign in again, then try again.";

// (#617, #618) A finished comparison has a saved scan identity (a positive integer the server assigns) and a report the page can show: a match
// level (text; the schema's Low, Average, High is advisory, and the server does not enforce it), a rationale, and the lists the page reads,
// each of the documented type (backend/career/job_match.py). The server checks only the top-level keys of a comparison, so the page checks the
// fields it reads. A sparse but valid report (empty lists) is Ready. A missing requirements_met list is allowed: the server computes no Job Fit
// without it, and still saves the comparison.
function isFinishedComparison(data) {
  if (data === null || typeof data !== "object" || Array.isArray(data)) return false;
  const report = data.match_report;
  if (report === null || typeof report !== "object" || Array.isArray(report)) return false;
  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const isTextList = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");
  const isObjectList = (v) => v === undefined || (Array.isArray(v) && v.every(isObject));
  const rationale = report.match_rationale;
  const level = report.match_level;
  // (#653) The first question batch is part of a finished comparison only when every question ID is usable (see jobBatchProblem).
  return Number.isInteger(data.scan_history_id) && data.scan_history_id > 0
    && typeof level === "string" && level.trim() !== ""
    && typeof rationale === "string" && rationale.trim() !== ""
    && isTextList(report.strengths)
    && isObjectList(report.required_qualification_gaps)
    && isObjectList(report.requirements_met)
    && jobBatchProblem(data.questions, []) === null;
}

document.getElementById("job-compare-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errorEl = document.getElementById("job-compare-error");
  errorEl.hidden = true;

  const jobDescription = document.getElementById("job-description-input").value.trim();
  if (!jobDescription) return;
  if (currentPageAccount() === null) { // (#619) nothing is sent without a verified account; no state changes
    errorEl.textContent = JOB_SEND_SIGN_IN_MESSAGE;
    errorEl.hidden = false;
    return;
  }
  const pending = jobCompareInFlight;
  if (pending && pending.text === jobDescription && pending.owner === currentPageAccount() && pending.gen === jobTargetGen) return; // (#617, #618) the same posting is already being compared for this account and job: no second request
  jobCompareSerial += 1; // (#614) a build or download for the comparison before this one is not applied to this one
  const serial = jobCompareSerial; // (#617) a later submit in this same context retires this comparison's reply, error and focus
  stopProcessingState(jobBuildLoadingState);
  jobState.jobDescription = jobDescription;

  hideAllJobStates();
  jobLoadingState.hidden = false;
  jobStepStarted(jobLoadingState);
  startProcessingState(jobLoadingState, [
    "Reading the job posting...",
    "Comparing it to your Career Profile...",
    "Identifying what’s worth exploring...",
  ]);

  // The reply belongs to the job and the account on screen when the request was sent (#526; the same rule #525 gave job discovery). If the
  // member has opened another saved job, opened this one again, reset the job, or changed account while the request was out, the reply
  // is dropped without a change: no match, error, progress, focus or state write reaches what is shown now.
  const generation = jobTargetGen;
  const account = currentPageAccount();
  const flight = { text: jobDescription, owner: account, gen: generation }; // (#618) this request's own guard, compared by identity below
  jobCompareInFlight = flight;
  // (#632) Still current only while this request is the one still out: a retirement (Close, new draft, cancel) clears it without moving the serial.
  const stillOnScreen = () => serial === jobCompareSerial && jobCompareInFlight === flight && generation === jobTargetGen && account === currentPageAccount();

  try {
    const res = await uncertainIfNoReply(authedFetch("/api/career/job-compare", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(jobState.opportunityId ? { job_description: jobDescription, opportunity_id: jobState.opportunityId } : { job_description: jobDescription }),
    }), JOB_COMPARE_UNCERTAIN);
    if (!stillOnScreen()) return;
    if (!res.ok) {
      if (!isPreWriteRefusal(res.status)) throw uncertainOutcome(JOB_COMPARE_UNCERTAIN); // (#619) a 5xx or 408 may have saved
      const err = await res.json().catch(() => ({}));
      if (!stillOnScreen()) return;
      throw new Error(formatErrorDetail(err.detail, JOB_COMPARE_UNFINISHED)); // (#618, #619) a refusal before any write: nothing was saved
    }
    const data = await res.json().catch(() => null); // (#617) an unreadable body is not a comparison
    if (!stillOnScreen()) return;
    // (#617, #618) Ready only for a finished comparison: HTTP 200 with a saved scan identity and a report the page can show. Any other 2xx
    // reply may still have saved a comparison, so it is an uncertain outcome, not a failure: the member is asked to check before retrying.
    if (res.status !== 200 || !isFinishedComparison(data)) throw uncertainOutcome(JOB_COMPARE_UNCERTAIN);

    jobState.matchReport = data.match_report;
    jobState.categories = data.categories || [];
    jobState.history = [];
    jobState.roundNumber = 1;
    jobState.discoveredFacts = [];
    jobState.scanHistoryId = data.scan_history_id || null;
    currentJobQuestions = data.questions || [];

    renderJobMatch(data.match_report);
    jobState.jobFit = data.job_fit || null;
    jobFitBaseline = jobState.jobFit;
    jobState.jobTitle = data.job_title || "";
    renderJobFit(jobState.jobFit);

    stopProcessingState(jobLoadingState);
    jobLoadingState.hidden = true;
    jobMatchState.hidden = false;
    jobStepDone("Job comparison ready.");
  } catch (err) {
    if (!stillOnScreen()) return; // a late failure for a job that is no longer on screen (#526)
    stopProcessingState(jobLoadingState);
    hideAllJobStates();
    jobInputState.hidden = false;
    errorEl.textContent = err.message || "Something went wrong. Please try again.";
    errorEl.hidden = false;
    focusJob(document.getElementById("job-compare-btn")); // the message above is an alert; focus is back where the person can try again
  } finally {
    // (#617, #618) This request's guard is released only by this request. A later submit, or a job change, has already replaced or cleared it.
    if (jobCompareInFlight === flight) jobCompareInFlight = null;
  }
});

// Job Fit: does this JOB match the candidate (computed on the server from the
// comparison's requirement lists). Shown as a letter and a band, with what would
// honestly close the biggest gaps. Separate from the resume's Keyword Match grade.
function renderJobFit(fit) {
  const block = document.getElementById("job-fit-block");
  const closeBlock = document.getElementById("job-fit-close-block");
  const closeList = document.getElementById("job-fit-close-list");
  closeList.textContent = "";
  block.hidden = !fit;
  closeBlock.hidden = true;
  block.className = "match-grade" + (fit ? " match-grade-" + fit.letter.toLowerCase() : "");
  if (!fit) return;
  document.getElementById("job-fit-letter").textContent = fit.letter;
  document.getElementById("job-fit-title").textContent = "Job Fit: " + fit.title + " (" + fit.band + " of what the posting asks)";
  document.getElementById("job-fit-verdict").textContent = fit.verdict;
  const gaps = fit.open_gaps || [];
  closeBlock.hidden = gaps.length === 0;
  for (const g of gaps) {
    const li = document.createElement("li");
    li.textContent = g.requirement + (g.importance === "required" ? " (required)" : " (preferred)") + (g.how_to_close ? " — " + g.how_to_close : "");
    closeList.appendChild(li);
  }
}

// Job Fit is computed from the posting and the answers the member has reviewed (the server does the arithmetic; no AI call).
// Editing or removing an answer makes the grade on screen stale, so it is hidden at once; one recomputation then runs against
// the same comparison (same posting and version). A reply applies only while its request is still the latest, and the comparison
// and the account are unchanged. The note reports up, down, or unchanged against the comparison's own fit. It never claims a
// better score by itself.
function invalidateJobFit() {
  jobFitSeq += 1; // any reply still in flight was computed from the old wording and is ignored
  jobState.jobFit = null;
  renderJobFit(null);
  document.getElementById("job-fit-after").hidden = true;
}

function showJobFitUnavailable() {
  jobState.jobFit = null;
  renderJobFit(null);
  const note = document.getElementById("job-fit-after");
  note.textContent = "Job Fit could not be updated for these answers. Your resume is unchanged.";
  note.hidden = false;
}

// (#619) The fit the server computes (backend/career/job_fit.py): a grade A to D, a band, a title, a verdict, and open gaps that are objects with a requirement.
const JOB_FIT_GRADES = ["A", "B", "C", "D"];
function isUsableJobFit(fit) {
  if (fit === null || typeof fit !== "object" || Array.isArray(fit)) return false;
  if (!JOB_FIT_GRADES.includes(fit.letter) || typeof fit.band !== "string" || fit.band.trim() === "") return false;
  if (typeof fit.title !== "string" || typeof fit.verdict !== "string") return false;
  return fit.open_gaps === undefined || (Array.isArray(fit.open_gaps) && fit.open_gaps.every((g) => g !== null && typeof g === "object" && typeof g.requirement === "string"));
}

async function refreshJobFit() {
  const note = document.getElementById("job-fit-after");
  note.hidden = true;
  if (!jobState.matchReport || !jobFitBaseline) return;
  const account = currentPageAccount();
  if (account === null) return; // (#618) no Job Fit request is sent without a verified account (a locked or unverified page)
  const seq = ++jobFitSeq;
  const report = jobState.matchReport;
  const baseline = jobFitBaseline;
  const gen = jobTargetGen; // (#618) a lock or a job change bumps this: a reply from before it is not shown, even for the same account
  const facts = jobState.discoveredFacts.map((f) => ({ ...f })); // the answers this request is about
  const stillCurrent = () => seq === jobFitSeq && gen === jobTargetGen && report === jobState.matchReport && account === currentPageAccount();
  try {
    const res = await authedFetch("/api/career/job-fit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ match_report: report, confirmed_facts: facts }),
    });
    if (!stillCurrent()) return;
    if (res.status !== 200) return showJobFitUnavailable(); // (#619) only a 200 reply is a fit; a 202 or any other status is not shown
    const data = await res.json();
    if (!stillCurrent()) return;
    // (#618, #619) The server's wrapper is { job_fit: { letter, band, ... } } or { job_fit: null }. Only the fit's documented shape is shown.
    if (!data || !isUsableJobFit(data.job_fit)) return showJobFitUnavailable();
    jobState.jobFit = data.job_fit;
    renderJobFit(data.job_fit);
    if (facts.length === 0) return; // no answers left: this is the comparison's own fit, so there is no change to report
    const now = data.job_fit.letter;
    const was = baseline.letter;
    const change = now === was ? "" : (now < was ? ", up from " : ", down from ") + was;
    note.textContent = "Job Fit after your answers: " + now + " (" + data.job_fit.band + ")" + change + ".";
    note.hidden = false;
  } catch (err) {
    // The fit is informational; never block building the resume on it.
    if (stillCurrent()) showJobFitUnavailable();
  }
}

function renderJobMatch(matchReport) {
  document.getElementById("job-match-level").textContent = matchReport.match_level;
  document.getElementById("job-match-rationale").textContent = matchReport.match_rationale;

  const strengthsList = document.getElementById("job-strengths-list");
  strengthsList.textContent = "";
  (matchReport.strengths || []).forEach((s) => {
    const li = document.createElement("li");
    li.textContent = s;
    strengthsList.appendChild(li);
  });

  if (typeof cpRenderJobComparison === "function") cpRenderJobComparison(jobState.jobDescription); // My Career Preferences: separate from skills evidence

  const gapsList = document.getElementById("job-gaps-list");
  gapsList.textContent = "";
  const gaps = matchReport.required_qualification_gaps || [];
  if (gaps.length === 0) {
    const li = document.createElement("li");
    li.className = "hint";
    li.textContent = "Nothing stood out as unconfirmed against this posting.";
    gapsList.appendChild(li);
  } else {
    gaps.forEach((g) => {
      const li = document.createElement("li");
      li.textContent = g.requirement + (g.importance ? " (" + g.importance + ")" : "") + " — " + g.explanation;
      gapsList.appendChild(li);
    });
  }
}

// (#653) A saved or received question batch that fails jobBatchProblem is never shown, and it is not a finished interview either: the member
// is told, nothing is recorded, and the comparison stays on screen.
const JOB_SAVED_QUESTIONS_UNUSABLE_MESSAGE = "We couldn’t use the questions saved for this job, so nothing was recorded. Compare the job again to ask new questions.";

// (#654) A saved list is absent (undefined or null, the existing contract for a missing value) or it is a list. Any other value is malformed.
function savedListOrEmpty(value) {
  return value === undefined || value === null ? [] : value;
}

// (#654) A saved interview is usable only when its question batch and its answer history are lists. A malformed value is kept as it is when the
// job opens (savedListOrEmpty never coerces it), and it is refused here, before anything is shown, sent or recorded. Returns the reason, or null.
function savedJobInterviewProblem() {
  if (!Array.isArray(currentJobQuestions)) return "questions_not_list";
  if (!Array.isArray(jobState.history)) return "history_not_list";
  if (currentJobQuestions.length && jobBatchProblem(currentJobQuestions, jobState.history) !== null) return "batch_unusable";
  return null;
}

document.getElementById("job-start-interview-btn").addEventListener("click", () => {
  if (savedJobInterviewProblem() !== null) {
    announceJob(JOB_SAVED_QUESTIONS_UNUSABLE_MESSAGE);
    return;
  }
  hideAllJobStates();
  if (currentJobQuestions.length) {
    renderJobQuestionsBatch(currentJobQuestions);
    jobQuestionsState.hidden = false;
    jobStepDone("Questions ready.");
  } else {
    showJobBuildForm();
    jobStepDone(JOB_BUILD_FORM_MESSAGE);
  }
});

document.getElementById("job-skip-interview-btn").addEventListener("click", () => {
  // (#654) Skipping still builds from the saved answer history, which the build request sends, so a malformed history is refused here too.
  if (!Array.isArray(jobState.history)) {
    announceJob(JOB_SAVED_QUESTIONS_UNUSABLE_MESSAGE);
    return;
  }
  hideAllJobStates();
  showJobBuildForm();
  jobStepDone(JOB_BUILD_FORM_MESSAGE);
});

// (#653) A provider question ID is a string of 1 to 64 ASCII letters, digits, underscores or hyphens, the same rule as the skill scan
// (#651, skillScan.js) and backend/question_ids.py. Case is kept. A batch is refused as a whole when an ID is unsafe, repeats inside the
// batch or repeats an earlier answered question, or when a follow_up_to does not name exactly one earlier question. Nothing is renamed or
// dropped silently. Returns the reason, or null when the batch can be used. An empty batch is usable.
const JOB_QUESTION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const JOB_INVALID_ROUND_MESSAGE = "We couldn’t use the next questions, so nothing was recorded. Your answers are still on the screen. Select the button again to retry.";
function jobBatchProblem(questions, history) {
  if (!Array.isArray(questions)) return "questions_not_list";
  // (#654) Absent history is no earlier answers. Any other value that is not a list is malformed and is refused, never read as [].
  if (!(history === undefined || history === null || Array.isArray(history))) return "history_not_list";
  const earlier = new Map();
  (history || []).forEach((entry) => {
    const id = entry && typeof entry.id === "string" ? entry.id : null;
    if (id !== null) earlier.set(id, (earlier.get(id) || 0) + 1);
  });
  const seen = new Set();
  for (const q of questions) {
    if (!q || typeof q !== "object") return "question_not_object";
    if (typeof q.id !== "string" || !JOB_QUESTION_ID_PATTERN.test(q.id)) return "invalid_question_id";
    if (seen.has(q.id)) return "duplicate_question_id";
    if (earlier.has(q.id)) return "question_id_reused";
    seen.add(q.id);
  }
  for (const q of questions) {
    if (q.follow_up_to === undefined || q.follow_up_to === null) continue;
    if (typeof q.follow_up_to !== "string" || !JOB_QUESTION_ID_PATTERN.test(q.follow_up_to)) return "invalid_follow_up_reference";
    if (earlier.get(q.follow_up_to) !== 1) return "follow_up_reference_not_unambiguous";
  }
  return null;
}

function renderJobQuestionsBatch(questions) {
  const container = document.getElementById("job-questions-list");
  jobVoiceCards.disposeAll(); // the previous batch's cards are removed below: forget their speech controllers
  container.innerHTML = "";
  // (#653) Radio group names come from this render's counter and the question's position, never from the server ID, so no two questions
  // share a group even when server IDs repeat or contain unusual characters (the same rule as #651 on the skill-scan page). The counter
  // lives on the list element, so it is kept across renders without a page-level variable.
  const renderSeq = (Number(container.dataset.renderSeq) || 0) + 1;
  container.dataset.renderSeq = String(renderSeq);

  questions.forEach((q, index) => {
    const card = document.createElement("div");
    card.className = "question-card";

    const p = document.createElement("p");
    p.textContent = q.question;
    // (#648) The visible question names its answer field, or its Yes / No / Not sure group, so the computed accessible name is the question.
    p.id = "job-question-" + index;
    card.appendChild(p);

    if (q.type === "detail") {
      const label = document.createElement("label");
      label.className = "field";
      const textarea = document.createElement("textarea");
      textarea.rows = 3;
      textarea.dataset.qid = q.id;
      textarea.placeholder = "Your answer, in your own words...";
      textarea.setAttribute("aria-labelledby", p.id);
      label.appendChild(textarea);
      card.appendChild(label);
      // Optional, opt-in and gated; the typed answer stays available. login.html loads resumeReview.js (which defines the attachment) first.
      if (typeof attachVoiceAnswer === "function") attachVoiceAnswer(card, textarea, jobVoiceCards);
    } else {
      const options = document.createElement("div");
      options.className = "question-options";
      options.setAttribute("role", "radiogroup");
      options.setAttribute("aria-labelledby", p.id);
      const groupName = "job-answer-" + renderSeq + "-" + index;
      options.innerHTML = `
        <label><input type="radio" name="${escapeHtml(groupName)}" value="yes" /> Yes</label>
        <label><input type="radio" name="${escapeHtml(groupName)}" value="no" /> No</label>
        <label><input type="radio" name="${escapeHtml(groupName)}" value="skip" checked /> Not sure / skip</label>
      `;
      card.appendChild(options);
    }

    container.appendChild(card);
  });
}

// (#653) Each answer is read from its own question's card, by position, as on the skill-scan page (#651). No selector is built from a
// server ID, so a duplicate or unusual ID cannot alias another question's field or throw while answers are collected. A missing card
// means the question was never shown, so no answer is invented for it: the round fails instead.
function collectJobAnswers() {
  const cards = Array.from(document.getElementById("job-questions-list").children);
  return currentJobQuestions.map((q, index) => {
    const card = cards[index];
    if (!card) throw new Error(JOB_INVALID_ROUND_MESSAGE);
    let answer;
    if (q.type === "detail") {
      const textarea = card.querySelector("textarea");
      answer = textarea ? textarea.value.trim() : "";
    } else {
      const selected = card.querySelector('input[type="radio"]:checked');
      answer = selected ? selected.value : "skip";
    }
    return {
      id: q.id,
      category: q.category,
      question: q.question,
      type: q.type || "yes_no",
      follow_up_to: q.follow_up_to || null,
      answer,
    };
  });
}

// (#617 C) One discovery round is sent at a time. The answers join the history only when the server accepts the round, so a failed or
// pending round is retried with each answer sent once, and a changed answer replaces the one that did not go through.
let jobDiscoverInFlightKey = null;
const JOB_DISCOVER_UNFINISHED = "We couldn’t finish reviewing your answers. Please try again.";

// (#617 C, #618) A usable round reply is one of the two stages the server returns (backend/elevate.py): "questions", with at least one question
// that has text, or "confirm", with a list of discovered facts (possibly empty). Any other stage, or a question without text, is not usable.
// (#619) A confirmed fact the page can show and keep: an object with its bullet text, and a category when it has one (backend/elevate.py).
function isUsableFact(f) {
  if (f === null || typeof f !== "object" || Array.isArray(f)) return false;
  if (typeof f.bullet_text !== "string" || f.bullet_text.trim() === "") return false;
  return f.category === undefined || typeof f.category === "string";
}
// (#653) A questions reply is usable only when its question IDs pass jobBatchProblem against the history it would extend.
function isUsableDiscovery(data, history) {
  if (data === null || typeof data !== "object" || Array.isArray(data)) return false;
  if (data.stage === "confirm") return Array.isArray(data.discovered_facts) && data.discovered_facts.every(isUsableFact);
  if (data.stage !== "questions" || !Array.isArray(data.questions) || data.questions.length === 0) return false;
  return data.questions.every((q) => q !== null && typeof q === "object" && typeof q.question === "string" && q.question.trim() !== "")
    && jobBatchProblem(data.questions, history) === null;
}

async function submitJobAnswers(forceFinish) {
  // (#36) Answers are not sent while speech input is listening or waiting for its availability check. Press Stop, check the answer, then Continue.
  if (typeof window !== "undefined" && window.VoiceAnswer && window.VoiceAnswer.isBusy()) {
    const busyError = document.getElementById("job-questions-error");
    busyError.textContent = window.VoiceAnswer.busyMessage();
    busyError.hidden = false;
    return;
  }
  if (currentPageAccount() === null) { // (#619) nothing is sent without a verified account; the round is not counted
    const signInError = document.getElementById("job-questions-error");
    signInError.textContent = JOB_SEND_SIGN_IN_MESSAGE;
    signInError.hidden = false;
    return;
  }
  // (#617 C) The same round is already being sent for this job and account: a second submit sends nothing new.
  const roundKey = JSON.stringify([jobTargetGen, currentPageAccount(), jobState.roundNumber, jobState.jobDescription]);
  if (jobDiscoverInFlightKey === roundKey) return;
  // Sending answers ends any listening first. Text already heard is in the answer box; anything still pending is dropped.
  cancelJobVoiceInput();
  const errorEl = document.getElementById("job-questions-error");
  errorEl.hidden = true;

  // (#653) A round whose answers cannot be read from the screen is not sent: the typed answers stay as they are.
  let answered;
  try {
    answered = collectJobAnswers();
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
    return;
  }
  // (#617 C) The answers join the history only when the server accepts this round (the reply check below).
  const historyToSend = [...jobState.history, ...answered];
  const roundSent = jobState.roundNumber;
  jobDiscoverInFlightKey = roundKey;

  jobQuestionsState.hidden = true;
  jobLoadingState.hidden = false;
  jobStepStarted(jobLoadingState);
  startProcessingState(jobLoadingState, [
    "Reviewing your answers...",
    "Deciding what to ask next...",
  ]);

  const effectiveForceFinish = forceFinish || jobState.roundNumber >= JOB_MAX_ROUNDS;
  // The reply belongs to the job and the account on screen when the request was sent (#525). If the member has opened another saved job,
  // opened this one again, or changed account while the request was out, the reply is dropped without a change: it must not write facts,
  // questions, the build form, an error or focus onto what is shown now. The discover step stores nothing on the server.
  const generation = jobTargetGen;
  const account = currentPageAccount();
  const stillOnScreen = () => generation === jobTargetGen && account === currentPageAccount() && jobState.roundNumber === roundSent;

  try {
    const res = await authedFetch("/api/career/job-discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        resume_data: { job_description: jobState.jobDescription },
        categories: jobState.categories,
        history: historyToSend,
        force_finish: effectiveForceFinish,
        round_number: jobState.roundNumber,
      }),
    });
    if (!stillOnScreen()) return;
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      if (!stillOnScreen()) return;
      throw new Error(formatErrorDetail(err.detail, JOB_DISCOVER_UNFINISHED)); // (#619) no status code is shown; discovery stores nothing on the server
    }
    const data = await res.json().catch(() => null); // (#617 C) an unreadable body is not a usable round; the plain message below is shown
    if (!stillOnScreen()) return;
    // (#617 C) Only a usable reply to this round moves the interview on. The answers are kept once, here, and no other round is counted.
    if (res.status !== 200 || !isUsableDiscovery(data, historyToSend)) throw new Error(JOB_DISCOVER_UNFINISHED);
    jobState.history = historyToSend;

    stopProcessingState(jobLoadingState);
    jobLoadingState.hidden = true;

    if (data.stage === "confirm") {
      jobState.discoveredFacts = data.discovered_facts || [];
      await refreshJobFit();
      if (!stillOnScreen()) return; // the member moved on while Job Fit was being computed
      showJobBuildForm();
      jobStepDone(JOB_BUILD_FORM_MESSAGE);
    } else {
      currentJobQuestions = data.questions || [];
      jobState.roundNumber += 1;
      renderJobQuestionsBatch(currentJobQuestions);
      jobQuestionsState.hidden = false;
      jobStepDone("More questions ready.");
    }
  } catch (err) {
    if (!stillOnScreen()) return;
    stopProcessingState(jobLoadingState);
    jobLoadingState.hidden = true; // the progress card no longer stays on screen above the questions after a failure
    jobQuestionsState.hidden = false;
    errorEl.textContent = err.message || "Something went wrong. Please try again.";
    errorEl.hidden = false;
    focusJob(document.getElementById("job-questions-submit-btn"));
  } finally {
    // (#617 C) This round is no longer in flight once its own reply is handled.
    if (jobDiscoverInFlightKey === roundKey) jobDiscoverInFlightKey = null;
  }
}

document.getElementById("job-questions-submit-btn").addEventListener("click", () => submitJobAnswers(false));
document.getElementById("job-questions-finish-btn").addEventListener("click", () => submitJobAnswers(true));

function showJobBuildForm() {
  hideAllJobStates();
  jobBuildFormState.hidden = false;
  prefillResumeHeader(document.getElementById("job-build-name"), document.getElementById("job-build-contact"));
  renderFactsReview();
}

// "How your answers will read": every sentence made from the candidate's answers, shown for editing before it is used. People often
// say what they were ("cashier") rather than what they did ("balanced an open cash drawer for 5 years"), so a short or stock
// sentence gets a nudge to be more specific. Edits and removals go straight into jobState.discoveredFacts, which the build sends.
const STOCK_FACT = /^Has real hands-on experience with /i;
function factNeedsDetail(text) {
  const words = (text || "").trim().split(/\s+/).filter(Boolean).length;
  return words < 9 || STOCK_FACT.test(text || "");
}
// Each render starts a new generation; listeners on an earlier render's elements do nothing (see commitEdit below).
let factsReviewGen = 0;
function renderFactsReview() {
  const block = document.getElementById("job-facts-review");
  const list = document.getElementById("job-facts-list");
  const gen = ++factsReviewGen;
  list.textContent = "";
  block.hidden = jobState.discoveredFacts.length === 0;
  jobState.discoveredFacts.forEach((fact) => {
    const li = document.createElement("li");
    li.className = "facts-review-item";
    const label = document.createElement("strong");
    label.textContent = fact.category || "Your answer";
    li.appendChild(label);

    const box = document.createElement("textarea");
    box.rows = 2;
    box.value = fact.bullet_text || "";
    box.setAttribute("aria-label", "Sentence for " + (fact.category || "this answer"));
    li.appendChild(box);

    const nudge = document.createElement("p");
    nudge.className = "hint facts-review-nudge";
    nudge.textContent = "Add detail if you can: what exactly you did, how much or how often, for how long, for whom.";
    nudge.hidden = !factNeedsDetail(box.value);
    li.appendChild(nudge);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "entry-remove-btn";
    remove.textContent = "Remove";

    // One recomputation per committed edit. An edit is committed when focus leaves the answer for anything other than this
    // answer's Remove button, which recomputes once by itself. A mouse press on Remove does not move focus (mousedown is
    // cancelled), so the edit is not committed on the way to the button. Chromium also fires focusout when the list is
    // rebuilt; the generation check makes that event do nothing.
    let committed = box.value;
    const commitEdit = () => {
      if (gen !== factsReviewGen || box.value === committed) return;
      committed = box.value;
      refreshJobFit();
    };
    box.addEventListener("input", () => {
      fact.bullet_text = box.value;
      nudge.hidden = !factNeedsDetail(box.value);
      invalidateJobFit();
    });
    box.addEventListener("focusout", (e) => {
      if (e.relatedTarget !== remove) commitEdit();
    });
    remove.addEventListener("mousedown", (e) => e.preventDefault());
    remove.addEventListener("focusout", (e) => {
      if (e.relatedTarget !== box) commitEdit(); // focus left Remove without removing the answer
    });
    remove.addEventListener("click", () => {
      jobState.discoveredFacts = jobState.discoveredFacts.filter((f) => f !== fact);
      invalidateJobFit();
      renderFactsReview();
      refreshJobFit();
    });
    li.appendChild(remove);
    list.appendChild(li);
  });
}

// (#617 D) The build now in flight, keyed by the job, account, and details it was sent for. A second click of the same build sends nothing new.
let jobBuildInFlightKey = null;
const JOB_BUILD_UNFINISHED = "We couldn’t finish building your resume. Please try again.";
const JOB_BUILD_UNCERTAIN = "We couldn’t confirm whether your resume was saved. Check your saved resumes before trying again.";

// (#617 D, #618, #619) A saved build has the version identity the server assigns (a positive integer) and a resume with the shape the server
// guarantees (backend/career/job_match.py): header fields are text, skills, education and certifications are lists of text, and experience is a
// list of objects. Each entry must hold real content, and the resume must hold content beyond its header (a summary, or a non-blank entry in a list
// the Word file shows). A name, contact, and headline alone are not a finished resume, and neither is an entry with no content (for example {}).
const RESUME_TEXT_FIELDS = ["name", "contact", "headline", "summary"];
const RESUME_TEXT_LIST_FIELDS = ["skills", "education", "certifications"];
const RESUME_OBJECT_LIST_FIELDS = ["experience", "additional_sections"];
// (#624) What the Word file prints, measured the way backend/resume_builder.py measures it (clean_text, clean_line, clean_items and
// normalize_resume). Line breaks become spaces, unusable control characters and invisible characters are removed, and a typed bullet at the
// start of an item is removed; an item with no text left is not printed. A job counts through its title, subtitle and bullets only, and a
// section through its items only, because those are the keys the file prints. A heading, a name or unknown keys alone print nothing.
const PRINT_LINE_BREAKS = /[\x0b\x0c\u2028\u2029]|\r\n?/g;
const PRINT_UNUSABLE = /[\x00-\x08\x0e-\x1f\x7f\ufffe\uffff\ud800-\udfff]/g;
const PRINT_INVISIBLE = /[\u200b\u2060\ufeff\u202a-\u202e]/g;
const PRINT_LEADING_BULLET = /^\s*[\u2022\u25cf\u25aa\u25e6\u25a0\u2219\u00b7\u2023\u2043]+\s*/;
function printableText(v) {
  if (v === null || v === undefined) return "";
  return String(v).replace(PRINT_LINE_BREAKS, "\n").replace(PRINT_UNUSABLE, "").replace(PRINT_INVISIBLE, "").trim();
}
function printableLine(v) {
  return printableText(v).replace(/\s+/g, " ").trim();
}
// Meaningful: at least one letter or digit. A symbol or bullet glyph on its own is printed by the file but is not resume content.
const hasMeaning = (s) => /[\p{L}\p{N}]/u.test(s);
function printableItems(v) {
  const values = Array.isArray(v) ? v : [v];
  return values.map((x) => printableText(x).replace(PRINT_LEADING_BULLET, "").trim()).filter(hasMeaning);
}
function isFinishedBuild(data) {
  if (data === null || typeof data !== "object" || Array.isArray(data)) return false;
  if (!Number.isInteger(data.resume_version_id) || data.resume_version_id <= 0) return false;
  const resume = data.resume_data;
  if (resume === null || typeof resume !== "object" || Array.isArray(resume)) return false;
  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (RESUME_TEXT_FIELDS.some((k) => resume[k] !== undefined && typeof resume[k] !== "string")) return false;
  if (RESUME_TEXT_LIST_FIELDS.some((k) => resume[k] !== undefined && (!Array.isArray(resume[k]) || !resume[k].every((s) => typeof s === "string")))) return false;
  if (RESUME_OBJECT_LIST_FIELDS.some((k) => resume[k] !== undefined && (!Array.isArray(resume[k]) || !resume[k].every(isObject)))) return false;
  // (#624) Every entry must be one the Word file prints. An empty object, a blank entry, invisible-only or bullet-only text, unknown keys, or a
  // heading with no items is not content, so such a build is not Ready.
  const jobs = (resume.experience || []).map((job) => ({
    title: printableLine(job.title), subtitle: printableLine(job.subtitle), bullets: printableItems(job.bullets),
  })).filter((job) => hasMeaning(job.title) || hasMeaning(job.subtitle) || job.bullets.length > 0);
  if (jobs.length !== (resume.experience || []).length) return false;
  const sections = (resume.additional_sections || []).map((section) => printableItems(section.items)).filter((items) => items.length > 0);
  if (sections.length !== (resume.additional_sections || []).length) return false;
  const listHasContent = [resume.skills, resume.education, resume.certifications]
    .some((list) => (list || []).some((item) => printableItems(item).length > 0));
  const hasService = Array.isArray(resume.service_sections) && resume.service_sections.length > 0; // (#730) built from saved records
  return hasMeaning(printableText(resume.summary)) || jobs.length > 0 || sections.length > 0 || listHasContent || hasService;
}

document.getElementById("job-build-btn").addEventListener("click", async () => {
  const errorEl = document.getElementById("job-build-error");
  errorEl.hidden = true;

  const name = document.getElementById("job-build-name").value.trim();
  const contact = document.getElementById("job-build-contact").value.trim();
  if (!name || !contact) {
    errorEl.textContent = "Please fill in both your name and a contact line.";
    errorEl.hidden = false;
    return;
  }
  if (!confirmHeaderDetails(name, contact)) return;
  // (#614) Nothing is sent without a verified account. The reply is bound to this account, this comparison and this posting.
  const owner = currentPageAccount();
  if (owner === null) {
    errorEl.textContent = JOB_SIGN_IN_MESSAGE;
    errorEl.hidden = false;
    return;
  }
  const snap = jobRequestSnapshot(owner);
  // (#730) Saved military and volunteer service print unless the member unticks them.
  const includeService = (kind) => (document.getElementById("job-include-" + kind) || {}).checked !== false;
  const service = { include_military: includeService("military"), include_volunteer: includeService("volunteer") };
  const buildKey = JSON.stringify([snap, name, contact, service]); // (#617 D)
  if (jobBuildInFlightKey === buildKey) return; // (#617 D) the same build is already in flight: no second request is sent
  jobBuildInFlightKey = buildKey;

  hideAllJobStates();
  jobBuildLoadingState.hidden = false;
  jobStepStarted(jobBuildLoadingState);
  startProcessingState(jobBuildLoadingState, [
    "Reading the posting’s key terms...",
    "Matching them to your experience...",
    "Writing your resume...",
    "Double-checking nothing was missed...",
  ]);

  try {
    const res = await uncertainIfNoReply(authedFetch("/api/career/job-build-resume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        job_description: jobState.jobDescription,
        confirmed_facts: jobState.discoveredFacts,
        name,
        contact,
        scan_history_id: jobState.scanHistoryId,
        qa_history: jobState.history,
        ...service,
      }),
    }), JOB_BUILD_UNCERTAIN);
    if (!jobRequestIsCurrent(snap)) return; // (#614) a late reply for another job, account or lock: no display, no focus
    if (!res.ok) {
      if (!isPreWriteRefusal(res.status)) throw uncertainOutcome(JOB_BUILD_UNCERTAIN); // (#619) a 5xx or 408 may have saved a version
      const err = await res.json().catch(() => ({}));
      if (!jobRequestIsCurrent(snap)) return;
      throw new Error(formatErrorDetail(err.detail, JOB_BUILD_UNFINISHED)); // (#618, #619) a refusal before any write: nothing was saved
    }
    const data = await res.json().catch(() => null); // (#617 D) an unreadable body is not a confirmed save
    if (!jobRequestIsCurrent(snap)) return;
    // (#617 D, #618) Ready only for a saved build: HTTP 200 with a version identity and a usable resume. Any other 2xx reply may still have
    // saved a version, so it is an uncertain outcome: the member is asked to check saved resumes, and nothing is resent.
    if (res.status !== 200 || !isFinishedBuild(data)) throw uncertainOutcome(JOB_BUILD_UNCERTAIN);
    jobState.tailoredResumeData = data.resume_data;
    jobState.resumeVersionId = data.resume_version_id || null;
    jobResultChanged(); // (#615) a new saved version: a download still out for the earlier one is retired
    resetAppliedBlock();
    renderRoleSelection(data.role_selection || []);
    renderTermReport(data.term_report || []);
    renderMatchGrade(data.term_report || [], data.ats_match || null);
    loadSuggestions();
    renderTruthNotice(data.truth_notice || (data.resume_data && data.resume_data.truth_review && data.resume_data.truth_review.truth_notice));

    stopProcessingState(jobBuildLoadingState);
    jobBuildLoadingState.hidden = true;
    jobBuildDoneState.hidden = false;
    // (#656) The build response carries a confirmed version identity (isFinishedBuild), so the version is already kept.
    // The notice is passive text, not a live region: it does not repeat the ready announcement.
    jobDraftNotice.hidden = false;
    showOpportunityApproval();
    if (typeof loadOpportunities === "function") loadOpportunities(); // the saved link's approval state is read again from the server
    carryLayoutChoice("job-build-layout", "job-resume-template");
    if (typeof loadScanHistory === "function") loadScanHistory();
    if (typeof loadResumeVersions === "function") loadResumeVersions();
    jobStepDone("Your resume is ready to review."); // (#657) the approved wording, said only after this confirmed save
  } catch (err) {
    if (!jobRequestIsCurrent(snap)) return; // (#614) a stale error is not shown and moves no focus
    stopProcessingState(jobBuildLoadingState);
    hideAllJobStates();
    jobBuildFormState.hidden = false;
    errorEl.textContent = err.message || "Something went wrong building your resume.";
    errorEl.hidden = false;
    focusJob(document.getElementById("job-build-btn"));
  } finally {
    // (#617 D) The build is no longer in flight once its own reply is handled.
    if (jobBuildInFlightKey === buildKey) jobBuildInFlightKey = null;
  }
});

// Optional keyword check before building: posting terms that are not in the
// profile yet, each with the candidate's own choice - save it as a Skill
// (optionally under a role, with a sentence on how it was used), use it for
// this resume only, or skip. Nothing is saved until "Save my choices", and
// nothing is assumed: "related" terms are only pre-selected as a suggestion.
let keywordTerms = [];
let keywordCovered = { exact: [], related: [], alternatives: [], count: 0 };

document.getElementById("job-keyword-check-btn").addEventListener("click", async () => {
  const errorEl = document.getElementById("job-build-error");
  // (#625) The check belongs to the verified account and the job on screen when it starts. A page with no verified account sends nothing.
  const owner = currentPageAccount();
  if (owner === null) return;
  const snap = jobRequestSnapshot(owner);
  errorEl.hidden = true;

  hideAllJobStates();
  jobLoadingState.hidden = false;
  jobStepStarted(jobLoadingState);
  startProcessingState(jobLoadingState, [
    "Reading the posting’s key terms...",
    "Checking them against your profile...",
  ]);

  try {
    const res = await authedFetch("/api/career/job-keyword-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ job_description: jobState.jobDescription, confirmed_facts: jobState.discoveredFacts, scan_history_id: jobState.scanHistoryId }),
    });
    if (!jobRequestIsCurrent(snap)) return; // (#625) a reply for another job, comparison, account or after a lock: nothing is shown, focused or stored
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      if (!jobRequestIsCurrent(snap)) return;
      throw new Error(formatErrorDetail(err.detail, `Request failed (${res.status})`));
    }
    const data = await res.json();
    if (!jobRequestIsCurrent(snap)) return;
    keywordTerms = data.terms || [];
    keywordCovered = { exact: data.covered_exact || [], related: data.covered_related || [], alternatives: data.alternatives_met || [], count: data.already_covered || 0 };

    stopProcessingState(jobLoadingState);
    jobLoadingState.hidden = true;
    if (keywordTerms.length === 0) {
      showJobBuildForm();
      showKeywordNote("Every key term in the posting is already backed by your profile" + (data.already_covered ? " (" + data.already_covered + ")" : "") + ". Nothing to add.");
      focusJob(jobHeading);
      return;
    }
    renderKeywordCards(data.already_covered || 0);
    jobKeywordsState.hidden = false;
    jobStepDone("Keyword choices ready.");
  } catch (err) {
    if (!jobRequestIsCurrent(snap)) return; // (#625) a stale error is not shown and moves no focus
    stopProcessingState(jobLoadingState);
    showJobBuildForm();
    errorEl.textContent = err.message || "Something went wrong checking the keywords.";
    errorEl.hidden = false;
    focusJob(document.getElementById("job-keyword-check-btn"));
  }
});

// Free-text "add a term" on the build screen: a term the candidate types is
// confirmed by them, so it counts as evidence and the build must print it
// when the posting asks for it. Either one resume only, or saved to Skills.
async function addExtraTerm(saveToSkills) {
  const input = document.getElementById("job-extra-term-input");
  const errorEl = document.getElementById("job-build-error");
  errorEl.hidden = true;
  const submitted = input.value; // (#626) the exact text sent; a newer typed term is compared against this before the input is cleared
  const term = submitted.trim();
  if (!term) return;
  if (term.split(/\s+/).length > 4) {
    errorEl.textContent = "Keep it to a short keyword (up to 4 words), like \"Sales process\".";
    errorEl.hidden = false;
    return;
  }
  if (saveToSkills) {
    // (#625) The skill is saved for the verified account and the job on screen when the save starts. A page with no verified account sends nothing.
    const owner = currentPageAccount();
    if (owner === null) return;
    const snap = jobRequestSnapshot(owner);
    const payload = { name: term, source_text: null, experience_id: null };
    let res;
    try {
      res = await CTOperationKeys.run("job-term-skill:" + term, payload, null, (headers) => authedFetch("/api/career/skills", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(payload),
      }));
    } catch (err) {
      if (!jobRequestIsCurrent(snap)) return; // (#625) a stale error is not shown; the typed term stays as it was
      errorEl.textContent = err && err.notSent ? err.message : "Couldn’t save that skill.";
      errorEl.hidden = false;
      return;
    }
    if (!jobRequestIsCurrent(snap)) { // (#625) saved for the job the member left: the typed term and the current job are left alone
      if (typeof loadSkills === "function") await refreshForStaleSave(snap, loadSkills);
      return;
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      if (!jobRequestIsCurrent(snap)) return;
      errorEl.textContent = formatErrorDetail(err.detail, "Couldn’t save that skill.");
      errorEl.hidden = false;
      return;
    }
    if (typeof loadSkills === "function") await loadSkills();
    if (!jobRequestIsCurrent(snap)) return;
    showKeywordNote('"' + term + '" saved to your Skills.');
  } else {
    jobState.discoveredFacts = jobState.discoveredFacts.filter((f) => f.source !== "typed_term" || f.category.toLowerCase() !== term.toLowerCase());
    jobState.discoveredFacts.push({
      category: term,
      bullet_text: "Has real hands-on experience with " + term + ".",
      source: "typed_term",
    });
    showKeywordNote('"' + term + '" added for this resume only.');
  }
  // (#626) Clear only the term that was submitted. A term typed while a save was pending is a newer input revision and stays in the box.
  if (input.value === submitted) input.value = "";
}

document.getElementById("job-extra-term-resume-btn").addEventListener("click", () => addExtraTerm(false));
document.getElementById("job-extra-term-skill-btn").addEventListener("click", () => addExtraTerm(true));

function showKeywordNote(text) {
  const note = document.getElementById("job-keyword-saved-note");
  note.textContent = text;
  note.hidden = !text;
  announceJob(text); // the note is plain text that appears and disappears, so it is also said through the status region
}

// The terms the profile already backs are listed (collapsed) with the evidence found, and are never asked about.
function renderCoveredTerms() {
  const details = document.getElementById("job-keywords-covered");
  const list = document.getElementById("job-keywords-covered-list");
  list.textContent = "";
  const total = keywordCovered.exact.length + keywordCovered.related.length;
  details.hidden = total === 0;
  if (!total) return;
  document.getElementById("job-keywords-covered-summary").textContent =
    "Already backed by your profile (" + total + "): see what we found";
  const add = (item, why, chip) => {
    const li = document.createElement("li");
    const name = document.createElement("strong");
    name.textContent = item.term + (item.importance && item.importance !== "mentioned" ? " (" + item.importance + ")" : "");
    li.appendChild(name);
    li.appendChild(document.createTextNode(" "));
    li.appendChild(evidenceChip(chip));
    const note = document.createElement("span");
    note.className = "hint";
    note.textContent = " — " + why;
    li.appendChild(note);
    list.appendChild(li);
  };
  keywordCovered.related.forEach((t) => add(t, "Your profile shows: " + t.evidence, "other"));
  keywordCovered.exact.forEach((t) => add(t, "this wording is in your profile", "backed"));
  keywordCovered.alternatives.forEach((g) => {
    add({ term: g.terms.join(" or "), importance: g.importance },
      "the posting accepts any one of these; met through " + g.met_by + (g.evidence ? " (" + g.evidence + ")" : ""), "backed");
  });
}

function renderKeywordCards(alreadyCovered) {
  const asked = keywordTerms.length;
  const listed = keywordCovered.exact.length + keywordCovered.related.length; // the number the list below shows
  document.getElementById("job-keywords-intro").textContent =
    (listed || alreadyCovered) + " key terms are already backed by your profile (listed below, nothing to answer). " +
    "Only " + asked + " " + (asked === 1 ? "term needs" : "terms need") + " your answer: tell me honestly whether each is true for you. " +
    "Anything you skip stays off your resume.";
  renderCoveredTerms();
  const groups = groupEvidence({ terms: keywordTerms, covered_exact: keywordCovered.exact, covered_related: keywordCovered.related, alternatives_met: keywordCovered.alternatives });
  renderEvidenceTiles(document.getElementById("job-keywords-tiles"), groups.tiles);
  const container = document.getElementById("job-keywords-list");
  container.textContent = "";
  document.getElementById("job-keywords-error").hidden = true;

  // Two groups of cards under their own headings; each card keeps its place in keywordTerms (data-index), so "Save my choices" is unchanged.
  const section = (heading, note, items) => {
    const box = document.createElement("div");
    box.className = "evidence-group";
    if (items.length) {
      const h = document.createElement("h5");
      h.className = "evidence-group-heading";
      h.textContent = heading + " (" + items.length + ")";
      box.appendChild(h);
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = note;
      box.appendChild(p);
      container.appendChild(box);
    }
    return box;
  };
  const questionBox = section("One question each", "Your profile is close, or the posting accepts several options, but it does not say exactly what you did. Skip is fine: skipping is never treated as “no”.", groups.questions);
  const gapBox = section("Not evidenced yet", "Nothing in your profile says this. If it is true, tell us; otherwise it stays off your resume.", groups.notEvidenced);
  const chipKind = new Map(groups.questions.map((g) => [g.index, "question"]).concat(groups.notEvidenced.map((g) => [g.index, "none"])));

  keywordTerms.forEach((t, i) => {
    const card = document.createElement("div");
    card.className = "question-card";
    card.dataset.index = String(i);

    const title = document.createElement("p");
    title.textContent = t.term + (t.importance && t.importance !== "mentioned" ? " (" + t.importance + ")" : "");
    title.style.fontWeight = "600";
    title.appendChild(document.createTextNode(" "));
    title.appendChild(evidenceChip(chipKind.get(i)));
    card.appendChild(title);

    const why = document.createElement("p");
    why.className = "hint";
    why.style.fontWeight = "400";
    why.textContent = t.support === "related" && t.evidence
      ? "Your profile suggests this: " + t.evidence
      : "Nothing in your profile mentions this yet.";
    card.appendChild(why);

    if (t.alternatives) {
      // The posting accepts any ONE of these: one question, and the candidate names the one that is actually true for them.
      const note = document.createElement("p");
      note.className = "hint";
      note.style.fontWeight = "400";
      note.textContent = "The posting accepts any one of these" + (t.accepts_equivalent_experience ? " (or equivalent experience)" : "") +
        ". Only pick one you really hold; we never claim a certification you don’t have.";
      card.appendChild(note);
      const whichLabel = document.createElement("label");
      whichLabel.className = "field";
      whichLabel.innerHTML = "<span>Which one is true for you?</span>";
      const which = document.createElement("select");
      which.className = "keyword-which";
      const choose = document.createElement("option");
      choose.value = "";
      choose.textContent = "Choose one";
      which.appendChild(choose);
      t.alternatives.forEach((name) => {
        const opt = document.createElement("option");
        opt.value = name;
        opt.textContent = name;
        which.appendChild(opt);
      });
      whichLabel.appendChild(which);
      card.appendChild(whichLabel);
    }

    const select = document.createElement("select");
    select.className = "keyword-action";
    [
      ["skip", "Skip — not me / not now"],
      ["skill", "Yes — save to my Skills (used on every resume)"],
      ["resume", "Yes — use on this resume only"],
    ].forEach(([value, label]) => {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = label;
      select.appendChild(opt);
    });
    // Always starts on Skip: nothing is saved to the profile unless the candidate picks it.
    select.value = "skip";
    card.appendChild(select);

    const extra = document.createElement("div");
    extra.className = "keyword-extra";

    // Named roleField, not roleLabel: roleLabel(role) is the shared helper from roleConfirmation.js (#412 P1 / #524 P2).
    const roleField = document.createElement("label");
    roleField.className = "field keyword-role-field";
    roleField.innerHTML = "<span>Which role did this come from? (optional)</span>";
    const roleSelect = document.createElement("select");
    roleSelect.className = "keyword-role";
    const none = document.createElement("option");
    none.value = "";
    none.textContent = "Not tied to one role";
    roleSelect.appendChild(none);
    (typeof allExperiences !== "undefined" ? allExperiences : []).forEach((e) => {
      const opt = document.createElement("option");
      opt.value = String(e.id);
      opt.textContent = roleLabel(e);
      roleSelect.appendChild(opt);
    });
    roleField.appendChild(roleSelect);
    extra.appendChild(roleField);

    const sentenceLabel = document.createElement("label");
    sentenceLabel.className = "field";
    sentenceLabel.innerHTML = "<span>How you did it, in a specific sentence (optional). &ldquo;Balanced an open cash drawer for 5 years&rdquo; says more than &ldquo;cashier&rdquo;. It is never printed in the Skills list.</span>";
    const sentence = document.createElement("textarea");
    sentence.className = "keyword-sentence";
    sentence.rows = 2;
    sentenceLabel.appendChild(sentence);
    extra.appendChild(sentenceLabel);
    card.appendChild(extra);

    const sync = () => {
      extra.hidden = select.value === "skip";
      roleField.hidden = select.value !== "skill";
    };
    select.addEventListener("change", sync);
    sync();

    (chipKind.get(i) === "question" ? questionBox : gapBox).appendChild(card);
  });
}

document.getElementById("job-keywords-back-btn").addEventListener("click", () => {
  showJobBuildForm();
  jobStepDone("Keyword choices not saved. " + JOB_BUILD_FORM_MESSAGE);
});

document.getElementById("job-keywords-apply-btn").addEventListener("click", async () => {
  const errorEl = document.getElementById("job-keywords-error");
  // (#625) The batch belongs to the verified account and the job on screen when it is pressed. A page with no verified account sends nothing.
  const owner = currentPageAccount();
  if (owner === null) return;
  const snap = jobRequestSnapshot(owner);
  errorEl.hidden = true;
  const btn = document.getElementById("job-keywords-apply-btn");
  btn.disabled = true;

  // Choices from an earlier pass are replaced, not stacked.
  jobState.discoveredFacts = jobState.discoveredFacts.filter((f) => f.source !== "keyword_check");
  let savedSkills = 0;
  let resumeOnly = 0;
  const terms = keywordTerms; // (#625) the terms these cards were drawn from, even if a later check replaces the global list
  try {
    const cards = document.querySelectorAll("#job-keywords-list .question-card");
    for (const card of cards) {
      const t = terms[Number(card.dataset.index)];
      const action = card.querySelector(".keyword-action").value;
      if (action === "skip") continue;
      const sentence = card.querySelector(".keyword-sentence").value.trim();
      const whichEl = card.querySelector(".keyword-which");
      const term = whichEl ? whichEl.value : t.term; // a group card saves only the alternative the candidate chose
      if (!term) throw new Error(`Choose which one is true for you for "${t.term}", or set it to Skip.`);

      if (action === "skill") {
        const role = card.querySelector(".keyword-role").value;
        const payload = { name: term, source_text: sentence || null, experience_id: role ? Number(role) : null };
        const slot = "keyword-skill:" + term;
        const res = await CTOperationKeys.run(slot, payload, null, (headers) => authedFetch("/api/career/skills", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify(payload),
        }));
        if (!jobRequestIsCurrent(snap)) { // (#625) saved for the job the member left: no card flip, no further save, nothing shown
          await refreshForStaleSave(snap, typeof loadSkills === "function" ? loadSkills : null);
          btn.disabled = false;
          return;
        }
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          if (!jobRequestIsCurrent(snap)) { btn.disabled = false; return; } // (#625) a stale refusal is not shown
          throw new Error(formatErrorDetail(err.detail, `Couldn’t save "${term}" (${res.status})`));
        }
        savedSkills += 1;
        // Saved: flip the card to Skip so a retry after a later error can't save it twice.
        const actionSelect = card.querySelector(".keyword-action");
        actionSelect.value = "skip";
        actionSelect.dispatchEvent(new Event("change"));
      } else {
        jobState.discoveredFacts.push({
          category: term,
          bullet_text: sentence || "Has real hands-on experience with " + term + ".",
          source: "keyword_check",
        });
        resumeOnly += 1;
      }
    }
  } catch (err) {
    if (!jobRequestIsCurrent(snap)) { btn.disabled = false; return; } // (#625) a stale error is not shown and moves no focus
    errorEl.textContent = err.message + (savedSkills ? " (" + savedSkills + " were already saved and are now set to Skip. Press Save again to finish the rest.)" : "");
    errorEl.hidden = false;
    btn.disabled = false;
    focusJob(btn); // a disabled button loses focus; give it back
    return;
  }

  if (savedSkills && typeof loadSkills === "function") await loadSkills();
  if (!jobRequestIsCurrent(snap)) { btn.disabled = false; return; } // (#625) the job changed while the Skills list reloaded
  btn.disabled = false;
  showJobBuildForm();
  const parts = [];
  if (savedSkills) parts.push(savedSkills + " saved to your Skills");
  if (resumeOnly) parts.push(resumeOnly + " added for this resume only");
  showKeywordNote(parts.length ? "Keyword choices: " + parts.join(", ") + ". Now build your resume." : "No keywords added.");
  focusJob(jobHeading);
});

// Opens the Add a skill form with the posting term filled in, so a skill the
// candidate really has (but never wrote down) becomes part of the profile and
// is used in every later resume.
function prefillSkillFromTerm(term) {
  revealCareerProfileSections("career-profile-editor");
  document.getElementById("mode-manual-btn").click();
  document.getElementById("skill-name").value = term;
  document.getElementById("skill-source-text").focus();
}

// "Still worth addressing": posting terms the profile does not support yet
// (required ones first), plus any that are supported but could not be placed.
function renderTermReport(report) {
  // Context wording the builder chose not to use is neutral: not a problem, not counted.
  // An unmet member of an alternatives group that another member already meets is counted as "met through another accepted option"
  // in the summary but is not a gap, so it is left out of the lists below and of the match grade.
  const groups = groupReport(report);
  report = report.filter((r) => r.status !== "wording_unused" && r.status !== "alternative_met");
  const block = document.getElementById("job-term-report-block");
  const summary = document.getElementById("job-term-summary");
  const missingList = document.getElementById("job-term-missing-list");
  const includedList = document.getElementById("job-term-included-list");
  const includedDetails = document.getElementById("job-term-included-details");
  missingList.textContent = "";
  includedList.textContent = "";
  block.hidden = groups.total === 0;
  renderEvidenceTiles(document.getElementById("job-term-tiles"), groups.tiles);
  if (report.length === 0) {
    summary.textContent = "";
    return;
  }

  const rank = { required: 0, preferred: 1, mentioned: 2 };
  const byRank = (a, b) => (rank[a.importance] ?? 3) - (rank[b.importance] ?? 3);
  const onResume = report.filter((r) => r.status === "on_resume");
  const notPlaced = report.filter((r) => r.status === "not_placed").sort(byRank);
  const notInProfile = report.filter((r) => r.status === "not_in_profile").sort(byRank);
  // Real experience that is different from what the posting names: shown as relevant, never claimed as the posting's own wording.
  const transferable = report.filter((r) => r.status === "transferable").sort(byRank);

  let text = onResume.length + " of " + report.length + " terms from the posting are on your resume.";
  if (notInProfile.length) text += " " + notInProfile.length + (notInProfile.length === 1 ? " isn’t" : " aren’t") + " backed by your profile yet. If you have that experience, add it and rebuild.";
  if (transferable.length) text += " " + transferable.length + (transferable.length === 1 ? " more is" : " more are") + " related to experience you already have, so you may be able to build on " + (transferable.length === 1 ? "it" : "them") + ".";
  if (notPlaced.length) text += " " + notPlaced.length + (notPlaced.length === 1 ? " is" : " are") + " in your profile but couldn’t be placed, so add " + (notPlaced.length === 1 ? "it" : "them") + " by hand.";
  summary.textContent = text;

  for (const item of notPlaced.concat(notInProfile, transferable)) {
    const li = document.createElement("li");
    const label = item.term + (item.importance && item.importance !== "mentioned" ? " (" + item.importance + ")" : "");
    li.textContent = label + " ";
    li.appendChild(evidenceChip(item.status === "not_placed" ? "profile" : item.status === "transferable" ? "question" : "none"));
    li.appendChild(document.createTextNode(item.status === "not_placed" ? " — in your profile, but couldn’t be placed on the resume " : item.status === "transferable" ? " — your experience may be relevant" + (item.evidence ? ": " + item.evidence : "") : " "));
    if (item.status === "not_in_profile") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "entry-remove-btn";
      btn.textContent = "I have this — add to my profile";
      btn.addEventListener("click", () => prefillSkillFromTerm(item.term));
      li.appendChild(btn);
    }
    missingList.appendChild(li);
  }

  includedDetails.hidden = onResume.length === 0;
  const summaryEl = includedDetails.querySelector("summary");
  if (summaryEl) summaryEl.textContent = "On your resume (" + onResume.length + "): terms from the posting";
  for (const item of onResume.slice().sort(byRank)) {
    // A chip per term (required ones first); the evidence is on hover.
    const li = document.createElement("li");
    li.textContent = item.term;
    if (item.importance === "required") li.classList.add("term-chip-required");
    if (item.evidence) li.title = item.evidence;
    includedList.appendChild(li);
  }
}

// Editable suggestions (no AI): the candidate's OWN saved sentence about a supported term that could not be placed, offered as a new bullet
// under its role on this resume. They edit it, see the before and after, and add it to this resume only; nothing changes until they do, and
// "Undo" puts the resume back as it was built. Their saved roles and skills are never touched.
function suggestionsEls() {
  return {
    block: document.getElementById("job-suggestions-block"),
    list: document.getElementById("job-suggestions-list"),
    status: document.getElementById("job-suggestions-status"),
    undo: document.getElementById("job-suggestions-undo-btn"),
  };
}

// Suggestion scope (#280 audit, #509). A suggestion card, its Add button and the Undo button belong to ONE resume version and ONE account:
// the scope they were loaded for. A switch of resume, a rebuild, a reset or a change of account retires that scope. A retired scope shows no
// late answer and sends no change, so an old card or a slow response can never touch the resume now on screen.
let suggestionGeneration = 0;
let undoScope = null;

function currentPageAccount() {
  return typeof currentPageOwnerSub === "function" ? currentPageOwnerSub() : null;
}

function currentSuggestionScope() {
  return { gen: suggestionGeneration, resumeId: jobState.resumeVersionId, owner: currentPageAccount() };
}

// The page is still on the same resume and account the scope was made for. A change saved to that resume can be shown then, even if the
// suggestions were reloaded in the meantime (two Adds in flight, for example). A switch of resume or account means nothing here is shown.
function isSameResumeAndAccount(scope) {
  return !!scope && !!scope.owner && !!scope.resumeId && scope.resumeId === jobState.resumeVersionId && scope.owner === currentPageAccount();
}

// A card, or a load, from an earlier generation is retired: a reload of the same resume replaced it.
function isLiveSuggestionScope(scope) {
  return isSameResumeAndAccount(scope) && scope.gen === suggestionGeneration;
}

// A card for a resume or an account that is no longer on screen is taken off the page. Nothing is sent.
function retireSuggestionCard(card) {
  card.remove();
  suggestionsEls().status.textContent = "That suggestion was for a resume you are no longer viewing, so nothing was changed.";
}

function clearSuggestions() {
  suggestionGeneration += 1; // retires every scope handed out so far
  undoScope = null;
  const els = suggestionsEls();
  els.block.hidden = true;
  els.list.textContent = "";
  els.status.textContent = "";
  els.undo.hidden = true;
}

// Suggestion changes (Add, Undo) are sent ONE AT A TIME, in the order the person made them (#510, from the #509 audit). A change waits until the one
// before it has been answered, so the server's answers reach the page in the order the changes were saved: an older answer can never replace a newer
// one, and no committed edit is dropped. A change made while the page is idle is sent at once. A queued change checks its resume and account again
// when its turn comes, so nothing is sent for a resume or an account the page has left.
let suggestionChangeTail = null;
function queueSuggestionChange(task) {
  const run = suggestionChangeTail ? suggestionChangeTail.then(task) : task();
  const settled = run.then(() => undefined, () => undefined);
  suggestionChangeTail = settled;
  settled.then(() => { if (suggestionChangeTail === settled) suggestionChangeTail = null; });
  return run;
}

// Whether a card is still on the page (a reload of the suggestions removes the cards it replaced).
function suggestionCardIsShown(card) {
  return Array.from(suggestionsEls().list.children).includes(card);
}

async function loadSuggestions(message) {
  clearSuggestions();
  const scope = currentSuggestionScope();
  if (!scope.resumeId) return;
  let data;
  try {
    const res = await authedFetch("/api/career/resume-versions/" + scope.resumeId + "/suggestions");
    if (!res.ok) return; // suggestions are optional: a failure leaves the resume exactly as built
    data = await res.json();
  } catch (err) {
    return;
  }
  // A late answer for a resume, or an account, the page has left is dropped: it is never shown under the resume now on screen.
  if (!isLiveSuggestionScope(scope)) return;
  renderSuggestions(scope, data.suggestions || [], data.applied || [], message);
}

function renderSuggestions(scope, items, applied, message) {
  const els = suggestionsEls();
  els.list.textContent = "";
  undoScope = applied.length ? scope : null;
  els.undo.hidden = applied.length === 0;
  els.block.hidden = items.length === 0 && applied.length === 0;
  els.status.textContent = message || (applied.length ? applied.length + (applied.length === 1 ? " bullet was" : " bullets were") + " added from your suggestions." : "");
  items.forEach((s) => els.list.appendChild(suggestionCard(s, scope)));
}

function suggestionCard(s, scope) {
  const card = document.createElement("div");
  card.className = "question-card suggestion-card";

  const title = document.createElement("p");
  title.style.fontWeight = "600";
  title.textContent = s.term + (s.importance && s.importance !== "mentioned" ? " (" + s.importance + ")" : "");
  card.appendChild(title);

  const source = document.createElement("p");
  source.className = "hint";
  source.textContent = "From your " + s.role + (s.organization ? " role at " + s.organization : " role") + ": “" + s.source_sentence + "”";
  card.appendChild(source);

  const label = document.createElement("label");
  label.className = "field";
  label.innerHTML = "<span>Wording to add (you can edit it)</span>";
  const text = document.createElement("textarea");
  text.className = "suggestion-text";
  text.rows = 2;
  text.value = s.suggested_text;
  label.appendChild(text);
  card.appendChild(label);

  const preview = document.createElement("details");
  preview.open = true;
  preview.className = "suggestion-preview";
  const summary = document.createElement("summary");
  summary.textContent = "Before and after, under " + s.role;
  preview.appendChild(summary);
  const grid = document.createElement("div");
  grid.className = "suggestion-compare";
  const column = (heading) => {
    const box = document.createElement("div");
    const h = document.createElement("p");
    h.className = "suggestion-compare-head";
    h.textContent = heading;
    const ul = document.createElement("ul");
    box.appendChild(h);
    box.appendChild(ul);
    grid.appendChild(box);
    return ul;
  };
  const beforeList = column("Before");
  const afterList = column("After (1 change)");
  (s.before_bullets.length ? s.before_bullets : ["(no bullets under this role yet)"]).forEach((b) => {
    beforeList.appendChild(Object.assign(document.createElement("li"), { textContent: b }));
    afterList.appendChild(Object.assign(document.createElement("li"), { textContent: b }));
  });
  const added = document.createElement("li");
  added.className = "suggestion-new";
  added.textContent = text.value;
  afterList.appendChild(added);
  text.addEventListener("input", () => { added.textContent = text.value; });
  preview.appendChild(grid);
  card.appendChild(preview);

  const error = document.createElement("p");
  error.className = "error-message";
  error.setAttribute("role", "alert");
  error.hidden = true;
  card.appendChild(error);

  const actions = document.createElement("div");
  actions.className = "suggestion-actions";
  const add = document.createElement("button");
  add.type = "button";
  add.className = "btn-primary";
  add.textContent = "Add to this resume";
  const skip = document.createElement("button");
  skip.type = "button";
  skip.className = "btn-secondary";
  skip.textContent = "Not for this resume";
  actions.appendChild(add);
  actions.appendChild(skip);
  card.appendChild(actions);

  skip.addEventListener("click", () => {
    card.remove();
    const els = suggestionsEls();
    els.status.textContent = "Left “" + s.term + "” off. Nothing was changed.";
    els.block.hidden = els.list.children.length === 0 && els.undo.hidden;
  });
  add.addEventListener("click", async () => {
    error.hidden = true;
    // A card for a resume or an account that is no longer on screen changes nothing: nothing is sent.
    if (!isLiveSuggestionScope(scope)) {
      retireSuggestionCard(card);
      return;
    }
    // The wording is the one on the card when Add is pressed (#512). The change can wait behind an earlier one, so the box is read-only
    // until the change is answered: what the card shows is what gets saved.
    const wording = text.value.trim();
    add.disabled = true;
    text.readOnly = true;
    try {
      await queueSuggestionChange(async () => {
        // The change waits for the changes before it. If the page has moved to another resume or account by then, nothing is sent.
        if (!isSameResumeAndAccount(scope)) {
          retireSuggestionCard(card);
          return;
        }
        const res = await authedFetch("/api/career/resume-versions/" + scope.resumeId + "/suggestions/apply", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ choices: [{ term: s.term, experience_index: s.experience_index, text: wording }] }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(formatErrorDetail(err.detail, "Couldn’t add that wording (" + res.status + ")."));
        }
        const data = await res.json();
        // The wording was saved to the resume this card was for. If the page has moved to another resume or account, nothing is shown here.
        if (!isSameResumeAndAccount(scope)) return;
        jobState.tailoredResumeData = data.resume_data;
        jobResultChanged(); // (#615) the same version now has new content
        renderTermReport(data.resume_data.term_report || []);
        await loadSuggestions("Added “" + s.term + "” wording under " + s.role + ". Your saved roles and skills were not changed.");
        announceJob("Added to this resume.");
      });
    } catch (err) {
      if (!isSameResumeAndAccount(scope)) return;
      const message = err.message || "Couldn’t add that wording.";
      // The list was reloaded while this change waited, so the card is gone: the message goes to the status line instead.
      if (!suggestionCardIsShown(card)) {
        suggestionsEls().status.textContent = message;
        return;
      }
      error.textContent = message;
      error.hidden = false;
      add.disabled = false;
      text.readOnly = false;
      focusJob(add);
    }
  });
  return card;
}

document.getElementById("job-suggestions-undo-btn").addEventListener("click", async () => {
  const btn = document.getElementById("job-suggestions-undo-btn");
  const scope = undoScope;
  // Undo acts only on the resume whose suggestions are on screen. If that has changed, nothing is undone.
  if (!isLiveSuggestionScope(scope)) {
    suggestionsEls().status.textContent = "Your resume changed, so nothing was undone. Nothing was changed.";
    return;
  }
  btn.disabled = true;
  try {
    // Waits for any change still being saved, so the undo is answered after it (#510).
    await queueSuggestionChange(async () => {
      if (!isSameResumeAndAccount(scope)) {
        suggestionsEls().status.textContent = "Your resume changed, so nothing was undone. Nothing was changed.";
        return;
      }
      const res = await authedFetch("/api/career/resume-versions/" + scope.resumeId + "/suggestions/undo", { method: "POST" });
      if (!res.ok) throw new Error("Couldn’t undo that (" + res.status + ").");
      const data = await res.json();
      // Undone on the resume it was for. If the page has moved to another resume or account, nothing is shown here.
      if (!isSameResumeAndAccount(scope)) return;
      jobState.tailoredResumeData = data.resume_data;
      jobResultChanged(); // (#615) the same version is back to its earlier content
      renderTermReport(data.resume_data.term_report || []);
      await loadSuggestions("Undone: your resume is back as it was built.");
      announceJob("Undone.");
    });
  } catch (err) {
    if (!isSameResumeAndAccount(scope)) return;
    suggestionsEls().status.textContent = err.message || "Couldn’t undo that.";
  } finally {
    btn.disabled = false;
  }
});

// A rough letter grade for how much of the posting's key terms are on the
// resume - deliberately a band, not a precise score. Required terms count
// 3x, preferred 2x, others 1x. Terms the profile can't honestly support
// count as misses (that's the point: they should stay off the resume).
const MATCH_GRADES = [
  { min: 90, letter: "A", band: "90%+", title: "Strong match", text: "Nearly every key term in the posting is on your resume." },
  { min: 80, letter: "B", band: "80–89%", title: "Good match", text: "Most key terms are on your resume. A few are missing; see below." },
  { min: 70, letter: "C", band: "70–79%", title: "Fair match", text: "Many key terms are on your resume, but several the posting asks for are not." },
  { min: 0, letter: "D", band: "under 70%", title: "Weak match", text: "A lot of what the posting asks for isn’t on this resume yet. Check the list below for terms you can honestly add." },
];

function computeMatchGrade(report) {
  const weight = { required: 3, preferred: 2, mentioned: 1 };
  let got = 0;
  let total = 0;
  for (const r of report) {
    if (r.status === "wording_unused" || r.status === "alternative_met") continue;
    const w = weight[r.importance] ?? 1;
    total += w;
    if (r.status === "on_resume") got += w;
  }
  if (total === 0) return null;
  const pct = Math.round((got / total) * 100);
  return { pct, ...MATCH_GRADES.find((g) => pct >= g.min) };
}

function renderMatchGrade(report, ats) {
  const block = document.getElementById("job-match-grade-block");
  const grade = report && report.length ? computeMatchGrade(report) : null;
  block.hidden = !grade;
  block.className = "match-grade" + (grade ? " match-grade-" + grade.letter.toLowerCase() : "");
  if (!grade) return;
  document.getElementById("job-match-grade-letter").textContent = grade.letter;
  document.getElementById("job-match-grade-title").textContent = grade.title + " (" + grade.band + " of key terms)";
  document.getElementById("job-match-grade-explain").textContent = grade.text;
  // The scanner-style number: every posting term counts equally, including ones your profile doesn't support.
  const atsLine = document.getElementById("job-ats-line");
  atsLine.hidden = !(ats && ats.total);
  if (ats && ats.total) {
    atsLine.textContent = "ATS-style score: " + ats.pct + "% (" + ats.found + " of " + ats.total + " posting terms appear on this resume). Outside scanners such as Jobscan count every term the posting uses, even ones you can’t honestly claim, so this is the number to compare with them.";
  }
  document.getElementById("job-match-grade-note").textContent =
    "Based on the key terms we found in this posting and what your profile honestly supports. Other scoring tools may pick different terms, and terms you don’t have should stay off.";
}

// Shows which roles kept their full bullets and which were shortened to one
// line, so the candidate can tell if the builder guessed relevance wrong.
function renderRoleSelection(selection) {
  const block = document.getElementById("job-role-selection-block");
  const list = document.getElementById("job-role-selection-list");
  list.textContent = "";
  block.hidden = selection.length === 0;
  for (const item of selection) {
    const li = document.createElement("li");
    const label = item.treatment === "omitted" ? "left off" : "kept with key bullets";
    li.textContent = (item.title || "") + (item.organization ? " — " + item.organization : "") + ": " + label + (item.reason ? " (" + item.reason + ")" : "");
    list.appendChild(li);
  }
}

// "I applied for this job": the app can't know the candidate applied, so this is
// their own one-click entry into the application tracker (applications.js).
// One line when the truth checks left statements out of the resume; the wording and the count come from the server.
// Lines held back for the candidate's confirmation are listed word for word, so nothing the candidate said is lost, and they are not
// shown as verified.
function renderTruthNotice(notice) {
  showTruthNotice("job-truth", notice);
}

// The same notice on either finished resume. Its element ids start with `prefix`: "job-truth" or, for the general resume, "general-truth".
function showTruthNotice(prefix, notice) {
  const el = document.getElementById(prefix + "-notice");
  if (!el) return;
  const message = notice && notice.count > 0 && typeof notice.message === "string" ? notice.message : "";
  const held = notice && Array.isArray(notice.held) ? notice.held.filter((h) => h && typeof h.text === "string" && h.text) : [];
  const heldMessage = held.length && typeof notice.held_message === "string" ? notice.held_message : "";
  const show = (id, text) => {
    const node = document.getElementById(id);
    if (node) { node.textContent = text; node.hidden = !text; }
  };
  show(prefix + "-message", message);
  show(prefix + "-held-message", heldMessage);
  const restoredMessage = notice && typeof notice.restored_message === "string" ? notice.restored_message : "";
  show(prefix + "-restored-message", restoredMessage);
  const list = document.getElementById(prefix + "-held");
  if (list) {
    list.textContent = "";
    if (heldMessage) {
      for (const h of held) {
        const li = document.createElement("li");
        li.textContent = h.said ? h.text + " (you wrote: “" + h.said + "”)" : h.text;
        list.appendChild(li);
      }
    }
    list.hidden = !heldMessage;
  }
  // What the provenance check changed: lines put back to the candidate's own words for that role, or left out, and why.
  const prov = notice && notice.provenance && notice.provenance.count > 0 ? notice.provenance : null;
  const provMessage = prov && typeof prov.message === "string" ? prov.message : "";
  show(prefix + "-provenance-message", provMessage);
  const provList = document.getElementById(prefix + "-provenance");
  if (provList) {
    provList.textContent = "";
    if (provMessage) {
      for (const item of Array.isArray(prov.items) ? prov.items : []) {
        const li = document.createElement("li");
        li.textContent = "“" + item.text + "”: " + item.change + " (" + item.why + ")";
        provList.appendChild(li);
      }
    }
    provList.hidden = !provMessage;
  }
  // (#730) Saved service that could not be matched to a job, or could not be read.
  const serviceMessage = notice && typeof notice.service_message === "string" ? notice.service_message : "";
  show(prefix + "-service-message", serviceMessage);
  const serviceList = document.getElementById(prefix + "-service");
  if (serviceList) {
    serviceList.textContent = "";
    const items = serviceMessage && Array.isArray(notice.service_items) ? notice.service_items.filter((i) => typeof i === "string" && i) : [];
    for (const item of items) {
      const li = document.createElement("li");
      li.textContent = item;
      serviceList.appendChild(li);
    }
    serviceList.hidden = !items.length;
  }
  el.hidden = !(message || heldMessage || restoredMessage || provMessage || serviceMessage);
}

function resetAppliedBlock() {
  document.getElementById("job-applied-form").hidden = true;
  document.getElementById("job-applied-msg").hidden = true;
  const btn = document.getElementById("job-applied-btn");
  btn.disabled = false;
  btn.hidden = false;
}

document.getElementById("job-applied-btn").addEventListener("click", (event) => {
  const fromKeyboard = jobKeyboardPress(event); // read before this button is hidden below
  // The comparison's label is usually "Job Title at Company": split it as a starting point.
  const label = jobState.jobTitle || "";
  const at = label.lastIndexOf(" at ");
  document.getElementById("job-applied-title").value = at > 0 ? label.slice(0, at) : label;
  document.getElementById("job-applied-company").value = at > 0 ? label.slice(at + 4) : "";
  document.getElementById("job-applied-date").value = todayIso();
  // A saved job's application takes its title and employer from the saved link, so those two fields are not editable there.
  const linkedApplication = !!jobState.opportunityId;
  document.getElementById("job-applied-title").disabled = linkedApplication;
  document.getElementById("job-applied-company").disabled = linkedApplication;
  document.getElementById("job-applied-form").hidden = false;
  document.getElementById("job-applied-btn").hidden = true;
  if (fromKeyboard) focusJob(document.getElementById("job-applied-title"));
});

document.getElementById("job-applied-cancel-btn").addEventListener("click", () => {
  resetAppliedBlock();
  focusJob(document.getElementById("job-applied-btn"));
});

document.getElementById("job-applied-save-btn").addEventListener("click", async () => {
  const msg = document.getElementById("job-applied-msg");
  const saveBtn = document.getElementById("job-applied-save-btn");
  saveBtn.disabled = true;
  try {
    if (jobState.opportunityId) {
      // C-52: a comparison started from a saved link is recorded through that link, which checks the approved resume.
      await recordSavedJobApplication(jobState.opportunityId, document.getElementById("job-applied-date").value || null);
      document.getElementById("job-applied-form").hidden = true;
      msg.textContent = "Recorded for this saved job. It is now in your tracker, and you can add a follow-up date on the saved link.";
    } else {
      await addApplication({
        job_title: document.getElementById("job-applied-title").value,
        company: document.getElementById("job-applied-company").value,
        applied_on: document.getElementById("job-applied-date").value || null,
        scan_history_id: jobState.scanHistoryId,
        resume_version_id: jobState.resumeVersionId,
      });
      document.getElementById("job-applied-form").hidden = true;
      msg.textContent = "Added to your tracker. Find it under Applications in your Career Snapshot, and update it when you hear back.";
    }
  } catch (err) {
    msg.textContent = err.message || "Couldn’t add that application.";
  } finally {
    msg.hidden = false;
    saveBtn.disabled = false;
    focusJob(msg); // the saved or failed message is read when it gets focus; the form is still below it after a failure
  }
});

document.getElementById("job-download-btn").addEventListener("click", async () => {
  const button = document.getElementById("job-download-btn");
  const messageEl = document.getElementById("job-download-msg");
  clearResumeDownloadMessage(messageEl);
  if (!jobState.tailoredResumeData) {
    showResumeDownloadMessage(messageEl, RESUME_NOT_READY_MESSAGE);
    return;
  }
  // (#614) Nothing is downloaded without a verified account. The file name, the saved version and the request body are read here, before the
  // first await. Every reply after an await must still belong to this account and job before it is saved, marked or shown.
  const owner = currentPageAccount();
  if (owner === null) {
    showResumeDownloadMessage(messageEl, JOB_DOWNLOAD_SIGN_IN_MESSAGE);
    return;
  }
  const snap = jobRequestSnapshot(owner);
  const versionId = jobState.resumeVersionId;
  const result = jobState.tailoredResumeData; // (#615) the exact result this file is made from
  const template = document.getElementById("job-resume-template").value;
  const resultGen = jobResultGen;
  const fileName = resumeFileName(jobState.tailoredResumeData.name, jobState.jobTitle);
  const ticket = ++jobDownloadTicket;
  // (#615) Current only while the same saved version, result, and template are on the page, and no newer download or change has moved on.
  const isCurrent = () => ticket === jobDownloadTicket && jobRequestIsCurrent(snap) && resultGen === jobResultGen
    && jobState.resumeVersionId === versionId && jobState.tailoredResumeData === result
    && document.getElementById("job-resume-template").value === template;
  button.disabled = true;
  try {
    const res = await authedFetch("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resume_data: jobState.tailoredResumeData, ats_mode: false, template: document.getElementById("job-resume-template").value }),
    });
    if (!isCurrent()) return;
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      if (!isCurrent()) return;
      throw new Error(formatErrorDetail(err.detail, `Request failed (${res.status})`));
    }
    const blob = await res.blob();
    if (!isCurrent()) return; // (#614) a file for another job or account is never saved under this job's name
    saveResumeBlob(blob, fileName);
    if (versionId) markResumeDownloaded(versionId, owner, resultGen);
  } catch (err) {
    // the message sits under the button; nothing on the page is cleared, so the same button can simply be pressed again
    if (!isCurrent()) return; // (#614) a late error is not written into another job's download message
    showResumeDownloadMessage(messageEl, resumeDownloadErrorText(err));
  } finally {
    // (#614) Only the newest download may re-enable the button, so an older one cannot free a control that a newer download still holds
    if (ticket === jobDownloadTicket) button.disabled = false;
  }
});

// (#615) The person changes the download menu: a download still out for the earlier template is retired, and its file is not saved.
document.getElementById("job-resume-template").addEventListener("change", jobResultChanged);

// (#616) The server's confirmation reply (backend/career/routes.py, mark_resume_version_downloaded): HTTP 200 with {"downloaded_at": "<ISO 8601
// time>"}. The server writes a UTC offset, and the first confirmation is kept, so a repeat returns the same time. Only that shape is written
// to the page. Calendar dates and clock times are checked here, because Date.parse would roll 2026-02-30 over to March 2.
const ISO_TIME_WITH_OFFSET = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-](\d{2}):(\d{2}))$/;
function confirmedDownloadedAt(data) {
  const value = data !== null && typeof data === "object" ? data.downloaded_at : undefined;
  const m = typeof value === "string" ? ISO_TIME_WITH_OFFSET.exec(value) : null;
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const dateOk = month >= 1 && month <= 12 && new Date(Date.UTC(year, month - 1, day)).getUTCDate() === day;
  const timeOk = hour <= 23 && minute <= 59 && second <= 59;
  const offsetOk = m[8] === undefined || (Number(m[8]) <= 23 && Number(m[9]) <= 59);
  return dateOk && timeOk && offsetOk ? value : null;
}

// Tells the server that a saved resume reached the browser, then refreshes the dashboard so a finished job leaves the
// Continue Your Application line at once. If the confirmation fails, the job stays on the line until the next download.
// (#614) The confirmation belongs to the account that downloaded the file: nothing is sent or refreshed once the page is another account's.
// (#618) stillCurrent (optional) is the caller's own check that its page state has not changed (the history page's lock generation). It is
// checked after each await, so a confirmation that arrives after a lock or an account change writes nothing.
async function markResumeDownloaded(id, owner, resultGen, stillCurrent = null) {
  if (owner === null || owner !== currentPageAccount() || (stillCurrent !== null && !stillCurrent())) return;
  try {
    const res = await authedFetch("/api/career/resume-versions/" + id + "/downloaded", { method: "POST" });
    if (res.status !== 200) return; // (#617) the confirmation contract is HTTP 200 exactly: a refusal, a missing version, a schema notice, or any other 2xx confirms nothing
    const body = await res.json();
    if (stillCurrent !== null && !stillCurrent()) return; // (#618) a lock or an account change while the confirmation was out: nothing is written
    const downloadedAt = confirmedDownloadedAt(body); // (#616) an empty, malformed, or invalid reply confirms nothing
    if (downloadedAt === null) return; // (#616) fail closed: the tracker keeps its last confirmed state and the dashboard is not refreshed
    if (owner !== currentPageAccount()) return; // (#614) a late confirmation does not change another account's dashboard
    // (#615) The handoff (the file saved to the browser) was confirmed while this version and result were on the page. The server confirmation
    // comes later: if the page has changed the result since, the server keeps it, but this page does not show the newer content as downloaded.
    // (#617) resultGen is null for the history page, which shows no job result; the account and version checks above still apply to it.
    if (resultGen !== null && resultGen !== jobResultGen) return;
    const entry = (typeof allResumeVersions !== "undefined" ? allResumeVersions : []).find((r) => r.id === id);
    if (entry) entry.downloaded_at = downloadedAt;
    if (typeof updateDashboardSummary === "function") updateDashboardSummary();
  } catch (_) {
    // (#616) also the path for a reply that is not JSON: nothing is written, and the job stays on the line until a later download is confirmed
  }
}

function resetJobTarget() {
  retireJobTarget();
  jobState.jobDescription = "";
  jobState.categories = [];
  jobState.history = [];
  jobState.roundNumber = 1;
  jobState.discoveredFacts = [];
  jobState.matchReport = null;
  jobState.tailoredResumeData = null;
  jobState.scanHistoryId = null;
  jobState.jobFit = null;
  jobFitBaseline = null;
  jobFitSeq += 1;
  jobState.jobTitle = "";
  jobState.resumeVersionId = null;
  clearOpportunityContext();
  resetAppliedBlock();
  renderJobFit(null);
  document.getElementById("job-fit-after").hidden = true;
  renderRoleSelection([]);
  renderTermReport([]);
  clearSuggestions();
  renderMatchGrade([]);
  showKeywordNote("");
  keywordTerms = [];
  document.getElementById("job-description-input").value = "";
  document.getElementById("job-build-name").value = "";
  document.getElementById("job-build-contact").value = "";
  hideAllJobStates();
  document.getElementById("job-skipped-note").hidden = true;
  jobTargetEmpty.hidden = false;
  announceJob("");
  focusJob(document.getElementById("job-target-add-btn"));
}

document.getElementById("job-start-over-btn").addEventListener("click", resetJobTarget);
document.getElementById("job-match-new-btn").addEventListener("click", resetJobTarget);

// "Skip this job": mark the saved comparison as skipped (it stays under Skipped jobs in the "See your progress" card and can be brought back), then go
// back to the empty Current Job Target, so it no longer shows up as "Continue" or as an unfinished resume.
document.getElementById("job-skip-job-btn").addEventListener("click", async () => {
  const btn = document.getElementById("job-skip-job-btn");
  const errorEl = document.getElementById("job-skip-error");
  errorEl.hidden = true;
  const id = jobState.scanHistoryId;
  const title = jobState.jobTitle;
  // (#625) The skip belongs to the verified account and the job on screen when it is pressed. A page with no verified account sends nothing.
  const owner = currentPageAccount();
  if (owner === null) return;
  const snap = jobRequestSnapshot(owner);
  let resetGen = null; // (#625) set once this skip has reset the page: from then on only a later change of job makes a reply stale
  btn.disabled = true;
  try {
    if (id) {
      const res = await authedFetch("/api/career/scan-history/" + id + "/skip", { method: "POST" });
      if (!jobRequestIsCurrent(snap)) {
        // (#625) The skip was saved for the job the member left. The job now on screen is not reset and shows no message.
        await refreshForStaleSave(snap, typeof loadScanHistory === "function" ? loadScanHistory : null);
        return;
      }
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(formatErrorDetail(err.detail, `Couldn’t skip this job (${res.status})`));
      }
    }
    if (!jobRequestIsCurrent(snap)) return;
    resetJobTarget();
    resetGen = jobTargetGen;
    if (typeof loadScanHistory === "function") await loadScanHistory();
    restoreCurrentJobTarget();
    if (jobTargetGen !== resetGen) return; // (#625) another job was opened while the Activity list reloaded: no note about the skipped one
    const note = document.getElementById("job-skipped-note");
    note.textContent = "Skipped" + (title ? " \u201c" + title + "\u201d" : "") + ". You’ll find it under Skipped jobs lower on this page if you change your mind.";
    note.hidden = false;
    announceJob(note.textContent);
  } catch (err) {
    const stale = resetGen === null ? !jobRequestIsCurrent(snap) : jobTargetGen !== resetGen;
    if (stale) return; // (#625) a stale error is not shown and moves no focus
    errorEl.textContent = err.message || "Something went wrong. Please try again.";
    errorEl.hidden = false;
    focusJob(btn);
  } finally {
    btn.disabled = false;
  }
});

// Restores the dashboard's "Current Job Target" to the most recent real
// job comparison on page load, instead of always starting back at the
// empty "+ Add a job" state - the comparison itself was already saved to
// scan history the moment it ran, so the dashboard should reflect that
// rather than pretending it never happened. Reads allScanHistory, a
// shared global populated by history.js's loadScanHistory() (loaded
// before this file), rather than fetching it again here.
function restoreCurrentJobTarget() {
  // The dashboard opens clean. The last comparison is kept, one click away,
  // instead of taking over the page on every refresh.
  const btn = document.getElementById("job-resume-last-btn");
  const latest = (typeof allScanHistory !== "undefined" ? allScanHistory : []).find((s) => s.scan_type === "job_comparison" && !(s.result_data && s.result_data.skipped));
  if (!latest || !latest.result_data || !latest.result_data.match_report) {
    btn.hidden = true;
    syncDashboardContinue(null);
    return;
  }
  // The button says "Continue comparison" (short, and it cannot be mistaken for the application tracker). The job it reopens is still
  // named for screen readers (aria-label, which starts with the visible words) and on hover (title).
  btn.textContent = "Continue comparison";
  btn.setAttribute("aria-label", latest.job_title ? "Continue comparison: " + latest.job_title : "Continue comparison");
  btn.title = latest.job_title || "";
  btn.onclick = () => openJobTarget(latest);
  btn.hidden = false;
  syncDashboardContinue(latest);
}

// (#657, item 3) The dashboard has its own "Continue comparison" button in My Job Search, above the Discover card, so a saved comparison is
// reachable from the dashboard, including right after sign-in (showProfileStep calls restoreCurrentJobTarget once the scan history has
// loaded). It reopens the same comparison as openSavedScanReport (history.js): the card, the report, and focus on its heading. It is shown
// only while the Discover card is closed, so it never replaces a job the member is working on. The card's close button calls
// restoreCurrentJobTarget again, which brings it back.
function syncDashboardContinue(latest) {
  const dashBtn = document.getElementById("dashboard-continue-btn");
  if (!dashBtn) return;
  const card = document.getElementById("job-card");
  const recoverable = !!(latest && latest.result_data && latest.result_data.match_report);
  if (!recoverable || !card || !card.hidden) {
    dashBtn.hidden = true;
    return;
  }
  dashBtn.textContent = "Continue comparison";
  dashBtn.setAttribute("aria-label", latest.job_title ? "Continue comparison: " + latest.job_title : "Continue comparison");
  dashBtn.title = latest.job_title || "";
  dashBtn.onclick = () => {
    // (#659) Refused while a job is open, and for a comparison that is no longer in this page's history (a binding left from an earlier
    // account). Matched by its server id, because a history reload replaces the objects. Either way the button hides; it returns when the card closes.
    dashBtn.hidden = true;
    const current = typeof allScanHistory !== "undefined" && Array.isArray(allScanHistory) && allScanHistory.some((s) => s && s.id === latest.id);
    if (!card.hidden || !current) return;
    openSavedScanReport(latest); // the card is about to open; the button returns when it closes
  };
  dashBtn.hidden = false;
}

// Saved-link handoff (C-52). The posting text is pasted by the member: this app never fetches a saved link.
// The saved link only supplies the context shown above the paste box and the link that the resume approval is recorded on.
function startJobFromOpportunity(item) {
  if (!item || !item.id) return;
  // Start clean: nothing from a previous comparison (pasted posting, match, build, approval) may carry over.
  resetJobTarget();
  jobState.opportunityId = item.id;
  const ctx = document.getElementById("job-opportunity-context");
  ctx.textContent = "Comparing for your saved link: " + item.title + (item.employer ? " at " + item.employer : "") +
    ". Paste the job description from the employer’s page below.";
  ctx.hidden = false;
  hideAllJobStates();
  jobTargetEmpty.hidden = true;
  jobInputState.hidden = false;
  document.getElementById("job-description-input").focus();
  jobStepStarted(jobInputState);
}

function clearOpportunityContext() {
  jobState.opportunityId = null;
  const ctx = document.getElementById("job-opportunity-context");
  if (ctx) { ctx.textContent = ""; ctx.hidden = true; }
  const box = document.getElementById("job-opportunity-approval");
  if (box) box.hidden = true;
  const status = document.getElementById("job-opportunity-approval-status");
  if (status) status.textContent = "";
}

function showOpportunityApproval() {
  const box = document.getElementById("job-opportunity-approval");
  if (!box) return;
  box.hidden = !(jobState.opportunityId && jobState.resumeVersionId);
  document.getElementById("job-opportunity-approval-status").textContent = "";
}

document.getElementById("job-opportunity-approve-btn").addEventListener("click", async () => {
  const status = document.getElementById("job-opportunity-approval-status");
  status.textContent = "Saving the approval...";
  const message = await approveOpportunityResume(jobState.opportunityId, jobState.resumeVersionId);
  status.textContent = message;
});

// Records the application for a saved job through the saved-link route. The server refuses it unless a resume is approved
// for that job and the approval is still current; the check here only gives a clearer message earlier.
async function recordSavedJobApplication(opportunityId, appliedOn) {
  // Read the link again first, so the check uses the approval as it is now (another tab may have changed it).
  if (typeof loadOpportunities === "function") await loadOpportunities();
  const items = typeof allOpportunities !== "undefined" ? allOpportunities : [];
  const item = items.find((o) => o.id === opportunityId);
  if (item && (!item.approval || item.approval.status !== "current")) {
    throw new Error("Approve the resume for this saved job before you record the application.");
  }
  const res = await authedFetch("/api/career/opportunities/" + opportunityId + "/record-application", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ applied_on: appliedOn }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(formatErrorDetail(err.detail, "The application was not recorded."));
  }
  const data = await res.json();
  if (typeof allOpportunities !== "undefined" && data.opportunity) {
    allOpportunities = allOpportunities.map((o) => (o.id === opportunityId ? data.opportunity : o));
    if (typeof renderOpportunities === "function") renderOpportunities();
  }
  return data;
}

function openJobTarget(latest) {
  retireJobTarget(); // a reply still out for the job being left, or for this same job before it was reopened, is not applied (#525)
  clearOpportunityContext();
  const data = latest.result_data;
  if (data.opportunity_id) {
    // The comparison was started from a saved link: keep that link for approval and for recording the application.
    const items = typeof allOpportunities !== "undefined" ? allOpportunities : [];
    const linked = items.find((o) => o.id === data.opportunity_id);
    jobState.opportunityId = data.opportunity_id;
    const ctx = document.getElementById("job-opportunity-context");
    ctx.textContent = "Comparing for your saved link" + (linked ? ": " + linked.title + (linked.employer ? " at " + linked.employer : "") : "") + ".";
    ctx.hidden = false;
  }
  jobState.jobDescription = data.job_description || "";
  jobState.matchReport = data.match_report;
  jobState.categories = data.categories || [];
  jobState.history = savedListOrEmpty(data.qa_history);
  jobState.roundNumber = 1;
  jobState.discoveredFacts = [];
  jobState.scanHistoryId = latest.id;
  // (#614) A resume built for the job being left is not this job's file or saved version, so a download can only use this job's own build.
  jobState.tailoredResumeData = null;
  jobState.resumeVersionId = null;
  jobResultChanged(); // (#615) the resume built for the job being left is no longer this job's result
  currentJobQuestions = savedListOrEmpty(data.questions);

  renderJobMatch(jobState.matchReport);
  jobState.jobFit = data.job_fit || null;
  jobFitBaseline = jobState.jobFit;
  jobFitSeq += 1;
  jobState.jobTitle = latest.job_title || data.job_title || "";
  renderJobFit(jobState.jobFit);
  hideAllJobStates();
  jobMatchState.hidden = false;
  jobStepDone("Job comparison ready.");
}
