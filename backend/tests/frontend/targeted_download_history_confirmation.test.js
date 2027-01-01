// Download confirmation from the resume history page, and the HTTP 200 rule for the confirmation reply (#617, Phase A).
// A confirmation is written to the page only when it is HTTP 200 with a well-formed time (#616), it belongs to the account that
// downloaded the file (#614), and the page still shows that same version (#614, #615). The history page's download (history.js) must meet
// those rules too, and the job page's own result generation must not block a history mark, because the history page shows no job result.
// Runs the real resumeDownload.js, evidenceView.js, jobMatch.js and history.js in a bare VM with stand-in page elements. Every name,
// account, and time is fictional. This checks script behavior with stand-in elements; it is NOT a browser test.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");
const DOWNLOAD = /\/api\/career\/resume-versions\/\d+\/download\?/;
const CONFIRM_5 = /\/api\/career\/resume-versions\/5\/downloaded$/;
const CONFIRMED = "2026-12-26T02:00:00.123456+00:00";

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

function stubElement(id) {
  return {
    id, hidden: false, disabled: false, value: "", textContent: "", innerHTML: "", className: "", dataset: {}, style: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, getAttribute: () => null, appendChild() {}, append() {}, remove() {}, focus() {},
    addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], matches: () => false, scrollIntoView() {}, click() {},
  };
}

// A page on the resume history view for fictional account A. Requests are held until the test answers them.
function historyWorld() {
  const log = { pending: [], summaries: 0 };
  const state = { owner: "fictional-owner-a" };
  const sandbox = {
    window: { addEventListener() {}, confirm: () => true },
    document: {
      getElementById: (id) => stubElement(id),
      createElement: (tag) => stubElement("created-" + tag),
      createTextNode: () => ({}),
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
    allScanHistory: [],
    formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    currentPageOwnerSub: () => state.owner,
    authedFetch: (url, init) => {
      const d = deferred();
      log.pending.push({ url, method: (init && init.method) || "GET", d, done: false });
      return d.promise;
    },
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext([read("js", "resumeDownload.js"), read("js", "evidenceView.js"), read("js", "jobMatch.js"), read("js", "history.js")].join("\n"), sandbox);
  // history.js declares allResumeVersions with let, so the fixture is set inside the page's own scope.
  vm.runInContext("allResumeVersions = [{ id: 5, downloaded_at: null, resume_data: {} }, { id: 6, downloaded_at: null, resume_data: {} }]", sandbox);
  return { log, sandbox, state };
}

const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
const ok = (body) => ({ ok: true, status: 200, json: async () => body, blob: async () => ({ tag: "fictional" }) });
const status = (code, body) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body, blob: async () => ({ tag: "fictional" }) });

function answer(w, pattern, reply) {
  const next = w.log.pending.find((p) => !p.done && pattern.test(p.url));
  assert.ok(next, "expected a pending request matching " + pattern);
  next.done = true;
  next.d.resolve(reply);
  return flush();
}
const confirmations = (w, pattern = CONFIRM_5) => w.log.pending.filter((p) => pattern.test(p.url)).length;
const entryValue = (w, id) => vm.runInContext("(allResumeVersions.find((r) => r.id === " + id + ") || {}).downloaded_at", w.sandbox);

// The history page's own download of version id (history.js downloadResumeVersion). The file is saved, and the mark is sent.
async function historyDownload(w, id = 5) {
  const pending = vm.runInContext(
    "downloadResumeVersion({ id: " + id + ", resume_data: {} }, \"Fictional Candidate\", \"classic\", \"Fictional Role\")", w.sandbox);
  await answer(w, DOWNLOAD, ok({}));
  await pending;
  await flush();
}

// ---- #617 A1: a history-page download is confirmed for its own version, on its own account ---------------------------------

