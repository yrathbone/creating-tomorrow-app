// (#658 item 1) Unsent resume-interview answers: the page keeps them on the server for at most 24 hours, restores them after a reload,
// stops keeping them when the server refuses, and never writes them to browser storage. Static checks on the shipped markup and script,
// plus behavior checks of the new functions run in a bare VM with stand-in page elements. Synthetic data only. Not a browser test.
// Run:  node --test backend/tests/frontend/unsent_answers_658.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const HTML = fs.readFileSync(path.join(CAREER, "login.html"), "utf8");
const PAGE = fs.readFileSync(path.join(CAREER, "js", "resumeReview.js"), "utf8");
const BLOCK_START = PAGE.indexOf("// (#658) Unsent answers: kept on the server");
const BLOCK_END = PAGE.indexOf("// Stops a round that is still in flight from being applied");
const NEW_BLOCK = PAGE.slice(BLOCK_START, BLOCK_END);

// Source of one top-level function (async or not): from its declaration to the first closing brace at column 0.
function topLevel(name) {
  let start = PAGE.indexOf("\nasync function " + name + "(");
  start = start >= 0 ? start + 1 : PAGE.indexOf("\nfunction " + name + "(") + 1;
  assert.ok(start > 0, name + " is defined in resumeReview.js");
  const end = PAGE.indexOf("\n}\n", start);
  assert.ok(end > start, name + " ends at column 0");
  return PAGE.slice(start, end + 3);
}

// ---- markup ---------------------------------------------------------------------------------------------------------

test("the unsent-answer note is a status region, hidden by default, and the discard button is hidden by default", () => {
  const note = HTML.match(/<p id="resume-answer-note"[^>]*>/);
  assert.ok(note, "the note exists");
  assert.match(note[0], /role="status"/, "a status region, announced when its text changes");
  assert.match(note[0], /\bhidden\b/, "hidden until there is something to say");
  const discard = HTML.match(/<button type="button" id="resume-answer-discard-btn"[^>]*>([^<]*)<\/button>/);
  assert.ok(discard, "the discard button exists");
  assert.match(discard[0], /\bhidden\b/, "hidden until there are unsent answers to remove");
  assert.strictEqual(discard[1], "Remove my unsent answers");
  assert.strictEqual((HTML.match(/id="resume-answer-note"/g) || []).length, 1, "one note");
  const list = HTML.indexOf('id="resume-questions-list"');
  assert.ok(HTML.indexOf('id="resume-answer-note"') > list, "placed after the question list it describes");
});

// ---- script: endpoints, storage, and the stop rules ----------------------------------------------------------------

