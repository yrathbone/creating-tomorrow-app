// Scans the whole Career Profile against what's typical for the kinds of
// roles it represents (not tied to one job posting or one upload) and
// interviews on anything that looks like a real blind spot. Reuses the
// existing /api/career/job-discover route for the interview loop -
// discover() doesn't care what triggered it. Relies on authedFetch()/
// escapeHtml()/allExperiences/loadExperiences() from login.js and
// startProcessingState()/stopProcessingState() from loading.js.

const skillScanState = {
  categories: [],
  history: [],
  roundNumber: 1,
  discoveredFacts: [],
  analysisSummary: "",
};
let currentSkillScanQuestions = [];
// (#655) One scan action (a start, or one round) is in flight at a time. A second activation while one is pending sends nothing and changes
// nothing, so a fast Enter or a script double-click cannot start a second paid scan or advance the round twice. A reply counts only while
// its action is still the current one and the page is not locked to another account. A reply from a cancelled or superseded action changes
// no state, history, round, question, focus, status or save.
let skillScanAction = null;
function beginSkillScanAction() {
  if (skillScanAction !== null) return null;
  skillScanAction = { cancelled: false };
  return skillScanAction;
}
function skillScanActionIsCurrent(action) {
  const locked = typeof pageIsLocked === "function" && pageIsLocked();
  return skillScanAction === action && !action.cancelled && !locked;
}
function endSkillScanAction(action) {
  if (skillScanAction === action) skillScanAction = null;
}
function cancelSkillScanAction() {
  if (skillScanAction !== null) skillScanAction.cancelled = true;
  skillScanAction = null;
}
// (#649) Counts question renders, so association IDs from one render never match those of another in the same view.
let skillScanQuestionRenderSeq = 0;
const SKILL_SCAN_MAX_ROUNDS = 4;

const skillScanStart = document.getElementById("skill-scan-start");
const skillScanLoading = document.getElementById("skill-scan-loading");
const skillScanQuestions = document.getElementById("skill-scan-questions");
const skillScanComplete = document.getElementById("skill-scan-complete");
const skillScanReview = document.getElementById("skill-scan-review");

function hideAllSkillScanStates() {
  skillScanStart.hidden = true;
  skillScanLoading.hidden = true;
  skillScanQuestions.hidden = true;
  skillScanReview.hidden = true;
  skillScanComplete.hidden = true;
}

document.getElementById("skill-scan-btn").addEventListener("click", async () => {
  // (#544) A new scan would replace the review whose save is unconfirmed, so it waits until that save is settled.
  if (pendingSkillScanSave) {
    alert(SKILL_SCAN_START_BLOCKED_MESSAGE);
    return;
  }
  // (#655) A start already in flight is the same action again: nothing is sent and nothing changes.
  const action = beginSkillScanAction();
  if (action === null) return;
  try {
    hideAllSkillScanStates();
    skillScanLoading.hidden = false;
    startProcessingState(skillScanLoading, [
      "Reviewing your Career Profile...",
      "Thinking about what’s typical for these roles...",
      "Preparing a few questions...",
    ]);

    const res = await authedFetch("/api/career/skill-scan", { method: "POST" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorDetail(err.detail, `Request failed (${res.status})`));
    }
    const data = await res.json();
    if (!skillScanActionIsCurrent(action)) return; // (#655) a reply for a cancelled or superseded start changes nothing
    // (#651) Only a list is a batch. A missing, null, false, zero, empty-string or object value is refused, never read as an empty scan.
    const questions = data.questions;
    if (skillScanBatchProblem(questions, []) !== null) throw new Error(SKILL_SCAN_INVALID_START_MESSAGE);

    skillScanState.categories = data.categories || [];
    skillScanState.history = [];
    skillScanState.roundNumber = 1;
    skillScanState.discoveredFacts = [];
    currentSkillScanQuestions = questions;

    document.getElementById("skill-scan-summary").textContent = data.analysis_summary || "";
    skillScanState.analysisSummary = data.analysis_summary || "";

    stopProcessingState(skillScanLoading);
    hideAllSkillScanStates();
    if (currentSkillScanQuestions.length === 0) {
      document.getElementById("skill-scan-complete-summary").textContent = data.analysis_summary || "";
      skillScanComplete.hidden = false;
      if (typeof loadScanHistory === "function") loadScanHistory();
    } else {
      renderSkillScanQuestionsBatch(currentSkillScanQuestions);
      skillScanQuestions.hidden = false;
    }
  } catch (err) {
    if (!skillScanActionIsCurrent(action)) return; // (#655) a late failure for a cancelled or superseded start is silent
    stopProcessingState(skillScanLoading);
    hideAllSkillScanStates();
    skillScanStart.hidden = false;
    alert(err.message || "Something went wrong starting the scan.");
  } finally {
    endSkillScanAction(action);
  }
});

