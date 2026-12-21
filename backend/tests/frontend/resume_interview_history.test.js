// Resume interview: answer history, retries, restarts, late replies and account isolation (PR #74, #481 phase 1).
// Runs the real frontend/career/js/resumeReview.js and voiceAnswer.js in a VM with a minimal DOM stub and a MOCKED fetch.
// Synthetic answers only. No network, no microphone, no AI.
// Run:  node --test backend/tests/frontend/resume_interview_history.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..", "..");
const JS_DIR = path.join(ROOT, "frontend", "career", "js");
const RESUME_SOURCE = fs.readFileSync(path.join(JS_DIR, "resumeReview.js"), "utf8");
const VOICE_SOURCE = fs.readFileSync(path.join(JS_DIR, "voiceAnswer.js"), "utf8");

const Q1 = { id: "q1", category: "roles", question: "What did you do at the front desk?", type: "detail" };
const Q2 = { id: "q2", category: "roles", question: "What did you train others to do?", type: "detail" };
const Q3 = { id: "q3", category: "skills", question: "Did you use a scheduling tool?", type: "yes_no" };
const Q4 = { id: "q4", category: "skills", question: "What did you track each week?", type: "detail" };
const Q5 = { id: "q5", category: "skills", question: "Did you handle payments?", type: "yes_no" };

const json = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

// Minimal element: records listeners, text and visibility. Enough for the code paths these tests reach.
function makeEl(id) {
  return {
    id,
    hidden: false,
    disabled: false,
    value: "",
    textContent: "",
    innerHTML: "",
    className: "",
    dataset: {},
    children: [],
    files: [],
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    appendChild(c) { this.children.push(c); return c; },
    append(...cs) { this.children.push(...cs); },
    replaceChildren(...cs) { this.children = cs; },
    setAttribute() {},
    getAttribute() { return null; },
    removeAttribute() {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    focus() {},
    reset() {},
    remove() {},
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    style: {},
  };
}

// One page load. Sign-out reloads the real page, so every test page starts with empty in-memory interview state.
function openPage({ account = "member-a" } = {}) {
  const page = {
    account,
    calls: [],
    handlers: {},
    elements: {},
    answers: {},
    radios: {},
  };
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.setInterval = setInterval;
  sandbox.clearInterval = clearInterval;
  sandbox.addEventListener = () => {};
  sandbox.matchMedia = () => ({ matches: false });
  sandbox.document = {
    documentElement: { lang: "en" },
    getElementById(id) {
      if (!page.elements[id]) page.elements[id] = makeEl(id);
      return page.elements[id];
    },
    createElement() { return makeEl(""); },
    querySelector(sel) {
      let m = /#resume-questions-list textarea\[data-qid="([^"]+)"\]/.exec(sel);
      if (m) return { value: page.answers[m[1]] !== undefined ? page.answers[m[1]] : "" };
      m = /#resume-questions-list input\[name="([^"]+)"\]:checked/.exec(sel);
      if (m) return page.radios[m[1]] !== undefined ? { value: page.radios[m[1]] } : null;
      return null;
    },
    querySelectorAll() { return []; },
  };
  // The mocked API: every request is recorded; a handler decides the response for that method and path.
  sandbox.authedFetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    page.calls.push({ method, url, body });
    const handler = page.handlers[method + " " + url];
    if (!handler) throw new Error("no mock for " + method + " " + url);
    return handler(body);
  };
  sandbox.formatErrorDetail = (detail, fallback) => (typeof detail === "string" ? detail : fallback);
  sandbox.startProcessingState = () => {};
  sandbox.stopProcessingState = () => {};
  // Page-level state that login.js owns and resumeReview.js reads.
  sandbox.allExperiences = [];
  sandbox.allEducation = [];
  sandbox.allCertifications = [];
  sandbox.allSkills = [];
  sandbox.loadExperiences = async () => {};
  sandbox.loadEducation = async () => {};
  sandbox.loadCertifications = async () => {};
  sandbox.FormData = class { constructor() { this.items = []; } append(k, v) { this.items.push([k, v]); } };
  vm.createContext(sandbox);
  vm.runInContext(VOICE_SOURCE, sandbox);
  vm.runInContext(RESUME_SOURCE, sandbox);

  page.on = (key, handler) => { page.handlers[key] = handler; };
  page.run = (code) => vm.runInContext(code, sandbox);
  // Snapshot of a page-side value as plain data (values made inside the VM have another prototype).
  page.snapshot = (expr) => JSON.parse(JSON.stringify(vm.runInContext(expr, sandbox)));
  page.click = (id) => {
    const handlers = (page.getEl(id).listeners.click || []);
    assert.ok(handlers.length > 0, "no click handler on " + id);
    return handlers[0]({ preventDefault() {} });
  };
  page.getEl = (id) => {
    if (!page.elements[id]) page.elements[id] = makeEl(id);
    return page.elements[id];
  };
  page.discoverCalls = () => page.calls.filter((c) => c.url === "/api/career/resume-discover");
  return page;
}

