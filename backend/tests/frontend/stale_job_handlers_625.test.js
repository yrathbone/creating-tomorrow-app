// Stale-reply guards for the job-targeted builder's keyword check, keyword Apply batch, Skip this job, and "add a term" handlers (#625).
// Each handler starts a request, then the member may change the job on screen, switch account, or lock the page before the reply arrives.
// These tests hold the reply back (a deferred fetch), make the change through the page's own reset path, and then release the reply.
// A late reply for a job, comparison or account that is no longer on the page must show nothing, focus nothing, add nothing to the job now on
// screen, and send no further request. A same-job, same-account control must behave as before.
//
// Runs frontend/career/js (resumeDownload.js, evidenceView.js, jobMatch.js, operationKeys.js) in a bare VM with stand-in page elements.
// Synthetic fictional data only; the network is replaced by deferred fakes. This checks the page's DOM behavior, not a real browser.
// Run:  node --test backend/tests/frontend/stale_job_handlers_625.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");

const PANELS = ["job-target-empty", "job-input-state", "job-loading-state", "job-match-state", "job-questions-state", "job-build-form-state",
  "job-keywords-state", "job-build-loading-state", "job-build-done-state"];

function world({ owner = "synthetic-owner-a", keywordTerms = [{ term: "SQL" }] } = {}) {
  const log = { focus: [], status: [], fetches: [] };
  const calls = []; // every request the page sent, each held until the test answers it
  const counts = { scanHistory: 0, skills: 0 };
  const state = { owner, cards: [] };
  const els = {};
  const make = (id) => {
    const handlers = {};
    return {
      id, hidden: PANELS.includes(id) && id !== "job-target-empty", disabled: false, value: "", textContent: "", innerHTML: "", className: "",
      dataset: {}, style: {}, children: [],
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      scrollIntoView() {}, appendChild() {}, setAttribute() {}, getAttribute: () => null, querySelector: () => null, querySelectorAll: () => [],
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      focus(options) { log.focus.push({ id, options }); },
      matches: () => false,
      fire(type, event = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(event))); },
    };
  };
  const getEl = (id) => (els[id] = els[id] || make(id));
  let statusText = "";
  Object.defineProperty(getEl("job-status"), "textContent", { get: () => statusText, set: (v) => { statusText = v; log.status.push(v); } });
  for (const id of ["job-compare-error", "job-skip-error", "job-questions-error", "job-build-error", "job-keywords-error", "job-download-msg",
    "job-applied-msg", "job-skipped-note", "job-applied-form", "job-keyword-saved-note"]) getEl(id).hidden = true;
  getEl("job-keywords-state").hidden = true;

  const sandbox = {
    window: {},
    document: {
      getElementById: getEl,
      createElement: () => make("created"), createTextNode: () => make("text"), querySelector: () => null,
      querySelectorAll: (sel) => (sel === "#job-keywords-list .question-card" ? state.cards : []),
      body: { appendChild() {} },
    },
    URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
    Event: function Event(type) { this.type = type; },
    prefillResumeHeader() {}, startProcessingState() {}, stopProcessingState() {}, carryLayoutChoice() {}, escapeHtml: (t) => String(t),
    todayIso: () => "2026-12-26", loadResumeVersions: async () => {}, revealCareerProfileSections() {},
    loadScanHistory: async () => { counts.scanHistory += 1; },
    loadSkills: async () => { counts.skills += 1; },
    allScanHistory: [],
    formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    // The page's verified account. A test changes it to model a switch of account, or nulls it to model a locked or unverified page.
    currentPageOwnerSub: () => state.owner,
    // Every request is held until the test answers it, so the test decides when the reply arrives.
    authedFetch: (url, init) => new Promise((resolve, reject) => {
      log.fetches.push({ url, method: init && init.method });
      calls.push({ url, init, resolve, reject, answered: false });
    }),
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(read("js", "resumeDownload.js") + "\n" + read("js", "evidenceView.js") + "\n" + read("js", "jobMatch.js"), sandbox);
  const run = (code) => vm.runInContext(code, sandbox);
  run(`keywordTerms = ${JSON.stringify(keywordTerms)};`);

  // Answers the oldest held request whose URL matches. Resolves with the response a real server would give.
  const answer = (pattern, body, status = 200) => {
    const call = calls.find((c) => !c.answered && pattern.test(c.url));
    assert.ok(call, "no held request for " + pattern);
    call.answered = true;
    call.resolve({ ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => ({}) });
  };
  const fail = (pattern, error) => {
    const call = calls.find((c) => !c.answered && pattern.test(c.url));
    assert.ok(call, "no held request for " + pattern);
    call.answered = true;
    call.reject(error);
  };
  const sent = (pattern) => log.fetches.filter((f) => pattern.test(f.url));
  // Moves the page to another job the way the page itself does: its reset path, then a new comparison's job state.
  const changeJob = async (id, title) => {
    run("resetJobTarget();");
    run(`jobState.scanHistoryId = ${id}; jobState.jobTitle = ${JSON.stringify(title)}; jobState.jobDescription = ${JSON.stringify("Posting " + title)};`);
  };
  return { els, log, run, answer, fail, sent, changeJob, state, counts, calls, sandbox };
}

