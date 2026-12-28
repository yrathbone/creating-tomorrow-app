// Resume-driven Career Profile ingestion: upload -> extract roles -> the
// same discovery-interview loop Elevate uses (elevate.js's own pattern,
// mirrored here rather than reinvented) -> review/edit -> save. Relies on
// authedFetch()/currentAccessToken/loadExperiences() from login.js, and
// startProcessingState()/stopProcessingState() from loading.js - all
// loaded before this file in login.html.

const resumeState = {
  roles: [],
  education: [],
  certifications: [],
  categories: [],
  history: [],
  roundNumber: 1,
  discoveredFacts: [],
  skills: [],
};
let currentResumeQuestions = [];
const RESUME_MAX_ROUNDS = 4;

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showResumeError(el, message) {
  el.textContent = message;
  el.hidden = false;
}

// Matches newly extracted resume data against what’s already in the
// profile (allExperiences/allEducation/allCertifications, from login.js)
// so uploading another resume consolidates into the same roles instead of
// creating duplicates every time. Heuristic, not exact - always shown as
// an editable dropdown so the candidate has final say, never applied
// silently.
function normalizeKey(s) {
  return (s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// Shared fuzzy scorer for two normalized strings - exact match scores
// highest, then substring containment (handles phrasing like "Treasury
// Management Officer - HHN" vs "Treasury Management Officer" or
// "Google Project Management (Professional Certificate)" vs "Google
// Project Management"), then significant word overlap. 0 means no
// meaningful similarity.
function fuzzyTextScore(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 3;
  if (a.includes(b) || b.includes(a)) return 2;
  const aWords = new Set(a.split(" ").filter(Boolean));
  const overlap = b.split(" ").filter((w) => w && aWords.has(w)).length;
  return overlap >= 2 ? 1 : 0;
}

function findBestExperienceMatch(role) {
  const newOrg = normalizeKey(role.organization);
  const newTitle = normalizeKey(role.title);
  if (!newOrg) return null;
  let best = null;
  let bestScore = 0;
  for (const existing of allExperiences) {
    if (normalizeKey(existing.organization) !== newOrg) continue;
    const score = fuzzyTextScore(normalizeKey(existing.title), newTitle);
    if (score > bestScore) { bestScore = score; best = existing; }
  }
  return bestScore > 0 ? best : null;
}

function findBestEducationMatch(entry) {
  const newInstitution = normalizeKey(entry.institution);
  if (!newInstitution) return null;
  const newDegree = normalizeKey(entry.degree);
  let best = null;
  let bestScore = 0;
  for (const existing of allEducation) {
    if (normalizeKey(existing.institution) !== newInstitution) continue;
    const existingDegree = normalizeKey(existing.degree);
    // Institution alone isn't enough - the same school can genuinely have
    // several distinct real degrees (this is exactly the bug that caused
    // duplicate-looking-but-actually-different UMGC entries to collide).
    // If either side is missing a degree, treat institution match as
    // weakly sufficient rather than losing the match entirely.
    const score = (!newDegree || !existingDegree) ? 1 : fuzzyTextScore(existingDegree, newDegree);
    if (score > bestScore) { bestScore = score; best = existing; }
  }
  return bestScore > 0 ? best : null;
}

function findBestCertificationMatch(entry) {
  const newName = normalizeKey(entry.name);
  if (!newName) return null;
  let best = null;
  let bestScore = 0;
  for (const existing of allCertifications) {
    const score = fuzzyTextScore(normalizeKey(existing.name), newName);
    if (score > bestScore) { bestScore = score; best = existing; }
  }
  return bestScore > 0 ? best : null;
}

// Builds the "which existing record is this?" dropdown used on every
// role/education/certification review card. onChange receives the
// selected existing id, or null for "add as new".
function makeMatchSelect(existingOptions, bestMatch, onChange) {
  const label = document.createElement("label");
  label.className = "field";
  const span = document.createElement("span");
  span.textContent = "This is:";
  const select = document.createElement("select");

  const newOption = document.createElement("option");
  newOption.value = "";
  newOption.textContent = "➕ Add as a new entry";
  select.appendChild(newOption);

  for (const opt of existingOptions) {
    const option = document.createElement("option");
    option.value = String(opt.id);
    option.textContent = opt.label;
    select.appendChild(option);
  }

  select.value = bestMatch ? String(bestMatch.id) : "";
  onChange(select.value ? Number(select.value) : null);
  select.addEventListener("change", () => {
    onChange(select.value ? Number(select.value) : null);
  });

  label.appendChild(span);
  label.appendChild(select);
  return label;
}

function makeTextField(labelText, value, onInput) {
  const label = document.createElement("label");
  label.className = "field";
  const span = document.createElement("span");
  span.textContent = labelText;
  const input = document.createElement("input");
  input.type = "text";
  input.value = value || "";
  input.addEventListener("input", () => onInput(input.value));
  label.appendChild(span);
  label.appendChild(input);
  return label;
}

function makeTextareaField(labelText, value, onInput) {
  const label = document.createElement("label");
  label.className = "field";
  const span = document.createElement("span");
  span.textContent = labelText;
  const textarea = document.createElement("textarea");
  textarea.rows = 5;
  textarea.value = value || "";
  textarea.addEventListener("input", () => onInput(textarea.value));
  label.appendChild(span);
  label.appendChild(textarea);
  return label;
}

function makeSelectField(labelText, value, options, onInput) {
  const label = document.createElement("label");
  label.className = "field";
  const span = document.createElement("span");
  span.textContent = labelText;
  const select = document.createElement("select");
  for (const opt of options) {
    const option = document.createElement("option");
    option.value = opt.value;
    option.textContent = opt.label;
    select.appendChild(option);
  }
  select.value = value || "";
  select.addEventListener("change", () => onInput(select.value));
  label.appendChild(span);
  label.appendChild(select);
  return label;
}

const resumeUploadForm = document.getElementById("resume-upload-form");
const resumeUploadBtn = document.getElementById("resume-upload-btn");
const resumeUploadError = document.getElementById("resume-upload-error");
const resumeUploadState = document.getElementById("resume-upload-state");
const resumeLoadingState = document.getElementById("resume-loading-state");
const resumeQuestionsState = document.getElementById("resume-questions-state");
const resumeReviewState = document.getElementById("resume-review-state");
const resumeDraftPrompt = document.getElementById("resume-draft-prompt");
const resumeDraftError = document.getElementById("resume-draft-error");

let currentDraft = null;

// Bumps whenever a request is abandoned: the interview is reset, or the saved draft is read again. A late reply from an
// older request then cannot change the page. The in-flight flag stops a repeated click or key press from sending a round twice.
let resumeFlowId = 0;
let resumeSubmitInFlight = false;

// The state token of the interview this page is showing. The server issues it with the saved draft (read, start and each
// successful round) and checks it before the AI call and again under a lock before the write (PR #74, S4 and S7b). It is
// null when this page holds no current token; the server then refuses the round and changes nothing.
let resumeStateToken = null;
// (#658) Unsent typed answers are kept on the server for a limited time, so a reload can restore them. The text is still held in the
// page as before. The window start comes from the server and this page never extends it. Autosave stops when the window ends, while a
// round is being sent, and after a refusal the server gives, until the next question batch is shown.
// (#661) The server stores no text without a window: the first request opens one, and the text is then sent under it.
let resumeAnswerWindowStart = null;
let resumeAnswerSaveTimer = null;
let resumeAnswerSavesStopped = false;
// (#695) True when the server keeps no unsent answers (the switch is off). The page then sends no unsent text. It is a page setting, so a new
// batch or a reset does not clear it; only a reload asks the server again.
let resumeAnswerStorageOff = false;
// (#661) The time limit for this batch's text has passed. A failed round must not start autosave again with that text; only a new
// batch or the member's own removal does.
let resumeAnswerWindowClosed = false;
// (#661) The end time the note currently gives for kept text, or null when the note says something else. A confirmed save rewrites
// the note when this differs from the server's end time.
let resumeAnswerKeptNoted = null;
const RESUME_ANSWER_SAVE_DELAY_MS = 1500;
// (#660) Bumped by every batch reset, round submission and discard. A save or restore made under an older number is stale and is dropped.
let resumeAnswerGeneration = 0;
// The tail of the one-at-a-time queue that carries every unsent-answer request (#660). See queueResumeAnswerRequest.
let resumeAnswerQueue = Promise.resolve();
// Timers are looked up when they are used. A host without them (the node VM harnesses that load this page) can still load it; in a
// browser they always exist and behave as normal.
const resumeTimers = {
  set: (fn, ms) => (typeof setTimeout === "function" ? setTimeout(fn, ms) : null),
  clear: (id) => { if (id != null && typeof clearTimeout === "function") clearTimeout(id); },
};
const RESUME_ANSWER_NOT_KEPT_MESSAGE = "Your unsent answers could not be kept on our server just now. Send your answers, or copy them, before you leave this page.";
// (#695) The server's code for a save refused while storage is off, and the one note the page shows for it. Accurate about reloads: nothing comes back.
const RESUME_ANSWER_STORAGE_OFF_CODE = "answer_storage_off";
const RESUME_ANSWER_STORAGE_OFF_MESSAGE = "Unsent answers won’t be kept for you to return to after you leave or reload this page. Send your answers, or copy them, before you leave.";
const RESUME_ANSWER_DISCARD_FAILED_MESSAGE = "Your unsent answers could not be removed just now. Try again in a moment.";
// (#662 item 1) The version the server gave with this page's last read or saved reply. It is sent back as known_version; null when the page has none.
let resumeAnswerVersion = null;
// (#662 item 1) Counts the save replies this page has applied. A read sent before a reply describes an older state, so it is not applied.
let resumeAnswerReplySeq = 0;
// (#662 item 4) The order of this page's own edits. Each edit of an answer box takes the next number and is kept per box until the batch's boxes
// are replaced. A read applied later never refills a box the person has edited on this batch, so a cleared box stays cleared.
let resumeAnswerEditCounter = 0;
const resumeAnswerEditSeq = new Map();
// (#662 item 1) The text the server last confirmed for each box: a save that stored it, or a read that was applied. A refused save replaces only a
// box that still holds this confirmed text, so text typed here and not saved yet is never overwritten by the server.
const resumeAnswerConfirmed = new Map();
// (#662 item 3) One removal at a time. A tap or key press while one is in flight does nothing.
let resumeRemovalInFlight = false;
// (#665) True from the moment Remove is chosen until the server's saved state is known again: a confirmed removal, or a read of the saved copy
// after a refused or unconfirmed one. While it is true, an unsuccessful interview request leaves saving stopped, as the removal left it.
let resumeRemovalUnresolved = false;
// (#664) Text that Remove took away and that the page cannot yet show as removed or kept. It is shown only in the read-only copy area, which
// no save reads. Each entry is { qid, question, text }. Emptied by a confirmed removal, by a reset and by a new batch.
let resumeRemovedCopy = [];
const RESUME_ANSWER_REMOVING_MESSAGE = "Removing your unsent answers…";
const RESUME_ANSWER_REMOVED_ELSEWHERE_MESSAGE = "These unsent answers were removed in another window or sent, so this page did not save them again. Text on this page is not kept on our server. Send your answers, copy anything you want to keep, or reload this page to keep unsent answers again.";
const RESUME_ANSWER_CHANGED_ELSEWHERE_MESSAGE = "These unsent answers were changed in another window or on another device, so this page did not save over them. Boxes you had not changed show the saved text.";
const RESUME_ANSWER_UNSAVED_SENTENCE = " Text you typed here is not saved yet. It is saved when you type again.";
const RESUME_ANSWER_REMOVED_SAVING_SENTENCE = " Text you typed after you chose Remove is on this page. It is being saved.";
// (#664) Outcomes that are not a confirmed removal. The first two are shown while the server's copy is read; the last three after that read.
const RESUME_ANSWER_UNCONFIRMED_MESSAGE = "We couldn’t confirm whether your unsent answers were removed. Checking the saved copy now.";
const RESUME_ANSWER_UNCHECKED_MESSAGE = "We couldn’t confirm whether your unsent answers were removed, and we couldn’t check the saved copy just now. This page has stopped saving, so text you type here is not saved.";
const RESUME_ANSWER_UNCHECKED_RETRY_SENTENCE = " To check again, choose Remove my unsent answers.";
const RESUME_ANSWER_REMOVED_BY_READ_MESSAGE = "Your unsent answers are not on our server now, so they are removed.";
const RESUME_ANSWER_COPY_HINT_SENTENCE = " Copy anything you want to keep below.";
const RESUME_ANSWER_NOT_REMOVED_MESSAGE = "Your unsent answers could not be removed just now. They are still kept on our server until ";
const RESUME_ANSWER_COPY_BELOW_SENTENCE = " Some text below is not saved on this page. Copy anything you want to keep.";
const INTERVIEW_CHANGED_CODE = "interview_changed";
const INTERVIEW_CHANGED_FALLBACK = "This interview was changed in another tab or on another device, so your answers were not sent. Copy anything you want to keep before you check for the latest interview.";
const resumeRecheckBtn = document.getElementById("resume-questions-recheck-btn");
const resumeSaveRecheckBtn = document.getElementById("resume-save-recheck-btn");
const resumeSaveBtn = document.getElementById("resume-save-btn");

// The server refused a round because the saved interview is no longer the one this page is showing.
class InterviewChangedError extends Error {}

// The page's own copy of the interview state the server holds, taken only right after this page received that state from
// the server, with the state token the server issued for it: { key, token }. It is kept in memory only: never stored, logged,
// or sent. Question IDs are interview-local, so a replacement interview in another tab or on another device can reuse them.
// The content copy alone cannot tell two interviews apart when their content is identical; the token can (#526).
let resumeHeldSnapshot = null;

// JSON with keys in sorted order, so the same state compares equal however the server orders its keys.
function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map((item) => stableJson(item)).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  }
  return value === undefined ? "null" : JSON.stringify(value);
}

