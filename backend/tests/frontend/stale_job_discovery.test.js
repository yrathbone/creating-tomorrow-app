// Stale job-discovery replies (#525). A reply to "Explore these with me" that lands after the member has opened another saved job,
// reopened the same saved job, or changed account must not change the job now on screen. Runs the real jobMatch.js and the real
// openSavedScanReport() from history.js in a bare VM. The job-discover and job-fit replies are held until the test resolves them, so
// the late-reply order is exact and repeatable. Every name, posting and answer is fictional. This checks the page's script behavior
// with stand-in elements; it is NOT a browser test.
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
const HIDDEN_AT_START = [...PANELS.filter((id) => id !== "job-target-empty"), "job-questions-error", "job-fit-after", "job-skipped-note"];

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
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// A fictional saved job comparison, shaped like a scan-history entry.
function savedJob(id, title) {
  return {
    id,
    scan_type: "job_comparison",
    job_title: title,
    created_at: "2026-12-01T12:00:00Z",
    summary_text: "",
    result_data: {
      job_description: "Fictional posting " + id,
      match_report: { match_level: "Average", match_rationale: "Rationale for " + id, strengths: [], required_qualification_gaps: [] },
      categories: [],
      questions: [{ id: "q-" + id, category: "Scheduling", question: "Did you schedule shifts for " + id + "?", type: "yes_no" }],
      qa_history: [],
      job_fit: { letter: "C", title: "Fair match", band: "some", verdict: "Verdict for " + id, open_gaps: [] },
    },
  };
}

function world() {
  const log = { focus: [], stops: [], fetches: [], bodies: [], pending: [], alerts: [] };
  const els = {};
  const make = (id, tag = "") => {
    const handlers = {};
    return attachTree({
      id, tagName: tag, hidden: false, disabled: false, value: "", textContent: "", className: "", dataset: {}, style: {}, children: [],
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      scrollIntoView() {}, setAttribute() {}, getAttribute: () => null,
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      focus(options) { log.focus.push({ id, options }); },
      matches: () => false,
      fire(type, event = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(event))); },
    }, NO_HOOKS);
  };
  const getEl = (id) => {
    if (!els[id]) {
      els[id] = make(id);
      els[id].hidden = HIDDEN_AT_START.includes(id);
    }
    return els[id];
  };
  getEl("job-description-input").value = "A fictional posting.";

  const sandbox = {
    window: { confirm: () => true },
    document: {
      getElementById: getEl,
      createElement: (tag) => make("created", tag), createTextNode: () => make("text"), querySelector: () => null, querySelectorAll: () => [],
      body: { appendChild() {} },
    },
    URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
    Event: function Event() {},
    alert: (m) => log.alerts.push(m),
    prefillResumeHeader() {}, startProcessingState() {},
    stopProcessingState(container) { log.stops.push(container.id); },
    carryLayoutChoice() {}, escapeHtml: (t) => String(t),
    todayIso: () => "2026-12-23", addApplication: async () => {},
    loadScanHistory: async () => {}, loadResumeVersions: async () => {}, loadSkills: async () => {}, revealCareerProfileSections() {},
    allScanHistory: [],
    formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    currentPageOwnerSub: () => "synthetic-owner-a",
    // Every request is held. The test answers it with resolveNext(), so a reply can land after the member has moved on.
    authedFetch: (url, init) => {
      log.fetches.push(url);
      if (init && init.body) log.bodies.push({ url, body: JSON.parse(init.body) });
      const d = deferred();
      log.pending.push({ url, d });
      return d.promise;
    },
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  const historySource = read("js", "history.js");
  const openSource = historySource.slice(historySource.indexOf("function openSavedScanReport(entry) {"), historySource.indexOf("function renderScanFilter()"));
  vm.runInContext(read("js", "resumeDownload.js") + "\n" + read("js", "evidenceView.js") + "\n" + read("js", "jobMatch.js") + "\n" + openSource, sandbox);
  return { els: els, getEl, log, sandbox };
}

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const fail = (status, detail) => ({ ok: false, status, json: async () => ({ detail }) });
const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };

