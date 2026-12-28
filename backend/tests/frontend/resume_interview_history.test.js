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

// ---- browser-like elements for the question cards ----------------------------------------------------------------------------------
// The page builds each card with createElement and appendChild, or with innerHTML, and reads the answer back with card.querySelector.
// So an element keeps its children in order, innerHTML replaces them with the markup the page writes, and a query searches its subtree.
const NO_HOOKS = {};
const VOID_TAGS = ["input", "br", "img", "hr"];
const SIMPLE_SELECTOR = /^([a-zA-Z][\w-]*)?((?:\[[^\]]+\]|\.[\w-]+|:checked)*)$/;
const descendants = (node) => (node.children || []).flatMap((c) => [c, ...descendants(c)]);
function attrValue(node, name) {
  if (name.startsWith("data-")) return node.dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())];
  return name in node.attrs ? node.attrs[name] : undefined;
}
// Only the selectors the page's cards use: a tag, [attr="value"] or [attr], .class and :checked. Anything else fails loudly.
function matchesSimple(node, selector) {
  const m = SIMPLE_SELECTOR.exec(selector);
  if (!m) throw new Error("stub: unsupported selector " + selector);
  if (m[1] && String(node.tagName).toLowerCase() !== m[1].toLowerCase()) return false;
  const parts = m[2].match(/\[[^\]]+\]|\.[\w-]+|:checked/g) || [];
  return parts.every((part) => {
    if (part === ":checked") return node.checked === true;
    if (part[0] === ".") return String(node.className).split(/\s+/).includes(part.slice(1));
    const [, name, , raw] = /^\[([\w-]+)(=(.*))?\]$/.exec(part);
    return raw === undefined ? attrValue(node, name) !== undefined : attrValue(node, name) === raw.replace(/^["']|["']$/g, "");
  });
}
function parseAttributes(text) {
  const attrs = Object.create(null);
  const re = /([a-zA-Z_:][-\w:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(text)) !== null) attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return attrs;
}
// Reads innerHTML markup into child elements (tags, attributes, nesting). Text is not needed by the stub.
function parseMarkup(markup, makeChild) {
  const roots = [];
  const open = [];
  const tagRe = /<(\/?)([a-zA-Z][\w-]*)([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(markup)) !== null) {
    const [, closing, name, rest] = m;
    const tag = name.toLowerCase();
    if (closing) {
      const at = open.map((n) => n.tagName).lastIndexOf(tag);
      if (at >= 0) open.length = at;
      continue;
    }
    const el = makeChild(tag);
    el.attrs = parseAttributes(rest.replace(/\/\s*$/, ""));
    if ("class" in el.attrs) el.className = el.attrs.class;
    if ("value" in el.attrs) el.value = el.attrs.value;
    el.checked = "checked" in el.attrs;
    if (open.length) open[open.length - 1].appendChild(el); else roots.push(el);
    if (!(/\/\s*$/.test(rest) || VOID_TAGS.includes(tag))) open.push(el);
  }
  return roots;
}
// Gives an element the tree behavior the page relies on: children kept in order, innerHTML, and subtree queries.
function attachTree(node, hooks) {
  let markup = "";
  node.tagName = String(node.tagName || "").toLowerCase();
  node.attrs = Object.create(null);
  node.parent = null;
  node.checked = false;
  node.children = node.children || [];
  const place = (child) => {
    if (child && child.parent && Array.isArray(child.parent.children)) child.parent.removeChild(child);
    if (child && typeof child === "object") child.parent = node;
    return child;
  };
  Object.assign(node, {
    appendChild(child) { node.children.push(place(child)); return child; },
    append(...items) { items.forEach((c) => node.appendChild(c)); },
    replaceChildren(...items) { node.children.forEach((c) => { if (c) c.parent = null; }); node.children.length = 0; items.forEach((c) => node.appendChild(c)); },
    removeChild(child) { const at = node.children.indexOf(child); if (at >= 0) node.children.splice(at, 1); if (child) child.parent = null; return child; },
    remove() { if (node.parent) node.parent.removeChild(node); },
    querySelectorAll(selector) { if (hooks.onCardRead) hooks.onCardRead(node); return descendants(node).filter((c) => matchesSimple(c, selector)); },
    querySelector(selector) { return node.querySelectorAll(selector)[0] || null; },
  });
  Object.defineProperty(node, "innerHTML", {
    configurable: true,
    enumerable: true,
    get: () => markup,
    set: (html) => {
      markup = String(html);
      node.replaceChildren(...parseMarkup(markup, (tag) => attachTree(plainNode(tag), hooks)));
    },
  });
  return node;
}
const plainNode = (tag) => ({
  id: "", tagName: tag, className: "", value: "", textContent: "", hidden: false, disabled: false, dataset: {}, style: {}, children: [],
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  addEventListener() {}, focus() {}, setAttribute() {}, getAttribute() { return null; },
});

// Minimal element: records listeners, text and visibility. Enough for the code paths these tests reach.
function makeEl(id, tag = "", hooks = NO_HOOKS) {
  return attachTree({
    id,
    hidden: false,
    disabled: false,
    value: "",
    textContent: "",
    className: "",
    dataset: {},
    children: [],
    files: [],
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    setAttribute() {},
    getAttribute() { return null; },
    removeAttribute() {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    focus() {},
    reset() {},
    closest() { return null; },
    style: {},
    tagName: tag,
  }, hooks);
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
    skillBoxes: [],  // the skill checkboxes on the page, as { checked, dataset: { skill } }
  };
  const sandbox = { setTimeout: () => 1, clearTimeout: () => {} };
  sandbox.window = sandbox;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.setInterval = setInterval;
  sandbox.clearInterval = clearInterval;
  sandbox.addEventListener = () => {};
  sandbox.matchMedia = () => ({ matches: false });
  // The typed answers, read through each question's card when the page reads it: a textarea holds the answer for its question (by its
  // data-qid), and a yes or no card checks the radio for its question (by its position in the round, as the page draws it).
  const hooks = {
    onCardRead(root) {
      if (root.className !== "question-card") return;
      const inCard = descendants(root);
      const box = inCard.find((c) => matchesSimple(c, "textarea"));
      if (box) box.value = page.answers[box.dataset.qid] !== undefined ? page.answers[box.dataset.qid] : "";
      const radios = inCard.filter((c) => matchesSimple(c, 'input[type="radio"]'));
      const at = page.getEl("resume-questions-list").children.indexOf(root);
      const question = at >= 0 ? page.run("currentResumeQuestions")[at] : undefined;
      if (!radios.length || !question || page.radios[question.id] === undefined) return; // nothing typed: the group keeps its default (skip)
      const want = page.radios[question.id];
      if (!radios.some((r) => r.value === want)) throw new Error("stub: no radio in this card has the value " + want);
      radios.forEach((r) => { r.checked = r.value === want; });
    },
  };
  sandbox.document = {
    documentElement: { lang: "en" },
    getElementById(id) {
      if (!page.elements[id]) page.elements[id] = makeEl(id, "", hooks);
      return page.elements[id];
    },
    createElement(tag) { return makeEl("", tag, hooks); },
    querySelector() { return null; },
    querySelectorAll(sel) { return sel === "#resume-skills-list input[type=checkbox]" ? page.skillBoxes : []; },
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
  require("./operation_keys_support").load(sandbox);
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
    if (!page.elements[id]) page.elements[id] = makeEl(id, "", hooks);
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
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3, Q4], state_token: "tok-round-2" }));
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
  gate.resolve(json(200, { stage: "questions", questions: [Q3, Q4], state_token: "tok-round-2" }));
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
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3, Q4], state_token: "tok-round-2" }));
  await page.click("resume-questions-submit-btn");

  // The member leaves for the upload area and comes back. The server draft is round 2 with the same questions and the same token.
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3, Q4], state_token: "tok-round-2" })));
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
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3, Q4], state_token: "tok-round-2" }));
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
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3, Q4], state_token: "tok-round-2" }));
  await page.click("resume-questions-submit-btn");

  answer(page, { q3: "yes", q4: "Weekly visit counts" });
  const gate = deferred();
  page.on("POST /api/career/resume-discover", () => gate.promise);
  const pending = page.click("resume-questions-submit-btn");
  // The member leaves; the server still holds round 2 (its update never happened), with the token that round issued.
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3, Q4], state_token: "tok-round-2" })));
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
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3, Q4], state_token: "tok-round-2" }));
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