// The interview state this page is running: roles, categories, education, certifications, round and pending questions.
function interviewStateKey(state) {
  return stableJson({
    roles: state.roles || [],
    education: state.education || [],
    certifications: state.certifications || [],
    categories: state.categories || [],
    round: state.round || 1,
    pending: state.pending || [],
  });
}

function heldInterviewKey() {
  return interviewStateKey({
    roles: resumeState.roles,
    education: resumeState.education,
    certifications: resumeState.certifications,
    categories: resumeState.categories,
    round: resumeState.roundNumber,
    pending: currentResumeQuestions,
  });
}

function draftInterviewKey(draft) {
  return interviewStateKey({
    roles: draft.roles,
    education: draft.education,
    certifications: draft.certifications,
    categories: draft.categories,
    round: draft.round_number,
    pending: draft.pending_questions,
  });
}

// The snapshot the held answers belong to: the interview's content and the server's state token for it (#526). A snapshot
// without a token is never kept, so the page fails closed when the server gives no token.
function heldSnapshotFor(key, token) {
  return token ? { key, token } : null;
}

// Forgets the answers this page holds, so they cannot be sent with an interview they do not belong to.
function dropHeldEvidence() {
  resumeState.history = [];
  resumeHeldSnapshot = null;
}

// Round 2 and later build on the answers from earlier rounds. The server keeps none of them (only structured results are
// saved), so a reload loses them. This page can supply them only while it still holds them from this session, and only when
// the saved draft is the same interview: the same state token the page received with it, and the same roles, categories,
// education, certifications, round and question batch. Matching round numbers and question IDs are not enough, because a
// replacement interview started in another tab can reuse both. Matching content is not enough either: an identical
// replacement has identical content, and only its server token differs (#526).
function pageHoldsEvidenceFor(draft) {
  return resumeState.history.length > 0
    && resumeHeldSnapshot !== null
    && resumeHeldSnapshot.token === draft.state_token
    && resumeHeldSnapshot.key === draftInterviewKey(draft);
}

// (#654) A saved list is absent (undefined or null, the existing contract for a missing value) or it is a list. Any other value, such as
// false, 0, an empty string, an object or a number, is malformed. It is never read as an empty list, so a malformed saved value is refused
// rather than silently dropped.
function resumeListIsUsable(value) {
  return value === undefined || value === null || Array.isArray(value);
}

// (#654) The answers a saved interview holds. A missing value means no answers; a malformed one is returned unchanged so the check refuses it.
function savedHistoryOf(draft) {
  return draft.history === undefined || draft.history === null ? [] : draft.history;
}

// (#654) The answers a saved batch is checked against. The server stores an empty history by design (only structured results are kept), so
// a legitimate follow-up can be checked only against the answers this page still holds for the same saved interview (pageHoldsEvidenceFor).
// Otherwise it is checked against the saved history, which is empty for a later round and so refuses that round.
function historyForDraft(draft) {
  return pageHoldsEvidenceFor(draft) ? resumeState.history : savedHistoryOf(draft);
}

// True when questions are waiting that need earlier answers this page no longer has. Round one and the review step need
// no earlier answers, so they are never blocked.
function draftNeedsRestart(draft) {
  if (!draft) return false;
  // (#654) A saved batch or saved history that is not a list is malformed: it is never read as empty, and only Start over is offered.
  if (!resumeListIsUsable(draft.pending_questions) || !resumeListIsUsable(draft.history)) return true;
  const pending = draft.pending_questions || [];
  if (!pending.length) return false;
  // (#653) A saved batch whose question IDs fail resumeBatchProblem against the answers it extends cannot be answered safely: only Start over
  // is offered, as for any batch that needs answers this page no longer has.
  if (resumeBatchProblem(pending, historyForDraft(draft)) !== null) return true;
  if ((draft.round_number || 1) <= 1) return false;
  return !pageHoldsEvidenceFor(draft);
}

// Continue is offered only when the interview can carry on safely. Otherwise the restart note shows, and Start over,
// chosen by the member, is the only way forward. Nothing is deleted or sent again automatically.
function showDraftPrompt(draft) {
  const restart = draftNeedsRestart(draft);
  // Answers this page holds that do not match the saved interview are forgotten now, so no later step can send them.
  if (!pageHoldsEvidenceFor(draft)) dropHeldEvidence();
  document.getElementById("resume-draft-restart-note").hidden = !restart;
  document.getElementById("resume-draft-continue-btn").hidden = restart;
  resumeDraftPrompt.hidden = false;
}

// (#658) Unsent answers: kept on the server for at most 24 hours, so a reload can restore them. The note and the discard button sit
// under the question cards. The note is a status region: it changes when the state changes, not on every saved keystroke.
function showResumeAnswerNote(message, keptUntil) {
  resumeAnswerKeptNoted = keptUntil || null;
  const note = document.getElementById("resume-answer-note");
  note.textContent = message;
  note.hidden = false;
  document.getElementById("resume-answer-discard-btn").hidden = false;
}

function hideResumeAnswerNote() {
  resumeAnswerKeptNoted = null;
  const note = document.getElementById("resume-answer-note");
  note.textContent = "";
  note.hidden = true;
  document.getElementById("resume-answer-discard-btn").hidden = true;
}

// Forgets this page's answer window: a new batch, a reset, or a discard. The server's own copy is removed by the server.
function resetResumeAnswerKeeping() {
  resumeAnswerGeneration += 1;
  resumeTimers.clear(resumeAnswerSaveTimer);
  resumeAnswerSaveTimer = null;
  resumeAnswerWindowStart = null;
  resumeAnswerSavesStopped = false;
  resumeAnswerWindowClosed = false;
  resumeRemovalUnresolved = false;  // (#665) a new batch, a reset or a discard ends a removal that was waiting for the server's state
  // (#662) The boxes are replaced by a new batch, so their edit order and confirmed text start again, and so does the server's version.
  resumeAnswerEditSeq.clear();
  resumeAnswerConfirmed.clear();
  resumeAnswerVersion = null;
  forgetResumeRemovedCopy();  // (#664) a new batch or a reset: text removed from the previous batch is no longer offered for copying here
  hideResumeAnswerNote();
}

function resumeAnswerExpiryText(iso) {
  const when = new Date(iso);
  return Number.isNaN(when.getTime()) ? "the time limit ends" : when.toLocaleString();
}

function currentResumeTypedAnswers() {
  const answers = {};
  document.querySelectorAll("#resume-questions-list textarea[data-qid]").forEach((t) => { answers[t.dataset.qid] = t.value; });
  return answers;
}

// (#695) While storage is off, nothing is sent and the page's timers stop. Typing shows the same note text each time (noteResumeAnswersNotKept).
function markResumeAnswerStorageOff() {
  resumeAnswerStorageOff = true;
  resumeTimers.clear(resumeAnswerSaveTimer);
  resumeAnswerSaveTimer = null;
}

function noteResumeAnswersNotKept() {
  if (Object.values(currentResumeTypedAnswers()).some((text) => text.trim() !== "")) showResumeAnswerNote(RESUME_ANSWER_STORAGE_OFF_MESSAGE);
}

function scheduleResumeAnswerSave() {
  if (resumeAnswerStorageOff || resumeAnswerSavesStopped) return;
  resumeTimers.clear(resumeAnswerSaveTimer);
  resumeAnswerSaveTimer = resumeTimers.set(saveResumeAnswers, RESUME_ANSWER_SAVE_DELAY_MS);
}

// (#660) Every unsent-answer request goes through this one queue, one at a time, in the order it was made. A removal waits for a save
// already sent, and a save made before a removal is dropped when its turn comes, so it cannot recreate the server copy.
function queueResumeAnswerRequest(task) {
  const run = resumeAnswerQueue.then(task);
  resumeAnswerQueue = run.catch(() => {});
  return run;
}

async function saveResumeAnswers() {
  resumeAnswerSaveTimer = null;
  if (resumeAnswerStorageOff || resumeAnswerSavesStopped || !resumeStateToken) return;
  const gen = resumeAnswerGeneration;
  const flow = resumeFlowId;
  return queueResumeAnswerRequest(() => sendResumeAnswers(gen, flow));
}

