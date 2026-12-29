// (#663) Keyboard focus when an unsent-answer removal settles. The page's own functions run in a bare VM with stand-in page elements. The
// harness below is the one in unsent_answer_state_662.test.js, with the stand-in document exposed so each case can place keyboard focus.
// The fake server follows the #662 and #664 contract. Synthetic data only. Not a browser test: the real Chromium focus checks are recorded
// outside this suite.
// Run:  node --test backend/tests/frontend/unsent_answer_focus_663.test.js
// RESUME_REVIEW_JS may name another copy of resumeReview.js; the parent control runs these same cases against the parent's file.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PAGE = fs.readFileSync(process.env.RESUME_REVIEW_JS || path.join(__dirname, "..", "..", "..", "frontend", "career", "js", "resumeReview.js"), "utf8");
const ISO = "2026-12-27T12:00:00+00:00";
const EXPIRES = "2026-12-28T12:00:00+00:00";

// Source of one top-level function, from its declaration to the closing brace at column 0.
function topLevel(name) {
  let start = PAGE.indexOf("\nasync function " + name + "(");
  start = start >= 0 ? start + 1 : PAGE.indexOf("\nfunction " + name + "(") + 1;
  assert.ok(start > 0, name + " is defined in resumeReview.js");
  const end = PAGE.indexOf("\n}\n", start);
  assert.ok(end > start, name + " ends at column 0");
  return PAGE.slice(start, end + 3);
}

// The removal button's click handler, as the page registers it at top level.
const DISCARD_START = PAGE.indexOf('document.getElementById("resume-answer-discard-btn").addEventListener("click", async () => {');
const DISCARD_SRC = PAGE.slice(DISCARD_START, PAGE.indexOf("\n});", DISCARD_START) + 4);
assert.ok(DISCARD_START > 0, "the removal handler is registered in resumeReview.js");

const area = (qid, value) => ({ dataset: { qid }, value });
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve)); };

function makeEl(tag) {
  return {
    tagName: tag, textContent: "", hidden: false, value: "", dataset: {}, tabIndex: undefined, focusCount: 0, listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
    focus() { this.focusCount += 1; },
  };
}

// The saved copy and the endpoints, as the #662 contract describes them. One fake server can serve several tabs.
function makeServer() {
  const server = { row: null, versions: 0, failNext: null, expired: false };
  const nextVersion = () => "v" + (++server.versions);
  server.handle = (method, body) => {
    if (server.failNext === method) {
      server.failNext = null;
      return { status: 500, body: { detail: "failed" } };
    }
    if (method === "GET") {
      return { status: 200, body: server.row ? { round_number: 1, answers: { ...server.row.answers }, window_started_at: ISO, expires_at: EXPIRES, version: server.row.version } : null };
    }
    if (method === "DELETE") {
      const removed = server.row !== null;
      server.row = null;
      return { status: 200, body: { discarded: true, removed } };
    }
    const anchored = Boolean(body.window_started_at);
    if (server.expired && anchored) return { status: 410, body: { detail: "The time limit for keeping these unsent answers has passed." } };
    if (!server.row && anchored) return { status: 409, body: { detail: "removed", code: "answers_removed" } };
    if (server.row && body.known_version !== server.row.version) {
      return {
        status: 409,
        body: { detail: "changed", code: "answers_changed", answers: { ...server.row.answers }, window_started_at: ISO, expires_at: EXPIRES, version: server.row.version, round_number: 1 },
      };
    }
    const kept = {};
    for (const [qid, text] of Object.entries(body.answers)) if (text.trim()) kept[qid] = text;
    if (!server.row) {
      // No window yet: one opens, and no text is stored with this request.
      server.row = { answers: {}, version: nextVersion() };
      return { status: 200, body: { saved: false, window_started_at: ISO, expires_at: EXPIRES, version: server.row.version } };
    }
    if (!anchored) {
      if (Object.keys(kept).length === 0) {
        server.row.answers = {};
        server.row.version = nextVersion();
      }
      return { status: 200, body: { saved: false, window_started_at: ISO, expires_at: EXPIRES, version: server.row.version } };
    }
    server.row.answers = kept;
    server.row.version = nextVersion();
    return { status: 200, body: { saved: Object.keys(kept).length > 0, window_started_at: ISO, expires_at: EXPIRES, version: server.row.version } };
  };
  return server;
}