function startResponse(questions) {
  return json(200, {
    analysis_summary: "Synthetic summary",
    roles: [{ title: "Front desk lead", company: "Example Clinic", bullets: [] }],
    education: [],
    certifications: [],
    categories: ["roles", "skills"],
    skills: [],
    questions,
  });
}

// Uploads a synthetic resume and lands on the first question round, as a member would.
async function uploadResume(page, questions) {
  page.on("POST /api/career/resume-start", () => startResponse(questions));
  page.getEl("resume-file").files = [{ name: "synthetic-resume.txt" }];
  const submit = page.getEl("resume-upload-form").listeners.submit[0];
  await submit({ preventDefault() {} });
}

// Typed answers for the questions on the page. Yes or no answers are radio choices.
function answer(page, values) {
  for (const [qid, value] of Object.entries(values)) {
    if (qid === "q3" || qid === "q5") page.radios[qid] = value;
    else page.answers[qid] = value;
  }
}

function draftPayload(overrides) {
  return Object.assign({
    analysis_summary: "Synthetic summary",
    roles: [{ title: "Front desk lead", company: "Example Clinic", bullets: [] }],
    education: [],
    certifications: [],
    categories: ["roles", "skills"],
    history: [],
    pending_questions: [],
    discovered_facts: [],
    round_number: 1,
    updated_at: "2026-12-21T12:00:00Z",
  }, overrides);
}

const idsOf = (list) => list.map((h) => h.id);

test("a failed round commits nothing, and the retry sends each answer once", async () => {
  const page = openPage();
  await uploadResume(page, [Q1, Q2]);
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });

  page.on("POST /api/career/resume-discover", () => json(502, { detail: "Temporarily unavailable" }));
  await page.click("resume-questions-submit-btn");
  assert.deepStrictEqual(page.snapshot("resumeState.history"), [], "a failed call leaves the committed history unchanged");
  assert.strictEqual(page.getEl("resume-questions-state").hidden, false, "the member is returned to the same questions");

  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3] }));
  await page.click("resume-questions-submit-btn");
  const sent = page.discoverCalls().map((c) => idsOf(c.body.history));
  assert.deepStrictEqual(sent, [["q1", "q2"], ["q1", "q2"]], "the retry carries q1 and q2 once, not q1,q2,q1,q2");
  assert.deepStrictEqual(page.snapshot("resumeState.history").map((h) => h.id), ["q1", "q2"]);
  assert.strictEqual(page.snapshot("resumeState.roundNumber"), 2);
});

