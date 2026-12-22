// All state lives in this browser tab for this session only - nothing is
// persisted server-side or in local storage (matches the rest of the site:
// "we don't store your information after your session ends"). Screenshots
// are held as File objects in memory until the person clicks "Review My
// Profile" - they're never uploaded anywhere until that one request.
const state = {
  screenshots: [], // File objects
  pdfFile: null,
  resumeFile: null, // optional - additional context only, not itself reviewed
};

let lastReviewData = null; // the most recent completed review, for the download button and for Compare
let reviewEpoch = 0; // goes up when an account change clears the review, so a late review reply is dropped
let reviewSignInRun = null; // the Review tab's sign-in that is still pending, if any. Only its own finally releases the lock
let buildRunOwner = null; // the Build run that holds the Build button. Set before its session check and kept until its request settles, so a page clear cannot start a second run
let compareSignInRecovery = false; // the session ended during Compare on a page with a same-account review: the Compare sign-in form is offered in place. A sign-in here sends nothing; Compare is pressed again
let compareSignInRun = null; // the Compare sign-in that is still pending, if any (#492). Only its own finally releases the lock

function showError(el, message) {
  // A message already on screen is not written again, so a screen reader does not announce the same text twice.
  if (!el.hidden && el.textContent === message) return;
  el.textContent = message;
  el.hidden = false;
}

// True only when the button was pressed from the keyboard (it shows a keyboard focus ring, :focus-visible). A mouse or touch tap
// must not move focus into a field: on a phone that opens the on-screen keyboard. The same rule as the Discover sign-in (jobMatch.js).
function pressedFromKeyboard(button) {
  return typeof button.matches === "function" && button.matches(":focus-visible");
}

// A sign-in form's submit is from the keyboard when the last key or pointer action inside the form was a key press. Enter in a
// field, Space or Enter on the button, and Tab into the form all count; a tap or click after them does not. Read it at submit.
function trackKeyboardSubmits(form) {
  const tracker = { keyboard: false };
  form.addEventListener("keydown", () => { tracker.keyboard = true; });
  form.addEventListener("pointerdown", () => { tracker.keyboard = false; });
  return tracker;
}

function takeKeyboardSubmit(tracker) {
  const keyboard = tracker.keyboard;
  tracker.keyboard = false;
  return keyboard;
}

// Read before a sign-in form is hidden: a sign-in may move focus only while focus is still in its form or on nothing. If the person
// has moved focus elsewhere since the press, that focus is left alone when the sign-in succeeds.
function focusMayMove(form) {
  const active = document.activeElement;
  return !active || active === document.body || form.contains(active);
}

// --- Expandable input-option panels ---------------------------------------
// Each of the 3 option buttons toggles its own panel open/closed - any
// number can be open at once, since inputs are combinable (per the approved
// plan), not an exclusive either/or choice.
document.querySelectorAll(".input-option-toggle").forEach((btn) => {
  btn.addEventListener("click", () => {
    const panel = document.getElementById(btn.dataset.target);
    const isOpen = !panel.hidden;
    panel.hidden = isOpen;
    btn.setAttribute("aria-expanded", String(!isOpen));
  });
});

// --- Screenshots -----------------------------------------------------------
const screenshotInput = document.getElementById("screenshot-input");
const screenshotThumbs = document.getElementById("screenshot-thumbs");

screenshotInput.addEventListener("change", () => {
  // Appends to the existing list rather than replacing it, so choosing
  // files twice (e.g. "add another") accumulates instead of overwriting -
  // the <input> itself is cleared after each pick so the same file could
  // even be re-added if someone wanted to.
  state.screenshots.push(...Array.from(screenshotInput.files));
  screenshotInput.value = "";
  renderScreenshotThumbs();
  updateReviewButtonState();
});

function renderScreenshotThumbs() {
  screenshotThumbs.innerHTML = "";
  state.screenshots.forEach((file, idx) => {
    const wrap = document.createElement("div");
    wrap.className = "screenshot-thumb";

    const img = document.createElement("img");
    img.src = URL.createObjectURL(file);
    img.alt = `Screenshot ${idx + 1} preview`;
    wrap.appendChild(img);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "screenshot-thumb-remove";
    removeBtn.setAttribute("aria-label", `Remove screenshot ${idx + 1}`);
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", () => {
      URL.revokeObjectURL(img.src);
      state.screenshots.splice(idx, 1);
      renderScreenshotThumbs();
      updateReviewButtonState();
    });
    wrap.appendChild(removeBtn);

    screenshotThumbs.appendChild(wrap);
  });
}

// --- Paste your profile -----------------------------------------------------
const pasteEverythingToggle = document.getElementById("paste-everything-toggle");
const pasteStructured = document.getElementById("paste-structured");
const pasteEverythingWrap = document.getElementById("paste-everything-wrap");
let pasteEverythingMode = false;

pasteEverythingToggle.addEventListener("click", () => {
  pasteEverythingMode = !pasteEverythingMode;
  pasteStructured.hidden = pasteEverythingMode;
  pasteEverythingWrap.hidden = !pasteEverythingMode;
  pasteEverythingToggle.textContent = pasteEverythingMode
    ? "Use separate fields instead"
    : "Paste everything instead";
});

["paste-headline", "paste-about", "paste-experience", "paste-skills", "paste-additional", "paste-everything"].forEach((id) => {
  document.getElementById(id).addEventListener("input", updateReviewButtonState);
});

// --- Upload profile PDF ------------------------------------------------------
const pdfInput = document.getElementById("pdf-input");
const pdfSelectedName = document.getElementById("pdf-selected-name");

pdfInput.addEventListener("change", () => {
  state.pdfFile = pdfInput.files[0] || null;
  if (state.pdfFile) {
    pdfSelectedName.textContent = `Selected: ${state.pdfFile.name}`;
    pdfSelectedName.hidden = false;
  } else {
    pdfSelectedName.hidden = true;
  }
  updateReviewButtonState();
});

// --- Add Your Resume (optional, additional context only - not itself
// reviewed, so it never counts toward enabling the button below) -----------
const resumeInput = document.getElementById("resume-input");
const resumeSelectedName = document.getElementById("resume-selected-name");

resumeInput.addEventListener("change", () => {
  state.resumeFile = resumeInput.files[0] || null;
  if (state.resumeFile) {
    resumeSelectedName.textContent = `Selected: ${state.resumeFile.name}`;
    resumeSelectedName.hidden = false;
  } else {
    resumeSelectedName.hidden = true;
  }
});

// --- Enable/disable the primary CTA -----------------------------------------
const reviewBtn = document.getElementById("review-btn");

function hasAnyPastedText() {
  if (pasteEverythingMode) {
    return document.getElementById("paste-everything").value.trim().length > 0;
  }
  return ["paste-headline", "paste-about", "paste-experience", "paste-skills", "paste-additional"].some(
    (id) => document.getElementById(id).value.trim().length > 0
  );
}

