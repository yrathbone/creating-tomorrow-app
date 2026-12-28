// (#664) Unsent résumé-interview answers after Remove. A confirmed removal keeps the text typed after Remove and saves it without another
// keystroke. A removal that is refused or not confirmed never puts removed text back into a box on its own: the server's copy is read first,
// and saving resumes only against what that read says. The page's own functions run in a bare VM with stand-in page elements. The fake server
// follows the #662 contract. Synthetic data only. Not a browser test: it proves the request order, the refusals and the page's state, not the layout.
// Run:  node --test backend/tests/frontend/unsent_answer_recovery_664.test.js
// RESUME_REVIEW_JS may name another copy of resumeReview.js; the mutation checks in the README run these same cases against altered copies.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PAGE = fs.readFileSync(process.env.RESUME_REVIEW_JS || path.join(__dirname, "..", "..", "..", "frontend", "career", "js", "resumeReview.js"), "utf8");
const LOGIN_HTML = fs.readFileSync(path.join(__dirname, "..", "..", "..", "frontend", "career", "login.html"), "utf8");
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

const FUNCTIONS = [
  "showResumeAnswerNote", "hideResumeAnswerNote", "resetResumeAnswerKeeping", "resumeAnswerExpiryText",
  "currentResumeTypedAnswers", "scheduleResumeAnswerSave", "queueResumeAnswerRequest", "saveResumeAnswers", "sendResumeAnswers",
  "restoreResumeAnswers", "takeBoxesIntoRemovedCopy", "questionTextForBox", "resumeAnswerUnsavedTyping", "showResumeRemovedCopy",
  "forgetResumeRemovedCopy", "requestResumeAnswerRemoval", "readResumeAnswerCopy", "reconcileResumeAnswerRemoval",
];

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
//   server.failNext: the next request of that method fails with 500, and nothing changes.
//   server.deleteMode: the next removal is "refuse" (403, nothing changes), "commit_lose" (removed, but the reply is lost) or null (normal).
function makeServer() {
  const server = { row: null, versions: 0, failNext: null, deleteMode: null };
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
      const mode = server.deleteMode;
      server.deleteMode = null;
      if (mode === "refuse") return { status: 403, body: { detail: "not allowed" } };
      const removed = server.row !== null;
      server.row = null;
      const result = { status: 200, body: { discarded: true, removed } };
      if (mode === "commit_lose") result.lose = true;
      return result;
    }
    const anchored = Boolean(body.window_started_at);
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

