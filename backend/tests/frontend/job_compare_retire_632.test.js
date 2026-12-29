// Closing the Discover card retires only the comparison still out (#632, follow-up to #631 N11). Before this fix, the retirement moved the shared
// comparison serial, so a build or download started for an earlier comparison was discarded when the card closed, even though no comparison
// was pending. Runs the real frontend/career/js/jobMatch.js in a bare VM with stand-in page elements and a scripted authedFetch. Synthetic
// fixtures only: no network, no AI call, no saved data. The Close button lives in login.js and is checked by its wiring.
// Run:  node --test backend/tests/frontend/job_compare_retire_632.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const SOURCE = fs.readFileSync(path.join(CAREER, "js", "jobMatch.js"), "utf8");

const REPORT_A = { match_level: "Partial", match_rationale: "Synthetic comparison of the first posting.", strengths: [], required_qualification_gaps: [] };
const REPORT_B = { match_level: "Strong", match_rationale: "Synthetic comparison of the second posting.", strengths: [], required_qualification_gaps: [] };
const finished = (report, scanId) => ({
  ok: true, status: 200,
  json: async () => ({ scan_history_id: scanId, match_report: report, questions: [], categories: [], job_fit: null, job_title: "Fictional Role" }),
});

function makeWorld() {
  const byId = {};
  const requests = [];
  const stopped = [];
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
      focus() {}, scrollIntoView() {}, remove() {}, matches: () => false, closest: () => null, click() {},
    };
  };
  const document = {
    getElementById(id) { return (byId[id] = byId[id] || element("div", id)); },
    createElement(tag) { return element(tag); },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const sandbox = {
    document, console, setTimeout, clearTimeout, JSON,
    currentPageOwnerSub: () => state.account,
    startProcessingState() {},
    stopProcessingState(el) { stopped.push(el && el.id); }, // defined by the page's other scripts; recorded here
    authedFetch: (url, opts) => new Promise((resolve, reject) => {
      requests.push({ url, body: JSON.parse(opts.body), resolve, reject });
    }),
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox);
  return {
    requests, stopped,
    run: (code) => vm.runInContext(code, sandbox),
    el: (id) => document.getElementById(id),
    submit(text) {
      document.getElementById("job-description-input").value = text;
      return document.getElementById("job-compare-form").fire("submit", { preventDefault() {} });
    },
    reply: (i, response) => requests[i].resolve(response),
  };
}

// A comparison that finished: a build for it would take this snapshot.
async function finishedComparison(w, scanId) {
  const first = w.submit("Posting A: the first synthetic job.");
  w.reply(w.requests.length - 1, finished(REPORT_A, scanId));
  await first;
  assert.deepStrictEqual(w.run("jobState.matchReport"), REPORT_A, "control: the comparison is shown");
  w.run("globalThis.__earlierBuild = jobRequestSnapshot('member-a')");
  w.stopped.length = 0; // the submit itself stopped the build card; only what Close does is checked below
}

test("Close with no comparison out keeps an earlier comparison's build guard current", async () => {
  const w = makeWorld();
  await finishedComparison(w, 51);
  w.run("retireJobComparison()"); // what the Close button runs
  assert.strictEqual(w.run("jobRequestIsCurrent(globalThis.__earlierBuild)"), true,
    "a build started for the finished comparison is not discarded by closing the card");
});

test("Add a job makes a build started for the draft being left not current, so it is not shown under the new draft", async () => {
  const w = makeWorld();
  await finishedComparison(w, 54);
  w.el("job-target-add-btn").fire("click", {});
  assert.strictEqual(w.run("jobRequestIsCurrent(globalThis.__earlierBuild)"), false,
    "the build for the draft left behind does not show under the new draft");
});

test("Cancel makes a build started for the cancelled draft not current, so it is not shown on the empty tile", async () => {
  const w = makeWorld();
  await finishedComparison(w, 55);
  w.el("job-cancel-btn").fire("click", {});
  assert.strictEqual(w.run("jobRequestIsCurrent(globalThis.__earlierBuild)"), false,
    "the build for the cancelled draft does not show on the empty tile");
});

test("Close with no comparison out does not stop the loading card of another step", async () => {
  const w = makeWorld();
  await finishedComparison(w, 52);
  w.run("retireJobComparison()");
  assert.deepStrictEqual(w.stopped, [], "nothing is stopped when no comparison is out");
});

test("Close while a comparison is out retires it, stops its loading card, and frees the same posting", async () => {
  const w = makeWorld();
  const first = w.submit("Posting A: the first synthetic job.");
  w.stopped.length = 0;
  w.run("retireJobComparison()"); // what the Close button runs
  assert.deepStrictEqual(w.stopped, ["job-loading-state"], "the comparison's own loading card stops");
  w.reply(0, finished(REPORT_A, 53));
  await first;
  assert.strictEqual(w.run("jobState.matchReport"), null, "the retired comparison's reply is not shown");
  assert.strictEqual(w.el("job-match-state").hidden, true);
  w.submit("Posting A: the first synthetic job.");
  assert.strictEqual(w.requests.length, 2, "the same posting can be sent again after Close");
});

test("the retirement moves no shared serial and frees only the comparison in flight (wiring)", () => {
  const start = SOURCE.indexOf("function retireJobComparison");
  const body = SOURCE.slice(start, SOURCE.indexOf("\n}\n", start) + 3);
  assert.doesNotMatch(body, /jobCompareSerial \+= 1;/, "retirement does not move the serial that builds and downloads check");
  assert.match(body, /jobCompareInFlight = null;/, "retirement frees the comparison still out");
  assert.match(body, /if \(!jobCompareInFlight\) return;/, "retirement does nothing when no comparison is out");
});