function updateReviewButtonState() {
  const hasContent = state.screenshots.length > 0 || state.pdfFile !== null || hasAnyPastedText();
  reviewBtn.disabled = !hasContent;
}

// --- Submit ------------------------------------------------------------------
const stepInput = document.getElementById("step-input");
const stepLoading = document.getElementById("step-loading");
const stepResults = document.getElementById("step-results");
const inputError = document.getElementById("input-error");

const PROCESSING_MESSAGES = [
  "Got it. Let me look at how your profile tells your story.",
  "Reading what you’ve shared...",
  "Looking at how your story comes across...",
  "Identifying what’s already working...",
  "Preparing your review...",
];

reviewBtn.addEventListener("click", async () => {
  const focusSignIn = pressedFromKeyboard(reviewBtn); // read before the button is disabled below, which would lose its focus ring
  inputError.hidden = true;
  reviewBtn.disabled = true; // before the account check below, so a second press cannot start a second review

  // Note the account in this tab before the review starts (a check of the session in this tab; nothing is sent), so a change
  // of account while the review runs is noticed. If the account changed just now, the page was reset and nothing is sent.
  const epochAtStart = reviewEpoch;
  try {
    noteAccount((await currentSpotlightSession()).sub);
  } catch (err) {
    // A page that has seen a signed-in account stops here when that session has ended: the review would be discarded as soon
    // as its reply arrived, so nothing is sent. Otherwise the review stays anonymous, as it always was.
    if (err && err.code === "SESSION_ENDED" && knownAccount !== null) {
      stopReviewForEndedSession({ focusSignIn });
      return;
    }
  }
  if (reviewEpoch !== epochAtStart) return;

  const formData = new FormData();
  state.screenshots.forEach((file) => formData.append("screenshots", file));
  if (state.pdfFile) formData.append("profile_pdf", state.pdfFile);
  if (state.resumeFile) formData.append("resume_file", state.resumeFile);

  if (pasteEverythingMode) {
    formData.append("everything", document.getElementById("paste-everything").value.trim());
  } else {
    formData.append("headline", document.getElementById("paste-headline").value.trim());
    formData.append("about", document.getElementById("paste-about").value.trim());
    formData.append("experience", document.getElementById("paste-experience").value.trim());
    formData.append("skills", document.getElementById("paste-skills").value.trim());
    formData.append("additional", document.getElementById("paste-additional").value.trim());
  }

  stepInput.hidden = true;
  stepLoading.hidden = false;
  startProcessingState(stepLoading, PROCESSING_MESSAGES);
  const epoch = reviewEpoch;

  try {
    const res = await fetch("/api/profile-review", { method: "POST", body: formData });
    if (epoch !== reviewEpoch) return; // the account changed while this was waiting: drop the reply
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `Request failed (${res.status})`);
    }
    const data = await res.json();
    if (epoch !== reviewEpoch) return;

    stopProcessingState(stepLoading);
    stepLoading.hidden = true;
    renderResults(data);
    stepResults.hidden = false;
    refreshCompareControls();
  } catch (err) {
    if (epoch !== reviewEpoch) return;
    stopProcessingState(stepLoading);
    stepLoading.hidden = true;
    stepInput.hidden = false;
    showError(inputError, err.message || "Something went wrong. Please try again.");
  } finally {
    if (epoch === reviewEpoch) reviewBtn.disabled = false;
  }
});

// --- Rendering results ---------------------------------------------------
function fillList(elementId, items) {
  const el = document.getElementById(elementId);
  el.innerHTML = "";
  (items || []).forEach((item) => {
    const li = document.createElement("li");
    li.textContent = item;
    el.appendChild(li);
  });
}

function renderResults(data) {
  lastReviewData = data;
  resetCompare();
  const insufficientBlock = document.getElementById("insufficient-info-block");
  const resultsSections = document.getElementById("results-sections");

  if (data.insufficient_information) {
    insufficientBlock.textContent =
      data.insufficient_information_message ||
      "I need a little more profile information before I can give you a useful review.";
    insufficientBlock.hidden = false;
    resultsSections.hidden = true;
    return;
  }
  insufficientBlock.hidden = true;
  resultsSections.hidden = false;

  // 1. First impression
  const fi = data.first_impression || {};
  fillList("fi-working", fi.whats_working);
  fillList("fi-clearer", fi.could_be_clearer);
  document.getElementById("fi-why").textContent = fi.why_it_matters || "";

  // 2. Headline
  renderSection(data.headline, "headline", {
    working: "headline-working",
    clearer: "headline-clearer",
    why: "headline-why",
    note: "headline-note",
    detail: "headline-detail",
  });
  if (data.headline && data.headline.supplied) {
    document.getElementById("headline-current").textContent = data.headline.current || "";
    document.getElementById("headline-suggested").textContent = data.headline.suggested || "";
  }

  // 3. About
  renderSection(data.about, "about", {
    working: "about-working",
    clearer: "about-clearer",
    why: "about-why",
    note: "about-note",
    detail: "about-detail",
  });
  if (data.about && data.about.supplied) {
    const sampleAbout = data.suggested_full_profile && data.suggested_full_profile.about;
    const aboutText = data.about.suggested_revision || sampleAbout || "";
    document.getElementById("about-suggested").textContent = aboutText;
    // No text at all: hide the empty box and its Copy button instead of showing a blank.
    document.getElementById("about-suggested").closest(".suggested-text-block").hidden = !aboutText;
  }

  // 4. Experience
  const exp = data.experience || {};
  const expNote = document.getElementById("experience-note");
  const expDetail = document.getElementById("experience-detail");
  if (!exp.supplied) {
    expNote.textContent = exp.note || "I don’t have your experience yet — paste it or include a screenshot, and I’ll take a look.";
    expNote.hidden = false;
    expDetail.hidden = true;
  } else {
    expNote.hidden = true;
    expDetail.hidden = false;
    fillList("exp-working", exp.whats_working);
    fillList("exp-lost", exp.may_be_getting_lost);
    fillList("exp-suggestions", exp.suggested_improvements);
    document.getElementById("exp-why").textContent = exp.why || "";
  }

  // 5. Skills
  const skills = data.skills || {};
  fillList("skills-clear", skills.clearly_demonstrated);
  fillList("skills-possible", skills.possible_to_consider);
  fillList("skills-needs-more", skills.needs_more_information);

  // Signature strengths
  const strengthsList = document.getElementById("strengths-list");
  strengthsList.innerHTML = "";
  (data.strengths || []).forEach((strength) => {
    const card = document.createElement("div");
    card.className = "strength-card";
    const h4 = document.createElement("h4");
    h4.textContent = strength.title;
    const p = document.createElement("p");
    p.textContent = strength.evidence;
    card.appendChild(h4);
    card.appendChild(p);
    strengthsList.appendChild(card);
  });

  // Sample updated profile (only present when there was enough material)
  const sampleBlock = document.getElementById("sample-profile-block");
  const sample = data.suggested_full_profile;
  if (!sample) {
    sampleBlock.hidden = true;
  } else {
    sampleBlock.hidden = false;

    const headlineBlock = document.getElementById("sample-profile-headline-block");
    if (sample.headline) {
      document.getElementById("sample-profile-headline").textContent = sample.headline;
      headlineBlock.hidden = false;
    } else {
      headlineBlock.hidden = true;
    }

    const aboutBlock = document.getElementById("sample-profile-about-block");
    if (sample.about) {
      document.getElementById("sample-profile-about").textContent = sample.about;
      aboutBlock.hidden = false;
    } else {
      aboutBlock.hidden = true;
    }

    const expContainer = document.getElementById("sample-profile-experience");
    expContainer.innerHTML = "";
    (sample.experience || []).forEach((role) => {
      const card = document.createElement("div");
      card.className = "prepare-question-card"; // reuses existing card styling, not a new visual pattern
      const h4 = document.createElement("h4");
      h4.textContent = role.organization ? `${role.title} — ${role.organization}` : role.title;
      card.appendChild(h4);
      const ul = document.createElement("ul");
      (role.bullets || []).forEach((b) => {
        const li = document.createElement("li");
        li.textContent = b;
        // A [bracketed note] is a reminder to finish the sentence on LinkedIn, not text to paste.
        if (isSampleNote(b)) {
          li.className = "sample-todo";
          li.textContent = "To finish on LinkedIn: " + b.replace(/^\s*\[|\]\s*$/g, "");
        }
        ul.appendChild(li);
      });
      card.appendChild(ul);
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn-secondary copy-btn";
      copyBtn.textContent = "Copy this role";
      copyBtn.dataset.copyText = roleCopyText(role);
      card.appendChild(copyBtn);
      expContainer.appendChild(card);
    });
  }
}