// One tab. Its requests reach the shared server on arrival; while page.hold is set, the replies wait in page.held until the test releases them.
function makePage(server, boxes) {
  const els = {
    "resume-answer-note": makeEl("p"),
    "resume-answer-discard-btn": Object.assign(makeEl("button"), { hidden: true }),
    "resume-questions-list": makeEl("div"),
    "resume-removed-copy": Object.assign(makeEl("div"), { hidden: true }),
    "resume-removed-copy-text": makeEl("textarea"),
  };
  const timers = [];
  const requests = [];
  const held = [];
  const page = { boxes, requests, held, hold: false, els, timers };
  const sandbox = {
    document: { getElementById: (id) => els[id] || makeEl("div"), querySelectorAll: () => boxes, activeElement: null },
    authedFetch: (url, opts) => {
      const method = (opts && opts.method) || "GET";
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      const req = { method, body };
      requests.push(req);
      const result = server.handle(method, body);
      return new Promise((resolve, reject) => {
        req.deliver = () => (result.lose
          ? reject(new Error("connection lost"))
          : resolve({ ok: result.status >= 200 && result.status < 300, status: result.status, json: async () => result.body }));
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
  for (const name of FUNCTIONS) vm.runInContext(topLevel(name), sandbox);
  vm.runInContext(DISCARD_SRC, sandbox);

  page.run = (code) => vm.runInContext(code, sandbox);
  page.note = () => els["resume-answer-note"].textContent;
  page.copy = () => els["resume-removed-copy-text"].value;
  page.copyShown = () => !els["resume-removed-copy"].hidden;
  page.writes = () => requests.filter((r) => r.method !== "GET").map((r) => r.method);
  page.puts = () => requests.filter((r) => r.method === "PUT");
  // The requests the page made after its first removal request.
  page.afterRemoval = () => requests.slice(requests.findIndex((r) => r.method === "DELETE") + 1);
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
  // Moves keyboard focus to one of the page's elements, as a keyboard user's Tab or Enter would.
  page.focusOn = (id) => { sandbox.document.activeElement = els[id]; };
  // The first held request of this method, removed from the held list.
  page.takeHeld = (method) => {
    const index = held.findIndex((r) => r.method === method);
    assert.ok(index >= 0, "a " + method + " is held");
    return held.splice(index, 1)[0];
  };
  return page;
}

// ---- P1-1: text typed after a confirmed removal is saved without another keystroke -------------------------------------

test("(#664 P1-1) text typed after a confirmed removal is saved without another keystroke, and a reload gets it back", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  a.hold = true;
  const removing = a.clickDiscard();
  await flush();
  a.typeIn("q1", "new after Remove");  // typed while the removal waits
  a.takeHeld("DELETE").deliver();
  await removing;
  await flush();
  a.hold = false;
  assert.strictEqual(server.row, null, "the server removed the copy");
  assert.strictEqual(a.boxes[0].value, "new after Remove", "the new text stays in the box");
  assert.ok(a.timers.some((t) => !t.cleared), "a save is scheduled with no further keystroke");
  await a.fireTimer();
  await flush();
  assert.deepStrictEqual(server.row.answers, { q1: "new after Remove" }, "the new text is saved, and nothing removed is");
  const reloaded = makePage(server, [area("q1", "")]);
  await reloaded.run("restoreResumeAnswers(1)");
  await flush();
  assert.strictEqual(reloaded.boxes[0].value, "new after Remove", "after a reload the new text is back, without typing it again");
});

test("(#664 P1-1) no request after a confirmed removal carries the discarded text, across later saves", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  await a.clickDiscard();
  await flush();
  a.typeIn("q1", "second");
  await a.fireTimer();
  await flush();
  a.typeIn("q1", "second, more");
  await a.fireTimer();
  await flush();
  const puts = a.afterRemoval().filter((r) => r.method === "PUT");
  assert.ok(puts.length > 0, "the new text was saved after the removal");
  for (const r of puts) {
    assert.ok(!JSON.stringify(r.body).includes("discard me"), "no request after the removal carries the discarded text");
  }
  assert.deepStrictEqual(server.row.answers, { q1: "second, more" });
});

test("(#664 P1-1 boundary) a confirmed removal with nothing typed after Remove schedules no save and sends nothing more", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  await a.clickDiscard();
  await flush();
  assert.ok(!a.timers.some((t) => !t.cleared), "no save is scheduled");
  assert.strictEqual(a.fireTimer(), null, "and none fires");
  assert.deepStrictEqual(a.writes().slice(-1), ["DELETE"], "nothing is sent after the removal");
  assert.strictEqual(a.copyShown(), false, "the removed text is not offered again");
  assert.match(a.note(), /removed from this page and from our server/);
  assert.doesNotMatch(a.note(), /being saved/);
});

test("(#664 P1-1 status) the status says new text is being saved, then where it is kept once it is", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  a.hold = true;
  const removing = a.clickDiscard();
  await flush();
  a.typeIn("q1", "new text");
  a.takeHeld("DELETE").deliver();
  await removing;
  await flush();
  a.hold = false;
  assert.match(a.note(), /Text you typed after you chose Remove is on this page\. It is being saved\./);
  assert.doesNotMatch(a.note(), /not saved yet/, "the old sentence that said the text was not saved is gone");
  await a.fireTimer();
  await flush();
  assert.match(a.note(), /Unsent answers are kept on our server, not in this browser\. You can get them back until /);
});

test("(#664 P1-1 failure) a save after a confirmed removal that the server refuses is reported as not kept", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  await a.clickDiscard();
  await flush();
  server.failNext = "PUT";
  a.typeIn("q1", "new text");
  await a.fireTimer();
  await flush();
  assert.match(a.note(), /could not be kept on our server just now/, "the page does not claim the new text is kept");
  assert.strictEqual(server.row, null, "nothing was stored");
});

// ---- P1-2: refused, uncertain and unreadable removals reconcile with the server before any save resumes -----------------