// Overlapping draft reads (#485, Codex P2 on PR #74). checkForResumeDraft() can be in flight twice, and the replies can come
// back in either order. Only the newest read may change the page. An older success or error must not replace the saved
// draft, drop the answers this page holds, or bring the upload step back.

// Each draft read takes the next step in turn: a promise the test resolves later, or a ready response.
function draftReadSteps(page, ...steps) {
  let next = 0;
  page.on("GET /api/career/resume-draft", () => steps[Math.min(next++, steps.length - 1)]);
}

// Round 2 on the page, with the round 1 answers held and round 2's questions waiting.
async function holdRoundTwo(page) {
  await uploadResume(page, [Q1, Q2]);
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3, Q4], state_token: "tok-round-2" }));
  await page.click("resume-questions-submit-btn");
}

// The server issues a state token with every successful round, and a re-read returns the same token (#526).
const ROUND_TWO = () => draftPayload({ round_number: 2, pending_questions: [Q3, Q4], state_token: "tok-round-2" });

test("overlapping reads: an older read that returns after a newer round advanced cannot drop that round's answers", async () => {
  const page = openPage();
  await holdRoundTwo(page);
  const older = deferred();
  draftReadSteps(page, older.promise, json(200, ROUND_TWO()));

  const olderRead = page.run("checkForResumeDraft()");
  await page.run("checkForResumeDraft()");  // the newer read applies at once
  await page.click("resume-draft-continue-btn");
  answer(page, { q3: "yes", q4: "Weekly visit counts" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q5] }));
  await page.click("resume-questions-submit-btn");
  assert.strictEqual(page.snapshot("resumeState.roundNumber"), 3, "the newer read let the member advance to round 3");

  older.resolve(json(200, ROUND_TWO()));  // the older read finally returns, describing round 2
  await olderRead;
  assert.deepStrictEqual(idsOf(page.snapshot("resumeState.history")), ["q1", "q2", "q3", "q4"], "all four answers survive the stale reply");
  assert.strictEqual(page.getEl("resume-draft-prompt").hidden, true, "no prompt is laid over the round 3 questions");
  assert.strictEqual(page.getEl("resume-questions-state").hidden, false, "the member stays on round 3");
  assert.deepStrictEqual(idsOf(page.snapshot("currentResumeQuestions")), ["q5"]);
  assert.strictEqual(page.getEl("resume-upload-state").hidden, true, "the upload step does not come back");
});

