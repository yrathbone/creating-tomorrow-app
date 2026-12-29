// (#655) Skill-scan single flight and stale-reply refusal. A Start or a round is one action at a time: a second activation while one is in
// flight sends nothing and changes nothing. A reply, error or account lock that arrives for a cancelled or superseded action changes no
// state, round, history, question, alert or screen. Controls show that a refused round keeps the typed answers, and that a finished or
// failed start releases the page so the member can continue. Runs the real frontend/career/js/skillScan.js in a VM with the DOM stub of
// skill_scan_question_ids_651.test.js. Synthetic data only.
// Run:  node --test backend/tests/frontend/skill_scan_single_flight_655.test.js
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

// ---- deferred replies: the test decides when a request is answered ----------------------------------------------------------------
function deferred() {
  let settle;
  const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  return {
    reply: () => promise,
    ok: (body) => settle.resolve({ ok: true, status: 200, json: async () => body }),
    refused: (status, detail) => settle.resolve({ ok: false, status, json: async () => (detail === undefined ? {} : { detail }) }),
    networkError: (message) => settle.reject(new Error(message)),
  };
}
const questionTexts = (h) => queryAll(h.container(), "p").map((p) => p.textContent);
const requestsTo = (h, url) => h.fetches.filter((f) => f.url === url);
const START = "/api/career/skill-scan";
const ROUND = "/api/career/job-discover";
const startBody = (questions) => ({ analysis_summary: "Synthetic summary.", categories: ["leadership"], questions });

// ---- one action at a time ---------------------------------------------------------------------------------------------------------

test("a second Start while a scan is in flight sends nothing and shows no message (#655)", async () => {
  const h = harness();
  const d = deferred();
  h.queue(d.reply);
  const first = h.click("skill-scan-btn");
  await h.click("skill-scan-btn");
  assert.strictEqual(requestsTo(h, START).length, 1, "one start request");
  assert.strictEqual(h.alerts.length, 0, "the second activation is silent");
  d.ok(startBody([yes("Q1")]));
  await first;
  assert.strictEqual(questionTexts(h).length, 1, "the one batch is shown");
  assert.strictEqual(h.state().roundNumber, 1);
});

test("a second Continue while a round is in flight sends nothing and advances the round once (#655)", async () => {
  const h = harness();
  await startWith(h, [yes("Q1")]);
  const d = deferred();
  h.queue(d.reply);
  const first = h.click("skill-scan-questions-submit-btn");
  await h.click("skill-scan-questions-submit-btn");
  assert.strictEqual(requestsTo(h, ROUND).length, 1, "one round request");
  assert.strictEqual(h.alerts.length, 0, "the second activation is silent");
  d.ok({ stage: "ask", questions: [yes("R2-1", "Second round question?")] });
  await first;
  assert.strictEqual(h.state().roundNumber, 2, "the round advanced once");
  assert.strictEqual(h.state().history.length, 1, "the answer is recorded once");
  assert.deepStrictEqual(questionTexts(h), ["Second round question?"]);
});

test("a second Finish while a round is in flight sends nothing (#655)", async () => {
  const h = harness();
  await startWith(h, [yes("Q1")]);
  const d = deferred();
  h.queue(d.reply);
  const first = h.click("skill-scan-questions-finish-btn");
  await h.click("skill-scan-questions-finish-btn");
  assert.strictEqual(requestsTo(h, ROUND).length, 1, "one finish request");
  assert.strictEqual(requestsTo(h, ROUND)[0].body.force_finish, true);
  d.ok({ stage: "confirm", discovered_facts: [] });
  await first;
  assert.strictEqual(h.state().roundNumber, 1, "a finish does not advance the round");
});

// ---- replies for a cancelled or superseded action change nothing -----------------------------------------------------------------

test("a reply that arrives after Cancel changes nothing: no question and no alert (#655)", async () => {
  const h = harness();
  const d = deferred();
  h.queue(d.reply);
  const first = h.click("skill-scan-btn");
  h.click("skill-scan-cancel-btn");
  d.ok(startBody([yes("Q1")]));
  await first;
  assert.strictEqual(questionTexts(h).length, 0, "no late question is shown");
  assert.strictEqual(h.state().roundNumber, 1);
  assert.strictEqual(h.el("skill-scan-start").hidden, false, "the start screen stays");
  assert.strictEqual(h.alerts.length, 0);
});

test("a late failure after Cancel raises no alert and leaves the start screen (#655)", async () => {
  const h = harness();
  const d = deferred();
  h.queue(d.reply);
  const first = h.click("skill-scan-btn");
  h.click("skill-scan-cancel-btn");
  d.networkError("Request failed (500)");
  await first;
  assert.strictEqual(h.alerts.length, 0, "the member is not told about a scan they left");
  assert.strictEqual(h.el("skill-scan-start").hidden, false);
});

