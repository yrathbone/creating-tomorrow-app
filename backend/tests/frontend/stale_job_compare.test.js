// Stale job-compare replies (#526). A reply to "Compare my profile" that lands after the member has opened another saved job,
// reopened the job it was sent for, reset the job, or changed account must not change the job now on screen. The same test file
// also checks that a newer request is applied normally. Runs the real jobMatch.js and the real openSavedScanReport() from history.js
// in a bare VM. Every compare reply is held until the test resolves it, so the late-reply order is exact and repeatable. Every name,
// posting and answer is fictional. This checks the page's script behavior with stand-in elements; it is NOT a browser test.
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
const HIDDEN_AT_START = [...PANELS.filter((id) => id !== "job-target-empty"), "job-questions-error", "job-fit-after", "job-skipped-note", "job-compare-error"];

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
  const log = { focus: [], stops: [], fetches: [], pending: [], alerts: [] };
  const els = {};
  const make = (id) => {
    const handlers = {};
    return {
      id, hidden: false, disabled: false, value: "", textContent: "", innerHTML: "", className: "", dataset: {}, style: {}, children: [],
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      scrollIntoView() {}, appendChild() {}, setAttribute() {}, getAttribute: () => null, querySelector: () => null, querySelectorAll: () => [],
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      focus(options) { log.focus.push({ id, options }); },
      matches: () => false,
      fire(type, event = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(event))); },
    };
  };
  const getEl = (id) => {
    if (!els[id]) {
      els[id] = make(id);
      els[id].hidden = HIDDEN_AT_START.includes(id);
    }
    return els[id];
  };

  const sandbox = {
    window: { confirm: () => true },
    document: {
      getElementById: getEl,
      createElement: () => make("created"), createTextNode: () => make("text"), querySelector: () => null, querySelectorAll: () => [],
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
    // Every request is held. The test answers it with answer(), so a reply can land after the member has moved on.
    authedFetch: (url) => {
      log.fetches.push(url);
      const d = deferred();
      log.pending.push({ url, d, done: false });
      return d.promise;
    },
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  const historySource = read("js", "history.js");
  const openSource = historySource.slice(historySource.indexOf("function openSavedScanReport(entry) {"), historySource.indexOf("function renderScanFilter()"));
  vm.runInContext(read("js", "resumeDownload.js") + "\n" + read("js", "evidenceView.js") + "\n" + read("js", "jobMatch.js") + "\n" + openSource, sandbox);
  return { els, getEl, log, sandbox };
}

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const fail = (status, detail) => ({ ok: false, status, json: async () => ({ detail }) });
const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };

// A fictional compare reply for a pasted posting.
function compareReply(label) {
  return ok({
    match_report: { match_level: "Strong", match_rationale: "Rationale for " + label, strengths: [], required_qualification_gaps: [] },
    categories: [],
    questions: [],
    job_title: "Fictional " + label,
    scan_history_id: 901,
    job_fit: null,
  });
}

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

// Sends a compare for a fictional posting. The reply stays pending until answer() is called. Returns the handler's promise.
function submitCompare(w, text) {
  w.getEl("job-description-input").value = text;
  return w.getEl("job-compare-form").fire("submit", { preventDefault() {} });
}

// Everything the member can see or that the page keeps for the job on screen, as plain data.
function snap(w) {
  const state = JSON.parse(vm.runInContext("JSON.stringify({ title: jobState.jobTitle, rationale: jobState.matchReport ? jobState.matchReport.match_rationale : null, scanId: jobState.scanHistoryId, description: jobState.jobDescription })", w.sandbox));
  return {
    ...state,
    visible: PANELS.filter((id) => !w.getEl(id).hidden),
    compareError: w.getEl("job-compare-error").hidden === false,
    focusCount: w.log.focus.length,
    stopCount: w.log.stops.length,
    fetchCount: w.log.fetches.length,
  };
}

const A = savedJob("job-a", "Fictional Job A");
const B = savedJob("job-b", "Fictional Job B");

test("control: a compare reply for the job on screen is applied (match, title, scan record, progress stopped)", async () => {
  const w = world();
  const done = submitCompare(w, "Fictional posting C.");
  answer(w, /job-compare$/, compareReply("Job C"));
  await done;

  const s = snap(w);
  assert.strictEqual(s.title, "Fictional Job C");
  assert.strictEqual(s.rationale, "Rationale for Job C");
  assert.strictEqual(s.scanId, 901);
  assert.ok(s.visible.includes("job-match-state"), "the match is shown for the job the member sent");
  assert.ok(w.log.stops.includes("job-loading-state"), "the progress card stops when the reply is applied");
});

test("a compare reply that lands after opening another saved job is dropped: job B keeps its match, panels and focus", async () => {
  const w = world();
  openSaved(w, B);
  const done = submitCompare(w, "Fictional posting C.");
  openSaved(w, A); // the member opens job A from the saved report list while the compare for the pasted posting is out
  const before = snap(w);
  answer(w, /job-compare$/, compareReply("Job C"));
  await done;

  const after = snap(w);
  assert.strictEqual(before.title, "Fictional Job A");
  assert.strictEqual(after.title, "Fictional Job A", "the job on screen does not change");
  assert.strictEqual(after.rationale, "Rationale for job-a", "job C's match must not replace job A's");
  assert.strictEqual(after.scanId, "job-a");
  assert.deepStrictEqual(after.visible, before.visible, "job A's panels must not change");
  assert.strictEqual(after.focusCount, before.focusCount, "a late reply must not move focus");
  assert.strictEqual(after.stopCount, before.stopCount, "a late reply must not stop the progress card");
  assert.strictEqual(after.fetchCount, before.fetchCount, "a late reply must not start another request");
  assert.strictEqual(after.compareError, false);
});

