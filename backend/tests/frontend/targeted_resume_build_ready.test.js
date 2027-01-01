// Targeted resume creation: when the page may show a resume as Ready (#617, Phase D). A build is Ready only for HTTP 200 with the saved
// version's identity (an integer the server assigns) and a non-empty resume. A second click of the same build while it is in flight sends
// no second request, and a refused or pending build is retried only by the person, never automatically.
// Runs the real jobMatch.js and resumeDownload.js in a bare VM with stand-in page elements (#616 harness pattern). Every name, posting,
// account, and version id is fictional. This checks script behavior with stand-in elements; it is NOT a browser test.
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
const POSTING_A = "Fictional posting A: front desk coordinator at a fictional clinic.";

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
    authedFetch: (url, init) => {
      const d = deferred();
      log.pending.push({ url, method: (init && init.method) || "GET", d, done: false });
      return d.promise;
    },
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(read("js", "resumeDownload.js") + "\n" + read("js", "evidenceView.js") + "\n" + read("js", "jobMatch.js")
    + "\nthis.__jobState = jobState;", sandbox);
  // A comparison is on the page (fictional job A, saved as scan 101). The build is requested for it.
  const js = sandbox.__jobState;
  js.jobDescription = POSTING_A;
  js.scanHistoryId = 101;
  getEl("job-build-name").value = "Fictional Candidate";
  getEl("job-build-contact").value = "Springfield | candidate@example.com";
  return { getEl, log, sandbox, state, jobState: () => sandbox.__jobState };
}

const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
const status = (code, body) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body, blob: async () => ({}) });
const ok = (body) => status(200, body);

function answer(w, pattern, reply, which = "oldest") {
  const open = w.log.pending.filter((p) => !p.done && pattern.test(p.url));
  const next = which === "newest" ? open[open.length - 1] : open[0];
  assert.ok(next, "expected a pending request matching " + pattern);
  next.done = true;
  next.d.resolve(reply);
  return flush();
}
const builds = (w) => w.log.pending.filter((p) => BUILD.test(p.url)).length;
const readyShown = (w) => w.getEl("job-build-done-state").hidden === false;
const errorShown = (w) => w.getEl("job-build-error").hidden === false;
const click = (w) => w.getEl("job-build-btn").fire("click");

// A saved resume, shaped as backend/career/routes.py job_build_resume returns it (fictional).
function built(versionId = 5) {
  return {
    resume_data: { name: "Fictional Candidate", summary: "Fictional summary." },
    role_selection: [], term_report: [], ats_match: null, resume_version_id: versionId,
  };
}

// ---- #617 D: a resume is Ready only when it is a finished, saved build ----------------------------------------------------

test("#617 D1 a second click of the same build while it is being built sends no second request", async () => {
  const w = world();
  const first = click(w);
  await flush();
  const second = click(w);
  await flush();
  assert.equal(builds(w), 1, "one build request is sent");
  await answer(w, BUILD, ok(built(5)));
  await first;
  await second;
  assert.equal(w.jobState().resumeVersionId, 5);
  assert.equal(builds(w), 1);
});

test("#617 D2 HTTP 202 with a plausible body is not Ready, and no version is kept from it", async () => {
  const w = world();
  const p = click(w);
  await flush();
  await answer(w, BUILD, status(202, built(5)));
  await p;
  assert.equal(readyShown(w), false, "the resume is not shown as ready");
  assert.equal(w.jobState().resumeVersionId, null, "no saved version is kept from a pending reply");
  assert.equal(errorShown(w), true, "the person is told to try again");
  assert.equal(builds(w), 1, "no automatic retry is sent");
});

test("#617 D3 a 200 reply with no saved version identity is not Ready (the announced ID was null)", async () => {
  const w = world();
  const p = click(w);
  await flush();
  const body = built(5);
  delete body.resume_version_id;
  await answer(w, BUILD, ok(body));
  await p;
  assert.equal(readyShown(w), false);
  assert.equal(w.jobState().resumeVersionId, null);
  assert.equal(errorShown(w), true);
});

for (const [label, resume] of [
  ["an empty resume object", {}],
  ["a resume that is not an object", "Fictional Candidate"],
  ["a missing resume", undefined],
]) {
  test("#617 D4 a 200 reply with " + label + " is not Ready", async () => {
    const w = world();
    const p = click(w);
    await flush();
    const body = built(5);
    body.resume_data = resume;
    await answer(w, BUILD, ok(body));
    await p;
    assert.equal(readyShown(w), false);
    assert.equal(w.jobState().resumeVersionId, null);
    assert.equal(errorShown(w), true);
  });
}

test("#617 D5 control: a finished 200 reply with a saved version identity and a resume is Ready", async () => {
  const w = world();
  const p = click(w);
  await flush();
  await answer(w, BUILD, ok(built(5)));
  await p;
  assert.equal(readyShown(w), true);
  assert.equal(w.jobState().resumeVersionId, 5);
  assert.equal(errorShown(w), false);
});

test("#617 D6 control: a refusal shows a message, sends no automatic retry, and a new click is sent once", async () => {
  const w = world();
  const first = click(w);
  await flush();
  await answer(w, BUILD, status(503, { detail: "Not ready." }));
  await first;
  assert.equal(readyShown(w), false);
  assert.equal(errorShown(w), true);
  assert.equal(builds(w), 1, "no automatic retry");
  const again = click(w);
  await flush();
  assert.equal(builds(w), 2, "a new click after a refusal is sent");
  await answer(w, BUILD, ok(built(6)), "newest");
  await again;
  assert.equal(readyShown(w), true);
  assert.equal(w.jobState().resumeVersionId, 6);
});

test("#617 D7 a 200 reply whose body is not JSON is not Ready, and the member is told the save is unconfirmed (#618 item 4)", async () => {
  const w = world();
  const p = click(w);
  await flush();
  await answer(w, BUILD, { ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected end of JSON input"); }, blob: async () => ({}) });
  await p;
  assert.equal(readyShown(w), false);
  // (#618) An unreadable 2xx reply may still have saved a version, so it is an uncertain outcome, not a confirmed failure.
  assert.equal(w.getEl("job-build-error").textContent, "We couldn’t confirm whether your resume was saved. Check your saved resumes before trying again.");
});