// One tab. Its requests reach the shared server on arrival; while page.hold is set, the replies wait in page.held.
function makePage(server, boxes) {
  const els = {
    "resume-answer-note": makeEl("p"),
    "resume-answer-discard-btn": Object.assign(makeEl("button"), { hidden: true }),
    "resume-questions-list": makeEl("div"),
    "resume-removed-copy": makeEl("div"),
    "resume-removed-copy-text": makeEl("textarea"),
  };
  const timers = [];
  const requests = [];
  const held = [];
  const page = { boxes, requests, held, hold: false, els, timers };
  const doc = { activeElement: null, getElementById: (id) => els[id] || makeEl("div"), querySelectorAll: () => boxes };
  const sandbox = {
    document: doc,
    authedFetch: (url, opts) => {
      const method = (opts && opts.method) || "GET";
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      const req = { method, body };
      requests.push(req);
      const result = server.handle(method, body);
      return new Promise((resolve, reject) => {
        req.deliver = () => resolve({ ok: result.status >= 200 && result.status < 300, status: result.status, json: async () => result.body });
        req.lose = () => reject(new Error("connection lost"));
        if (page.hold) held.push(req);
        else req.deliver();
      });
    },
    setTimeout: (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].cleared = true; },
    Date, Number, Object, Array, JSON, console, Promise, String, Boolean,
    resumeFlowId: 1,
    resumeSubmitInFlight: false,
    resumeStateToken: "tok-1",
    resumeState: { roundNumber: 1 },
  };
  vm.createContext(sandbox);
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
  vm.runInContext(DISCARD_SRC, sandbox);

  page.run = (code) => vm.runInContext(code, sandbox);
  page.note = () => els["resume-answer-note"].textContent;
  page.copy = () => els["resume-removed-copy-text"].value;  // (#664) the read-only copy area
  page.writes = () => requests.filter((r) => r.method !== "GET").map((r) => r.method);
  page.puts = () => requests.filter((r) => r.method === "PUT");
  // An edit as the page's input listener records it: the box's text, its edit order, and the autosave.
  page.typeIn = (qid, text) => {
    const box = boxes.find((b) => b.dataset.qid === qid);
    box.value = text;
    vm.runInContext(`resumeAnswerEditSeq.set(${JSON.stringify(qid)}, ++resumeAnswerEditCounter); scheduleResumeAnswerSave();`, sandbox);
  };
  // The debounced autosave, if one is due.
  page.fireTimer = () => {
    const live = timers.filter((t) => !t.cleared).pop();
    if (!live) return null;
    live.cleared = true;
    return live.fn();
  };
  page.clickDiscard = () => els["resume-answer-discard-btn"].listeners.click({});
  page.doc = doc;  // (#663) the stand-in document, so a case can place keyboard focus
  page.focus = (el) => { doc.activeElement = el; };
  // The first held request of this method, removed from the held list.
  page.takeHeld = (method) => {
    const index = held.findIndex((r) => r.method === method);
    assert.ok(index >= 0, "a " + method + " is held");
    return held.splice(index, 1)[0];
  };
  return page;
}

// ---- (#663) keyboard focus when a removal settles -------------------------------------------------------------------------------
// Focus moves to the removal status only when focus would otherwise be lost because the Remove button disappears. Focus in an answer box,
// or on any other control, stays where the member put it. The status text and the member's text are not changed by focus.

test("(#663) keyboard Remove with focus on the button: when the removal is confirmed, focus moves to the status once", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "first");
  await a.fireTimer();
  await flush();
  a.focus(a.els["resume-answer-discard-btn"]);
  await a.clickDiscard();
  await flush();
  assert.strictEqual(server.row, null, "the saved copy is removed");
  assert.match(a.note(), /removed from this page and from our server/, "the status announces the removal");
  assert.strictEqual(a.els["resume-answer-note"].hidden, false, "the status stays visible");
  assert.strictEqual(a.els["resume-answer-discard-btn"].hidden, true, "the button goes once the removal is done");
  assert.strictEqual(a.els["resume-answer-note"].tabIndex, -1, "the status can take focus");
  assert.strictEqual(a.els["resume-answer-note"].focusCount, 1, "focus moves to the status, not to the page body");
});

