// Targeted job build and download bound to the account, comparison and posting they started for (#614). Runs the real jobMatch.js and
// resumeDownload.js in a bare VM with stand-in page elements. Every build, download and confirmation reply is held until the test resolves
// it, so a reply can land after an account change, a job change, a lock followed by a same-owner sign-in, a newer download, or a comparison
// sent for the same posting text. Every name, posting, account and answer is fictional. This checks the page's script behavior with
// stand-in elements; it is NOT a browser test.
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
      log.pending.push({ url, method: (init && init.method) || "GET", d, done: false });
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

// ---- builds --------------------------------------------------------------------------------------------------------------

test("same account and same job: the build reply is applied, shown, and focused (unchanged behavior)", async () => {
  const w = world();
  openJob(w, savedJob(101, "Fictional Role 101"));
  const build = w.getEl("job-build-btn").fire("click");
  await answer(w, BUILD, buildReply(5));
  await build;
  assert.equal(w.jobState().tailoredResumeData.name, "Fictional Candidate");
  assert.equal(w.jobState().resumeVersionId, 5);
  assert.equal(w.getEl("job-build-done-state").hidden, false);
  assert.ok(w.log.focus.includes("job-card-heading"));
});

test("same account, same job: a refusal is still shown on the build form and focus returns to the build button", async () => {
  const w = world();
  openJob(w, savedJob(101, "Fictional Role 101"));
  const build = w.getEl("job-build-btn").fire("click");
  await answer(w, BUILD, refused(400, "The build step failed. Please try again.")); // (#619) an explicit refusal; a 503 would be an uncertain save
  await build;
  assert.equal(w.getEl("job-build-error").hidden, false);
  assert.match(w.getEl("job-build-error").textContent, /build step failed/);
  assert.equal(w.getEl("job-build-form-state").hidden, false);
  assert.equal(w.log.focus[w.log.focus.length - 1], "job-build-btn");
});

test("a build reply that lands after another saved job was opened is not applied, shown, or focused", async () => {
  const w = world();
  openJob(w, savedJob(101, "Fictional Role 101"));
  const build = w.getEl("job-build-btn").fire("click");
  openJob(w, savedJob(202, "Fictional Role 202"));
  const focusBefore = w.log.focus.length;
  await answer(w, BUILD, buildReply(5));
  await build;
  assert.equal(w.jobState().tailoredResumeData, null);
  assert.equal(w.jobState().resumeVersionId, null);
  assert.equal(w.jobState().scanHistoryId, 202);
  assert.equal(w.getEl("job-build-done-state").hidden, true);
  assert.equal(w.getEl("job-match-state").hidden, false);
  assert.deepStrictEqual(w.log.focus.slice(focusBefore), [], "no focus moves after the switch");
});

test("a refusal that lands after another saved job was opened is not written into that job's error line and moves no focus", async () => {
  const w = world();
  openJob(w, savedJob(101, "Fictional Role 101"));
  const build = w.getEl("job-build-btn").fire("click");
  openJob(w, savedJob(202, "Fictional Role 202"));
  const focusBefore = w.log.focus.length;
  await answer(w, BUILD, refused(503, "The build step failed. Please try again."));
  await build;
  assert.equal(w.getEl("job-build-error").hidden, true);
  assert.equal(w.getEl("job-build-error").textContent, "");
  assert.deepStrictEqual(w.log.focus.slice(focusBefore), []);
});

test("an account change (with its lock) before the build reply is not applied to the new account", async () => {
  const w = world();
  openJob(w, savedJob(101, "Fictional Role 101"));
  const build = w.getEl("job-build-btn").fire("click");
  w.lock();
  w.state.owner = "fictional-owner-b";
  await answer(w, BUILD, buildReply(5));
  await build;
  assert.equal(w.jobState().tailoredResumeData, null);
  assert.equal(w.jobState().resumeVersionId, null);
  assert.equal(w.getEl("job-build-done-state").hidden, true);
});

test("an account change after the build response but before its JSON is read leaves the old result unapplied", async () => {
  const w = world();
  openJob(w, savedJob(101, "Fictional Role 101"));
  const build = w.getEl("job-build-btn").fire("click");
  const body = deferred();
  await answer(w, BUILD, { ok: true, status: 200, json: () => body.promise });
  w.lock();
  w.state.owner = "fictional-owner-b";
  body.resolve({ resume_data: { name: "Fictional Candidate", summary: "Fictional summary." }, resume_version_id: 5 });
  await build;
  await flush();
  assert.equal(w.jobState().tailoredResumeData, null);
  assert.equal(w.jobState().resumeVersionId, null);
  assert.equal(w.getEl("job-build-done-state").hidden, true);
});