// The answers and the window are read when this request reaches the front of the queue (#660). So the newest text is always the last
// one sent, and each save sends the window the previous save returned. windowJustOpened marks the second request of a first save.
async function sendResumeAnswers(gen, flow, windowJustOpened) {
  if (gen !== resumeAnswerGeneration || flow !== resumeFlowId || resumeAnswerStorageOff || resumeAnswerSavesStopped || !resumeStateToken) return;
  const answers = currentResumeTypedAnswers();
  const hadWindow = resumeAnswerWindowStart !== null;
  let res;
  try {
    res = await authedFetch("/api/career/resume-answer-draft", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        state_token: resumeStateToken,
        round_number: resumeState.roundNumber,
        answers,
        window_started_at: resumeAnswerWindowStart,
        known_version: resumeAnswerVersion,
      }),
    });
  } catch (err) {
    if (gen === resumeAnswerGeneration && flow === resumeFlowId) showResumeAnswerNote(RESUME_ANSWER_NOT_KEPT_MESSAGE);
    return;
  }
  const data = await res.json().catch(() => ({}));
  if (gen !== resumeAnswerGeneration || flow !== resumeFlowId) return;
  resumeAnswerReplySeq += 1;  // (#662) a read sent before this reply now describes an older state
  if (res.status === 404 && data.code === RESUME_ANSWER_STORAGE_OFF_CODE) {
    // (#695) The server refused the save and kept nothing. This page sends no more text and says that nothing comes back after a reload.
    markResumeAnswerStorageOff();
    showResumeAnswerNote(RESUME_ANSWER_STORAGE_OFF_MESSAGE);
    return;
  }
  if (res.status === 409 && data.code === "answers_removed") {
    // (#662 item 1) The saved copy is gone: removed, sent, or replaced elsewhere. Nothing was written and nothing was revived. This page must not
    // write its text under the old window, so it stops and says so. Reloading the page reads the saved state afresh before anything is kept again.
    resumeAnswerWindowStart = null;
    resumeAnswerVersion = null;
    resumeAnswerConfirmed.clear();
    resumeAnswerSavesStopped = true;
    resumeTimers.clear(resumeAnswerSaveTimer);
    resumeAnswerSaveTimer = null;
    showResumeAnswerNote(RESUME_ANSWER_REMOVED_ELSEWHERE_MESSAGE);
    return;
  }
  if (res.status === 409 && data.code === "answers_changed") {
    // (#662 items 1, 4) The saved copy differs from this page's last read or save, and nothing was written. The page takes the saved window and
    // version. A box still holding the text last confirmed shows the saved text. A box with text typed here that is not saved yet keeps it, and
    // that text is saved when the person types again: nothing is sent again automatically.
    resumeAnswerWindowStart = data.window_started_at || null;
    resumeAnswerVersion = data.version || null;
    const saved = data.answers && typeof data.answers === "object" ? data.answers : {};
    let unsaved = false;
    document.querySelectorAll("#resume-questions-list textarea[data-qid]").forEach((t) => {
      const qid = t.dataset.qid;
      const serverText = Object.prototype.hasOwnProperty.call(saved, qid) ? String(saved[qid]) : "";
      // A box this person edited is untouched only while it still shows the text the server last confirmed for it. An edit the server never
      // confirmed (a cleared box, say) is theirs, and is kept.
      const untouched = !resumeAnswerEditSeq.has(qid) || t.value === resumeAnswerConfirmed.get(qid);
      if (untouched) t.value = serverText;
      else if (t.value !== serverText) unsaved = true;
      resumeAnswerConfirmed.set(qid, serverText);
    });
    showResumeAnswerNote(RESUME_ANSWER_CHANGED_ELSEWHERE_MESSAGE + (unsaved ? RESUME_ANSWER_UNSAVED_SENTENCE : ""), data.expires_at);
    return;
  }
  if (res.status === 410) {
    // The time limit has passed. Nothing was stored, and this page stops keeping this batch's text.
    resumeAnswerSavesStopped = true;
    resumeAnswerWindowClosed = true;
    resumeAnswerWindowStart = null;
    showResumeAnswerNote(typeof data.detail === "string" ? data.detail : RESUME_ANSWER_NOT_KEPT_MESSAGE);
    return;
  }
  if (!res.ok) {
    showResumeAnswerNote(RESUME_ANSWER_NOT_KEPT_MESSAGE);
    return;
  }
  resumeAnswerWindowStart = data.window_started_at || null;
  resumeAnswerVersion = data.version || null;  // (#662 item 1) the version this save left behind
  // (#662 item 1) What the server holds for each box now: after a save that stored the text, or after one that stored none because the boxes are empty.
  if (data.saved || !Object.values(answers).some((text) => text.trim())) {
    for (const [qid, text] of Object.entries(answers)) resumeAnswerConfirmed.set(qid, text);
  }
  if (!data.saved) {
    if (!Object.values(answers).some((text) => text.trim())) hideResumeAnswerNote();  // nothing is typed, so no text is kept
    // (#661) This request had no window, so no text was stored: send it now, under the window just given, in this same queued save.
    else if (!hadWindow && data.window_started_at && !windowJustOpened) return sendResumeAnswers(gen, flow, true);
    else showResumeAnswerNote(RESUME_ANSWER_NOT_KEPT_MESSAGE);
    return;
  }
  if (resumeAnswerKeptNoted !== data.expires_at) {
    showResumeAnswerNote(`Unsent answers are kept on our server, not in this browser. You can get them back until ${resumeAnswerExpiryText(data.expires_at)}. Sending your answers removes them.`, data.expires_at);
  }
}

// After a reload: the unsent text for this same round, if the server still holds it inside its window. Only empty boxes are filled,
// so text typed on this page is never overwritten.
async function restoreResumeAnswers(round) {
  const flow = resumeFlowId;
  const gen = resumeAnswerGeneration;
  const replySeq = resumeAnswerReplySeq;
  let kept = null;
  try {
    const res = await authedFetch("/api/career/resume-answer-draft");
    if (!res.ok) return;
    kept = await res.json();
  } catch (err) {
    return;
  }
  // (#695) The server keeps no unsent answers, so there is nothing to restore, and this page keeps none and sends none.
  if (kept && kept.storage_enabled === false) {
    markResumeAnswerStorageOff();
    return;
  }
  // A reply that a removal or a reset has overtaken is not applied: it would bring back text the person removed (#660).
  if (gen !== resumeAnswerGeneration || flow !== resumeFlowId || !kept || kept.round_number !== round) return;
  // (#662) A save or refusal answered after this read was sent holds newer state than the read. The read is not applied at all, so it cannot
  // refill a box, bring back an older window, or replace the version the page now holds.
  if (replySeq !== resumeAnswerReplySeq) return;
  let filled = 0;
  document.querySelectorAll("#resume-questions-list textarea[data-qid]").forEach((t) => {
    const qid = t.dataset.qid;
    const text = Object.prototype.hasOwnProperty.call(kept.answers, qid) ? kept.answers[qid] : "";
    resumeAnswerConfirmed.set(qid, text);  // what the server holds for this box, as this read reports it
    // (#662 item 4) A box this person has edited on this batch is never refilled by a read, even one that was sent before the edit: a cleared box stays cleared.
    if (resumeAnswerEditSeq.has(qid)) return;
    if (text && !t.value) {
      t.value = text;
      filled += 1;
    }
  });
  resumeAnswerWindowStart = kept.window_started_at;
  resumeAnswerVersion = kept.version || null;  // (#662 item 1)
  if (filled > 0) {
    showResumeAnswerNote(`We kept your unsent answers from before. They are stored on our server, not in this browser. You can get them back until ${resumeAnswerExpiryText(kept.expires_at)}.`, kept.expires_at);
  }
}

// (#664) Text that Remove takes away waits in the copy area until the outcome is known. Each box's text is taken once, when Remove is chosen,
// and the box is emptied, so removed text is never sent again from a box. Text typed afterwards starts from an empty box.
function takeBoxesIntoRemovedCopy() {
  document.querySelectorAll("#resume-questions-list textarea[data-qid]").forEach((t) => {
    if (t.value !== "") resumeRemovedCopy.push({ qid: t.dataset.qid, question: questionTextForBox(t), text: t.value });
    t.value = "";
  });
}

// (#664) The question a box answers, as the page shows it. A box whose question cannot be read has no question line in the copy area.
function questionTextForBox(box) {
  const labelledBy = typeof box.getAttribute === "function" ? box.getAttribute("aria-labelledby") : null;
  const question = labelledBy ? document.getElementById(labelledBy) : null;
  return question && question.textContent ? question.textContent.trim() : "";
}

// (#664) True when a box holds text the server does not hold for it: text typed here that no save has stored yet.
function resumeAnswerUnsavedTyping() {
  return Array.from(document.querySelectorAll("#resume-questions-list textarea[data-qid]"))
    .some((t) => t.value !== (resumeAnswerConfirmed.has(t.dataset.qid) ? resumeAnswerConfirmed.get(t.dataset.qid) : ""));
}

// (#664) The copy area: read-only, outside the answer boxes, so no save reads it. It is shown only while it holds text.
function showResumeRemovedCopy() {
  const copy = document.getElementById("resume-removed-copy");
  const field = document.getElementById("resume-removed-copy-text");
  const parts = resumeRemovedCopy
    .filter((entry) => entry.text.trim() !== "")
    .map((entry) => (entry.question ? entry.question + "\n" + entry.text : entry.text));
  field.value = parts.join("\n\n");
  copy.hidden = parts.length === 0;
}

function forgetResumeRemovedCopy() {
  resumeRemovedCopy = [];
  showResumeRemovedCopy();
}

// (#664) What Remove's reply says. "removed": the server confirmed the copy is gone (a 2xx reply that says so). "refused": a 4xx status, which
// the server gives before it changes anything. "uncertain": no reply, a 5xx, or a reply that does not confirm the removal; the server may already
// have removed the copy.
async function requestResumeAnswerRemoval() {
  let res;
  try {
    res = await authedFetch("/api/career/resume-answer-draft", { method: "DELETE" });
  } catch (err) {
    return "uncertain";
  }
  if (res.ok) {
    const body = await res.json().catch(() => null);
    return body && body.discarded === true ? "removed" : "uncertain";
  }
  return res.status >= 400 && res.status < 500 ? "refused" : "uncertain";
}

// (#664) The saved copy as the server holds it now: "none" (no live copy), "copy" (its answers and window), or "unreadable" (the read failed,
// or it is for another round). Only the server's answer is trusted here, never this page's own memory.
async function readResumeAnswerCopy() {
  let res;
  try {
    res = await authedFetch("/api/career/resume-answer-draft");
  } catch (err) {
    return { state: "unreadable" };
  }
  if (!res.ok) return { state: "unreadable" };
  const body = await res.json().catch(() => undefined);
  if (body === undefined) return { state: "unreadable" };
  if (body === null) return { state: "none" };
  if (typeof body !== "object" || typeof body.answers !== "object" || body.answers === null || body.round_number !== resumeState.roundNumber) {
    return { state: "unreadable" };
  }
  return { state: "copy", copy: body };
}