test("a compare failure that lands after opening another saved job shows no error and does not move the member", async () => {
  const w = world();
  openSaved(w, B);
  const done = submitCompare(w, "Fictional posting C.");
  openSaved(w, A);
  const before = snap(w);
  answer(w, /job-compare$/, fail(503, "The compare step failed. Please try again."));
  await done;

  const after = snap(w);
  assert.deepStrictEqual(after.visible, before.visible, "job A's panels must not change");
  assert.strictEqual(after.compareError, false, "job C's error must not appear on job A");
  assert.strictEqual(after.title, "Fictional Job A");
  assert.strictEqual(after.rationale, "Rationale for job-a");
  assert.strictEqual(after.focusCount, before.focusCount, "a late failure must not move focus");
  assert.deepStrictEqual(w.log.alerts, [], "no alert for a reply that is no longer for this job");
});

test("a compare reply sent for a job, then the same job reopened from the saved list, is not applied", async () => {
  const w = world();
  // Job A is open, then the member pastes a posting for the same role and sends it (Add a job is pressed first).
  openSaved(w, A);
  w.getEl("job-target-add-btn").fire("click", {});
  const done = submitCompare(w, "Fictional posting for job A, pasted again.");
  openSaved(w, A); // the same saved job, opened again while the compare is out
  const before = snap(w);
  answer(w, /job-compare$/, compareReply("Job C"));
  await done;

  const after = snap(w);
  assert.strictEqual(after.rationale, "Rationale for job-a", "the reopened job keeps its own match");
  assert.strictEqual(after.title, "Fictional Job A");
  assert.deepStrictEqual(after.visible, before.visible);
  assert.strictEqual(after.focusCount, before.focusCount);
});

test("a compare reply that lands after the account changes is dropped", async () => {
  const w = world();
  const done = submitCompare(w, "Fictional posting C.");
  w.sandbox.currentPageOwnerSub = () => "synthetic-owner-b";
  const before = snap(w);
  answer(w, /job-compare$/, compareReply("Job C"));
  await done;

  const after = snap(w);
  assert.strictEqual(after.title, before.title, "a reply for account A must not change account B's page");
  assert.strictEqual(after.rationale, null, "no match from account A is shown to account B");
  assert.deepStrictEqual(after.visible, before.visible);
  assert.strictEqual(after.focusCount, before.focusCount);
});

test("a compare reply that lands after the job is reset is dropped and the empty state stays", async () => {
  const w = world();
  const done = submitCompare(w, "Fictional posting C.");
  vm.runInContext("resetJobTarget()", w.sandbox);
  const before = snap(w);
  answer(w, /job-compare$/, compareReply("Job C"));
  await done;

  const after = snap(w);
  assert.strictEqual(after.rationale, null, "a reset job has no match");
  assert.strictEqual(after.title, "");
  assert.deepStrictEqual(after.visible, before.visible, "the panels after reset must not change");
  assert.strictEqual(after.focusCount, before.focusCount);
});

test("a compare started after a switch is applied normally: the stale-reply rule does not block a newer request", async () => {
  const w = world();
  openSaved(w, B);
  const done = submitCompare(w, "Fictional posting C.");
  answer(w, /job-compare$/, compareReply("Job C"));
  await done;

  const s = snap(w);
  assert.strictEqual(s.title, "Fictional Job C");
  assert.strictEqual(s.rationale, "Rationale for Job C");
  assert.ok(s.visible.includes("job-match-state"));
});

test("an older compare reply, after a newer compare started, does not stop or replace the newer progress card", async () => {
  const w = world();
  const first = submitCompare(w, "Fictional posting one.");
  openSaved(w, B); // the first compare is now stale
  const second = submitCompare(w, "Fictional posting two."); // the newer compare is still loading
  const atStale = snap(w);
  answer(w, /job-compare$/, compareReply("Job One")); // the first request answers first
  await first;

  const afterStale = snap(w);
  assert.strictEqual(afterStale.rationale, "Rationale for job-b", "the stale reply does not replace job B");
  assert.ok(afterStale.visible.includes("job-loading-state"), "the newer compare's progress card is still showing");
  assert.strictEqual(afterStale.stopCount, atStale.stopCount, "the stale reply must not stop the newer progress card");
  assert.strictEqual(afterStale.focusCount, atStale.focusCount);

  answer(w, /job-compare$/, compareReply("Job Two"));
  await second;
  const finalState = snap(w);
  assert.strictEqual(finalState.rationale, "Rationale for Job Two", "the newer reply is applied");
  assert.strictEqual(finalState.title, "Fictional Job Two");
});

test("a failed older compare, after a newer compare started, shows no error on the newer request", async () => {
  const w = world();
  const first = submitCompare(w, "Fictional posting one.");
  openSaved(w, B);
  const second = submitCompare(w, "Fictional posting two.");
  answer(w, /job-compare$/, fail(500, "The compare step failed."));
  await first;

  assert.strictEqual(snap(w).compareError, false, "the stale failure must not show an error on the newer request");
  assert.ok(snap(w).visible.includes("job-loading-state"), "the newer request is still loading");
  answer(w, /job-compare$/, compareReply("Job Two"));
  await second;
  assert.strictEqual(snap(w).rationale, "Rationale for Job Two");
});
