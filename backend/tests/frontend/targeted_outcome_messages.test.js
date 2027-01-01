// Targeted job pages: the member is told the right outcome (#618, item 4). A resume or comparison request whose reply never arrives, or whose
// reply does not confirm a save, is an uncertain outcome. The member is asked to check their saved results, and nothing is resent. A refusal
// the server answered is a confirmed failure, shown with the server's own sentence, or with the approved "We couldn’t finish…" message. Runs the
// real jobMatch.js in a bare VM with stand-in page elements (not a browser test). Every name, posting, and score is fictional.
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
const POSTING_A = "Fictional posting A: front desk coordinator at a fictional clinic.";

const BUILD_UNCERTAIN = "We couldn’t confirm whether your resume was saved. Check your saved resumes before trying again.";
const BUILD_UNFINISHED = "We couldn’t finish building your resume. Please try again.";
const COMPARE_UNCERTAIN = "We couldn’t confirm whether this job comparison was saved. Check your saved results before trying again.";
const COMPARE_UNFINISHED = "We couldn’t finish comparing this job. Please try again.";

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function world() {
  const log = { pending: [] };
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
    updateDashboardSummary() {},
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
  return { getEl, log, sandbox, state, jobState: () => sandbox.__jobState };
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

function startBuild(w) {
  w.getEl("job-build-name").value = "Fictional Candidate";
  w.getEl("job-build-contact").value = "Fictional contact line";
  return w.getEl("job-build-btn").fire("click", {});
}
function submitCompare(w) {
  w.getEl("job-description-input").value = POSTING_A;
  return w.getEl("job-compare-form").fire("submit", { preventDefault() {} });
}

// ---- #618 item 4: a resume build whose save is not confirmed -------------------------------------------------------------

test("#618 O1 a resume build whose reply never arrives says the save is unconfirmed, and nothing is resent", async () => {
  const w = world();
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, new Error("Fictional connection lost"), "reject");
  await pending;
  assert.equal(errorShown(w, "job-build-error"), true);
  assert.equal(errorText(w, "job-build-error"), BUILD_UNCERTAIN, "the approved unknown-outcome wording is shown");
  await flush();
  assert.equal(requests(w, BUILD), 1, "no automatic resend");
});

test("#618 O2 a resume build whose reply body cannot be read says the save is unconfirmed", async () => {
  const w = world();
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, unreadable(200));
  await pending;
  assert.equal(errorText(w, "job-build-error"), BUILD_UNCERTAIN);
});

test("#618 O3 a resume build answered with HTTP 202 says the save is unconfirmed, not that it failed", async () => {
  const w = world();
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, reply(202, { resume_data: { name: "Fictional", summary: "Fictional." }, resume_version_id: 9 }));
  await pending;
  assert.equal(errorText(w, "job-build-error"), BUILD_UNCERTAIN);
});

// (#619) O4 was "a 500 with no sentence shows the failure wording". Founder decision 2 (#618 8083704831): a 5xx may have saved a version, so it is
// an uncertain outcome. Corrected here; the 4xx refusal with no sentence keeps the approved failure wording (see targeted_pilot_outcome_policy K2).
test("#618 O4 (corrected in #619) a 500 with no sentence is an uncertain outcome: check first, not the failure wording", async () => {
  const w = world();
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, reply(500, {}));
  await pending;
  assert.equal(errorText(w, "job-build-error"), BUILD_UNCERTAIN);
  assert.equal(/Request failed/.test(errorText(w, "job-build-error")), false);
});

test("#618 O5 control: a refusal the server explains is shown with its own sentence, and is not an uncertain outcome", async () => {
  const w = world();
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, reply(400, { detail: "Fictional refusal: name and contact are required." }));
  await pending;
  assert.equal(errorText(w, "job-build-error"), "Fictional refusal: name and contact are required.");
});

test("#618 O6 control: a finished resume build is Ready and shows no outcome message", async () => {
  const w = world();
  const pending = startBuild(w);
  await flush();
  await answer(w, BUILD, ok({ resume_data: { name: "Fictional Candidate", summary: "Fictional summary." }, resume_version_id: 9, role_selection: [], term_report: [] }));
  await pending;
  assert.equal(errorShown(w, "job-build-error"), false);
  assert.equal(w.jobState().resumeVersionId, 9);
});

// ---- #618 item 4: a comparison whose save is not confirmed ------------------------------------------------------------------

test("#618 O7 a comparison whose reply never arrives says the save is unconfirmed", async () => {
  const w = world();
  const pending = submitCompare(w);
  await flush();
  await answer(w, COMPARE, new Error("Fictional connection lost"), "reject");
  await pending;
  assert.equal(errorText(w, "job-compare-error"), COMPARE_UNCERTAIN);
  await flush();
  assert.equal(requests(w, COMPARE), 1, "no automatic resend");
});

test("#618 O8 a 200 comparison with no saved scan identity says the save is unconfirmed", async () => {
  const w = world();
  const pending = submitCompare(w);
  await flush();
  await answer(w, COMPARE, ok({ match_report: { match_level: "Low", match_rationale: "Fictional.", strengths: [] }, categories: [], questions: [] }));
  await pending;
  assert.equal(errorText(w, "job-compare-error"), COMPARE_UNCERTAIN);
});

// (#619) O9 was "a 500 with no sentence shows the comparison failure wording". Corrected for the same reason as O4 (#618 8083704831).
test("#618 O9 (corrected in #619) a comparison answered 500 with no sentence is an uncertain outcome: check first", async () => {
  const w = world();
  const pending = submitCompare(w);
  await flush();
  await answer(w, COMPARE, reply(500, {}));
  await pending;
  assert.equal(errorText(w, "job-compare-error"), COMPARE_UNCERTAIN);
});

test("#618 O10 control: a comparison refused with the server's own sentence shows that sentence", async () => {
  const w = world();
  const pending = submitCompare(w);
  await flush();
  await answer(w, COMPARE, reply(409, { detail: "Fictional conflict: that job comparison no longer exists." }));
  await pending;
  assert.equal(errorText(w, "job-compare-error"), "Fictional conflict: that job comparison no longer exists.");
});
