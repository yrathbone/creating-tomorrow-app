// Job Fit after the member's answers (#521). Editing or removing a reviewed answer hides the grade on screen at once; one recomputation
// runs for the same comparison when the edit is committed (or on Remove); only the latest reply for the same comparison and account is
// shown; a failed recomputation shows no grade; and the note never claims a better score by itself.
// Runs the real frontend/career/js/jobMatch.js in a bare VM with stand-in page elements and a scripted authedFetch. Synthetic fixtures only:
// no network, no AI call, no saved data.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const SOURCE = fs.readFileSync(path.join(CAREER, "js", "jobMatch.js"), "utf8");

const REPORT = { match_level: "Partial", match_rationale: "Synthetic comparison.", strengths: [], required_qualification_gaps: [] };
const OTHER_REPORT = { match_level: "Partial", match_rationale: "Synthetic second comparison.", strengths: [], required_qualification_gaps: [] };
const FIT_C = { letter: "C", band: "Partial", title: "Fictional Analyst", verdict: "Partly matches.", open_gaps: [] };
const FIT_B = { letter: "B", band: "Strong", title: "Fictional Analyst", verdict: "Mostly matches.", open_gaps: [] };
const FACT = { category: "Skills", bullet_text: "Built a fictional reporting dashboard for three teams over two years." };
const EDITED = "Built a fictional reporting dashboard for three teams over two years, with weekly review.";

