// (#660 findings 1 and 2) Unsent resume-interview answers, with delayed replies. The page's own functions run in a bare VM with stand-in
// page elements and a fake server. The server applies each request the moment it arrives (as a real server does), and holds each reply
// until the test answers it, so a late reply, a reordered request or a stale restore can be reproduced. Synthetic data only. Not a browser
// test: it proves the request order and the stored state, not the layout.
// Run:  node --test backend/tests/frontend/unsent_answer_order_660.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// RESUME_REVIEW_JS may name another copy of resumeReview.js; the negative controls run these same cases against a copy with a fix removed.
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

// The discard button's click handler, as the page registers it at top level.
const DISCARD_START = PAGE.indexOf('document.getElementById("resume-answer-discard-btn").addEventListener("click", async () => {');
const DISCARD_SRC = PAGE.slice(DISCARD_START, PAGE.indexOf("\n});", DISCARD_START) + 4);
assert.ok(DISCARD_START > 0, "the discard handler is registered in resumeReview.js");

const area = (qid, value) => ({ dataset: { qid }, value });
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve)); };

function makeEl(tag) {
  return {
    tagName: tag, textContent: "", hidden: false, value: "", dataset: {}, listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
    focus() {},
  };
}

function harness({ textareas }) {
  const els = {
    "resume-answer-note": makeEl("p"),
    "resume-answer-discard-btn": Object.assign(makeEl("button"), { hidden: true }),
    "resume-questions-list": makeEl("div"),
  };
  const timers = [];
  const sent = [];
  const server = { answers: null, windowStart: null, writesInFlight: 0, maxWritesInFlight: 0 };
  const unanswered = [];

  // The server acts when a request arrives. A write's reply is held until the test answers it.
  function arrive(url, method, opts) {
    const req = { url, method, seq: sent.length + 1, body: opts && opts.body ? JSON.parse(opts.body) : null };
    sent.push(req);
    if (method === "PUT" && !req.body.window_started_at) {
      // (#661) Without a window the server stores no text: it opens one.
      if (Object.values(req.body.answers).some((text) => text.trim())) server.windowStart = server.windowStart || ISO;
    } else if (method === "PUT") {
      const kept = {};
      for (const [qid, text] of Object.entries(req.body.answers)) if (text.trim()) kept[qid] = text;
      server.answers = Object.keys(kept).length ? kept : null;
      if (server.answers) server.windowStart = server.windowStart || req.body.window_started_at || ISO;
      if (!server.answers) server.windowStart = null;
    } else if (method === "DELETE") {
      if (!server.refuseDelete) { // a refused removal leaves the server's copy in place
        server.answers = null;
        server.windowStart = null;
      }
    } else {
      req.snapshot = server.answers
        ? { round_number: 1, answers: { ...server.answers }, window_started_at: server.windowStart, expires_at: EXPIRES }
        : null;
    }
    if (method !== "GET") {
      server.writesInFlight += 1;
      server.maxWritesInFlight = Math.max(server.maxWritesInFlight, server.writesInFlight);
    }
    return new Promise((resolve) => {
      req.reply = (status, body) => {
        if (method !== "GET") server.writesInFlight -= 1;
        unanswered.splice(unanswered.indexOf(req), 1);
        resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
      };
      unanswered.push(req);
    });
  }

  const sandbox = {
    document: { getElementById: (id) => els[id] || makeEl("div"), querySelectorAll: () => textareas },
    authedFetch: (url, opts) => arrive(url, (opts && opts.method) || "GET", opts),
    setTimeout: (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].cleared = true; },
    formatErrorDetail: (d, f) => (typeof d === "string" && d ? d : f),
    Date, Number, Object, Array, JSON, console, Promise,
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

  const defaultBody = (req) => {
    if (req.method === "PUT" && !req.body.window_started_at) {
      return { saved: false, window_started_at: server.windowStart, expires_at: server.windowStart ? EXPIRES : null };
    }
    if (req.method === "PUT") {
      return server.answers
        ? { saved: true, window_started_at: server.windowStart, expires_at: EXPIRES }
        : { saved: false, window_started_at: null, expires_at: null };
    }
    if (req.method === "DELETE") return { discarded: true, removed: true };
    return req.snapshot;
  };
  return {
    server,
    sent,
    els,
    timers,
    unanswered,
    run: (code) => vm.runInContext(code, sandbox),
    flush,
    reply: (req, status = 200, body = defaultBody(req)) => req.reply(status, body),
    // Answers every held write, in the order it was sent, letting the queue send the next one between replies.
    async answerAllWrites() {
      for (let i = 0; i < 20; i++) {
        const next = unanswered.find((r) => r.method !== "GET");
        if (!next) return;
        next.reply(200, defaultBody(next));
        await flush();
      }
      throw new Error("the queue did not settle");
    },
    fireTimer() {
      const live = timers.filter((t) => !t.cleared).pop();
      if (!live) return null;
      live.cleared = true;
      return live.fn();
    },
    clickDiscard: () => els["resume-answer-discard-btn"].listeners.click({}),
    note: () => els["resume-answer-note"],
  };
}

