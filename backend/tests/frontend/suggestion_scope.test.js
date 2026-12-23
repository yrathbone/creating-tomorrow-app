// Suggestion cards on the job-match resume (#280 audit, #509): every card, its Add button and the Undo button belong to the resume and the
// account they were loaded for. Runs the REAL frontend/career/js/jobMatch.js in a bare VM with stand-in page elements and a scripted
// authedFetch. A held response lets a test answer LATE, after the page has switched resume, rebuilt, reset or changed account.
// Fictional data only; no network. The stand-in elements check behavior and wiring, not screen-reader output.
// Run:  node --test backend/tests/frontend/suggestion_scope.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");
const HOLD = Symbol("hold");
const ACCOUNT_A = "aaaaaaaa-0000-4000-8000-00000000000a"; // fictional
const ACCOUNT_B = "bbbbbbbb-0000-4000-8000-00000000000b"; // fictional

function makeEl(id) {
  const handlers = {};
  let text = "";
  return {
    id, hidden: false, disabled: false, value: "", innerHTML: "", className: "", dataset: {}, style: {}, open: false,
    children: [], parent: null,
    get textContent() { return text; },
    set textContent(v) {
      text = String(v);
      if (text === "") { this.children.forEach((c) => { c.parent = null; }); this.children.length = 0; }
    },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild(c) { this.children.push(c); c.parent = this; return c; },
    remove() {
      if (!this.parent) return;
      const i = this.parent.children.indexOf(this);
      if (i >= 0) this.parent.children.splice(i, 1);
      this.parent = null;
    },
    setAttribute() {}, getAttribute: () => null, removeAttribute() {},
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    fire(type, ev = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(ev))); },
    focus() {}, scrollIntoView() {},
    _id: id,
  };
}

const toRes = (r) => ({ ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body, text: async () => JSON.stringify(r.body) });

// answer(call) returns { status, body } now, or HOLD to keep the request open until the test releases it.
function world(answer) {
  const calls = [];
  const held = [];
  const els = new Map();
  const getEl = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  const account = { sub: ACCOUNT_A };
  const sandbox = {
    window: { confirm: () => true },
    document: {
      getElementById: getEl,
      createElement: () => makeEl("created"), createTextNode: () => makeEl("text"),
      querySelector: () => null, querySelectorAll: () => [], body: makeEl("body"),
    },
    URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
    Event: function Event() {},
    alert() {}, prefillResumeHeader() {}, startProcessingState() {}, stopProcessingState() {}, carryLayoutChoice() {},
    escapeHtml: (t) => String(t), todayIso: () => "2026-12-23", addApplication: async () => {},
    loadScanHistory: async () => {}, loadResumeVersions: async () => {}, loadSkills: async () => {}, revealCareerProfileSections() {},
    allScanHistory: [], formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    // The account this page belongs to (login.js). A test changes it to simulate a switch of account on the page.
    currentPageOwnerSub: () => account.sub,
    authedFetch: (url, init = {}) => {
      const call = { url, method: init.method || "GET", body: init.body || null };
      calls.push(call);
      const r = answer(call);
      if (r === HOLD) {
        let resolve;
        const promise = new Promise((res) => { resolve = res; });
        held.push({ call, resolve });
        return promise;
      }
      return Promise.resolve(toRes(r));
    },
  };
  vm.createContext(sandbox);
  vm.runInContext([
    read("js", "resumeDownload.js"), read("js", "evidenceView.js"), read("js", "jobMatch.js"),
    "this.__api = { loadSuggestions, resetJobTarget, clearSuggestions };",
    "this.__jobState = jobState;",
  ].join("\n"), sandbox);
  const w = {
    api: sandbox.__api, jobState: sandbox.__jobState, calls, account,
    el: getEl,
    list: () => getEl("job-suggestions-list").children,
    status: () => getEl("job-suggestions-status").textContent,
    undoVisible: () => !getEl("job-suggestions-undo-btn").hidden,
    // Answers a held request matching url and method: the oldest, or the newest with pick "newest". The caller awaits the page's own promise.
    release(urlPattern, method, status, body, pick = "oldest") {
      const matches = held.map((h, i) => i).filter((i) => urlPattern.test(held[i].call.url) && held[i].call.method === method);
      assert.ok(matches.length > 0, "a held " + method + " request matches " + urlPattern);
      const i = pick === "newest" ? matches[matches.length - 1] : matches[0];
      const [entry] = held.splice(i, 1);
      entry.resolve(toRes({ status, body }));
    },
    heldCount: () => held.length,
    callsTo: (pattern, method) => calls.filter((c) => pattern.test(c.url) && (!method || c.method === method)),
  };
  return w;
}

