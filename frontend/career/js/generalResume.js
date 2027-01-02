// General resume: build a polished resume straight from the whole Career
// Profile, no job posting required - the non-targeted counterpart to
// jobMatch.js's job-targeted builder. Relies on authedFetch()/
// formatErrorDetail() from login.js and startProcessingState()/
// stopProcessingState() from loading.js, both loaded before this file.
// The Ready rule is CTGeneralResumeResult (generalResumeResult.js), loaded before this file.

const generalResumeState = {
  resumeData: null,
};

const generalResumeEmpty = document.getElementById("general-resume-empty");
const generalResumeForm = document.getElementById("general-resume-form");
const generalResumeLoading = document.getElementById("general-resume-loading");
const generalResumeDone = document.getElementById("general-resume-done");
const generalDraftNotice = document.getElementById("general-draft-notice"); // (#657) its copy is in login.html; this file only shows or hides it
const generalResumeStatus = document.getElementById("general-resume-status"); // persistent role="status" region: always on the page, so a change in it is announced
const generalResumeHeading = document.getElementById("general-resume-heading");

// Keyboard focus stays inside this card while it changes. A button that is pressed and then hidden would otherwise leave focus
// on the page body, and a keyboard or screen-reader user would have to start again from the top of the page.
function focusGeneralResume(el) {
  if (el && typeof el.focus === "function") el.focus({ preventScroll: true });
}
// (#631, N16) True while the member is still waiting on a build: focus is on the loading card or the build form, or has dropped to the page.
// Focus on anything else is the member's own choice (typing in another field), and it is not taken from them.
function memberIsWaitingOnGeneralBuild() {
  const active = document.activeElement;
  return !active || active === document.body || generalResumeLoading.contains(active) || generalResumeForm.contains(active);
}

// Say it by changing the text of the live region. It is emptied when a build starts (and on Build again), so the same sentence is announced again after a later build.
function announceGeneralResume(text) {
  if (generalResumeStatus) generalResumeStatus.textContent = text;
}

function hideAllGeneralResumeStates() {
  generalResumeEmpty.hidden = true;
  generalResumeForm.hidden = true;
  generalResumeLoading.hidden = true;
  generalResumeDone.hidden = true;
  if (generalDraftNotice) generalDraftNotice.hidden = true; // (#657) shown again only on a confirmed ready result
}

function startGeneralResumeFlow(event) {
  const reduceMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.getElementById("general-resume-card").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  hideAllGeneralResumeStates();
  generalResumeForm.hidden = false;
  // (#611) While the same details are blocked after an uncertain answer, the form says so as it opens, not only when Build is pressed.
  if (generalBuildBlockedNow()) {
    const errorEl = document.getElementById("general-resume-error");
    errorEl.textContent = GENERAL_UNCERTAIN_MESSAGE;
    errorEl.hidden = false;
  }
  // Only when the button was pressed from the keyboard (it shows a keyboard focus ring, :focus-visible). A mouse or touch tap, or the
  // "next step" shortcut clicking this button for the person, must not pop up an on-screen keyboard.
  const button = event && event.currentTarget;
  if (button && typeof button.matches === "function" && button.matches(":focus-visible")) focusGeneralResume(document.getElementById("general-resume-build-btn"));
}

document.getElementById("general-resume-hero-btn-2").addEventListener("click", startGeneralResumeFlow);
document.getElementById("general-resume-start-btn").addEventListener("click", startGeneralResumeFlow);

document.getElementById("general-resume-cancel-btn").addEventListener("click", () => {
  hideAllGeneralResumeStates();
  generalResumeEmpty.hidden = false;
  focusGeneralResume(document.getElementById("general-resume-start-btn"));
});

// (#610) Each click of Build is one intent. Its answer changes this page only while the intent is still current: the page must still belong to
// the account that started it, and no lock, sign-out, account change or newer intent may have ended it. A stale answer, successful or failed,
// changes nothing on the page: no card, status, data, focus, loading or error state. The Requests panel tracks the build when the registry is
// loaded. A build is never sent as an untracked duplicate, and never while the account is not verified.
let generalBuildIntent = null; // the one build that may settle on this page now, or null
let generalBuildSeq = 0;

