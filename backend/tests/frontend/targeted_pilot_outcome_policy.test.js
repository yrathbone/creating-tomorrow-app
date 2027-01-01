// Targeted job pages: the founder-approved outcome policy (#619, sequential P2/A–D closure after #618). A save whose outcome the page cannot
// establish is an uncertain outcome: the member is asked to check, nothing is resent, and the prior confirmed state is kept. A 4xx reply is a
// refusal the server gave before any write. A resume with only a name, or with content-free entries, is never shown as Ready. Discovery facts
// and Job Fit must have their documented shape. Runs the real jobMatch.js in a bare VM with stand-in page elements (not a browser test).
// Every name, posting, account, and score is fictional.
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
const BUILD = /\/api\/career\/job-build-resume$/;
const DISCOVER = /\/api\/career\/job-discover$/;
const JOB_FIT = /\/api\/career\/job-fit$/;
const POSTING_A = "Fictional posting A: front desk coordinator at a fictional clinic.";

const BUILD_UNCERTAIN = "We couldn’t confirm whether your resume was saved. Check your saved resumes before trying again.";
const BUILD_UNFINISHED = "We couldn’t finish building your resume. Please try again.";
const COMPARE_UNCERTAIN = "We couldn’t confirm whether this job comparison was saved. Check your saved results before trying again.";
const COMPARE_UNFINISHED = "We couldn’t finish comparing this job. Please try again.";
const DISCOVER_UNFINISHED = "We couldn’t finish reviewing your answers. Please try again.";
const SIGN_IN_NOT_CONFIRMED = /could not be confirmed, so nothing was sent/;

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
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
const unreadable = (code) => ({ ok: code >= 200 && code < 300, status: code, json: async () => { throw new SyntaxError("Fictional unreadable body"); }, blob: async () => ({}) });
const ok = (body) => reply(200, body);
const answer = (w, pattern, value, how = "resolve") => {
  const next = w.log.pending.find((p) => !p.done && pattern.test(p.url));
  assert.ok(next, "expected a pending request matching " + pattern);
  next.done = true;
  if (how === "reject") next.d.reject(value); else next.d.resolve(value);
  return flush();
};
const requests = (w, pattern) => w.log.pending.filter((p) => pattern.test(p.url)).length;
const errorText = (w, id) => w.getEl(id).textContent;
const errorShown = (w, id) => w.getEl(id).hidden === false;
const gate = (w, fn, value) => vm.runInContext(fn + "(" + JSON.stringify(value) + ")", w.sandbox);

// A resume the member already has saved and confirmed on this page. It must survive every failed or unconfirmed build.
const PRIOR_RESUME = { name: "Fictional prior", summary: "Fictional prior summary." };
function withPriorBuild(w) {
  vm.runInContext("jobState.resumeVersionId = 5; jobState.tailoredResumeData = " + JSON.stringify(PRIOR_RESUME) + ";", w.sandbox);
}
function priorKept(w) {
  return w.jobState().resumeVersionId === 5 && JSON.stringify(w.jobState().tailoredResumeData) === JSON.stringify(PRIOR_RESUME);
}
function startBuild(w) {
  w.getEl("job-build-name").value = "Fictional Candidate";
  w.getEl("job-build-contact").value = "Fictional contact line";
  return w.getEl("job-build-btn").fire("click", {});
}
function submitCompare(w) {
  w.getEl("job-description-input").value = POSTING_A;
  return w.getEl("job-compare-form").fire("submit", { preventDefault() {} });
}
const VERSION_9 = (resumeData, extra = {}) => ok({ resume_data: resumeData, resume_version_id: 9, role_selection: [], term_report: [], ...extra });

// ---- Build: the nine controls for the save outcome, plus the content rule --------------------------------------------------------

test("#619 K1 control: a completed resume with a name and a summary is Ready and replaces the prior saved version", async () => {
  const w = world();
  withPriorBuild(w);
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, VERSION_9({ name: "Fictional Candidate", summary: "Fictional summary." }));
  await pending;
  assert.equal(errorShown(w, "job-build-error"), false, "no outcome message");
  assert.equal(w.getEl("job-build-done-state").hidden, false, "shown as ready");
  assert.equal(w.jobState().resumeVersionId, 9, "the new saved version is the current one");
});

test("#619 K2 an explicit pre-write refusal (422, no sentence) shows the approved failure wording and keeps the prior resume", async () => {
  const w = world();
  withPriorBuild(w);
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, reply(422, {}));
  await pending;
  assert.equal(errorText(w, "job-build-error"), BUILD_UNFINISHED);
  assert.equal(priorKept(w), true, "the prior confirmed resume is kept");
});