// Lets the handler run to its first await. A request that is held and never answered must not hang the test.
const settle = () => new Promise((resolve) => setImmediate(resolve));
const focusedSince = (w, mark) => w.log.focus.slice(mark).map((f) => f.id);
const skillCard = (index, term) => {
  const fields = {
    ".keyword-action": { value: "skill", dispatchEvent() {} },
    ".keyword-sentence": { value: "" },
    ".keyword-which": null,
    ".keyword-role": { value: "" },
  };
  return { dataset: { index: String(index) }, querySelector: (sel) => fields[sel] || null, term };
};
const SKILLS = /\/api\/career\/skills$/;
const KEYWORD_CHECK = /\/api\/career\/job-keyword-check$/;
const SKIP_77 = /\/api\/career\/scan-history\/77\/skip$/;
const SKIP_ANY = /\/api\/career\/scan-history\/\d+\/skip$/;

// ---- keyword check -----------------------------------------------------------------------------------------------------------
test("keyword check: a reply that arrives after the job changed shows no cards, no status, and moves no focus", async () => {
  const w = world({ keywordTerms: [] });
  const pressed = w.els["job-keyword-check-btn"].fire("click");
  await w.changeJob(88, "Job B");
  const mark = w.log.focus.length; // after the page's own reset, which moves focus to "Add a job" by itself
  w.answer(KEYWORD_CHECK, { terms: [{ term: "SQL", importance: "required" }], already_covered: 0 });
  await pressed;
  assert.strictEqual(w.run("keywordTerms.length"), 0, "the old job's terms are not stored for the new job");
  assert.strictEqual(w.els["job-keywords-state"].hidden, true, "no keyword cards are shown for the new job");
  assert.ok(!w.log.status.includes("Keyword choices ready."), "no status for the old job");
  assert.deepStrictEqual(focusedSince(w, mark).filter((id) => id !== "job-loading-state"), [], "no focus moved by the old reply");
});

test("keyword check: an error from a job that is no longer on screen is not shown and moves no focus", async () => {
  const w = world();
  const pressed = w.els["job-keyword-check-btn"].fire("click");
  await w.changeJob(88, "Job B");
  const mark = w.log.focus.length;
  w.answer(KEYWORD_CHECK, { detail: "The keyword check failed." }, 500);
  await pressed;
  assert.strictEqual(w.els["job-build-error"].hidden, true, "a stale error is not shown");
  assert.ok(!focusedSince(w, mark).includes("job-keyword-check-btn"), "focus is not returned to the old button");
});

test("keyword check: after an account switch, a reply for the first account is dropped", async () => {
  const w = world();
  const pressed = w.els["job-keyword-check-btn"].fire("click");
  w.state.owner = "synthetic-owner-b";
  w.answer(KEYWORD_CHECK, { terms: [{ term: "SQL", importance: "required" }], already_covered: 0 });
  await pressed;
  assert.strictEqual(w.run("keywordTerms.length"), 1, "the reply is not stored: it belongs to the other account's page state");
  assert.ok(!w.log.status.includes("Keyword choices ready."));
});

