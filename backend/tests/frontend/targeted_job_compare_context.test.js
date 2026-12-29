// Targeted job comparison: the same-posting guard is bound to the verified account, the job generation and the request (#618, item 1).
// A posting may be sent again once the job on screen, the verified account, or the page lock has changed. A retired reply can never show,
// replace, or release the newer request. Runs the real jobMatch.js in a bare VM with stand-in page elements, as the other targeted tests
// do; this is NOT a browser test. Every name, posting, account, and score is fictional.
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
  const log = { pending: [] };
  const els = {};
  const windowHandlers = {};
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
    window: {
      confirm: () => true,
      addEventListener(type, fn) { (windowHandlers[type] = windowHandlers[type] || []).push(fn); },
    },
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
    updateDashboardSummary() {},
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
  return {
    getEl, log, sandbox, state,
    jobState: () => sandbox.__jobState,
    // The page lock: the owner is gone and the page's lock listeners run, as the real ct:page-locked event does.
    lock() {
      state.owner = null;
      (windowHandlers["ct:page-locked"] || []).forEach((fn) => fn({}));
    },
    // The job on screen changes (a saved job is opened, reopened, or reset). This is the real retirement function.
    changeJob() { vm.runInContext("retireJobTarget()", sandbox); },
  };
}

const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
const reply = (code, body) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body, blob: async () => ({}) });
const ok = (body) => reply(200, body);

// Answers the oldest (default) or newest held request whose URL matches.
function answer(w, pattern, body, which = "oldest") {
  const open = w.log.pending.filter((p) => !p.done && pattern.test(p.url));
  const next = which === "newest" ? open[open.length - 1] : open[0];
  assert.ok(next, "expected a pending request matching " + pattern);
  next.done = true;
  next.d.resolve(body);
  return flush();
}
const compares = (w) => w.log.pending.filter((p) => COMPARE.test(p.url)).length;

function submit(w, posting) {
  w.getEl("job-description-input").value = posting;
  return w.getEl("job-compare-form").fire("submit", { preventDefault() {} });
}

// A finished comparison, shaped as backend/career/routes.py job_compare returns it (fictional).
function finished(rationale, scanId) {
  return {
    job_title: "Fictional Role",
    match_report: { match_level: "Average", match_rationale: rationale, strengths: [], required_qualification_gaps: [], requirements_met: [] },
    categories: [], questions: [], job_fit: null, scan_history_id: scanId, opportunity_id: null,
  };
}

// ---- #618 item 1: the same-posting guard is bound to the owner, the job generation, and the request --------------------------

test("#618 1a after the job on screen changes, the same posting is sent again, and the retired reply cannot replace the newer one", async () => {
  const w = world();
  const first = submit(w, POSTING_A);
  await flush();
  w.changeJob();
  const second = submit(w, POSTING_A);
  await flush();
  assert.equal(compares(w), 2, "the same posting is sent again once the job has changed");
  await answer(w, COMPARE, ok(finished("Rationale new", 202)), "newest");
  await second;
  assert.equal(w.jobState().scanHistoryId, 202, "the newer comparison is shown");
  await answer(w, COMPARE, ok(finished("Rationale old", 201)), "oldest");
  await first;
  assert.equal(w.jobState().scanHistoryId, 202, "the retired reply does not replace the newer one");
  assert.equal(w.jobState().matchReport.match_rationale, "Rationale new");
});

test("#618 1b after the verified account changes, the same posting is sent again", async () => {
  const w = world();
  const first = submit(w, POSTING_A);
  await flush();
  w.state.owner = "fictional-owner-b";
  const second = submit(w, POSTING_A);
  await flush();
  assert.equal(compares(w), 2, "a different verified account is sent its own comparison");
  await answer(w, COMPARE, ok(finished("Rationale for owner B", 302)), "newest");
  await second;
  await answer(w, COMPARE, ok(finished("Rationale for owner A", 301)), "oldest");
  await first;
  assert.equal(w.jobState().scanHistoryId, 302, "the earlier account's reply is not shown");
});

test("#618 1c after a page lock and a same-owner sign-in, the same posting is sent again, and the earlier reply is dropped", async () => {
  const w = world();
  const first = submit(w, POSTING_A);
  await flush();
  w.lock();
  w.state.owner = "fictional-owner-a";
  const second = submit(w, POSTING_A);
  await flush();
  assert.equal(compares(w), 2, "a same-owner sign-in after a lock is sent again");
  await answer(w, COMPARE, ok(finished("Rationale after sign-in", 402)), "newest");
  await second;
  await answer(w, COMPARE, ok(finished("Rationale before lock", 401)), "oldest");
  await first;
  assert.equal(w.jobState().scanHistoryId, 402, "the reply started before the lock does not replace the newer one");
});

test("#618 1d after a lock and a same-owner sign-in, a repeat submit in the same context sends nothing new while the new request is out", async () => {
  const w = world();
  const first = submit(w, POSTING_A);
  await flush();
  w.lock();
  w.state.owner = "fictional-owner-a";
  const second = submit(w, POSTING_A);
  await flush();
  const third = submit(w, POSTING_A);
  await flush();
  assert.equal(compares(w), 2, "a repeat submit in the same context sends nothing new");
  await answer(w, COMPARE, ok(finished("Rationale current", 502)), "newest");
  await second;
  await third;
  await answer(w, COMPARE, ok(finished("Rationale retired", 501)), "oldest");
  await first;
  assert.equal(w.jobState().scanHistoryId, 502);
});

test("#618 1e control: a retired request that finishes after a newer request is out does not release that newer guard", async () => {
  const w = world();
  const first = submit(w, POSTING_A);
  await flush();
  w.changeJob();
  const second = submit(w, POSTING_B);
  await flush();
  assert.equal(compares(w), 2, "the newer posting is sent");
  await answer(w, COMPARE, ok(finished("Rationale retired", 601)), "oldest");
  await first;
  const third = submit(w, POSTING_B);
  await flush();
  assert.equal(compares(w), 2, "the retired reply did not release the guard held for the newer request");
  await answer(w, COMPARE, ok(finished("Rationale current B", 602)), "newest");
  await second;
  await third;
  assert.equal(w.jobState().scanHistoryId, 602);
  assert.equal(w.jobState().matchReport.match_rationale, "Rationale current B");
});

test("#618 1f control: an error from a retired request is not shown after a newer comparison has started", async () => {
  const w = world();
  const first = submit(w, POSTING_A);
  await flush();
  w.changeJob();
  const second = submit(w, POSTING_B);
  await flush();
  await answer(w, COMPARE, reply(500, { detail: "Fictional server error" }), "oldest");
  await first;
  assert.equal(w.getEl("job-compare-error").hidden, true, "the retired error is not shown");
  await answer(w, COMPARE, ok(finished("Rationale current B", 701)), "newest");
  await second;
  assert.equal(w.jobState().scanHistoryId, 701);
});