test("#619 K3 an explicit refusal with the server's sentence shows that sentence and keeps the prior resume", async () => {
  const w = world();
  withPriorBuild(w);
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, reply(400, { detail: "Fictional refusal: name and contact are required." }));
  await pending;
  assert.equal(errorText(w, "job-build-error"), "Fictional refusal: name and contact are required.");
  assert.equal(priorKept(w), true);
});

test("#619 K4 no reply at all: check-first wording, nothing resent, prior resume kept", async () => {
  const w = world();
  withPriorBuild(w);
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, new Error("Fictional connection lost"), "reject");
  await pending;
  assert.equal(errorText(w, "job-build-error"), BUILD_UNCERTAIN);
  await flush();
  assert.equal(requests(w, BUILD), 1, "no automatic resend");
  assert.equal(priorKept(w), true);
});

test("#619 K5 a 200 whose body cannot be read: check-first wording, prior resume kept", async () => {
  const w = world();
  withPriorBuild(w);
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, unreadable(200));
  await pending;
  assert.equal(errorText(w, "job-build-error"), BUILD_UNCERTAIN);
  assert.equal(priorKept(w), true);
});

test("#619 K6 HTTP 202 (pending) with a version identity: not Ready, check-first wording, prior resume kept", async () => {
  const w = world();
  withPriorBuild(w);
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, reply(202, { resume_data: { name: "Fictional", summary: "Fictional summary." }, resume_version_id: 9 }));
  await pending;
  assert.equal(errorText(w, "job-build-error"), BUILD_UNCERTAIN);
  assert.equal(w.getEl("job-build-done-state").hidden, true, "not shown as ready");
  assert.equal(priorKept(w), true);
});

test("#619 K7 HTTP 500 with no sentence is an uncertain outcome, not the failure wording (replaces the #618 O4 expectation)", async () => {
  const w = world();
  withPriorBuild(w);
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, reply(500, {}));
  await pending;
  assert.equal(errorText(w, "job-build-error"), BUILD_UNCERTAIN);
  await flush();
  assert.equal(requests(w, BUILD), 1, "no automatic resend");
  assert.equal(priorKept(w), true);
});

test("#619 K8 HTTP 502 is an uncertain outcome, check-first wording, prior resume kept", async () => {
  const w = world();
  withPriorBuild(w);
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, reply(502, {}));
  await pending;
  assert.equal(errorText(w, "job-build-error"), BUILD_UNCERTAIN);
  assert.equal(priorKept(w), true);
});

test("#619 K9 HTTP 504 is an uncertain outcome, check-first wording, prior resume kept", async () => {
  const w = world();
  withPriorBuild(w);
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, reply(504, {}));
  await pending;
  assert.equal(errorText(w, "job-build-error"), BUILD_UNCERTAIN);
  assert.equal(priorKept(w), true);
});

test("#619 K10 a name-only 200 with a valid version identity is not announced as Ready and does not replace the prior resume", async () => {
  const w = world();
  withPriorBuild(w);
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, VERSION_9({ name: "Fictional Candidate" }));
  await pending;
  assert.equal(w.getEl("job-build-done-state").hidden, true, "not shown as ready");
  assert.equal(errorText(w, "job-build-error"), BUILD_UNCERTAIN, "the member is asked to check saved resumes");
  assert.equal(priorKept(w), true, "the prior confirmed resume is not replaced by incomplete content");
});

test("#619 K11 HTTP 503 and HTTP 408 are uncertain outcomes, not refusals", async () => {
  for (const code of [503, 408]) {
    const w = world();
    withPriorBuild(w);
    const pending = startBuild(w);
    await flush();
    await answer(w, BUILD, reply(code, {}));
    await pending;
    assert.equal(errorText(w, "job-build-error"), BUILD_UNCERTAIN, "HTTP " + code);
  }
});

test("#619 K12 header-only and object-valued name are not Ready, and an experience entry with no content is not Ready", async () => {
  const w = world();
  for (const resume of [
    { name: "Fictional", contact: "Fictional contact", headline: "Fictional headline" },
    { name: { first: "Fictional" }, summary: "Fictional summary." },
    { name: "Fictional", experience: [{}] },
    { name: "Fictional", experience: [{ title: "", bullets: [] }] },
    { name: "Fictional", skills: ["   "] },
  ]) {
    assert.equal(gate(w, "isFinishedBuild", { resume_version_id: 9, resume_data: resume }), false, JSON.stringify(resume));
  }
});

test("#619 K13 control: sparse but real content is Ready (a skill line, an education line, a certification)", () => {
  const w = world();
  assert.equal(gate(w, "isFinishedBuild", { resume_version_id: 9, resume_data: { name: "Fictional", skills: ["Fictional skill"] } }), true);
  assert.equal(gate(w, "isFinishedBuild", { resume_version_id: 9, resume_data: { name: "Fictional", education: ["Fictional degree"] } }), true);
  assert.equal(gate(w, "isFinishedBuild", { resume_version_id: 9, resume_data: { name: "Fictional", certifications: ["Fictional cert"] } }), true);
});