test("keyword check: a page with no verified account sends nothing", async () => {
  const w = world();
  w.state.owner = null;
  w.els["job-keyword-check-btn"].fire("click");
  await settle();
  assert.deepStrictEqual(w.sent(KEYWORD_CHECK), []);
});

test("keyword check, same job and same account: the cards appear and focus moves to the heading, as before", async () => {
  const w = world({ keywordTerms: [] });
  const pressed = w.els["job-keyword-check-btn"].fire("click");
  w.answer(KEYWORD_CHECK, { terms: [{ term: "SQL", importance: "required" }], already_covered: 0 });
  await pressed;
  assert.strictEqual(w.run("keywordTerms.length"), 1);
  assert.strictEqual(w.els["job-keywords-state"].hidden, false);
  assert.ok(w.log.status.includes("Keyword choices ready."));
  assert.ok(focusedSince(w, 0).includes("job-card-heading"));
});

// ---- keyword Apply batch -----------------------------------------------------------------------------------------------------
test("keyword Apply: a skill save that finishes after the job changed sends no further save and adds nothing to the new job", async () => {
  const w = world({ keywordTerms: [{ term: "SQL" }, { term: "Excel" }] });
  w.state.cards = [skillCard(0, "SQL"), skillCard(1, "Excel")];
  const pressed = w.els["job-keywords-apply-btn"].fire("click");
  await w.changeJob(88, "Job B");
  w.answer(SKILLS, {});
  await pressed;
  assert.strictEqual(w.sent(SKILLS).length, 1, "only the save already in flight was sent; the second card sends nothing");
  assert.strictEqual(w.run("jobState.discoveredFacts.length"), 0, "the new job gets no facts from the old batch");
  assert.strictEqual(w.els["job-keywords-apply-btn"].disabled, false, "the button is released, not left disabled for the new job");
  assert.strictEqual(w.state.cards[0].querySelector(".keyword-action").value, "skill", "the old card is not flipped");
  assert.ok(!w.log.status.some((s) => /Keyword choices/.test(s)), "no note about the old batch");
  assert.strictEqual(w.counts.skills, 1, "same account: the Skills list is refreshed once");
});

test("keyword Apply: a refusal for a job that is no longer on screen is not shown and moves no focus", async () => {
  const w = world({ keywordTerms: [{ term: "SQL" }] });
  w.state.cards = [skillCard(0, "SQL")];
  const pressed = w.els["job-keywords-apply-btn"].fire("click");
  await w.changeJob(88, "Job B");
  const mark = w.log.focus.length;
  w.answer(SKILLS, { detail: "Couldn’t save “SQL”." }, 400);
  await pressed;
  assert.strictEqual(w.els["job-keywords-error"].hidden, true, "a stale refusal is not shown");
  assert.ok(!focusedSince(w, mark).includes("job-keywords-apply-btn"));
});

test("keyword Apply: after an account switch the Skills list is not refreshed for the other account", async () => {
  const w = world({ keywordTerms: [{ term: "SQL" }] });
  w.state.cards = [skillCard(0, "SQL")];
  const pressed = w.els["job-keywords-apply-btn"].fire("click");
  w.state.owner = "synthetic-owner-b";
  w.answer(SKILLS, {});
  await pressed;
  assert.strictEqual(w.counts.skills, 0, "the other account's Skills list is not loaded from this page");
  assert.strictEqual(w.els["job-keywords-apply-btn"].disabled, false);
});

test("keyword Apply: a page with no verified account sends nothing", async () => {
  const w = world({ keywordTerms: [{ term: "SQL" }] });
  w.state.cards = [skillCard(0, "SQL")];
  w.state.owner = null;
  w.els["job-keywords-apply-btn"].fire("click");
  await settle();
  assert.deepStrictEqual(w.sent(SKILLS), []);
});

