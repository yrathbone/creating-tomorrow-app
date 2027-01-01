// (#657) Dashboard "Continue comparison", the saved-link approval gate, and the draft notice and ready wording on the two build paths.
// Static checks on the shipped markup and script, plus small behavior checks that run two top-level functions from jobMatch.js in a bare VM
// with stand-in page elements. Synthetic data only. This is not a browser test and does not prove layout or focus.
// Run:  node --test backend/tests/frontend/job_resume_ready_657.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const HTML = fs.readFileSync(path.join(CAREER, "login.html"), "utf8");
const JOB = fs.readFileSync(path.join(CAREER, "js", "jobMatch.js"), "utf8");
const GENERAL = fs.readFileSync(path.join(CAREER, "js", "generalResume.js"), "utf8");
const LOGIN_JS = fs.readFileSync(path.join(CAREER, "login.js"), "utf8");
const DRAFT_COPY = "We\u2019ve kept a draft automatically. You can return to it in your resume history.";
const READY = "Your resume is ready to review.";

// The source of one top-level function: from its declaration to the first closing brace at column 0.
function topLevelFunction(source, name) {
  const start = source.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " is defined");
  const end = source.indexOf("\n}\n", start);
  assert.ok(end > start, name + " ends at column 0");
  return source.slice(start, end + 3);
}

// ---- dashboard entry ------------------------------------------------------------------------------------------

test("the dashboard Continue button is in My Job Search, above the Discover card, and hidden until a saved comparison exists", () => {
  const section = HTML.indexOf('id="job-search-section"');
  const card = HTML.indexOf('id="job-card"');
  assert.ok(section > 0 && card > section, "My Job Search section comes before the Discover card");
  const m = HTML.match(/<button type="button" id="dashboard-continue-btn"[^>]*>([^<]*)<\/button>/);
  assert.ok(m, "the button exists");
  assert.ok(m.index > section && m.index < card, "inside My Job Search, before the Discover card");
  assert.strictEqual(m[1], "Continue comparison");
  assert.match(m[0], /\bhidden\b/, "hidden by default");
  assert.strictEqual((HTML.match(/id="dashboard-continue-btn"/g) || []).length, 1, "one element");
});

test("the dashboard button is refreshed after the scan history loads on sign-in, and again when the Discover card closes", () => {
  const profile = LOGIN_JS.slice(LOGIN_JS.indexOf("async function showProfileStep()"));
  const loaded = profile.indexOf("await loadScanHistory();");
  const restored = profile.indexOf("restoreCurrentJobTarget();");
  assert.ok(loaded > 0 && restored > loaded, "restored after the scan history has loaded, on sign-in");
  const closeAt = LOGIN_JS.indexOf('document.getElementById("job-close-btn").addEventListener("click"');
  assert.ok(closeAt > 0, "the close button has a listener");
  const refreshListener = LOGIN_JS.indexOf('document.getElementById("job-close-btn").addEventListener("click"', closeAt + 10);
  assert.ok(refreshListener > closeAt, "a second close listener, after the first, brings the button back");
  assert.ok(LOGIN_JS.slice(refreshListener, refreshListener + 200).includes("restoreCurrentJobTarget();"), "its body refreshes the dashboard button");
  // The first close listener is unchanged: the card is hidden in the same statement block as before.
  assert.match(LOGIN_JS, /getElementById\("job-close-btn"\)\.addEventListener\("click", \(\) => \{\s*(\/\/[^\n]*\n\s*)?if \(typeof cancelJobVoiceInput === "function"\) cancelJobVoiceInput\(\{ quiet: true \}\);\s*(if \(typeof retireJobComparison === "function"\) retireJobComparison\(\);[^\n]*\n\s*)?document\.getElementById\("job-card"\)\.hidden = true;\s*\}\)/);
});

test("syncDashboardContinue: shown only for a recoverable comparison while the Discover card is closed", () => {
  const { sync, els, openCalls, setHistory } = loadSync();
  const btn = els["dashboard-continue-btn"];
  const latest = { id: 9, job_title: "Instructional Designer at Brightpath", result_data: { match_report: { match_level: "High" } } };

  sync(latest);
  assert.strictEqual(btn.hidden, false, "card closed and a recoverable comparison: shown");
  assert.strictEqual(btn.textContent, "Continue comparison");
  assert.strictEqual(btn.attrs["aria-label"], "Continue comparison: Instructional Designer at Brightpath");
  assert.strictEqual(btn.title, "Instructional Designer at Brightpath");

  els["job-card"].hidden = false;
  sync(latest);
  assert.strictEqual(btn.hidden, true, "a job is open on the card: hidden, so the card is never replaced from the dashboard");

  els["job-card"].hidden = true;
  sync({ id: 10, result_data: {} });
  assert.strictEqual(btn.hidden, true, "no match report: nothing to reopen");

  sync(null);
  assert.strictEqual(btn.hidden, true, "no comparison at all: hidden");

  sync(latest);
  assert.strictEqual(btn.hidden, false);
  setHistory([latest]); // the comparison is in the page's history, as it is on the page
  btn.onclick();
  assert.strictEqual(btn.hidden, true, "pressing it hides it while the card opens");
  assert.deepStrictEqual(openCalls, [latest], "it reopens the same saved comparison");
});