// (#611) The general result on this page, and the download of it. A download is delivered only while the result it started for is still the one
// shown, on the same page and for the same account. A new build, Build again, a lock or a sign-out replaces or discards the result, and each of
// those moves the revision on, so an earlier download is stale and writes nothing.
let generalResultRevision = 0;
function discardGeneralResult() {
  generalResultRevision += 1;
  generalResumeState.resumeData = null;
  const button = document.getElementById("general-resume-download-btn");
  if (button) button.disabled = false;
  clearResumeDownloadMessage(document.getElementById("general-download-msg"));
  showGeneralTruthNotice(null); // (#720) what the checks changed belongs to the result, and goes with it
}

// (#720) The same notice the job-targeted resume shows (jobMatch.js).
function showGeneralTruthNotice(notice) {
  if (typeof showTruthNotice === "function") showTruthNotice("general-truth", notice);
}

// The approved uncertainty copy (Dot, founder approval Dec 25). It is shown only for an uncertain answer, never as a success or a failure.
const GENERAL_UNCERTAIN_MESSAGE = "We couldn’t confirm whether your changes were saved.";

function generalBuildAnswerIsObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// The outcome of one answer, by the one shared rule (generalResumeResult.js, the same rule the Requests panel uses). Without that rule nothing is
// Ready, so a page that cannot check a result never claims that it was saved.
function generalBuildOutcome(status, body) {
  const rule = typeof CTGeneralResumeResult !== "undefined" ? CTGeneralResumeResult : null;
  return rule ? rule.outcomeOf(status, body) : "uncertain";
}

function generalBuildPageOwner() {
  return typeof currentPageOwnerSub === "function" ? currentPageOwnerSub() : null;
}

// Current only while this intent is the one in progress and the page still belongs to the account that started it.
function isCurrentGeneralBuild(intent) {
  return generalBuildIntent === intent && generalBuildPageOwner() === intent.owner;
}

// (#611, #612) An answer that may mean the server saved a resume blocks the same build for this account and the same name and contact, in this tab,
// across a reload. The record is written BEFORE the request is sent (#612), so a reload, a lock or a lost reply cannot lose it. A record is removed only
// for a definite answer: a confirmed success (Ready), a refusal before any write, or a request that never left the page (notSent). Any other answer keeps
// it. The record holds the account id, a fingerprint of the name and contact, and the id of one attempt. It never holds the name, the contact or the resume.
// A changed name or contact is different work, and may be built. When the tab cannot be read, written or read back, nothing is sent (fail closed), and an
// unreadable record is never overwritten. The number of records is bounded, and an unresolved record is never dropped to make room: the build is refused.
const GENERAL_BUILD_PENDING_KEY = "ct.generalBuild.pending";
const GENERAL_BUILD_PENDING_LIMIT = 25;
const GENERAL_STORAGE_MESSAGE = "This tab can’t keep a record of your request, so nothing was sent. Your details are still on the page.";
const GENERAL_FULL_MESSAGE = "This tab has too many unconfirmed resume requests, so nothing was sent. Your details are still on the page.";
let generalBuildPendingMemory = []; // this page's copy of the records it last wrote; it stands in only while the tab's storage cannot be read
const generalBuildLiveOps = new Set(); // attempts whose request this page still awaits
const generalBuildHandles = new Map(); // attempt id -> its Requests panel handle, when the registry tracks it
let generalBuildAttemptSeq = 0;

// A short fingerprint of the name and contact that a build sends. It only tells "the same details" from "other details"; it is not a secret.
function generalBuildFingerprint(details) {
  const text = JSON.stringify([details.name, details.contact]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16);
}

// One id per attempt. It is unique within this tab, and it names the record the attempt wrote.
function newGeneralBuildAttemptId() {
  generalBuildAttemptSeq += 1;
  return Date.now().toString(36) + "-" + generalBuildAttemptSeq.toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

function isGeneralBuildPendingRecord(e) {
  return e !== null && typeof e === "object" && typeof e.owner === "string" && e.owner !== ""
    && typeof e.fp === "string" && e.fp !== "" && typeof e.op === "string" && e.op !== "";
}

// The records stored for this tab: a list (empty when there are none), or null when storage cannot be read or holds anything other than a list of
// records. An unreadable record is never taken as an empty one.
function generalBuildStoredRecords() {
  let raw;
  try {
    raw = window.sessionStorage.getItem(GENERAL_BUILD_PENDING_KEY);
  } catch (err) {
    return null;
  }
  if (raw === null) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every(isGeneralBuildPendingRecord) ? parsed : null;
  } catch (err) {
    return null;
  }
}