test("overlapping reads: an older success that arrives first is not applied, and the newest reply then is", async () => {
  const page = openPage();
  await holdRoundTwo(page);
  const older = deferred();
  const newer = deferred();
  draftReadSteps(page, older.promise, newer.promise);

  const olderRead = page.run("checkForResumeDraft()");
  const newerRead = page.run("checkForResumeDraft()");
  older.resolve(json(200, draftPayload({ round_number: 1, pending_questions: [Q1, Q2] })));  // an earlier state of the interview
  await olderRead;
  assert.strictEqual(page.getEl("resume-draft-prompt").hidden, true, "the older reply shows no prompt");
  assert.strictEqual(page.snapshot("currentDraft"), null, "the older reply does not replace the current draft");
  assert.deepStrictEqual(idsOf(page.snapshot("resumeState.history")), ["q1", "q2"], "the held answers are kept");

  newer.resolve(json(200, ROUND_TWO()));
  await newerRead;
  assert.strictEqual(page.getEl("resume-draft-prompt").hidden, false, "the newest reply applies");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, false, "Continue is offered: the held answers match round 2");
  assert.deepStrictEqual(idsOf(page.snapshot("resumeState.history")), ["q1", "q2"]);
});

test("overlapping reads: an older read that fails after a newer one applied does not bring back the upload step", async () => {
  const page = openPage();
  await holdRoundTwo(page);
  const older = deferred();
  draftReadSteps(page, older.promise, json(200, ROUND_TWO()));

  const olderRead = page.run("checkForResumeDraft()");
  await page.run("checkForResumeDraft()");
  older.resolve(json(500, { detail: "Unavailable" }));
  await olderRead;
  assert.strictEqual(page.getEl("resume-upload-state").hidden, true, "the upload step stays hidden");
  assert.strictEqual(page.getEl("resume-draft-prompt").hidden, false, "the newest read's prompt stands");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, false, "Continue is still offered");
  assert.deepStrictEqual(idsOf(page.snapshot("resumeState.history")), ["q1", "q2"], "the held answers are kept");
});

test("overlapping reads: an older read that finds no draft cannot erase the answers the page holds", async () => {
  const page = openPage();
  await holdRoundTwo(page);
  const older = deferred();
  draftReadSteps(page, older.promise, json(200, ROUND_TWO()));

  const olderRead = page.run("checkForResumeDraft()");
  await page.run("checkForResumeDraft()");
  older.resolve(json(200, null));
  await olderRead;
  assert.deepStrictEqual(idsOf(page.snapshot("resumeState.history")), ["q1", "q2"], "the held answers are kept");
  assert.strictEqual(page.getEl("resume-upload-state").hidden, true, "the upload step stays hidden");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, false, "Continue still matches the held round");
});

test("ordinary retry: a failed draft read is retried, and the retry applies with the answers still held", async () => {
  const page = openPage();
  await holdRoundTwo(page);
  draftReadSteps(page, json(500, { detail: "Unavailable" }), json(200, ROUND_TWO()));

  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-upload-state").hidden, false, "a failed read falls back to the upload step, as before");
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.calls.filter((c) => c.method === "GET").length, 2, "the member retried the read once");
  assert.strictEqual(page.getEl("resume-upload-state").hidden, true, "the retry's reply takes over");
  assert.strictEqual(page.getEl("resume-draft-prompt").hidden, false);
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, false);
  assert.deepStrictEqual(idsOf(page.snapshot("resumeState.history")), ["q1", "q2"], "the held answers were not lost to the failed read");
});

test("explicit restart: a read still in flight when Start over completes cannot bring the deleted draft back", async () => {
  const page = openPage();
  const saved = draftPayload({ round_number: 1, pending_questions: [Q1, Q2] });
  page.on("GET /api/career/resume-draft", () => json(200, saved));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-prompt").hidden, false, "the saved draft is offered");

  const deleteGate = deferred();
  page.on("DELETE /api/career/resume-draft", () => deleteGate.promise);
  const restart = page.click("resume-draft-discard-btn");
  // While Start over is still waiting on the server, the member opens the resume area again. That read starts first.
  const reread = deferred();
  draftReadSteps(page, reread.promise);
  const rereadPending = page.run("checkForResumeDraft()");
  deleteGate.resolve(json(200, { discarded: true }));
  await restart;
  reread.resolve(json(200, saved));  // the server had not deleted the draft yet when this read was made
  await rereadPending;

  assert.strictEqual(page.getEl("resume-draft-prompt").hidden, true, "the deleted draft is not offered again");
  assert.strictEqual(page.snapshot("currentDraft"), null, "the deleted draft is not kept as the current draft");
  await page.click("resume-draft-continue-btn");  // hidden in the UI; if reached, it has no draft to load
  assert.strictEqual(page.getEl("resume-questions-state").hidden, true, "Continue cannot reload the deleted draft");
  assert.strictEqual(page.getEl("resume-upload-state").hidden, false, "the member is at the upload step");
  assert.strictEqual(page.calls.filter((c) => c.method === "DELETE").length, 1, "one explicit delete");
});

test("account change: a read left over from the previous account cannot touch the next account's page", async () => {
  // Sign-out and session loss reload the page, so the next account always starts on a new page with no interview in memory.
  const previous = openPage({ account: "member-a" });
  const gate = deferred();
  draftReadSteps(previous, gate.promise);
  const previousRead = previous.run("checkForResumeDraft()");

  const next = openPage({ account: "member-b" });
  next.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3] })));
  await next.run("checkForResumeDraft()");

  gate.resolve(json(200, draftPayload({ round_number: 1, pending_questions: [Q1, Q2] })));  // account A's own draft, returning late
  await previousRead;
  assert.strictEqual(next.snapshot("resumeState.history").length, 0, "account B holds no answers from account A");
  assert.strictEqual(next.snapshot("currentDraft").round_number, 2, "account B keeps only its own saved draft");
  assert.strictEqual(next.getEl("resume-draft-restart-note").hidden, false, "account B is restart-only, as before");
  assert.strictEqual(next.getEl("resume-draft-continue-btn").hidden, true);
});

