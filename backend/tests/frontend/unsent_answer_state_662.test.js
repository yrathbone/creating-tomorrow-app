// (#662 items 1-4) Unsent résumé-interview answers across tabs, removals and late replies. The page's own functions run in a bare VM with
// stand-in page elements. The fake server follows the #662 contract: a saved copy with a version; a stale save refused with 409
// answers_changed, or answers_removed once the copy is gone; a removal that deletes the copy; a 410 once the window has ended. The server acts
// when a request arrives. Each reply is returned to the page when the test releases it, or lost when the test drops it. Synthetic data only.
// Not a browser test: it proves the request order, the refusals and the page's state, not the layout.
// Run:  node --test backend/tests/frontend/unsent_answer_state_662.test.js
// RESUME_REVIEW_JS may name another copy of resumeReview.js; the negative controls run these same cases against the parent commit's copy.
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
  const sandbox = {
    document: { getElementById: (id) => els[id] || makeEl("div"), querySelectorAll: () => boxes },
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
  // The first held request of this method, removed from the held list.
  page.takeHeld = (method) => {
    const index = held.findIndex((r) => r.method === method);
    assert.ok(index >= 0, "a " + method + " is held");
    return held.splice(index, 1)[0];
  };
  return page;
}

// ---- item 1: a stale write is refused on the server and never revives or overwrites ----------------------------------

test("(#662 item 1) a first save opens the window and the text follows under it, and every write echoes the version the server last gave", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "first");
  await a.fireTimer();
  await flush();
  const puts = a.puts();
  assert.strictEqual(puts.length, 2, "the window opens first, then the text is sent under it");
  assert.strictEqual(puts[0].body.window_started_at, null);
  assert.strictEqual(puts[0].body.known_version, null, "a page with no version says so");
  assert.strictEqual(puts[1].body.window_started_at, ISO);
  assert.strictEqual(puts[1].body.known_version, "v1", "the text is sent with the version the window reply gave");
  assert.deepStrictEqual(server.row.answers, { q1: "first" });
  assert.strictEqual(a.run("resumeAnswerVersion"), server.row.version, "the page holds the version of its last save");
});

test("(#662 item 1) a save from a tab whose copy was removed elsewhere is refused, revives nothing, and the page stops and says so", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  const b = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "first");
  await a.fireTimer();
  await flush();
  await b.run("restoreResumeAnswers(1)");
  await flush();
  assert.strictEqual(b.boxes[0].value, "first", "tab B reads the saved text");
  await a.clickDiscard();
  await flush();
  assert.strictEqual(server.row, null, "tab A removed the copy");
  b.typeIn("q1", "first, edited in B");
  await b.fireTimer();
  await flush();
  const lastPut = b.puts().pop();
  assert.strictEqual(lastPut.body.window_started_at, ISO, "tab B still holds the old window");
  assert.strictEqual(server.row, null, "the refused save did not revive the removed copy");
  assert.match(b.note(), /removed in another window or sent/);
  assert.strictEqual(b.run("resumeAnswerSavesStopped"), true, "tab B stops saving");
  const putsBefore = b.puts().length;
  b.typeIn("q1", "first, edited in B, again");
  assert.strictEqual(b.timers.filter((t) => !t.cleared).length, 0, "no save is scheduled while the page is stopped");
  assert.strictEqual(b.puts().length, putsBefore, "nothing more is sent");
});

test("(#662 item 1) a stale save is refused when another tab saved newer text: nothing is overwritten and nothing is re-sent automatically", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", ""), area("q2", "")]);
  const b = makePage(server, [area("q1", ""), area("q2", "")]);
  a.typeIn("q1", "first");
  await a.fireTimer();
  await flush();
  await b.run("restoreResumeAnswers(1)");
  await flush();
  a.typeIn("q1", "first, from A");
  await a.fireTimer();
  await flush();
  assert.deepStrictEqual(server.row.answers, { q1: "first, from A" });
  b.typeIn("q2", "typed in B");  // tab B has not seen tab A's newer save
  await b.fireTimer();
  await flush();
  assert.deepStrictEqual(server.row.answers, { q1: "first, from A" }, "tab B's stale save did not overwrite the newer text");
  assert.strictEqual(b.boxes[0].value, "first, from A", "a box tab B had not changed shows the saved text");
  assert.strictEqual(b.boxes[1].value, "typed in B", "text tab B typed is kept, not saved yet");
  assert.match(b.note(), /changed in another window or on another device/);
  assert.match(b.note(), /not saved yet/);
  assert.strictEqual(b.run("resumeAnswerVersion"), server.row.version, "tab B now holds the saved version");
  const putsBefore = b.puts().length;
  await flush();
  assert.strictEqual(b.puts().length, putsBefore, "nothing is re-sent automatically after the refusal");
  assert.deepStrictEqual(server.row.answers, { q1: "first, from A" });
});