// Writes the records and reads them back. True only when the stored text is exactly what was written.
function generalBuildWriteRecords(list) {
  const text = list.length ? JSON.stringify(list) : null;
  try {
    const store = window.sessionStorage;
    if (text === null) store.removeItem(GENERAL_BUILD_PENDING_KEY);
    else store.setItem(GENERAL_BUILD_PENDING_KEY, text);
    return store.getItem(GENERAL_BUILD_PENDING_KEY) === text;
  } catch (err) {
    return false;
  }
}

// What this tab holds. When storage cannot be read, this page's own copy stands in and readable is false.
function generalBuildRecordState() {
  const stored = generalBuildStoredRecords();
  if (stored !== null) return { records: stored, readable: true };
  return { records: generalBuildPendingMemory.slice(), readable: false };
}

// True when an unresolved record for this account and these details stands in this tab.
function generalBuildIsUncertain(owner, fp) {
  return generalBuildRecordState().records.some((e) => e.owner === owner && e.fp === fp);
}

// Records one attempt before its request is sent. "ok" only when the record is stored and reads back exactly. "full" when the bound is reached.
// "storage" when the tab cannot be read or written: nothing is sent, and an unreadable or unwritable list is never overwritten.
function claimGeneralBuild(owner, fp, op) {
  const state = generalBuildRecordState();
  if (!state.readable) return "storage";
  if (state.records.length >= GENERAL_BUILD_PENDING_LIMIT) return "full";
  const next = state.records.concat([{ owner, fp, op }]);
  if (!generalBuildWriteRecords(next)) {
    generalBuildWriteRecords(state.records); // only this attempt's record can be in question, and it was never sent: put the earlier list back
    return "storage";
  }
  generalBuildPendingMemory = next;
  generalBuildLiveOps.add(op);
  return "ok";
}

// Removes one attempt's record, and only that one. Another attempt's record, another account's record and an unreadable list are never changed.
function releaseGeneralBuild(owner, op) {
  const keep = (e) => !(e.owner === owner && e.op === op);
  const state = generalBuildRecordState();
  if (!state.readable) {
    generalBuildPendingMemory = generalBuildPendingMemory.filter(keep);
    return;
  }
  const next = state.records.filter(keep);
  if (next.length !== state.records.length && generalBuildWriteRecords(next)) generalBuildPendingMemory = next;
}

// The name and contact that Build sends, from Your Resume Header. Null when they are not loaded or not both present.
function generalBuildDetailsNow() {
  try {
    const name = (profileBasics.display_name || "").trim();
    const contact = (headerContactText(profileBasics) || "").trim();
    return name && contact ? { name, contact } : null;
  } catch (err) {
    return null;
  }
}

function generalBuildBlockedNow() {
  const owner = generalBuildPageOwner();
  const details = generalBuildDetailsNow();
  return owner !== null && details !== null && generalBuildIsUncertain(owner, generalBuildFingerprint(details));
}

// The end of one attempt. A confirmed success, a refusal before any write and a request that never left the page are definite: the attempt's record is
// removed. Any other answer, including an invalid one, keeps the record, so the same details stay blocked in this tab. A stale answer (the page has since
// been locked, or shows another build) does exactly the same to its own record and nothing else.
function recordGeneralBuildEvidence(intent, outcome) {
  generalBuildLiveOps.delete(intent.op);
  if (outcome !== "uncertain") releaseGeneralBuild(intent.owner, intent.op);
}

// (#612) A build that was started and then refused before anything was sent. The Requests panel records it as refused, not as uncertain.
function settleRefusedUnsent(intent) {
  if (intent.tracked && typeof window !== "undefined" && window.CTRequestStatus) {
    try { window.CTRequestStatus.refuseUnsent(intent.tracked); } catch (e) { /* the registry is optional */ }
  }
  renderRequestsPanel();
}

// (#612) The unresolved records of this account that this page does not show. They are left by an earlier page of this tab (a reload) or by a page
// that was locked. A request this page still awaits, or one the Requests panel already shows, is not a recovered unknown. The copy is the uncertain copy:
// no state is invented, and nothing is retried.
// (#613) A request counts as still awaited only while it is the build in progress on this page, for the account that started it. A lock or a sign-out
// ends that build and removes its live mark, so an unresolved record it leaves is a recovered unknown again, even when the same account is verified on
// this page without a reload.
function generalBuildAttemptIsLive(op) {
  return generalBuildLiveOps.has(op) && generalBuildIntent !== null && generalBuildIntent.op === op && isCurrentGeneralBuild(generalBuildIntent);
}