// --- Sample profile copy helpers -------------------------------------------
function isSampleNote(text) {
  return /^\s*\[.*\]\s*$/.test(text || "");
}

function roleCopyText(role) {
  const bullets = (role.bullets || []).filter((b) => !isSampleNote(b)).map((b) => "\u2022 " + b);
  const heading = role.organization ? `${role.title} \u2014 ${role.organization}` : role.title;
  return [heading, ...bullets].join("\n");
}

function wholeProfileCopyText(sample) {
  const parts = [];
  if (sample.headline) parts.push("HEADLINE\n" + sample.headline);
  if (sample.about) parts.push("ABOUT\n" + sample.about);
  const roles = (sample.experience || []).map(roleCopyText);
  if (roles.length) parts.push("EXPERIENCE\n\n" + roles.join("\n\n"));
  return parts.join("\n\n");
}

document.getElementById("sample-copy-all-btn").addEventListener("click", (e) => {
  if (!lastReviewData || !lastReviewData.suggested_full_profile) return;
  copyToClipboard(e.currentTarget, wholeProfileCopyText(lastReviewData.suggested_full_profile), null);
});

function renderSection(sectionData, prefix, ids) {
  const note = document.getElementById(ids.note);
  const detail = document.getElementById(ids.detail);
  const section = sectionData || {};

  if (!section.supplied) {
    note.textContent = section.note || `I don’t have your ${prefix} yet — paste it or include a screenshot, and I’ll take a look.`;
    note.hidden = false;
    detail.hidden = true;
    return;
  }

  note.hidden = true;
  detail.hidden = false;
  fillList(ids.working, section.whats_working);
  fillList(ids.clearer, section.could_be_clearer);
  document.getElementById(ids.why).textContent = section.why || "";
}

