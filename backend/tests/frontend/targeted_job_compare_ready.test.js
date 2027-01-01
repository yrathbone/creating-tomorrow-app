// Targeted job comparison: when the page may show a comparison as Ready (#617, Phase B). A comparison is Ready only for HTTP 200 with a
// saved scan identity (an integer the server assigns) and a match report that has a rationale. A second submit of the same posting while
// it is being compared sends no second request, and a later submit retires an earlier reply, so an older reply cannot replace a newer one.
// Runs the real jobMatch.js in a bare VM with stand-in page elements, as targeted_download_confirmation.test.js does (#616). Every name,
// posting, account, and score is fictional. This checks script behavior with stand-in elements; it is NOT a browser test.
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
const COMPARE = /\/api\/career\/job-compare$/;
const POSTING_A = "Fictional posting A: front desk coordinator at a fictional clinic.";
const POSTING_B = "Fictional posting B: retail shift lead at a fictional store.";

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

function world() {
  const log = { pending: [], summaries: 0 };
  const els = {};
  const make = (id) => ({
    id,
    hidden: PANELS.includes(id) && id !== "job-target-empty",
    disabled: false, value: "", textContent: "", innerHTML: "", className: "", dataset: {}, style: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    scrollIntoView() {}, appendChild() {}, append() {}, setAttribute() {}, getAttribute: () => null, querySelector: () => null,
    querySelectorAll: () => [], remove() {}, focus() {}, matches: () => false,
    handlers: {},
    addEventListener(type, fn) { (this.handlers[type] = this.handlers[type] || []).push(fn); },
    fire(type, event = {}) { return Promise.all((this.handlers[type] || []).map((fn) => fn(event))); },
  });
  const getEl = (id) => (els[id] = els[id] || make(id));
  const state = { owner: "fictional-owner-a" };
  const sandbox = {
    window: { confirm: () => true, addEventListener() {} },
    document: {
      getElementById: getEl,
      createElement: (tag) => make("created-" + tag),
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
    updateDashboardSummary() { log.summaries += 1; },
    allScanHistory: [], allResumeVersions: [],
    formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    currentPageOwnerSub: () => state.owner,
    // Every request is held. The test answers it, so a reply can land after the member has moved on.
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
  return { getEl, log, sandbox, state, jobState: () => sandbox.__jobState };
}

const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
const status = (code, body) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body, blob: async () => ({}) });
const ok = (body) => status(200, body);

// Answers the oldest (default) or newest held request whose URL matches.
function answer(w, pattern, reply, which = "oldest") {
  const open = w.log.pending.filter((p) => !p.done && pattern.test(p.url));
  const next = which === "newest" ? open[open.length - 1] : open[0];
  assert.ok(next, "expected a pending request matching " + pattern);
  next.done = true;
  next.d.resolve(reply);
  return flush();
}
const compares = (w) => w.log.pending.filter((p) => COMPARE.test(p.url)).length;
const readyShown = (w) => w.getEl("job-match-state").hidden === false;
const errorShown = (w) => w.getEl("job-compare-error").hidden === false;

function submit(w, posting) {
  w.getEl("job-description-input").value = posting;
  return w.getEl("job-compare-form").fire("submit", { preventDefault() {} });
}

// A finished comparison, shaped as backend/career/routes.py job_compare returns it (fictional).
function finished(rationale, scanId = 101) {
  return {
    job_title: "Fictional Role",
    match_report: { match_level: "Average", match_rationale: rationale, strengths: [], required_qualification_gaps: [], requirements_met: [] },
    categories: [], questions: [], job_fit: null, scan_history_id: scanId, opportunity_id: null,
  };
}

// ---- #617 B: a comparison is Ready only when it is a finished, saved result ---------------------------------------------

test("#617 B1 a second submit of the same posting while it is being compared sends no second request", async () => {
  const w = world();
  const first = submit(w, POSTING_A);
  await flush();
  const second = submit(w, POSTING_A);
  await flush();
  assert.equal(compares(w), 1, "one comparison request is sent");
  await answer(w, COMPARE, ok(finished("Rationale A", 101)));
  await first;
  await second;
  assert.equal(w.jobState().scanHistoryId, 101, "the one reply is shown");
  assert.equal(compares(w), 1);
});