// (#651) A provider question ID is a string of 1 to 64 ASCII letters, digits, underscores or hyphens. Case is kept: "Q1" and "q1" differ.
// A batch is refused as a whole when an ID is unsafe, repeats inside the batch, or repeats an earlier round, or when a follow_up_to does not
// name exactly one earlier question. Nothing is renamed or dropped silently. Returns the reason, or null when the batch can be used.
// The server applies the same rules (question_ids.py); this check also covers a reply that does not come from it.
const SKILL_SCAN_QUESTION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const SKILL_SCAN_INVALID_START_MESSAGE = "We couldn’t use the questions for this scan. Please start the scan again.";
const SKILL_SCAN_INVALID_ROUND_MESSAGE = "We couldn’t use the next questions, so nothing was recorded. Your answers are still on the screen. Select the button again to retry.";
function skillScanBatchProblem(questions, history) {
  if (!Array.isArray(questions)) return "questions_not_list";
  const earlier = new Map();
  (history || []).forEach((entry) => {
    const id = entry && typeof entry.id === "string" ? entry.id : null;
    if (id !== null) earlier.set(id, (earlier.get(id) || 0) + 1);
  });
  const seen = new Set();
  for (const q of questions) {
    if (!q || typeof q !== "object") return "question_not_object";
    if (typeof q.id !== "string" || !SKILL_SCAN_QUESTION_ID_PATTERN.test(q.id)) return "invalid_question_id";
    if (seen.has(q.id)) return "duplicate_question_id";
    if (earlier.has(q.id)) return "question_id_reused";
    seen.add(q.id);
  }
  for (const q of questions) {
    if (q.follow_up_to === undefined || q.follow_up_to === null) continue;
    if (typeof q.follow_up_to !== "string" || !SKILL_SCAN_QUESTION_ID_PATTERN.test(q.follow_up_to)) return "invalid_follow_up_reference";
    if (earlier.get(q.follow_up_to) !== 1) return "follow_up_reference_not_unambiguous";
  }
  return null;
}