test("normal progression: round 2 sends the earlier answers once, then confirmation clears them and shows review", async () => {
  const page = openPage();
  await uploadResume(page, [Q1, Q2]);
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3, Q4] }));
  await page.click("resume-questions-submit-btn");

  answer(page, { q3: "yes", q4: "Weekly visit counts" });
  page.on("POST /api/career/resume-discover", () => json(200, {
    stage: "confirm",
    discovered_facts: [{ bullet_text: "Tracked weekly visit counts", roleIndex: 0 }],
  }));
  await page.click("resume-questions-submit-btn");

  const sent = page.discoverCalls().map((c) => idsOf(c.body.history));
  assert.deepStrictEqual(sent[1], ["q1", "q2", "q3", "q4"], "round 2 carries every answer exactly once");
  assert.strictEqual(page.discoverCalls()[1].body.round_number, 2);
  assert.deepStrictEqual(page.snapshot("resumeState.history"), [], "answers are cleared when suggestions arrive");
  assert.strictEqual(page.getEl("resume-review-state").hidden, false, "the review step is shown");
  assert.deepStrictEqual(page.snapshot("currentResumeQuestions"), []);
});

test("a repeated click while a round is in flight sends that round once", async () => {
  const page = openPage();
  await uploadResume(page, [Q1, Q2]);
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  const gate = deferred();
  page.on("POST /api/career/resume-discover", () => gate.promise);

  const first = page.click("resume-questions-submit-btn");
  const second = page.click("resume-questions-submit-btn");
  try {
    // The request is recorded synchronously, so the count is checked before any reply arrives.
    assert.strictEqual(page.discoverCalls().length, 1, "the second click sent nothing");
  } finally {
    gate.resolve(json(200, { stage: "questions", questions: [Q3] }));
  }
  await Promise.all([first, second]);
  assert.strictEqual(page.discoverCalls().length, 1);
  assert.deepStrictEqual(page.snapshot("resumeState.history").map((h) => h.id), ["q1", "q2"]);
  assert.strictEqual(page.snapshot("resumeSubmitInFlight"), false, "the in-flight flag is released");
});

test("late reply after Start over is ignored: no questions, no history, no review", async () => {
  const page = openPage();
  await uploadResume(page, [Q1, Q2]);
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  const gate = deferred();
  page.on("POST /api/career/resume-discover", () => gate.promise);
  page.on("DELETE /api/career/resume-draft", () => json(200, { discarded: true }));

  const pending = page.click("resume-questions-submit-btn");
  await page.click("resume-draft-discard-btn");
  gate.resolve(json(200, { stage: "questions", questions: [Q3] }));
  await pending;

  assert.deepStrictEqual(page.snapshot("resumeState.history"), [], "nothing from the abandoned round was committed");
  assert.deepStrictEqual(page.snapshot("currentResumeQuestions"), [], "no questions from the abandoned round were applied");
  assert.strictEqual(page.getEl("resume-upload-state").hidden, false, "the member is back at the upload step");
  assert.strictEqual(page.getEl("resume-questions-state").hidden, true, "the late round did not reopen the questions");
  assert.strictEqual(page.snapshot("resumeSubmitInFlight"), false);
});

test("late reply after a new upload cannot replace the new interview's questions", async () => {
  const page = openPage();
  await uploadResume(page, [Q1, Q2]);
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  const gate = deferred();
  page.on("POST /api/career/resume-discover", () => gate.promise);
  const pending = page.click("resume-questions-submit-btn");

  await uploadResume(page, [Q5]);
  gate.resolve(json(200, { stage: "questions", questions: [Q3, Q4] }));
  await pending;

  assert.deepStrictEqual(idsOf(page.snapshot("currentResumeQuestions")), ["q5"], "the new upload's questions stand");
  assert.deepStrictEqual(page.snapshot("resumeState.history"), [], "the abandoned round is not in the new interview");
  assert.strictEqual(page.snapshot("resumeState.roundNumber"), 1);
});

test("reload at round 2 with no earlier answers on the page: restart note, no Continue, no discovery", async () => {
  const page = openPage();
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3] })));
  await page.run("checkForResumeDraft()");

  assert.strictEqual(page.getEl("resume-draft-prompt").hidden, false, "the prompt is shown");
  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, false, "the restart note is shown");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, true, "Continue is not offered");
  assert.strictEqual(page.getEl("resume-draft-discard-btn").hidden, false, "Start over is still available");
  assert.strictEqual(page.getEl("resume-upload-state").hidden, true);

  // Defense in depth: even if Continue were reached, the round is not rendered and not sent.
  page.run("loadDraftIntoState(currentDraft)");
  assert.strictEqual(page.getEl("resume-questions-state").hidden, true, "no round is rendered without its earlier answers");
  assert.strictEqual(page.discoverCalls().length, 0, "nothing is sent to the AI");
});