const card = (term, role, text) => ({
  term, importance: "required", experience_index: 0, role, organization: "Fictional Co",
  source_sentence: "A fictional sentence about " + term + ".", suggested_text: text, before_bullets: ["An existing bullet"],
});
const SUG_101 = [card("SQL", "Analyst", "Wrote SQL reports for the fictional team.")];
const SUG_202 = [card("Beta", "Coordinator", "Coordinated the fictional beta launch.")];
const SUG_ALPHA = [card("Alpha", "Analyst", "Alpha wording.")];
const SUG_GAMMA = [card("Gamma", "Analyst", "Gamma wording.")];
const APPLIED_101 = [{ term: "SQL", role: "Analyst", text: "Wrote SQL reports for the fictional team." }];

const suggestionsUrl = (id) => new RegExp("/resume-versions/" + id + "/suggestions$");
const applyUrl = (id) => new RegExp("/resume-versions/" + id + "/suggestions/apply$");
const undoUrl = (id) => new RegExp("/resume-versions/" + id + "/suggestions/undo$");

// Find a node by its own text (the card's buttons, for example).
function findByText(node, text) {
  if (node.textContent === text) return node;
  for (const c of node.children || []) {
    const found = findByText(c, text);
    if (found) return found;
  }
  return null;
}
const addButton = (c) => findByText(c, "Add to this resume");
const cardTerm = (c) => c.children[0].textContent;

// A responder for the common case: each resume answers with its own suggestions, and the change endpoints echo a resume.
// Keeps each resume's applied wording between calls, as the server does: an Add shows Undo, an Undo clears it.
function answerFor(suggestionsByResume, extra = {}) {
  const applied = Object.assign({}, extra.applied || {});
  return (call) => {
    let m = call.url.match(/\/resume-versions\/(\d+)\/suggestions$/);
    if (m && call.method === "GET") return { status: 200, body: { suggestions: suggestionsByResume[m[1]] || [], applied: applied[m[1]] || [] } };
    m = call.url.match(/\/resume-versions\/(\d+)\/suggestions\/(apply|undo)$/);
    if (m) {
      applied[m[1]] = m[2] === "apply" ? APPLIED_101 : [];
      return { status: 200, body: { resume_data: { term_report: [{ term: "SQL", status: "placed" }], applied_suggestions: applied[m[1]] } } };
    }
    return { status: 200, body: {} };
  };
}

// ---- normal actions still work --------------------------------------------------------------------------------------------
test("normal: a suggestion loads for the resume on screen and renders its card", async () => {
  const w = world(answerFor({ 101: SUG_101 }));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  assert.strictEqual(w.list().length, 1);
  assert.strictEqual(cardTerm(w.list()[0]), "SQL (required)");
  assert.strictEqual(w.callsTo(suggestionsUrl(101), "GET").length, 1);
});

test("normal: Add on the resume on screen sends the change to that resume, shows the result, and offers Undo", async () => {
  const w = world(answerFor({ 101: SUG_101 }, { applied: { 101: [] } }));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  await addButton(w.list()[0]).fire("click");
  const applies = w.callsTo(applyUrl(101), "POST");
  assert.strictEqual(applies.length, 1, "one change, sent to resume 101");
  const body = JSON.parse(applies[0].body);
  assert.deepStrictEqual(body.choices, [{ term: "SQL", experience_index: 0, text: "Wrote SQL reports for the fictional team." }]);
  assert.strictEqual(w.callsTo(/\/resume-versions\/\d+\/suggestions\/apply$/).length, 1);
  assert.ok(w.jobState.tailoredResumeData, "the new resume data is kept for the resume on screen");
  assert.strictEqual(w.undoVisible(), true, "Undo is offered once a wording is added");
});

test("normal: Undo on the resume on screen sends the undo to that resume and clears the offer", async () => {
  const w = world(answerFor({ 101: SUG_101 }, { applied: { 101: APPLIED_101 } }));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  assert.strictEqual(w.undoVisible(), true);
  await w.el("job-suggestions-undo-btn").fire("click");
  assert.strictEqual(w.callsTo(undoUrl(101), "POST").length, 1, "one undo, sent to resume 101");
  assert.strictEqual(w.callsTo(applyUrl(101)).length, 0);
});