test("(#662 item 1) a 410 closes the window: the page does not open a new one, and typing schedules nothing", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "first");
  await a.fireTimer();
  await flush();
  server.expired = true;
  a.typeIn("q1", "first, late");
  await a.fireTimer();
  await flush();
  assert.match(a.note(), /time limit/);
  assert.strictEqual(a.run("resumeAnswerSavesStopped"), true, "saving stays stopped");
  assert.strictEqual(a.run("resumeAnswerWindowStart"), null, "no window is kept");
  const putsBefore = a.puts().length;
  a.typeIn("q1", "first, later still");
  assert.strictEqual(a.timers.filter((t) => !t.cleared).length, 0, "no save is scheduled after the window has closed");
  assert.strictEqual(a.puts().length, putsBefore, "no new window is opened silently");
});

test("(#662 item 1) after a removal the page does not write its old text: a fresh page starts new work from an empty read", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  const b = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "first");
  await a.fireTimer();
  await flush();
  await b.run("restoreResumeAnswers(1)");
  await flush();
  await a.clickDiscard();
  b.typeIn("q1", "first, edited in B");
  await b.fireTimer();
  await flush();
  assert.strictEqual(server.row, null, "nothing was revived");
  // Reloading the page reads the saved state afresh: nothing is kept, so typing is new work.
  const reloaded = makePage(server, [area("q1", "")]);
  await reloaded.run("restoreResumeAnswers(1)");
  await flush();
  assert.strictEqual(reloaded.boxes[0].value, "", "a fresh read restores nothing");
  reloaded.typeIn("q1", "new work after the reload");
  await reloaded.fireTimer();
  await flush();
  assert.deepStrictEqual(server.row.answers, { q1: "new work after the reload" }, "new work is kept, and only that text");
});

// ---- item 2: a removal keeps what was typed after Remove was chosen, and never resends what it removed --------------

test("(#662 item 2, #664) text typed while a removal waits behind a save stays on the page, and only that text is saved once the removal is confirmed", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "first");
  await a.fireTimer();
  await flush();
  a.hold = true;
  a.typeIn("q1", "first, more");
  const saving = a.fireTimer();
  await flush();
  const put = a.takeHeld("PUT");
  const removing = a.clickDiscard();
  await flush();
  assert.deepStrictEqual(a.writes().slice(-1), ["PUT"], "the removal is not sent while the save is in flight");
  a.typeIn("q1", ", more and later");  // typed into the box while the removal waits: the removed text has already left the box
  put.deliver();
  await saving;
  await flush();
  const del = a.takeHeld("DELETE");
  del.deliver();
  await removing;
  await flush();
  a.hold = false;
  assert.strictEqual(server.row, null, "the server holds no copy after the removal");
  assert.strictEqual(a.boxes[0].value, ", more and later", "text typed after Remove was chosen is still on the page, and only that text");
  assert.match(a.note(), /removed from this page and from our server/);
  assert.match(a.note(), /is being saved/, "the status says the new text is being saved, not that it is waiting");
  assert.strictEqual(a.run("resumeAnswerSavesStopped"), false, "saving is on again");
  assert.deepStrictEqual(a.writes().slice(-1), ["DELETE"], "nothing is sent until the page's own save runs");
  assert.ok(a.timers.some((t) => !t.cleared), "the new text has its save scheduled, without another keystroke");
  await a.fireTimer();
  await flush();
  assert.deepStrictEqual(server.row.answers, { q1: ", more and later" }, "the text typed after Remove is saved, and only that text");
  const afterRemoval = a.requests.slice(a.requests.findIndex((r) => r.method === "DELETE") + 1);
  assert.ok(afterRemoval.filter((r) => r.method === "PUT").every((r) => !Object.values(r.body.answers).some((t) => t.includes("first"))),
    "no request after the removal carries the removed text");
});
test("(#662 item 2) the removed text leaves the boxes at once and is never sent again while the removal waits", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "discard me");
  await a.fireTimer();
  await flush();
  a.hold = true;
  const removing = a.clickDiscard();
  await flush();
  assert.strictEqual(a.boxes[0].value, "", "the removed text is out of the box as soon as Remove is chosen");
  const del = a.takeHeld("DELETE");
  del.deliver();
  await removing;
  await flush();
  a.hold = false;
  assert.strictEqual(server.row, null, "the server holds no copy after the removal");
  assert.strictEqual(a.boxes[0].value, "", "nothing is put back after a removal that worked");
  assert.deepStrictEqual(a.writes().slice(-1), ["DELETE"], "the removed text is not sent again");
});

