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

let currentDraft = null;

// Bumps whenever a request is abandoned: the interview is reset, or the saved draft is read again. A late reply from an
// older request then cannot change the page. The in-flight flag stops a repeated click or key press from sending a round twice.
let resumeFlowId = 0;
let resumeSubmitInFlight = false;

// The state token of the interview this page is showing. The server issues it with the saved draft (read, start and each
// successful round) and checks it before the AI call and again under a lock before the write (PR #74, S4 and S7b). It is
// null when this page holds no current token; the server then refuses the round and changes nothing.
let resumeStateToken = null;
const INTERVIEW_CHANGED_CODE = "interview_changed";
const INTERVIEW_CHANGED_FALLBACK = "This interview was changed in another tab or on another device, so your answers were not sent. Copy anything you want to keep before you check for the latest interview.";
const resumeRecheckBtn = document.getElementById("resume-questions-recheck-btn");
const resumeSaveRecheckBtn = document.getElementById("resume-save-recheck-btn");
const resumeSaveBtn = document.getElementById("resume-save-btn");

// The server refused a round because the saved interview is no longer the one this page is showing.
class InterviewChangedError extends Error {}

// The page's own copy of the interview state the server holds, taken only right after this page received that state from
// the server. It is kept in memory only: never stored, logged, or sent. Question IDs are interview-local, so a replacement
// interview in another tab or on another device can reuse them; this copy lets the page tell the two interviews apart.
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

// Forgets the answers this page holds, so they cannot be sent with an interview they do not belong to.
function dropHeldEvidence() {
  resumeState.history = [];
  resumeHeldSnapshot = null;
}

// Round 2 and later build on the answers from earlier rounds. The server keeps none of them (only structured results are
// saved), so a reload loses them. This page can supply them only while it still holds them from this session, and only when
// the saved draft is the same interview: the same roles, categories, education, certifications, round and question batch as
// the state this page last received. Matching round numbers and question IDs are not enough, because a replacement
// interview started in another tab can reuse both.
function pageHoldsEvidenceFor(draft) {
  return resumeState.history.length > 0
    && resumeHeldSnapshot !== null
    && resumeHeldSnapshot === draftInterviewKey(draft);
}

// True when questions are waiting that need earlier answers this page no longer has. Round one and the review step need
// no earlier answers, so they are never blocked.
function draftNeedsRestart(draft) {
  const pending = (draft && draft.pending_questions) || [];
  if (!pending.length || (draft.round_number || 1) <= 1) return false;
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
  resumeState.history = keepHeldAnswers ? resumeState.history : (draft.history || []);
  // Held answers keep their snapshot. Answers taken from the saved draft are, by definition, that draft's state.
  if (!keepHeldAnswers) resumeHeldSnapshot = resumeState.history.length ? draftInterviewKey(draft) : null;
  resumeState.discoveredFacts = draft.discovered_facts || [];
  resumeState.skills = [];  // not kept in the saved draft; re-import to see skills again
  resumeState.roundNumber = draft.round_number || 1;
  document.getElementById("resume-analysis-summary").textContent = draft.analysis_summary || "";

  if (draft.pending_questions && draft.pending_questions.length) {
    currentResumeQuestions = draft.pending_questions;
    renderResumeQuestionsBatch(currentResumeQuestions);
    resumeQuestionsState.hidden = false;
  } else {
    renderResumeReview();
    resumeReviewState.hidden = false;
  }
}

document.getElementById("resume-draft-continue-btn").addEventListener("click", () => {
  resumeDraftPrompt.hidden = true;
  if (currentDraft) loadDraftIntoState(currentDraft);
});