function generalBuildRecoveredItems() {
  const owner = generalBuildPageOwner();
  if (owner === null) return [];
  const registry = typeof window !== "undefined" ? window.CTRequestStatus : null;
  return generalBuildRecordState().records
    .filter((e) => {
      if (e.owner !== owner || generalBuildAttemptIsLive(e.op)) return false;
      const handle = generalBuildHandles.get(e.op);
      return !(handle && registry && registry.stateOf(handle) !== null);
    })
    .map(() => ({ label: "General resume", state: "uncertain", message: GENERAL_UNCERTAIN_MESSAGE }));
}
if (typeof window !== "undefined") window.CTGeneralResumePending = { recovered: generalBuildRecoveredItems };

// A lock, a sign-out or an account change ends the intent in progress. Nothing it returns later may touch this page.
// The lock ends a build in progress: its loading state stops and the card returns to its empty state. (#611) The result and any download are
// discarded too, so nothing from the locked page can be delivered after the lock.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("ct:page-locked", () => {
    discardGeneralResult();
    if (generalBuildIntent !== null) {
      generalBuildLiveOps.delete(generalBuildIntent.op); // (#613) the build ends here, so its attempt is no longer live on this page
      generalBuildIntent = null;
      stopProcessingState(generalResumeLoading);
    }
    hideAllGeneralResumeStates();
    generalResumeEmpty.hidden = false;
    for (const id of ["general-include-military", "general-include-volunteer"]) { // (#730) the next account starts with both ticked
      const box = document.getElementById(id);
      if (box) box.checked = true;
    }
  });
}

// Starts the one build allowed on this page, or refuses it. A refused build sends nothing: a build is already in progress, the account is not
// verified, or the tracked request cannot be started. When the registry is not loaded at all, the build runs untracked.
function beginGeneralBuild() {
  if (generalBuildIntent !== null) return { refused: "in-progress" };
  const owner = generalBuildPageOwner();
  if (owner === null) return { refused: "unverified" };
  let tracked = null;
  const registry = typeof window !== "undefined" ? window.CTRequestStatus : null;
  if (registry) {
    try {
      if (registry.currentOwner() === null) return { refused: "unverified" };
      if (registry.hasActive("general-build")) return { refused: "in-progress" };
      tracked = registry.start("general-build");
    } catch (err) {
      return { refused: "registry" };
    }
    if (tracked === null) return { refused: "registry" };
  }
  const intent = { id: ++generalBuildSeq, owner, tracked };
  generalBuildIntent = intent;
  renderRequestsPanel();
  return { intent };
}

// Settles this build's registry record, when it has one, and returns the outcome that the card and the Requests panel both show. Returns null
// when the record is no longer current (another account, a sign-out, a lock): the answer then belongs to nothing on this page.
function settleGeneralBuild(intent, status, body) {
  let outcome = generalBuildOutcome(status, body);
  if (intent.tracked && typeof window !== "undefined" && window.CTRequestStatus) {
    try {
      window.CTRequestStatus.settle(intent.tracked, status, body);
      const state = window.CTRequestStatus.stateOf(intent.tracked);
      if (state === null) outcome = null;
      else if (state !== "active") outcome = state; // the panel's own state wins, so the card and the panel agree
    } catch (err) {
      // the registry is optional: this build's own outcome is used
    }
  }
  renderRequestsPanel();
  return outcome;
}

// A request that threw. One that authedFetch never sent (notSent) is a known failure before any write. Anything else may have reached the
// server, so it is uncertain.
function settleFailedGeneralBuild(intent, err) {
  if (!(err && err.notSent)) return settleGeneralBuild(intent, null, undefined);
  if (intent.tracked && typeof window !== "undefined" && window.CTRequestStatus) {
    try { window.CTRequestStatus.refuseUnsent(intent.tracked); } catch (e) { /* the registry is optional */ }
  }
  renderRequestsPanel();
  return "rejected";
}

function renderRequestsPanel() {
  try {
    if (window.CTRequestsPanel) window.CTRequestsPanel.render();
  } catch (err) {
    // the panel is optional
  }
}