// --- Copy buttons (delegated - results are rendered dynamically) -----------
// navigator.clipboard.writeText() can reject for reasons outside our control
// (no permission, an older browser, a background/unfocused tab) - without a
// .catch() the button would just silently do nothing, leaving the person
// unsure whether it worked. The fallback selects the text so they can still
// copy it manually with their own keyboard shortcut.
function copyToClipboard(btn, text, fallbackTarget) {
  const original = btn.textContent;
  navigator.clipboard
    .writeText(text)
    .then(() => {
      btn.textContent = "Copied!";
      setTimeout(() => (btn.textContent = original), 1500);
    })
    .catch(() => {
      if (fallbackTarget) {
        const range = document.createRange();
        range.selectNodeContents(fallbackTarget);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
      btn.textContent = fallbackTarget ? "Selected \u2014 press Ctrl+C" : "Couldn’t copy \u2014 select the text instead";
      setTimeout(() => (btn.textContent = original), 2500);
    });
}

document.getElementById("step-results").addEventListener("click", (e) => {
  const btn = e.target.closest(".copy-btn");
  if (!btn) return;
  if (btn.dataset.copyText !== undefined) {
    copyToClipboard(btn, btn.dataset.copyText, null);
    return;
  }
  const target = document.getElementById(btn.dataset.copyTarget);
  if (!target) return;
  copyToClipboard(btn, target.textContent, target);
});

// --- Signed-in session for the Build and Compare sections ------------------
// Both sections use the session the sign-in library already keeps for this browser tab (career/js/auth.js), so a person
// who came here from the dashboard in this tab does not type their password again. Each action checks that session again
// at the moment of the click. When there is no valid session, the sign-in form is shown instead. Nothing here stores a
// password or a token: the only thing kept is the account id, so one account's output is never shown for another.
const SESSION_ENDED_MESSAGE = "Your session has ended. Please sign in again.";
const SESSION_ENDED_REVIEW_MESSAGE = "Your session has ended, so this review and everything entered for it were cleared. Sign in again, then review your profile to continue.";
const SIGN_IN_UNREACHABLE_MESSAGE = "Couldn’t reach the sign-in service. Please try again.";
const ACCOUNT_CHANGED_MESSAGE = "The signed-in account changed, so the earlier review and drafts were cleared. Review your profile again to continue.";
let knownAccount = null; // the last signed-in account this page has seen. It survives sign-out, so a switch to another account is still noticed
let privateEpoch = 0; // goes up whenever private output is cleared, so a late response from before that is dropped

function isTransientSignInError(err) {
  const code = err && err.code;
  return code === "NetworkError" || code === "TooManyRequestsException" || code === "InternalErrorException" || code === "LimitExceededException";
}

function sessionError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// Resolves with the access token and account id of the session in this tab. Rejects with code "SESSION_ENDED" when there is no
// valid session, or with the sign-in service's own code when the service could not be reached.
async function currentSpotlightSession() {
  let session;
  try {
    session = await getValidSession();
  } catch (err) {
    if (isTransientSignInError(err)) throw sessionError("TRANSIENT", SIGN_IN_UNREACHABLE_MESSAGE);
    throw sessionError("SESSION_ENDED", SESSION_ENDED_MESSAGE);
  }
  const access = session.getAccessToken();
  return { token: access.getJwtToken(), sub: access.decodePayload().sub };
}

// Remembers which account this page is showing. A different account resets the whole page first, review included, so
// nothing from the earlier account can be used or shown. The same account, or no account, changes nothing here.
function noteAccount(sub) {
  if (knownAccount !== null && knownAccount !== sub) resetForAccountChange();
  knownAccount = sub;
}

// Removes the signed-in output: the comparison, the Build draft, and the sign-in fields. Anything still in flight from
// before this call is dropped when it arrives. The anonymous review is kept, so a person who signs in again can compare it.
function clearPrivateOutput({ keepReviewSignIn = false } = {}) {
  privateEpoch += 1;
  resetCompare();
  compareRoles = [];
  compareAccount = null;
  for (const id of ["build-results", "build-error", "compare-error", "build-loading"]) document.getElementById(id).hidden = true;
  for (const id of ["build-headlines", "build-about", "build-skills", "build-experience", "build-questions"]) {
    document.getElementById(id).textContent = "";
  }
  document.getElementById("build-password").value = "";
  document.getElementById("compare-password").value = "";
  document.getElementById("build-resume-input").value = "";
  // F4: a repeated Review press while its sign-in form is already open keeps the typed password. Every other clear still removes it.
  if (!keepReviewSignIn) hideReviewSignIn();
  compareSignInRecovery = false;
  document.getElementById("compare-signin-btn").textContent = "Sign in and compare";
  for (const id of ["build-run-btn", "build-signin-btn", "compare-run-btn", "compare-signin-btn", "compare-roles-add-btn", "compare-add-btn"]) {
    if (id === "build-run-btn" && buildRunOwner !== null) continue; // an in-flight Build run keeps the button until it settles
    if (id === "compare-signin-btn" && compareSignInRun !== null) continue; // a pending Compare sign-in keeps its button until it settles (#492)
    document.getElementById(id).disabled = false;
  }
}

// A different account: clear the signed-in output, then the anonymous review and everything typed or chosen for it
// (inputs, pasted text, screenshots, PDF, resume, the Build resume choice, and the email fields). The review page
// is shown with a message, so the person starts a fresh review for the new account.
function resetForAccountChange() {
  clearReviewPage();
  showError(inputError, ACCOUNT_CHANGED_MESSAGE);
}

// Review was pressed after the signed-in session ended. Nothing is sent. The signed-in output and the sign-in forms are
// cleared and shown, but the typed text, files and the review on this page are kept, so nothing the person entered is lost
// while they sign in again.
function stopReviewForEndedSession({ focusSignIn = false } = {}) {
  // Read before the form is reset, so a repeated Review press while the form is already shown does not move focus again.
  const signInWasShown = !document.getElementById("review-signin-form").hidden;
  clearPrivateOutput({ keepReviewSignIn: signInWasShown }); // F4: the password typed into a form that is already shown is kept
  setBuildSignedIn(false);
  setCompareSignedIn(false);
  // The review input is the place to sign in again: its step is shown, with the results hidden, and the message beside the Review button.
  setReviewBlock("step-results", true);
  setReviewBlock("step-loading", true);
  setReviewBlock("step-input", false);
  showError(inputError, SESSION_ENDED_MESSAGE);
  showReviewSignIn({ focusEmail: focusSignIn && !signInWasShown });
  updateReviewButtonState();
}

// The sign-in form on the Review tab, beside the message. It sits outside the results, so it is reachable while they stay hidden.
function showReviewSignIn({ focusEmail = false } = {}) {
  document.getElementById("review-signin-done").hidden = true;
  document.getElementById("review-signin-error").hidden = true;
  // A sign-in still pending keeps its lock across a reset; only the sign-in that holds it releases it, when it settles.
  document.getElementById("review-signin-btn").disabled = reviewSignInRun !== null;
  document.getElementById("review-signin-form").hidden = false;
  // The Review button is disabled while its press is handled, so the keyboard focus it held is lost. When the form appears
  // after a Review press, focus goes to its email field. No other path moves focus.
  if (focusEmail) document.getElementById("review-signin-email").focus();
}

function hideReviewSignIn() {
  document.getElementById("review-signin-form").hidden = true;
  document.getElementById("review-signin-password").value = "";
  document.getElementById("review-signin-error").hidden = true;
  document.getElementById("review-signin-done").hidden = true;
}

// Clears everything this page holds for the review: the review itself, its files and inputs, every visible or copyable
// result, the email fields, and any reply still on its way. Used on an account change, when the page is left for the
// browser's history, and when it is restored from history. Nothing is sent.
function clearReviewPage() {
  clearPrivateOutput();
  reviewEpoch += 1;
  lastReviewData = null;
  state.screenshots = [];
  state.pdfFile = null;
  state.resumeFile = null;
  screenshotInput.value = "";
  pdfInput.value = "";
  resumeInput.value = "";
  pdfSelectedName.textContent = "";
  pdfSelectedName.hidden = true;
  resumeSelectedName.textContent = "";
  resumeSelectedName.hidden = true;
  for (const id of ["paste-headline", "paste-about", "paste-experience", "paste-skills", "paste-additional", "paste-everything"]) {
    document.getElementById(id).value = "";
  }
  for (const radio of document.querySelectorAll('input[name="build-source"]')) radio.checked = radio.value === "profile";
  document.getElementById("build-resume-panel").hidden = true;
  document.getElementById("build-email").value = "";
  document.getElementById("compare-email").value = "";
  document.getElementById("review-signin-email").value = ""; // former identity: the sign-in email typed for the earlier account
  downloadReportError.hidden = true;
  stopProcessingState(stepLoading);
  renderScreenshotThumbs();
  updateReviewButtonState();
  setReviewBlock("step-loading", true);
  setReviewBlock("step-results", true);
  setReviewBlock("step-input", false);
  inputError.hidden = true;
  inputError.textContent = "";
}

// Shows or hides a review block, or records the choice when the Build tab is open (its blocks are hidden and put back later).
function setReviewBlock(id, hidden) {
  if (reviewBlockState !== null && id in reviewBlockState) reviewBlockState[id] = hidden;
  else document.getElementById(id).hidden = hidden;
}

// The session has ended. When this page has seen a signed-in account, that whole session is over: the review, its inputs and
// files, the output, and any reply still on its way are cleared, and the person is asked to sign in and review again. Nothing
// is sent. A page that was never signed in keeps its anonymous review, so the first sign-in can still compare it.
function endSignedInSession() {
  if (knownAccount !== null) {
    knownAccount = null; // the session is gone, so the next sign-in is a first sign-in and not a change of account
    clearReviewPage();
    showError(inputError, SESSION_ENDED_REVIEW_MESSAGE);
  } else {
    clearPrivateOutput();
  }
  setBuildSignedIn(false);
  setCompareSignedIn(false);
}

// --- Build my LinkedIn ------------------------------------------------------
// A second tab on this page. It drafts LinkedIn section wording from the signed-in person's saved Career Profile, and
// optionally from one resume for this request only. Nothing is saved or posted. No token is kept on this page: each request
// uses the session checked at that click. The review sections are hidden while this tab is open and put back as they were.
const REVIEW_BLOCKS = ["step-input", "step-loading", "step-results", "profile-compare-block"];
let reviewBlockState = null;

function showSpotlightTab(tab) {
  const building = tab === "build";
  const reviewTab = document.getElementById("tab-review");
  const buildTab = document.getElementById("tab-build");
  reviewTab.setAttribute("aria-pressed", String(!building));
  buildTab.setAttribute("aria-pressed", String(building));
  reviewTab.className = building ? "btn-secondary" : "btn-primary";
  buildTab.className = building ? "btn-primary" : "btn-secondary";

  if (building && reviewBlockState === null) {
    reviewBlockState = {};
    for (const id of REVIEW_BLOCKS) {
      const el = document.getElementById(id);
      if (el) {
        reviewBlockState[id] = el.hidden;
        el.hidden = true;
      }
    }
  } else if (!building && reviewBlockState !== null) {
    for (const id of REVIEW_BLOCKS) {
      const el = document.getElementById(id);
      if (el && id in reviewBlockState) el.hidden = reviewBlockState[id];
    }
    reviewBlockState = null;
  }

  const section = document.getElementById("build-linkedin");
  section.hidden = !building;
  if (building) {
    refreshBuildControls();
    section.scrollIntoView({ block: "start" });
  } else {
    // Back on the review: check the session again, so a change of account is noticed before the earlier output is used.
    refreshCompareControls();
  }
}

document.getElementById("tab-review").addEventListener("click", () => showSpotlightTab("review"));
document.getElementById("tab-build").addEventListener("click", () => showSpotlightTab("build"));

// Shows either the options (a valid session in this tab) or the sign-in form. Checking the session makes no profile or AI call.
function setBuildSignedIn(signedIn) {
  document.getElementById("build-signin-block").hidden = signedIn;
  document.getElementById("build-options").hidden = !signedIn;
}

async function refreshBuildControls() {
  try {
    const session = await currentSpotlightSession();
    noteAccount(session.sub);
    setBuildSignedIn(true);
  } catch (err) {
    if (err && err.code === "TRANSIENT") {
      clearPrivateOutput();
      setBuildSignedIn(false);
    } else if (knownAccount !== null) {
      // The known account's session ended: keep the unsent review for a same-account sign-in, as Review does.
      stopReviewForEndedSession();
    } else {
      endSignedInSession();
    }
  }
}

document.getElementById("build-signin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("build-signin-btn");
  const errorEl = document.getElementById("build-error");
  errorEl.hidden = true;
  btn.disabled = true;
  try {
    const result = await signIn(
      document.getElementById("build-email").value.trim(),
      document.getElementById("build-password").value
    );
    // A first sign-in with an invitation password needs a new password first; this page does not handle that step.
    if (result.newPasswordRequired) throw sessionError("NEW_PASSWORD", "Couldn’t sign in. Please try again.");
    document.getElementById("build-password").value = "";
    const session = await currentSpotlightSession();
    noteAccount(session.sub);
    setBuildSignedIn(true);
  } catch (err) {
    showError(errorEl, (err && err.code === "TRANSIENT") ? SIGN_IN_UNREACHABLE_MESSAGE : ((err && err.message) || "Couldn’t sign in. Please try again."));
  } finally {
    btn.disabled = false;
  }
});

