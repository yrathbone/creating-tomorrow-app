// History-page resume download: the await boundaries are closed (#618, item 2). After the account or the page lock changes, a download that
// was started earlier makes no file handoff, shows no message, and sends or writes no confirmation. A download is never sent without a
// verified account. A same-owner sign-in after a lock does not bring an earlier download back. Runs the real history.js, jobMatch.js and
// resumeDownload.js in a bare VM with stand-in page elements (not a browser test). Every name, account, and version is fictional.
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

function historyWorld() {
  const log = { pending: [], handoffs: 0, summaries: 0 };
  const els = {};
  const windowHandlers = {};
  const getEl = (id) => (els[id] = els[id] || {
    id, hidden: false, disabled: false, value: "", textContent: "", innerHTML: "", className: "", dataset: {}, style: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, getAttribute: () => null, appendChild() {}, append() {}, remove() {}, focus() {},
    addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], matches: () => false, scrollIntoView() {}, click() {},
  });
  const state = { owner: "fictional-owner-a" };
  const sandbox = {
    window: {
      confirm: () => true,
      addEventListener(type, fn) { (windowHandlers[type] = windowHandlers[type] || []).push(fn); },
    },
    document: {
      getElementById: getEl,
      createElement: (tag) => getEl("created-" + tag),
      createTextNode: () => ({}),
      querySelector: () => null,
      querySelectorAll: () => [],
      body: { appendChild() {} },
    },
    URL: {
      createObjectURL: () => { log.handoffs += 1; return "blob:fictional"; },
      revokeObjectURL() {},
    },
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
    // Every request is held. The test answers it, so a reply can land after the account or the lock has changed.
    authedFetch: (url, init) => {
      const d = deferred();
      log.pending.push({ url, method: (init && init.method) || "GET", d, done: false });
      return d.promise;
    },
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext([read("js", "resumeDownload.js"), read("js", "evidenceView.js"), read("js", "jobMatch.js"), read("js", "history.js")].join("\n"), sandbox);
  vm.runInContext("allResumeVersions = [{ id: 5, downloaded_at: null, resume_data: {} }, { id: 6, downloaded_at: null, resume_data: {} }]", sandbox);
  return {
    log, sandbox, state, getEl,
    // The page lock: the owner is gone and the page's lock listeners run, as the real ct:page-locked event does.
    lock() {
      state.owner = null;
      (windowHandlers["ct:page-locked"] || []).forEach((fn) => fn({}));
    },
  };
}

const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
const ok = (body) => ({ ok: true, status: 200, json: async () => body, blob: async () => ({ tag: "fictional" }) });
const reply = (code, body) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body, blob: async () => ({ tag: "fictional" }) });

function answer(w, pattern, body) {
  const next = w.log.pending.find((p) => !p.done && pattern.test(p.url));
  assert.ok(next, "expected a pending request matching " + pattern);
  next.done = true;
  next.d.resolve(body);
  return flush();
}
const requests = (w, pattern) => w.log.pending.filter((p) => pattern.test(p.url)).length;
const entryValue = (w, id) => vm.runInContext("(allResumeVersions.find((r) => r.id === " + id + ") || {}).downloaded_at", w.sandbox);
const messageShown = (w) => w.getEl("resume-download-status").hidden === false;
const messageText = (w) => w.getEl("resume-download-status").textContent;

// The history page's own download of version id (history.js downloadResumeVersion). Returns the started call.
function startDownload(w, id = 5) {
  return vm.runInContext(
    "downloadResumeVersion({ id: " + id + ", resume_data: {} }, \"Fictional Candidate\", \"classic\", \"Fictional Role\")", w.sandbox);
}

// ---- #618 item 2: a download started earlier does nothing after the account or the lock has moved on ------------------------

test("#618 H1 a file that arrives after the account changed is not handed to the browser", async () => {
  const w = historyWorld();
  const pending = startDownload(w, 5);
  await flush();
  w.state.owner = "fictional-owner-b";
  await answer(w, DOWNLOAD, ok({}));
  await pending;
  assert.equal(w.log.handoffs, 0, "no file is handed to the browser for another account");
  assert.equal(requests(w, CONFIRM_5), 0, "no confirmation is sent for another account");
});