test("reload at round 1 with questions pending: Continue works (round one needs no earlier answers)", async () => {
  const page = openPage();
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 1, pending_questions: [Q1, Q2] })));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, true);
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, false);
  await page.click("resume-draft-continue-btn");
  assert.strictEqual(page.getEl("resume-questions-state").hidden, false);
  assert.deepStrictEqual(idsOf(page.snapshot("currentResumeQuestions")), ["q1", "q2"]);
});

test("confirmation step after a reload: Continue opens the review, unaffected by the restart rule", async () => {
  const page = openPage();
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({
    round_number: 3,
    pending_questions: [],
    discovered_facts: [{ bullet_text: "Tracked weekly visit counts", roleIndex: 0 }],
  })));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, true);
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, false);
  await page.click("resume-draft-continue-btn");
  assert.strictEqual(page.getEl("resume-review-state").hidden, false, "the review step opens");
  assert.strictEqual(page.getEl("resume-questions-state").hidden, true);
});

test("same session, round 2: a re-read of the draft keeps Continue and the earlier answers, and the next round sends each once", async () => {
  const page = openPage();
  await uploadResume(page, [Q1, Q2]);
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3, Q4] }));
  await page.click("resume-questions-submit-btn");

  // The member leaves for the upload area and comes back. The server draft is round 2 with the same questions.
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3, Q4] })));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, true, "the answers are still on the page: no restart");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, false);
  await page.click("resume-draft-continue-btn");

  answer(page, { q3: "yes", q4: "Weekly visit counts" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "confirm", discovered_facts: [] }));
  await page.click("resume-questions-submit-btn");
  assert.deepStrictEqual(idsOf(page.discoverCalls()[1].body.history), ["q1", "q2", "q3", "q4"]);
});

test("a round that ran on the server while the page was re-reading: the old answers are not reused, so restart is required", async () => {
  const page = openPage();
  await uploadResume(page, [Q1, Q2]);
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3, Q4] }));
  await page.click("resume-questions-submit-btn");

  // Round 2 is sent, and the member leaves before it returns. The server finishes it and moves to round 3.
  answer(page, { q3: "yes", q4: "Weekly visit counts" });
  const gate = deferred();
  page.on("POST /api/career/resume-discover", () => gate.promise);
  const pending = page.click("resume-questions-submit-btn");
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 3, pending_questions: [Q5] })));
  await page.run("checkForResumeDraft()");
  gate.resolve(json(200, { stage: "questions", questions: [Q5] }));
  await pending;

  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, false, "the server moved on; the page cannot supply round 2 answers");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, true);
  assert.strictEqual(page.getEl("resume-questions-state").hidden, true, "the late round did not reopen the questions");
});

test("a round still on the server at the same number (request failed server-side): Continue keeps the earlier answers once", async () => {
  const page = openPage();
  await uploadResume(page, [Q1, Q2]);
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3, Q4] }));
  await page.click("resume-questions-submit-btn");

  answer(page, { q3: "yes", q4: "Weekly visit counts" });
  const gate = deferred();
  page.on("POST /api/career/resume-discover", () => gate.promise);
  const pending = page.click("resume-questions-submit-btn");
  // The member leaves; the server still holds round 2 (its update never happened).
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3, Q4] })));
  await page.run("checkForResumeDraft()");
  gate.resolve(json(409, { detail: "Draft gone" }));
  await pending;

  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, true, "the earlier answers are still held and match round 2");
  await page.click("resume-draft-continue-btn");
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "confirm", discovered_facts: [] }));
  answer(page, { q3: "yes", q4: "Weekly visit counts" });
  await page.click("resume-questions-submit-btn");
  assert.deepStrictEqual(idsOf(page.discoverCalls().at(-1).body.history), ["q1", "q2", "q3", "q4"], "each answer once, not doubled");
});