test("keyword Apply, same job and same account: the save is confirmed, the card flips to Skip, and focus moves to the heading", async () => {
  const w = world({ keywordTerms: [{ term: "SQL" }] });
  const card = skillCard(0, "SQL");
  w.state.cards = [card];
  const mark = w.log.focus.length;
  const pressed = w.els["job-keywords-apply-btn"].fire("click");
  w.answer(SKILLS, {});
  await pressed;
  assert.strictEqual(card.querySelector(".keyword-action").value, "skip", "a saved card is flipped to Skip");
  assert.match(w.els["job-keyword-saved-note"].textContent, /1 saved to your Skills/);
  assert.ok(focusedSince(w, mark).includes("job-card-heading"));
  assert.strictEqual(w.els["job-keywords-apply-btn"].disabled, false);
});

// ---- Skip this job ---------------------------------------------------------------------------------------------------------
test("Skip this job: a reply for a job that is no longer on screen does not reset the new job or show the skipped note", async () => {
  const w = world();
  w.run("jobState.scanHistoryId = 77; jobState.jobTitle = 'Job A'; jobState.jobDescription = 'Posting A';");
  const pressed = w.els["job-skip-job-btn"].fire("click");
  await w.changeJob(88, "Job B");
  w.answer(SKIP_77, {});
  await pressed;
  assert.strictEqual(w.run("jobState.scanHistoryId"), 88, "the new job is not reset by the old skip");
  assert.strictEqual(w.run("jobState.jobTitle"), "Job B");
  assert.strictEqual(w.els["job-skipped-note"].hidden, true, "no skipped note for the job the member left");
  assert.strictEqual(w.counts.scanHistory, 1, "same account: the Activity list is refreshed once");
  assert.strictEqual(w.els["job-skip-job-btn"].disabled, false);
});

test("Skip this job: after an account switch, a skip reply does not touch the other account's page", async () => {
  const w = world();
  w.run("jobState.scanHistoryId = 77; jobState.jobTitle = 'Job A'; jobState.jobDescription = 'Posting A';");
  const pressed = w.els["job-skip-job-btn"].fire("click");
  w.state.owner = "synthetic-owner-b";
  w.answer(SKIP_77, {});
  await pressed;
  assert.strictEqual(w.run("jobState.scanHistoryId"), 77, "the page state is left as it is");
  assert.strictEqual(w.counts.scanHistory, 0, "the other account's Activity list is not loaded from this page");
  assert.strictEqual(w.els["job-skipped-note"].hidden, true);
});

test("Skip this job: an error from a job that is no longer on screen is not shown and moves no focus", async () => {
  const w = world();
  w.run("jobState.scanHistoryId = 77; jobState.jobTitle = 'Job A'; jobState.jobDescription = 'Posting A';");
  const pressed = w.els["job-skip-job-btn"].fire("click");
  await w.changeJob(88, "Job B");
  const mark = w.log.focus.length;
  w.answer(SKIP_77, { detail: "Couldn’t skip this job." }, 500);
  await pressed;
  assert.strictEqual(w.els["job-skip-error"].hidden, true, "a stale error is not shown");
  assert.ok(!focusedSince(w, mark).includes("job-skip-job-btn"));
});

test("Skip this job, same job and same account: the job goes back to the empty target and the note appears", async () => {
  const w = world();
  w.run("jobState.scanHistoryId = 77; jobState.jobTitle = 'Job A'; jobState.jobDescription = 'Posting A';");
  const pressed = w.els["job-skip-job-btn"].fire("click");
  w.answer(SKIP_77, {});
  await pressed;
  assert.strictEqual(w.run("jobState.scanHistoryId"), null, "the skipped job is reset");
  assert.strictEqual(w.els["job-skipped-note"].hidden, false);
  assert.match(w.els["job-skipped-note"].textContent, /^Skipped “Job A”/);
  assert.strictEqual(w.counts.scanHistory, 1);
});

test("Skip this job: a page with no verified account sends nothing", async () => {
  const w = world();
  w.run("jobState.scanHistoryId = 77; jobState.jobTitle = 'Job A'; jobState.jobDescription = 'Posting A';");
  w.state.owner = null;
  w.els["job-skip-job-btn"].fire("click");
  await settle();
  assert.deepStrictEqual(w.sent(SKIP_ANY), []);
});