test("#618 H2 an error that arrives after the account changed is not shown", async () => {
  const w = historyWorld();
  const pending = startDownload(w, 5);
  await flush();
  w.state.owner = "fictional-owner-b";
  await answer(w, DOWNLOAD, reply(403, { detail: "Fictional refusal for account A" }));
  await pending;
  assert.equal(messageShown(w), false, "the old error is not shown on the other account's page");
  assert.equal(messageText(w).includes("Fictional refusal"), false);
});

test("#618 H3 after a lock and a same-owner sign-in, a file that arrives late is not handed to the browser", async () => {
  const w = historyWorld();
  const pending = startDownload(w, 5);
  await flush();
  w.lock();
  w.state.owner = "fictional-owner-a";
  await answer(w, DOWNLOAD, ok({}));
  await pending;
  assert.equal(w.log.handoffs, 0, "a download started before the lock is not handed over after the sign-in");
  assert.equal(requests(w, CONFIRM_5), 0);
});

test("#618 H4 with no verified account, no download request is sent and the member is told nothing was downloaded", async () => {
  const w = historyWorld();
  w.state.owner = null;
  const pending = startDownload(w, 5);
  await flush();
  assert.equal(requests(w, DOWNLOAD), 0, "no request is sent without a verified account");
  assert.equal(messageShown(w), true, "the member is told that nothing was downloaded");
  await pending;
});

test("#618 H5 after a lock and a same-owner sign-in, a late confirmation writes no downloaded time", async () => {
  const w = historyWorld();
  const pending = startDownload(w, 5);
  await flush();
  await answer(w, DOWNLOAD, ok({}));
  await pending;
  await flush();
  assert.equal(requests(w, CONFIRM_5), 1, "the confirmation for this download is sent once");
  w.lock();
  w.state.owner = "fictional-owner-a";
  await answer(w, CONFIRM_5, ok({ downloaded_at: CONFIRMED }));
  await flush();
  assert.equal(entryValue(w, 5), null, "a confirmation that arrives after the lock is not written");
});

test("#618 H6 control: the same account, with no change, is handed the file once and its confirmation is written", async () => {
  const w = historyWorld();
  const pending = startDownload(w, 5);
  await flush();
  await answer(w, DOWNLOAD, ok({}));
  await pending;
  assert.equal(w.log.handoffs, 1, "the file is handed to the browser once");
  await flush();
  await answer(w, CONFIRM_5, ok({ downloaded_at: CONFIRMED }));
  await flush();
  assert.equal(entryValue(w, 5), CONFIRMED, "the server's time is written for version 5");
  assert.equal(requests(w, CONFIRM_5), 1);
});

test("#618 H7 control: a refused download with the same account shows its message and hands over nothing", async () => {
  const w = historyWorld();
  const pending = startDownload(w, 5);
  await flush();
  await answer(w, DOWNLOAD, reply(404, { detail: "Fictional version not found" }));
  await pending;
  assert.equal(w.log.handoffs, 0);
  assert.equal(messageShown(w), true);
  assert.equal(messageText(w), "Fictional version not found");
  assert.equal(requests(w, CONFIRM_5), 0, "a refusal is not confirmed");
});

test("#618 H8 control: a malformed confirmation keeps the earlier confirmed time", async () => {
  const w = historyWorld();
  vm.runInContext("allResumeVersions[0].downloaded_at = '" + CONFIRMED + "'", w.sandbox);
  const pending = startDownload(w, 5);
  await flush();
  await answer(w, DOWNLOAD, ok({}));
  await pending;
  await flush();
  await answer(w, CONFIRM_5, ok({ downloaded_at: "2026-02-30T00:00:00Z" }));
  await flush();
  assert.equal(entryValue(w, 5), CONFIRMED, "an invalid reply does not replace the earlier confirmed time");
});