for (const radio of document.querySelectorAll('input[name="build-source"]')) {
  radio.addEventListener("change", () => {
    const useResume = document.querySelector('input[name="build-source"]:checked').value === "resume";
    document.getElementById("build-resume-panel").hidden = !useResume;
  });
}

function buildCopyButton(targetId) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn-secondary copy-btn";
  button.dataset.copyTarget = targetId;
  button.textContent = "Copy";
  return button;
}

function renderBuildDraft(data) {
  const headlines = document.getElementById("build-headlines");
  headlines.textContent = "";
  (data.headline_options || []).forEach((text, i) => {
    const id = "build-headline-" + i;
    const line = document.createElement("p");
    line.id = id;
    line.textContent = text;
    headlines.append(line, buildCopyButton(id));
  });

  document.getElementById("build-about").textContent = data.about || "";
  document.getElementById("build-skills").textContent = (data.skills || []).join("\n");

  const experience = document.getElementById("build-experience");
  experience.textContent = "";
  (data.experience || []).forEach((role, i) => {
    const id = "build-role-" + i;
    const block = document.createElement("div");
    block.className = "build-role";
    const text = document.createElement("div");
    text.id = id;
    text.className = "build-copy-text";
    text.style.whiteSpace = "pre-line";
    const heading = role.title + (role.organization ? " at " + role.organization : "") + (role.dates ? " (" + role.dates + ")" : "");
    text.textContent = [heading].concat((role.bullets || []).map((b) => "• " + b)).join("\n");
    block.append(text, buildCopyButton(id));
    experience.appendChild(block);
  });

  const questions = document.getElementById("build-questions");
  questions.textContent = "";
  for (const q of data.questions || []) {
    const item = document.createElement("li");
    item.textContent = q;
    questions.appendChild(item);
  }
  document.getElementById("build-results").hidden = false;
}