function renderSkillScanQuestionsBatch(questions) {
  const container = document.getElementById("skill-scan-questions-list");
  container.innerHTML = "";
  // (#649) Association IDs come from this render's counter and the question's position, never from a server question ID, so they are
  // unique in the document even when server IDs repeat or contain unusual characters. Each visible question names its answer field, or
  // its Yes / No / Not sure group, so the computed accessible name is the question.
  // (#651) The Yes / No / Not sure group also gets a name from the render and the position, never from the server ID: no two questions
  // share a radio group, and the server ID is kept only in data-qid for reference.
  skillScanQuestionRenderSeq += 1;
  const renderSeq = skillScanQuestionRenderSeq;

  questions.forEach((q, index) => {
    const card = document.createElement("div");
    card.className = "question-card";

    const p = document.createElement("p");
    p.textContent = q.question;
    p.id = "skill-scan-prompt-" + renderSeq + "-" + index;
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
    } else {
      const options = document.createElement("div");
      options.className = "question-options";
      options.setAttribute("role", "radiogroup");
      options.setAttribute("aria-labelledby", p.id);
      const groupName = "skill-scan-answer-" + renderSeq + "-" + index;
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

// (#651) Each answer is read from its own question's card, by position. No selector is built from a server ID, so a duplicate or unusual ID
// cannot alias another question's field or throw while answers are collected. A missing card means the question was never shown, so no
// answer is invented for it: the round fails instead.
function collectSkillScanAnswers() {
  const cards = Array.from(document.getElementById("skill-scan-questions-list").children);
  return currentSkillScanQuestions.map((q, index) => {
    const card = cards[index];
    if (!card) throw new Error(SKILL_SCAN_INVALID_ROUND_MESSAGE);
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

async function submitSkillScanAnswers(forceFinish) {
  const errorEl = document.getElementById("skill-scan-questions-error");
  // (#655) A round already in flight is the same action again: nothing is sent, recorded or advanced.
  const action = beginSkillScanAction();
  if (action === null) return;
  try {
    errorEl.hidden = true;

    skillScanQuestions.hidden = true;
    skillScanLoading.hidden = false;
    startProcessingState(skillScanLoading, [
      "Reviewing your answers...",
      "Deciding what to ask next...",
    ]);

    const effectiveForceFinish = forceFinish || skillScanState.roundNumber >= SKILL_SCAN_MAX_ROUNDS;

    // (#651) The answers join the history only when the server accepts the next batch. A refused attempt records nothing, so a retry sends
    // each answer once, and the answers on screen stay as they were.
    const requestHistory = skillScanState.history.concat(collectSkillScanAnswers());
    const res = await authedFetch("/api/career/job-discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        resume_data: { skill_scan: true },
        categories: skillScanState.categories,
        history: requestHistory,
        force_finish: effectiveForceFinish,
        round_number: skillScanState.roundNumber,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorDetail(err.detail, `Request failed (${res.status})`));
    }
    const data = await res.json();
    if (!skillScanActionIsCurrent(action)) return; // (#655) a reply for a cancelled or superseded round changes nothing

    stopProcessingState(skillScanLoading);
    skillScanLoading.hidden = true;

    if (data.stage === "confirm") {
      skillScanState.history = requestHistory;
      skillScanState.discoveredFacts = data.discovered_facts || [];
      renderSkillScanReview();
      skillScanReview.hidden = false;
    } else {
      // (#651) Only a list is a batch: a malformed value or an unusable question ID is refused, nothing is recorded, and the questions on
      // screen stay as they are. A genuine empty list is still a valid batch.
      const questions = data.questions;
      if (skillScanBatchProblem(questions, requestHistory) !== null) throw new Error(SKILL_SCAN_INVALID_ROUND_MESSAGE);
      skillScanState.history = requestHistory;
      currentSkillScanQuestions = questions;
      skillScanState.roundNumber += 1;
      renderSkillScanQuestionsBatch(currentSkillScanQuestions);
      skillScanQuestions.hidden = false;
    }
  } catch (err) {
    if (!skillScanActionIsCurrent(action)) return; // (#655) a late failure for a cancelled or superseded round is silent
    stopProcessingState(skillScanLoading);
    skillScanLoading.hidden = true;
    skillScanQuestions.hidden = false;
    errorEl.textContent = err.message || "Something went wrong. Please try again.";
    errorEl.hidden = false;
  } finally {
    endSkillScanAction(action);
  }
}

document.getElementById("skill-scan-questions-submit-btn").addEventListener("click", () => submitSkillScanAnswers(false));
document.getElementById("skill-scan-questions-finish-btn").addEventListener("click", () => submitSkillScanAnswers(true));

// (#546) focusIndex: after a removal, keyboard focus moves to the Remove button of the fact now in that place, or to the empty-state message.
// A re-render never overwrites a member's edits; see the defaults below.
function renderSkillScanReview(focusIndex) {
  const container = document.getElementById("skill-scan-facts-list");
  container.innerHTML = "";
  skillScanReviewControls = [];

  if (skillScanState.discoveredFacts.length === 0) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "Nothing new was confirmed this time.";
    container.appendChild(p);
    if (focusIndex !== undefined) {
      p.tabIndex = -1;
      if (typeof p.focus === "function") p.focus();
    }
    return;
  }

  const roleIds = new Set(allExperiences.map((exp) => String(exp.id)));
  const removeButtons = [];

  skillScanState.discoveredFacts.forEach((fact, idx) => {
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
      if (pendingSkillScanSave) return; // (#544) nothing is removed while the save of this review is unconfirmed
      skillScanState.discoveredFacts.splice(idx, 1);
      renderSkillScanReview(idx); // (#546) the other facts keep their edits; focus stays in the list
    });
    removeButtons.push(removeBtn);
    header.appendChild(categorySpan);
    header.appendChild(removeBtn);
    card.appendChild(header);

    // This becomes a real Skill row, not a bullet appended to a role's
    // description - name is the skill itself (editable; the AI's
    // category is a reasonable starting label, not necessarily the final
    // one), source_text is the "how it was used" context.
    // (#546) Defaults are set only for a fact that has none yet. A member's edits, including a deliberately blank name or evidence and an
    // explicit "not tied to a role", are kept on every render, and removing another fact never resets them.
    if (fact.name === undefined) fact.name = fact.category || "";
    if (fact.experienceId === undefined) fact.experienceId = null;
    if (fact.include === undefined) fact.include = true;

    const nameLabel = document.createElement("label");
    nameLabel.className = "field";
    const nameSpan = document.createElement("span");
    nameSpan.textContent = "Skill";
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.value = fact.name;
    nameInput.addEventListener("input", () => { fact.name = nameInput.value; });
    nameLabel.appendChild(nameSpan);
    nameLabel.appendChild(nameInput);
    card.appendChild(nameLabel);

    const textLabel = document.createElement("label");
    textLabel.className = "field";
    const textSpan = document.createElement("span");
    textSpan.textContent = "How it was used (optional)";
    const textarea = document.createElement("textarea");
    textarea.rows = 2;
    textarea.value = fact.bullet_text || "";
    textarea.addEventListener("input", () => { fact.bullet_text = textarea.value; });
    textLabel.appendChild(textSpan);
    textLabel.appendChild(textarea);
    card.appendChild(textLabel);

    const selectLabel = document.createElement("label");
    selectLabel.className = "field";
    const selectSpan = document.createElement("span");
    selectSpan.textContent = "Which role does this belong to? (optional)";
    const select = document.createElement("select");
    const noneOption = document.createElement("option");
    noneOption.value = "";
    // Deliberately the default - a past bug here silently defaulted to
    // whatever role was most recently added, regardless of relevance.
    // "Not tied to one role" is always correct as a default; a specific
    // role is only ever chosen explicitly.
    noneOption.textContent = "Not tied to one specific role";
    select.appendChild(noneOption);
    allExperiences.forEach((exp) => {
      const option = document.createElement("option");
      option.value = String(exp.id);
      option.textContent = roleLabel(exp);
      select.appendChild(option);
    });
    // (#546) Show the member's saved choice, even when that role is not in the list right now. It is never swapped for another role or dropped
    // silently. It is sent as chosen, and the server's owner check decides: a refusal is shown, and the member chooses again.
    let roleNotice = null;
    if (fact.experienceId !== null && !roleIds.has(String(fact.experienceId))) {
      const savedRole = document.createElement("option");
      savedRole.value = String(fact.experienceId);
      savedRole.textContent = "A role that isn’t listed right now";
      select.appendChild(savedRole);
      roleNotice = document.createElement("p");
      roleNotice.className = "hint";
      roleNotice.setAttribute("role", "status");
      roleNotice.textContent = "This skill is tied to a role that isn’t listed right now. Choose another role, or choose “Not tied to one specific role,” before you save.";
    }
    select.value = fact.experienceId === null ? "" : String(fact.experienceId);
    select.addEventListener("change", () => {
      fact.experienceId = select.value ? Number(select.value) : null;
      // (#546) The notice follows the current choice at once, without a re-render that would move focus away from the select.
      if (roleNotice) roleNotice.hidden = fact.experienceId === null || roleIds.has(String(fact.experienceId));
    });
    skillScanReviewControls.push(nameInput, textarea, select, removeBtn);
    selectLabel.appendChild(selectSpan);
    selectLabel.appendChild(select);
    card.appendChild(selectLabel);
    if (roleNotice) card.appendChild(roleNotice);

    container.appendChild(card);
  });
  if (focusIndex !== undefined && removeButtons.length > 0) {
    const target = removeButtons[Math.min(focusIndex, removeButtons.length - 1)];
    if (typeof target.focus === "function") target.focus();
  }
  syncSkillScanLocks();
}

// (#542) A save ends in one of three ways: confirmed; refused with nothing written; or unclear (no reply, a server error, or a reply
// that says an earlier save with this id is already on record). One operation id belongs to one review. Saving the same review again
// after an unclear outcome sends the same id, and the server returns the first result instead of saving again. A new review gets a new id.
// (#544) An unclear save stays unconfirmed until a later attempt gets a definitive answer. An unconfirmed save keeps its operation id and the
// content it was first sent with, however the review on screen changes, and its review stays locked. While it is unconfirmed, no other review
// is sent and no new scan starts on this page. "Nothing was saved" is said only for a refusal or a request that never left the page, and only
// when no earlier attempt of the same save was unclear.
let pendingSkillScanSave = null;
let skillScanReviewControls = [];
const SKILL_SCAN_REFUSED_STATUSES = [400, 401, 403, 404, 413, 422, 429];
const SKILL_SCAN_UNCLEAR_MESSAGE = "We couldn’t confirm whether these skills were saved. Select Save again to check: the server returns the earlier result if it still has a record of that save. If that record has been removed, the skills could be added again, so if this keeps happening, reload this page and check your Skills list before saving again.";
const SKILL_SCAN_STILL_UNKNOWN = " Whether an earlier save of these skills was recorded is still unknown, so they stay in this review. Select Save again to check.";
const SKILL_SCAN_CHANGED_MESSAGE = "Those skills may already have been saved. Reload this page and check your Skills list before saving again.";
const SKILL_SCAN_OTHER_REVIEW_MESSAGE = "An earlier save on this page hasn’t been confirmed yet, so these skills weren’t sent. Reload this page and check your Skills list before saving again.";
const SKILL_SCAN_START_BLOCKED_MESSAGE = "An earlier save on this page hasn’t been confirmed yet, so a new scan can’t start here. Reload this page and check your Skills list first.";

function newSkillScanOperationId() {
  const uuid = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : null;
  return "skill-scan-" + (uuid || Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 14));
}

// (#544) The review's controls and the scan and cancel buttons follow the save: locked while it is in flight or unconfirmed.
function syncSkillScanLocks() {
  const locked = pendingSkillScanSave !== null;
  skillScanReviewControls.forEach((control) => { control.disabled = locked; });
  document.getElementById("skill-scan-btn").disabled = locked;
  document.getElementById("skill-scan-cancel-btn").disabled = locked;
}

function forgetSkillScanSave(save) {
  if (pendingSkillScanSave === save) pendingSkillScanSave = null;
  syncSkillScanLocks();
}

document.getElementById("skill-scan-save-btn").addEventListener("click", async () => {
  const errorEl = document.getElementById("skill-scan-save-error");
  errorEl.hidden = true;
  const saveBtn = document.getElementById("skill-scan-save-btn");
  saveBtn.disabled = true;

  const review = skillScanState.discoveredFacts;
  const stillOnScreen = () => skillScanState.discoveredFacts === review;

  try {
    let save = pendingSkillScanSave;
    if (save && save.review !== review) {
      // (#544) Fail closed: another review is not sent while an earlier save is unconfirmed, and it does not take that save's id.
      throw new Error(SKILL_SCAN_OTHER_REVIEW_MESSAGE);
    }
    if (!save) {
      // Every fact still in the list gets saved - "Remove" (above) is how a candidate excludes one, not leaving a dropdown unset. Not being tied
      // to a specific role is a valid, intentional choice, not "skip this."
      const toSave = review.filter((f) => (f.name || "").trim());
      if (toSave.length > 0) {
        // (#544) The content is taken once, here, and kept with the operation id for every later attempt of this save.
        save = {
          review,
          operationId: newSkillScanOperationId(),
          unclear: false,
          confirmed_facts: toSave.map((f) => ({
            name: f.name.trim(),
            source_text: (f.bullet_text || "").trim(),
            experience_id: f.experienceId || null,
          })),
          analysis_summary: skillScanState.analysisSummary,
          categories: (skillScanState.categories || []).slice(),
        };
        pendingSkillScanSave = save;
        syncSkillScanLocks();
      }
    }

    if (save) {
      let res;
      try {
        res = await authedFetch("/api/career/skill-scan-save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            confirmed_facts: save.confirmed_facts,
            analysis_summary: save.analysis_summary,
            categories: save.categories,
            operation_id: save.operationId,
          }),
        });
      } catch (err) {
        // A request that never left the page changed nothing, but an earlier attempt of this save may have reached the server.
        if (err && err.notSent && !save.unclear) {
          forgetSkillScanSave(save);
          throw new Error(`${err.message} Nothing was saved.`);
        }
        save.unclear = true;
        throw new Error(err && err.notSent ? `${err.message}${SKILL_SCAN_STILL_UNKNOWN}` : SKILL_SCAN_UNCLEAR_MESSAGE);
      }
      if (!res.ok) {
        if (res.status === 409) {
          save.unclear = true;
          throw new Error(SKILL_SCAN_CHANGED_MESSAGE);
        }
        if (SKILL_SCAN_REFUSED_STATUSES.includes(res.status)) {
          // The server refused this request before writing anything. That settles the whole save only if no earlier attempt was unclear.
          const err = await res.json().catch(() => ({}));
          const detail = formatErrorDetail(err.detail, "Couldn’t save those changes.");
          if (save.unclear) throw new Error(`${detail}${SKILL_SCAN_STILL_UNKNOWN}`);
          forgetSkillScanSave(save);
          throw new Error(`${detail} Nothing was saved.`);
        }
        save.unclear = true;
        throw new Error(SKILL_SCAN_UNCLEAR_MESSAGE);
      }
      forgetSkillScanSave(save);
    }

    if (!stillOnScreen()) {
      // (#542) A late answer for a review that is no longer on screen refreshes the lists but leaves the current scan alone.
      await loadSkills();
      if (typeof loadScanHistory === "function") loadScanHistory();
      return;
    }
    hideAllSkillScanStates();
    skillScanStart.hidden = false;
    await loadSkills();
    if (typeof loadScanHistory === "function") loadScanHistory();
  } catch (err) {
    // (#542) A late failure for a review that is no longer on screen does not write into the current one.
    if (!stillOnScreen()) return;
    errorEl.textContent = err.message || "Something went wrong saving.";
    errorEl.hidden = false;
  } finally {
    saveBtn.disabled = false;
  }
});

document.getElementById("skill-scan-cancel-btn").addEventListener("click", () => {
  cancelSkillScanAction(); // (#655) a reply still on its way for this scan is refused
  stopProcessingState(skillScanLoading);
  hideAllSkillScanStates();
  skillScanStart.hidden = false;
});

document.getElementById("skill-scan-complete-ok-btn").addEventListener("click", () => {
  cancelSkillScanAction(); // (#655)
  hideAllSkillScanStates();
  skillScanStart.hidden = false;
});