// (#664) After a removal that was refused or not confirmed, the server's copy is read before any save resumes. The read decides the page: no copy
// means the removal is complete; a copy means it did not happen, and the page takes the server's window, version and answers. Saves never resume
// while a round is in flight, because the server removes that round's answers when the round is accepted.
async function reconcileResumeAnswerRemoval(gen, flow) {
  const read = await queueResumeAnswerRequest(readResumeAnswerCopy);
  // A reset, a new batch or a newer removal has overtaken this one, so its read says nothing about the page any more.
  if (gen !== resumeAnswerGeneration || flow !== resumeFlowId) return;
  const discardBtn = document.getElementById("resume-answer-discard-btn");
  if (read.state === "unreadable") {
    // The page cannot tell what the server holds, so it stops saving. The removed text stays copyable, and Remove can be chosen again to check.
    resumeAnswerSavesStopped = true;
    resumeTimers.clear(resumeAnswerSaveTimer);
    resumeAnswerSaveTimer = null;
    discardBtn.hidden = false;
    showResumeRemovedCopy();
    showResumeAnswerNote(RESUME_ANSWER_UNCHECKED_MESSAGE + (resumeRemovedCopy.length ? RESUME_ANSWER_COPY_HINT_SENTENCE : "") + RESUME_ANSWER_UNCHECKED_RETRY_SENTENCE);
    return;
  }
  if (read.state === "none") {
    // The server holds no copy, so the removed text is gone from it. Text typed after Remove was chosen is new work, and is saved as new work.
    resumeAnswerConfirmed.clear();
    resumeAnswerWindowStart = null;
    resumeAnswerVersion = null;
    resumeAnswerWindowClosed = false;
    resumeRemovalUnresolved = false;  // (#665) the server's state is known: it holds no copy
    resumeAnswerSavesStopped = resumeSubmitInFlight;
    const keptTyping = resumeAnswerUnsavedTyping();
    showResumeRemovedCopy();
    showResumeAnswerNote(RESUME_ANSWER_REMOVED_BY_READ_MESSAGE + (resumeRemovedCopy.length ? RESUME_ANSWER_COPY_HINT_SENTENCE : "") + (keptTyping ? RESUME_ANSWER_REMOVED_SAVING_SENTENCE : ""));
    // (#662 item 3, #663) The check comes before the button is hidden: hiding a focused control moves focus away from it. Focus moves to the
    // status message only if it was on this button; focus in an answer box, or anywhere else, stays where the member put it.
    const discardHadFocus = document.activeElement === discardBtn;
    discardBtn.hidden = true;  // after the note: showing a note shows the button too
    if (discardHadFocus) {
      const note = document.getElementById("resume-answer-note");
      note.tabIndex = -1;
      note.focus();
    }
    if (keptTyping) scheduleResumeAnswerSave();
    return;
  }
  // The server still holds a copy, so the removal did not happen. Empty boxes take the server's text and typed text stays. Server text that a
  // save would replace is kept in the copy area, so nothing is overwritten silently.
  const kept = read.copy;
  resumeAnswerReplySeq += 1;  // a read sent before this reply describes an older state
  resumeAnswerWindowStart = kept.window_started_at;
  resumeAnswerVersion = kept.version || null;
  resumeAnswerWindowClosed = false;
  resumeRemovalUnresolved = false;  // (#665) the server still holds a copy and the page now shows its state
  resumeAnswerSavesStopped = resumeSubmitInFlight;
  const shown = new Map();
  const serverTextFor = new Map();
  const overwritten = [];
  document.querySelectorAll("#resume-questions-list textarea[data-qid]").forEach((t) => {
    const qid = t.dataset.qid;
    const serverText = Object.prototype.hasOwnProperty.call(kept.answers, qid) ? String(kept.answers[qid]) : "";
    resumeAnswerConfirmed.set(qid, serverText);
    if (t.value === "") t.value = serverText;
    else if (serverText !== "" && serverText !== t.value) overwritten.push({ qid, question: questionTextForBox(t), text: serverText });
    shown.set(qid, t.value);
    serverTextFor.set(qid, serverText);
  });
  // Removed text the page now shows, or that the server still holds as it is, is not repeated in the copy area.
  resumeRemovedCopy = resumeRemovedCopy
    .filter((entry) => entry.text !== shown.get(entry.qid) && entry.text !== serverTextFor.get(entry.qid))
    .concat(overwritten);
  const keptTyping = resumeAnswerUnsavedTyping();
  discardBtn.hidden = false;
  showResumeRemovedCopy();
  showResumeAnswerNote(
    RESUME_ANSWER_NOT_REMOVED_MESSAGE + resumeAnswerExpiryText(kept.expires_at) + "." + (resumeRemovedCopy.length ? RESUME_ANSWER_COPY_BELOW_SENTENCE : ""),
    kept.expires_at,
  );
  if (keptTyping) scheduleResumeAnswerSave();
}

document.getElementById("resume-answer-discard-btn").addEventListener("click", async () => {
  // (#662 item 3) One removal at a time: a repeated tap or Enter while one is in flight does nothing.
  if (resumeRemovalInFlight) return;
  resumeRemovalInFlight = true;
  showResumeAnswerNote(RESUME_ANSWER_REMOVING_MESSAGE);
  resumeTimers.clear(resumeAnswerSaveTimer);
  resumeAnswerSaveTimer = null;
  // (#660) Every save not yet sent and every read not yet applied is stale from now on. No new save starts until this removal settles.
  const gen = ++resumeAnswerGeneration;
  const flow = resumeFlowId;
  // (#662 item 2, #664) What Remove takes away leaves the boxes when it is chosen and waits in the copy area until the outcome is known. Text
  // typed from then on starts from an empty box, so it is kept exactly as typed and is never mixed with the removed text.
  takeBoxesIntoRemovedCopy();
  resumeAnswerSavesStopped = true;
  resumeRemovalUnresolved = true;  // (#665) until the server's state is known, an unsuccessful interview request must not reopen saving
  // Queued behind any save already sent, so the removal is the last write the server receives.
  const outcome = await queueResumeAnswerRequest(requestResumeAnswerRemoval).catch(() => "uncertain");
  resumeRemovalInFlight = false;
  // A reset, a new batch or a newer removal decides for the page; this outcome no longer describes it.
  if (gen !== resumeAnswerGeneration || flow !== resumeFlowId) return;
  if (outcome === "removed") {
    // (#664) The server confirmed the copy is gone, so nothing removed stays in the copy area. Text typed after Remove was chosen is on this page
    // and is saved now, as new work, without another keystroke.
    forgetResumeRemovedCopy();
    resumeAnswerConfirmed.clear();  // the server holds no copy now
    resumeAnswerWindowStart = null;
    resumeAnswerVersion = null;
    resumeAnswerWindowClosed = false;
    resumeRemovalUnresolved = false;  // (#665) the server confirmed the removal, so nothing is waiting for its state
    resumeAnswerSavesStopped = resumeSubmitInFlight;
    const keptTyping = resumeAnswerUnsavedTyping();
    showResumeAnswerNote("Your unsent answers were removed from this page and from our server." + (keptTyping ? RESUME_ANSWER_REMOVED_SAVING_SENTENCE : ""));
    if (keptTyping) scheduleResumeAnswerSave();
    // (#662 item 3, #663) The button goes once the removal is done. Focus moves to the status message only when it was on this button,
    // so it does not fall to the page body. Focus in an answer box, or anywhere else, stays where the member put it. The check comes
    // before the button is hidden, because hiding a focused control moves focus away from it.
    const discardBtn = document.getElementById("resume-answer-discard-btn");
    const discardHadFocus = document.activeElement === discardBtn;
    discardBtn.hidden = true;
    if (discardHadFocus) {
      const note = document.getElementById("resume-answer-note");
      note.tabIndex = -1;
      note.focus();
    }
    return;
  }
  // (#664) Refused, or not confirmed: nothing is saved until the server's copy is read. The removed text waits in the copy area, not in a box.
  resumeAnswerSavesStopped = true;
  showResumeAnswerNote(outcome === "refused" ? RESUME_ANSWER_DISCARD_FAILED_MESSAGE : RESUME_ANSWER_UNCONFIRMED_MESSAGE);
  await reconcileResumeAnswerRemoval(gen, flow);
});

// (#658) One delegated listener for every answer box on the page, so the cards themselves are built the same as before.
document.getElementById("resume-questions-list").addEventListener("input", (e) => {
  if (e.target && e.target.dataset && e.target.dataset.qid) {
    resumeAnswerEditSeq.set(e.target.dataset.qid, ++resumeAnswerEditCounter);  // (#662 item 4) this box was edited, so no read refills it
    if (resumeAnswerStorageOff) noteResumeAnswersNotKept();  // (#695) nothing is sent while storage is off; the person is told once
    scheduleResumeAnswerSave();
  }
});

// Stops a round that is still in flight from being applied when it returns, and clears its loading state.
function abandonResumeRequests() {
  resumeFlowId += 1;
  resumeSubmitInFlight = false;
  cancelResumeSpeech();
  // A save still on its way belongs to the abandoned flow, so the page's own Save button is usable again (#493).
  resumeSaveBtn.disabled = false;
  stopProcessingState(resumeLoadingState);
  resumeLoadingState.hidden = true;
}

// Starts the interview again from nothing on this page.
function resetResumeFlow() {
  abandonResumeRequests();
  dropHeldEvidence();
  resetResumeAnswerKeeping();
  resumeStateToken = null;
  resumeRecheckBtn.hidden = true;
  resumeSaveRecheckBtn.hidden = true;
  resumeState.roundNumber = 1;
  currentResumeQuestions = [];
}

// The server refused this page's round: the saved interview changed in another tab or on another device. The page no
// longer holds answers that belong to the saved interview, so they are dropped and nothing is sent with them again. The
// typed text stays on screen (the member can copy it), and the re-check button reads the saved interview afresh.
function showInterviewChanged(message) {
  resumeStateToken = null;
  cancelResumeSpeech();
  dropHeldEvidence();
  showResumeError(document.getElementById("resume-questions-error"), message || INTERVIEW_CHANGED_FALLBACK);
  resumeRecheckBtn.hidden = false;
}

// The server refused the final save because the saved interview changed. Nothing reached the Career Profile and the draft
// is still there. The roles and suggestions on screen stay, so the member can copy them; the held answers are forgotten, and
// the re-check button reads the saved interview afresh.
function showSaveInterviewChanged(message) {
  resumeStateToken = null;
  cancelResumeSpeech();
  dropHeldEvidence();
  showResumeError(document.getElementById("resume-save-error"), message || INTERVIEW_CHANGED_FALLBACK);
  resumeSaveRecheckBtn.hidden = false;
}

