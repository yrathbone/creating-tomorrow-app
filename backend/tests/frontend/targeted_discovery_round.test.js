// Targeted job discovery interview: how one round of answers moves the interview on (#617, Phase C). The answers join the history only when
// the server accepts the round. A failed or pending round leaves the history as it was, so a retry sends each answer once and a changed answer
// replaces the one that did not go through. One round is in flight at a time, and only a usable reply (HTTP 200 with its questions, or the
// facts when the stage is confirm) moves the round on.
// Runs the real jobMatch.js in a bare VM with stand-in page elements (#616 harness pattern). Every name, posting, answer, and account is
// fictional. This checks script behavior with stand-in elements; it is NOT a browser test. No question text is new.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");
const PANELS = ["job-target-empty", "job-input-state", "job-loading-state", "job-match-state", "job-questions-state", "job-build-form-state",
  "job-keywords-state", "job-build-loading-state", "job-build-done-state"];
const DISCOVER = /\/api\/career\/job-discover$/;
const POSTING_A = "Fictional posting A: front desk coordinator at a fictional clinic.";
const Q1 = { id: "q1", category: "Fictional category", question: "Did you use fictional tool A?", type: "yes_no" };
const Q2 = { id: "q2", category: "Fictional category", question: "Did you lead fictional team B?", type: "yes_no" };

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
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  addEventListener() {}, focus() {}, setAttribute() {}, getAttribute: () => null,
});

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

function world() {
  const log = { pending: [] };
  const state = { owner: "fictional-owner-a", answer: "Yes" };
  const els = {};
  // The person's answer on a choice card: the card's checked radio reads as the answer the test set for the round (state.answer).
  const hooks = {
    onCardRead(root) {
      if (root.className !== "question-card") return;
      const checked = descendants(root).find((c) => matchesSimple(c, 'input[type="radio"]') && c.checked);
      if (checked) checked.value = state.answer;
    },
  };
  const make = (id, tag = "") => attachTree({
    id, tagName: tag,
    hidden: PANELS.includes(id) && id !== "job-target-empty",
    disabled: false, value: "", textContent: "", className: "", dataset: {}, style: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    scrollIntoView() {}, setAttribute() {}, getAttribute: () => null, focus() {}, matches: () => false,
    handlers: {},
    addEventListener(type, fn) { (this.handlers[type] = this.handlers[type] || []).push(fn); },
    fire(type, event = {}) { return Promise.all((this.handlers[type] || []).map((fn) => fn(event))); },
  }, hooks);
  const getEl = (id) => (els[id] = els[id] || make(id));
  const sandbox = {
    window: { confirm: () => true, addEventListener() {} },
    document: {
      getElementById: getEl,
      createElement: (tag) => make("created-" + tag, tag),
      createTextNode: () => make("text"),
      querySelector: () => null,
      querySelectorAll: () => [],
      body: { appendChild() {} },
    },
    URL: { createObjectURL: () => "blob:fictional", revokeObjectURL() {} },
    Event: function Event() {},
    alert() {},
    prefillResumeHeader() {}, startProcessingState() {}, stopProcessingState() {}, carryLayoutChoice() {},
    escapeHtml: (t) => String(t),
    todayIso: () => "2026-12-26",
    addApplication: async () => {}, loadScanHistory: async () => {}, loadResumeVersions: async () => {}, loadSkills: async () => {},
    loadOpportunities: async () => {}, revealCareerProfileSections() {},
    updateDashboardSummary() {},
    allScanHistory: [], allResumeVersions: [],
    formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    currentPageOwnerSub: () => state.owner,
    authedFetch: (url, init) => {
      const d = deferred();
      log.pending.push({ url, method: (init && init.method) || "GET", body: (init && init.body) || null, d, done: false });
      return d.promise;
    },
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(read("js", "resumeDownload.js") + "\n" + read("js", "evidenceView.js") + "\n" + read("js", "jobMatch.js")
    + "\nthis.__jobState = jobState;", sandbox);
  // A saved comparison (fictional job A, scan 101) with one question asked in round 1.
  const js = sandbox.__jobState;
  js.jobDescription = POSTING_A;
  js.scanHistoryId = 101;
  js.roundNumber = 1;
  js.history = [];
  js.categories = [];
  vm.runInContext("currentJobQuestions = [" + JSON.stringify(Q1) + "]", sandbox);
  // The page has drawn a card for each question it is asking, as it does when the round is shown: answers are read from those cards.
  vm.runInContext("renderJobQuestionsBatch(currentJobQuestions)", sandbox);
  return { getEl, log, sandbox, state, jobState: () => sandbox.__jobState };
}

const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
const status = (code, body) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body, blob: async () => ({}) });
const ok = (body) => status(200, body);
const questionsReply = { stage: "questions", questions: [Q2] };