// -- State token (PR #74, S4 and S7b). The page sends back the token of the interview it is showing; the server refuses a
// round whose token no longer matches the saved interview, with code interview_changed, and changes nothing. ------------

const CHANGED_MESSAGE = "This interview was changed in another tab or on another device, so your answers were not sent. Copy anything you want to keep before you check for the latest interview.";
const changedResponse = () => json(409, { detail: CHANGED_MESSAGE, code: "interview_changed" });

function startWithToken(questions, token) {
  return json(200, {
    analysis_summary: "Synthetic summary",
    roles: [{ title: "Front desk lead", company: "Example Clinic", bullets: [] }],
    education: [],
    certifications: [],
    categories: ["roles", "skills"],
    skills: [],
    questions,
    state_token: token,
  });
}

async function uploadWithToken(page, questions, token) {
  page.on("POST /api/career/resume-start", () => startWithToken(questions, token));
  page.getEl("resume-file").files = [{ name: "synthetic-resume.txt" }];
  await page.getEl("resume-upload-form").listeners.submit[0]({ preventDefault() {} });
}

test("the page sends the token from start, and each successful round replaces it", async () => {
  const page = openPage();
  await uploadWithToken(page, [Q1, Q2], "tok-start");
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3, Q4], state_token: "tok-round-2" }));
  await page.click("resume-questions-submit-btn");

  answer(page, { q3: "yes", q4: "Weekly visit counts" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "confirm", discovered_facts: [], state_token: "tok-confirm" }));
  await page.click("resume-questions-submit-btn");

  assert.deepStrictEqual(page.discoverCalls().map((c) => c.body.state_token), ["tok-start", "tok-round-2"]);
  assert.strictEqual(page.snapshot("resumeStateToken"), "tok-confirm", "the page now holds the token of the latest saved state");
});

test("a refused round shows a plain message, forgets the held answers, and offers the re-check; nothing is sent again", async () => {
  const page = openPage();
  await uploadWithToken(page, [Q1, Q2], "tok-start");
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  page.on("POST /api/career/resume-discover", () => changedResponse());
  await page.click("resume-questions-submit-btn");

  const error = page.getEl("resume-questions-error");
  assert.strictEqual(error.hidden, false, "the message is shown");
  assert.strictEqual(error.textContent, CHANGED_MESSAGE);
  assert.strictEqual(page.getEl("resume-questions-recheck-btn").hidden, false, "the re-check button is offered");
  assert.strictEqual(page.getEl("resume-questions-state").hidden, false, "the questions stay on screen so the member can copy their text");
  assert.strictEqual(page.answers.q1, "Ran the front desk", "the typed text is still in the box");
  assert.strictEqual(page.snapshot("resumeStateToken"), null, "the stale token is forgotten");
  assert.deepStrictEqual(page.snapshot("resumeState.history"), [], "held answers are dropped, never sent with another interview");
  assert.strictEqual(page.snapshot("resumeHeldSnapshot"), null);
  assert.strictEqual(page.discoverCalls().length, 1, "nothing is sent again automatically");
  assert.doesNotMatch(error.textContent, /interview_changed|state_token|409|api|detail/i, "no internal words reach the member");
});

test("the re-check reads the saved interview, and the next round carries only that interview's token and answers", async () => {
  const page = openPage();
  await uploadWithToken(page, [Q1, Q2], "tok-start");
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  page.on("POST /api/career/resume-discover", () => changedResponse());
  await page.click("resume-questions-submit-btn");

  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 1, pending_questions: [Q3], state_token: "tok-replacement" })));
  await page.click("resume-questions-recheck-btn");
  assert.strictEqual(page.getEl("resume-questions-recheck-btn").hidden, true, "the re-check button goes away once used");
  assert.strictEqual(page.getEl("resume-draft-prompt").hidden, false, "the member is shown the saved interview");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, false, "round 1 can continue");

  page.answers = {};  // the replacement's question boxes are drawn fresh, so no earlier text is carried into them
  await page.click("resume-draft-continue-btn");
  answer(page, { q3: "yes" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q4], state_token: "tok-after" }));
  await page.click("resume-questions-submit-btn");

  const last = page.discoverCalls()[1];
  assert.strictEqual(last.body.state_token, "tok-replacement", "the round carries the token of the saved interview it continues");
  assert.deepStrictEqual(idsOf(last.body.history), ["q3"], "only the replacement's answer is sent");
});

test("a round in flight when the saved interview changed is refused, and the page applies nothing from it", async () => {
  const page = openPage();
  await uploadWithToken(page, [Q1, Q2], "tok-start");
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  const gate = deferred();
  page.on("POST /api/career/resume-discover", () => gate.promise);

  const pending = page.click("resume-questions-submit-btn");
  gate.resolve(changedResponse());  // the other tab's replacement landed while this round was analysed
  await pending;

  assert.strictEqual(page.getEl("resume-questions-error").textContent, CHANGED_MESSAGE);
  assert.strictEqual(page.snapshot("resumeState.roundNumber"), 1, "the round did not advance");
  assert.deepStrictEqual(page.snapshot("resumeState.history"), [], "no answers were committed");
  assert.deepStrictEqual(page.snapshot("currentResumeQuestions").map((q) => q.id), ["q1", "q2"], "the page did not swap in another batch");
  assert.strictEqual(page.snapshot("resumeSubmitInFlight"), false, "the in-flight flag is released");
});

