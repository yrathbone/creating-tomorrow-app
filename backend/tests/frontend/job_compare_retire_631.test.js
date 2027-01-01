// Job comparison still out when the draft changes (#631, N11 and N12). A comparison still out when the member closes the Discover card, starts
// a new draft (Add a job), or cancels the draft is retired: its reply, error, progress and focus are dropped, so a late answer never appears
// under a newer draft, and it never moves focus. A new comparison from the new draft still shows its own result.
// Runs the real frontend/career/js/jobMatch.js in a bare VM with stand-in page elements and a scripted authedFetch. Synthetic fixtures only:
// no network, no AI call, no saved data. The Close button lives in login.js, which is not run here, so Close is checked by its wiring.
// Run:  node --test backend/tests/frontend/job_compare_retire_631.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const SOURCE = fs.readFileSync(path.join(CAREER, "js", "jobMatch.js"), "utf8");
const LOGIN = fs.readFileSync(path.join(CAREER, "login.js"), "utf8");

const REPORT_A = { match_level: "Partial", match_rationale: "Synthetic comparison of the first posting.", strengths: [], required_qualification_gaps: [] };
const REPORT_B = { match_level: "Strong", match_rationale: "Synthetic comparison of the second posting.", strengths: [], required_qualification_gaps: [] };
const finished = (report, scanId) => ({
  ok: true, status: 200,
  json: async () => ({ scan_history_id: scanId, match_report: report, questions: [], categories: [], job_fit: null, job_title: "Fictional Role" }),
});

function makeWorld() {
  const created = [];
  const byId = {};
  const requests = [];
  const focusLog = [];
  const state = { account: "member-a" };
  const element = (tag, id = "") => {
    const handlers = {};
    return {
      tagName: tag, id, hidden: false, value: "", textContent: "", innerHTML: "", className: "", dataset: {}, style: {}, children: [], disabled: false,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      fire(type, ev = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(ev))); },
      appendChild(c) { this.children.push(c); return c; },
      setAttribute() {}, removeAttribute() {}, getAttribute: () => null, querySelector: () => null, querySelectorAll: () => [],
      focus() { focusLog.push(id); }, scrollIntoView() {}, remove() {}, matches: () => false, closest: () => null, click() {},
    };
  };
  const document = {
    getElementById(id) { return (byId[id] = byId[id] || element("div", id)); },
    createElement(tag) { const el = element(tag); created.push(el); return el; },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const sandbox = {
    document, console, setTimeout, clearTimeout, JSON,
    currentPageOwnerSub: () => state.account,
    startProcessingState() {}, stopProcessingState() {}, // defined by the page's other scripts; not under test here
    authedFetch: (url, opts) => new Promise((resolve, reject) => {
      requests.push({ url, body: JSON.parse(opts.body), resolve, reject });
    }),
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox);
  return {
    requests, focusLog,
    run: (code) => vm.runInContext(code, sandbox),
    el: (id) => document.getElementById(id),
    settle: () => new Promise((r) => setImmediate(r)),
    // Types the posting and presses the comparison button: returns the page's promise for that submit.
    submit(text) {
      document.getElementById("job-description-input").value = text;
      return document.getElementById("job-compare-form").fire("submit", { preventDefault() {} });
    },
    reply: (i, response) => requests[i].resolve(response),
    shown: () => ({ matchReport: vm.runInContext("jobState.matchReport", sandbox), stateHidden: document.getElementById("job-match-state").hidden }),
  };
}

test("N11: a comparison still out when Add a job is pressed does not show its result under the new draft, and moves no focus", async () => {
  const w = makeWorld();
  const first = w.submit("Posting A: the first synthetic job.");
  w.el("job-target-add-btn").fire("click", {});
  const mark = w.focusLog.length;
  w.reply(0, finished(REPORT_A, 11));
  await first;
  assert.strictEqual(w.el("job-match-state").hidden, true, "the old result is not shown");
  assert.strictEqual(w.el("job-input-state").hidden, false, "the new draft stays on screen");
  assert.strictEqual(w.run("jobState.matchReport"), null, "no result is written for the new draft");
  assert.strictEqual(w.focusLog.length, mark, "the late reply moves no focus");
});

test("N11: a comparison still out when the draft is cancelled does not appear on the empty tile", async () => {
  const w = makeWorld();
  const first = w.submit("Posting A: the first synthetic job.");
  w.el("job-cancel-btn").fire("click", {});
  w.reply(0, finished(REPORT_A, 12));
  await first;
  assert.strictEqual(w.el("job-match-state").hidden, true);
  assert.strictEqual(w.el("job-target-empty").hidden, false, "the empty tile stays on screen");
  assert.strictEqual(w.run("jobState.matchReport"), null);
});

test("N12: a late reply for the first job never appears under the second job's draft; the second job's own reply does", async () => {
  const w = makeWorld();
  const first = w.submit("Posting A: the first synthetic job.");
  w.el("job-target-add-btn").fire("click", {});
  const second = w.submit("Posting B: the second synthetic job.");
  w.reply(0, finished(REPORT_A, 21)); // the first job's answer arrives late
  await first;
  assert.strictEqual(w.run("jobState.matchReport"), null, "the first job's answer is not applied");
  assert.strictEqual(w.el("job-match-state").hidden, true);
  w.reply(1, finished(REPORT_B, 22));
  await second;
  assert.deepStrictEqual(w.run("jobState.matchReport"), REPORT_B, "the second job's own answer is shown");
  assert.strictEqual(w.el("job-match-state").hidden, false);
});

test("control: a comparison that is not interrupted still shows its result", async () => {
  const w = makeWorld();
  const first = w.submit("Posting A: the first synthetic job.");
  w.reply(0, finished(REPORT_A, 31));
  await first;
  assert.deepStrictEqual(w.run("jobState.matchReport"), REPORT_A);
  assert.strictEqual(w.el("job-match-state").hidden, false);
});

test("N11: the Close button retires a comparison that is still out (wiring in login.js)", () => {
  const handler = LOGIN.slice(LOGIN.indexOf('document.getElementById("job-close-btn")'));
  assert.match(handler.slice(0, 600), /retireJobComparison\(\)/, "Close calls the retirement the comparison checks");
  const retire = SOURCE.slice(SOURCE.indexOf("function retireJobComparison"));
  // #632: the serial moved here before, which also discarded builds for an earlier comparison. Retirement now frees only the comparison still out.
  assert.doesNotMatch(retire.slice(0, 400), /jobCompareSerial \+= 1;/, "retirement does not move the shared serial (#632)");
  assert.match(retire.slice(0, 400), /jobCompareInFlight = null;/, "retirement frees the same posting for a new comparison");
});
