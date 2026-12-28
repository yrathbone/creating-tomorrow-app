// (#659) Dashboard "Continue comparison" never replaces a job the member has open, and never opens another account's comparison.
// Real handlers in a bare VM with stand-in page elements: the jobMatch.js functions as shipped, the tools-card and Close listeners of
// login.js, and openSavedScanReport from history.js. Sign-in is represented by restoreCurrentJobTarget, which login.js calls once the scan
// history has loaded. No test calls the sync function by hand: every visibility change below comes from the page's own code.
// Synthetic data only. This is not a browser test and does not prove layout, focus order or announcements.
// Run:  node --test backend/tests/frontend/job_continue_guard_659.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const LOGIN_HTML = fs.readFileSync(path.join(CAREER, "login.html"), "utf8");
const LOGIN_JS = fs.readFileSync(path.join(CAREER, "login.js"), "utf8");
const JOB = fs.readFileSync(path.join(CAREER, "js", "jobMatch.js"), "utf8");
const HISTORY = fs.readFileSync(path.join(CAREER, "js", "history.js"), "utf8");

// Panels that login.html ships hidden start hidden in the harness too.
const HIDDEN_AT_START = new Set(
  [...LOGIN_HTML.matchAll(/<[^>]*\bid="([^"]+)"[^>]*\bhidden\b[^>]*>/g)].map((m) => m[1]),
);

// The source of one top-level function, from its declaration to the closing brace at column 0.
function topLevelFunction(source, name) {
  const start = source.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " is defined");
  const end = source.indexOf("\n}\n", start);
  assert.ok(end > start, name + " ends at column 0");
  return source.slice(start, end + 3);
}

// One top-level statement, from its first line (a comment or the anchor) to the first "});" at column 0 after it.
function topLevelStatement(source, anchor) {
  const start = source.indexOf(anchor);
  assert.ok(start >= 0, "found in login.js: " + anchor);
  const end = source.indexOf("\n});", start);
  assert.ok(end > start, "ends at column 0: " + anchor);
  return source.slice(start, end + 4);
}

const TOOLS_CARD = topLevelStatement(LOGIN_JS, 'document.getElementById("tools-card").addEventListener("click", (e) => {');
const CLOSE_CARD = topLevelStatement(LOGIN_JS, "// Close the Discover card again, back to the tile.");
const CLOSE_RESTORES = topLevelStatement(LOGIN_JS, "// (#657) The dashboard's Continue button comes back once the card is closed.");

const REPORT = { match_level: "Average", match_rationale: "Synthetic rationale.", strengths: [], required_qualification_gaps: [], requirements_met: [], preferred_gaps: [] };
const TITLE_A = "Instructional Designer at Brightpath";
const TITLE_B = "Program Coordinator at Harbor Learning";
const DRAFT = "Synthetic draft posting text typed by the member.";

function comparison(id, title) {
  return {
    id, scan_type: "job_comparison", job_title: title,
    result_data: { job_description: "Synthetic posting text for a test job.", match_report: REPORT, categories: [], qa_history: [], questions: [], job_fit: null },
  };
}

// Where each control sits in login.html. closest() and the tools-card handler walk these links.
const PARENT = {
  "job-card": "job-search-section", "dashboard-continue-btn": "job-search-section",
  "job-status": "job-card", "job-card-heading": "job-card", "job-close-btn": "job-card",
  "job-target-empty": "job-card", "job-input-state": "job-card",
  "job-target-add-btn": "job-target-empty", "job-resume-last-btn": "job-target-empty",
  "job-description-input": "job-input-state",
  "tool-links": "tools-card", "tool-add": "tool-links",
};
const CLASSES = { "job-card": ["card", "span-2", "job-card"], "tool-links": ["tool-links"] };
// The tile in the tools card that presses the Discover card's add button.
const DATASET = { "tool-add": { toolTarget: "job-target-add-btn" } };
const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

function matchesSimple(el, selector) {
  if (selector.startsWith(".")) return el.classes.includes(selector.slice(1));
  if (selector.startsWith("#")) return el.id === selector.slice(1);
  const attr = selector.match(/^\[data-([a-z-]+)\]$/);
  if (attr) return Object.prototype.hasOwnProperty.call(el.dataset, camel(attr[1]));
  if (selector === ":focus-visible") return el.focusVisible === true;
  return false;
}