test("#617 B2 a later submit retires an earlier reply, so the older reply cannot replace the newer one", async () => {
  const w = world();
  const a = submit(w, POSTING_A);
  await flush();
  const b = submit(w, POSTING_B);
  await flush();
  assert.equal(compares(w), 2, "fixture: a different posting is sent while the first is out");
  await answer(w, COMPARE, ok(finished("Rationale B", 202)), "newest");
  await b;
  await answer(w, COMPARE, ok(finished("Rationale A", 101)), "oldest");
  await a;
  assert.equal(w.jobState().matchReport.match_rationale, "Rationale B", "the newer comparison stays on the page");
  assert.equal(w.jobState().scanHistoryId, 202);
});

test("#617 B3 HTTP 202 with a plausible body is not Ready, and nothing is saved from it", async () => {
  const w = world();
  const p = submit(w, POSTING_A);
  await flush();
  await answer(w, COMPARE, status(202, finished("Rationale A", 101)));
  await p;
  assert.equal(readyShown(w), false, "the comparison is not shown as ready");
  assert.equal(w.jobState().scanHistoryId, null, "no saved scan is kept from a pending reply");
  assert.ok(!w.jobState().matchReport, "no report is kept from a pending reply");
  assert.equal(errorShown(w), true, "the person is told to try again");
  assert.equal(compares(w), 1, "no automatic retry is sent");
});

test("#617 B4 a 200 reply with no saved scan identity is not Ready", async () => {
  const w = world();
  const p = submit(w, POSTING_A);
  await flush();
  const body = finished("Rationale A", 101);
  delete body.scan_history_id;
  await answer(w, COMPARE, ok(body));
  await p;
  assert.equal(readyShown(w), false);
  assert.equal(w.jobState().scanHistoryId, null);
  assert.equal(errorShown(w), true);
});

for (const [label, report] of [
  ["an empty match report", {}],
  ["a match report with an empty rationale", { match_level: "Average", match_rationale: "   ", strengths: [], required_qualification_gaps: [] }],
  ["a match report that is not an object", "Average"],
]) {
  test("#617 B5 a 200 reply with " + label + " is not Ready", async () => {
    const w = world();
    const p = submit(w, POSTING_A);
    await flush();
    await answer(w, COMPARE, ok({ match_report: report, categories: [], questions: [], scan_history_id: 101 }));
    await p;
    assert.equal(readyShown(w), false);
    assert.equal(w.jobState().scanHistoryId, null);
    assert.equal(errorShown(w), true);
  });
}

test("#617 B6 control: a finished 200 reply with a saved scan identity is Ready", async () => {
  const w = world();
  const p = submit(w, POSTING_A);
  await flush();
  await answer(w, COMPARE, ok(finished("Rationale A", 101)));
  await p;
  assert.equal(readyShown(w), true);
  assert.equal(w.jobState().scanHistoryId, 101);
  assert.equal(w.jobState().matchReport.match_rationale, "Rationale A");
  assert.equal(errorShown(w), false);
});

test("#617 B7 control: a refusal shows a message, sends no automatic retry, and a new submit is sent once", async () => {
  const w = world();
  const first = submit(w, POSTING_A);
  await flush();
  await answer(w, COMPARE, status(503, { detail: "Not ready." }));
  await first;
  assert.equal(readyShown(w), false);
  assert.equal(errorShown(w), true);
  assert.equal(compares(w), 1, "no automatic retry");
  const again = submit(w, POSTING_A);
  await flush();
  assert.equal(compares(w), 2, "a new submit after a refusal is sent");
  await answer(w, COMPARE, ok(finished("Rationale A", 101)), "newest");
  await again;
  assert.equal(readyShown(w), true);
  assert.equal(w.jobState().scanHistoryId, 101);
});

test("#617 B8 a 200 reply whose body is not JSON is not Ready, and the member is told the save is unconfirmed (#618 item 4)", async () => {
  const w = world();
  const p = submit(w, POSTING_A);
  await flush();
  await answer(w, COMPARE, { ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected end of JSON input"); }, blob: async () => ({}) });
  await p;
  assert.equal(readyShown(w), false);
  // (#618) An unreadable 2xx reply may still have saved the comparison, so it is an uncertain outcome, not a confirmed failure.
  assert.equal(w.getEl("job-compare-error").textContent, "We couldn’t confirm whether this job comparison was saved. Check your saved results before trying again.");
});