resumeRecheckBtn.addEventListener("click", () => checkForResumeDraft());
resumeSaveRecheckBtn.addEventListener("click", () => checkForResumeDraft());

// Persisted server-side (ResumeIngestionDraft), not just this tab's memory
// - checked every time the candidate opens the resume-upload area, so
// leaving mid-interview and coming back later (or from another device)
// doesn't lose their place.
async function checkForResumeDraft() {
  cancelResumeVoiceInput();
  abandonResumeRequests();
  resumeRecheckBtn.hidden = true;
  resumeSaveRecheckBtn.hidden = true;
  // This read's generation. A later read, a restart, or a new upload moves resumeFlowId on, so a reply that returns after
  // any of them describes an older state of the interview. Such a reply must not change the page, replace the draft,
  // drop the answers this page holds, or bring back the upload step, on success or on error.
  const readFlowId = resumeFlowId;
  const stillCurrent = () => readFlowId === resumeFlowId;
  resumeDraftPrompt.hidden = true;
  resumeUploadState.hidden = true;
  resumeQuestionsState.hidden = true;
  resumeReviewState.hidden = true;

  try {
    const res = await authedFetch("/api/career/resume-draft");
    if (!stillCurrent()) return;
    if (!res.ok) throw new Error();
    const draft = await res.json();
    if (!stillCurrent()) return;
    currentDraft = draft;
    resumeStateToken = currentDraft ? (currentDraft.state_token || null) : null;

    if (currentDraft) {
      document.getElementById("draft-updated-at").textContent = currentDraft.updated_at
        ? new Date(currentDraft.updated_at).toLocaleString()
        : "earlier";
      showDraftPrompt(currentDraft);
    } else {
      // The server holds no interview, so any answers still on this page belong to one that no longer exists.
      dropHeldEvidence();
      resumeUploadState.hidden = false;
    }
  } catch (err) {
    if (!stillCurrent()) return;
    // If the check itself fails, don't block the candidate - just fall
    // back to a fresh upload.
    resumeUploadState.hidden = false;
  }
}

function loadDraftIntoState(draft) {
  if (draftNeedsRestart(draft)) {
    showDraftPrompt(draft);
    return;
  }
  // Read before roundNumber changes below: answers this page already holds for the same round are kept.
  const keepHeldAnswers = pageHoldsEvidenceFor(draft);
  resumeState.roles = draft.roles || [];
  resumeState.education = draft.education || [];
  resumeState.certifications = draft.certifications || [];
  resumeState.categories = draft.categories || [];
  resumeState.history = keepHeldAnswers ? resumeState.history : savedHistoryOf(draft);
  // Held answers keep their snapshot. Answers taken from the saved draft are, by definition, that draft's state.
  if (!keepHeldAnswers) resumeHeldSnapshot = resumeState.history.length ? heldSnapshotFor(draftInterviewKey(draft), draft.state_token) : null;
  resumeState.discoveredFacts = draft.discovered_facts || [];
  resumeState.skills = [];  // not kept in the saved draft; re-import to see skills again
  resumeState.roundNumber = draft.round_number || 1;
  document.getElementById("resume-analysis-summary").textContent = draft.analysis_summary || "";

  // (#653, #654) A saved batch that fails resumeBatchProblem against the answers it extends is never rendered (draftNeedsRestart already keeps
  // Continue off for it).
  if (draft.pending_questions && draft.pending_questions.length && resumeBatchProblem(draft.pending_questions, historyForDraft(draft)) === null) {
    currentResumeQuestions = draft.pending_questions;
    resetResumeAnswerKeeping();  // (#658) this page starts a fresh window for the batch it is about to show
    renderResumeQuestionsBatch(currentResumeQuestions);
    resumeQuestionsState.hidden = false;
    restoreResumeAnswers(draft.round_number);  // (#658) unsent text from before a reload, if it is still inside its 24 hours
  } else {
    renderResumeReview();
    resumeReviewState.hidden = false;
  }
}

document.getElementById("resume-draft-continue-btn").addEventListener("click", () => {
  resumeDraftPrompt.hidden = true;
  if (currentDraft) loadDraftIntoState(currentDraft);
});

// Start over discards only the interview this page shows. The token travels with the request, so a page that is out of date
// is refused and cannot delete a newer interview that another tab or device saved (#505). Nothing is reset unless the
// server confirms the discard.
document.getElementById("resume-draft-discard-btn").addEventListener("click", async () => {
  resumeDraftError.hidden = true;
  let res = null;
  try {
    res = await authedFetch("/api/career/resume-draft", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state_token: resumeStateToken }),
    });
  } catch (err) {
    res = null;
  }

  if (res && res.ok) {
    currentDraft = null;
    resetResumeFlow();
    resumeDraftPrompt.hidden = true;
    resumeUploadState.hidden = false;
    return;
  }

  const err = res && res.status === 409 ? await res.json().catch(() => ({})) : {};
  if (err.code === INTERVIEW_CHANGED_CODE) {
    // Show the latest saved interview, so the member decides again with what is actually there.
    await checkForResumeDraft();
    showResumeError(resumeDraftError, "This interview was changed in another tab or on another device, so nothing was discarded. Check the latest interview below.");
    return;
  }
  showResumeError(resumeDraftError, "We couldn’t start over just now. Try again in a moment.");
});

resumeUploadForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  resumeUploadError.hidden = true;

  const fileInput = document.getElementById("resume-file");
  // A file wins; otherwise pasted text is sent the same way, as a small .txt file.
  const pasted = document.getElementById("resume-paste-text").value.trim();
  let uploadFile = fileInput.files.length ? fileInput.files[0] : null;
  if (!uploadFile && pasted.length >= 100) {
    uploadFile = new File([pasted], "pasted-profile.txt", { type: "text/plain" });
  }
  if (!uploadFile) {
    showResumeError(resumeUploadError, pasted ? "That’s a bit short. Paste more of your profile or resume." : "Please choose a file, or paste your profile or resume text.");
    return;
  }

  // A new upload starts a new interview: any round still in flight from the old one is abandoned.
  resetResumeFlow();
  const formData = new FormData();
  formData.append("resume_file", uploadFile);

  resumeUploadBtn.disabled = true;
  resumeUploadState.hidden = true;
  resumeLoadingState.hidden = false;
  startProcessingState(resumeLoadingState, [
    "Reading your resume...",
    "Identifying your roles...",
    "Preparing a few questions...",
  ]);

  try {
    const res = await authedFetch("/api/career/resume-start", { method: "POST", body: formData });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorDetail(err.detail, `Request failed (${res.status})`));
    }
    const data = await res.json();
    // (#653) A first question batch with an unusable ID is refused before any state is written, as a failed start.
    if (resumeBatchProblem(data.questions, []) !== null) throw new Error("We couldn’t process that resume right now. Please try again.");

    resumeStateToken = data.state_token || null;
    resumeState.roles = data.roles || [];
    resumeState.education = data.education || [];
    resumeState.certifications = data.certifications || [];
    resumeState.categories = data.categories || [];
    dropHeldEvidence();
    resumeState.roundNumber = 1;
    resumeState.discoveredFacts = [];
    resumeState.skills = data.skills || [];
    currentResumeQuestions = data.questions || [];
    resetResumeAnswerKeeping();  // (#658) a fresh interview starts with no answer window

    document.getElementById("resume-analysis-summary").textContent = data.analysis_summary || "";

    stopProcessingState(resumeLoadingState);
    resumeLoadingState.hidden = true;

    if (currentResumeQuestions.length) {
      renderResumeQuestionsBatch(currentResumeQuestions);
      resumeQuestionsState.hidden = false;
    } else {
      renderResumeReview();
      resumeReviewState.hidden = false;
    }
  } catch (err) {
    stopProcessingState(resumeLoadingState);
    resumeLoadingState.hidden = true;
    resumeUploadState.hidden = false;
    showResumeError(resumeUploadError, err.message || "Something went wrong. Please try again.");
  } finally {
    resumeUploadBtn.disabled = false;
  }
});

// (#653) A provider question ID is a string of 1 to 64 ASCII letters, digits, underscores or hyphens, the same rule as the skill scan
// (#651, skillScan.js), the job comparison (jobMatch.js) and backend/question_ids.py. Case is kept. A batch is refused as a whole when an ID
// is unsafe, repeats inside the batch or repeats an earlier answered question, or when a follow_up_to does not name exactly one earlier
// question. Nothing is renamed or dropped silently. Returns the reason, or null when the batch can be used. An empty batch is usable.
const RESUME_QUESTION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const RESUME_INVALID_ROUND_MESSAGE = "We couldn’t use the next questions, so nothing was recorded. Your answers are still on the screen. Select the button again to retry.";
function resumeBatchProblem(questions, history) {
  if (!Array.isArray(questions)) return "questions_not_list";
  // (#654) Absent history is no earlier answers. Any other value that is not a list is malformed and is refused, never read as [].
  if (!resumeListIsUsable(history)) return "history_not_list";
  const earlier = new Map();
  (history || []).forEach((entry) => {
    const id = entry && typeof entry.id === "string" ? entry.id : null;
    if (id !== null) earlier.set(id, (earlier.get(id) || 0) + 1);
  });
  const seen = new Set();
  for (const q of questions) {
    if (!q || typeof q !== "object") return "question_not_object";
    if (typeof q.id !== "string" || !RESUME_QUESTION_ID_PATTERN.test(q.id)) return "invalid_question_id";
    if (seen.has(q.id)) return "duplicate_question_id";
    if (earlier.has(q.id)) return "question_id_reused";
    seen.add(q.id);
  }
  for (const q of questions) {
    if (q.follow_up_to === undefined || q.follow_up_to === null) continue;
    if (typeof q.follow_up_to !== "string" || !RESUME_QUESTION_ID_PATTERN.test(q.follow_up_to)) return "invalid_follow_up_reference";
    if (earlier.get(q.follow_up_to) !== 1) return "follow_up_reference_not_unambiguous";
  }
  return null;
}

function renderResumeQuestionsBatch(questions) {
  // The cards are about to be replaced: stop listening and forget their speech controllers first.
  disposeResumeVoiceInput();
  const container = document.getElementById("resume-questions-list");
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
    p.id = "resume-question-" + index;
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
      attachVoiceAnswer(card, textarea);
    } else {
      const options = document.createElement("div");
      options.className = "question-options";
      options.setAttribute("role", "radiogroup");
      options.setAttribute("aria-labelledby", p.id);
      const groupName = "resume-answer-" + renderSeq + "-" + index;
      options.innerHTML = `
        <label><input type="radio" name="${escapeHtml(groupName)}" value="yes" /> Yes</label>
        <label><input type="radio" name="${escapeHtml(groupName)}" value="no" /> No</label>
        <label><input type="radio" name="${escapeHtml(groupName)}" value="skip" checked /> Not sure / skip</label>
      `;
      card.appendChild(options);
    }

    container.appendChild(card);
  });
  // One card per question, in the same order, so each card pairs with its own question.
  const batch = ++resumeSpeechBatch;
  addResumeSpeechControls(Array.from(container.children).map((card, i) => ({ card, question: questions[i] })), batch);
}