// A click reaches the control's own handlers, then its ancestors' (as in a browser). A script can click a hidden control, as in a browser.
function dispatchClick(target, detail = 0) {
  const event = { type: "click", target, detail, preventDefault() {}, stopPropagation() {} };
  for (let node = target; node; node = node.parent) {
    event.currentTarget = node;
    if (typeof node.onclick === "function") node.onclick(event);
    for (const fn of node.listeners.click || []) fn(event);
  }
}

// Keyboard activation: the control must be reachable (not hidden); it takes focus, and Enter or Space clicks it.
function pressKey(page, id) {
  const control = page.el(id);
  assert.strictEqual(control.hidden, false, id + " is reachable by keyboard");
  control.focusVisible = true;
  dispatchClick(control, 0);
  control.focusVisible = false;
}

function makeElement(id) {
  const element = {
    id, hidden: HIDDEN_AT_START.has(id), textContent: "", title: "", value: "", innerHTML: "", style: {},
    attrs: {}, dataset: DATASET[id] ? { ...DATASET[id] } : {}, classes: CLASSES[id] ? [...CLASSES[id]] : [],
    parent: null, children: [], listeners: {}, onclick: null, focusVisible: false, focused: false,
    setAttribute(name, v) { this.attrs[name] = String(v); },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    appendChild(child) { child.parent = this; this.children.push(child); return child; },
    replaceChildren() { this.children.forEach((c) => { c.parent = null; }); this.children = []; },
    closest(selector) { for (let n = this; n; n = n.parent) if (matchesSimple(n, selector)) return n; return null; },
    matches(selector) { return matchesSimple(this, selector); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    focus() { this.focused = true; },
    scrollIntoView() {},
    click() { dispatchClick(this, 0); },
    classList: { contains(c) { return element.classes.includes(c); }, add() {}, remove() {}, toggle() {} },
  };
  return element;
}

function makePage() {
  const elements = new Map();
  const el = (id) => {
    if (!elements.has(id)) {
      const made = makeElement(id);
      elements.set(id, made);
      if (PARENT[id]) made.parent = el(PARENT[id]);
    }
    return elements.get(id);
  };
  const sandbox = {
    document: {
      getElementById: (id) => el(id),
      createElement: () => makeElement(""),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    window: { addEventListener() {}, matchMedia: () => ({ matches: false }) },
    allScanHistory: [],
    escapeHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    startProcessingState: () => {},
    stopProcessingState: () => {},
    alert: () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(JOB, sandbox);
  vm.runInContext(topLevelFunction(HISTORY, "openSavedScanReport") + "\n", sandbox);
  vm.runInContext(topLevelFunction(LOGIN_JS, "scrollMotion") + "\n", sandbox);
  vm.runInContext(TOOLS_CARD + "\n" + CLOSE_CARD + "\n" + CLOSE_RESTORES + "\n", sandbox);
  return {
    el,
    run: (expr) => vm.runInContext(expr, sandbox),
    setHistory: (entries) => { sandbox.allScanHistory = entries; },
  };
}

// Sign-in, as login.js does it once the scan history has loaded.
function signIn(page, entries) {
  page.setHistory(entries);
  page.run("restoreCurrentJobTarget()");
}

const continueBtn = (page) => page.el("dashboard-continue-btn");

test("sign-in shows Continue; + Add a job hides it at once; a stale Continue click cannot replace the open draft", () => {
  const page = makePage();
  signIn(page, [comparison("scan-a", TITLE_A)]);
  assert.strictEqual(continueBtn(page).hidden, false, "Continue is shown after sign-in with a recoverable comparison");
  pressKey(page, "tool-add"); // + Add a job, from the tools card, by keyboard
  assert.strictEqual(page.el("job-card").hidden, false, "the Discover card is open");
  assert.strictEqual(page.el("job-input-state").hidden, false, "the new draft is open");
  assert.strictEqual(page.el("job-target-empty").hidden, true, "the empty state, which holds the in-card resume button, is hidden");
  assert.strictEqual(continueBtn(page).hidden, true, "Continue leaves with the card, without a manual resync");
  page.el("job-description-input").value = DRAFT;
  const before = page.run("jobState.scanHistoryId");
  dispatchClick(continueBtn(page)); // a stale click on the control
  assert.strictEqual(page.el("job-card").hidden, false, "the card stays open");
  assert.strictEqual(page.el("job-input-state").hidden, false, "the draft stays open");
  assert.strictEqual(page.el("job-description-input").value, DRAFT, "typed text is kept");
  assert.strictEqual(page.run("jobState.scanHistoryId"), before, "no saved comparison replaced the draft");
});

test("the Continue click is refused while the Discover card is open, even when the button still shows", () => {
  const page = makePage();
  signIn(page, [comparison("scan-a", TITLE_A)]);
  pressKey(page, "tool-add"); // the card and a draft are open
  page.el("job-description-input").value = DRAFT;
  continueBtn(page).hidden = false; // a path that did not resync the button leaves it showing
  const before = page.run("jobState.scanHistoryId");
  dispatchClick(continueBtn(page));
  assert.strictEqual(page.el("job-card").hidden, false, "the card stays open");
  assert.strictEqual(page.el("job-input-state").hidden, false, "the draft stays open");
  assert.strictEqual(page.el("job-description-input").value, DRAFT, "typed text is kept");
  assert.strictEqual(page.run("jobState.scanHistoryId"), before, "no saved comparison replaced the draft");
  assert.strictEqual(continueBtn(page).hidden, true, "a refused click hides the button until the card closes");
});

test("valid same-owner recovery still works: keyboard Continue reopens the saved comparison; Close brings the button back", () => {
  const page = makePage();
  signIn(page, [comparison("scan-a", TITLE_A)]);
  pressKey(page, "dashboard-continue-btn");
  assert.strictEqual(page.el("job-card").hidden, false, "the Discover card opens");
  assert.strictEqual(page.run("jobState.scanHistoryId"), "scan-a", "the saved comparison is restored");
  assert.strictEqual(page.run("jobMatchState.hidden"), false, "its match report is shown");
  assert.strictEqual(page.el("job-target-empty").hidden, true, "the empty state is hidden while a job is open");
  assert.strictEqual(continueBtn(page).hidden, true, "Continue leaves while the card is open");
  assert.strictEqual(page.el("job-card-heading").focused, true, "focus moves to the card heading");
  dispatchClick(page.el("job-close-btn"));
  assert.strictEqual(page.el("job-card").hidden, true, "Close hides the card");
  assert.strictEqual(continueBtn(page).hidden, false, "Continue returns when the card closes");
  pressKey(page, "dashboard-continue-btn");
  assert.strictEqual(page.run("jobState.scanHistoryId"), "scan-a", "and reopens the same comparison");
});

test("opening a saved comparison from the history panel also hides the dashboard Continue button", () => {
  const page = makePage();
  signIn(page, [comparison("scan-a", TITLE_A)]);
  assert.strictEqual(continueBtn(page).hidden, false, "Continue is shown first");
  page.run("openSavedScanReport(allScanHistory[0])");
  assert.strictEqual(page.el("job-card").hidden, false, "the card opens from history");
  assert.strictEqual(page.run("jobState.scanHistoryId"), "scan-a", "the comparison is restored");
  assert.strictEqual(continueBtn(page).hidden, true, "Continue does not stay under the open card");
  assert.strictEqual(page.el("job-target-empty").hidden, true, "the empty state is hidden while a job is open");
});

test("account switch: a Continue binding from the previous account cannot open that account's comparison", () => {
  const page = makePage();
  signIn(page, [comparison("scan-a", TITLE_A)]);
  const bindingFromA = continueBtn(page).onclick; // account A's binding, still held after the switch
  signIn(page, []); // account B has no saved comparison
  assert.strictEqual(continueBtn(page).hidden, true, "B's dashboard shows no Continue button");
  const before = page.run("jobState.scanHistoryId");
  bindingFromA.call(continueBtn(page), { type: "click" });
  assert.strictEqual(page.el("job-card").hidden, true, "A's comparison does not open for B");
  assert.strictEqual(page.run("jobState.scanHistoryId"), before, "nothing from A is loaded");
  signIn(page, [comparison("scan-b", TITLE_B)]); // B's own comparison still recovers
  pressKey(page, "dashboard-continue-btn");
  assert.strictEqual(page.run("jobState.scanHistoryId"), "scan-b", "same-owner recovery still works for B");
});

test("a history reload that keeps the comparison (new objects, same id) leaves Continue working", () => {
  const page = makePage();
  signIn(page, [comparison("scan-a", TITLE_A)]);
  // skillScan.js reloads the scan history without re-running restoreCurrentJobTarget: the same comparison arrives as a new object.
  page.setHistory([comparison("scan-a", TITLE_A), comparison("scan-x", TITLE_B)]);
  pressKey(page, "dashboard-continue-btn");
  assert.strictEqual(page.el("job-card").hidden, false, "the card opens");
  assert.strictEqual(page.run("jobState.scanHistoryId"), "scan-a", "the same saved comparison is restored");
});