test("a different account never inherits another page's answers: a new page at round 2 is restart-only", async () => {
  const first = openPage({ account: "member-a" });
  await uploadResume(first, [Q1, Q2]);
  answer(first, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  first.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3] }));
  await first.click("resume-questions-submit-btn");
  assert.strictEqual(first.snapshot("resumeState.history").length, 2, "account A's page holds its answers");

  // Sign-out reloads the page. Account B's page starts empty and sees only B's saved draft.
  const second = openPage({ account: "member-b" });
  second.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3] })));
  await second.run("checkForResumeDraft()");
  assert.strictEqual(second.snapshot("resumeState.history").length, 0);
  assert.strictEqual(second.getEl("resume-draft-restart-note").hidden, false);
  assert.strictEqual(second.getEl("resume-draft-continue-btn").hidden, true);
});

test("missing, cleared and unreadable drafts fall back to a fresh upload without a restart note", async () => {
  const none = openPage();
  none.on("GET /api/career/resume-draft", () => json(200, null));
  await none.run("checkForResumeDraft()");
  assert.strictEqual(none.getEl("resume-upload-state").hidden, false);
  assert.strictEqual(none.getEl("resume-draft-prompt").hidden, true);

  const unreadable = openPage();
  unreadable.on("GET /api/career/resume-draft", () => json(500, { detail: "Unavailable" }));
  await unreadable.run("checkForResumeDraft()");
  assert.strictEqual(unreadable.getEl("resume-upload-state").hidden, false, "the check failing does not block the member");
  assert.strictEqual(unreadable.getEl("resume-draft-prompt").hidden, true);
});

test("Start over is the only restart: nothing is deleted until the member chooses it, then one DELETE and the upload step", async () => {
  const page = openPage();
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3] })));
  page.on("DELETE /api/career/resume-draft", () => json(200, { discarded: true }));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.calls.filter((c) => c.method === "DELETE").length, 0, "no automatic delete when the prompt is shown");

  await page.click("resume-draft-discard-btn");
  assert.strictEqual(page.calls.filter((c) => c.method === "DELETE").length, 1, "one explicit delete");
  assert.strictEqual(page.getEl("resume-upload-state").hidden, false);
  assert.strictEqual(page.getEl("resume-draft-prompt").hidden, true);
  assert.strictEqual(page.discoverCalls().length, 0, "no round is sent to the AI");
});

test("a repeated Start over tap is harmless and a new interview then starts from nothing", async () => {
  const page = openPage();
  await uploadResume(page, [Q1, Q2]);
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3] }));
  await page.click("resume-questions-submit-btn");
  page.on("DELETE /api/career/resume-draft", () => json(200, { discarded: true }));
  await page.click("resume-draft-discard-btn");
  await page.click("resume-draft-discard-btn");
  assert.deepStrictEqual(page.snapshot("resumeState.history"), []);
  assert.strictEqual(page.snapshot("resumeState.roundNumber"), 1, "Start over returns to round one");
  await uploadResume(page, [Q5]);
  assert.strictEqual(page.snapshot("resumeState.roundNumber"), 1);
  assert.deepStrictEqual(idsOf(page.snapshot("currentResumeQuestions")), ["q5"]);
});

test("the restart note is in the draft prompt, before Start over, and uses no privacy or legal wording", () => {
  const html = fs.readFileSync(path.join(ROOT, "frontend", "career", "login.html"), "utf8");
  const promptAt = html.indexOf('id="resume-draft-prompt"');
  const noteAt = html.indexOf('id="resume-draft-restart-note"');
  const startOverAt = html.indexOf('id="resume-draft-discard-btn"');
  assert.ok(promptAt > 0 && noteAt > promptAt && noteAt < startOverAt, "the note sits inside the prompt, before Start over");
  const note = html.slice(noteAt, html.indexOf("</p>", noteAt));
  assert.match(note, /^id="resume-draft-restart-note" hidden>/, "hidden until the page needs it");
  assert.doesNotMatch(note, /delet|retain|retention|saved|stored|AI service|provider/i, "no retention or provider claims in the draft copy");
});