test("normal: Not for this resume removes the card and sends nothing", async () => {
  const w = world(answerFor({ 101: SUG_101 }));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  const skip = findByText(w.list()[0], "Not for this resume");
  await skip.fire("click");
  assert.strictEqual(w.list().length, 0);
  assert.strictEqual(w.calls.filter((c) => c.method === "POST").length, 0);
});

test("normal: a failed Add shows its message on the card and can be tried again", async () => {
  let fail = true;
  const base = answerFor({ 101: SUG_101 });
  const w = world((call) => {
    if (call.method === "POST" && fail) return { status: 409, body: { detail: "This resume is locked by a recorded application." } };
    return base(call);
  });
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  const add = addButton(w.list()[0]);
  await add.fire("click");
  assert.strictEqual(add.disabled, false);
  assert.strictEqual(w.list().length, 1, "the card stays for a retry");
  fail = false;
  await add.fire("click");
  assert.strictEqual(w.callsTo(applyUrl(101), "POST").length, 2);
});

test("normal: Reset clears the suggestions for the resume it leaves", async () => {
  const w = world(answerFor({ 101: SUG_101 }));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  w.api.resetJobTarget();
  assert.strictEqual(w.list().length, 0);
  assert.strictEqual(w.undoVisible(), false);
});

// ---- rapid switching: late answers and stale cards ------------------------------------------------------------------------
test("rapid switch: a late answer for the old resume is never shown under the new one", async () => {
  const base = answerFor({});
  const w = world((call) => (call.method === "GET" && /\/(101|202)\/suggestions$/.test(call.url) ? HOLD : base(call)));
  w.jobState.resumeVersionId = 101;
  const p101 = w.api.loadSuggestions();
  w.jobState.resumeVersionId = 202;
  const p202 = w.api.loadSuggestions();
  w.release(suggestionsUrl(202), "GET", 200, { suggestions: SUG_202, applied: [] });
  await p202;
  w.release(suggestionsUrl(101), "GET", 200, { suggestions: SUG_ALPHA, applied: [] });
  await p101;
  assert.strictEqual(w.list().length, 1);
  assert.strictEqual(cardTerm(w.list()[0]), "Beta (required)", "only the resume on screen is shown");
  assert.strictEqual(w.callsTo(/suggestions\/(apply|undo)$/).length, 0, "nothing was changed");
});

test("normal: two Adds on the same resume both land, and the page ends on the latest saved resume", async () => {
  const two = [card("SQL", "Analyst", "Wrote SQL reports."), card("Beta", "Coordinator", "Coordinated the beta launch.")];
  const base = answerFor({ 101: two });
  const w = world((call) => (call.method === "POST" ? HOLD : base(call)));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  const [first, second] = w.list();
  const p1 = addButton(first).fire("click");
  const p2 = addButton(second).fire("click");
  w.release(applyUrl(101), "POST", 200, { resume_data: { term_report: [{ term: "FIRST" }], applied_suggestions: APPLIED_101 } });
  await p1;
  w.release(applyUrl(101), "POST", 200, { resume_data: { term_report: [{ term: "SECOND" }], applied_suggestions: APPLIED_101 } });
  await p2;
  assert.strictEqual(w.callsTo(applyUrl(101), "POST").length, 2, "both changes went to resume 101");
  assert.strictEqual(w.jobState.tailoredResumeData.term_report[0].term, "SECOND", "the latest saved resume is what the page shows");
  assert.strictEqual(w.callsTo(suggestionsUrl(101), "GET").length, 3, "each saved change reloads the suggestions for resume 101");
});

test("rapid switch: an old card cannot change the resume now on screen (its Add sends nothing)", async () => {
  const w = world(answerFor({ 101: SUG_101, 202: SUG_202 }));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  const oldCard = w.list()[0];
  const oldAdd = addButton(oldCard);
  w.jobState.resumeVersionId = 202;
  await w.api.loadSuggestions();
  assert.strictEqual(cardTerm(w.list()[0]), "Beta (required)");
  await oldAdd.fire("click"); // the stale card's own button
  assert.strictEqual(w.callsTo(/suggestions\/(apply|undo)$/).length, 0, "no change was sent for either resume");
  assert.match(w.status(), /no longer viewing, so nothing was changed/);
  assert.strictEqual(w.list().length, 1, "the resume on screen keeps its own card");
});