function pendingFor(w, pattern) {
  return w.log.pending.filter((p) => pattern.test(p.url) && !p.done);
}
function answer(w, pattern, reply) {
  const next = pendingFor(w, pattern)[0];
  assert.ok(next, "expected a pending request matching " + pattern);
  next.done = true;
  next.d.resolve(reply);
}

function openSaved(w, entry) {
  w.sandbox.__entry = entry;
  vm.runInContext("openSavedScanReport(__entry)", w.sandbox);
}

// Opens a saved job, then starts "Explore these with me" and submits the first round. The discover reply stays pending.
function startDiscoveryFor(w, entry) {
  openSaved(w, entry);
  w.getEl("job-start-interview-btn").fire("click");
  return w.getEl("job-questions-submit-btn").fire("click"); // resolves only after the reply is answered
}

// Everything the member can see or that the page keeps for the job on screen, as plain data.
function snap(w) {
  const state = JSON.parse(vm.runInContext("JSON.stringify({ title: jobState.jobTitle, facts: jobState.discoveredFacts.length, round: jobState.roundNumber, questions: currentJobQuestions.map((q) => q.id), fitLetter: jobState.jobFit && jobState.jobFit.letter })", w.sandbox));
  return {
    ...state,
    visible: PANELS.filter((id) => !w.getEl(id).hidden),
    questionsError: w.getEl("job-questions-error").hidden === false,
    fitNoteShown: w.getEl("job-fit-after").hidden === false,
    focusCount: w.log.focus.length,
    stopCount: w.log.stops.length,
    fetchCount: w.log.fetches.length,
  };
}

const A = savedJob("job-a", "Fictional Job A");
const B = savedJob("job-b", "Fictional Job B");
const FACT_A = { category: "Scheduling", bullet_text: "Built a fictional shift schedule for twelve staff members." };
const FIT_A = { letter: "B", title: "Good match", band: "most", verdict: "Verdict for A after answers", open_gaps: [] };

test("control: a reply for the job still on screen is applied (facts, Job Fit note, build form)", async () => {
  const w = world();
  startDiscoveryFor(w, A);
  answer(w, /job-discover$/, ok({ stage: "confirm", discovered_facts: [FACT_A] }));
  await flush();
  answer(w, /job-fit$/, ok({ job_fit: FIT_A }));
  await flush();

  const s = snap(w);
  assert.strictEqual(s.title, "Fictional Job A");
  assert.strictEqual(s.facts, 1);
  assert.ok(s.visible.includes("job-build-form-state"), "the build form is shown for the job the member is on");
  assert.ok(s.fitNoteShown, "the Job Fit after-answers note is shown for the same job");
});

test("a confirm reply that lands after opening another saved job is dropped: job B keeps its own facts, panels and focus", async () => {
  const w = world();
  startDiscoveryFor(w, A);
  openSaved(w, B); // the member opens job B from the saved report list while job A's reply is still pending
  const before = snap(w);
  answer(w, /job-discover$/, ok({ stage: "confirm", discovered_facts: [FACT_A] }));
  await flush();

  const after = snap(w);
  assert.strictEqual(before.title, "Fictional Job B");
  assert.strictEqual(after.title, "Fictional Job B");
  assert.strictEqual(after.facts, 0, "job A's facts must not be assigned to job B");
  assert.deepStrictEqual(after.visible, before.visible, "job B's panels must not change");
  assert.ok(!after.visible.includes("job-build-form-state"), "no build form for job B from job A's reply");
  assert.strictEqual(after.focusCount, before.focusCount, "a late reply must not move focus");
  assert.strictEqual(after.fetchCount, before.fetchCount, "a late reply must not call Job Fit or build for job B");
  assert.ok(!after.questionsError);
});