// PR #74 Phase 1 (#483): a replacement interview can reuse the same round number and the same question IDs, because IDs are
// interview-local. Earlier answers on this page may be used only when the saved draft is the same interview.
const ALTERED_Q3 = Object.assign({}, Q3, { question: "Which billing system did you use at the clinic?" });
const ALTERED_Q4 = Object.assign({}, Q4, { question: "How many chairs did you clean each day?" });
const REPLACEMENT_ROLES = [{ title: "Machine technician", company: "Example Plant", bullets: [] }];

// This page at round two: round one is answered and held, and the round-two batch is [Q3, Q4].
async function reachRoundTwo(page) {
  await uploadResume(page, [Q1, Q2]);
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3, Q4] }));
  await page.click("resume-questions-submit-btn");
}

test("same round and IDs, altered questions (replacement in another tab): restart, earlier answers forgotten, and they do not come back", async () => {
  const page = openPage();
  await reachRoundTwo(page);
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [ALTERED_Q3, ALTERED_Q4] })));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, false, "restart is required");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, true, "Continue is not offered");
  assert.deepStrictEqual(page.snapshot("resumeState.history"), [], "the earlier answers are forgotten");

  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3, Q4] })));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, false, "forgotten answers cannot come back for the original batch");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, true);
  assert.strictEqual(page.discoverCalls().length, 1, "nothing was sent again");
});

test("same round and IDs, other roles (the machine-technician case): restart, and no question or answer from the old page is shown", async () => {
  const page = openPage();
  await reachRoundTwo(page);
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3, Q4], roles: REPLACEMENT_ROLES })));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, false, "restart is required");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, true, "Continue is not offered");
  assert.strictEqual(page.getEl("resume-questions-state").hidden, true, "the questions do not reopen");
  assert.deepStrictEqual(page.snapshot("resumeState.history"), []);
  assert.strictEqual(page.discoverCalls().length, 1, "nothing was sent again");
});

test("same round and IDs and questions, other categories: restart", async () => {
  const page = openPage();
  await reachRoundTwo(page);
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3, Q4], categories: ["education"] })));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, false, "restart is required");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, true, "Continue is not offered");
});

test("a replacement at round one: Continue starts from its own questions, and only the replacement's answers are sent", async () => {
  const page = openPage();
  await reachRoundTwo(page);
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 1, pending_questions: [Q1], roles: REPLACEMENT_ROLES })));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, true, "round one needs no earlier answers");
  assert.deepStrictEqual(page.snapshot("resumeState.history"), [], "the old page's answers are forgotten before Continue");
  await page.click("resume-draft-continue-btn");

  answer(page, { q1: "Fresh answer" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "confirm", discovered_facts: [] }));
  await page.click("resume-questions-submit-btn");
  const sent = page.discoverCalls()[1].body.history;
  assert.strictEqual(sent.length, 1, "only the replacement's own answer is sent");
  assert.strictEqual(sent[0].id, "q1");
  assert.strictEqual(sent[0].answer, "Fresh answer");
});

test("a page that never held answers for this draft still shows restart at round two (reload path, unchanged)", async () => {
  const page = openPage();
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3, Q4] })));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, false);
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, true);
});

test("the server holds no draft any more (deleted in another tab): earlier answers are forgotten, so a later draft at round two needs restart", async () => {
  const page = openPage();
  await reachRoundTwo(page);
  page.on("GET /api/career/resume-draft", () => json(200, null));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-upload-state").hidden, false, "no draft: the upload step shows");
  assert.deepStrictEqual(page.snapshot("resumeState.history"), [], "the answers for the deleted interview are forgotten");

  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3, Q4] })));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, false, "a later round-two draft cannot reuse them");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, true);
  assert.strictEqual(page.discoverCalls().length, 1, "nothing was sent again");
});