test("rapid switch: a late Add answer for the old resume does not replace the new resume's view", async () => {
  const base = answerFor({ 101: SUG_101, 202: SUG_202 });
  const w = world((call) => (call.method === "POST" ? HOLD : base(call)));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  const add = addButton(w.list()[0]);
  const pAdd = add.fire("click"); // the change to resume 101 is sent while 101 is on screen
  w.jobState.resumeVersionId = 202;
  w.jobState.tailoredResumeData = { term_report: [], kept: "resume 202, as it was" };
  const p202 = w.api.loadSuggestions();
  await p202;
  w.release(applyUrl(101), "POST", 200, { resume_data: { term_report: [{ term: "LEAKED" }], applied_suggestions: APPLIED_101 } });
  await pAdd;
  assert.strictEqual(w.jobState.tailoredResumeData.kept, "resume 202, as it was", "resume 202's data is unchanged");
  assert.strictEqual(w.list().length, 1);
  assert.strictEqual(cardTerm(w.list()[0]), "Beta (required)");
  assert.strictEqual(w.undoVisible(), false, "no Undo is offered for resume 202");
  assert.strictEqual(w.callsTo(applyUrl(202), "POST").length, 0, "resume 202 was never changed");
  assert.strictEqual(w.callsTo(suggestionsUrl(101), "GET").length, 1, "nothing reloads resume 101 into view");
});

test("rapid switch: a late Undo answer for the old resume is not shown under the new one", async () => {
  const base = answerFor({ 101: SUG_101, 202: [] }, { applied: { 101: APPLIED_101, 202: [] } });
  const w = world((call) => (call.method === "POST" ? HOLD : base(call)));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  assert.strictEqual(w.undoVisible(), true);
  const pUndo = w.el("job-suggestions-undo-btn").fire("click");
  w.jobState.resumeVersionId = 202;
  w.jobState.tailoredResumeData = { kept: "resume 202, as it was" };
  await w.api.loadSuggestions();
  w.release(undoUrl(101), "POST", 200, { resume_data: { term_report: [{ term: "LEAKED" }], applied_suggestions: [] } });
  await pUndo;
  assert.strictEqual(w.jobState.tailoredResumeData.kept, "resume 202, as it was");
  assert.strictEqual(w.callsTo(undoUrl(202)).length, 0, "resume 202 was never undone");
  assert.doesNotMatch(w.status(), /^Undone/);
});

test("rapid switch A to B to A: late answers from an earlier visit to the same resume are dropped", async () => {
  const w = world((call) => (call.method === "GET" ? HOLD : answerFor({})(call)));
  w.jobState.resumeVersionId = 101;
  const first = w.api.loadSuggestions();
  w.jobState.resumeVersionId = 202;
  const second = w.api.loadSuggestions();
  w.jobState.resumeVersionId = 101;
  const third = w.api.loadSuggestions();
  w.release(suggestionsUrl(101), "GET", 200, { suggestions: SUG_GAMMA, applied: [] }, "newest");
  await third;
  w.release(suggestionsUrl(101), "GET", 200, { suggestions: SUG_ALPHA, applied: [] });
  await first;
  w.release(suggestionsUrl(202), "GET", 200, { suggestions: SUG_202, applied: [] });
  await second;
  assert.strictEqual(w.list().length, 1);
  assert.strictEqual(cardTerm(w.list()[0]), "Gamma (required)", "only the latest visit's answer is shown");
});

test("rapid switch: a late answer after Reset is not shown", async () => {
  const w = world((call) => (call.method === "GET" ? HOLD : answerFor({})(call)));
  w.jobState.resumeVersionId = 101;
  const pending = w.api.loadSuggestions();
  w.api.resetJobTarget();
  w.release(suggestionsUrl(101), "GET", 200, { suggestions: SUG_ALPHA, applied: [] });
  await pending;
  assert.strictEqual(w.list().length, 0);
});

// ---- account binding -------------------------------------------------------------------------------------------------------
test("account: a late answer after the page's account changes is not shown", async () => {
  const w = world((call) => (call.method === "GET" ? HOLD : answerFor({})(call)));
  w.jobState.resumeVersionId = 101;
  const pending = w.api.loadSuggestions();
  w.account.sub = ACCOUNT_B;
  w.release(suggestionsUrl(101), "GET", 200, { suggestions: SUG_101, applied: [] });
  await pending;
  assert.strictEqual(w.list().length, 0);
});