test("(#664 P1-2 refused) a refused removal: the page reads the server's copy, shows it again, and saves against the server's window", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "keep me");
  await a.fireTimer();
  await flush();
  server.deleteMode = "refuse";
  await a.clickDiscard();
  await flush();
  assert.match(a.note(), /could not be removed just now\. They are still kept on our server until /);
  assert.strictEqual(a.boxes[0].value, "keep me", "the server still holds the text, so the page shows it");
  assert.strictEqual(a.copyShown(), false, "the same text is not offered a second time");
  assert.strictEqual(a.els["resume-answer-discard-btn"].hidden, false, "Remove stays for a retry");
  assert.strictEqual(a.run("resumeAnswerSavesStopped"), false, "saving resumes once the server has been read");
  assert.strictEqual(a.run("resumeAnswerWindowStart"), ISO, "the page holds the server's window");
  a.typeIn("q1", "keep me, and more");
  await a.fireTimer();
  await flush();
  assert.deepStrictEqual(server.row.answers, { q1: "keep me, and more" });
  const last = a.puts().pop();
  assert.strictEqual(last.body.window_started_at, ISO, "the save is anchored to the server's window");
  assert.ok(last.body.known_version, "and carries the server's version");
});

test("(#664 P1-2 overtaken) a removal that overtakes the page's first save takes the server's window and version, never a null window", async () => {
  const server = makeServer();
  // Another tab saved the copy. This page never received its window: the reply to its first save was overtaken.
  server.row = { answers: { q1: "other tab text" }, version: "v-other" };
  const a = makePage(server, [area("q1", "")]);
  server.deleteMode = "refuse";
  await a.clickDiscard();
  await flush();
  assert.strictEqual(a.run("resumeAnswerWindowStart"), ISO, "the page takes the server's window, not a null one");
  assert.strictEqual(a.run("resumeAnswerVersion"), "v-other", "and the server's version");
  assert.strictEqual(a.boxes[0].value, "other tab text", "the server's text is shown, not a discarded snapshot");
  a.typeIn("q1", "typed here");
  await a.fireTimer();
  await flush();
  const last = a.puts().pop();
  assert.strictEqual(last.body.window_started_at, ISO, "the save is anchored, so no new window is opened");
  assert.strictEqual(last.body.known_version, "v-other");
  assert.strictEqual(server.row.answers.q1, "typed here");
});

test("(#664 P1-2 uncertain) a removal committed on the server whose reply is lost: nothing is put back, the text stays copyable, and later typing is new work", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  server.deleteMode = "commit_lose";
  await a.clickDiscard();
  await flush();
  assert.strictEqual(server.row, null, "the server removed the copy");
  assert.strictEqual(a.boxes[0].value, "", "the removed text is not put back into a box");
  assert.match(a.copy(), /discard me/, "the removed text is offered for copying, outside the boxes");
  assert.strictEqual(a.copyShown(), true);
  assert.match(a.note(), /not on our server now, so they are removed/);
  assert.strictEqual(a.els["resume-answer-discard-btn"].hidden, true, "the removal is complete, so Remove is not offered again");
  a.typeIn("q1", "new work");
  await a.fireTimer();
  await flush();
  assert.deepStrictEqual(server.row.answers, { q1: "new work" }, "later typing is saved as new work, and nothing removed comes back");
  assert.ok(a.afterRemoval().filter((r) => r.method === "PUT").every((r) => !JSON.stringify(r.body).includes("discard me")), "nothing removed is sent");
});

test("(#664 P1-2 uncertain) a removal that did not happen (failed before it changed anything): the server's copy is read and shown again", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  server.failNext = "DELETE";
  await a.clickDiscard();
  await flush();
  assert.strictEqual(server.row.answers.q1, "discard me", "the server still holds it");
  assert.strictEqual(a.boxes[0].value, "discard me", "the page shows what the server holds");
  assert.strictEqual(a.copyShown(), false, "shown once, in the box, not twice");
  assert.match(a.note(), /could not be removed just now/);
  assert.strictEqual(a.els["resume-answer-discard-btn"].hidden, false, "Remove stays for a retry");
  assert.strictEqual(a.run("resumeAnswerSavesStopped"), false);
});