test("a late start reply after Cancel and a new Start does not replace the newer scan (#655)", async () => {
  const h = harness();
  const a = deferred();
  h.queue(a.reply);
  const pendingA = h.click("skill-scan-btn");
  h.click("skill-scan-cancel-btn");
  h.queue(ok(startBody([yes("B-Q1", "Scan B question?")])));
  await h.click("skill-scan-btn");
  a.ok(startBody([yes("A-Q1", "Scan A question?")]));
  await pendingA;
  assert.deepStrictEqual(questionTexts(h), ["Scan B question?"], "scan B is still on screen");
  assert.strictEqual(h.state().roundNumber, 1);
  assert.strictEqual(h.state().history.length, 0);
});

test("a late round reply from a cancelled scan does not repopulate a newer scan or record its answers (#655)", async () => {
  const h = harness();
  await startWith(h, [yes("A-Q1", "Scan A question?")]);
  const roundA = deferred();
  h.queue(roundA.reply);
  const pendingA = h.click("skill-scan-questions-submit-btn");
  h.click("skill-scan-cancel-btn");
  h.queue(ok(startBody([yes("B-Q1", "Scan B question?")])));
  await h.click("skill-scan-btn");
  roundA.ok({ stage: "ask", questions: [yes("A-R2", "Stale scan A follow-up?")] });
  await pendingA;
  assert.deepStrictEqual(questionTexts(h), ["Scan B question?"], "scan B is still on screen");
  assert.strictEqual(h.state().roundNumber, 1, "scan B's round is untouched");
  assert.strictEqual(h.state().history.length, 0, "scan A's answers are not recorded into scan B");
  assert.strictEqual(h.alerts.length, 0);
});

// ---- account lock ----------------------------------------------------------------------------------------------------------------

test("a reply that arrives after the page is locked to another account changes nothing (#655)", async () => {
  const h = harness();
  let locked = false;
  h.sandbox.pageIsLocked = () => locked;
  const d = deferred();
  h.queue(d.reply);
  const first = h.click("skill-scan-btn");
  locked = true;
  d.ok(startBody([yes("Q1")]));
  await first;
  assert.strictEqual(questionTexts(h).length, 0, "nothing from the other account is shown");
  assert.strictEqual(h.state().roundNumber, 1);
});

// ---- controls: behavior that must not change ---------------------------------------------------------------------------------------

test("a refused round keeps the typed answers and the round, and the retry is sent once (#655 control)", async () => {
  const h = harness();
  await startWith(h, [detail("D1", "Describe one result.")]);
  typeIn(h.container().children[0], "Synthetic result.");
  h.queue(refused(422, "Synthetic refusal."));
  await h.click("skill-scan-questions-submit-btn");
  assert.strictEqual(h.el("skill-scan-questions-error").hidden, false, "the refusal is shown");
  assert.deepStrictEqual(answersOf(h), ["Synthetic result."], "the typed answer is kept");
  assert.strictEqual(h.state().roundNumber, 1);
  assert.strictEqual(h.state().history.length, 0, "a refused round records nothing");
  h.queue(ok({ stage: "ask", questions: [yes("R2-1", "Second round question?")] }));
  await h.click("skill-scan-questions-submit-btn");
  assert.strictEqual(requestsTo(h, ROUND).length, 2, "one refused request and one retry");
  assert.strictEqual(h.state().roundNumber, 2);
  assert.strictEqual(h.alerts.length, 0);
});

test("a failed round releases the page: the error is shown and the next Continue is sent (#655 control)", async () => {
  const h = harness();
  await startWith(h, [yes("Q1")]);
  h.queue(() => Promise.reject(new Error("Couldn’t reach the server.")));
  await h.click("skill-scan-questions-submit-btn");
  assert.strictEqual(h.el("skill-scan-questions-error").hidden, false);
  h.queue(ok({ stage: "ask", questions: [yes("R2-1", "Second round question?")] }));
  await h.click("skill-scan-questions-submit-btn");
  assert.strictEqual(requestsTo(h, ROUND).length, 2);
  assert.strictEqual(h.state().roundNumber, 2);
});

test("a failed start releases the page: the member is told once and can start again (#655 control)", async () => {
  const h = harness();
  h.queue(refused(500, "Synthetic failure."));
  await h.click("skill-scan-btn");
  assert.strictEqual(h.alerts.length, 1, "the member is told");
  h.queue(ok(startBody([yes("Q1", "Retry question?")])));
  await h.click("skill-scan-btn");
  assert.strictEqual(requestsTo(h, START).length, 2, "one failed start and one retry");
  assert.deepStrictEqual(questionTexts(h), ["Retry question?"]);
});

test("a finished scan releases the page: a later Start is sent and shown (#655 control)", async () => {
  const h = harness();
  await startWith(h, [yes("Q1", "First scan question?")]);
  h.queue(ok(startBody([yes("Q2", "Second scan question?")])));
  await h.click("skill-scan-btn");
  assert.strictEqual(requestsTo(h, START).length, 2);
  assert.deepStrictEqual(questionTexts(h), ["Second scan question?"]);
  assert.strictEqual(h.alerts.length, 0);
});