document.getElementById("general-resume-build-btn").addEventListener("click", async () => {
  const errorEl = document.getElementById("general-resume-error");
  errorEl.hidden = true;

  // The name and contact details come from Your Resume Header, the one saved place for them.
  const name = (profileBasics.display_name || "").trim();
  const contact = (headerContactText(profileBasics) || "").trim();
  // (#730) Saved military and volunteer service print unless the member unticks them.
  const includeService = (kind) => (document.getElementById("general-include-" + kind) || {}).checked !== false;
  if (!name || !contact) {
    errorEl.textContent = "Please save your name and contact details in Your Resume Header first.";
    errorEl.hidden = false;
    return;
  }

  // (#610, #612) A build already in progress on this page is the active duplicate: it is left as it is, nothing is sent again, and nothing is
  // shown as uncertain. Only a record that this page does not hold for a build in progress is a recovered unknown.
  const registryNow = typeof window !== "undefined" ? window.CTRequestStatus : null;
  if (generalBuildIntent !== null || (registryNow && registryNow.hasActive("general-build"))) return;

  // (#611, #612) The same details with an unresolved record are refused before anything is sent. The approved uncertainty copy stays on the page.
  const details = { name, contact };
  const fingerprint = generalBuildFingerprint(details);
  const ownerNow = generalBuildPageOwner();
  if (ownerNow !== null && generalBuildIsUncertain(ownerNow, fingerprint)) {
    errorEl.textContent = GENERAL_UNCERTAIN_MESSAGE;
    errorEl.hidden = false;
    return;
  }
  if (!confirmHeaderDetails(name, contact)) return;

  // (#610) Refused before anything is shown or sent when a build is already in progress or the account is not verified.
  const begun = beginGeneralBuild();
  if (begun.refused) {
    if (begun.refused !== "in-progress") { // a build already in progress is left as it is: nothing is sent again
      errorEl.textContent = "Something went wrong building your resume.";
      errorEl.hidden = false;
    }
    return;
  }
  const intent = begun.intent;
  intent.fingerprint = fingerprint; // (#611) the details this build sends, for the unresolved-record check
  intent.op = newGeneralBuildAttemptId(); // (#612) the id of this attempt's record

  // (#612) The attempt is recorded before anything is sent. When the record cannot be written and read back, nothing is sent: the build ends as never
  // sent, the details stay on the page, and the page says so. An earlier result on this page is not replaced.
  const claimed = claimGeneralBuild(intent.owner, fingerprint, intent.op);
  if (claimed !== "ok") {
    generalBuildIntent = null;
    settleRefusedUnsent(intent);
    errorEl.textContent = claimed === "full" ? GENERAL_FULL_MESSAGE : GENERAL_STORAGE_MESSAGE;
    errorEl.hidden = false;
    return;
  }
  if (intent.tracked) generalBuildHandles.set(intent.op, intent.tracked);

  discardGeneralResult(); // (#611) a new build replaces the result on this page: the earlier result and any download of it are no longer current

  hideAllGeneralResumeStates();
  generalResumeLoading.hidden = false;
  announceGeneralResume(""); // emptied, so the same sentence is announced again after a later build
  focusGeneralResume(generalResumeLoading);
  startProcessingState(generalResumeLoading, [
    "Reviewing your Career Profile...",
    "Organizing your experience...",
    "Finalizing formatting...",
  ]);

  let status = null; // the HTTP status of the answer, or null when no answer came back
  let body; // the parsed answer body, when one could be read
  let thrown = null; // an error from the request itself, when it produced no answer
  try {
    const res = await authedFetch("/api/career/build-general-resume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, contact, include_military: includeService("military"), include_volunteer: includeService("volunteer") }),
    });
    status = res.status;
    body = await res.json().catch(() => undefined); // a body that is not JSON is read as no body
  } catch (err) {
    thrown = err;
  }

  // (#612) Recorded before the stale check: a definite answer removes this attempt's record, and an uncertain one keeps it, whether or not this page
  // still shows the build.
  recordGeneralBuildEvidence(intent, thrown ? (thrown.notSent ? "rejected" : "uncertain") : generalBuildOutcome(status, body));

  // (#610) A stale answer, successful or failed, only settles its own registry record. It changes no card, status, data, focus, loading or error state.
  if (!isCurrentGeneralBuild(intent)) {
    if (thrown) settleFailedGeneralBuild(intent, thrown);
    else settleGeneralBuild(intent, status, body);
    return;
  }

  const outcome = (thrown ? settleFailedGeneralBuild(intent, thrown) : settleGeneralBuild(intent, status, body)) || "uncertain";
  generalBuildIntent = null;
  stopProcessingState(generalResumeLoading);

  if (outcome === "ready") {
    const waiting = memberIsWaitingOnGeneralBuild(); // (#631, N16) read before the cards change, since hiding the form can move focus
    discardGeneralResult(); // the new result replaces nothing else on the page, and no earlier download can deliver for it
    generalResumeState.resumeData = body.resume_data;
    showGeneralTruthNotice(body.truth_notice);
    hideAllGeneralResumeStates();
    generalResumeDone.hidden = false;
    // (#657) The version is already kept on the server for a confirmed ready result, so the approved draft notice is shown here, and only here.
    if (generalDraftNotice) generalDraftNotice.hidden = false;
    if (typeof loadResumeVersions === "function") loadResumeVersions();
    announceGeneralResume("Your resume is ready to review."); // always announced, whether or not focus moves
    if (waiting) focusGeneralResume(generalResumeHeading);
    return;
  }

  // Never a success, and never an offer to check status or to send the request again automatically. The message is the app's own text when nothing was sent, the
  // server's detail (or the approved copy) for a refusal, and otherwise the uncertain copy: the server may have saved.
  // (#666, N16) Read before any card changes, as on the ready path. Focus goes back to Build only for a member who is still waiting on the build.
  // A member who has moved to another field keeps focus there: that field's text, selection and scroll position are not touched.
  const waitingOnBuild = memberIsWaitingOnGeneralBuild();
  let failure = GENERAL_UNCERTAIN_MESSAGE;
  if (thrown && thrown.notSent) failure = thrown.message || "We couldn’t create your resume.";
  else if (outcome === "rejected") failure = formatErrorDetail(generalBuildAnswerIsObject(body) ? body.detail : undefined, "We couldn’t create your resume.");
  discardGeneralResult();
  hideAllGeneralResumeStates();
  generalResumeForm.hidden = false;
  errorEl.textContent = failure;
  errorEl.hidden = false;
  // The message above is an alert, so it is announced either way. Focus returns to Build only when the member was waiting on the build.
  if (waitingOnBuild) focusGeneralResume(document.getElementById("general-resume-build-btn"));
});