function makeWorld() {
  const created = [];
  const byId = {};
  const state = { account: "member-a" };
  const requests = [];
  const element = (tag, id = "") => {
    const handlers = {};
    const el = {
      tagName: tag, id, hidden: false, value: "", textContent: "", innerHTML: "", className: "", dataset: {}, style: {}, children: [], disabled: false,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      fire(type, ev = {}) { (handlers[type] || []).forEach((fn) => fn(ev)); },
      appendChild(c) { this.children.push(c); return c; },
      setAttribute() {}, removeAttribute() {}, getAttribute: () => null, querySelector: () => null, querySelectorAll: () => [],
      focus() {}, scrollIntoView() {}, remove() {}, matches: () => false, closest: () => null, click() {},
    };
    return el;
  };
  const document = {
    getElementById(id) { return (byId[id] = byId[id] || element("div", id)); },
    createElement(tag) { const el = element(tag); created.push(el); return el; },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const sandbox = {
    document, console, setTimeout, clearTimeout, JSON,
    currentPageOwnerSub: () => state.account,
    authedFetch: (url, opts) => new Promise((resolve, reject) => {
      requests.push({ url, body: JSON.parse(opts.body), resolve, reject });
    }),
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox);
  const w = {
    state, requests,
    run: (code) => vm.runInContext(code, sandbox),
    el: (id) => document.getElementById(id),
    textareas: () => created.filter((e) => e.tagName === "textarea"),
    buttons: () => created.filter((e) => e.tagName === "button"),
    settle: () => new Promise((r) => setImmediate(r)),
    setReport(report) {
      sandbox.__r = report;
      vm.runInContext("jobState.matchReport = __r;", sandbox);
    },
    reply: (i, fit) => requests[i].resolve(fit ? { ok: true, json: async () => ({ job_fit: fit }) } : { ok: false, json: async () => ({}) }),
    fail: (i) => requests[i].reject(new Error("offline")),
    // Sets up a comparison that already shows `shown`, with `baseline` as the comparison's own fit, and renders the answers.
    comparison({ baseline = FIT_C, shown = FIT_B, facts = [FACT], report = REPORT } = {}) {
      sandbox.__report = report;
      sandbox.__facts = facts;
      sandbox.__baseline = baseline;
      sandbox.__shown = shown;
      vm.runInContext("jobState.matchReport = __report; jobState.discoveredFacts = __facts; jobFitBaseline = __baseline;" +
        " jobState.jobFit = __shown; renderJobFit(__shown); renderFactsReview();", sandbox);
    },
  };
  return w;
}

test("an edit hides the grade on screen at once and sends nothing until the edit is committed", () => {
  const w = makeWorld();
  w.comparison();
  const box = w.textareas()[0];
  box.value = EDITED;
  box.fire("input");
  box.fire("input");
  assert.strictEqual(w.run("jobState.jobFit"), null);
  assert.strictEqual(w.el("job-fit-block").hidden, true);
  assert.strictEqual(w.el("job-fit-after").hidden, true);
  assert.strictEqual(w.requests.length, 0);
});

test("committing one edit makes one recomputation for the same comparison; the note reports the direction", async () => {
  const w = makeWorld();
  w.comparison();
  const box = w.textareas()[0];
  box.value = EDITED;
  box.fire("input");
  box.fire("input");
  box.fire("change");
  assert.strictEqual(w.requests.length, 1);
  assert.strictEqual(w.requests[0].url, "/api/career/job-fit");
  assert.deepStrictEqual(w.requests[0].body.match_report, REPORT);
  assert.strictEqual(w.requests[0].body.confirmed_facts[0].bullet_text, EDITED);
  w.reply(0, FIT_B);
  await w.settle();
  assert.strictEqual(w.el("job-fit-letter").textContent, "B");
  assert.strictEqual(w.el("job-fit-block").hidden, false);
  assert.strictEqual(w.el("job-fit-after").textContent, "Job Fit after your answers: B (Strong), up from C.");
  assert.strictEqual(w.el("job-fit-after").hidden, false);
});

test("removing the only answer shows the comparison's own fit and claims no change", async () => {
  const w = makeWorld();
  w.comparison({ baseline: FIT_C, shown: FIT_B });
  w.buttons().find((b) => b.textContent === "Remove").fire("click");
  assert.strictEqual(w.requests.length, 1);
  assert.deepStrictEqual(w.requests[0].body.confirmed_facts, []);
  assert.strictEqual(w.run("jobState.jobFit"), null, "the old grade is not kept while the recomputation runs");
  w.reply(0, FIT_C);
  await w.settle();
  assert.strictEqual(w.el("job-fit-letter").textContent, "C");
  assert.strictEqual(w.el("job-fit-after").hidden, true);
  assert.doesNotMatch(w.el("job-fit-after").textContent, /up from|down from/);
});

test("a downward change is reported as down, never as an improvement", async () => {
  const w = makeWorld();
  w.comparison({ baseline: FIT_B, shown: FIT_B });
  const box = w.textareas()[0];
  box.value = EDITED;
  box.fire("input");
  box.fire("change");
  w.reply(0, FIT_C);
  await w.settle();
  assert.strictEqual(w.el("job-fit-after").textContent, "Job Fit after your answers: C (Partial), down from B.");
  assert.doesNotMatch(w.el("job-fit-after").textContent, /up from/);
});

test("a late reply to an overtaken edit is ignored, even when it arrives after the newer reply", async () => {
  const w = makeWorld();
  w.comparison({ baseline: FIT_C, shown: FIT_B });
  const box = w.textareas()[0];
  box.value = EDITED;
  box.fire("input");
  box.fire("change"); // request 0
  box.fire("input"); // overtakes request 0
  box.fire("change"); // request 1
  assert.strictEqual(w.requests.length, 2);
  w.reply(1, FIT_B);
  await w.settle();
  w.reply(0, FIT_C); // the older reply arrives last
  await w.settle();
  assert.strictEqual(w.el("job-fit-letter").textContent, "B");
  assert.strictEqual(w.run("jobState.jobFit.letter"), "B");
  assert.strictEqual(w.el("job-fit-after").textContent, "Job Fit after your answers: B (Strong), up from C.");
});

test("a reply for an earlier comparison is discarded after a job switch", async () => {
  const w = makeWorld();
  w.comparison({ baseline: FIT_C, shown: FIT_B });
  const box = w.textareas()[0];
  box.value = EDITED;
  box.fire("input");
  box.fire("change");
  w.setReport(OTHER_REPORT); // the member opens a different comparison while the reply is in flight
  w.reply(0, FIT_B);
  await w.settle();
  assert.strictEqual(w.el("job-fit-block").hidden, true);
  assert.strictEqual(w.run("jobState.jobFit"), null);
});

test("a reply is discarded when the account changes while it is in flight", async () => {
  const w = makeWorld();
  w.comparison({ baseline: FIT_C, shown: FIT_B });
  const box = w.textareas()[0];
  box.value = EDITED;
  box.fire("input");
  box.fire("change");
  w.state.account = "member-b";
  w.reply(0, FIT_B);
  await w.settle();
  assert.strictEqual(w.el("job-fit-block").hidden, true);
  assert.strictEqual(w.run("jobState.jobFit"), null);
});

test("a failed recomputation hides the old grade and says so; a network error does the same", async () => {
  const w = makeWorld();
  w.comparison({ baseline: FIT_C, shown: FIT_B });
  const box = w.textareas()[0];
  box.value = EDITED;
  box.fire("input");
  box.fire("change");
  w.reply(0, null); // HTTP failure
  await w.settle();
  assert.strictEqual(w.el("job-fit-block").hidden, true);
  assert.strictEqual(w.run("jobState.jobFit"), null);
  assert.match(w.el("job-fit-after").textContent, /could not be updated/);
  assert.strictEqual(w.el("job-fit-after").hidden, false);

  box.fire("change");
  w.fail(1); // network failure
  await w.settle();
  assert.strictEqual(w.el("job-fit-block").hidden, true);
  assert.match(w.el("job-fit-after").textContent, /could not be updated/);
});

test("no request is sent without a comparison", async () => {
  const w = makeWorld();
  w.run("jobState.matchReport = null; jobFitBaseline = null;");
  await w.run("refreshJobFit()");
  assert.strictEqual(w.requests.length, 0);
});
