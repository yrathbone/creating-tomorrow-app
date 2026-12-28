// (#653) Job and résumé interview question identity. The targeted-job screen (jobMatch.js) and the résumé screen (resumeReview.js) run for
// real in a VM with a small DOM stub, following the #651 skill-scan page. Cases cover the batch check (jobBatchProblem and
// resumeBatchProblem, the same rules as skillScanBatchProblem), per-card radio groups, answers collected by card position, refused rounds,
// retries, follow-up links, stale replies, malformed first and restored batches, and the accessibility names that must not change.
// Controls (clean batches, valid follow-ups, valid empty batches, stale replies, accessibility, the typeof voice guard) pass on the base.
// Validator, duplicate, quote and refusal cases fail on the base and are expected to pass once the change lands. Synthetic data only.
// Run from the working copy root:  node --test backend/tests/frontend/job_resume_question_ids_653.test.js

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

// ---- the batch check, as each page runs it (#653) ---------------------------------------------------------------------------------------
for (const key of Object.keys(PAGES)) {
  const P = PAGES[key];

  test(`${key}: the batch check accepts distinct, case-distinct and safe IDs, and an empty batch`, () => {
    const h = pageHarness(key);
    assert.strictEqual(problem(h, P.validator, [yes("Q1"), yes("q1"), detail("a_b-2"), detail("x".repeat(64))], []), null);
    assert.strictEqual(problem(h, P.validator, [], []), null);
  });

  test(`${key}: a valid follow-up to one earlier question is accepted`, () => {
    const h = pageHarness(key);
    assert.strictEqual(problem(h, P.validator, [follow("q3", "q1")], [{ id: "q1" }]), null);
  });

  const UNSAFE_IDS = [
    ["missing", { type: "yes_no", category: "leadership", question: "No ID here." }],
    ["null", yes(null)],
    ["number", yes(7)],
    ["empty string", yes("")],
    ["space", yes("a b")],
    ["quote", yes("a\"b")],
    ["markup", yes("<b>x</b>")],
    ["non-ASCII letter", yes("é1")],
    ["65 characters", yes("x".repeat(65))],
  ];
  for (const [label, question] of UNSAFE_IDS) {
    test(`${key}: a ${label} question ID is refused by the batch check`, () => {
      const h = pageHarness(key);
      assert.notStrictEqual(problem(h, P.validator, [question], []), null);
    });
  }

  for (const [label, value] of [["a string", "not a list"], ["null", null], ["an object", {}], ["a number", 5]]) {
    test(`${key}: a batch that is ${label} is refused by the batch check`, () => {
      const h = pageHarness(key);
      assert.notStrictEqual(problem(h, P.validator, value, []), null);
    });
  }

  for (const [label, items] of [["null", [null]], ["a bare string", ["q1"]], ["a number", [5]]]) {
    test(`${key}: a batch with a question that is ${label} is refused by the batch check`, () => {
      const h = pageHarness(key);
      assert.notStrictEqual(problem(h, P.validator, items, []), null);
    });
  }

  test(`${key}: a duplicate ID inside one batch is refused, for choice and detail questions alike`, () => {
    const h = pageHarness(key);
    assert.notStrictEqual(problem(h, P.validator, [yes("q1"), detail("q1")], []), null);
    assert.notStrictEqual(problem(h, P.validator, [detail("q1"), detail("q1")], []), null);
  });

  test(`${key}: an ID that repeats an earlier question is refused`, () => {
    const h = pageHarness(key);
    assert.notStrictEqual(problem(h, P.validator, [yes("q1")], [{ id: "q1" }]), null);
  });

  test(`${key}: a follow-up with an unsafe or non-string reference is refused`, () => {
    const h = pageHarness(key);
    assert.notStrictEqual(problem(h, P.validator, [follow("q2", "q\"1")], [{ id: "q1" }]), null);
    assert.notStrictEqual(problem(h, P.validator, [follow("q2", 5)], [{ id: "q1" }]), null);
  });

  test(`${key}: a follow-up to an unknown, same-batch, ambiguous or differently cased reference is refused`, () => {
    const h = pageHarness(key);
    assert.notStrictEqual(problem(h, P.validator, [follow("q2", "q9")], [{ id: "q1" }]), null, "unknown");
    assert.notStrictEqual(problem(h, P.validator, [yes("q1"), follow("q2", "q1")], []), null, "same batch");
    assert.notStrictEqual(problem(h, P.validator, [follow("q3", "q1")], [{ id: "q1" }, { id: "q1" }]), null, "ambiguous");
    assert.notStrictEqual(problem(h, P.validator, [follow("q3", "Q1")], [{ id: "q1" }]), null, "case");
  });

  // ---- rendering: names come from the render, never from a server ID ------------------------------------------------------------------
  test(`${key}: duplicate server IDs in one render never share a radio group`, () => {
    const h = pageHarness(key);
    const [a, b] = renderBatch(h, key, [yes("q1"), yes("q1")]);
    const nameA = radiosOf(a)[0].attrs.name;
    const nameB = radiosOf(b)[0].attrs.name;
    assert.ok(nameA && nameB, "each question has a radio group name");
    assert.notStrictEqual(nameA, nameB);
  });

  test(`${key}: a server ID with a quote or markup is never used as a radio name`, () => {
    const h = pageHarness(key);
    const [card] = renderBatch(h, key, [yes("q\"1<b>")]);
    const name = radiosOf(card)[0].attrs.name;
    assert.ok(name, "the group has a name");
    assert.ok(!/["<>]/.test(name), `name ${JSON.stringify(name)} carries no quote or markup`);
  });

  // ---- collecting: each answer from its own card, never from a selector built from a server ID --------------------------------------
  test(`${key}: duplicate choice IDs keep their answers apart`, () => {
    const h = pageHarness(key);
    const [, second] = renderBatch(h, key, MALFORMED_BATCHES.duplicateChoice);
    choose(h, second, "yes");
    assert.deepStrictEqual(answersOf(h, key), ["skip", "yes"]);
  });

  test(`${key}: duplicate detail IDs keep their typed answers apart`, () => {
    const h = pageHarness(key);
    const [a, b] = renderBatch(h, key, MALFORMED_BATCHES.duplicateDetail);
    answerDetail(a, "first");
    answerDetail(b, "second");
    assert.deepStrictEqual(answersOf(h, key), ["first", "second"]);
  });

  test(`${key}: a quote in a server ID does not throw while answers are collected`, () => {
    const h = pageHarness(key);
    const [choice, typed] = renderBatch(h, key, [yes("q\"1"), detail("q\"2")]);
    choose(h, choice, "yes");
    answerDetail(typed, "typed");
    assert.deepStrictEqual(answersOf(h, key), ["yes", "typed"]);
  });

  test(`${key}: a clean batch collects answers that keep id, category, question, type, follow_up_to and answer`, () => {
    const h = pageHarness(key);
    const [choice, typed] = renderBatch(h, key, [yes("q1"), detail("q2")]);
    choose(h, choice, "yes");
    answerDetail(typed, "Led a six-person team.");
    const [first, second] = h.run(`${PAGES[key].collect}()`);
    for (const f of FIELDS) assert.ok(f in first, `field ${f} is present`);
    assert.deepStrictEqual({ ...first }, { id: "q1", category: "leadership", question: "Did you lead a team?", type: "yes_no", follow_up_to: null, answer: "yes" });
    assert.strictEqual(second.answer, "Led a six-person team.");
    assert.strictEqual(second.type, "detail");
  });

  // ---- accessibility and the default-off voice path: unchanged ----------------------------------------------------------------------
  test(`${key}: choice and detail questions keep their native options, labels and prompt association`, () => {
    const h = pageHarness(key);
    const [choice, typed] = renderBatch(h, key, [yes("q1", "Did you lead a team?"), detail("q2", "Describe one result.")]);
    const radios = radiosOf(choice);
    assert.deepStrictEqual(radios.map((r) => r.attrs.value), ["yes", "no", "skip"]);
    assert.strictEqual(radios.find((r) => r.checked).attrs.value, "skip");
    assert.strictEqual(new Set(radios.map((r) => r.attrs.name)).size, 1, "the three options share one group");
    const group = choice.children.find((c) => c.attrs.role === "radiogroup");
    const prompt = choice.children.find((c) => c.tagName === "p");
    assert.strictEqual(group.attrs["aria-labelledby"], prompt.id);
    assert.strictEqual(prompt.textContent, "Did you lead a team?");
    const promptTyped = typed.children.find((c) => c.tagName === "p");
    assert.strictEqual(textareaOf(typed).attrs["aria-labelledby"], promptTyped.id);
    assert.strictEqual(promptTyped.textContent, "Describe one result.");
  });

  test(`${key}: with no speech support, a detail question has only its textarea and no voice control`, () => {
    const h = pageHarness(key);
    const [typed] = renderBatch(h, key, [detail("q2")]);
    assert.strictEqual(queryAll(typed, "button").length, 0);
    assert.ok(textareaOf(typed), "the typed answer is present");
  });

  // ---- refused rounds, retries, follow-up links, stale replies, valid empty batches ------------------------------------------------
  test(`${key}: a refused follow-up batch keeps the typed answers, history and round, and saves nothing`, async () => {
    const h = pageHarness(key);
    const cards = await startRound(key, h, [yes("q1"), detail("q2")]);
    choose(h, cards[0], "yes");
    answerDetail(cards[1], "Led a six-person team.");
    h.queue(okJson({ stage: "questions", questions: [yes("q1", "Did you manage a budget?")] }));
    await h.click(P.submit);
    assert.strictEqual(h.error().hidden, false, "the page shows its error");
    const after = cardsOf(h);
    assert.strictEqual(after.length, 2, "the first batch stays on screen");
    assert.strictEqual(radiosOf(after[0]).find((r) => r.checked).attrs.value, "yes");
    assert.strictEqual(textareaOf(after[1]).value, "Led a six-person team.");
    assert.strictEqual(h.state().history.length, 0, "nothing is committed to history");
    assert.strictEqual(h.state().roundNumber, 1, "the round does not advance");
    // (#658) After a batch renders, the page reads its own unsent answers once. That read is not an answer or a save, so it is not counted here.
    const writes = h.fetches.filter((f) => !/resume-answer-draft/.test(f.url));
    assert.strictEqual(writes.length, 1);
    assert.ok(h.fetches.every((f) => !/save/.test(f.url)), "no save request");
  });

  test(`${key}: a retry after a refused batch sends each answer once`, async () => {
    const h = pageHarness(key);
    const cards = await startRound(key, h, [yes("q1"), detail("q2")]);
    choose(h, cards[0], "yes");
    answerDetail(cards[1], "Led a six-person team.");
    h.queue(okJson({ stage: "questions", questions: [yes("q1", "Did you manage a budget?")] }));
    await h.click(P.submit);
    h.queue(okJson({ stage: "questions", questions: [yes("q3", "Did you manage a budget?")] }));
    await h.click(P.submit);
    const sent = h.fetches.filter((f) => f.url === P.endpoint);
    assert.strictEqual(sent.length, 2);
    assert.deepStrictEqual(sent[1].body.history, sent[0].body.history, "the retry sends the same answers, once each");
    assert.strictEqual(h.state().history.length, 2, "the accepted retry commits the two answers once");
  });

  test(`${key}: a valid follow-up keeps its link to the earlier question in the next request`, async () => {
    const h = pageHarness(key);
    const cards = await startRound(key, h, [yes("q1"), detail("q2")]);
    choose(h, cards[0], "yes");
    answerDetail(cards[1], "Led a six-person team.");
    h.queue(okJson({ stage: "questions", questions: [follow("q3", "q1")] }));
    await h.click(P.submit);
    const next = cardsOf(h);
    assert.strictEqual(next.length, 1);
    answerDetail(next[0], "Two new hires.");
    h.queue(okJson({ stage: "questions", questions: [yes("q4")] }));
    await h.click(P.submit);
    // (#658) The page's own unsent-answer read is not an answer, so the requests are counted without it.
    const answerRequests = h.fetches.filter((f) => !/resume-answer-draft/.test(f.url));
    const link = answerRequests[1].body.history.find((entry) => entry.id === "q3");
    assert.ok(link, "the follow-up answer is in the next request");
    assert.strictEqual(link.follow_up_to, "q1");
  });

  test(`${key}: a stale reply from an earlier interview changes nothing on screen`, async () => {
    const h = pageHarness(key);
    const cards = await startRound(key, h, [yes("q1"), detail("q2")]);
    choose(h, cards[0], "yes");
    answerDetail(cards[1], "Led a six-person team.");
    h.queue(() => {
      if (key === "job") h.run("jobTargetGen += 1"); else h.run("resumeFlowId += 1");
      return { ok: true, status: 200, json: async () => ({ stage: "questions", questions: [yes("q9", "A stale question?")] }) };
    });
    await h.click(P.submit);
    assert.strictEqual(h.state().history.length, 0);
    assert.strictEqual(h.state().roundNumber, 1);
    assert.strictEqual(cardsOf(h).length, 2, "the cards on screen are the first batch");
    assert.strictEqual(h.run(`${P.batch}.length`), 2);
  });

  test(`${key}: a refused round with a server error keeps the typed answers`, async () => {
    const h = pageHarness(key);
    const cards = await startRound(key, h, [yes("q1"), detail("q2")]);
    choose(h, cards[0], "no");
    answerDetail(cards[1], "Kept my own notes.");
    h.queue(refusedWith(500, "We couldn’t complete this step right now. Please try again."));
    await h.click(P.submit);
    assert.strictEqual(h.error().hidden, false);
    assert.strictEqual(textareaOf(cardsOf(h)[1]).value, "Kept my own notes.");
    assert.strictEqual(h.state().history.length, 0);
  });

  test(`${key}: a valid empty follow-up batch keeps the page's existing outcome`, async () => {
    const h = pageHarness(key);
    const cards = await startRound(key, h, [yes("q1"), detail("q2")]);
    choose(h, cards[0], "yes");
    answerDetail(cards[1], "Led a six-person team.");
    h.queue(okJson({ stage: "questions", questions: [] }));
    await h.click(P.submit);
    if (key === "job") {
      // The job screen has always treated an empty question stage as unusable: the error shows and the answers stay on screen.
      assert.strictEqual(h.error().hidden, false);
      assert.strictEqual(h.state().history.length, 0);
      assert.strictEqual(textareaOf(cardsOf(h)[1]).value, "Led a six-person team.");
    } else {
      // The résumé screen has always committed an empty batch as a round with no questions to show.
      assert.strictEqual(h.error().hidden, true);
      assert.strictEqual(h.state().history.length, 2);
      assert.strictEqual(h.state().roundNumber, 2);
    }
  });

  // ---- start and reopen: a malformed batch is never rendered; a clean one still is ------------------------------------------------
  test(`${key}: a clean first batch from the start path is rendered`, async () => {
    const h = pageHarness(key);
    if (key === "job") {
      await runCompare(h, okJson({ scan_history_id: 11, job_title: "Synthetic role", match_report: REPORT, categories: ["leadership"], questions: [yes("q1"), detail("q2")], job_fit: null }));
      assert.strictEqual(h.el("job-match-state").hidden, false, "the comparison is ready");
      await h.click("job-start-interview-btn");
      assert.strictEqual(cardsOf(h).length, 2);
    } else {
      await runResumeUpload(h, okJson({ state_token: "tok-1", roles: [], education: [], certifications: [], categories: ["leadership"], skills: [], analysis_summary: "Synthetic summary.", questions: [yes("q1"), detail("q2")] }));
      assert.strictEqual(cardsOf(h).length, 2);
      assert.strictEqual(h.el("resume-questions-state").hidden, false);
    }
  });

  for (const [label, batch] of Object.entries(MALFORMED_BATCHES)) {
    test(`${key}: a malformed first batch from the start path (${label}) is not rendered, and no finished outcome is shown`, async () => {
      const h = pageHarness(key);
      if (key === "job") {
        await runCompare(h, okJson({ scan_history_id: 11, job_title: "Synthetic role", match_report: REPORT, categories: ["leadership"], questions: batch, job_fit: null }));
        // The interview start control lives in the comparison panel, which stays hidden, so the member cannot press it here.
        assert.strictEqual(h.el("job-match-state").hidden, true, "no finished comparison is shown");
        assert.strictEqual(cardsOf(h).length, 0, "no question card is rendered");
        assert.ok(!/questions ready/i.test(h.el("job-status").textContent), "no ready message");
      } else {
        await runResumeUpload(h, okJson({ state_token: "tok-1", roles: [], education: [], certifications: [], categories: ["leadership"], skills: [], analysis_summary: "Synthetic summary.", questions: batch }));
        assert.strictEqual(cardsOf(h).length, 0, "no question card is rendered");
        assert.strictEqual(h.el("resume-questions-state").hidden, true, "the questions screen is not shown");
        assert.strictEqual(h.el("resume-review-state").hidden, true, "no review is shown");
      }
    });
  }

  test(`${key}: a clean batch restored from saved state is rendered`, async () => {
    const h = pageHarness(key);
    if (key === "job") {
      openSavedJob(h, [yes("q1"), detail("q2")]);
      await h.click("job-start-interview-btn");
      assert.strictEqual(cardsOf(h).length, 2);
    } else {
      assert.strictEqual(loadResumeDraft(h, [yes("q1"), detail("q2")]).length, 2);
    }
  });

  for (const [label, batch] of Object.entries(MALFORMED_BATCHES)) {
    test(`${key}: a malformed batch restored from saved state (${label}) is not rendered and writes nothing`, async () => {
      const h = pageHarness(key);
      if (key === "job") {
        openSavedJob(h, batch);
        await h.click("job-start-interview-btn");
        assert.strictEqual(cardsOf(h).length, 0, "no question card is rendered");
        assert.ok(!/questions ready/i.test(h.el("job-status").textContent), "no ready message");
      } else {
        loadResumeDraft(h, batch);
        assert.strictEqual(cardsOf(h).length, 0, "no question card is rendered");
        assert.strictEqual(h.el("resume-questions-state").hidden, true, "the questions screen is not shown");
        assert.strictEqual(h.el("resume-review-state").hidden, true, "no review is shown");
      }
      assert.strictEqual(h.fetches.length, 0, "reopening sends nothing");
    });
  }
}
