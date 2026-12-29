// (#651) Skill-scan question identity. A provider question ID is checked where it enters the page, the page never builds a radio name or a
// selector from a server ID, and a batch that is refused changes nothing the member typed or confirmed. A retry sends each answer once.
// Runs the real frontend/career/js/skillScan.js in a VM with a small DOM stub. The stub follows two browser rules that matter here: radios
// that share a name form one group, and a selector that is not valid throws. Synthetic names and answers only.
// Run:  node --test backend/tests/frontend/skill_scan_question_ids_651.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const SOURCE = fs.readFileSync(path.join(CAREER, "js", "skillScan.js"), "utf8");

// ---- selectors: only the forms this page and its tests use ------------------------------------------------------------------------
const COMPOUND = /^([a-z]+)?(?:#([A-Za-z0-9_-]+))?((?:\[[a-z-]+="[^"]*"\])*)(:checked)?$/;
const ATTRIBUTE = /\[([a-z-]+)="([^"]*)"\]/g;
const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

function parseSelector(selector) {
  return String(selector).trim().split(/\s+/).map((part) => {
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

// ---- stub elements ---------------------------------------------------------------------------------------------------------------
const unescapeHtml = (s) => s.replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function makeElement(tagName, id = "") {
  return {
    tagName, id, className: "", hidden: false, disabled: false, value: "", textContent: "", rows: 0, placeholder: "",
    checked: false, parent: null, children: [], attrs: {}, dataset: {}, listeners: {}, html: "",
    setAttribute(name, v) { this.attrs[name] = String(v); },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    appendChild(child) { child.parent = this; this.children.push(child); return child; },
    querySelector(selector) { return queryAll(this, selector)[0] || null; },
    querySelectorAll(selector) { return queryAll(this, selector); },
    click() { return this.disabled ? undefined : this.listeners.click(); },
    get innerHTML() { return this.html; },
    set innerHTML(markup) {
      this.html = String(markup);
      this.children = [];
      // A template's radio inputs become child elements; the label wrappers are not needed by these tests.
      for (const m of this.html.matchAll(/<input type="radio" name="([^"]*)" value="([^"]*)"( checked)? \/>/g)) {
        const radio = makeElement("input");
        radio.attrs.type = "radio";
        radio.attrs.name = unescapeHtml(m[1]);
        radio.attrs.value = unescapeHtml(m[2]);
        radio.value = radio.attrs.value;
        radio.checked = Boolean(m[3]);
        this.appendChild(radio);
      }
    },
  };
}

// ---- the page, run for real ------------------------------------------------------------------------------------------------------
function harness() {
  const els = new Map();
  const el = (id) => {
    if (!els.has(id)) els.set(id, makeElement("div", id));
    return els.get(id);
  };
  const registered = () => ({ children: [...els.values()] });
  const fetches = [];
  const queue = [];
  const alerts = [];
  const sandbox = {
    document: {
      getElementById: el,
      createElement: (tag) => makeElement(tag),
      querySelector: (sel) => queryAll(registered(), sel)[0] || null,
      querySelectorAll: (sel) => queryAll(registered(), sel),
    },
    authedFetch: async (url, opts) => {
      fetches.push({ url, method: opts && opts.method, body: opts && opts.body ? JSON.parse(opts.body) : null });
      const reply = queue.shift();
      if (!reply) throw new Error(`no reply queued for ${url}`);
      return reply();
    },
    formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    escapeHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    startProcessingState: () => {},
    stopProcessingState: () => {},
    allExperiences: [],
    loadSkills: async () => {},
    loadScanHistory: () => {},
    alert: (message) => { alerts.push(message); },
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox);
  return {
    sandbox,
    el,
    fetches,
    alerts,
    queue: (reply) => queue.push(reply),
    click: (id) => el(id).click(),
    run: (expr) => vm.runInContext(expr, sandbox),
    state: () => JSON.parse(JSON.stringify(vm.runInContext("skillScanState", sandbox))),
    container: () => el("skill-scan-questions-list"),
  };
}

const ok = (body) => () => ({ ok: true, status: 200, json: async () => body });
const refused = (status, detail) => () => ({ ok: false, status, json: async () => (detail === undefined ? {} : { detail }) });
const yes = (id, question = "Did you lead a team?") => ({ id, type: "yes_no", category: "leadership", question });
const detail = (id, question = "Describe one result.") => ({ id, type: "detail", category: "results", question });
const radiosOf = (card) => queryAll(card, "input[type=\"radio\"]");
const textareaOf = (card) => queryAll(card, "textarea")[0];

// A member's click on one radio. Native rule: radios with the same name are one group, so the others in that group are cleared.
function choose(h, card, value) {
  const target = radiosOf(card).find((r) => r.value === value);
  assert.ok(target, `card has a ${value} option`);
  for (const r of queryAll(h.container(), "input[type=\"radio\"]")) if (r.attrs.name === target.attrs.name) r.checked = false;
  target.checked = true;
}

const typeIn = (card, text) => { textareaOf(card).value = text; };
const answersOf = (h) => Array.from(h.run("collectSkillScanAnswers()"), (a) => a.answer);

function renderBatch(h, questions) {
  h.sandbox.__batch = questions;
  h.run("currentSkillScanQuestions = __batch; renderSkillScanQuestionsBatch(__batch);");
  return h.container().children;
}

// Starts a scan whose first batch is the given questions, with the page as a member sees it.
async function startWith(h, questions) {
  h.queue(ok({ analysis_summary: "Synthetic summary.", categories: ["leadership"], questions }));
  await h.click("skill-scan-btn");
  return h.container().children;
}

// ---- the batch check, as the page runs it -----------------------------------------------------------------------------------------
function batchProblem(h, questions, history = []) {
  h.sandbox.__q = questions;
  h.sandbox.__h = history;
  return h.run("skillScanBatchProblem(__q, __h)");
}

test("distinct, case-distinct and safe provider IDs are accepted", () => {
  const h = harness();
  assert.strictEqual(batchProblem(h, [yes("q1"), yes("Q1"), detail("skill_led-team")]), null);
  assert.strictEqual(batchProblem(h, [yes("x".repeat(64))]), null, "64 characters is the longest accepted ID");
});

test("an empty batch is accepted, with no message", () => {
  const h = harness();
  assert.strictEqual(batchProblem(h, []), null);
});

test("missing, null, non-string, empty, unsafe and over-long IDs are refused", () => {
  const h = harness();
  const bad = [
    { type: "yes_no", question: "No ID." },
    { id: null, type: "yes_no", question: "Null." },
    { id: 7, type: "yes_no", question: "Number." },
    { id: { k: "v" }, type: "yes_no", question: "Object." },
    { id: ["q1"], type: "yes_no", question: "Array." },
    { id: true, type: "yes_no", question: "Boolean." },
    { id: "", type: "yes_no", question: "Empty." },
    { id: "a\"b", type: "yes_no", question: "Quote." },
    { id: "q 1", type: "yes_no", question: "Space." },
    { id: "q\n1", type: "yes_no", question: "Newline." },
    { id: "<b>", type: "yes_no", question: "Markup." },
    { id: "q\u20281", type: "yes_no", question: "Line separator." },
    { id: "x".repeat(65), type: "yes_no", question: "Too long." },
  ];
  for (const q of bad) assert.notStrictEqual(batchProblem(h, [q]), null, `refused: ${JSON.stringify(q)}`);
});

test("a duplicate ID inside one batch is refused, whether the questions are choice or detail", () => {
  const h = harness();
  assert.notStrictEqual(batchProblem(h, [yes("q1"), yes("q1")]), null);
  assert.notStrictEqual(batchProblem(h, [yes("q1"), detail("q1")]), null);
});

test("an ID that repeats an earlier round is refused", () => {
  const h = harness();
  const history = [{ id: "q1", type: "yes_no", answer: "yes", follow_up_to: null }];
  assert.notStrictEqual(batchProblem(h, [detail("q1")], history), null);
});

test("a follow-up to an unambiguous earlier question is accepted", () => {
  const h = harness();
  const history = [{ id: "q1", type: "yes_no", answer: "yes", follow_up_to: null }];
  assert.strictEqual(batchProblem(h, [{ id: "q2", type: "detail", question: "How?", follow_up_to: "q1" }], history), null);
});

test("a follow-up to an unknown, same-batch, ambiguous or malformed reference is refused", () => {
  const h = harness();
  const one = [{ id: "q1", type: "yes_no", answer: "yes", follow_up_to: null }];
  assert.notStrictEqual(batchProblem(h, [{ id: "q2", type: "detail", question: "?", follow_up_to: "q9" }], one), null, "unknown");
  assert.notStrictEqual(batchProblem(h, [{ id: "q2", type: "detail", question: "?", follow_up_to: "q3" }, yes("q3")], one), null, "same batch");
  const twice = [...one, { id: "q1", type: "detail", answer: "again", follow_up_to: null }];
  assert.notStrictEqual(batchProblem(h, [{ id: "q2", type: "detail", question: "?", follow_up_to: "q1" }], twice), null, "ambiguous");
  assert.notStrictEqual(batchProblem(h, [{ id: "q2", type: "detail", question: "?", follow_up_to: "q2" }], one), null, "self");
  assert.notStrictEqual(batchProblem(h, [{ id: "q2", type: "detail", question: "?", follow_up_to: 5 }], one), null, "not a string");
  assert.notStrictEqual(batchProblem(h, [{ id: "q2", type: "detail", question: "?", follow_up_to: "" }], one), null, "empty");
});

test("a batch that is not a list is refused", () => {
  const h = harness();
  assert.notStrictEqual(batchProblem(h, { id: "q1" }), null);
  assert.notStrictEqual(batchProblem(h, "q1"), null);
});

// ---- rendering: no radio name or selector comes from a server ID ---------------------------------------------------------------------

test("duplicate server IDs in one render never share a radio group", () => {
  const h = harness();
  const cards = renderBatch(h, [yes("dup"), yes("dup"), detail("dup")]);
  const names = cards.flatMap((card) => radiosOf(card).map((r) => r.attrs.name));
  assert.strictEqual(new Set(names).size, 2, "each of the two choice questions has its own group name");
  const prompts = cards.map((card) => card.children[0].id);
  assert.strictEqual(new Set(prompts).size, 3, "one distinct prompt ID per question");
});

test("a server ID with quotes or markup is not used as a radio name", () => {
  const h = harness();
  const id = "x\"<y>";
  const cards = renderBatch(h, [yes(id)]);
  for (const r of radiosOf(cards[0])) assert.ok(!r.attrs.name.includes(id), `name ${r.attrs.name} must not carry the server ID`);
});

test("valid choice and detail questions keep their accessible names and the three native options", () => {
  const h = harness();
  const cards = renderBatch(h, [yes("q1", "Did you lead?"), detail("q2", "Describe it.")]);
  const prompt = cards[0].children[0];
  const group = cards[0].children[1];
  assert.strictEqual(prompt.textContent, "Did you lead?");
  assert.strictEqual(group.attrs.role, "radiogroup");
  assert.strictEqual(group.attrs["aria-labelledby"], prompt.id);
  assert.deepStrictEqual(radiosOf(cards[0]).map((r) => r.value), ["yes", "no", "skip"]);
  assert.strictEqual(radiosOf(cards[0]).find((r) => r.checked).value, "skip", "Not sure / skip is the default");
  const detailPrompt = cards[1].children[0];
  assert.strictEqual(textareaOf(cards[1]).attrs["aria-labelledby"], detailPrompt.id);
  assert.strictEqual(textareaOf(cards[1]).dataset.qid, "q2", "the business ID stays in data-qid for reference only");
});

// ---- collection: each answer goes to its own question --------------------------------------------------------------------------------

test("distinct IDs: each answer stays with its own question", () => {
  const h = harness();
  const cards = renderBatch(h, [yes("q1"), detail("q2"), yes("q3")]);
  choose(h, cards[0], "yes");
  typeIn(cards[1], "Led five people.");
  choose(h, cards[2], "no");
  assert.deepStrictEqual(answersOf(h), ["yes", "Led five people.", "no"]);
});

test("duplicate choice IDs do not alias: a choice on the second card does not change the first", () => {
  const h = harness();
  const cards = renderBatch(h, [yes("d"), yes("d")]);
  choose(h, cards[1], "yes");
  assert.deepStrictEqual(answersOf(h), ["skip", "yes"]);
});

test("duplicate detail IDs do not swap typed answers", () => {
  const h = harness();
  const cards = renderBatch(h, [detail("d"), detail("d")]);
  typeIn(cards[0], "first");
  typeIn(cards[1], "second");
  assert.deepStrictEqual(answersOf(h), ["first", "second"]);
});

test("a quote in a server ID does not throw while answers are collected", () => {
  const h = harness();
  const cards = renderBatch(h, [detail("a\"b"), yes("x\"y")]);
  typeIn(cards[0], "ok");
  choose(h, cards[1], "yes");
  assert.deepStrictEqual(answersOf(h), ["ok", "yes"]);
});

// ---- the flow: refused batches fail safely --------------------------------------------------------------------------------------------

test("a malformed first batch is refused: nothing is rendered and the start screen returns with a message", async () => {
  const h = harness();
  h.queue(ok({ analysis_summary: "Synthetic summary.", categories: [], questions: [yes("q1"), yes("q1")] }));
  await h.click("skill-scan-btn");
  assert.strictEqual(h.alerts.length, 1, "the member is told");
  assert.strictEqual(h.container().children.length, 0, "no question is shown");
  assert.strictEqual(h.el("skill-scan-start").hidden, false, "the start screen is back");
});

test("a follow-up batch that repeats an earlier ID keeps typed answers, shows the error, and records nothing", async () => {
  const h = harness();
  const cards = await startWith(h, [yes("q1"), detail("q2")]);
  choose(h, cards[0], "yes");
  typeIn(cards[1], "typed by the member");
  h.queue(ok({ stage: "questions", questions: [yes("q1", "Again?")] }));
  await h.click("skill-scan-questions-submit-btn");
  assert.strictEqual(h.el("skill-scan-questions-error").hidden, false, "the error is shown");
  assert.ok(h.el("skill-scan-questions-error").textContent.length > 0, "the error has text");
  assert.strictEqual(h.el("skill-scan-loading").hidden, true, "the loading panel is not left on screen");
  assert.deepStrictEqual(h.state().history, [], "nothing is recorded before a valid reply");
  assert.strictEqual(textareaOf(h.container().children[1]).value, "typed by the member", "the typed answer is still there");
  assert.deepStrictEqual(h.fetches.map((f) => f.url), ["/api/career/skill-scan", "/api/career/job-discover"]);
});

test("a retry after a refused follow-up sends each answer once and nothing is saved", async () => {
  const h = harness();
  const cards = await startWith(h, [yes("q1"), detail("q2")]);
  choose(h, cards[0], "no");
  typeIn(cards[1], "second typed");
  h.queue(ok({ stage: "questions", questions: [yes("q1")] }));
  await h.click("skill-scan-questions-submit-btn");
  h.queue(ok({ stage: "questions", questions: [{ id: "q3", type: "detail", category: "results", question: "More?", follow_up_to: "q1" }] }));
  await h.click("skill-scan-questions-submit-btn");
  const discover = h.fetches.filter((f) => f.url === "/api/career/job-discover");
  assert.strictEqual(discover.length, 2, "one refused attempt and one retry");
  assert.deepStrictEqual(discover[1].body.history.map((e) => [e.id, e.answer]), [["q1", "no"], ["q2", "second typed"]]);
  assert.ok(h.fetches.every((f) => !f.url.includes("skill-scan-save")), "no save request");
});

test("a valid follow-up keeps its link to the earlier question in the next request", async () => {
  const h = harness();
  const cards = await startWith(h, [yes("q1")]);
  choose(h, cards[0], "yes");
  h.queue(ok({ stage: "questions", questions: [{ id: "q2", type: "detail", category: "leadership", question: "How?", follow_up_to: "q1" }] }));
  await h.click("skill-scan-questions-submit-btn");
  typeIn(h.container().children[0], "Built the schedule.");
  h.queue(ok({ stage: "questions", questions: [] }));
  await h.click("skill-scan-questions-submit-btn");
  const last = h.fetches[h.fetches.length - 1].body.history;
  assert.deepStrictEqual(last.map((e) => [e.id, e.answer, e.follow_up_to]), [["q1", "yes", null], ["q2", "Built the schedule.", "q1"]]);
});

test("a valid empty follow-up batch is accepted without a message", async () => {
  const h = harness();
  const cards = await startWith(h, [yes("q1")]);
  choose(h, cards[0], "no");
  h.queue(ok({ stage: "questions", questions: [] }));
  await h.click("skill-scan-questions-submit-btn");
  assert.strictEqual(h.alerts.length, 0);
  assert.strictEqual(h.el("skill-scan-questions-error").hidden, true);
  assert.strictEqual(h.el("skill-scan-questions").hidden, false, "the questions panel is shown, as before");
});

// ---- falsy and malformed replies: never an empty scan, never a write ----------------------------------------------------------------

const FALSY_OR_MALFORMED = [null, false, 0, "", {}];

test("a null, false, zero, empty-string or object question value is refused by the batch check", () => {
  const h = harness();
  for (const value of FALSY_OR_MALFORMED) {
    assert.notStrictEqual(batchProblem(h, value), null, `refused: ${JSON.stringify(value)}`);
  }
  assert.strictEqual(batchProblem(h, []), null, "a genuine empty list is still valid");
});

test("a falsy first batch is refused: it is not shown as a finished scan and the start screen returns with a message", async () => {
  for (const value of FALSY_OR_MALFORMED) {
    const h = harness();
    h.queue(ok({ analysis_summary: "Synthetic summary.", categories: [], questions: value }));
    await h.click("skill-scan-btn");
    assert.strictEqual(h.alerts.length, 1, `alerted for ${JSON.stringify(value)}`);
    assert.strictEqual(h.el("skill-scan-complete").hidden, true, `not shown as complete for ${JSON.stringify(value)}`);
    assert.strictEqual(h.el("skill-scan-start").hidden, false, `start screen back for ${JSON.stringify(value)}`);
  }
});

test("a genuine empty first batch still finishes the scan, as before", async () => {
  const h = harness();
  h.queue(ok({ analysis_summary: "Nothing new stood out.", categories: [], questions: [] }));
  await h.click("skill-scan-btn");
  assert.strictEqual(h.alerts.length, 0);
  assert.strictEqual(h.el("skill-scan-complete").hidden, false, "the scan is complete");
});

test("a falsy follow-up batch records nothing: the round, the history, the typed answers and the screen stay as they were", async () => {
  for (const value of FALSY_OR_MALFORMED) {
    const h = harness();
    const cards = await startWith(h, [yes("q1"), detail("q2")]);
    choose(h, cards[0], "yes");
    typeIn(cards[1], "kept");
    const before = h.state();
    h.queue(ok({ stage: "questions", questions: value }));
    await h.click("skill-scan-questions-submit-btn");
    assert.deepStrictEqual(h.state(), before, `no state change for ${JSON.stringify(value)}`);
    assert.strictEqual(h.el("skill-scan-questions-error").hidden, false, `error shown for ${JSON.stringify(value)}`);
    assert.strictEqual(textareaOf(h.container().children[1]).value, "kept", "the typed answer is still there");
    assert.ok(h.fetches.every((f) => !f.url.includes("skill-scan-save")), "no save request");
  }
});

test("a genuine empty follow-up batch is still accepted and recorded once, as before", async () => {
  const h = harness();
  const cards = await startWith(h, [yes("q1")]);
  choose(h, cards[0], "no");
  h.queue(ok({ stage: "questions", questions: [] }));
  await h.click("skill-scan-questions-submit-btn");
  assert.strictEqual(h.el("skill-scan-questions-error").hidden, true);
  assert.deepStrictEqual(h.state().history.map((e) => [e.id, e.answer]), [["q1", "no"]], "the answer is recorded once");
  assert.strictEqual(h.state().roundNumber, 2, "the round advances once");
});