test("(#662 item 2, #664) a removal whose reply is lost: the removed text is not put back into a box, the server is read, and the removed copy is not revived", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "first");
  await a.fireTimer();
  await flush();
  a.hold = true;
  const removing = a.clickDiscard();
  await flush();
  a.takeHeld("DELETE").lose();  // the server has removed the copy, and the reply never arrives
  await flush();
  assert.match(a.note(), /couldn’t confirm whether your unsent answers were removed/, "the status does not claim success or failure yet");
  assert.strictEqual(a.boxes[0].value, "", "the removed text is not put back into a box while the outcome is unknown");
  a.takeHeld("GET").deliver();  // the page reads the saved copy before any save resumes
  await removing;
  await flush();
  a.hold = false;
  assert.strictEqual(server.row, null, "the server removed the copy");
  assert.match(a.note(), /not on our server now, so they are removed/);
  assert.strictEqual(a.boxes[0].value, "", "nothing is put back after the server confirms the copy is gone");
  assert.match(a.copy(), /first/, "the removed text is offered for copying, outside the answer boxes");
  assert.strictEqual(a.els["resume-answer-discard-btn"].hidden, true, "the removal is complete, so the button goes");
  a.typeIn("q1", "first, again");  // new work, typed into an empty box
  await a.fireTimer();
  await flush();
  assert.deepStrictEqual(server.row.answers, { q1: "first, again" }, "typing after the read is new work, and nothing removed comes back");
  assert.strictEqual(a.run("resumeAnswerSavesStopped"), false, "saving resumes once the server has been read");
});
// ---- item 3: one removal in flight, failures and retries, and the status and focus afterwards ------------------------

test("(#662 item 3) a repeated tap or Enter while a removal is in flight sends one removal, and the status says it is removing", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "first");
  await a.fireTimer();
  await flush();
  a.hold = true;
  // (#663) The member pressed Remove from the keyboard, so keyboard focus is on the button. The status may take focus only then.
  a.run('document.activeElement = document.getElementById("resume-answer-discard-btn");');
  const taps = [a.clickDiscard(), a.clickDiscard(), a.clickDiscard()];
  await flush();
  assert.strictEqual(a.requests.filter((r) => r.method === "DELETE").length, 1, "one removal is sent");
  assert.strictEqual(a.note(), "Removing your unsent answers…", "the status says the removal is running");
  a.takeHeld("DELETE").deliver();
  await Promise.all(taps);
  await flush();
  a.hold = false;
  assert.strictEqual(a.requests.filter((r) => r.method === "DELETE").length, 1, "still one removal after the taps settle");
  assert.strictEqual(server.row, null);
  assert.match(a.note(), /removed from this page and from our server/);
  assert.strictEqual(a.els["resume-answer-discard-btn"].hidden, true, "the button goes once the removal is done");
  assert.strictEqual(a.els["resume-answer-note"].tabIndex, -1, "the status can take focus");
  assert.ok(a.els["resume-answer-note"].focusCount > 0, "focus moves to the status, not to the page body");
});

test("(#662 item 3) two failed removals keep the text and the button; a retry succeeds; a later removal that fails is said so and can be retried", async () => {
  const server = makeServer();
  const a = makePage(server, [area("q1", "")]);
  a.typeIn("q1", "first");
  await a.fireTimer();
  await flush();
  server.failNext = "DELETE";
  await a.clickDiscard();
  await flush();
  assert.match(a.note(), /could not be removed just now/);
  assert.strictEqual(a.boxes[0].value, "first");
  assert.strictEqual(a.els["resume-answer-discard-btn"].hidden, false);
  server.failNext = "DELETE";
  await a.clickDiscard();
  await flush();
  assert.match(a.note(), /could not be removed just now/, "a second failure is said too");
  assert.deepStrictEqual(server.row.answers, { q1: "first" }, "the copy is still there");
  await a.clickDiscard();
  await flush();
  assert.strictEqual(server.row, null, "the retry removes the copy");
  assert.match(a.note(), /removed from this page and from our server/);
  // Success followed by a failure: new text is kept again, and a removal that fails is said so.
  a.typeIn("q1", "second text");
  await a.fireTimer();
  await flush();
  assert.deepStrictEqual(server.row.answers, { q1: "second text" }, "new text is kept again after the removal");
  server.failNext = "DELETE";
  await a.clickDiscard();
  await flush();
  assert.match(a.note(), /could not be removed just now/);
  assert.strictEqual(a.boxes[0].value, "second text");
  await a.clickDiscard();
  await flush();
  assert.strictEqual(server.row, null);
  assert.strictEqual(a.run("resumeAnswerSavesStopped"), false);
});