// ---- Comparison: the same outcome rules, and sending only for a verified account ---------------------------------------------

const SPARSE = { match_level: "Low", match_rationale: "Fictional sparse rationale.", strengths: [], required_qualification_gaps: [], requirements_met: [] };
function finished(report, scanId = 101) {
  return { job_title: "Fictional Role", match_report: report, categories: [], questions: [], job_fit: null, scan_history_id: scanId, opportunity_id: null };
}

test("#619 P1 control: a same-text submit while the comparison is still out sends one request", async () => {
  const w = world();
  const first = submitCompare(w);
  await flush();
  const second = submitCompare(w);
  await flush();
  assert.equal(requests(w, COMPARE), 1, "no second request for the same posting in the same context");
  await answer(w, COMPARE, ok(finished(SPARSE)));
  await first; await second;
});

test("#619 P2 HTTP 503 with an empty body is an uncertain comparison, check-first wording (replaces the #618 O9 expectation)", async () => {
  const w = world();
  const pending = submitCompare(w);
  await flush();
  await answer(w, COMPARE, reply(503, {}));
  await pending;
  assert.equal(errorText(w, "job-compare-error"), COMPARE_UNCERTAIN);
  await flush();
  assert.equal(requests(w, COMPARE), 1, "no automatic resend");
});

test("#619 P3 HTTP 500 and HTTP 504 are uncertain comparisons, not the failure wording", async () => {
  for (const code of [500, 504]) {
    const w = world();
    const pending = submitCompare(w);
    await flush();
    await answer(w, COMPARE, reply(code, {}));
    await pending;
    assert.equal(errorText(w, "job-compare-error"), COMPARE_UNCERTAIN, "HTTP " + code);
  }
});

test("#619 P4 an explicit refusal with no sentence (422) shows the approved comparison failure wording", async () => {
  const w = world();
  const pending = submitCompare(w);
  await flush();
  await answer(w, COMPARE, reply(422, {}));
  await pending;
  assert.equal(errorText(w, "job-compare-error"), COMPARE_UNFINISHED);
});

test("#619 P5 with no verified account, no comparison is sent and the page says nothing was sent", async () => {
  const w = world();
  w.state.owner = null;
  const pending = submitCompare(w);
  await flush();
  assert.equal(requests(w, COMPARE), 0, "no request is sent without a verified account");
  assert.equal(SIGN_IN_NOT_CONFIRMED.test(errorText(w, "job-compare-error")), true);
  await pending;
});

// The schema's Low, Average, High and the team's other level words ("Strong", "Partial") are in use. The vocabulary is an open founder/Data
// decision, so the page shows the level text the server sent, exactly, and does not relabel it to another level.
test("#619 P6 control: a match level is shown exactly as the server sent it, with no relabel", async () => {
  const w = world();
  const pending = submitCompare(w);
  await flush();
  await answer(w, COMPARE, ok(finished({ ...SPARSE, match_level: "Strong" })));
  await pending;
  assert.equal(w.getEl("job-match-state").hidden, false, "shown as ready");
  assert.equal(w.jobState().matchReport.match_level, "Strong", "the level is not relabelled");
});

test("#619 P7 control: a comparison with a schema match level is Ready", async () => {
  const w = world();
  const pending = submitCompare(w);
  await flush();
  await answer(w, COMPARE, ok(finished({ ...SPARSE, match_level: "Average" })));
  await pending;
  assert.equal(w.getEl("job-match-state").hidden, false);
  assert.equal(w.jobState().matchReport.match_level, "Average", "the level is shown as the server sent it");
});

// ---- Discovery: confirmed facts have a usable typed shape before any history is kept -----------------------------------------

function discoveryRound(w, reply_) {
  w.getEl("job-description-input").value = POSTING_A;
  vm.runInContext("jobState.jobDescription = " + JSON.stringify(POSTING_A) + "; jobState.roundNumber = 1; jobState.history = [];", w.sandbox);
  const pending = w.getEl("job-questions-submit-btn").fire("click", {});
  return { pending, reply: answer(w, DISCOVER, reply_) };
}

test("#619 Q1 a confirmed fact that is null is not usable, and no history is kept from the round", async () => {
  const w = world();
  const { pending, reply: r } = discoveryRound(w, ok({ stage: "confirm", discovered_facts: [null] }));
  await r; await pending;
  assert.equal(w.jobState().history.length, 0, "the round's answers are not kept");
  assert.equal(errorText(w, "job-questions-error"), DISCOVER_UNFINISHED);
});