// Speak-your-answer controllers for the question cards on this page. cancelResumeVoiceInput() stops any listening and keeps
// the cards usable. disposeResumeVoiceInput() also forgets the controllers of cards that are being removed.
const resumeVoiceCards = window.VoiceAnswer
  ? window.VoiceAnswer.createVoiceRegistry()
  : { add: (controller) => controller, cancelAll: () => {}, disposeAll: () => {} };
function cancelResumeVoiceInput() { resumeVoiceCards.cancelAll(); cancelResumeSpeech(); }
function disposeResumeVoiceInput() { resumeVoiceCards.disposeAll(); disposeResumeSpeech(); }

// Optional "Listen" for each question (#506). It appears only when the server reports the feature on, the browser can play
// audio, and the server marks this question speakable (an approved generic prompt, #511). Personalized questions get no control
// and stay as text. Rules are in js/questionSpeech.js. The browser sends a question's ID and the page's state token, never the text.
const resumeSpeech = window.QuestionSpeech
  ? window.QuestionSpeech.createSpeechRegistry({
      createContext: () => window.QuestionSpeech.createAudioContext(),
      fetchAudio: (questionId) => fetchQuestionAudio(questionId),
    })
  : null;
let resumeSpeechStatus = null; // the server's answer about the feature, read once per page
let resumeSpeechBatch = 0;     // moves on with each question list, so a late answer never labels an older list
function cancelResumeSpeech() { if (resumeSpeech) resumeSpeech.cancelAll(); }
function disposeResumeSpeech() { if (resumeSpeech) resumeSpeech.disposeAll(); }

function loadResumeSpeechStatus() {
  if (!resumeSpeechStatus) {
    resumeSpeechStatus = (async () => {
      if (!resumeSpeech || !window.QuestionSpeech.isSupported()) return { enabled: false };
      try {
        const res = await authedFetch("/api/career/resume-question-speech/status");
        if (!res.ok) return { enabled: false };
        return await res.json();
      } catch (err) {
        return { enabled: false };
      }
    })();
  }
  return resumeSpeechStatus;
}

async function fetchQuestionAudio(questionId) {
  const res = await authedFetch("/api/career/resume-question-speech", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question_id: questionId, state_token: resumeStateToken }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const error = new Error("speech unavailable");
    // Only the server's plain message is shown. Raw error text from the browser is never shown.
    error.memberMessage = data.detail || window.QuestionSpeech.FALLBACK_MESSAGE;
    throw error;
  }
  return res.arrayBuffer();
}

// Adds the Listen controls under each question text, once the server has said the feature is on for this list.
function addResumeSpeechControls(cards, batch) {
  loadResumeSpeechStatus().then((status) => {
    if (!status || !status.enabled || batch !== resumeSpeechBatch) return;
    cards.forEach(({ card, question }) => {
      if (!question || question.speakable !== true) return; // personalized questions stay text-only (#511)
      const anchor = card.querySelector("p");
      if (!anchor) return;
      anchor.insertAdjacentElement("afterend", window.QuestionSpeech.createSpeechControls(resumeSpeech, String(question.id), document));
    });
  });
}

// (#571) The page is locked: an account change, a sign-out or a deleted account. login.js sends this event at each lock. Listening stops at
// once and quietly: no transcript is appended and no status is shown. The page check in each speech controller still holds if the event is missed.
function resumeVoicePageOpen() { return typeof pageIsLocked !== "function" || !pageIsLocked(); }
// (#666) Spoken-question playback stops with the lock too: audio that is playing, a request still on its way and a decoded question.
// cancelResumeSpeech() moves each player's generation on, so a late reply or decode is dropped, and nothing is restarted or announced.
window.addEventListener("ct:page-locked", () => { resumeVoiceCards.cancelAll({ quiet: true }); cancelResumeSpeech(); });

// Leaving the question step stops listening: manual entry hides the resume section, or the profile step is hidden.
(function stopSpeechWhenLeavingStep() {
  const watched = ["resume-entry-section", "step-profile"]
    .map((id) => document.getElementById(id))
    .filter(Boolean);
  if (!watched.length || typeof MutationObserver !== "function") return;
  const observer = new MutationObserver(() => {
    if (watched.some((el) => el.hidden)) cancelResumeVoiceInput({ quiet: true });
  });
  for (const el of watched) observer.observe(el, { attributes: true, attributeFilter: ["hidden"] });
})();

// Leaving the page stops listening as well.
window.addEventListener("pagehide", () => cancelResumeVoiceInput());

// Optional "Speak my answer" for a detail answer. Offered only when the browser has the on-device speech API.
// The typed box stays the answer; the transcript is appended to it and is sent only by the existing Continue button.
// See js/voiceAnswer.js for the rules and sources. No audio is recorded or stored.
// registry: the speech-controller registry of the page that owns the card (resume questions by default; targeted-job questions pass theirs).
function attachVoiceAnswer(card, textarea, registry) {
  const VA = window.VoiceAnswer;
  // Pilot voice hold (#567): with the module's explicit gate off, no control is added and the browser speech API is not read at all.
  if (!VA || !VA.isVoiceInputEnabled()) return; // typed answer only
  const SR = VA.getRecognitionCtor(window);
  if (!SR) return; // typed answer only
  const cards = registry || resumeVoiceCards;

  const lang = document.documentElement.lang || VA.DEFAULT_LANG;
  const row = document.createElement("div");
  row.className = "voice-row";
  const micBtn = document.createElement("button");
  micBtn.type = "button";
  micBtn.className = "secondary-btn voice-mic-btn";
  micBtn.textContent = "Speak my answer";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "secondary-btn voice-cancel-btn";
  cancelBtn.textContent = "Cancel";
  cancelBtn.hidden = true;
  const status = document.createElement("p");
  status.className = "voice-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  // (#652) The explicit download offer. Hidden unless the check says a pack can be downloaded. It is never the mic control.
  const downloadBtn = document.createElement("button");
  downloadBtn.type = "button";
  downloadBtn.className = "secondary-btn voice-download-btn";
  downloadBtn.textContent = "Download speech pack";
  downloadBtn.hidden = true;
  row.append(micBtn, cancelBtn, status, downloadBtn);
  card.appendChild(row);

  let controller = null;
  let uiState = "idle";
  // (#607) One control per state. Checking and stopping keep the button in place, aria-disabled, so focus stays on it and a click does
  // nothing. Cancel is shown in every state where speech is open: checking, listening and stopping.
  const show = (state, message) => {
    const focused = document.activeElement; // (#652) read before a control is hidden or disabled
    uiState = state;
    status.textContent = message || "";
    const busy = state === "checking" || state === "listening" || state === "stopping";
    micBtn.textContent = state === "listening" ? "Stop"
      : state === "checking" ? "Checking speech..."
      : state === "stopping" ? "Stopping..."
      : "Speak my answer";
    micBtn.setAttribute("aria-disabled", state === "checking" || state === "stopping" ? "true" : "false");
    cancelBtn.hidden = !busy;
    // (#652) The download offer shows while a pack can be downloaded and while the member's download runs. The mic is off while a pack is
    // needed or downloading, and when speech is not available here. It is on again once the pack is ready.
    const offer = state === "downloadable" || state === "downloading";
    downloadBtn.hidden = !offer;
    downloadBtn.textContent = state === "downloading" ? "Downloading speech pack..." : "Download speech pack";
    downloadBtn.setAttribute("aria-disabled", state === "downloading" ? "true" : "false");
    micBtn.disabled = state === "downloadable" || state === "downloading" || state === "unavailable";
    // (#652) A focused control that is hidden or disabled would drop focus to the page. Focus moves to the control that replaces it.
    if (focused === downloadBtn && downloadBtn.hidden) (micBtn.disabled ? textarea : micBtn).focus();
    else if (focused === micBtn && micBtn.disabled) (downloadBtn.hidden ? textarea : downloadBtn).focus();
  };
  controller = cards.add(VA.createVoiceInput({
    SR,
    lang,
    onState: show,
    onFinal: (heard) => {
      textarea.value = VA.appendTranscript(textarea.value, heard);
    },
    isPageCurrent: resumeVoicePageOpen,
    isShown: () => VA.isShown(card), // (#36) a hidden or removed card cannot listen
  }));

  cancelBtn.addEventListener("click", () => controller.cancel());

  micBtn.addEventListener("click", async () => {
    // (#607) Checking and stopping take no click: Cancel ends a check, and Stop has already been pressed while stopping.
    // (#652) A download in progress takes no click either: the mic waits for the pack, and the download control reports it.
    if (uiState === "checking" || uiState === "stopping" || uiState === "downloading") return;
    if (controller.isListening()) { controller.stop(); return; }
    // (#571) A locked page takes no click: nothing is checked or started.
    if (!controller.canBegin()) return;
    // Each click takes a start ticket. Cancel, submit, replacement or leaving the step makes it stale, so an availability
    // answer that arrives late cannot start listening on a card the member has already left.
    const ticket = controller.beginStart();
    const state = await VA.checkOnDevice(SR, lang);
    if (!controller.isCurrentStart(ticket)) return; // cancelled, timed out, submitted, replaced or left while the check ran
    if (state === "available") {
      controller.start();
      return;
    }
    // (#652) A pack the browser can download is offered, never started: the member presses Download speech pack to ask for it.
    if (state === "downloadable") {
      show("downloadable", "Speech on this device needs a language pack. Your browser can download it. Nothing downloads unless you press Download speech pack. You can type your answer instead.");
      return;
    }
    // Any other state leaves the typed answer as the only path. A remote recognizer is never used.
    show("unavailable", state === "downloading"
      ? "The speech pack is still downloading on this device. You can type your answer instead."
      : "Speech on this device is not available here. You can type your answer instead.");
  });

  // (#652) The explicit download. Only the offer shown after a "downloadable" check starts it. A click here never starts listening, and
  // the browser's answer decides what the page says next. A result that arrives after a cancel, a lock, or a hidden or removed card is ignored.
  downloadBtn.addEventListener("click", async () => {
    if (uiState !== "downloadable") return;
    if (!controller.canBegin()) return; // (#571, #36) a locked page, a hidden or a removed card downloads nothing
    const t = controller.beginInstall();
    show("downloading", "Your browser is downloading the speech pack for this device. You can keep typing your answer.");
    const installed = await VA.installPack(SR, lang);
    if (!controller.isCurrentInstall(t)) return; // stale: cancelled, left, locked or removed while the download ran
    if (!installed) {
      controller.endInstall(t);
      show("unavailable", "The speech pack was not installed on this device. You can type your answer instead.");
      return;
    }
    // The pack is confirmed by asking the browser again. Speech does not start here: the member presses Speak my answer for that.
    const after = await VA.checkOnDevice(SR, lang);
    if (!controller.isCurrentInstall(t)) return;
    controller.endInstall(t);
    if (after === "available") {
      show("ready", "Speech is ready on this device. Press Speak my answer when you want to start. Nothing listens until you press it.");
      return;
    }
    show("unavailable", "Speech on this device is still not ready. You can type your answer instead.");
  });
}