test("(#664 P1-2 unreadable) when the saved copy cannot be read after an unconfirmed removal, saving stops and the text waits in the copy area; Remove checks again", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  server.deleteMode = "refuse";
  server.failNext = "GET";
  await a.clickDiscard();
  await flush();
  assert.match(a.note(), /we couldn’t check the saved copy just now/i);
  assert.strictEqual(a.run("resumeAnswerSavesStopped"), true, "saving stops until the copy is known");
  assert.strictEqual(a.boxes[0].value, "", "the text is not in a box");
  assert.match(a.copy(), /discard me/, "the text is offered for copying");
  assert.strictEqual(a.els["resume-answer-discard-btn"].hidden, false, "Remove checks again");
  a.typeIn("q1", "typed while unsure");
  assert.ok(!a.timers.some((t) => !t.cleared), "typing schedules no save while the copy is unknown");
  // Remove again: the server now confirms the copy is gone. The text typed on the page is removed with it, as everything on the page is.
  await a.clickDiscard();
  await flush();
  assert.strictEqual(server.row, null, "the server confirms the removal");
  assert.strictEqual(a.copyShown(), false, "a confirmed removal clears the copy area");
  assert.strictEqual(a.run("resumeAnswerSavesStopped"), false, "saving is on again");
  assert.strictEqual(a.boxes[0].value, "", "nothing is put back");
});

test("(#664 P1-2 overwrite) text typed into a box while the copy is being read does not silently replace the saved text", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "saved old text");
  await a.fireTimer();
  await flush();
  server.deleteMode = "refuse";
  a.hold = true;
  const removing = a.clickDiscard();
  await flush();
  a.takeHeld("DELETE").deliver();  // refused: the server still holds the text; the read follows
  await flush();
  a.typeIn("q1", "brand new text");  // typed while the read waits, into the emptied box
  a.takeHeld("GET").deliver();
  await removing;
  await flush();
  a.hold = false;
  assert.strictEqual(a.boxes[0].value, "brand new text", "the typed text stays in the box");
  assert.match(a.copy(), /saved old text/, "the text the server still holds is offered for copying before a save can replace it");
  assert.match(a.note(), /Some text below is not saved on this page/);
  assert.ok(a.timers.some((t) => !t.cleared), "the typed text is scheduled");
  await a.fireTimer();
  await flush();
  assert.deepStrictEqual(server.row.answers, { q1: "brand new text" });
});

test("(#664 P1-2 in flight) no save resumes while a round is in flight, even after a removal is confirmed", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  a.run("resumeSubmitInFlight = true");
  await a.clickDiscard();
  await flush();
  assert.strictEqual(a.run("resumeAnswerSavesStopped"), true, "saving stays stopped while the round is in flight");
  a.typeIn("q1", "typed during the round");
  assert.ok(!a.timers.some((t) => !t.cleared), "no save is scheduled");
  a.run("resumeSubmitInFlight = false");
});

test("(#664 P1-2 in flight, refused) a refused removal reconciled while a round is in flight keeps saving stopped", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "keep me");
  await a.fireTimer();
  await flush();
  a.run("resumeSubmitInFlight = true");
  server.deleteMode = "refuse";
  await a.clickDiscard();
  await flush();
  assert.strictEqual(a.boxes[0].value, "keep me", "the server's copy is shown again");
  assert.strictEqual(a.run("resumeAnswerSavesStopped"), true, "no save resumes while the round is in flight");
  a.typeIn("q1", "typed during the round");
  assert.ok(!a.timers.some((t) => !t.cleared), "no save is scheduled");
  a.run("resumeSubmitInFlight = false");
});

test("(#664 P1-2 in flight, no copy) a removal reconciled with no copy, while a round is in flight, keeps saving stopped", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  a.run("resumeSubmitInFlight = true");
  server.deleteMode = "commit_lose";
  await a.clickDiscard();
  await flush();
  assert.strictEqual(server.row, null, "the server holds no copy");
  assert.strictEqual(a.run("resumeAnswerSavesStopped"), true, "no save resumes while the round is in flight");
  a.run("resumeSubmitInFlight = false");
});

test("(#664 P1-2 reconcile) the read itself stops saving when the copy cannot be read, whatever state the page was in", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  server.failNext = "GET";
  a.run("resumeAnswerSavesStopped = false");
  const reconciled = a.run("reconcileResumeAnswerRemoval(resumeAnswerGeneration, resumeFlowId)");
  await reconciled;
  await flush();
  assert.strictEqual(a.run("resumeAnswerSavesStopped"), true, "saving stops until the copy is known");
  a.typeIn("q1", "typed while unsure");
  assert.ok(!a.timers.some((t) => !t.cleared), "typing schedules no save");
});