document.getElementById("resume-draft-discard-btn").addEventListener("click", async () => {
  await authedFetch("/api/career/resume-draft", { method: "DELETE" });
  currentDraft = null;
  resetResumeFlow();
  resumeDraftPrompt.hidden = true;
  resumeUploadState.hidden = false;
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

function renderResumeQuestionsBatch(questions) {
  // The cards are about to be replaced: stop listening and forget their speech controllers first.
  disposeResumeVoiceInput();
  const container = document.getElementById("resume-questions-list");
  container.innerHTML = "";

  questions.forEach((q) => {
    const card = document.createElement("div");
    card.className = "question-card";

    const p = document.createElement("p");
    p.textContent = q.question;
    card.appendChild(p);

    if (q.type === "detail") {
      const label = document.createElement("label");
      label.className = "field";
      const textarea = document.createElement("textarea");
      textarea.rows = 3;
      textarea.dataset.qid = q.id;
      textarea.placeholder = "Your answer, in your own words...";
      label.appendChild(textarea);
      card.appendChild(label);
      attachVoiceAnswer(card, textarea);
    } else {
      const options = document.createElement("div");
      options.className = "question-options";
      options.innerHTML = `
        <label><input type="radio" name="${escapeHtml(q.id)}" value="yes" /> Yes</label>
        <label><input type="radio" name="${escapeHtml(q.id)}" value="no" /> No</label>
        <label><input type="radio" name="${escapeHtml(q.id)}" value="skip" checked /> Not sure / skip</label>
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

// Leaving the question step stops listening: manual entry hides the resume section, or the profile step is hidden.
(function stopSpeechWhenLeavingStep() {
  const watched = ["resume-entry-section", "step-profile"]
    .map((id) => document.getElementById(id))
    .filter(Boolean);
  if (!watched.length || typeof MutationObserver !== "function") return;
  const observer = new MutationObserver(() => {
    if (watched.some((el) => el.hidden)) cancelResumeVoiceInput();
  });
  for (const el of watched) observer.observe(el, { attributes: true, attributeFilter: ["hidden"] });
})();

// Leaving the page stops listening as well.
window.addEventListener("pagehide", () => cancelResumeVoiceInput());

// Optional "Speak my answer" for a detail answer. Offered only when the browser has the on-device speech API.
// The typed box stays the answer; the transcript is appended to it and is sent only by the existing Continue button.
// See js/voiceAnswer.js for the rules and sources. No audio is recorded or stored.
function attachVoiceAnswer(card, textarea) {
  const VA = window.VoiceAnswer;
  const SR = VA && VA.getRecognitionCtor(window);
  if (!SR) return; // typed answer only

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
  row.append(micBtn, cancelBtn, status);
  card.appendChild(row);

  let controller = null;
  const show = (state, message) => {
    status.textContent = message || "";
    const listening = state === "listening";
    micBtn.textContent = listening ? "Stop" : "Speak my answer";
    cancelBtn.hidden = !listening;
  };
  controller = resumeVoiceCards.add(VA.createVoiceInput({
    SR,
    lang,
    onState: show,
    onFinal: (heard) => {
      textarea.value = VA.appendTranscript(textarea.value, heard);
    },
  }));

  cancelBtn.addEventListener("click", () => controller.cancel());

  let awaitingPackApproval = false;
  micBtn.addEventListener("click", async () => {
    if (controller.isListening()) { controller.stop(); return; }
    // Each click takes a start ticket. Cancel, submit, replacement or leaving the step makes it stale, so an availability
    // answer that arrives late cannot start listening on a card the member has already left.
    const ticket = controller.beginStart();
    if (awaitingPackApproval) {
      // Second click = the member's explicit approval of the language-pack download. Nothing downloads before this.
      awaitingPackApproval = false;
      micBtn.disabled = true;
      const ok = await VA.installPack(SR, lang);
      micBtn.disabled = false;
      if (!controller.isCurrentStart(ticket)) return;
      micBtn.textContent = "Speak my answer";
      status.textContent = ok
        ? "Speech pack installed. Press Speak my answer to start."
        : "The speech pack could not be installed. You can type your answer instead.";
      return;
    }
    const state = await VA.checkOnDevice(SR, lang);
    if (!controller.isCurrentStart(ticket)) return; // cancelled, submitted, replaced or left while the check ran
    if (state === "available") {
      controller.start();
      return;
    }
    if (state === "downloadable") {
      awaitingPackApproval = true;
      status.textContent = "Speech on this device needs a language pack. Press Download speech pack to approve it.";
      micBtn.textContent = "Download speech pack";
      return;
    }
    status.textContent = "Speech on this device is not available here. You can type your answer instead.";
    micBtn.disabled = true;
  });
}

function collectResumeAnswers() {
  return currentResumeQuestions.map((q) => {
    let answer;
    if (q.type === "detail") {
      const textarea = document.querySelector(`#resume-questions-list textarea[data-qid="${q.id}"]`);
      answer = textarea ? textarea.value.trim() : "";
    } else {
      const selected = document.querySelector(`#resume-questions-list input[name="${q.id}"]:checked`);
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
  // Sending answers ends any listening first. Text already heard is in the answer box; anything still pending is dropped.
  cancelResumeVoiceInput();
  const questionsError = document.getElementById("resume-questions-error");
  questionsError.hidden = true;
  resumeRecheckBtn.hidden = true;

  // The outgoing history is a copy. The page's own history changes only after the AI answers, so a failed call leaves it
  // as it was and the retry sends each answer once.
  const answered = collectResumeAnswers();
  const outgoingHistory = [...resumeState.history, ...answered];
  const flowId = resumeFlowId;
  resumeSubmitInFlight = true;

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
      resumeHeldSnapshot = heldInterviewKey();  // the committed answers belong to exactly this state
      renderResumeQuestionsBatch(currentResumeQuestions);
      resumeQuestionsState.hidden = false;
    }
  } catch (err) {
    if (flowId !== resumeFlowId) return; // an abandoned round reports nothing onto the page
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
    let skillsAdded = 0;
    for (const skill of selectedSkills) {
      const skillRes = await authedFetch("/api/career/skills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: skill, source_text: null, experience_id: null }),
      });
      if (skillRes.ok) skillsAdded += 1;
    }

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
      document.getElementById("resume-save-summary-text").textContent =
        parts.length ? "Saved to your Career Profile: " + parts.join(", ") + "." : "Your changes were saved to your Career Profile.";
      document.getElementById("resume-save-summary").hidden = false;
    }

    // The Career Profile lists show the saved profile, whichever interview the page is on now.
    await loadExperiences();
    await loadEducation();
    await loadCertifications();
    if (skillsAdded && typeof loadSkills === "function") await loadSkills();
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