function answer(w, pattern, reply, which = "oldest") {
  const open = w.log.pending.filter((p) => !p.done && pattern.test(p.url));
  const next = which === "newest" ? open[open.length - 1] : open[0];
  assert.ok(next, "expected a pending request matching " + pattern);
  next.done = true;
  next.d.resolve(reply);
  return flush();
}
const rounds = (w) => w.log.pending.filter((p) => DISCOVER.test(p.url));
const sentHistory = (w, index) => JSON.parse(rounds(w)[index].body).history;
const submitAnswers = (w) => w.getEl("job-questions-submit-btn").fire("click");

// ---- #617 C: one round, sent once, moves the interview on only when the server accepts it -------------------------------

test("#617 C1 a failed round leaves the history as it was, and a retry sends each answer once", async () => {
  const w = world();
  const first = submitAnswers(w);
  await flush();
  await answer(w, DISCOVER, status(503, { detail: "Not ready." }));
  await first;
  assert.equal(w.jobState().history.length, 0, "a failed round adds no answer to the history");
  const retry = submitAnswers(w);
  await flush();
  assert.equal(rounds(w).length, 2, "the retry is sent");
  assert.equal(sentHistory(w, 1).length, 1, "the retry sends one answer, not two");
  await answer(w, DISCOVER, ok(questionsReply), "newest");
  await retry;
  assert.equal(w.jobState().history.length, 1, "the history holds one answer after the round is accepted");
  assert.equal(w.jobState().roundNumber, 2);
});

test("#617 C2 a changed answer replaces the one that did not go through", async () => {
  const w = world();
  const first = submitAnswers(w);
  await flush();
  await answer(w, DISCOVER, status(503, { detail: "Not ready." }));
  await first;
  w.state.answer = "No";
  const retry = submitAnswers(w);
  await flush();
  const sent = sentHistory(w, 1);
  assert.equal(sent.length, 1, "the retry carries one answer for the question");
  assert.equal(sent[0].answer, "No", "the reviewed No is sent, not the earlier Yes");
  await answer(w, DISCOVER, ok(questionsReply), "newest");
  await retry;
  assert.equal(w.jobState().history.length, 1);
  assert.equal(w.jobState().history[0].answer, "No");
});

test("#617 C3 an overlapping submit of the same round sends one request, and the round advances once", async () => {
  const w = world();
  const a = submitAnswers(w);
  await flush();
  const b = submitAnswers(w);
  await flush();
  assert.equal(rounds(w).length, 1, "one round request is sent");
  await answer(w, DISCOVER, ok(questionsReply));
  await a;
  await b;
  assert.equal(w.jobState().roundNumber, 2, "the round advances once");
  assert.equal(w.jobState().history.length, 1);
});

for (const [label, reply] of [
  ["HTTP 202 with questions", status(202, questionsReply)],
  ["a 200 reply with no questions", ok({ stage: "questions" })],
  ["a 200 reply with an empty question list", ok({ stage: "questions", questions: [] })],
]) {
  test("#617 C4 " + label + " is incomplete: the round does not advance and the answers are not kept", async () => {
    const w = world();
    const p = submitAnswers(w);
    await flush();
    await answer(w, DISCOVER, reply);
    await p;
    assert.equal(w.jobState().roundNumber, 1, "the round does not advance");
    assert.equal(w.jobState().history.length, 0, "the answers are not kept from an incomplete reply");
    assert.equal(w.getEl("job-questions-error").hidden, false, "the person is told to try again");
  });
}

test("#617 C5 control: a usable reply advances the round once and keeps the answers once", async () => {
  const w = world();
  const p = submitAnswers(w);
  await flush();
  await answer(w, DISCOVER, ok(questionsReply));
  await p;
  assert.equal(w.jobState().roundNumber, 2);
  assert.equal(w.jobState().history.length, 1);
  assert.equal(w.jobState().history[0].id, "q1");
  assert.equal(w.jobState().history[0].answer, "Yes");
  assert.equal(w.getEl("job-questions-error").hidden, true);
});

test("#617 C6 a 200 reply whose body is not JSON does not advance the round, and the member sees only the plain message", async () => {
  const w = world();
  const p = submitAnswers(w);
  await flush();
  await answer(w, DISCOVER, { ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected end of JSON input"); }, blob: async () => ({}) });
  await p;
  assert.equal(w.jobState().roundNumber, 1, "the round does not advance");
  assert.equal(w.jobState().history.length, 0, "the answers are not kept");
  assert.equal(w.getEl("job-questions-error").textContent, "We couldn’t finish reviewing your answers. Please try again.");
});