test("(#664 P1-2 focus) when Remove goes after the read, keyboard focus moves to the status message; when Remove stays, focus stays on it", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  a.focusOn("resume-answer-discard-btn");
  server.deleteMode = "commit_lose";  // removed, reply lost: the read finds no copy and Remove goes
  await a.clickDiscard();
  await flush();
  assert.strictEqual(a.els["resume-answer-discard-btn"].hidden, true, "Remove has gone");
  assert.ok(a.els["resume-answer-note"].focusCount > 0, "focus moves to the status, not to the page body");
  assert.strictEqual(a.els["resume-answer-note"].tabIndex, -1, "the status can take focus");

  const kept = makeServer();
  const b = makePage(kept, [area("q1", "")]);
  b.typeIn("q1", "keep me");
  await b.fireTimer();
  await flush();
  b.focusOn("resume-answer-discard-btn");
  kept.deleteMode = "refuse";  // refused: the copy stays, and Remove stays for a retry
  await b.clickDiscard();
  await flush();
  assert.strictEqual(b.els["resume-answer-discard-btn"].hidden, false, "Remove stays");
  assert.strictEqual(b.els["resume-answer-note"].focusCount, 0, "focus is left where the person put it");
});

test("(#664 P1-2 stale read) a read that a newer removal has overtaken is not applied, so it cannot bring text back", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  server.deleteMode = "refuse";
  a.hold = true;
  const first = a.clickDiscard();
  await flush();
  a.takeHeld("DELETE").deliver();  // refused; the first removal now reads the server's copy
  await flush();
  const second = a.clickDiscard();  // a newer removal, queued behind that read
  await flush();
  a.takeHeld("GET").deliver();  // the first read answers late, after the newer removal began: it describes an older state
  await flush();
  a.takeHeld("DELETE").deliver();  // the newer removal confirms the copy is gone
  await Promise.all([first, second]);
  await flush();
  a.hold = false;
  assert.strictEqual(server.row, null);
  assert.strictEqual(a.run("resumeAnswerWindowStart"), null, "the late read did not bring a window back");
  assert.strictEqual(a.boxes[0].value, "", "the late read did not refill a box");
  assert.strictEqual(a.copyShown(), false, "the confirmed removal clears the copy area");
});

test("(#664) a new batch clears the removed-text copy, and nothing from it is sent later", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  server.deleteMode = "commit_lose";
  await a.clickDiscard();
  await flush();
  assert.strictEqual(a.copyShown(), true, "the removed text is offered for copying");
  a.run("resetResumeAnswerKeeping()");  // what a new batch of questions does
  assert.strictEqual(a.copyShown(), false, "the copy area is cleared");
  assert.strictEqual(a.copy(), "", "and holds no text");
  a.typeIn("q1", "new batch text");
  await a.fireTimer();
  await flush();
  assert.deepStrictEqual(server.row.answers, { q1: "new batch text" });
  assert.ok(a.afterRemoval().filter((r) => r.method === "PUT").every((r) => !JSON.stringify(r.body).includes("discard me")), "nothing removed is sent");
});

// ---- the markup: the copy area is read-only, outside the answer boxes, so no save reads it -----------------------------

test("(#664) the removed-text copy is a read-only field outside the answer boxes, so no save reads it", () => {
  const tag = LOGIN_HTML.match(/<textarea id="resume-removed-copy-text"[^>]*>/);
  assert.ok(tag, "the copy field exists");
  assert.match(tag[0], /\breadonly\b/, "it is read-only");
  assert.doesNotMatch(tag[0], /data-qid/, "it is not an answer box");
  const list = LOGIN_HTML.indexOf('<div id="resume-questions-list"></div>');
  assert.ok(list > 0, "the answer list is an empty container");
  assert.ok(LOGIN_HTML.indexOf('id="resume-removed-copy-text"') > list, "the copy field sits after the answer list, outside it");
  assert.match(LOGIN_HTML, /<div id="resume-removed-copy" hidden>/, "it starts hidden");
});