test("after Start over the page sends only the new interview's token", async () => {
  const page = openPage();
  await uploadWithToken(page, [Q1, Q2], "tok-old");
  await uploadWithToken(page, [Q1, Q2], "tok-new");
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3], state_token: "tok-next" }));
  await page.click("resume-questions-submit-btn");

  assert.deepStrictEqual(page.discoverCalls().map((c) => c.body.state_token), ["tok-new"]);
});

test("the recovery control is in the markup, hidden until needed, named in plain words; the error is announced", () => {
  const html = fs.readFileSync(path.join(ROOT, "frontend", "career", "login.html"), "utf8");
  const button = /<button[^>]*id="resume-questions-recheck-btn"[^>]*>([^<]*)<\/button>/.exec(html);
  assert.ok(button, "the re-check button exists");
  assert.match(button[0], /\shidden[\s>]/, "it starts hidden");
  assert.strictEqual(button[1].trim(), "Check for the latest interview");
  assert.match(html, /<div id="resume-questions-error" class="error" role="alert" hidden><\/div>/, "the message is announced to screen readers");
});

test("the page's fallback message is the same text the server sends", () => {
  const server = fs.readFileSync(path.join(ROOT, "backend", "career", "draft_state.py"), "utf8");
  const block = /INTERVIEW_CHANGED_MESSAGE = \(([\s\S]*?)\)\n/.exec(server);
  assert.ok(block, "the server message is defined");
  const serverText = [...block[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]).join("");
  assert.strictEqual(serverText, CHANGED_MESSAGE, "the test's copy matches the server");
  const fallback = /const INTERVIEW_CHANGED_FALLBACK = "([^"]*)";/.exec(RESUME_SOURCE);
  assert.ok(fallback, "the page defines a fallback");
  assert.strictEqual(fallback[1], CHANGED_MESSAGE, "the page's fallback matches the server message");
});

// -- Final save on /resume-save (PR #74, S4 and S7b): the page sends its token; a refused save changes nothing ----------

// Reaches the review step through two ordinary rounds and the confirmation, as a member would.
async function reachSaveReview(page, confirmToken) {
  // The save panel starts hidden in the markup (login.html); the harness's elements start visible, so set it here.
  page.getEl("resume-save-summary").hidden = true;
  page.getEl("resume-save-error").hidden = true;
  page.getEl("resume-save-recheck-btn").hidden = true;
  await uploadWithToken(page, [Q1, Q2], "tok-start");
  answer(page, { q1: "Ran the front desk", q2: "Trained two volunteers" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "questions", questions: [Q3, Q4], state_token: "tok-round-2" }));
  await page.click("resume-questions-submit-btn");
  answer(page, { q3: "yes", q4: "Weekly visit counts" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "confirm", discovered_facts: [], state_token: confirmToken }));
  await page.click("resume-questions-submit-btn");
}

const saveCalls = (page) => page.calls.filter((c) => c.url === "/api/career/resume-save");
const savedOk = () => json(200, { experiences: [], education: [], certifications: [], created_count: 1, updated_count: 0 });

test("the final save sends the token of the latest saved state, and a saved interview leaves no token on the page", async () => {
  const page = openPage();
  await reachSaveReview(page, "tok-confirm");
  page.on("POST /api/career/resume-save", savedOk);

  await page.click("resume-save-btn");

  assert.deepStrictEqual(saveCalls(page).map((c) => c.body.state_token), ["tok-confirm"], "the save carries the confirmed round's token");
  assert.strictEqual(page.getEl("resume-save-summary").hidden, false, "the success message shows");
  assert.strictEqual(page.snapshot("resumeStateToken"), null, "nothing on the page can be saved again with a token");
});

test("a save refused because the interview changed saves nothing, keeps the roles on screen, offers the re-check, and is not sent again", async () => {
  const page = openPage();
  await reachSaveReview(page, "tok-confirm");
  page.on("POST /api/career/resume-save", () => changedResponse());

  await page.click("resume-save-btn");

  const error = page.getEl("resume-save-error");
  assert.strictEqual(error.hidden, false, "the message is shown");
  assert.strictEqual(error.textContent, CHANGED_MESSAGE);
  assert.strictEqual(page.getEl("resume-save-recheck-btn").hidden, false, "the re-check is offered");
  assert.strictEqual(page.getEl("resume-save-btn").disabled, false, "the save button is usable again, but nothing is sent by itself");
  assert.strictEqual(page.getEl("resume-save-summary-text").textContent, "", "no success message is written");
  assert.strictEqual(page.snapshot("resumeState.roles").length, 1, "the roles stay on the page so the member can copy them");
  assert.strictEqual(page.snapshot("resumeStateToken"), null, "the stale token is forgotten");
  assert.strictEqual(saveCalls(page).length, 1, "nothing is sent again automatically");
  assert.doesNotMatch(error.textContent, /interview_changed|state_token|409|api|detail/i, "no internal words reach the member");
});

test("after a refused save, the re-check reads the saved interview and the next save carries only that interview's token", async () => {
  const page = openPage();
  await reachSaveReview(page, "tok-confirm");
  page.on("POST /api/career/resume-save", () => changedResponse());
  await page.click("resume-save-btn");

  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 1, pending_questions: [], discovered_facts: [], state_token: "tok-replacement" })));
  await page.click("resume-save-recheck-btn");
  assert.strictEqual(page.getEl("resume-save-recheck-btn").hidden, true, "the re-check button goes away once used");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, false, "the saved interview is offered");

  await page.click("resume-draft-continue-btn");  // opens the review of the saved interview
  page.on("POST /api/career/resume-save", savedOk);
  await page.click("resume-save-btn");

  assert.deepStrictEqual(saveCalls(page).map((c) => c.body.state_token), ["tok-confirm", "tok-replacement"]);
  assert.strictEqual(page.getEl("resume-save-summary").hidden, false, "the member's second save goes through with the saved token");
});