test("account: a card loaded for one account changes nothing once the page belongs to another", async () => {
  const w = world(answerFor({ 101: SUG_101 }));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  const stale = addButton(w.list()[0]);
  w.account.sub = ACCOUNT_B;
  await stale.fire("click");
  assert.strictEqual(w.callsTo(applyUrl(101)).length, 0, "nothing is sent for the earlier account");
  assert.strictEqual(w.undoVisible(), false);
});

test("account: same account, same resume: an Add after a same-account check still works (control)", async () => {
  const w = world(answerFor({ 101: SUG_101 }));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  w.account.sub = ACCOUNT_A; // unchanged value: the same account
  await addButton(w.list()[0]).fire("click");
  assert.strictEqual(w.callsTo(applyUrl(101), "POST").length, 1);
});

test("account: no account on the page (login.js not loaded or locked) means no suggestion is shown or changed", async () => {
  const w = world(answerFor({ 101: SUG_101 }));
  w.jobState.resumeVersionId = 101;
  w.account.sub = null;
  await w.api.loadSuggestions();
  assert.strictEqual(w.list().length, 0);
  assert.strictEqual(w.callsTo(suggestionsUrl(101), "GET").length, 1, "the page asked, but the answer is not shown");
});

// ---- #510 (from the #509 audit): suggestion changes are saved one at a time, in order -------------------------------------
// Each test below fails on the pinned base (#509, 215c86d) and passes on the corrected head. Fictional data only.
const settle = () => new Promise((resolve) => setImmediate(resolve));
const TWO_CARDS = () => [card("SQL", "Analyst", "Wrote SQL reports."), card("Beta", "Coordinator", "Coordinated the beta launch.")];

test("P2 #510: a second Add on the same resume is not sent while the first is still being saved", async () => {
  const base = answerFor({ 101: TWO_CARDS() });
  const w = world((call) => (call.method === "POST" ? HOLD : base(call)));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  const [first, second] = w.list();
  const p1 = addButton(first).fire("click");
  const p2 = addButton(second).fire("click");
  assert.strictEqual(w.callsTo(applyUrl(101), "POST").length, 1, "only one change is out at a time");
  w.release(applyUrl(101), "POST", 200, { resume_data: { term_report: [{ term: "OLDER" }], applied_suggestions: APPLIED_101 } });
  await p1;
  await settle();
  assert.strictEqual(w.callsTo(applyUrl(101), "POST").length, 2, "the second change is sent once the first is answered");
  w.release(applyUrl(101), "POST", 200, { resume_data: { term_report: [{ term: "LATEST" }], applied_suggestions: APPLIED_101 } });
  await p2;
  assert.strictEqual(w.jobState.tailoredResumeData.term_report[0].term, "LATEST", "the page ends on the latest saved resume");
});

test("P2 #510: a failed Add does not hold up the Add after it", async () => {
  const base = answerFor({ 101: TWO_CARDS() });
  const w = world((call) => (call.method === "POST" ? HOLD : base(call)));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  const [first, second] = w.list();
  const p1 = addButton(first).fire("click");
  const p2 = addButton(second).fire("click");
  assert.strictEqual(w.callsTo(applyUrl(101), "POST").length, 1, "one change at a time");
  w.release(applyUrl(101), "POST", 409, { detail: "This resume is locked by a recorded application." });
  await p1;
  await settle();
  assert.strictEqual(w.callsTo(applyUrl(101), "POST").length, 2, "the next change still goes out");
  w.release(applyUrl(101), "POST", 200, { resume_data: { term_report: [{ term: "SECOND" }], applied_suggestions: APPLIED_101 } });
  await p2;
  assert.strictEqual(w.jobState.tailoredResumeData.term_report[0].term, "SECOND");
});

test("P2 #510: a change queued behind another is not sent once the page has moved to another resume", async () => {
  const base = answerFor({ 101: TWO_CARDS(), 202: SUG_202 });
  const w = world((call) => (call.method === "POST" ? HOLD : base(call)));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  const [first, second] = w.list();
  w.jobState.tailoredResumeData = { kept: "resume 202, as it was" };
  const p1 = addButton(first).fire("click");
  const p2 = addButton(second).fire("click");
  w.jobState.resumeVersionId = 202; // the page moves on while the first change is out
  w.release(applyUrl(101), "POST", 200, { resume_data: { term_report: [{ term: "FIRST" }], applied_suggestions: APPLIED_101 } });
  await p1;
  await p2;
  await settle();
  assert.strictEqual(w.callsTo(applyUrl(101), "POST").length, 1, "the queued change for resume 101 was not sent");
  assert.strictEqual(w.callsTo(applyUrl(202), "POST").length, 0, "resume 202 was never changed");
  assert.strictEqual(w.jobState.tailoredResumeData.kept, "resume 202, as it was", "nothing from resume 101 is shown");
});

