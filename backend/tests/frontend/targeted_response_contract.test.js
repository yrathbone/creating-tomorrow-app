// Targeted job pages: the server's replies are shown only when they match the contract the server actually returns (#618, item 3).
// Comparison, discovery and build are Ready only for their documented shapes (backend/career/job_match.py, backend/elevate.py, and
// backend/career/routes.py). A sparse but valid reply stays Ready. Job Fit is requested only for a verified account and is shown only for the
// same job, account and lock state it was asked under. Runs the real jobMatch.js and history.js in a bare VM with stand-in page elements
// (not a browser test). Every name, posting, account, and score is fictional.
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
const JOB_FIT = /\/api\/career\/job-fit$/;
const POSTING_A = "Fictional posting A: front desk coordinator at a fictional clinic.";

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
    lock() {
      state.owner = null;
      (windowHandlers["ct:page-locked"] || []).forEach((fn) => fn({}));
    },
  };
}

const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
const reply = (code, body) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body, blob: async () => ({}) });
const ok = (body) => reply(200, body);
const answer = (w, pattern, body) => {
  const next = w.log.pending.find((p) => !p.done && pattern.test(p.url));
  assert.ok(next, "expected a pending request matching " + pattern);
  next.done = true;
  next.d.resolve(body);
  return flush();
};
const requests = (w, pattern) => w.log.pending.filter((p) => pattern.test(p.url)).length;
const gate = (w, fn, value) => vm.runInContext(fn + "(" + JSON.stringify(value) + ")", w.sandbox);

// ---- #618 item 3a: a comparison is Ready only when its report has the documented shape -----------------------------------

function finished(report, scanId = 101) {
  return { job_title: "Fictional Role", match_report: report, categories: [], questions: [], job_fit: null, scan_history_id: scanId, opportunity_id: null };
}
const SPARSE = { match_level: "Low", match_rationale: "Fictional sparse rationale.", strengths: [], required_qualification_gaps: [], requirements_met: [] };
const compareDeferred = (w, report) => {
  w.getEl("job-description-input").value = POSTING_A;
  const pending = w.getEl("job-compare-form").fire("submit", { preventDefault() {} });
  return { pending, reply: answer(w, COMPARE, ok(finished(report))) };
};

test("#618 C1 a comparison with no match level is not Ready", async () => {
  const w = world();
  const report = { ...SPARSE };
  delete report.match_level;
  const { pending, reply: r } = compareDeferred(w, report);
  await r; await pending;
  assert.equal(w.getEl("job-match-state").hidden, true, "not shown as ready");
  assert.equal(w.jobState().scanHistoryId, null, "nothing is kept from it");
});

test("#618 C2 a comparison whose match level is not text is not Ready", async () => {
  const w = world();
  const { pending, reply: r } = compareDeferred(w, { ...SPARSE, match_level: { value: "High" } });
  await r; await pending;
  assert.equal(w.getEl("job-match-state").hidden, true);
});

test("#618 C3 a comparison whose strengths are not a list of text is not Ready, and shows no internal error", async () => {
  const w = world();
  const { pending, reply: r } = compareDeferred(w, { ...SPARSE, strengths: "Fictional strength as text" });
  await r; await pending;
  assert.equal(w.getEl("job-match-state").hidden, true);
  assert.equal(/forEach|undefined|is not a function/.test(w.getEl("job-compare-error").textContent), false, "no internal wording is shown");
});

test("#618 C4 a comparison whose strengths hold a non-text entry is not Ready", async () => {
  const w = world();
  const { pending, reply: r } = compareDeferred(w, { ...SPARSE, strengths: ["Fictional strength", { text: "not text" }] });
  await r; await pending;
  assert.equal(w.getEl("job-match-state").hidden, true);
});

test("#618 C5 a comparison whose gap list is not a list is not Ready", async () => {
  const w = world();
  const { pending, reply: r } = compareDeferred(w, { ...SPARSE, required_qualification_gaps: { requirement: "Fictional gap" } });
  await r; await pending;
  assert.equal(w.getEl("job-match-state").hidden, true);
  assert.equal(/forEach|filter|is not a function/.test(w.getEl("job-compare-error").textContent), false, "no internal wording is shown");
});