test("a lock ends the build in progress; a same-owner sign-in afterward does not bring its reply back, and a new build is applied", async () => {
  const w = world();
  openJob(w, savedJob(101, "Fictional Role 101"));
  const first = w.getEl("job-build-btn").fire("click");
  assert.equal(w.getEl("job-build-loading-state").hidden, false);
  w.lock();
  assert.equal(w.getEl("job-build-loading-state").hidden, true, "the progress card stops");
  assert.equal(w.getEl("job-build-form-state").hidden, false, "the build card returns to its form");
  await answer(w, BUILD, buildReply(5)); // the same account signs in again, and the old reply arrives
  await first;
  assert.equal(w.jobState().tailoredResumeData, null);
  assert.equal(w.getEl("job-build-done-state").hidden, true);
  const second = w.getEl("job-build-btn").fire("click");
  await answer(w, BUILD, buildReply(6), "newest");
  await second;
  assert.equal(w.jobState().resumeVersionId, 6);
  assert.equal(w.getEl("job-build-done-state").hidden, false);
});

test("a comparison sent for the same posting text retires the build for the comparison before it", async () => {
  const w = world();
  openJob(w, savedJob(101, "Fictional Role 101"));
  w.getEl("job-description-input").value = "Fictional posting 101";
  const build = w.getEl("job-build-btn").fire("click");
  w.getEl("job-description-input").value = "Fictional posting 101";
  w.getEl("job-compare-form").fire("submit", { preventDefault() {} });
  assert.equal(sent(w, COMPARE), 1, "fixture: the comparison was sent");
  assert.ok(w.log.stops.includes("job-build-loading-state"), "the old progress card stops");
  await answer(w, BUILD, buildReply(5));
  await build;
  assert.equal(w.jobState().tailoredResumeData, null);
  assert.equal(w.getEl("job-build-done-state").hidden, true);
});

test("with no verified account, a build sends nothing and says so on the build form", async () => {
  const w = world();
  openJob(w, savedJob(101, "Fictional Role 101"));
  w.state.owner = null;
  w.getEl("job-build-btn").fire("click"); // on a page without the fix this request is sent and never answered, so the handler is not awaited
  await flush();
  assert.equal(sent(w, BUILD), 0);
  assert.equal(w.getEl("job-build-error").hidden, false);
  assert.match(w.getEl("job-build-error").textContent, /sign-in could not be confirmed/);
  assert.equal(w.getEl("job-build-loading-state").hidden, true);
});

// ---- downloads -----------------------------------------------------------------------------------------------------------

test("same account and job: the download saves the exact file, and the confirmation marks that version for that account", async () => {
  const w = await builtJob(world());
  const download = w.getEl("job-download-btn").fire("click");
  await answer(w, DOWNLOAD, ok({}));
  await download;
  assert.deepStrictEqual(w.log.downloads.map((d) => d.name), [expectedFileName(w, "Fictional Role 101")]);
  await answer(w, CONFIRM, ok({ downloaded_at: "2026-12-26T01:30:00Z" }));
  assert.equal(w.sandbox.allResumeVersions[0].downloaded_at, "2026-12-26T01:30:00Z");
  assert.equal(w.log.summaries, 1);
  assert.equal(w.getEl("job-download-btn").disabled, false);
});

test("same account and job: a refused download shows its message, and the button can be pressed again", async () => {
  const w = await builtJob(world());
  const download = w.getEl("job-download-btn").fire("click");
  await answer(w, DOWNLOAD, refused(503, "The download step failed. Please try again."));
  await download;
  assert.notEqual(w.getEl("job-download-msg").textContent, "");
  assert.equal(w.getEl("job-download-btn").disabled, false);
  assert.deepStrictEqual(w.log.downloads, []);
});

test("a file that finishes after another saved job was opened is not saved, marked, or messaged", async () => {
  const w = await builtJob(world());
  const download = w.getEl("job-download-btn").fire("click");
  openJob(w, savedJob(202, "Fictional Role 202"));
  const focusBefore = w.log.focus.length;
  await answer(w, DOWNLOAD, ok({}));
  await download;
  assert.deepStrictEqual(w.log.downloads, []);
  assert.equal(sent(w, CONFIRM), 0, "no confirmation was sent");
  assert.equal(w.getEl("job-download-msg").textContent, "");
  assert.equal(w.getEl("job-download-btn").disabled, false);
  assert.deepStrictEqual(w.log.focus.slice(focusBefore), []);
});