test("P2 #510: a change queued behind another is not sent once the page has changed account", async () => {
  const base = answerFor({ 101: TWO_CARDS() });
  const w = world((call) => (call.method === "POST" ? HOLD : base(call)));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  const [first, second] = w.list();
  const p1 = addButton(first).fire("click");
  const p2 = addButton(second).fire("click");
  w.account.sub = ACCOUNT_B;
  w.release(applyUrl(101), "POST", 200, { resume_data: { term_report: [{ term: "FIRST" }], applied_suggestions: APPLIED_101 } });
  await p1;
  await p2;
  await settle();
  assert.strictEqual(w.callsTo(applyUrl(101), "POST").length, 1, "nothing is sent for the earlier account");
});

test("P2 #510: an Undo waits for an Add still being saved, then is sent once for the same resume", async () => {
  const base = answerFor({ 101: SUG_101 }, { applied: { 101: APPLIED_101 } });
  const w = world((call) => (call.method === "POST" ? HOLD : base(call)));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  assert.strictEqual(w.undoVisible(), true);
  const pAdd = addButton(w.list()[0]).fire("click");
  const pUndo = w.el("job-suggestions-undo-btn").fire("click");
  assert.strictEqual(w.callsTo(undoUrl(101), "POST").length, 0, "the Undo waits for the Add");
  w.release(applyUrl(101), "POST", 200, { resume_data: { term_report: [{ term: "ADDED" }], applied_suggestions: APPLIED_101 } });
  await pAdd;
  await settle();
  assert.strictEqual(w.callsTo(undoUrl(101), "POST").length, 1, "the Undo is sent once the Add is answered");
  w.release(undoUrl(101), "POST", 200, { resume_data: { term_report: [{ term: "UNDONE" }], applied_suggestions: [] } });
  await pUndo;
  assert.strictEqual(w.jobState.tailoredResumeData.term_report[0].term, "UNDONE");
});

test("P2 #510: a single Add on an idle page is still sent at once (control)", async () => {
  const base = answerFor({ 101: SUG_101 });
  const w = world((call) => (call.method === "POST" ? HOLD : base(call)));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  const p = addButton(w.list()[0]).fire("click");
  assert.strictEqual(w.callsTo(applyUrl(101), "POST").length, 1, "sent straight away when nothing is in flight");
  w.release(applyUrl(101), "POST", 200, { resume_data: { term_report: [{ term: "ONE" }], applied_suggestions: APPLIED_101 } });
  await p;
  assert.strictEqual(w.jobState.tailoredResumeData.term_report[0].term, "ONE");
});

// ---- the wording sent is the wording on the card when Add was pressed (#512 probe) --------------------------------------------
// The change waits behind an earlier one, and the person can still edit the box meanwhile. The change must carry what they asked for.
const wordingBox = (c) => findByClassName(c, "suggestion-text");
function findByClassName(node, cls) {
  if (node.className === cls) return node;
  for (const c of node.children || []) {
    const found = findByClassName(c, cls);
    if (found) return found;
  }
  return null;
}

test("P2 #512: a card edited while its Add waits is sent with the wording it had when Add was pressed", async () => {
  const base = answerFor({ 101: TWO_CARDS() });
  const w = world((call) => (call.method === "POST" ? HOLD : base(call)));
  w.jobState.resumeVersionId = 101;
  await w.api.loadSuggestions();
  const [first, second] = w.list();
  const pressedWording = wordingBox(second).value;
  const p1 = addButton(first).fire("click");
  const p2 = addButton(second).fire("click"); // waits behind the first change
  wordingBox(second).value = "Wording typed after Add was pressed";
  w.release(applyUrl(101), "POST", 200, { resume_data: { term_report: [{ term: "FIRST" }], applied_suggestions: APPLIED_101 } });
  await p1;
  await settle();
  const applies = w.callsTo(applyUrl(101), "POST");
  assert.strictEqual(applies.length, 2, "the second change is sent once the first is answered");
  assert.strictEqual(JSON.parse(applies[1].body).choices[0].text, pressedWording, "the wording on the card when Add was pressed is what is saved");
  w.release(applyUrl(101), "POST", 200, { resume_data: { term_report: [{ term: "SECOND" }], applied_suggestions: APPLIED_101 } });
  await p2;
});