document.getElementById("build-run-btn").addEventListener("click", async () => {
  const errorEl = document.getElementById("build-error");
  const runBtn = document.getElementById("build-run-btn");
  const loading = document.getElementById("build-loading");
  // Disabled before the first await, so a second press while the session is being checked does nothing. It is enabled again
  // by the finally block below (or by a page clear), never left disabled after a run that sent nothing.
  if (runBtn.disabled || buildRunOwner !== null) return;
  const run = {}; // identifies this run: only this run's finally may release the button
  buildRunOwner = run;
  runBtn.disabled = true;
  errorEl.hidden = true;
  document.getElementById("build-results").hidden = true;

  const startEpoch = privateEpoch; // a page clear while this run is checking the session means it sends nothing
  let epoch = null; // set once this run may send; a change after that drops this run's output and errors
  try {
    // The session is checked again at the moment of this click, before the resume is read: a change of account has just
    // cleared any file chosen earlier, so that file is never sent for the new account.
    const session = await currentSpotlightSession();
    if (privateEpoch !== startEpoch) return;
    noteAccount(session.sub);
    epoch = privateEpoch;

    const useResume = document.querySelector('input[name="build-source"]:checked').value === "resume";
    const file = document.getElementById("build-resume-input").files[0];
    if (useResume && !file) {
      showError(errorEl, "Choose a resume file to use with your Career Profile, or pick the Career Profile option.");
      return;
    }
    const body = new FormData();
    body.append("use_resume", useResume ? "true" : "false");
    if (useResume) body.append("resume_file", file);

    loading.hidden = false;
    // The request is sent once; it is never retried.
    const res = await fetch("/api/career/linkedin-build", {
      method: "POST",
      headers: { Authorization: "Bearer " + session.token },
      body,
    });
    if (epoch !== privateEpoch) return; // the page cleared its private output while this was waiting: drop the reply
    if (!res.ok) {
      if (res.status === 401) throw sessionError("SESSION_ENDED", SESSION_ENDED_MESSAGE);
      const err = await res.json().catch(() => ({}));
      throw new Error(typeof err.detail === "string" ? err.detail : `Request failed (${res.status})`);
    }
    const data = await res.json();
    if (epoch !== privateEpoch) return;
    renderBuildDraft(data);
  } catch (err) {
    // Before the run is set to send, a clear is the run's own start; after it, the run's epoch is the one that counts.
    if ((epoch !== null ? epoch : startEpoch) !== privateEpoch) return; // cleared while this ran: nothing from it is shown
    if (err && err.code === "SESSION_ENDED") endSignedInSession();
    showError(errorEl, (err && err.code === "TRANSIENT") ? SIGN_IN_UNREACHABLE_MESSAGE : ((err && err.message) || "Couldn’t build your draft. Please try again."));
  } finally {
    // Only the run that holds the lock releases it, so an earlier run that settles late cannot unlock a newer one.
    if (buildRunOwner === run) {
      buildRunOwner = null;
      loading.hidden = true;
      runBtn.disabled = false;
    }
  }
});

document.getElementById("build-linkedin").addEventListener("click", (e) => {
  const btn = e.target.closest(".copy-btn");
  if (!btn) return;
  const target = document.getElementById(btn.dataset.copyTarget);
  if (!target) return;
  copyToClipboard(btn, target.textContent, target);
});

// --- Compare with the signed-in person's Career Profile skills -------------
// The public review can't know who is looking, so this section needs a signed-in session in this tab. It uses the session
// the sign-in library keeps for this tab (career/js/auth.js); when there is none, the sign-in form is shown. Nothing is added
// to the profile unless the person leaves it ticked and presses the button.
let compareRoles = [];
let compareAccount = null; // account the comparison on the page belongs to; additions must come from that account

function resetCompare() {
  document.getElementById("compare-results").hidden = true;
  document.getElementById("compare-error").hidden = true;
  document.getElementById("compare-recovered").hidden = true;
  document.getElementById("compare-add-msg").hidden = true;
  document.getElementById("compare-profile-list").textContent = "";
  document.getElementById("compare-roles-list").textContent = "";
  document.getElementById("compare-roles-msg").hidden = true;
}

// Shows the Compare action when a valid session is in this tab, and the sign-in form otherwise. The hint above the action
// matches the state: the sign-in prompt when signed out, and a note about the Compare action when signed in.
function setCompareSignedIn(signedIn) {
  document.getElementById("compare-run-btn").hidden = !signedIn;
  document.getElementById("compare-signin-form").hidden = signedIn;
  document.getElementById("compare-hint-out").hidden = signedIn;
  document.getElementById("compare-hint-in").hidden = !signedIn;
}

async function refreshCompareControls() {
  try {
    const session = await currentSpotlightSession();
    noteAccount(session.sub);
    setCompareSignedIn(true);
  } catch (err) {
    if (err && err.code === "TRANSIENT") {
      clearPrivateOutput();
      setCompareSignedIn(false);
    } else if (knownAccount !== null) {
      stopReviewForEndedSession(); // same as the Build check: keep the unsent review for a same-account sign-in
    } else {
      endSignedInSession();
    }
  }
}

// Sends the review to the comparison endpoint once, with the token of the session checked for this request.
async function runCompare(token, sub) {
  const review = lastReviewData;
  if (!review) return; // the review was cleared (the account changed) before this could be sent
  const epoch = privateEpoch;
  const res = await fetch("/api/career/linkedin-skill-compare", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({ review }),
  });
  if (!res.ok) {
    if (res.status === 401) throw sessionError("SESSION_ENDED", SESSION_ENDED_MESSAGE);
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `Request failed (${res.status})`);
  }
  const data = await res.json();
  if (epoch !== privateEpoch) return; // the page cleared its private output while this was waiting: drop the reply
  compareAccount = sub;

  const linkedinList = document.getElementById("compare-linkedin-list");
  const copyBtn = document.getElementById("compare-copy-btn");
  const missingOnLinkedin = data.in_profile_not_on_linkedin || [];
  linkedinList.textContent = missingOnLinkedin.length ? missingOnLinkedin.join(", ") : "Nothing: every skill in your Career Profile shows up in your LinkedIn review.";
  copyBtn.hidden = missingOnLinkedin.length === 0;

  // Roles on LinkedIn that aren't saved yet
  compareRoles = data.roles_not_in_profile || [];
  const rolesList = document.getElementById("compare-roles-list");
  rolesList.textContent = "";
  document.getElementById("compare-roles-msg").hidden = true;
  compareRoles.forEach((role, i) => {
    const li = document.createElement("li");
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = true;
    box.dataset.roleIndex = String(i);
    label.appendChild(box);
    label.appendChild(document.createTextNode(" " + role.title + (role.organization ? " — " + role.organization : "")));
    li.appendChild(label);
    rolesList.appendChild(li);
  });
  document.getElementById("compare-roles-add-btn").hidden = compareRoles.length === 0;
  if (!compareRoles.length) {
    const li = document.createElement("li");
    li.textContent = "Nothing new: every role in your LinkedIn review is already in your Career Profile.";
    rolesList.appendChild(li);
  }

  const pickList = document.getElementById("compare-profile-list");
  pickList.textContent = "";
  const fresh = data.on_review_not_in_profile || [];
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
    pickList.appendChild(li);
  }
  document.getElementById("compare-add-btn").hidden = fresh.length === 0;
  if (!fresh.length) {
    const li = document.createElement("li");
    li.textContent = "Nothing new: your Career Profile already has the skills your LinkedIn shows.";
    pickList.appendChild(li);
  }
  document.getElementById("compare-results").hidden = false;
}

