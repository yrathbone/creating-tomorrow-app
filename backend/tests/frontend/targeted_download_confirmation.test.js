// Targeted job download confirmation (#616). The server's reply that a saved resume reached the browser is written to the page only when it is
// a confirmation: HTTP 200 with a well-formed time that carries a UTC offset. An empty, malformed, impossible, or failed reply leaves the page's
// tracker and dashboard as they were. A valid confirmation still does nothing once the page is locked, is another account's, or has moved on
// (#614, #615). Runs the real jobMatch.js and resumeDownload.js in a bare VM with stand-in page elements, as
// targeted_download_result_version.test.js does (#615). Every name, posting, account, and time is fictional. This checks script behavior with
// stand-in elements; it is NOT a browser test. The browser checks are kept outside this suite.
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
const BUILD = /\/api\/career\/job-build-resume$/;
const COMPARE = /\/api\/career\/job-compare$/;
const DOWNLOAD = /\/api\/generate$/;
const CONFIRM = /\/api\/career\/resume-versions\/\d+\/downloaded$/;

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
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
      questions: [],
      qa_history: [],
      job_fit: null,
    },
  };
}

function world() {
  const log = { focus: [], downloads: [], pending: [], stops: [], summaries: 0 };
  const els = {};
  const listeners = {};
  const make = (id) => {
    const handlers = {};
    return {
      id,
      hidden: PANELS.includes(id) && id !== "job-target-empty",
      disabled: false, value: "", textContent: "", innerHTML: "", className: "", dataset: {}, style: {}, children: [],
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      scrollIntoView() {}, appendChild() {}, setAttribute() {}, getAttribute: () => null, querySelector: () => null, querySelectorAll: () => [],
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      focus() { log.focus.push(id); },
      matches: () => false,
      remove() {},
      // A disabled control receives no click, as in a browser.
      fire(type, event = {}) { if (type === "click" && this.disabled) return Promise.resolve([]); return Promise.all((handlers[type] || []).map((fn) => fn(event))); },
    };
  };
  const getEl = (id) => (els[id] = els[id] || make(id));
  getEl("job-build-name").value = "Fictional Candidate";
  getEl("job-build-contact").value = "Springfield | candidate@example.com";
  getEl("job-resume-template").value = "classic";

  const state = { owner: "fictional-owner-a" };
  const sandbox = {
    window: {
      confirm: () => true,
      addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    },
    document: {
      getElementById: getEl,
      createElement: (tag) => {
        const el = make("created-" + tag);
        el.click = () => log.downloads.push({ name: el.download, href: el.href });
        return el;
      },
      createTextNode: () => make("text"),
      querySelector: () => null,
      querySelectorAll: () => [],
      body: { appendChild() {} },
    },
    URL: { createObjectURL: (blob) => "blob:" + blob.tag, revokeObjectURL() {} },
    Event: function Event() {},
    alert() {},
    prefillResumeHeader() {},
    startProcessingState() {},
    stopProcessingState(container) { log.stops.push(container.id); },
    carryLayoutChoice() {},
    escapeHtml: (t) => String(t),
    todayIso: () => "2026-12-26",
    addApplication: async () => {},
    loadScanHistory: async () => {},
    loadResumeVersions: async () => {},
    loadSkills: async () => {},
    loadOpportunities: async () => {},
    revealCareerProfileSections() {},
    updateDashboardSummary() { log.summaries += 1; },
    allScanHistory: [],
    allResumeVersions: [{ id: 5, downloaded_at: null }],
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
  const lock = () => (listeners["ct:page-locked"] || []).forEach((fn) => fn({ type: "ct:page-locked" }));
  return { els: getEl, getEl, log, sandbox, state, lock, jobState: () => sandbox.__jobState };
}

const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
const ok = (body) => ({ ok: true, status: 200, json: async () => body, blob: async () => ({ tag: "fictional" }) });
const refused = (status, detail) => ({ ok: false, status, json: async () => ({ detail }) });
const buildReply = (versionId, name = "Fictional Candidate") => ok({
  resume_data: { name, summary: "Fictional summary." }, role_selection: [], term_report: [], ats_match: null, resume_version_id: versionId,
});

// Answers the oldest (default) or newest held request whose URL matches. The reply is delivered, then the page is given time to react.
function answer(w, pattern, reply, which = "oldest") {
  const open = w.log.pending.filter((p) => !p.done && pattern.test(p.url));
  const next = which === "newest" ? open[open.length - 1] : open[0];
  assert.ok(next, "expected a pending request matching " + pattern);
  next.done = true;
  next.d.resolve(reply);
  return flush();
}
const sent = (w, pattern) => w.log.pending.filter((p) => pattern.test(p.url)).length;
function openJob(w, entry) {
  w.sandbox.__entry = entry;
  vm.runInContext("openJobTarget(__entry)", w.sandbox);
}
// Opens fictional job A (id 101) and builds its resume as version 5; returns the page once the done card is shown.
async function builtJob(w) {
  openJob(w, savedJob(101, "Fictional Role 101"));
  const build = w.getEl("job-build-btn").fire("click");
  await answer(w, BUILD, buildReply(5));
  await build;
  assert.equal(w.jobState().resumeVersionId, 5, "fixture: version 5 is the page's build");
  return w;
}
const expectedFileName = (w, role) => vm.runInContext(
  "resumeFileName(" + JSON.stringify("Fictional Candidate") + ", " + JSON.stringify(role) + ")", w.sandbox);


// ---- #616: what the server's confirmation reply may write ------------------------------------------------------------------

const CONFIRMED = "2026-12-26T02:00:00.123456+00:00";
const PRIOR = "2026-12-20T09:00:00Z";
const entry = (w) => w.sandbox.allResumeVersions[0];
const confirmSent = (w) => w.log.pending.filter((p) => CONFIRM.test(p.url) && !p.done).length;

// A download whose file is saved and whose confirmation is held. The caller answers the confirmation.
async function downloadAndHold(w) {
  const download = w.getEl("job-download-btn").fire("click");
  await answer(w, DOWNLOAD, ok({}));
  await download;
  assert.equal(confirmSent(w), 1, "fixture: one confirmation is held once the file is saved");
  return w;
}

test("#616 a confirmation with a UTC offset marks the version with the server's time and refreshes the dashboard once", async () => {
  const w = await downloadAndHold(await builtJob(world()));
  await answer(w, CONFIRM, ok({ downloaded_at: CONFIRMED }));
  assert.strictEqual(entry(w).downloaded_at, CONFIRMED);
  assert.equal(w.log.summaries, 1);
});

test("#616 a Z-suffixed time is written exactly as the server sent it", async () => {
  const w = await downloadAndHold(await builtJob(world()));
  await answer(w, CONFIRM, ok({ downloaded_at: "2026-12-26T02:00:00Z" }));
  assert.strictEqual(entry(w).downloaded_at, "2026-12-26T02:00:00Z");
  assert.equal(w.log.summaries, 1);
});

// Successful replies that are not a confirmation. Before #616 each of these except the unreadable body was written as undefined or as the
// bad value, and the dashboard was refreshed.
const BAD_REPLIES = [
  ["an empty object", ok({})],
  ["a null time", ok({ downloaded_at: null })],
  ["an empty time", ok({ downloaded_at: "" })],
  ["a time that is not a time", ok({ downloaded_at: "not a time" })],
  ["a number instead of a time", ok({ downloaded_at: 1787000000000 })],
  ["an impossible date (February 30)", ok({ downloaded_at: "2026-02-30T10:00:00Z" })],
  ["an impossible month (13)", ok({ downloaded_at: "2026-13-01T10:00:00Z" })],
  ["an impossible hour (25)", ok({ downloaded_at: "2026-12-26T25:00:00Z" })],
  ["a leap second (60)", ok({ downloaded_at: "2026-12-26T02:00:60Z" })],
  ["a time with no UTC offset", ok({ downloaded_at: "2026-12-26T02:00:00" })],
  ["an offset that is not a clock offset (+24:00)", ok({ downloaded_at: "2026-12-26T02:00:00+24:00" })],
  ["a date with no time", ok({ downloaded_at: "2026-12-26" })],
  ["a JSON array", ok([{ downloaded_at: "2026-12-26T02:00:00Z" }])],
  ["a JSON string", ok("2026-12-26T02:00:00Z")],
  ["a body that is not JSON", { ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token <"); }, blob: async () => ({}) }],
];
for (const [name, reply] of BAD_REPLIES) {
  test(`#616 fail closed: a reply that is ${name} confirms nothing; no value is written and the dashboard is not refreshed`, async () => {
    const w = await downloadAndHold(await builtJob(world()));
    await answer(w, CONFIRM, reply);
    assert.strictEqual(entry(w).downloaded_at, null, "no value is written, not even undefined");
    assert.equal(w.log.summaries, 0);
  });
}

// Replies that are not success. The body is ignored even when it carries a time.
const FAILED_REPLIES = [
  ["a 503 while the migration is pending", refused(503, "Download marks are not available yet.")],
  ["a 404 for a version that is no longer saved", refused(404, "Not found")],
  ["a 401 sign-in refusal", refused(401, "Sign in again")],
  ["a 500 that carries a time", { ok: false, status: 500, json: async () => ({ downloaded_at: CONFIRMED }), blob: async () => ({}) }],
];
for (const [name, reply] of FAILED_REPLIES) {
  test(`#616 fail closed: a reply that is ${name} is not a confirmation, even when a time comes with it`, async () => {
    const w = await downloadAndHold(await builtJob(world()));
    await answer(w, CONFIRM, reply);
    assert.strictEqual(entry(w).downloaded_at, null);
    assert.equal(w.log.summaries, 0);
  });
}

test("#616 an empty reply keeps the time already confirmed for this version, and the dashboard is not refreshed", async () => {
  const w = await downloadAndHold(await builtJob(world()));
  entry(w).downloaded_at = PRIOR;
  await answer(w, CONFIRM, ok({}));
  assert.strictEqual(entry(w).downloaded_at, PRIOR);
  assert.equal(w.log.summaries, 0);
});

test("#616 an impossible date keeps the time already confirmed for this version", async () => {
  const w = await downloadAndHold(await builtJob(world()));
  entry(w).downloaded_at = PRIOR;
  await answer(w, CONFIRM, ok({ downloaded_at: "2026-02-30T10:00:00Z" }));
  assert.strictEqual(entry(w).downloaded_at, PRIOR);
  assert.equal(w.log.summaries, 0);
});

test("#616 a later download's valid confirmation still marks the version after an earlier empty reply", async () => {
  const w = await downloadAndHold(await builtJob(world()));
  await answer(w, CONFIRM, ok({}));
  assert.strictEqual(entry(w).downloaded_at, null);
  await downloadAndHold(w);
  await answer(w, CONFIRM, ok({ downloaded_at: CONFIRMED }));
  assert.strictEqual(entry(w).downloaded_at, CONFIRMED);
  assert.equal(w.log.summaries, 1);
});

// ---- #616: the page the confirmation lands on -----------------------------------------------------------------------------

test("#616 same-owner lock and sign-in: a valid confirmation that lands after the page was locked is not shown", async () => {
  const w = await downloadAndHold(await builtJob(world()));
  w.lock();
  await flush();
  await answer(w, CONFIRM, ok({ downloaded_at: CONFIRMED }));
  assert.strictEqual(entry(w).downloaded_at, null);
  assert.equal(w.log.summaries, 0);
});

test("#616 another account on the page: a valid confirmation is not shown and nothing is refreshed", async () => {
  const w = await downloadAndHold(await builtJob(world()));
  w.state.owner = "fictional-owner-b";
  await answer(w, CONFIRM, ok({ downloaded_at: CONFIRMED }));
  assert.strictEqual(entry(w).downloaded_at, null);
  assert.equal(w.log.summaries, 0);
});

test("#616 a reloaded version list takes the confirmed time on its own entry for the same version; the old list is not changed", async () => {
  const w = await downloadAndHold(await builtJob(world()));
  const oldList = w.sandbox.allResumeVersions;
  const newList = [{ id: 5, downloaded_at: null }, { id: 9, downloaded_at: null }];
  w.sandbox.allResumeVersions = newList;
  await answer(w, CONFIRM, ok({ downloaded_at: CONFIRMED }));
  assert.strictEqual(newList[0].downloaded_at, CONFIRMED);
  assert.strictEqual(newList[1].downloaded_at, null);
  assert.strictEqual(oldList[0].downloaded_at, null);
  assert.equal(w.log.summaries, 1);
});