test("#617 A1 a history-page download sends one confirmation for its exact version and shows the server's time", async () => {
  const w = historyWorld();
  await historyDownload(w, 5);
  assert.equal(confirmations(w), 1, "one confirmation is sent for version 5");
  await answer(w, CONFIRM_5, ok({ downloaded_at: CONFIRMED }));
  assert.equal(entryValue(w, 5), CONFIRMED, "version 5 shows the server's time");
  assert.equal(entryValue(w, 6), null, "version 6 is untouched");
  assert.equal(w.log.summaries, 1, "the dashboard is refreshed once");
});

test("#617 A1 control: a history confirmation for an account that has since changed writes nothing", async () => {
  const w = historyWorld();
  await historyDownload(w, 5);
  assert.equal(confirmations(w), 1, "fixture: the confirmation is sent before the account changes");
  w.state.owner = "fictional-owner-b";
  await answer(w, CONFIRM_5, ok({ downloaded_at: CONFIRMED }));
  assert.equal(entryValue(w, 5), null, "no time is written under another account");
  assert.equal(w.log.summaries, 0, "the dashboard of the other account is not refreshed");
});

test("#617 A1 control: a history confirmation that lands after the page is locked writes nothing", async () => {
  const w = historyWorld();
  await historyDownload(w, 5);
  assert.equal(confirmations(w), 1, "fixture: the confirmation is sent before the page is locked");
  w.state.owner = null; // a locked page reports no account
  await answer(w, CONFIRM_5, ok({ downloaded_at: CONFIRMED }));
  assert.equal(entryValue(w, 5), null, "a locked page shows no new confirmation");
  assert.equal(w.log.summaries, 0);
});

test("#617 A1 the list is replaced while the confirmation is out: the same version id is updated, and no other", async () => {
  const w = historyWorld();
  await historyDownload(w, 5);
  assert.equal(confirmations(w), 1, "fixture: the confirmation is sent");
  vm.runInContext("allResumeVersions = [{ id: 6, downloaded_at: null, resume_data: {} }, { id: 5, downloaded_at: null, resume_data: {} }]", w.sandbox);
  await answer(w, CONFIRM_5, ok({ downloaded_at: CONFIRMED }));
  assert.equal(entryValue(w, 5), CONFIRMED, "the reloaded version 5 is updated");
  assert.equal(entryValue(w, 6), null, "the reloaded version 6 is untouched");
});

test("#617 A1 a history confirmation is not blocked by a change to the job page's result", async () => {
  const w = historyWorld();
  await historyDownload(w, 5);
  assert.equal(confirmations(w), 1, "fixture: the confirmation is sent");
  vm.runInContext("jobResultGen += 1", w.sandbox); // a job result changed elsewhere on the page
  await answer(w, CONFIRM_5, ok({ downloaded_at: CONFIRMED }));
  assert.equal(entryValue(w, 5), CONFIRMED, "the history mark still lands on its own version");
});

// ---- #617 A2: only HTTP 200 is a confirmation ---------------------------------------------------------------------------

// Calls the page's own markResumeDownloaded with the job page's current generation, so only the status rule can stop the write.
async function markWithStatus(w, code) {
  const pending = vm.runInContext("markResumeDownloaded(5, currentPageAccount(), jobResultGen)", w.sandbox);
  await flush();
  const reply = { downloaded_at: CONFIRMED };
  await answer(w, CONFIRM_5, status(code, reply));
  await pending;
  await flush();
}

test("#617 A2 control: HTTP 200 with a valid time is written", async () => {
  const w = historyWorld();
  await markWithStatus(w, 200);
  assert.equal(entryValue(w, 5), CONFIRMED);
  assert.equal(w.log.summaries, 1);
});

for (const code of [201, 202, 204]) {
  test("#617 A2 HTTP " + code + " with a valid time is not a confirmation and writes nothing", async () => {
    const w = historyWorld();
    await markWithStatus(w, code);
    assert.equal(entryValue(w, 5), null, "the tracker keeps its last confirmed state");
    assert.equal(w.log.summaries, 0, "the dashboard is not refreshed");
  });
}