// Runs the comparison with the session in this tab, checked at the moment of the click. The person pressed Compare; nothing runs
// on its own. The session is kept only in the sign-in library's tab storage; this page keeps no token of its own.
async function compareWithSessionInTab() {
  const errorEl = document.getElementById("compare-error");
  const btn = document.getElementById("compare-run-btn");
  errorEl.hidden = true;
  if (!lastReviewData) return;
  const keyboard = pressedFromKeyboard(btn); // read before the button is disabled below
  btn.disabled = true;
  let epoch = null; // set once the session is known; a change after that drops this comparison's output and errors
  try {
    const session = await currentSpotlightSession();
    noteAccount(session.sub);
    epoch = privateEpoch;
    await runCompare(session.token, session.sub);
  } catch (err) {
    if (epoch !== null && epoch !== privateEpoch) return;
    handleCompareError(err, errorEl, { keyboard });
  } finally {
    if (epoch === null || epoch === privateEpoch) btn.disabled = false;
  }
}

// Shows the right message for a failed comparison or addition, and brings the sign-in form back when the session has ended.
function handleCompareError(err, errorEl, { keyboard = false, compareForm = true } = {}) {
  if (err && err.code === "ACCOUNT_CHANGED") {
    resetForAccountChange(); // shows the account-change message on the review page
    return;
  }
  if (err && err.code === "SESSION_ENDED") {
    // A Compare action on a page with a same-account review keeps the review: the sign-in form comes back beside Compare (F3).
    // The Review tab's own sign-in keeps the older handling (compareForm: false).
    if (compareForm && knownAccount !== null) {
      offerCompareSignIn({ keyboard });
      return;
    }
    endSignedInSession();
  }
  showError(errorEl, (err && err.code === "TRANSIENT") ? SIGN_IN_UNREACHABLE_MESSAGE : ((err && err.message) || "Couldn’t compare. Please try again."));
}

// The session ended while Compare was used, on a page whose review belongs to the account that was signed in. The review and its
// results stay on the page. The comparison and the Build draft are removed, and the Compare sign-in form returns here, beside
// Compare, with the message. Nothing is sent. A same-account sign-in offers Compare again (compareSignInRecovery); a different
// account resets the page, so the review is not kept for it. Focus moves to the email field only for a keyboard press.
function offerCompareSignIn({ keyboard = false } = {}) {
  clearPrivateOutput(); // also drops any reply still on its way, and clears the Compare password
  compareSignInRecovery = true;
  setBuildSignedIn(false);
  setCompareSignedIn(false);
  document.getElementById("compare-signin-btn").textContent = "Sign in";
  showError(document.getElementById("compare-error"), SESSION_ENDED_MESSAGE);
  if (keyboard) document.getElementById("compare-email").focus();
}

// The additions below must come from the same account the comparison belongs to. A different account resets the page instead.
async function sessionForAddition() {
  const session = await currentSpotlightSession();
  noteAccount(session.sub);
  if (session.sub !== compareAccount) throw sessionError("ACCOUNT_CHANGED", ACCOUNT_CHANGED_MESSAGE);
  return session;
}

document.getElementById("compare-run-btn").addEventListener("click", compareWithSessionInTab);

const compareSignInKeys = trackKeyboardSubmits(document.getElementById("compare-signin-form"));

document.getElementById("compare-signin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const keyboard = takeKeyboardSubmit(compareSignInKeys);
  // One sign-in at a time: a press while one is pending does nothing, so it cannot start a second attempt (#492).
  if (compareSignInRun !== null) return;
  const btn = document.getElementById("compare-signin-btn");
  const errorEl = document.getElementById("compare-error");
  const passwordEl = document.getElementById("compare-password");
  errorEl.hidden = true;
  if (!lastReviewData) return;
  // What this press is for is fixed before anything is awaited (#492). A recovery sign-in restores the session and never sends a
  // comparison by itself, even when the page is cleared while it is pending (a Build visit, a reset, an account change).
  const recovering = compareSignInRecovery;
  const run = {};
  compareSignInRun = run;
  btn.disabled = true;
  let epoch = null;
  const typedPassword = passwordEl.value;
  try {
    const result = await signIn(
      document.getElementById("compare-email").value.trim(),
      typedPassword
    );
    // A first sign-in with an invitation password needs a new password first; this page does not handle that step.
    if (result.newPasswordRequired) throw sessionError("NEW_PASSWORD", "Couldn’t sign in or compare. Please try again.");
    // Clear only the password that was submitted: text typed after a reset while this sign-in was pending is kept.
    if (passwordEl.value === typedPassword) passwordEl.value = "";
    const session = await currentSpotlightSession();
    noteAccount(session.sub); // a different account resets the page here, and nothing from the earlier account is kept
    epoch = privateEpoch;
    if (recovering) {
      // The same account signed in again beside Compare. Nothing is sent: Compare is offered, and the person presses it (F3).
      compareSignInRecovery = false;
      document.getElementById("compare-signin-btn").textContent = "Sign in and compare";
      if (!lastReviewData) return; // a different account: the page was reset, and it says so
      const keyboardMove = keyboard && focusMayMove(document.getElementById("compare-signin-form")); // before the form is hidden
      // A Build visit during the sign-in showed the review's session-ended state, which hides the results and Compare with them.
      // The review is still this account's, so its results view comes back as it was (the state after a completed review).
      setReviewBlock("step-loading", true);
      setReviewBlock("step-input", true);
      setReviewBlock("step-results", false);
      document.getElementById("review-signin-form").hidden = true;
      document.getElementById("review-signin-done").hidden = true;
      document.getElementById("review-signin-error").hidden = true;
      inputError.hidden = true;
      inputError.textContent = "";
      updateReviewButtonState();
      setCompareSignedIn(true);
      const recovered = document.getElementById("compare-recovered");
      recovered.textContent = "Signed in again. Your review is still here. Press Compare with my Career Profile to continue.";
      recovered.hidden = false;
      // The sign-in form that held focus is hidden now. A keyboard sign-in moves focus to Compare, the next action.
      if (keyboardMove) document.getElementById("compare-run-btn").focus();
      return;
    }
    setCompareSignedIn(true);
    await runCompare(session.token, session.sub);
  } catch (err) {
    if (epoch !== null && epoch !== privateEpoch) return;
    handleCompareError(err, errorEl, { keyboard });
  } finally {
    // Only this attempt releases the lock and the button; a page clear while it was pending left the button locked (#492).
    if (compareSignInRun === run) {
      compareSignInRun = null;
      btn.disabled = false;
    }
  }
});

// Sign-in from the Review tab after the session ended. It sends nothing: the review is only sent by Review my profile, so the
// person presses it again after signing in. A different account clears the review first (noteAccount), so nothing is kept for it.
const reviewSignInKeys = trackKeyboardSubmits(document.getElementById("review-signin-form"));