// (#653) Each answer is read from its own question's card, by position, as on the skill-scan page (#651). No selector is built from a
// server ID, so a duplicate or unusual ID cannot alias another question's field or throw while answers are collected. A missing card
// means the question was never shown, so no answer is invented for it: the round fails instead.
function collectResumeAnswers() {
  const cards = Array.from(document.getElementById("resume-questions-list").children);
  return currentResumeQuestions.map((q, index) => {
    const card = cards[index];
    if (!card) throw new Error(RESUME_INVALID_ROUND_MESSAGE);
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

async function submitResumeAnswers(forceFinish) {
  // A round already being analyzed is not sent again: a repeated click or key press does nothing.
  if (resumeSubmitInFlight) return;
  // (#36) Answers are not sent while speech input is listening or waiting for its availability check. Press Stop, check the answer, then Continue.
  if (typeof window !== "undefined" && window.VoiceAnswer && window.VoiceAnswer.isBusy()) {
    const busyError = document.getElementById("resume-questions-error");
    busyError.textContent = window.VoiceAnswer.busyMessage();
    busyError.hidden = false;
    return;
  }
  // Sending answers ends any listening first. Text already heard is in the answer box; anything still pending is dropped.
  cancelResumeVoiceInput();
  const questionsError = document.getElementById("resume-questions-error");
  questionsError.hidden = true;
  resumeRecheckBtn.hidden = true;

  // The outgoing history is a copy. The page's own history changes only after the AI answers, so a failed call leaves it
  // as it was and the retry sends each answer once.
  // (#653) A round whose answers cannot be read from the screen is not sent: the typed answers stay as they are.
  let answered;
  try {
    answered = collectResumeAnswers();
  } catch (err) {
    showResumeError(questionsError, err.message);
    return;
  }
  const outgoingHistory = [...resumeState.history, ...answered];
  const flowId = resumeFlowId;
  resumeSubmitInFlight = true;
  // (#658) No unsent-answer save runs while the round is in flight. A save that was already due is cancelled.
  resumeTimers.clear(resumeAnswerSaveTimer);
  resumeAnswerSaveTimer = null;
  resumeAnswerSavesStopped = true;

  resumeQuestionsState.hidden = true;
  resumeLoadingState.hidden = false;
  startProcessingState(resumeLoadingState, [
    "Reviewing your answers...",
    "Deciding what to ask next...",
  ]);

  const effectiveForceFinish = forceFinish || resumeState.roundNumber >= RESUME_MAX_ROUNDS;

  try {
    const res = await authedFetch("/api/career/resume-discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        resume_data: { roles: resumeState.roles },
        categories: resumeState.categories,
        history: outgoingHistory,
        force_finish: effectiveForceFinish,
        round_number: resumeState.roundNumber,
        state_token: resumeStateToken,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      if (res.status === 409 && err.code === INTERVIEW_CHANGED_CODE) {
        throw new InterviewChangedError(typeof err.detail === "string" ? err.detail : "");
      }
      throw new Error(formatErrorDetail(err.detail, `Request failed (${res.status})`));
    }
    const data = await res.json();
    if (flowId !== resumeFlowId) return; // the interview was reset or the draft was read again while this round ran
    // (#653) A questions reply is refused before any state changes when its IDs fail resumeBatchProblem against the answers sent. The
    // token and history stay as they were, and the typed answers stay on screen for a retry.
    if (data.stage !== "confirm" && resumeBatchProblem(data.questions, outgoingHistory) !== null) throw new Error(RESUME_INVALID_ROUND_MESSAGE);
    resumeStateToken = data.state_token || null;  // the saved interview now has this state; the next round must send its token

    stopProcessingState(resumeLoadingState);
    resumeLoadingState.hidden = true;

    if (data.stage === "confirm") {
      // Analysis has produced the structured suggestions. The raw answers are no longer needed on this page:
      // clear them now, while the member reviews the suggestions, so nothing is held in memory or in the answer boxes.
      // Suggestions and the review screen are kept. A failed call (catch below) keeps the answers so the member can retry.
      resumeState.history = [];
      resumeHeldSnapshot = null;
      currentResumeQuestions = [];
      disposeResumeVoiceInput();
      const answerBoxes = document.getElementById("resume-questions-list");
      if (answerBoxes) answerBoxes.replaceChildren();
      resumeState.discoveredFacts = data.discovered_facts || [];
      renderResumeReview();
      resumeReviewState.hidden = false;
    } else {
      resumeState.history = outgoingHistory;  // committed only now that the AI has answered
      currentResumeQuestions = data.questions || [];
      resumeState.roundNumber += 1;
      resumeHeldSnapshot = heldSnapshotFor(heldInterviewKey(), resumeStateToken);  // the committed answers belong to exactly this state and token
      resetResumeAnswerKeeping();  // (#658) a new batch starts a new answer window; the sent round's unsent copy was removed by the server
      renderResumeQuestionsBatch(currentResumeQuestions);
      resumeQuestionsState.hidden = false;
    }
  } catch (err) {
    if (flowId !== resumeFlowId) return; // an abandoned round reports nothing onto the page
    // (#665) Not accepted. Saving reopens only when no removal is still unresolved: until the server's saved state is known, the pause stays.
    resumeAnswerSavesStopped = resumeAnswerWindowClosed || resumeRemovalUnresolved;  // (#658) not accepted: the text is kept again, unless its time has passed (#661) or a removal is unresolved (#665)
    stopProcessingState(resumeLoadingState);
    resumeLoadingState.hidden = true;
    resumeQuestionsState.hidden = false;
    if (err instanceof InterviewChangedError) {
      showInterviewChanged(err.message);
      return;
    }
    showResumeError(questionsError, err.message || "Something went wrong. Please try again.");
  } finally {
    if (flowId === resumeFlowId) resumeSubmitInFlight = false;
  }
}

document.getElementById("resume-questions-submit-btn").addEventListener("click", () => submitResumeAnswers(false));
document.getElementById("resume-questions-finish-btn").addEventListener("click", () => submitResumeAnswers(true));

function renderResumeReview() {
  const rolesContainer = document.getElementById("resume-roles-list");
  rolesContainer.innerHTML = "";

  resumeState.roles.forEach((role, idx) => {
    const card = document.createElement("div");
    card.className = "entry-summary-card";

    const header = document.createElement("div");
    header.className = "entry-summary-header";
    const titleSpan = document.createElement("span");
    titleSpan.className = "hint";
    titleSpan.textContent = "Role " + (idx + 1);
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "entry-remove-btn";
    removeBtn.textContent = "Remove";
    removeBtn.addEventListener("click", () => {
      resumeState.roles.splice(idx, 1);
      renderResumeReview();
    });
    header.appendChild(titleSpan);
    header.appendChild(removeBtn);
    card.appendChild(header);

    const roleOptions = allExperiences.map((e) => ({
      id: e.id,
      label: e.organization + " — " + e.title + (e.start_date ? " (" + e.start_date + ")" : ""),
    }));
    card.appendChild(makeMatchSelect(roleOptions, findBestExperienceMatch(role), (id) => {
      role.existing_id = id;
    }));

    card.appendChild(makeTextField("Title", role.title, (v) => { role.title = v; }));
    card.appendChild(makeTextField("Organization", role.organization, (v) => { role.organization = v; }));

    const datesRow = document.createElement("div");
    datesRow.className = "field-row";
    datesRow.appendChild(makeTextField("Start date", role.start_date, (v) => { role.start_date = v; }));
    datesRow.appendChild(makeTextField("End date", role.end_date, (v) => { role.end_date = v; }));
    card.appendChild(datesRow);

    const bulletsField = document.createElement("label");
    bulletsField.className = "field";
    const bulletsSpan = document.createElement("span");
    bulletsSpan.textContent = "What you did";
    const bulletsTextarea = document.createElement("textarea");
    bulletsTextarea.rows = 4;
    bulletsTextarea.value = (role.bullets || []).join("\n");
    bulletsTextarea.addEventListener("input", () => {
      role.bullets = bulletsTextarea.value.split("\n").map((b) => b.trim()).filter(Boolean);
    });
    bulletsField.appendChild(bulletsSpan);
    bulletsField.appendChild(bulletsTextarea);
    card.appendChild(bulletsField);

    rolesContainer.appendChild(card);
  });

  renderResumeEducation();
  renderResumeCertifications();
  renderResumeSkills();
  renderResumeFacts();
  renderImportMatchNote();
}

function renderResumeEducation() {
  const container = document.getElementById("resume-education-list");
  if (!container) return;
  container.innerHTML = "";
  document.getElementById("resume-education-block").hidden = resumeState.education.length === 0;

  resumeState.education.forEach((entry, idx) => {
    const card = document.createElement("div");
    card.className = "entry-summary-card";

    const header = document.createElement("div");
    header.className = "entry-summary-header";
    const label = document.createElement("span");
    label.className = "hint";
    label.textContent = "Education " + (idx + 1);
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "entry-remove-btn";
    removeBtn.textContent = "Remove";
    removeBtn.addEventListener("click", () => {
      resumeState.education.splice(idx, 1);
      renderResumeEducation();
    });
    header.appendChild(label);
    header.appendChild(removeBtn);
    card.appendChild(header);

    const eduOptions = allEducation.map((e) => ({
      id: e.id,
      label: e.institution + (e.degree ? " — " + e.degree : ""),
    }));
    card.appendChild(makeMatchSelect(eduOptions, findBestEducationMatch(entry), (id) => {
      entry.existing_id = id;
    }));

    card.appendChild(makeTextField("Institution", entry.institution, (v) => { entry.institution = v; }));
    card.appendChild(makeTextField("Degree", entry.degree, (v) => { entry.degree = v; }));
    card.appendChild(makeTextField("Field of study", entry.field_of_study, (v) => { entry.field_of_study = v; }));
    card.appendChild(makeTextField("Graduation date", entry.graduation_date, (v) => { entry.graduation_date = v; }));

    container.appendChild(card);
  });
}

function renderResumeCertifications() {
  const container = document.getElementById("resume-certifications-list");
  if (!container) return;
  container.innerHTML = "";
  document.getElementById("resume-certifications-block").hidden = resumeState.certifications.length === 0;

  resumeState.certifications.forEach((entry, idx) => {
    const card = document.createElement("div");
    card.className = "entry-summary-card";

    const header = document.createElement("div");
    header.className = "entry-summary-header";
    const label = document.createElement("span");
    label.className = "hint";
    label.textContent = "Certification " + (idx + 1);
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "entry-remove-btn";
    removeBtn.textContent = "Remove";
    removeBtn.addEventListener("click", () => {
      resumeState.certifications.splice(idx, 1);
      renderResumeCertifications();
    });
    header.appendChild(label);
    header.appendChild(removeBtn);
    card.appendChild(header);

    const certOptions = allCertifications.map((c) => ({
      id: c.id,
      label: c.name + (c.issuer ? " — " + c.issuer : ""),
    }));
    card.appendChild(makeMatchSelect(certOptions, findBestCertificationMatch(entry), (id) => {
      entry.existing_id = id;
    }));

    card.appendChild(makeTextField("Certification name", entry.name, (v) => { entry.name = v; }));
    card.appendChild(makeTextField("Issuer", entry.issuer, (v) => { entry.issuer = v; }));
    card.appendChild(makeTextField("Date", entry.date, (v) => { entry.date = v; }));

    container.appendChild(card);
  });
}

// Skills the document lists that are NOT already in the profile. Skills that
// match one already saved are counted and hidden, so nothing is duplicated.
// Each new skill is a checkbox the candidate controls; nothing saves until
// they press Save.
function skillAlreadySaved(name) {
  const key = normalizeKey(name);
  return (typeof allSkills !== "undefined" ? allSkills : []).some((s) => normalizeKey(s.name) === key);
}

function renderResumeSkills() {
  const block = document.getElementById("resume-skills-block");
  const list = document.getElementById("resume-skills-list");
  const note = document.getElementById("resume-skills-note");
  list.textContent = "";
  const found = resumeState.skills || [];
  block.hidden = found.length === 0;
  if (!found.length) return;

  const fresh = found.filter((n) => !skillAlreadySaved(n));
  resumeState.newSkills = fresh;
  const dup = found.length - fresh.length;
  note.textContent = fresh.length
    ? fresh.length + " new skill" + (fresh.length === 1 ? "" : "s") + " from your document. Untick any you don’t want." + (dup ? " " + dup + " you already have " + (dup === 1 ? "is" : "are") + " not shown." : "")
    : "All " + found.length + " skills in your document are already in your profile. Nothing to add.";
  for (const name of fresh) {
    const li = document.createElement("li");
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = true;
    box.dataset.skill = name;
    label.appendChild(box);
    label.appendChild(document.createTextNode(" " + name));
    li.appendChild(label);
    list.appendChild(li);
  }
}

// One line up top: how much of this document is already in the profile.
function renderImportMatchNote() {
  const el = document.getElementById("resume-match-note");
  const parts = [];
  const roleMatches = resumeState.roles.filter((r) => findBestExperienceMatch(r)).length;
  if (resumeState.roles.length) parts.push(roleMatches + " of " + resumeState.roles.length + " roles match ones you already have");
  const eduMatches = resumeState.education.filter((e) => findBestEducationMatch(e)).length;
  if (resumeState.education.length) parts.push(eduMatches + " of " + resumeState.education.length + " education entries");
  const certMatches = resumeState.certifications.filter((c) => findBestCertificationMatch(c)).length;
  if (resumeState.certifications.length) parts.push(certMatches + " of " + resumeState.certifications.length + " certifications");
  el.hidden = parts.length === 0;
  el.textContent = parts.length ? "Already in your profile: " + parts.join(", ") + ". Matches are preselected as updates, so they won’t be duplicated; change any you disagree with." : "";
}

function renderResumeFacts() {
  const factsContainer = document.getElementById("resume-facts-list");
  factsContainer.innerHTML = "";
  document.getElementById("resume-facts-block").hidden = resumeState.discoveredFacts.length === 0;

  resumeState.discoveredFacts.forEach((fact, idx) => {
    const card = document.createElement("div");
    card.className = "entry-summary-card";

    const header = document.createElement("div");
    header.className = "entry-summary-header";
    const categorySpan = document.createElement("span");
    categorySpan.className = "hint";
    categorySpan.textContent = fact.category || "";
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "entry-remove-btn";
    removeBtn.textContent = "Remove";
    removeBtn.addEventListener("click", () => {
      resumeState.discoveredFacts.splice(idx, 1);
      renderResumeFacts();
    });
    header.appendChild(categorySpan);
    header.appendChild(removeBtn);
    card.appendChild(header);

    const textareaLabel = document.createElement("label");
    textareaLabel.className = "field";
    const textarea = document.createElement("textarea");
    textarea.rows = 2;
    textarea.value = fact.bullet_text || "";
    textarea.addEventListener("input", () => { fact.bullet_text = textarea.value; });
    textareaLabel.appendChild(textarea);
    card.appendChild(textareaLabel);

    const selectLabel = document.createElement("label");
    selectLabel.className = "field";
    const selectSpan = document.createElement("span");
    selectSpan.textContent = "Which role does this belong to?";
    const select = document.createElement("select");
    resumeState.roles.forEach((role, roleIdx) => {
      const option = document.createElement("option");
      option.value = String(roleIdx);
      option.textContent = (role.title || "Role " + (roleIdx + 1)) + (role.organization ? " — " + role.organization : "");
      select.appendChild(option);
    });
    if (fact.roleIndex !== undefined) select.value = String(fact.roleIndex);
    fact.roleIndex = select.value ? Number(select.value) : 0;
    select.addEventListener("change", () => { fact.roleIndex = Number(select.value); });
    selectLabel.appendChild(selectSpan);
    selectLabel.appendChild(select);
    card.appendChild(selectLabel);

    factsContainer.appendChild(card);
  });
}

document.getElementById("resume-save-btn").addEventListener("click", async () => {
  // A repeated press while a save is pending sends nothing more.
  if (resumeSaveBtn.disabled) return;
  const saveError = document.getElementById("resume-save-error");
  saveError.hidden = true;
  resumeSaveRecheckBtn.hidden = true;
  resumeSaveBtn.disabled = true;

  // This save's generation. Start over, a new upload, or a re-check moves resumeFlowId on, and a reply that returns after that
  // describes an older interview. Such a reply must not change the page, its state or its token, or show its own success or
  // failure. The skills are the ones ticked when Save was pressed, not the ones on the page when the reply comes back.
  const saveFlowId = resumeFlowId;
  const isCurrentSave = () => saveFlowId === resumeFlowId;
  const selectedSkills = Array.from(document.querySelectorAll("#resume-skills-list input[type=checkbox]"))
    .filter((box) => box.checked)
    .map((box) => box.dataset.skill);

  try {
    const res = await authedFetch("/api/career/resume-save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        roles: resumeState.roles,
        education: resumeState.education,
        certifications: resumeState.certifications,
        confirmed_facts: resumeState.discoveredFacts.map((f) => ({
          bullet_text: f.bullet_text,
          role_index: f.roleIndex,
        })),
        state_token: resumeStateToken,  // the saved interview this page is showing; the server refuses anything stale
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      if (res.status === 409 && err.code === INTERVIEW_CHANGED_CODE) {
        throw new InterviewChangedError(typeof err.detail === "string" ? err.detail : "");
      }
      throw new Error(formatErrorDetail(err.detail, `Request failed (${res.status})`));
    }
    const saved = await res.json();

    // New skills ticked when Save was pressed, saved one by one through the normal skills route. The profile write is
    // already committed, so these finish even if the page has moved on; they change only the Career Profile.
    // Each skill gets its own outcome (#582): added; refused, with nothing written; or not confirmed, when the reply was lost or uncertain.
    // A failure on one skill never turns the committed profile save into an error, and the other skills still go on.
    const skillOutcomes = [];
    for (const skill of selectedSkills) {
      const payload = { name: skill, source_text: null, experience_id: null };
      const slot = "review-skill:" + skill;
      let skillRes;
      try {
        skillRes = await CTOperationKeys.run(slot, payload, null, (headers) => authedFetch("/api/career/skills", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify(payload),
        }));
      } catch (err) {
        skillOutcomes.push({ skill, state: "unconfirmed" });
        continue;
      }
      if (skillRes.ok) skillOutcomes.push({ skill, state: "added" });
      else if (CTOperationKeys.answerIsUncertain(skillRes.status)) skillOutcomes.push({ skill, state: "unconfirmed" });
      else skillOutcomes.push({ skill, state: "refused" });
    }
    const skillsAdded = skillOutcomes.filter((o) => o.state === "added").length;
    const skillsRefused = skillOutcomes.filter((o) => o.state === "refused").map((o) => o.skill);
    const skillsUnconfirmed = skillOutcomes.filter((o) => o.state === "unconfirmed").map((o) => o.skill);

    // Only the save that belongs to the interview on this page may change it. A late success leaves the page as it is.
    if (isCurrentSave()) {
      resumeReviewState.hidden = true;
      resumeState.skills = [];
      resumeState.roles = [];
      resumeState.education = [];
      resumeState.certifications = [];
      resumeState.discoveredFacts = [];
      resumeState.history = [];
      resumeHeldSnapshot = null;
      resumeState.roundNumber = 1;
      // Clear the answer boxes and the pending questions: the typed or spoken answers are no longer needed once saved.
      disposeResumeVoiceInput();
      currentResumeQuestions = [];
      const questionsList = document.getElementById("resume-questions-list");
      if (questionsList) questionsList.replaceChildren();
      currentDraft = null;
      resumeStateToken = null;  // the interview is saved and its draft is gone; nothing on this page may be saved again

      const parts = [];
      if (saved.created_count) parts.push(saved.created_count + " new");
      if (saved.updated_count) parts.push(saved.updated_count + " updated in your existing profile");
      if (skillsAdded) parts.push(skillsAdded + (skillsAdded === 1 ? " skill" : " skills") + " added");
      let summary = parts.length ? "Saved to your Career Profile: " + parts.join(", ") + "." : "Your changes were saved to your Career Profile.";
      // The profile save is committed; say plainly which skills were not added, and which may or may not have been (#582).
      if (skillsRefused.length) summary += " Not added: " + skillsRefused.join(", ") + ".";
      if (skillsUnconfirmed.length) {
        summary += " Could not be confirmed: " + skillsUnconfirmed.join(", ") + ". Check your Skills list before you add them again.";
      }
      document.getElementById("resume-save-summary-text").textContent = summary;
      document.getElementById("resume-save-summary").hidden = false;
    }

    // The Career Profile lists show the saved profile, whichever interview the page is on now.
    await loadExperiences();
    await loadEducation();
    await loadCertifications();
    if ((skillsAdded || skillsUnconfirmed.length) && typeof loadSkills === "function") await loadSkills();
  } catch (err) {
    // A refusal or failure from a save for an interview this page no longer shows is not shown here.
    if (!isCurrentSave()) return;
    if (err instanceof InterviewChangedError) {
      showSaveInterviewChanged(err.message);
      return;
    }
    showResumeError(saveError, err.message || "Something went wrong saving your roles.");
  } finally {
    // A late save leaves the page's Save button to the interview the page now shows.
    if (isCurrentSave()) resumeSaveBtn.disabled = false;
  }
});

document.getElementById("resume-save-continue-btn").addEventListener("click", () => {
  document.getElementById("resume-save-summary").hidden = true;
  resumeUploadForm.reset();
  resumeUploadState.hidden = false;
});