test("#618 C6 control: a sparse valid comparison with empty lists is Ready", async () => {
  const w = world();
  const { pending, reply: r } = compareDeferred(w, SPARSE);
  await r; await pending;
  assert.equal(w.getEl("job-match-state").hidden, false, "shown as ready");
  assert.equal(w.jobState().scanHistoryId, 101);
});

test("#618 C7 control: a valid comparison without the met list is Ready, as the server allows", async () => {
  const w = world();
  const report = { ...SPARSE, strengths: ["Fictional strength"], required_qualification_gaps: [{ requirement: "Fictional gap", importance: "preferred", status: "partial", explanation: "x" }] };
  delete report.requirements_met;
  const { pending, reply: r } = compareDeferred(w, report);
  await r; await pending;
  assert.equal(w.getEl("job-match-state").hidden, false);
});

// ---- #618 item 3b: a discovery round is usable only at a stage the server returns, with question text ---------------------

test("#618 D1 a discovery reply with an unknown stage is not usable", () => {
  const w = world();
  assert.equal(gate(w, "isUsableDiscovery", { stage: "finished-early", questions: [{ id: "q1", question: "Fictional question?" }] }), false);
});

test("#618 D2 a question entry that is null is not usable", () => {
  const w = world();
  assert.equal(gate(w, "isUsableDiscovery", { stage: "questions", questions: [null] }), false);
});

test("#618 D3 a question entry with no question text is not usable", () => {
  const w = world();
  assert.equal(gate(w, "isUsableDiscovery", { stage: "questions", questions: [{ id: "q1", question: "   " }] }), false);
  assert.equal(gate(w, "isUsableDiscovery", { stage: "questions", questions: [{ id: "q1" }] }), false);
});

test("#618 D4 control: a questions round with real question text is usable", () => {
  const w = world();
  assert.equal(gate(w, "isUsableDiscovery", { stage: "questions", questions: [{ id: "q1", question: "Fictional question?", type: "detail" }] }), true);
});

test("#618 D5 control: a confirm round with no discovered facts is usable (a sparse valid reply)", () => {
  const w = world();
  assert.equal(gate(w, "isUsableDiscovery", { stage: "confirm", discovered_facts: [] }), true);
});

// ---- #618 item 3c: a build is Ready only with the resume shape the server guarantees, and some content the Word file shows ---

test("#618 B1 an arbitrary non-empty object is not a Ready resume", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", { resume_version_id: 9, resume_data: { foo: "Fictional" } }), false);
});

// (#619) B2 was "a name alone is Ready". Founder decision 3 (#618 8083704831): a name-only resume must NOT display Ready. Corrected here.
test("#618 B2 (corrected in #619) a saved resume with only a name is not Ready, though the server saved it", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", { resume_version_id: 9, resume_data: { name: "Fictional Candidate" } }), false);
});

test("#618 B3 a resume whose experience is not a list of entries is not a Ready resume", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", { resume_version_id: 9, resume_data: { name: "Fictional", summary: "Fictional summary.", experience: "Fictional job" } }), false);
  assert.equal(gate(w, "isFinishedBuild", { resume_version_id: 9, resume_data: { name: "Fictional", summary: "Fictional summary.", experience: ["Fictional job"] } }), false);
});

test("#618 B4 a resume whose skills are not text lines is not a Ready resume", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", { resume_version_id: 9, resume_data: { name: "Fictional", skills: [{ label: "Fictional" }] } }), false);
});

test("#618 B5 control: a saved resume with a name and a summary is Ready", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", { resume_version_id: 9, resume_data: { name: "Fictional Candidate", summary: "Fictional summary." } }), true);
});

test("#618 B6 control: a saved resume with a name and one experience entry is Ready", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", { resume_version_id: 9, resume_data: { name: "Fictional", experience: [{ title: "Fictional role", bullets: [] }] } }), true);
});

test("#618 B7 control: a saved resume with a name and one skill line is Ready", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", { resume_version_id: 9, resume_data: { name: "Fictional", skills: ["Fictional skill line"] } }), true);
});

// ---- #618 item 3d: Job Fit is asked only for a verified account, and shown only for the same job, account and lock ------------