// (#611) A download is bound to the result, page, account, template and file name it started with. Before a file is delivered, and before any
// message, button or focus is written, it checks that the same result is still the one shown, on the same page, for the same account. A Build
// again, a new result, a lock, a sign-out or an account change makes it stale, and a stale answer writes nothing.
document.getElementById("general-resume-download-btn").addEventListener("click", async () => {
  const button = document.getElementById("general-resume-download-btn");
  const messageEl = document.getElementById("general-download-msg");
  clearResumeDownloadMessage(messageEl);
  if (!generalResumeState.resumeData) {
    showResumeDownloadMessage(messageEl, RESUME_NOT_READY_MESSAGE);
    return;
  }
  const result = generalResumeState.resumeData;
  const download = {
    owner: generalBuildPageOwner(),
    revision: generalResultRevision,
    result,
    template: document.getElementById("general-resume-template").value,
    fileName: resumeFileName(result.name, ""),
  };
  const isCurrent = () => download.owner !== null && download.revision === generalResultRevision
    && generalResumeState.resumeData === download.result && generalBuildPageOwner() === download.owner;
  button.disabled = true;
  try {
    const res = await authedFetch("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resume_data: download.result, ats_mode: false, template: download.template }),
    });
    if (!isCurrent()) return;
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      if (!isCurrent()) return;
      throw new Error(formatErrorDetail(err.detail, `Request failed (${res.status})`));
    }
    const blob = await res.blob();
    if (!isCurrent()) return;
    saveResumeBlob(blob, download.fileName);
  } catch (err) {
    if (!isCurrent()) return;
    showResumeDownloadMessage(messageEl, resumeDownloadErrorText(err));
  } finally {
    if (isCurrent()) button.disabled = false;
  }
});

document.getElementById("general-resume-again-btn").addEventListener("click", () => {
  discardGeneralResult();
  hideAllGeneralResumeStates();
  generalResumeEmpty.hidden = false;
  announceGeneralResume("");
  focusGeneralResume(document.getElementById("general-resume-start-btn"));
});