test("Skip this job: the button is released after a stale press, and the old press cannot leave a new job's button stuck", async () => {
  const w = world();
  w.run("jobState.scanHistoryId = 77; jobState.jobTitle = 'Job A'; jobState.jobDescription = 'Posting A';");
  const pressed = w.els["job-skip-job-btn"].fire("click");
  await w.changeJob(88, "Job B");
  assert.strictEqual(w.els["job-skip-job-btn"].disabled, true, "the press is still in flight");
  w.answer(SKIP_77, {});
  await pressed;
  assert.strictEqual(w.els["job-skip-job-btn"].disabled, false);
});

// ---- add a term --------------------------------------------------------------------------------------------------------------
test("add a term: a skill save that finishes after the job changed keeps the new typed term and shows no note", async () => {
  const w = world();
  w.els["job-extra-term-input"] = { value: "Sales process" };
  const pressed = w.els["job-extra-term-skill-btn"].fire("click");
  w.els["job-extra-term-input"].value = "Typed for job B";
  await w.changeJob(88, "Job B");
  w.answer(SKILLS, {});
  await pressed;
  assert.strictEqual(w.els["job-extra-term-input"].value, "Typed for job B", "the new job's typed term is not cleared");
  assert.ok(!/saved to your Skills/.test(w.els["job-keyword-saved-note"].textContent), "no note about the old term");
  assert.strictEqual(w.counts.skills, 1, "same account: the Skills list is refreshed once");
});

test("add a term: a save that fails to reach the server shows a message and does not leave an unhandled error", async () => {
  const w = world();
  w.els["job-extra-term-input"] = { value: "Sales process" };
  const pressed = w.els["job-extra-term-skill-btn"].fire("click");
  w.fail(SKILLS, new Error("Failed to fetch"));
  await pressed; // before the fix this promise rejected, so nothing told the member the save failed
  assert.strictEqual(w.els["job-build-error"].hidden, false);
  assert.match(w.els["job-build-error"].textContent, /Couldn’t save that skill\./);
  assert.strictEqual(w.els["job-extra-term-input"].value, "Sales process", "a failed save keeps the typed term");
});

test("add a term: a page with no verified account sends nothing", async () => {
  const w = world();
  w.els["job-extra-term-input"] = { value: "Sales process" };
  w.state.owner = null;
  w.els["job-extra-term-skill-btn"].fire("click");
  await settle();
  assert.deepStrictEqual(w.sent(SKILLS), []);
});

test("add a term, same job and same account: the term is saved, the note appears, and the input is cleared", async () => {
  const w = world();
  w.els["job-extra-term-input"] = { value: "Sales process" };
  const pressed = w.els["job-extra-term-skill-btn"].fire("click");
  w.answer(SKILLS, {});
  await pressed;
  assert.strictEqual(w.els["job-extra-term-input"].value, "");
  assert.match(w.els["job-keyword-saved-note"].textContent, /"Sales process" saved to your Skills\./);
});

// (#626) Same job, same account: the member types a new term while the save is pending. The save is confirmed, so its note appears, but
// the newer typed term is a newer input revision. It is not cleared, and nothing is sent again.
test("add a term, same job and same account: a term typed while the save is pending is kept, and the saved term is still confirmed", async () => {
  const w = world();
  w.els["job-extra-term-input"] = { value: "Sales process" };
  const pressed = w.els["job-extra-term-skill-btn"].fire("click");
  w.els["job-extra-term-input"].value = "SQL";
  w.answer(SKILLS, {});
  await pressed;
  assert.strictEqual(w.els["job-extra-term-input"].value, "SQL", "the newer typed term is not cleared");
  assert.match(w.els["job-keyword-saved-note"].textContent, /"Sales process" saved to your Skills\./);
  assert.strictEqual(w.sent(SKILLS).length, 1, "the save is sent once, not repeated");
  assert.strictEqual(w.counts.skills, 1, "same account: the Skills list is refreshed once");
});