test("a discarded or already saved interview at save shows its own plain message, without the re-check", async () => {
  const page = openPage();
  await reachSaveReview(page, "tok-confirm");
  const gone = "This interview was discarded or already saved, so it is no longer available. Start again from your resume.";
  page.on("POST /api/career/resume-save", () => json(409, { detail: gone }));

  await page.click("resume-save-btn");

  assert.strictEqual(page.getEl("resume-save-error").textContent, gone);
  assert.strictEqual(page.getEl("resume-save-recheck-btn").hidden, true, "there is nothing to re-check: the interview is gone");
});

test("other save failures keep their own message and do not offer the re-check or forget the token", async () => {
  const page = openPage();
  await reachSaveReview(page, "tok-confirm");
  page.on("POST /api/career/resume-save", () => json(500, { detail: "Something went wrong on our side." }));

  await page.click("resume-save-btn");

  assert.strictEqual(page.getEl("resume-save-error").textContent, "Something went wrong on our side.");
  assert.strictEqual(page.getEl("resume-save-recheck-btn").hidden, true);
  assert.strictEqual(page.snapshot("resumeStateToken"), "tok-confirm", "a failure that is not a refusal keeps the token");
});

test("the save recovery control is in the markup, hidden until needed, named in plain words; the save error is announced", () => {
  const html = fs.readFileSync(path.join(ROOT, "frontend", "career", "login.html"), "utf8");
  const button = /<button[^>]*id="resume-save-recheck-btn"[^>]*>([^<]*)<\/button>/.exec(html);
  assert.ok(button, "the save re-check button exists");
  assert.match(button[0], /\shidden[\s>]/, "it starts hidden");
  assert.strictEqual(button[1].trim(), "Check for the latest interview");
  assert.match(html, /<div id="resume-save-error" class="error" role="alert" hidden><\/div>/, "the save error is announced to screen readers");
});

// -- Late final-save replies (PR #74, #493): a reply that returns after the page has moved on changes nothing ---------

const replacementDraft = () => draftPayload({
  roles: [{ title: "Machine technician", company: "Example Repair Co", bullets: [] }],
  pending_questions: [],
  round_number: 1,
  state_token: "tok-replacement",
});

const skillNames = (page) => page.calls.filter((c) => c.url === "/api/career/skills").map((c) => c.body.name);

// Re-opens Resume entry and continues a replacement interview, as when the member starts one in another tab.
async function continueReplacement(page) {
  page.on("GET /api/career/resume-draft", () => json(200, replacementDraft()));
  await page.run("checkForResumeDraft()");
  await page.click("resume-draft-continue-btn");
}