test("#619 Q2 a confirmed fact whose bullet text is not text is not usable", async () => {
  const w = world();
  const { pending, reply: r } = discoveryRound(w, ok({ stage: "confirm", discovered_facts: [{ category: "Fictional", bullet_text: 5 }] }));
  await r; await pending;
  assert.equal(errorText(w, "job-questions-error"), DISCOVER_UNFINISHED);
});

test("#619 Q3 control: a confirmed fact with text and a category is usable, and the round moves on", async () => {
  const w = world();
  const { pending, reply: r } = discoveryRound(w, ok({ stage: "confirm", discovered_facts: [{ id: "f1", category: "Fictional", bullet_text: "Fictional bullet." }] }));
  await r; await pending;
  assert.equal(errorShown(w, "job-questions-error"), false);
  assert.equal(w.jobState().discoveredFacts.length, 1);
});

test("#619 Q4 with no verified account, no discovery round is sent", async () => {
  const w = world();
  w.state.owner = null;
  const pending = w.getEl("job-questions-submit-btn").fire("click", {});
  await flush();
  assert.equal(requests(w, DISCOVER), 0, "no request is sent without a verified account");
  assert.equal(SIGN_IN_NOT_CONFIRMED.test(errorText(w, "job-questions-error")), true);
  await pending;
});

test("#619 Q5 a discovery refusal with no sentence shows the approved wording, not a status code", async () => {
  const w = world();
  const { pending, reply: r } = discoveryRound(w, reply(500, {}));
  await r; await pending;
  assert.equal(errorText(w, "job-questions-error"), DISCOVER_UNFINISHED);
  assert.equal(/Request failed/.test(errorText(w, "job-questions-error")), false);
});

// ---- Job Fit: only a finished Job Fit reply for the same job, account and lock is shown ------------------------------------

const FIT_BASELINE = { letter: "C", band: "Fictional baseline band" };
function setFitState(w) {
  vm.runInContext("jobState.matchReport = " + JSON.stringify(SPARSE) + "; jobFitBaseline = " + JSON.stringify(FIT_BASELINE)
    + "; jobState.jobFit = jobFitBaseline; jobState.jobDescription = " + JSON.stringify(POSTING_A) + ";", w.sandbox);
}
const FIT_UNAVAILABLE = /could not be updated/;

test("#619 J1 an HTTP 202 Job Fit reply is not shown, even when it looks complete", async () => {
  const w = world();
  setFitState(w);
  const pending = vm.runInContext("refreshJobFit()", w.sandbox);
  await flush();
  await answer(w, JOB_FIT, reply(202, { job_fit: { letter: "A", band: "Fictional band", title: "Fictional", verdict: "Fictional.", open_gaps: [] } }));
  await pending;
  assert.deepEqual(w.jobState().jobFit, null, "a pending reply is not kept as the fit");
  assert.equal(FIT_UNAVAILABLE.test(w.getEl("job-fit-after").textContent), true);
});

test("#619 J2 a Job Fit whose letter is outside the server's grades (A to D) is not shown", async () => {
  const w = world();
  setFitState(w);
  const pending = vm.runInContext("refreshJobFit()", w.sandbox);
  await flush();
  await answer(w, JOB_FIT, ok({ job_fit: { letter: "Z", band: "Fictional", title: "Fictional", verdict: "Fictional.", open_gaps: [] } }));
  await pending;
  assert.equal(w.jobState().jobFit, null);
});

test("#619 J3 a Job Fit with an open gap that is not an object is not shown", async () => {
  const w = world();
  setFitState(w);
  const pending = vm.runInContext("refreshJobFit()", w.sandbox);
  await flush();
  await answer(w, JOB_FIT, ok({ job_fit: { letter: "B", band: "80–89%", title: "Good fit", verdict: "Fictional.", open_gaps: [null] } }));
  await pending;
  assert.equal(w.jobState().jobFit, null);
});

test("#619 J4 control: a Job Fit with a grade A to D, a band, a title, and a verdict is shown", async () => {
  const w = world();
  setFitState(w);
  const pending = vm.runInContext("refreshJobFit()", w.sandbox);
  await flush();
  await answer(w, JOB_FIT, ok({ job_fit: { letter: "B", band: "80–89%", title: "Good fit", verdict: "Fictional.", open_gaps: [{ requirement: "Fictional gap", importance: "preferred" }] } }));
  await pending;
  assert.equal(w.jobState().jobFit.letter, "B");
});

test("#619 J5 with no verified account, no Job Fit request is sent (the existing gate, checked again)", async () => {
  const w = world();
  setFitState(w);
  w.state.owner = null;
  const pending = vm.runInContext("refreshJobFit()", w.sandbox);
  await flush();
  assert.equal(requests(w, JOB_FIT), 0);
  await pending;
});