const FIT_BASELINE = { letter: "C", band: "Fictional baseline band" };
function setFitState(w) {
  vm.runInContext("jobState.matchReport = " + JSON.stringify(SPARSE) + "; jobFitBaseline = " + JSON.stringify(FIT_BASELINE)
    + "; jobState.jobFit = jobFitBaseline; jobState.jobDescription = " + JSON.stringify(POSTING_A) + ";", w.sandbox);
}

test("#618 F1 with no verified account, no Job Fit request is sent", async () => {
  const w = world();
  setFitState(w);
  w.state.owner = null;
  const pending = vm.runInContext("refreshJobFit()", w.sandbox);
  await flush();
  assert.equal(requests(w, JOB_FIT), 0, "no request is sent without a verified account");
  await pending;
});

test("#618 F2 after a lock and a same-owner sign-in, a Job Fit reply from before the lock is not shown", async () => {
  const w = world();
  setFitState(w);
  const pending = vm.runInContext("refreshJobFit()", w.sandbox);
  await flush();
  w.lock();
  w.state.owner = "fictional-owner-a";
  await answer(w, JOB_FIT, ok({ job_fit: { letter: "A", band: "Fictional stale band" } }));
  await pending;
  assert.deepEqual(w.jobState().jobFit, FIT_BASELINE, "the earlier Job Fit does not replace the baseline");
});

test("#618 F3 control: the same account and the same job show their Job Fit", async () => {
  const w = world();
  setFitState(w);
  const pending = vm.runInContext("refreshJobFit()", w.sandbox);
  await flush();
  await answer(w, JOB_FIT, ok({ job_fit: { letter: "B", band: "Fictional current band", title: "Fictional role", verdict: "Fictional verdict.", open_gaps: [] } })); // (#619) the server's fit always carries title and verdict
  await pending;
  assert.equal(w.jobState().jobFit.letter, "B");
});

test("#618 F4 a Job Fit reply without a letter and band is not shown: the page says it could not be updated", async () => {
  const w = world();
  setFitState(w);
  const pending = vm.runInContext("refreshJobFit()", w.sandbox);
  await flush();
  await answer(w, JOB_FIT, ok({ job_fit: {} }));
  await pending;
  assert.equal(w.jobState().jobFit, null, "a malformed Job Fit is not kept as the fit");
  assert.equal(w.getEl("job-fit-after").hidden, false);
  assert.equal(/could not be updated/.test(w.getEl("job-fit-after").textContent), true);
});

// ---- #624: a build is Ready only with content the Word file prints (measured as backend/resume_builder.py measures it) ---------------

const ZW = "\u200b";
const READY = (resume) => ({ resume_version_id: 9, resume_data: resume });

test("#624 P1 an invisible-only summary is not a Ready resume", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", summary: ZW + ZW })), false);
});

test("#624 P2 an invisible-only skill is not a Ready resume", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", skills: [ZW + "\u2060"] })), false);
});

test("#624 P3 a bullet-only skill is not a Ready resume", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", skills: ["\u2022"] })), false);
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", skills: ["\u25e6 \u2219"] })), false);
});

test("#624 P4 experience metadata the Word file does not print is not a Ready resume", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", experience: [{ company: "Fictional Co", dates: "2020" }] })), false);
});

test("#624 P5 an additional section with a heading and no items is not a Ready resume", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", additional_sections: [{ heading: "Volunteering", items: [] }] })), false);
});

test("#624 P6 a name, contact and headline alone are not a Ready resume", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", contact: "fictional@example.test", headline: "Fictional role" })), false);
});

test("#624 P7 legitimate printable content stays Ready, including a typed bullet and invisible wrapping around real text", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", summary: "Fictional summary." })), true);
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", skills: ["Fictional skill"] })), true);
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", skills: ["\u2022 Fictional skill"] })), true);
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", skills: [ZW + "Fictional skill" + ZW] })), true);
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", experience: [{ title: "Fictional job" }] })), true);
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", experience: [{ title: "", bullets: ["Fictional bullet"] }] })), true);
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", additional_sections: [{ heading: "Volunteering", items: ["Fictional item"] }] })), true);
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", skills: ["", "Fictional skill"] })), true);
});

test("#624 P8 an entry with no printed content still makes the build not Ready, beside a valid summary", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", READY({ name: "Fictional", summary: "Fictional summary.", experience: [{}] })), false);
});