// Waits until a request has been sent, so a test can act while that request is still pending.
async function until(condition) {
  for (let i = 0; i < 100 && !condition(); i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(condition(), "the expected request was sent");
}

// The replacement interview is still what the page shows, and the old save left no trace on it.
function expectReplacementOnPage(page) {
  assert.strictEqual(page.snapshot("resumeStateToken"), "tok-replacement", "the replacement's token is still the page's token");
  assert.strictEqual(page.snapshot("resumeState.roles")[0].title, "Machine technician", "the replacement's roles are still on the page");
  assert.strictEqual(page.getEl("resume-review-state").hidden, false, "the replacement's review is still showing");
  assert.strictEqual(page.getEl("resume-save-summary").hidden, true, "the old save's success is not shown");
  assert.strictEqual(page.getEl("resume-save-summary-text").textContent, "", "no success text is written");
  assert.strictEqual(page.getEl("resume-save-error").hidden, true, "the old save's refusal or failure is not shown");
  assert.strictEqual(page.getEl("resume-save-recheck-btn").hidden, true, "no re-check is offered for the old save");
  assert.strictEqual(page.getEl("resume-save-btn").disabled, false, "the page's Save button is usable");
}

test("a late save success after the member continues a replacement interview leaves its token, roles and screen alone", async () => {
  const page = openPage();
  await reachSaveReview(page, "tok-confirm");
  const gate = deferred();
  page.on("POST /api/career/resume-save", () => gate.promise);
  const saving = page.click("resume-save-btn");

  await continueReplacement(page);
  gate.resolve(savedOk());
  await saving;

  expectReplacementOnPage(page);
  assert.strictEqual(saveCalls(page).length, 1, "the save was sent once and is not sent again");
});

test("a late refusal after the member continues a replacement interview shows nothing; the replacement's own save still works", async () => {
  const page = openPage();
  await reachSaveReview(page, "tok-confirm");
  const gate = deferred();
  page.on("POST /api/career/resume-save", () => gate.promise);
  const saving = page.click("resume-save-btn");

  await continueReplacement(page);
  gate.resolve(changedResponse());
  await saving;

  expectReplacementOnPage(page);
  assert.strictEqual(saveCalls(page).length, 1, "the refused save is not sent again");

  page.on("POST /api/career/resume-save", savedOk);
  await page.click("resume-save-btn");
  assert.deepStrictEqual(saveCalls(page).map((c) => c.body.state_token), ["tok-confirm", "tok-replacement"], "the replacement saves with its own token");
  assert.strictEqual(page.getEl("resume-save-summary").hidden, false, "the replacement's own success is shown");
});

test("a late save failure after the member continues a replacement interview is not shown on the replacement", async () => {
  const page = openPage();
  await reachSaveReview(page, "tok-confirm");
  const gate = deferred();
  page.on("POST /api/career/resume-save", () => gate.promise);
  const saving = page.click("resume-save-btn");

  await continueReplacement(page);
  gate.resolve(json(500, { detail: "Something went wrong on our side." }));
  await saving;

  expectReplacementOnPage(page);
});

test("a late save success adds only the skills ticked when Save was pressed, never the replacement's skills", async () => {
  const page = openPage();
  await reachSaveReview(page, "tok-confirm");
  page.skillBoxes = [{ checked: true, dataset: { skill: "Scheduling software" } }, { checked: false, dataset: { skill: "Payments" } }];
  const gate = deferred();
  page.on("POST /api/career/resume-save", () => gate.promise);
  page.on("POST /api/career/skills", () => json(201, { id: "skill-1" }));
  const saving = page.click("resume-save-btn");

  await continueReplacement(page);
  page.skillBoxes = [{ checked: true, dataset: { skill: "Machine repair" } }];  // the replacement's own skill list
  gate.resolve(savedOk());
  await saving;

  assert.deepStrictEqual(skillNames(page), ["Scheduling software"], "only the skill ticked at the press is added");
  expectReplacementOnPage(page);
});

test("the member re-opens the interview while a ticked skill is being saved: the replacement stays, and no summary is shown", async () => {
  const page = openPage();
  await reachSaveReview(page, "tok-confirm");
  page.skillBoxes = [{ checked: true, dataset: { skill: "Scheduling software" } }];
  const skillGate = deferred();
  page.on("POST /api/career/resume-save", savedOk);
  page.on("POST /api/career/skills", () => skillGate.promise);
  const saving = page.click("resume-save-btn");

  await until(() => skillNames(page).length === 1);
  await continueReplacement(page);
  skillGate.resolve(json(201, { id: "skill-1" }));
  await saving;

  expectReplacementOnPage(page);
  assert.deepStrictEqual(skillNames(page), ["Scheduling software"], "the ticked skill is sent once");
});

test("an ordinary save adds each ticked skill once, reports the count, and leaves no token on the page", async () => {
  const page = openPage();
  await reachSaveReview(page, "tok-confirm");
  page.skillBoxes = [{ checked: true, dataset: { skill: "Scheduling software" } }, { checked: false, dataset: { skill: "Payments" } }];
  page.on("POST /api/career/resume-save", savedOk);
  page.on("POST /api/career/skills", () => json(201, { id: "skill-1" }));

  await page.click("resume-save-btn");

  assert.deepStrictEqual(skillNames(page), ["Scheduling software"]);
  assert.strictEqual(page.getEl("resume-save-summary-text").textContent, "Saved to your Career Profile: 1 new, 1 skill added.");
  assert.strictEqual(page.snapshot("resumeStateToken"), null);
});

test("a repeated Save press while the save is pending sends it once", async () => {
  const page = openPage();
  await reachSaveReview(page, "tok-confirm");
  const gate = deferred();
  page.on("POST /api/career/resume-save", () => gate.promise);
  const saving = page.click("resume-save-btn");
  const repeated = page.click("resume-save-btn");  // the button is disabled while the save is pending
  gate.resolve(savedOk());
  await Promise.all([saving, repeated]);

  assert.strictEqual(saveCalls(page).length, 1, "one save is sent");
  assert.strictEqual(page.getEl("resume-save-summary").hidden, false, "the one save shows its success");
});

test("a late save success after Start over leaves the upload step showing, with no summary and no questions", async () => {
  const page = openPage();
  await reachSaveReview(page, "tok-confirm");
  const gate = deferred();
  page.on("POST /api/career/resume-save", () => gate.promise);
  page.on("DELETE /api/career/resume-draft", () => json(200, { discarded: true }));
  const saving = page.click("resume-save-btn");

  await page.click("resume-draft-discard-btn");  // Start over while the save is pending
  gate.resolve(savedOk());
  await saving;

  assert.strictEqual(page.getEl("resume-upload-state").hidden, false, "the member is still at the upload step");
  assert.strictEqual(page.getEl("resume-save-summary").hidden, true, "the old save's success is not shown");
  assert.deepStrictEqual(page.snapshot("currentResumeQuestions"), [], "no questions come back");
  assert.strictEqual(page.snapshot("resumeStateToken"), null, "no token is set");
  assert.strictEqual(page.getEl("resume-save-btn").disabled, false, "the page's Save button is usable");
  assert.strictEqual(saveCalls(page).length, 1, "the old save is not sent again");
});

test("after a save fails with a server error, the member can press Save again and the same token is sent", async () => {
  const page = openPage();
  await reachSaveReview(page, "tok-confirm");
  page.on("POST /api/career/resume-save", () => json(500, { detail: "Something went wrong on our side." }));
  await page.click("resume-save-btn");

  page.on("POST /api/career/resume-save", savedOk);
  await page.click("resume-save-btn");

  assert.deepStrictEqual(saveCalls(page).map((c) => c.body.state_token), ["tok-confirm", "tok-confirm"], "the retry carries the same token");
  assert.strictEqual(page.getEl("resume-save-summary").hidden, false, "the retry shows its success");
});

// Start over (#505): the discard names the interview the page shows, resets only on the server's confirmation, and a stale
// page is refused without deleting the newer interview.
test("Start over names the interview the page shows, and resets the page only after the server confirms", async () => {
  const page = openPage();
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ state_token: "tok-shown", pending_questions: [] })));
  page.on("DELETE /api/career/resume-draft", () => json(200, { discarded: true }));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-prompt").hidden, false, "the prompt is shown");

  await page.click("resume-draft-discard-btn");

  assert.deepStrictEqual(page.calls.filter((c) => c.method === "DELETE").map((c) => c.body), [{ state_token: "tok-shown" }]);
  assert.strictEqual(page.getEl("resume-draft-prompt").hidden, true);
  assert.strictEqual(page.getEl("resume-upload-state").hidden, false, "the member is back at the upload step after the server confirmed");
  assert.strictEqual(page.getEl("resume-draft-error").hidden, true);
});