// ---- item 4: per-field edits, so a read never repopulates a box the person has edited -------------------------------------

test("(#662 item 4) a read sent before an edit cannot refill a box the person edited: a cleared box stays cleared, an untouched box is restored", async () => {
  const server = makeServer();
  server.row = { answers: { q1: "first", q2: "second" }, version: "v9" };
  const a = makePage(server, [area("q1", ""), area("q2", "")]);
  a.hold = true;
  const restoring = a.run("restoreResumeAnswers(1)");
  await flush();
  const get = a.takeHeld("GET");
  a.typeIn("q1", "x");
  a.typeIn("q1", "");  // edited, then cleared
  a.hold = false;
  get.deliver();
  await restoring;
  await flush();
  assert.strictEqual(a.boxes[0].value, "", "the cleared box stays cleared");
  assert.strictEqual(a.boxes[1].value, "second", "the untouched box is restored");
  await a.fireTimer();
  await flush();
  const put = a.puts().pop();
  assert.strictEqual(put.body.answers.q1, "", "the next save does not carry the old text of the cleared box");
  assert.strictEqual(put.body.answers.q2, "second");
  assert.strictEqual(server.row.answers.q1, undefined, "the server does not hold the cleared text");
});

test("(#662 item 4) a read sent before an empty save cannot refill the cleared boxes, roll back the version, or restore the old window", async () => {
  const server = makeServer();
  server.row = { answers: { q1: "first", q2: "second" }, version: "v9" };
  server.versions = 9;
  const a = makePage(server, [area("q1", ""), area("q2", "")]);
  await a.run("restoreResumeAnswers(1)");
  await flush();
  assert.strictEqual(a.run("resumeAnswerVersion"), "v9", "the page holds the saved version");
  assert.strictEqual(a.boxes[0].value, "first");
  a.hold = true;
  const refreshing = a.run("restoreResumeAnswers(1)");  // a read sent now: it describes v9, "first", "second"
  await flush();
  const get = a.takeHeld("GET");
  a.typeIn("q1", "");  // the person clears both boxes
  a.typeIn("q2", "");
  const saving = a.fireTimer();
  await flush();
  const put = a.takeHeld("PUT");
  put.deliver();  // the empty save is answered first
  await saving;
  await flush();
  const versionAfterSave = a.run("resumeAnswerVersion");
  assert.notStrictEqual(versionAfterSave, "v9", "the save moved the version on");
  a.hold = false;
  get.deliver();  // the older read arrives last
  await refreshing;
  await flush();
  assert.strictEqual(a.boxes[0].value, "", "the cleared box stays cleared");
  assert.strictEqual(a.boxes[1].value, "", "the other box is not repopulated from the older read");
  assert.strictEqual(a.run("resumeAnswerVersion"), versionAfterSave, "the older read does not roll the version back");
  assert.strictEqual(server.row.answers.q1, undefined);
});

test("(#662 item 4) a read reply that arrives after a removal is not applied, so it cannot bring text back", async () => {
  const server = makeServer();
  server.row = { answers: { q1: "kept before the reload" }, version: "v9" };
  const a = makePage(server, [area("q1", "")]);
  a.hold = true;
  const restoring = a.run("restoreResumeAnswers(1)");
  await flush();
  const get = a.takeHeld("GET");
  a.hold = false;
  await a.clickDiscard();  // removes the copy before the read's reply arrives
  get.deliver();
  await restoring;
  await flush();
  assert.strictEqual(a.boxes[0].value, "", "the late read does not refill the box");
  assert.strictEqual(server.row, null);
});

test("(#662 items 1, 4) a refused save does not refill a box the person cleared before the page ever read the saved text", async () => {
  const server = makeServer();
  server.row = { answers: { q1: "first", q2: "second" }, version: "v9" };
  server.versions = 9;
  const a = makePage(server, [area("q1", ""), area("q2", "")]);
  a.typeIn("q1", "x");
  a.typeIn("q1", "");  // cleared, and the page has never read the saved text
  await a.fireTimer();
  await flush();
  assert.strictEqual(a.puts().length, 1, "one save was sent, without a version");
  assert.strictEqual(a.puts()[0].body.known_version, null);
  assert.strictEqual(a.boxes[0].value, "", "the cleared box stays cleared");
  assert.strictEqual(a.boxes[1].value, "second", "an untouched box shows the saved text");
  assert.match(a.note(), /not saved yet/);
  assert.strictEqual(server.row.answers.q1, "first", "nothing was written");
  assert.strictEqual(a.run("resumeAnswerVersion"), "v9", "the page adopts the saved version");
});