document.getElementById("review-signin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const keyboard = takeKeyboardSubmit(reviewSignInKeys);
  // One sign-in at a time: a submit while one is pending does nothing, so it cannot start a second attempt.
  if (reviewSignInRun !== null) return;
  const btn = document.getElementById("review-signin-btn");
  const passwordEl = document.getElementById("review-signin-password");
  const errorEl = document.getElementById("review-signin-error");
  errorEl.hidden = true;
  document.getElementById("review-signin-done").hidden = true;
  const run = {};
  reviewSignInRun = run;
  btn.disabled = true;
  const epoch = reviewEpoch;
  const typedPassword = passwordEl.value;
  try {
    const result = await signIn(
      document.getElementById("review-signin-email").value.trim(),
      typedPassword
    );
    if (result.newPasswordRequired) throw sessionError("NEW_PASSWORD", "Couldn’t sign in. Please try again.");
    // Clear only the password that was submitted: text typed after a reset while this sign-in was pending is kept.
    if (passwordEl.value === typedPassword) passwordEl.value = "";
    const session = await currentSpotlightSession();
    noteAccount(session.sub); // a different account resets the review and hides this form
    if (epoch !== reviewEpoch) return;
    const keyboardMove = keyboard && focusMayMove(document.getElementById("review-signin-form")); // before the form is hidden
    document.getElementById("review-signin-form").hidden = true;
    inputError.hidden = true;
    inputError.textContent = "";
    document.getElementById("review-signin-done").hidden = false;
    updateReviewButtonState();
    // The form that held focus is hidden now, so a keyboard sign-in would leave focus on the page body. Focus goes to the next action,
    // Review my profile; when it cannot be pressed yet, to the message. A tap moves no focus, and neither does focus the person has
    // moved elsewhere.
    if (keyboardMove) {
      if (!reviewBtn.disabled) reviewBtn.focus();
      else document.getElementById("review-signin-done").focus();
    }
  } catch (err) {
    if (epoch !== reviewEpoch) return;
    handleCompareError(err, errorEl, { compareForm: false });
  } finally {
    // Only this attempt releases the lock, and only when it is still the pending one.
    if (reviewSignInRun === run) {
      reviewSignInRun = null;
      btn.disabled = false; // a reset that cut the sign-in short must not leave the button disabled
    }
  }
});

document.getElementById("compare-roles-add-btn").addEventListener("click", async () => {
  const msg = document.getElementById("compare-roles-msg");
  const btn = document.getElementById("compare-roles-add-btn");
  btn.disabled = true;
  let added = 0;
  let failed = 0;
  const epoch = privateEpoch;
  try {
    const session = await sessionForAddition();
    for (const box of document.querySelectorAll("#compare-roles-list input[type=checkbox]")) {
      if (!box.checked) continue;
      if (epoch !== privateEpoch) break;
      const role = compareRoles[Number(box.dataset.roleIndex)];
      const res = await fetch("/api/career/experiences", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.token },
        body: JSON.stringify({
          title: role.title,
          organization: role.organization || "Not stated",
          location: null,
          start_date: null,
          end_date: null,
          description: role.description || null,
        }),
      });
      if (res.status === 401) throw sessionError("SESSION_ENDED", SESSION_ENDED_MESSAGE);
      if (res.ok) {
        added += 1;
        box.closest("li").remove(); // added roles leave the list
      } else {
        failed += 1;
      }
    }
    if (epoch !== privateEpoch) return;
    const remaining = document.querySelectorAll("#compare-roles-list input[type=checkbox]").length;
    if (added && remaining === 0) btn.hidden = true;
    msg.textContent = added
      ? added + (added === 1 ? " role" : " roles") + " added to your Career Profile. Open " + (added === 1 ? "it" : "them") + " on your dashboard (Roles tile) and add the dates."
      : failed ? "Couldn’t add that role. Please try again." : "Nothing was ticked.";
  } catch (err) {
    if (epoch !== privateEpoch) return; // the page was cleared while this was running: nothing from it is shown
    handleCompareError(err, document.getElementById("compare-error"));
  } finally {
    if (epoch === privateEpoch) msg.hidden = false;
    btn.disabled = false;
  }
});

document.getElementById("compare-add-btn").addEventListener("click", async () => {
  const msg = document.getElementById("compare-add-msg");
  const btn = document.getElementById("compare-add-btn");
  btn.disabled = true;
  let added = 0;
  const epoch = privateEpoch;
  try {
    const session = await sessionForAddition();
    for (const box of document.querySelectorAll("#compare-profile-list input[type=checkbox]")) {
      if (!box.checked) continue;
      if (epoch !== privateEpoch) break;
      const res = await fetch("/api/career/skills", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.token },
        body: JSON.stringify({ name: box.dataset.skill, source_text: null, experience_id: null }),
      });
      if (res.status === 401) throw sessionError("SESSION_ENDED", SESSION_ENDED_MESSAGE);
      if (res.ok) {
        added += 1;
        // Added skills leave the list so nothing looks unfinished or broken.
        box.closest("li").remove();
      }
    }
    if (epoch !== privateEpoch) return;
    const remaining = document.querySelectorAll("#compare-profile-list input[type=checkbox]").length;
    if (added && remaining === 0) {
      btn.hidden = true;
      msg.textContent = added + (added === 1 ? " skill" : " skills") + " added to your Career Profile. Nothing left to add.";
    } else {
      msg.textContent = added ? added + (added === 1 ? " skill" : " skills") + " added to your Career Profile. The rest are still waiting for your tick." : "Nothing was ticked.";
    }
  } catch (err) {
    if (epoch !== privateEpoch) return; // the page was cleared while this was running: nothing from it is shown
    handleCompareError(err, document.getElementById("compare-error"));
  } finally {
    if (epoch === privateEpoch) msg.hidden = false;
    btn.disabled = false;
  }
});

// --- Download report ---------------------------------------------------------
const downloadReportBtn = document.getElementById("download-report-btn");
const downloadReportError = document.getElementById("download-report-error");

downloadReportBtn.addEventListener("click", async () => {
  downloadReportError.hidden = true;
  if (!lastReviewData) return;

  downloadReportBtn.disabled = true;
  try {
    const res = await fetch("/api/spotlight-recap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ review: lastReviewData }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `Request failed (${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "Spotlight_Report.docx";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    showError(downloadReportError, err.message || "Something went wrong generating your report.");
  } finally {
    downloadReportBtn.disabled = false;
  }
});

// --- Start over --------------------------------------------------------------
document.getElementById("start-over-btn").addEventListener("click", () => {
  stepResults.hidden = true;
  stepInput.hidden = false;
});

// --- Back and forward ------------------------------------------------------
// The page is left for the browser's history with its review and output still in memory. Clear them before it is stored, so
// a restored copy never shows or uses them. When it is shown again, clear anything left, then check the session again
// before any control is offered. Nothing is kept for a later visit.
window.addEventListener("pagehide", (e) => {
  if (e.persisted) clearReviewPage();
});
// Every show clears the page, because a page loaded from history can have typed text refilled by the browser's form restore.
window.addEventListener("pageshow", (e) => {
  clearReviewPage();
  if (!e.persisted) return;
  refreshBuildControls();
  refreshCompareControls();
});