test("a stale Start over is refused: nothing is discarded, the latest saved interview is shown, and the page says so", async () => {
  const page = openPage();
  let saved = draftPayload({ state_token: "tok-old", pending_questions: [], analysis_summary: "Older interview" });
  page.on("GET /api/career/resume-draft", () => json(200, saved));
  await page.run("checkForResumeDraft()");
  // Another tab or device saves a newer interview while this page still shows the older one.
  saved = draftPayload({ state_token: "tok-new", pending_questions: [], analysis_summary: "Newer interview" });
  page.on("DELETE /api/career/resume-draft", (body) => (body.state_token === "tok-old"
    ? json(409, { detail: "This interview was changed in another tab or on another device, so your answers were not sent.", code: "interview_changed" })
    : json(200, { discarded: true })));

  await page.click("resume-draft-discard-btn");

  assert.deepStrictEqual(page.calls.filter((c) => c.method === "DELETE").map((c) => c.body.state_token), ["tok-old"]);
  assert.strictEqual(page.snapshot("resumeStateToken"), "tok-new", "the page now holds the newer interview's token");
  assert.strictEqual(page.getEl("resume-draft-prompt").hidden, false, "the prompt stays, showing the latest saved interview");
  assert.strictEqual(page.getEl("resume-upload-state").hidden, true, "the member is not sent back to the upload step");
  assert.strictEqual(page.getEl("resume-draft-error").hidden, false);
  assert.match(page.getEl("resume-draft-error").textContent, /nothing was discarded/);
});

test("a failed Start over keeps the prompt and never resets the page", async () => {
  const page = openPage();
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ state_token: "tok-1", pending_questions: [] })));
  page.on("DELETE /api/career/resume-draft", () => json(500, { detail: "internal" }));
  await page.run("checkForResumeDraft()");

  await page.click("resume-draft-discard-btn");

  assert.strictEqual(page.getEl("resume-draft-prompt").hidden, false, "the server did not confirm the discard, so the prompt stays");
  assert.strictEqual(page.getEl("resume-upload-state").hidden, true);
  assert.strictEqual(page.getEl("resume-draft-error").textContent, "We couldn’t start over just now. Try again in a moment.");
});

// Held answers are bound to the server's state token as well as to the content (#526). Replacement tests above use different content;
// the cases below keep the content identical, so only the token can tell the two interviews apart.
test("an identical replacement in another tab (same content, new server token) is not the held interview: restart, answers dropped, Continue not offered", async () => {
  const page = openPage();
  await reachRoundTwo(page);
  // Another tab replaced the interview: the same roles, categories, round and question batch, with a new token from the server.
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3, Q4], state_token: "tok-replacement" })));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, false, "restart is required");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, true, "Continue is not offered");
  assert.deepStrictEqual(page.snapshot("resumeState.history"), [], "the held answers are forgotten");

  // Pressing the hidden Continue control cannot bring the old answers back, and nothing is sent again.
  await page.click("resume-draft-continue-btn");
  assert.strictEqual(page.getEl("resume-questions-state").hidden, true, "the questions are not reopened");
  assert.deepStrictEqual(page.snapshot("resumeState.history"), [], "still nothing held after Continue");
  assert.strictEqual(page.discoverCalls().length, 1, "only the original round was sent; nothing was sent with the replacement's token");

  // A later read of the same replacement does not restore the forgotten answers either.
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, true);
  assert.deepStrictEqual(page.snapshot("resumeState.history"), []);
});

test("the same saved interview (same content and same token) read again keeps Continue, and the next round sends that token with the earlier answers", async () => {
  const page = openPage();
  await reachRoundTwo(page);
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3, Q4], state_token: "tok-round-2" })));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, true, "no restart: these answers belong to this saved interview");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, false, "Continue is offered");
  await page.click("resume-draft-continue-btn");

  answer(page, { q3: "yes", q4: "Weekly visit counts" });
  page.on("POST /api/career/resume-discover", () => json(200, { stage: "confirm", discovered_facts: [] }));
  await page.click("resume-questions-submit-btn");
  const last = page.discoverCalls().at(-1);
  assert.deepStrictEqual(idsOf(last.body.history), ["q1", "q2", "q3", "q4"], "each answer once");
  assert.strictEqual(last.body.state_token, "tok-round-2", "the round carries the token of the interview it continues");
});

test("a saved interview with no state token is never matched to held answers, even with identical content (fails closed)", async () => {
  const page = openPage();
  await reachRoundTwo(page);
  page.on("GET /api/career/resume-draft", () => json(200, draftPayload({ round_number: 2, pending_questions: [Q3, Q4] })));
  await page.run("checkForResumeDraft()");
  assert.strictEqual(page.getEl("resume-draft-restart-note").hidden, false, "restart is required when the server gives no token");
  assert.strictEqual(page.getEl("resume-draft-continue-btn").hidden, true, "Continue is not offered");
  assert.deepStrictEqual(page.snapshot("resumeState.history"), [], "the held answers are forgotten");
});