test("the page uses exactly the three answer-draft routes, and only through the signed-in fetch", () => {
  assert.ok(NEW_BLOCK.length > 1000, "the #658 block is present");
  assert.match(NEW_BLOCK, /authedFetch\("\/api\/career\/resume-answer-draft", \{\s*method: "PUT"/, "save: PUT");
  assert.match(NEW_BLOCK, /authedFetch\("\/api\/career\/resume-answer-draft"\);/, "restore: GET");
  assert.match(NEW_BLOCK, /authedFetch\("\/api\/career\/resume-answer-draft", \{ method: "DELETE" \}\)/, "discard: DELETE");
  assert.ok(!/fetch\(/.test(NEW_BLOCK.replace(/authedFetch\(/g, "")), "no bare fetch in the new block");
});

test("no unsent answer is written to browser storage by the new code", () => {
  assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie/.test(NEW_BLOCK), "no storage API in the #658 block");
});

test("autosave is debounced and sends the state token, the round, the typed answers and the page's own window only", () => {
  // (#660) The request body is built when the queued save is sent (sendResumeAnswers), not when the timer fires.
  assert.match(topLevel("sendResumeAnswers"), /const answers = currentResumeTypedAnswers\(\);/);
  assert.match(topLevel("sendResumeAnswers"), /state_token: resumeStateToken,\s*round_number: resumeState\.roundNumber,\s*answers,\s*window_started_at: resumeAnswerWindowStart/);
  assert.match(NEW_BLOCK, /RESUME_ANSWER_SAVE_DELAY_MS/);
  assert.ok(!/expires_at:/.test(topLevel("sendResumeAnswers")), "the page never sends an expiry: the server owns it");
});

test("the round being sent stops autosave, and a refused round starts it again", () => {
  const submit = topLevel("submitResumeAnswers");
  assert.match(submit, /resumeAnswerSavesStopped = true;/, "stopped when the round is sent");
  assert.match(submit, /resumeAnswerSavesStopped = resumeAnswerWindowClosed \|\| resumeRemovalUnresolved;/, "started again when the round is refused, unless the time limit passed (#661) or a removal is still unresolved (#665)");
});

// ---- behavior: run the new functions in a bare VM with stand-in elements ------------------------------------------------

function makeEl(tag) {
  return { tagName: tag, hidden: false, textContent: "", value: "", dataset: {}, listeners: {}, addEventListener(t, fn) { this.listeners[t] = fn; } };
}

function harness({ fetchImpl, textareas = [] }) {
  // The stand-ins start as the markup does: the note and the discard button are hidden.
  const els = {
    "resume-answer-note": Object.assign(makeEl("p"), { hidden: true }),
    "resume-answer-discard-btn": Object.assign(makeEl("button"), { hidden: true }),
    "resume-questions-list": Object.assign(makeEl("div"), { querySelectorAll: () => textareas }),
  };
  const timers = [];
  const fetches = [];
  const sandbox = {
    document: {
      getElementById: (id) => els[id] || makeEl("div"),
      querySelectorAll: () => textareas,
    },
    authedFetch: async (url, opts) => {
      fetches.push({ url, opts });
      return fetchImpl(url, opts);
    },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].cleared = true; },
    formatErrorDetail: (d, f) => (typeof d === "string" && d ? d : f),
    Date, Number, Object, Array, JSON, console, Promise,
    resumeFlowId: 1,
    resumeSubmitInFlight: false,
    resumeStateToken: "tok-1",
    resumeState: { roundNumber: 1 },
  };
  vm.createContext(sandbox);
  // The page's own state declarations for this feature, then the functions under test.
  const stateStart = PAGE.indexOf("let resumeAnswerWindowStart = null;");
  const stateEnd = PAGE.indexOf("const INTERVIEW_CHANGED_CODE");
  vm.runInContext(PAGE.slice(stateStart, stateEnd), sandbox);
  for (const name of ["showResumeAnswerNote", "hideResumeAnswerNote", "resetResumeAnswerKeeping", "resumeAnswerExpiryText",
    "currentResumeTypedAnswers", "scheduleResumeAnswerSave", "queueResumeAnswerRequest", "saveResumeAnswers", "sendResumeAnswers",
    "restoreResumeAnswers", "takeBoxesIntoRemovedCopy", "questionTextForBox", "resumeAnswerUnsavedTyping",
    "showResumeRemovedCopy", "forgetResumeRemovedCopy", "requestResumeAnswerRemoval", "readResumeAnswerCopy",
    "reconcileResumeAnswerRemoval"]) {
    vm.runInContext(topLevel(name), sandbox);
  }
  return { sandbox, els, timers, fetches, run: (code) => vm.runInContext(code, sandbox) };
}

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const ISO = "2026-12-27T12:00:00+00:00";
const EXPIRES = "2026-12-28T12:00:00+00:00";
const area = (qid, value) => ({ dataset: { qid }, value });

test("the first kept save shows the server-owned expiry once, and later saves do not repeat it", async () => {
  const boxes = [area("q1", "first draft")];
  const h = harness({ textareas: boxes, fetchImpl: async () => json(200, { saved: true, window_started_at: ISO, expires_at: EXPIRES }) });
  await h.run("saveResumeAnswers()");
  assert.match(h.els["resume-answer-note"].textContent, /kept on our server, not in this browser/);
  assert.strictEqual(h.els["resume-answer-note"].hidden, false);
  const first = h.els["resume-answer-note"].textContent;
  boxes[0].value = "first draft, extended";
  await h.run("saveResumeAnswers()");
  assert.strictEqual(h.els["resume-answer-note"].textContent, first, "the status text is not re-announced on every save");
  const body = JSON.parse(h.fetches[1].opts.body);
  assert.deepStrictEqual(body.answers, { q1: "first draft, extended" });
  assert.strictEqual(body.window_started_at, ISO, "the page sends back the window it was given, never a new one");
  assert.strictEqual(body.state_token, "tok-1");
  assert.strictEqual(body.round_number, 1);
});

test("a 410 from the server stops autosave for this batch and shows the server's message", async () => {
  const h = harness({ textareas: [area("q1", "late text")], fetchImpl: async () => json(410, { detail: "Your unsent answers are kept for 24 hours, and that time has passed." }) });
  await h.run("saveResumeAnswers()");
  assert.match(h.els["resume-answer-note"].textContent, /24 hours, and that time has passed/);
  assert.strictEqual(h.run("resumeAnswerSavesStopped"), true);
  h.run("scheduleResumeAnswerSave()");
  assert.strictEqual(h.timers.length, 0, "no further save is scheduled");
});

test("a refused or failed save says the answers were not kept, and does not claim they were", async () => {
  const h = harness({ textareas: [area("q1", "x")], fetchImpl: async () => json(503, { detail: "not available" }) });
  await h.run("saveResumeAnswers()");
  assert.match(h.els["resume-answer-note"].textContent, /could not be kept on our server just now/);
  assert.ok(!/kept on our server, not in this browser/.test(h.els["resume-answer-note"].textContent), "no false confirmation");
});

test("the restore fills only empty boxes for the same round, and never overwrites text typed on the page", async () => {
  const boxes = [area("q1", ""), area("q2", "typed on this page")];
  const h = harness({
    textareas: boxes,
    fetchImpl: async () => json(200, { round_number: 1, answers: { q1: "kept before the reload", q2: "older copy" }, window_started_at: ISO, expires_at: EXPIRES }),
  });
  await h.run("restoreResumeAnswers(1)");
  assert.strictEqual(boxes[0].value, "kept before the reload");
  assert.strictEqual(boxes[1].value, "typed on this page", "text on the page is never overwritten");
  assert.strictEqual(h.run("resumeAnswerWindowStart"), ISO);
  assert.match(h.els["resume-answer-note"].textContent, /You can get them back until/);
});

test("the restore ignores text kept for a different round", async () => {
  const boxes = [area("q1", "")];
  const h = harness({ textareas: boxes, fetchImpl: async () => json(200, { round_number: 2, answers: { q1: "round two" }, window_started_at: ISO, expires_at: EXPIRES }) });
  await h.run("restoreResumeAnswers(1)");
  assert.strictEqual(boxes[0].value, "");
  assert.strictEqual(h.run("resumeAnswerWindowStart"), null);
});

test("nothing kept on the server means nothing is restored and no note is shown", async () => {
  const boxes = [area("q1", "")];
  const h = harness({ textareas: boxes, fetchImpl: async () => json(200, null) });
  await h.run("restoreResumeAnswers(1)");
  assert.strictEqual(boxes[0].value, "");
  assert.strictEqual(h.els["resume-answer-note"].hidden, true);
});
