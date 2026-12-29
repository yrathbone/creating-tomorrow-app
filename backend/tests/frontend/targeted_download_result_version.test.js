// Targeted job download bound to the saved resume version, its result content, and the selected template (#615). Runs the real jobMatch.js
// and resumeDownload.js in a bare VM with stand-in page elements, as targeted_build_download_owner.test.js does (#614). Every download,
// suggestion, and confirmation reply is held until the test resolves it, so a reply can land after a new saved version, a suggestion undo, a
// template change (by the person, or set on the page without an event), or a template that went away and came back. Every name, posting,
// account and answer is fictional. This checks the page's script behavior with stand-in elements; it is NOT a browser test. The browser
// checks are kept outside this suite.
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

// ---- builds --------------------------------------------------------------------------------------------------------------

// ---- #615: the saved version, the result and the template ------------------------------------------------------------------

const downloadSent = (w) => w.log.pending.filter((p) => DOWNLOAD.test(p.url));
const setTemplate = (w, value, { event = true } = {}) => {
  w.getEl("job-resume-template").value = value;
  if (event) w.getEl("job-resume-template").fire("change");
};

test("#615 same saved version, result and template: the file is saved with the template on the menu and the confirmation marks the version", async () => {
  const w = await builtJob(world());
  const download = w.getEl("job-download-btn").fire("click");
  assert.equal(JSON.parse(downloadSent(w)[0].body).template, "classic");
  await answer(w, DOWNLOAD, ok({}));
  await download;
  assert.deepStrictEqual(w.log.downloads.map((d) => d.name), [expectedFileName(w, "Fictional Role 101")]);
  await answer(w, CONFIRM, ok({ downloaded_at: "2026-12-26T01:50:00Z" }));
  assert.equal(w.sandbox.allResumeVersions[0].downloaded_at, "2026-12-26T01:50:00Z");
  assert.equal(w.log.summaries, 1);
  assert.equal(w.getEl("job-download-btn").disabled, false);
});

test("#615 a new saved version for the same job retires the download still out: its file is not saved, marked, or messaged", async () => {
  const w = await builtJob(world());
  const download = w.getEl("job-download-btn").fire("click");
  const build = w.getEl("job-build-btn").fire("click");
  await answer(w, BUILD, buildReply(9));
  await build;
  assert.equal(w.jobState().resumeVersionId, 9);
  assert.equal(w.getEl("job-download-btn").disabled, false, "the new version frees the button");
  await answer(w, DOWNLOAD, ok({}));
  await download;
  assert.deepStrictEqual(w.log.downloads, [], "the file made for version 5 is not saved");
  assert.equal(sent(w, CONFIRM), 0, "version 5 is not marked");
  assert.equal(w.log.summaries, 0);
  assert.equal(w.getEl("job-download-msg").textContent, "", "no message from the stale download");
});

test("#615 a refusal for the earlier version that lands after a new version is not written under the new one", async () => {
  const w = await builtJob(world());
  const download = w.getEl("job-download-btn").fire("click");
  const build = w.getEl("job-build-btn").fire("click");
  await answer(w, BUILD, buildReply(9));
  await build;
  await answer(w, DOWNLOAD, refused(500, "Fictional refusal for version 5"));
  await download;
  assert.equal(w.getEl("job-download-msg").textContent, "", "the stale refusal is not shown");
  assert.equal(w.getEl("job-download-btn").disabled, false);
});

test("#615 control: the same refusal with no change on the page is shown on the download line", async () => {
  const w = await builtJob(world());
  const download = w.getEl("job-download-btn").fire("click");
  await answer(w, DOWNLOAD, refused(500, "Fictional refusal for version 5"));
  await download;
  assert.notEqual(w.getEl("job-download-msg").textContent, "", "an unchanged page still shows its refusal");
});

test("#615 a suggestion undo on the same version retires the download still out; a download after the undo is saved and marked", async () => {
  const w = await builtJob(world());
  // The build loads its suggestions; one fictional bullet already added makes the undo available on this version.
  await answer(w, /\/suggestions$/, ok({ suggestions: [], applied: [{ term: "Fictional term", role: "Fictional role", text: "Fictional bullet" }] }));
  const download = w.getEl("job-download-btn").fire("click");
  const undo = w.getEl("job-suggestions-undo-btn").fire("click");
  await answer(w, /\/suggestions\/undo$/, ok({ resume_data: { name: "Fictional Candidate", term_report: [] } }));
  await answer(w, /\/suggestions$/, ok({ suggestions: [], applied: [] }), "newest");
  await undo;
  assert.equal(w.getEl("job-download-btn").disabled, false, "the changed result frees the button");
  await answer(w, DOWNLOAD, ok({}));
  await download;
  assert.deepStrictEqual(w.log.downloads, [], "the file made from the earlier result is not saved");
  assert.equal(sent(w, CONFIRM), 0);
  const next = w.getEl("job-download-btn").fire("click");
  await answer(w, DOWNLOAD, ok({}), "newest");
  await next;
  assert.deepStrictEqual(w.log.downloads.map((d) => d.name), [expectedFileName(w, "Fictional Role 101")]);
  await answer(w, CONFIRM, ok({ downloaded_at: "2026-12-26T02:00:00Z" }));
  assert.equal(w.sandbox.allResumeVersions[0].downloaded_at, "2026-12-26T02:00:00Z");
});