// ---- saved-link approval gate -----------------------------------------------------------------------------------

test("the approval box shows only for a comparison started from a saved link, after a confirmed resume version", () => {
  const cases = [
    { name: "saved link and a confirmed version", state: { opportunityId: 4, resumeVersionId: 77 }, shown: true },
    { name: "saved link, build not confirmed (no version)", state: { opportunityId: 4, resumeVersionId: null }, shown: false },
    { name: "unrelated comparison (no saved link), confirmed version", state: { opportunityId: null, resumeVersionId: 77 }, shown: false },
    { name: "nothing started", state: { opportunityId: null, resumeVersionId: null }, shown: false },
  ];
  for (const c of cases) {
    const box = loadApproval(c.state);
    assert.strictEqual(box.hidden, !c.shown, c.name);
  }
});

// ---- ready wording and draft notices -------------------------------------------------------------------------

test("the targeted build says the approved ready sentence only after a confirmed save, and the old sentence is gone", () => {
  assert.strictEqual((JOB.match(/jobStepDone\("Your resume is ready to review\."\)/g) || []).length, 1, "one confirmed-success site");
  const done = HTML.indexOf('id="job-build-done-state"');
  assert.match(HTML.slice(done, done + 200), /<p class="success">Your resume is ready to review\.<\/p>/, "the done state uses the approved sentence");
  const guard = JOB.indexOf("if (res.status !== 200 || !isFinishedBuild(data)) throw uncertainOutcome(JOB_BUILD_UNCERTAIN);");
  assert.ok(guard > 0 && JOB.indexOf(READY, guard) > guard, "the sentence comes after the confirmed-success guard");
  for (const [name, text] of [["login.html", HTML], ["jobMatch.js", JOB], ["generalResume.js", GENERAL]]) {
    assert.doesNotMatch(text, /tailored resume is ready/, name + " has no old tailored sentence");
  }
});

test("the general build shows the approved draft notice only on its confirmed ready branch", () => {
  const start = HTML.indexOf('id="general-resume-done"');
  const notice = HTML.match(/<p class="hint" id="general-draft-notice" hidden>([^<]*)<\/p>/);
  assert.ok(notice, "the notice is in the markup, hidden");
  assert.strictEqual(notice[1], DRAFT_COPY, "exact approved wording");
  assert.ok(notice.index > start && notice.index < HTML.indexOf('id="general-resume-template"', start), "inside the general done state");
  assert.strictEqual((HTML.match(/id="general-draft-notice"/g) || []).length, 1, "one element");

  const shows = [...GENERAL.matchAll(/generalDraftNotice\.hidden = false;/g)].map((x) => x.index);
  assert.strictEqual(shows.length, 1, "shown from exactly one place");
  const readyBranch = GENERAL.indexOf('if (outcome === "ready") {');
  assert.ok(readyBranch > 0 && shows[0] > readyBranch, "that place is inside the ready branch");
  const failureStart = GENERAL.indexOf("// Never a success", readyBranch);
  assert.ok(failureStart > shows[0], "and before the failure path");
  assert.match(GENERAL, /function hideAllGeneralResumeStates\(\) \{[\s\S]*?generalDraftNotice\.hidden = true;[\s\S]*?\n\}/, "hidden whenever the card changes state");
  for (const [name, text] of [["generalResume.js", GENERAL], ["jobMatch.js", JOB], ["login.js", LOGIN_JS]]) {
    assert.doesNotMatch(text, /kept a draft automatically/, name + " keeps the copy in the markup only");
  }
});

// ---- helpers --------------------------------------------------------------------------------------------------

function loadSync() {
  const els = {};
  const element = (id) => {
    els[id] = { id, hidden: false, textContent: "", title: "", attrs: {}, onclick: null, setAttribute(k, v) { this.attrs[k] = v; } };
    return els[id];
  };
  element("dashboard-continue-btn");
  element("job-card").hidden = true;
  const openCalls = [];
  const sandbox = {
    document: { getElementById: (id) => els[id] || null },
    openSavedScanReport: (entry) => openCalls.push(entry),
    allScanHistory: [], // (#659) the page's history; a click reopens only a comparison still in it
  };
  vm.createContext(sandbox);
  vm.runInContext(topLevelFunction(JOB, "syncDashboardContinue") + "\n", sandbox);
  return { sync: sandbox.syncDashboardContinue, els, openCalls, setHistory: (entries) => { sandbox.allScanHistory = entries; } };
}

function loadApproval(jobState) {
  const box = { hidden: false };
  const status = { textContent: "" };
  const sandbox = {
    jobState,
    document: { getElementById: (id) => (id === "job-opportunity-approval" ? box : id === "job-opportunity-approval-status" ? status : null) },
  };
  vm.createContext(sandbox);
  vm.runInContext(topLevelFunction(JOB, "showOpportunityApproval") + "\nshowOpportunityApproval();\n", sandbox);
  return box;
}