const writes = (h) => h.sent.filter((r) => r.method !== "GET").map((r) => r.method);
// These cases are about request order, so the page already holds a window, as after its first save (#661 covers the first save).
const holdsWindow = (h) => {
  h.server.windowStart = ISO;
  h.run(`resumeAnswerWindowStart = "${ISO}"`);
};

// ---- finding 1: removing unsent answers wins against a save or a restore that was already in progress ----------------

test("(P1) a removal waits for a save already sent, and the server ends with no copy", async () => {
  const boxes = [area("q1", "first draft")];
  const h = harness({ textareas: boxes });
  holdsWindow(h);
  const saved = h.run("saveResumeAnswers()");
  await h.flush();
  const put = h.sent[0];
  assert.strictEqual(put.method, "PUT");
  assert.strictEqual(h.server.answers.q1, "first draft", "the first save has reached the server");

  const discarded = h.clickDiscard();
  await h.flush();
  assert.deepStrictEqual(writes(h), ["PUT"], "the removal is not sent while the save is still in flight");

  h.reply(put, 200, { saved: true, window_started_at: ISO, expires_at: EXPIRES });
  await saved;
  await h.flush();
  assert.deepStrictEqual(writes(h), ["PUT", "DELETE"], "the removal is sent after the save has been answered");
  assert.ok(!/kept on our server, not in this browser/.test(h.note().textContent),
    "a late save reply does not announce kept text once the removal has begun");

  h.reply(h.sent[1], 200, { discarded: true, removed: true });
  await discarded;
  assert.strictEqual(h.server.answers, null, "the server holds no copy after the removal");
  assert.strictEqual(boxes[0].value, "", "the page's text is removed");
  assert.match(h.note().textContent, /removed from this page and from our server/);
  assert.strictEqual(h.run("resumeAnswerSavesStopped"), false, "saving may start again for new typing");
});

test("(P1) a save queued before the removal is never sent, so it cannot recreate the server copy", async () => {
  const boxes = [area("q1", "first draft")];
  const h = harness({ textareas: boxes });
  holdsWindow(h);
  const saved = h.run("saveResumeAnswers()");
  await h.flush();
  const put = h.sent[0];

  boxes[0].value = "first draft, typed later";
  h.run("scheduleResumeAnswerSave()");
  h.fireTimer(); // the debounce fires: a second save is queued behind the first
  const discarded = h.clickDiscard();
  await h.flush();

  h.reply(put, 200, { saved: true, window_started_at: ISO, expires_at: EXPIRES });
  await saved;
  await h.flush();
  assert.deepStrictEqual(writes(h), ["PUT", "DELETE"], "the queued save is dropped; only the removal follows the save already sent");

  h.reply(h.sent[1], 200, { discarded: true, removed: true });
  await discarded;
  assert.strictEqual(h.server.answers, null, "no copy is recreated");
  assert.strictEqual(boxes[0].value, "");
});

test("(P1) a restore reply that a removal has overtaken does not bring the text back, and a refresh finds nothing", async () => {
  const boxes = [area("q1", "")];
  const h = harness({ textareas: boxes });
  h.server.answers = { q1: "kept before the reload" };
  h.server.windowStart = ISO;

  const restoring = h.run("restoreResumeAnswers(1)");
  await h.flush();
  const get = h.sent[0];
  assert.strictEqual(get.method, "GET");

  const discarded = h.clickDiscard();
  await h.flush();
  h.reply(h.sent.find((r) => r.method === "DELETE"), 200, { discarded: true, removed: true });
  await discarded;
  assert.strictEqual(h.server.answers, null);

  // The restore reply was sent before the removal, so it still carries the old text when it arrives.
  h.reply(get, 200, get.snapshot);
  await restoring;
  assert.strictEqual(boxes[0].value, "", "the late restore does not refill the box");
  assert.ok(!/We kept your unsent answers/.test(h.note().textContent), "no restore note is shown");

  // A refresh after the removal: nothing is kept, so nothing is restored.
  const again = h.run("restoreResumeAnswers(1)");
  await h.flush();
  const refresh = h.sent[h.sent.length - 1];
  h.reply(refresh, 200, refresh.snapshot);
  await again;
  assert.strictEqual(boxes[0].value, "", "a refresh restores nothing");
  assert.strictEqual(h.server.answers, null, "the server still holds no copy");
});