test("(#663) a confirmed removal while the member types in an answer box leaves focus in that box, with its text intact", async () => {
  const server = makeServer();
  const box = area("q1", "");
  const a = makePage(server, [box]);
  a.typeIn("q1", "first");
  await a.fireTimer();
  await flush();
  a.focus(a.els["resume-answer-discard-btn"]);
  a.hold = true;
  const removing = a.clickDiscard();
  await flush();
  a.focus(box);                // the member moves on into an answer box
  a.typeIn("q1", "typed later");  // typed while the removal waits; the box keeps it
  a.hold = false;
  a.takeHeld("DELETE").deliver();
  await removing;
  await flush();
  assert.strictEqual(server.row, null, "the saved copy is removed");
  assert.match(a.note(), /removed from this page and from our server/, "the status still announces the removal");
  assert.strictEqual(a.els["resume-answer-note"].focusCount, 0, "focus is not taken from the answer box");
  assert.strictEqual(a.els["resume-answer-note"].tabIndex, undefined, "the status is not made focusable");
  assert.strictEqual(a.doc.activeElement, box, "the member is still in the answer box");
  assert.strictEqual(box.value, "typed later", "the text typed while the removal waited is intact");
});

test("(#663) a confirmed removal with focus on another control leaves that control focused", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "first");
  await a.fireTimer();
  await flush();
  const other = makeEl("button");
  a.focus(a.els["resume-answer-discard-btn"]);
  a.hold = true;
  const removing = a.clickDiscard();
  await flush();
  a.focus(other);              // for example, the page's Send button
  a.hold = false;
  a.takeHeld("DELETE").deliver();
  await removing;
  await flush();
  assert.strictEqual(server.row, null, "the saved copy is removed");
  assert.strictEqual(a.els["resume-answer-note"].focusCount, 0, "the status does not take focus");
  assert.strictEqual(a.doc.activeElement, other, "the other control keeps focus");
});

test("(#663) an unconfirmed removal, checked and found empty, moves focus from Remove to the status only when Remove disappears", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "first");
  await a.fireTimer();
  await flush();
  a.focus(a.els["resume-answer-discard-btn"]);
  a.hold = true;
  const removing = a.clickDiscard();
  await flush();
  a.hold = false;
  a.takeHeld("DELETE").lose(); // the server removed the copy, but its reply was lost; the read then finds no copy
  await removing;
  await flush();
  assert.strictEqual(server.row, null, "the server holds no copy");
  assert.match(a.note(), /not on our server now, so they are removed/, "the status says the answers are removed");
  assert.strictEqual(a.els["resume-answer-discard-btn"].hidden, true, "Remove disappears");
  assert.strictEqual(a.els["resume-answer-note"].focusCount, 1, "focus moves to the status, because Remove held it");
});

test("(#663) the same unconfirmed removal with focus in an answer box: Remove disappears and focus stays in the box", async () => {
  const server = makeServer();
  const box = area("q1", "");
  const a = makePage(server, [box]);
  a.typeIn("q1", "first");
  await a.fireTimer();
  await flush();
  a.focus(a.els["resume-answer-discard-btn"]);
  a.hold = true;
  const removing = a.clickDiscard();
  await flush();
  a.focus(box);
  a.hold = false;
  a.takeHeld("DELETE").lose();
  await removing;
  await flush();
  assert.strictEqual(server.row, null, "the server holds no copy");
  assert.strictEqual(a.els["resume-answer-discard-btn"].hidden, true, "Remove disappears");
  assert.strictEqual(a.els["resume-answer-note"].focusCount, 0, "focus is not taken from the answer box");
  assert.strictEqual(a.doc.activeElement, box, "the member is still in the answer box");
});