test("an account change after the download response but before its file is read: nothing is saved and nothing is marked", async () => {
  const w = await builtJob(world());
  const download = w.getEl("job-download-btn").fire("click");
  const bytes = deferred();
  await answer(w, DOWNLOAD, { ok: true, status: 200, blob: () => bytes.promise });
  w.lock();
  w.state.owner = "fictional-owner-b";
  bytes.resolve({ tag: "fictional" });
  await download;
  await flush();
  assert.deepStrictEqual(w.log.downloads, []);
  assert.equal(sent(w, CONFIRM), 0);
  assert.equal(w.sandbox.allResumeVersions[0].downloaded_at, null);
});

test("a refusal that lands after an account change is not written into the new account's download line", async () => {
  const w = await builtJob(world());
  const download = w.getEl("job-download-btn").fire("click");
  w.lock();
  w.state.owner = "fictional-owner-b";
  await answer(w, DOWNLOAD, refused(503, "The download step failed. Please try again."));
  await download;
  assert.equal(w.getEl("job-download-msg").textContent, "");
});

test("an older download's finally does not re-enable the button while a newer download is still in flight", async () => {
  const w = await builtJob(world());
  const oldDownload = w.getEl("job-download-btn").fire("click");
  assert.equal(w.getEl("job-download-btn").disabled, true);
  openJob(w, savedJob(202, "Fictional Role 202"));
  assert.equal(w.getEl("job-download-btn").disabled, false, "a job change frees the button for the next job");
  const build = w.getEl("job-build-btn").fire("click");
  await answer(w, BUILD, buildReply(9));
  await build;
  const newDownload = w.getEl("job-download-btn").fire("click");
  assert.equal(w.getEl("job-download-btn").disabled, true);
  await answer(w, DOWNLOAD, ok({}), "oldest"); // the older download's reply lands while the newer one is still out
  await oldDownload;
  assert.equal(w.getEl("job-download-btn").disabled, true, "the older finally must not free the newer download's button");
  assert.deepStrictEqual(w.log.downloads, [], "the older file is not saved under the newer job");
  await answer(w, DOWNLOAD, ok({}), "newest");
  await newDownload;
  assert.deepStrictEqual(w.log.downloads.map((d) => d.name), [expectedFileName(w, "Fictional Role 202")]);
  assert.equal(w.getEl("job-download-btn").disabled, false);
});

test("a download that never returns does not hold the button for the next job", async () => {
  const w = await builtJob(world());
  w.getEl("job-download-btn").fire("click"); // never answered
  openJob(w, savedJob(202, "Fictional Role 202"));
  const build = w.getEl("job-build-btn").fire("click");
  await answer(w, BUILD, buildReply(9));
  await build;
  assert.equal(w.getEl("job-download-btn").disabled, false, "the next job's download is not held by the older request");
  const download = w.getEl("job-download-btn").fire("click");
  await answer(w, DOWNLOAD, ok({}), "newest");
  await download;
  assert.deepStrictEqual(w.log.downloads.map((d) => d.name), [expectedFileName(w, "Fictional Role 202")]);
  assert.equal(w.getEl("job-download-btn").disabled, false);
});

test("a lock during a download ends it: the file is not saved after a same-owner sign-in, and the button is free", async () => {
  const w = await builtJob(world());
  const download = w.getEl("job-download-btn").fire("click");
  w.lock();
  assert.equal(w.getEl("job-download-btn").disabled, false);
  await answer(w, DOWNLOAD, ok({}));
  await download;
  assert.deepStrictEqual(w.log.downloads, []);
  assert.equal(sent(w, CONFIRM), 0);
});

test("a confirmation that returns after the account changed does not refresh the new account's dashboard", async () => {
  const w = await builtJob(world());
  const download = w.getEl("job-download-btn").fire("click");
  await answer(w, DOWNLOAD, ok({}));
  await download;
  assert.equal(w.log.downloads.length, 1, "the file for the same account was saved");
  w.lock();
  w.state.owner = "fictional-owner-b";
  await answer(w, CONFIRM, ok({ downloaded_at: "2026-12-26T01:45:00Z" }));
  assert.equal(w.sandbox.allResumeVersions[0].downloaded_at, null);
  assert.equal(w.log.summaries, 0);
});

test("with no verified account, a download sends nothing and says so on the download line", async () => {
  const w = await builtJob(world());
  w.state.owner = null;
  w.getEl("job-download-btn").fire("click"); // on a page without the fix this request is sent and never answered, so the handler is not awaited
  await flush();
  assert.equal(sent(w, DOWNLOAD), 0);
  assert.match(w.getEl("job-download-msg").textContent, /sign-in could not be confirmed/);
});