test("#615 a template change by the person retires the download still out; the next download uses the new template", async () => {
  const w = await builtJob(world());
  const first = w.getEl("job-download-btn").fire("click");
  assert.equal(JSON.parse(downloadSent(w)[0].body).template, "classic");
  setTemplate(w, "modern");
  assert.equal(w.getEl("job-download-btn").disabled, false, "the template change frees the button");
  await answer(w, DOWNLOAD, ok({}));
  await first;
  assert.deepStrictEqual(w.log.downloads, [], "the file made with the classic template is not saved");
  const second = w.getEl("job-download-btn").fire("click");
  assert.equal(JSON.parse(downloadSent(w)[1].body).template, "modern");
  await answer(w, DOWNLOAD, ok({}), "newest");
  await second;
  assert.deepStrictEqual(w.log.downloads.map((d) => d.name), [expectedFileName(w, "Fictional Role 101")]);
  assert.equal(w.getEl("job-download-btn").disabled, false);
});

test("#615 classic, modern, classic again: a download started under classic is still retired (an earlier template does not revive it)", async () => {
  const w = await builtJob(world());
  const first = w.getEl("job-download-btn").fire("click");
  setTemplate(w, "modern");
  setTemplate(w, "classic");
  assert.equal(w.getEl("job-resume-template").value, "classic", "the menu is back on the template the first download used");
  await answer(w, DOWNLOAD, ok({}));
  await first;
  assert.deepStrictEqual(w.log.downloads, [], "the earlier classic download is not saved after the menu went away and came back");
  assert.equal(sent(w, CONFIRM), 0);
});

test("#615 control: classic, modern, classic before any download is started: the download is saved with classic", async () => {
  const w = await builtJob(world());
  setTemplate(w, "modern");
  setTemplate(w, "classic");
  const download = w.getEl("job-download-btn").fire("click");
  assert.equal(JSON.parse(downloadSent(w)[0].body).template, "classic");
  await answer(w, DOWNLOAD, ok({}));
  await download;
  assert.deepStrictEqual(w.log.downloads.map((d) => d.name), [expectedFileName(w, "Fictional Role 101")]);
});

test("#615 a template set on the page without a change event (a saved layout applied) is caught when the reply lands", async () => {
  const w = await builtJob(world());
  const first = w.getEl("job-download-btn").fire("click");
  setTemplate(w, "modern", { event: false });
  await answer(w, DOWNLOAD, ok({}));
  await first;
  assert.deepStrictEqual(w.log.downloads, [], "the file made with the earlier template is not saved");
  assert.equal(sent(w, CONFIRM), 0);
});

test("#615 control: a template value re-applied with the same value and no event does not retire the download", async () => {
  const w = await builtJob(world());
  const download = w.getEl("job-download-btn").fire("click");
  setTemplate(w, "classic", { event: false });
  await answer(w, DOWNLOAD, ok({}));
  await download;
  assert.deepStrictEqual(w.log.downloads.map((d) => d.name), [expectedFileName(w, "Fictional Role 101")]);
});

test("#615 a download that never returns is freed by a new version; the current control saves its file", async () => {
  const w = await builtJob(world());
  w.getEl("job-download-btn").fire("click"); // never answered
  const build = w.getEl("job-build-btn").fire("click");
  await answer(w, BUILD, buildReply(9));
  await build;
  assert.equal(w.getEl("job-download-btn").disabled, false, "the new version is not held by the request that never returned");
  const next = w.getEl("job-download-btn").fire("click");
  await answer(w, DOWNLOAD, ok({}), "newest");
  await next;
  assert.deepStrictEqual(w.log.downloads.map((d) => d.name), [expectedFileName(w, "Fictional Role 101")]);
  assert.equal(w.getEl("job-download-btn").disabled, false);
});

test("#615 an older download's finally does not free a newer download started after a template change", async () => {
  const w = await builtJob(world());
  const oldDownload = w.getEl("job-download-btn").fire("click");
  setTemplate(w, "modern");
  const newDownload = w.getEl("job-download-btn").fire("click");
  assert.equal(w.getEl("job-download-btn").disabled, true);
  await answer(w, DOWNLOAD, ok({}), "oldest");
  await oldDownload;
  assert.equal(w.getEl("job-download-btn").disabled, true, "the older finally must not free the newer download's button");
  assert.deepStrictEqual(w.log.downloads, [], "the older file is not saved");
  await answer(w, DOWNLOAD, ok({}), "newest");
  await newDownload;
  assert.deepStrictEqual(w.log.downloads.map((d) => d.name), [expectedFileName(w, "Fictional Role 101")]);
  assert.equal(w.getEl("job-download-btn").disabled, false);
});

test("#615 a confirmation that returns after the template changed does not show this page's tracker as downloaded; the handoff itself was confirmed", async () => {
  const w = await builtJob(world());
  const download = w.getEl("job-download-btn").fire("click");
  await answer(w, DOWNLOAD, ok({}));
  await download;
  assert.equal(w.log.downloads.length, 1, "the handoff is confirmed: the file was saved to the browser");
  setTemplate(w, "modern");
  await answer(w, CONFIRM, ok({ downloaded_at: "2026-12-26T01:55:00Z" }));
  assert.equal(w.sandbox.allResumeVersions[0].downloaded_at, null, "newer page state is not shown as downloaded");
  assert.equal(w.log.summaries, 0);
});