test("(P1) typing while a removal is pending schedules no save, and none is sent", async () => {
  const boxes = [area("q1", "x")];
  const h = harness({ textareas: boxes });
  h.server.answers = { q1: "x" };
  h.server.windowStart = ISO;
  const discarded = h.clickDiscard();
  await h.flush();

  boxes[0].value = "typed during the removal";
  h.run("scheduleResumeAnswerSave()");
  assert.strictEqual(h.timers.filter((t) => !t.cleared).length, 0, "no debounce timer is set while the removal is pending");

  h.reply(h.sent.find((r) => r.method === "DELETE"), 200, { discarded: true, removed: true });
  await discarded;
  assert.deepStrictEqual(writes(h), ["DELETE"], "no save was sent during the removal");
});

test("a removal the server refuses says so, keeps the page's text, and typing saves again", async () => {
  const boxes = [area("q1", "draft")];
  const h = harness({ textareas: boxes });
  h.server.answers = { q1: "draft" };
  h.server.windowStart = ISO;
  h.server.refuseDelete = true;
  const discarded = h.clickDiscard();
  await h.flush();
  h.reply(h.sent[0], 500, { detail: "not available" });
  await h.flush();
  // (#664) The page reads the server's copy before any save resumes; the server still holds the draft, so the page shows it again.
  const read = h.sent.filter((r) => r.method === "GET").pop();
  h.reply(read, 200, read.snapshot);
  await discarded;

  assert.match(h.note().textContent, /could not be removed just now/);
  assert.strictEqual(boxes[0].value, "draft", "the server still holds the text, so the page shows it again");
  assert.strictEqual(h.server.answers.q1, "draft", "the server copy was not removed");
  assert.strictEqual(h.run("resumeAnswerSavesStopped"), false, "autosave is not left stopped by a refused removal");
  h.run("scheduleResumeAnswerSave()");
  assert.strictEqual(h.timers.filter((t) => !t.cleared).length, 1, "a new debounce timer is set");
});

// ---- finding 2: an older autosave cannot overwrite newer text ------------------------------------------------------------

test("(P2) one write is in flight at a time, and the newest text is the last one sent", async () => {
  const boxes = [area("q1", "draft one")];
  const h = harness({ textareas: boxes });
  holdsWindow(h);
  const first = h.run("saveResumeAnswers()");
  await h.flush();
  const put1 = h.sent[0];

  // The person keeps typing while the first save is still on its way. Two debounces fire, and two saves queue behind it.
  boxes[0].value = "draft one, longer";
  h.run("scheduleResumeAnswerSave()");
  h.fireTimer();
  boxes[0].value = "draft one, longer and final";
  h.run("scheduleResumeAnswerSave()");
  h.fireTimer();
  await h.flush();
  assert.deepStrictEqual(writes(h), ["PUT"], "no later save is sent while the first one is unanswered");

  h.reply(put1, 200, { saved: true, window_started_at: ISO, expires_at: EXPIRES });
  await first;
  await h.answerAllWrites();

  assert.strictEqual(h.server.maxWritesInFlight, 1, "never more than one write in flight");
  const puts = h.sent.filter((r) => r.method === "PUT");
  assert.ok(puts.length >= 2, "the later saves were sent");
  for (const put of puts) assert.strictEqual(put.body.window_started_at, ISO, "each save sends the window the page holds");
  assert.strictEqual(puts[puts.length - 1].body.answers.q1, "draft one, longer and final", "the last save carries the newest text");
  assert.strictEqual(h.server.answers.q1, "draft one, longer and final", "the server holds the newest text");
});

test("(P2) a save that was answered late cannot leave the server with older text", async () => {
  const boxes = [area("q1", "old")];
  const h = harness({ textareas: boxes });
  holdsWindow(h);
  const first = h.run("saveResumeAnswers()");
  await h.flush();
  const slow = h.sent[0];
  boxes[0].value = "new";
  h.run("scheduleResumeAnswerSave()");
  h.fireTimer();
  await h.flush();
  // The slow reply has not arrived. Nothing newer may be sent past it, so the server cannot see "new" and then "old".
  assert.strictEqual(h.sent.length, 1, "the newer save waits behind the slow one");
  h.reply(slow, 200, { saved: true, window_started_at: ISO, expires_at: EXPIRES });
  await first;
  await h.answerAllWrites();
  assert.strictEqual(h.server.answers.q1, "new", "the server ends with the newer text");
});