test("a failed reply that lands after opening another saved job shows no error and does not reveal job A's questions on job B", async () => {
  const w = world();
  startDiscoveryFor(w, A);
  openSaved(w, B);
  const before = snap(w);
  answer(w, /job-discover$/, fail(503, "The discover step failed. Please try again."));
  await flush();

  const after = snap(w);
  assert.deepStrictEqual(after.visible, before.visible, "job B's panels must not change");
  assert.ok(!after.questionsError, "job A's error must not appear on job B");
  assert.strictEqual(after.focusCount, before.focusCount, "a late failure must not move focus");
  assert.strictEqual(after.title, "Fictional Job B");
  assert.deepStrictEqual(w.log.alerts, [], "no alert for a reply that is no longer for this job");
});

test("a late next-question round after opening another saved job does not replace job B's questions or round", async () => {
  const w = world();
  startDiscoveryFor(w, A);
  openSaved(w, B);
  const before = snap(w);
  answer(w, /job-discover$/, ok({ stage: "questions", questions: [{ id: "q-a-round-2", category: "Scheduling", question: "A second question for job A?", type: "yes_no" }] }));
  await flush();

  const after = snap(w);
  assert.deepStrictEqual(after.questions, ["q-job-b"], "job B keeps its own question");
  assert.strictEqual(after.round, before.round, "job B's round number does not advance");
  assert.deepStrictEqual(after.visible, before.visible);
});

test("a reply that lands during the awaited Job Fit, after a switch, changes nothing on job B", async () => {
  const w = world();
  startDiscoveryFor(w, A);
  answer(w, /job-discover$/, ok({ stage: "confirm", discovered_facts: [FACT_A] }));
  await flush(); // job A's facts are in and its Job Fit request is now awaited
  openSaved(w, B);
  const before = snap(w);
  answer(w, /job-fit$/, ok({ job_fit: FIT_A }));
  await flush();

  const after = snap(w);
  assert.strictEqual(after.facts, 0, "job A's facts must not be assigned to job B");
  assert.ok(!after.visible.includes("job-build-form-state"), "no build form for job B");
  assert.strictEqual(after.fitLetter, "C", "job B keeps its own Job Fit grade");
  assert.strictEqual(after.fitNoteShown, false, "no after-answers note on job B");
  assert.deepStrictEqual(after.visible, before.visible);
  assert.strictEqual(after.focusCount, before.focusCount);
});

test("reopening the same saved job while its reply is pending is a new generation: the old reply is not applied", async () => {
  const w = world();
  startDiscoveryFor(w, A);
  openSaved(w, A); // the same saved job, opened again
  const before = snap(w);
  answer(w, /job-discover$/, ok({ stage: "confirm", discovered_facts: [FACT_A] }));
  await flush();

  const after = snap(w);
  assert.strictEqual(after.facts, 0, "the earlier reply must not fill the reopened job");
  assert.ok(!after.visible.includes("job-build-form-state"), "no build form from the earlier reply");
  assert.deepStrictEqual(after.visible, before.visible);
  assert.strictEqual(after.fetchCount, before.fetchCount, "no Job Fit request from the earlier reply");
});

test("a reply that lands after the account changes is dropped", async () => {
  const w = world();
  startDiscoveryFor(w, A);
  w.sandbox.currentPageOwnerSub = () => "synthetic-owner-b";
  const before = snap(w);
  answer(w, /job-discover$/, ok({ stage: "confirm", discovered_facts: [FACT_A] }));
  await flush();

  const after = snap(w);
  assert.strictEqual(after.facts, 0, "a reply for account A must not change account B's page");
  assert.ok(!after.visible.includes("job-build-form-state"));
  assert.deepStrictEqual(after.visible, before.visible);
});

test("opening another saved job stops the progress card that the old request was using, and a late reply stops nothing more", async () => {
  const w = world();
  startDiscoveryFor(w, A);
  openSaved(w, B);
  const atSwitch = snap(w);
  answer(w, /job-discover$/, ok({ stage: "confirm", discovered_facts: [FACT_A] }));
  await flush();

  const after = snap(w);
  assert.ok(w.log.stops.includes("job-loading-state"), "the progress card for the job being left is stopped when job B opens");
  assert.strictEqual(after.stopCount, atSwitch.stopCount, "the late reply must not stop or restart the progress card now on screen");
});
