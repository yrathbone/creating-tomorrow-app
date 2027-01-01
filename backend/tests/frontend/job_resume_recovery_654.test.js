// (#654) Saved-interview recovery and malformed saved shapes on the targeted-job and résumé pages. Both pages run for real in a VM with the
// same DOM stub as #653; the harness below is that suite's, unchanged. Cases cover: a legitimate same-page follow-up whose saved history is
// deliberately empty (continued only with the held answers that match the saved token and content); refusals for another token, a fresh page
// and other content; malformed saved values (false, 0, {}, {length:0}, 42, true, strings) that were silently accepted, read as empty or threw;
// absent values, which keep their meaning; and the duplicate, reused and unsafe-ID refusals that must not change. Synthetic data only.
// Run from the working copy root:  node --test backend/tests/frontend/job_resume_recovery_654.test.js

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
// Panels that login.html ships with the hidden attribute start hidden in the harness too, so the harness matches the page.
const HIDDEN_AT_START = new Set(
  [...fs.readFileSync(path.join(CAREER, "login.html"), "utf8").matchAll(/<[^>]*\bid="([^"]+)"[^>]*\bhidden\b[^>]*>/g)].map((m) => m[1]),
);
const SOURCES = {
  job: fs.readFileSync(path.join(CAREER, "js", "jobMatch.js"), "utf8"),
  resume: fs.readFileSync(path.join(CAREER, "js", "resumeReview.js"), "utf8"),
};
const ACCOUNT = "acct-synthetic-1";
const FIELDS = ["id", "category", "question", "type", "follow_up_to", "answer"];

const PAGES = {
  job: {
    validator: "jobBatchProblem",
    render: "renderJobQuestionsBatch",
    collect: "collectJobAnswers",
    batch: "currentJobQuestions",
    historyObj: "jobState",
    list: "job-questions-list",
    error: "job-questions-error",
    submit: "job-questions-submit-btn",
    questionsState: "job-questions-state",
    endpoint: "/api/career/job-discover",
  },
  resume: {
    validator: "resumeBatchProblem",
    render: "renderResumeQuestionsBatch",
    collect: "collectResumeAnswers",
    batch: "currentResumeQuestions",
    historyObj: "resumeState",
    list: "resume-questions-list",
    error: "resume-questions-error",
    submit: "resume-questions-submit-btn",
    questionsState: "resume-questions-state",
    endpoint: "/api/career/resume-discover",
  },
};

// ---- selectors: the forms these pages and tests use. Whitespace splits parts only outside quotes, as in a browser -----------------
const COMPOUND = /^([a-z]+)?(?:#([A-Za-z0-9_-]+))?((?:\[[a-z-]+="[^"]*"\])*)(:checked)?$/;
const ATTRIBUTE = /\[([a-z-]+)="([^"]*)"\]/g;
const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

function splitParts(selector) {
  const parts = [];
  let cur = "";
  let quote = false;
  let depth = 0;
  for (const ch of String(selector).trim()) {
    if (ch === "\"") quote = !quote;
    if (!quote && ch === "[") depth += 1;
    if (!quote && ch === "]") depth -= 1;
    if (!quote && depth === 0 && /\s/.test(ch)) {
      if (cur) parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

function parseSelector(selector) {
  return splitParts(selector).map((part) => {
    const m = COMPOUND.exec(part);
    if (!m) throw new SyntaxError(`'${selector}' is not a valid selector`);
    return { tag: m[1] || null, id: m[2] || null, attrs: [...m[3].matchAll(ATTRIBUTE)].map((a) => [a[1], a[2]]), checked: Boolean(m[4]) };
  });
}

function matches(el, c) {
  if (c.tag && el.tagName !== c.tag) return false;
  if (c.id && el.id !== c.id) return false;
  for (const [name, value] of c.attrs) {
    const actual = name.startsWith("data-") ? el.dataset[camel(name.slice(5))] : el.attrs[name];
    if (actual !== value) return false;
  }
  return !c.checked || el.checked === true;
}

function matchesChain(el, steps) {
  if (!matches(el, steps[steps.length - 1])) return false;
  let i = steps.length - 2;
  for (let node = el.parent; i >= 0 && node; node = node.parent) if (matches(node, steps[i])) i -= 1;
  return i < 0;
}

function queryAll(root, selector) {
  const steps = parseSelector(selector);
  const found = [];
  const walk = (node) => node.children.forEach((child) => {
    if (matchesChain(child, steps)) found.push(child);
    walk(child);
  });
  walk(root);
  return found;
}

// ---- stub elements --------------------------------------------------------------------------------------------------------------
const unescapeHtml = (s) => s.replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

// Parses every <input> tag in the markup, so a change to the attributes a page writes does not hide its radios from these tests.
function inputsFrom(markup) {
  const inputs = [];
  for (const tag of String(markup).matchAll(/<input\b([^>]*)>/g)) {
    const attrs = {};
    for (const a of tag[1].matchAll(/([a-zA-Z-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] === undefined ? true : unescapeHtml(a[2]);
    inputs.push(attrs);
  }
  return inputs;
}

function makeElement(tagName, id = "") {
  return {
    tagName, id, className: "", hidden: false, disabled: false, value: "", textContent: "", rows: 0, placeholder: "",
    checked: false, parent: null, children: [], attrs: {}, dataset: {}, listeners: {}, html: "", style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute(name, v) { this.attrs[name] = String(v); },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    appendChild(child) { child.parent = this; this.children.push(child); return child; },
    replaceChildren() { this.children.forEach((c) => { c.parent = null; }); this.children = []; },
    focus() {},
    querySelector(selector) { return queryAll(this, selector)[0] || null; },
    querySelectorAll(selector) { return queryAll(this, selector); },
    click() { return this.disabled ? undefined : this.listeners.click(); },
    get innerHTML() { return this.html; },
    set innerHTML(markup) {
      this.html = String(markup);
      this.children = [];
      // Only the radio inputs matter to these tests; the label wrappers and text are not needed.
      for (const attrs of inputsFrom(this.html)) {
        if (attrs.type !== "radio") continue;
        const radio = makeElement("input");
        radio.attrs = { type: "radio", name: attrs.name || "", value: attrs.value || "" };
        radio.value = radio.attrs.value;
        radio.checked = attrs.checked === true;
        this.appendChild(radio);
      }
    },
  };
}

// ---- the page, run for real --------------------------------------------------------------------------------------------------------
function pageHarness(key) {
  const page = PAGES[key];
  const els = new Map();
  const el = (id) => {
    if (!els.has(id)) {
      const made = makeElement("div", id);
      made.hidden = HIDDEN_AT_START.has(id);
      els.set(id, made);
    }
    return els.get(id);
  };
  const registered = () => ({ children: [...els.values()] });
  const fetches = [];
  const queue = [];
  const sandbox = {
    document: {
      getElementById: el,
      createElement: (tag) => makeElement(tag),
      querySelector: (sel) => queryAll(registered(), sel)[0] || null,
      querySelectorAll: (sel) => queryAll(registered(), sel),
    },
    window: { addEventListener() {} }, // no VoiceAnswer: the default-off, typed-only path
    authedFetch: async (url, opts) => {
      fetches.push({ url, method: opts && opts.method, body: opts && typeof opts.body === "string" ? JSON.parse(opts.body) : null });
      const reply = queue.shift();
      if (!reply) throw new Error(`no reply queued for ${url}`);
      return reply();
    },
    currentPageOwnerSub: () => ACCOUNT,
    formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    escapeHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    startProcessingState: () => {},
    stopProcessingState: () => {},
    FormData: class { constructor() { this.parts = []; } append(k, v) { this.parts.push([k, v]); } },
    File: class { constructor(parts, name) { this.parts = parts; this.name = name; } },
    alert: () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCES[key], sandbox);
  return {
    page,
    sandbox,
    el,
    fetches,
    queue: (reply) => queue.push(reply),
    run: (expr) => vm.runInContext(expr, sandbox),
    click: (id) => el(id).click(),
    container: () => el(page.list),
    error: () => el(page.error),
    state: () => JSON.parse(JSON.stringify(vm.runInContext(page.historyObj, sandbox))),
  };
}

const okJson = (body) => () => ({ ok: true, status: 200, json: async () => body });
const refusedWith = (status, detail) => () => ({ ok: false, status, json: async () => (detail === undefined ? {} : { detail }) });

// ---- question builders and page actions -----------------------------------------------------------------------------------------------
const yes = (id, question = "Did you lead a team?") => ({ id, type: "yes_no", category: "leadership", question });
const detail = (id, question = "Describe one result.") => ({ id, type: "detail", category: "results", question });
const follow = (id, target, question = "Who did you train?") => ({ id, type: "detail", category: "results", question, follow_up_to: target });
const REPORT = { match_level: "Average", match_rationale: "Synthetic rationale.", strengths: [], required_qualification_gaps: [], requirements_met: [], preferred_gaps: [] };

const radiosOf = (card) => queryAll(card, "input[type=\"radio\"]");
const textareaOf = (card) => queryAll(card, "textarea")[0];
const cardsOf = (h) => Array.from(h.container().children);

// Native rule: radios with the same name are one group, so the others in that group are cleared.
function choose(h, card, value) {
  const target = radiosOf(card).find((r) => r.attrs.value === value);
  assert.ok(target, `card has a ${value} option`);
  for (const r of queryAll(h.container(), "input[type=\"radio\"]")) if (r.attrs.name === target.attrs.name) r.checked = false;
  target.checked = true;
}
const answerDetail = (card, text) => { textareaOf(card).value = text; };

function problem(h, fn, questions, history = []) {
  h.sandbox.__q = questions;
  h.sandbox.__h = history;
  return h.run(`${fn}(__q, __h)`);
}

function renderBatch(h, key, batch) {
  h.sandbox.__batch = batch;
  h.run(`${PAGES[key].batch} = __batch; ${PAGES[key].render}(__batch);`);
  return cardsOf(h);
}

// Reaches the first round the way a member does: the job screen by pressing Start interview, the résumé screen by reopening its saved round.
async function startRound(key, h, batch) {
  if (key === "job") {
    h.sandbox.__batch = batch;
    h.run("jobState.jobDescription = \"Synthetic posting.\"; jobState.categories = [\"leadership\"]; jobState.history = []; jobState.roundNumber = 1; currentJobQuestions = __batch;");
    await h.click("job-start-interview-btn");
  } else {
    loadResumeDraft(h, batch);
  }
  return cardsOf(h);
}

function loadResumeDraft(h, batch, extra = {}) {
  h.sandbox.__draft = {
    roles: [], education: [], certifications: [], categories: ["leadership"], history: [], discovered_facts: [],
    analysis_summary: "Synthetic summary.", state_token: "tok-1", round_number: 1, pending_questions: batch, ...extra,
  };
  h.run("loadDraftIntoState(__draft)");
  return cardsOf(h);
}

function openSavedJob(h, questions) {
  h.sandbox.__latest = {
    id: 11,
    result_data: { job_description: "Synthetic posting.", job_title: "Synthetic role", match_report: REPORT, categories: ["leadership"], qa_history: [], job_fit: null, questions },
  };
  h.run("openJobTarget(__latest)");
}

async function runCompare(h, reply) {
  h.el("job-description-input").value = "Synthetic posting text.";
  h.queue(reply);
  await h.el("job-compare-form").listeners.submit({ preventDefault() {} });
}

async function runResumeUpload(h, reply) {
  h.el("resume-file").files = [];
  h.el("resume-paste-text").value = "Synthetic profile text. ".repeat(6);
  h.queue(reply);
  await h.el("resume-upload-form").listeners.submit({ preventDefault() {} });
}

function answersOf(h, key) {
  return Array.from(h.run(`${PAGES[key].collect}()`), (a) => a.answer);
}

const MALFORMED_BATCHES = {
  duplicateChoice: [yes("q1"), yes("q1")],
  duplicateDetail: [detail("d1"), detail("d1")],
  quoteInId: [yes("q\"1")],
};


// ---- (#654) saved-interview recovery and malformed saved shapes ------------------------------------------------------------------------

const RESUME_TOKEN = "tok-held-1";
const heldQ1 = { id: "q1", category: "leadership", question: "Did you lead a team?", type: "yes_no", follow_up_to: null, answer: "yes" };
const MALFORMED_SAVED = [{}, { length: 0 }, 42, true, false, 0, "bad"];
const MALFORMED_HISTORY = [{}, 42, false, 0, "bad", true];
const MALFORMED_WITH_ABSENT = [undefined, null];

// A round-two résumé draft. The server stores an empty history by design, so only the page's held answers can carry round one.
function roundTwoDraft(extra = {}) {
  return {
    roles: [], education: [], certifications: [], categories: ["leadership"], history: [], discovered_facts: [],
    analysis_summary: "Synthetic summary.", state_token: RESUME_TOKEN, round_number: 2, pending_questions: [follow("q2", "q1")], ...extra,
  };
}

// Makes the page hold these answers for this saved interview (the same key and token the page keeps after a round it sent).
function holdAnswersFor(h, draft, answers, token = draft.state_token) {
  h.sandbox.__held = answers;
  h.sandbox.__holdDraft = draft;
  h.sandbox.__holdToken = token;
  h.run("resumeState.history = __held; resumeHeldSnapshot = heldSnapshotFor(draftInterviewKey(__holdDraft), __holdToken);");
}

function setDraft(h, draft) {
  h.sandbox.__d = draft;
}

function checkWith(h, fn, questions, history) {
  h.sandbox.__q = questions;
  h.sandbox.__h = history;
  return h.run(`${fn}(__q, __h)`);
}

// The job page's saved comparison, with its question batch and answer history exactly as the saved record gives them.
function openSavedJobWith(h, questions, qaHistory) {
  h.sandbox.__latest = {
    id: 11,
    result_data: { job_description: "Synthetic posting.", job_title: "Synthetic role", match_report: REPORT, categories: ["leadership"], job_fit: null, questions, qa_history: qaHistory },
  };
  h.run("openJobTarget(__latest)");
}

// The build form pulls its resume-header helper from another script that this harness does not load; a no-op keeps the form reachable here.
function jobPage() {
  const h = pageHarness("job");
  h.sandbox.prefillResumeHeader = () => {};
  return h;
}

const announced = (h) => h.el("job-status").textContent;
const JOB_UNUSABLE = "We couldn’t use the questions saved for this job, so nothing was recorded. Compare the job again to ask new questions.";

// ---- résumé: a legitimate same-page follow-up, and the refusals that must stay ---------------------------------------------------------

test("résumé: a same-page follow-up with an empty saved history continues with the answers this page holds for the same saved interview", () => {
  const h = pageHarness("resume");
  const draft = roundTwoDraft();
  holdAnswersFor(h, draft, [heldQ1]);
  setDraft(h, draft);
  assert.strictEqual(h.run("draftNeedsRestart(__d)"), false, "Continue is offered, not a restart");
  h.run("loadDraftIntoState(__d)");
  assert.strictEqual(cardsOf(h).length, 1, "the follow-up question is rendered");
  assert.strictEqual(h.el("resume-questions-state").hidden, false);
  assert.strictEqual(h.state().history.length, 1, "the held answer is kept, not replaced by the empty saved history");
  assert.strictEqual(h.state().history[0].id, "q1");
});

test("résumé: the same follow-up is refused when the held answers carry another saved token (replacement interview)", () => {
  const h = pageHarness("resume");
  const draft = roundTwoDraft();
  holdAnswersFor(h, draft, [heldQ1], "tok-replacement");
  setDraft(h, draft);
  assert.strictEqual(h.run("draftNeedsRestart(__d)"), true);
  h.run("showDraftPrompt(__d)");
  assert.strictEqual(h.el("resume-draft-restart-note").hidden, false, "the restart note explains the saved interview cannot continue");
  assert.strictEqual(h.el("resume-draft-continue-btn").hidden, true, "Continue stays off");
  assert.strictEqual(h.state().history.length, 0, "answers that belong to another saved token are forgotten, not sent");
});

test("résumé: a fresh page with no held answers refuses the saved follow-up", () => {
  const h = pageHarness("resume");
  const draft = roundTwoDraft();
  setDraft(h, draft);
  assert.strictEqual(h.run("draftNeedsRestart(__d)"), true);
  h.run("loadDraftIntoState(__d)");
  assert.strictEqual(cardsOf(h).length, 0, "the follow-up is not rendered without the answers it extends");
});

test("résumé: held answers for different saved content are refused even with the same token", () => {
  const h = pageHarness("resume");
  const draft = roundTwoDraft();
  holdAnswersFor(h, { ...draft, categories: ["another-category"] }, [heldQ1]);
  setDraft(h, draft);
  assert.strictEqual(h.run("draftNeedsRestart(__d)"), true);
});

test("résumé: a legitimate empty saved batch needs no restart and the review step is kept", () => {
  const h = pageHarness("resume");
  setDraft(h, roundTwoDraft({ pending_questions: [] }));
  assert.strictEqual(h.run("draftNeedsRestart(__d)"), false);
  h.run("loadDraftIntoState(__d)");
  assert.strictEqual(h.el("resume-review-state").hidden, false);
});

test("résumé: a valid first round with no earlier answers is allowed", () => {
  const h = pageHarness("resume");
  setDraft(h, roundTwoDraft({ round_number: 1, pending_questions: [yes("q1")] }));
  assert.strictEqual(h.run("draftNeedsRestart(__d)"), false);
  h.run("loadDraftIntoState(__d)");
  assert.strictEqual(cardsOf(h).length, 1);
});

test("résumé: an absent saved history (undefined or null) is no answers, as before", () => {
  for (const value of MALFORMED_WITH_ABSENT) {
    const h = pageHarness("resume");
    setDraft(h, roundTwoDraft({ round_number: 1, pending_questions: [yes("q1")], history: value }));
    assert.strictEqual(h.run("draftNeedsRestart(__d)"), false, `history ${String(value)} is absent`);
    h.run("loadDraftIntoState(__d)");
    assert.strictEqual(cardsOf(h).length, 1, `history ${String(value)} renders the first round`);
  }
});

test("résumé: a malformed saved batch is refused with the restart note, never read as empty or silently dropped", () => {
  for (const value of MALFORMED_SAVED) {
    const h = pageHarness("resume");
    setDraft(h, roundTwoDraft({ round_number: 1, pending_questions: value }));
    assert.strictEqual(h.run("draftNeedsRestart(__d)"), true, `pending ${JSON.stringify(value)} needs Start over`);
    h.run("showDraftPrompt(__d)");
    assert.strictEqual(h.el("resume-draft-restart-note").hidden, false, `pending ${JSON.stringify(value)} shows the restart note`);
    assert.strictEqual(h.el("resume-draft-continue-btn").hidden, true, `pending ${JSON.stringify(value)} keeps Continue off`);
  }
});

test("résumé: a malformed saved history is refused without throwing, whether or not a valid batch is saved", () => {
  for (const value of MALFORMED_HISTORY) {
    const h = pageHarness("resume");
    setDraft(h, roundTwoDraft({ round_number: 1, pending_questions: [yes("q1")], history: value }));
    let restart;
    assert.doesNotThrow(() => { restart = h.run("draftNeedsRestart(__d)"); }, `history ${JSON.stringify(value)} must not throw`);
    assert.strictEqual(restart, true, `history ${JSON.stringify(value)} needs Start over`);
    h.run("showDraftPrompt(__d)");
    assert.strictEqual(h.el("resume-draft-continue-btn").hidden, true);
  }
});

test("résumé: resumeBatchProblem refuses a malformed history and treats an absent one as no answers", () => {
  const h = pageHarness("resume");
  for (const value of MALFORMED_HISTORY) {
    assert.strictEqual(checkWith(h, "resumeBatchProblem", [yes("q1")], value), "history_not_list", `history ${JSON.stringify(value)}`);
  }
  for (const value of MALFORMED_WITH_ABSENT) {
    assert.strictEqual(checkWith(h, "resumeBatchProblem", [yes("q1")], value), null, `history ${String(value)} is absent`);
  }
});

test("résumé: duplicate, reused and unsafe IDs against the held answers stay refused", () => {
  const cases = [
    [yes("q1")],
    [follow("q2", "q1"), follow("q2", "q1")],
    [follow("q\"2", "q1")],
  ];
  for (const batch of cases) {
    const h = pageHarness("resume");
    const draft = roundTwoDraft({ pending_questions: batch });
    holdAnswersFor(h, draft, [heldQ1]);
    setDraft(h, draft);
    assert.strictEqual(h.run("draftNeedsRestart(__d)"), true, `${JSON.stringify(batch.map((b) => b.id))} is refused`);
    h.run("loadDraftIntoState(__d)");
    assert.strictEqual(cardsOf(h).length, 0, "a refused saved batch is not rendered");
  }
});

// ---- job: the saved comparison's question batch and answer history -------------------------------------------------------------------

test("job: a malformed saved batch is refused at Start: nothing is shown, the build form does not open, and the comparison stays", async () => {
  for (const value of MALFORMED_SAVED) {
    const h = jobPage();
    openSavedJobWith(h, value, []);
    await h.click("job-start-interview-btn");
    assert.strictEqual(h.el("job-build-form-state").hidden, true, `questions ${JSON.stringify(value)} must not open the build form`);
    assert.strictEqual(h.el("job-questions-state").hidden, true, `questions ${JSON.stringify(value)} must not be shown`);
    assert.strictEqual(announced(h), JOB_UNUSABLE, `questions ${JSON.stringify(value)} are announced as unusable`);
    assert.strictEqual(h.el("job-match-state").hidden, false, "the comparison stays on screen");
  }
});

test("job: a malformed saved history is refused at Start and at Skip, even with an empty or valid batch", async () => {
  for (const value of MALFORMED_HISTORY) {
    for (const questions of [[], [yes("q1")]]) {
      const h = jobPage();
      openSavedJobWith(h, questions, value);
      await h.click("job-start-interview-btn");
      assert.strictEqual(h.el("job-build-form-state").hidden, true, `history ${JSON.stringify(value)} with ${questions.length} question(s) must not open the build form`);
      assert.strictEqual(h.el("job-questions-state").hidden, true, `history ${JSON.stringify(value)} is not rendered`);
      assert.strictEqual(announced(h), JOB_UNUSABLE);
    }
    const skip = jobPage();
    openSavedJobWith(skip, [], value);
    await skip.click("job-skip-interview-btn");
    assert.strictEqual(skip.el("job-build-form-state").hidden, true, `skip must not build from history ${JSON.stringify(value)}`);
    assert.strictEqual(announced(skip), JOB_UNUSABLE);
  }
});

test("job: absent saved values keep their meaning: no questions and no history open the build form; a null history is no answers", async () => {
  const none = jobPage();
  openSavedJobWith(none, undefined, undefined);
  await none.click("job-start-interview-btn");
  assert.strictEqual(none.el("job-build-form-state").hidden, false, "absent questions open the build form");

  const nulls = jobPage();
  openSavedJobWith(nulls, null, null);
  await nulls.click("job-start-interview-btn");
  assert.strictEqual(nulls.el("job-build-form-state").hidden, false, "null questions and null history open the build form");
});

test("job: a genuine empty batch with a valid empty history opens the build form, and a valid batch renders", async () => {
  const empty = jobPage();
  openSavedJobWith(empty, [], []);
  await empty.click("job-start-interview-btn");
  assert.strictEqual(empty.el("job-build-form-state").hidden, false);

  const valid = jobPage();
  openSavedJobWith(valid, [yes("q1")], []);
  await valid.click("job-start-interview-btn");
  assert.strictEqual(cardsOf(valid).length, 1, "the valid batch is rendered");
  assert.strictEqual(valid.el("job-questions-state").hidden, false);
});

test("job: a saved batch that conflicts with the saved history (reused ID) is still refused, and the comparison stays", async () => {
  const h = jobPage();
  openSavedJobWith(h, [yes("q1")], [heldQ1]);
  await h.click("job-start-interview-btn");
  assert.strictEqual(cardsOf(h).length, 0);
  assert.strictEqual(announced(h), JOB_UNUSABLE);
});

test("job: skip still builds from a valid saved history, even when the saved batch itself is unusable", async () => {
  const h = jobPage();
  openSavedJobWith(h, [yes("q1"), yes("q1")], []);
  await h.click("job-skip-interview-btn");
  assert.strictEqual(h.el("job-build-form-state").hidden, false, "skip opens the build form: the unusable batch is not shown or used");
});

test("job: jobBatchProblem refuses a malformed history and treats an absent one as no answers", () => {
  const h = jobPage();
  for (const value of MALFORMED_HISTORY) {
    assert.strictEqual(checkWith(h, "jobBatchProblem", [yes("q1")], value), "history_not_list", `history ${JSON.stringify(value)}`);
  }
  for (const value of MALFORMED_WITH_ABSENT) {
    assert.strictEqual(checkWith(h, "jobBatchProblem", [yes("q1")], value), null, `history ${String(value)} is absent`);
  }
});
