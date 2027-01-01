// (#661) Unsent resume-interview answers: no text is stored without a window, a lost reply cannot start a second window with old text,
// and after the time limit a failed round does not start autosave again. The whole resumeReview.js runs in a bare VM with stand-in page
// elements. The fake server follows career/answer_drafts.py on a controlled clock and can lose a reply after acting on the request.
// Synthetic data only. Not a browser test: it proves requests and stored state, not layout or announcements.
// Run:  node --test backend/tests/frontend/unsent_answer_window_661.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PAGE = fs.readFileSync(process.env.RESUME_REVIEW_JS || path.join(__dirname, "..", "..", "..", "frontend", "career", "js", "resumeReview.js"), "utf8");
const HOUR = 3600 * 1000;
const LIFETIME = 23 * HOUR; // answer_drafts.ANSWER_DRAFT_LIFETIME
const T0 = Date.parse("2026-12-27T12:00:00Z");
const URL_ = "/api/career/resume-answer-draft";

function fakeServer() {
  const server = { now: T0, row: null, log: [], loseReply: 0, failRound: false, hold: null };
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
  const view = () => ({ window_started_at: new Date(server.row.start).toISOString(), expires_at: new Date(server.row.start + LIFETIME).toISOString() });
  function handle(url, method, body) {
    server.log.push({ url, method, body });
    if (url === "/api/career/resume-discover") return server.failRound ? reply(503, { detail: "provider unavailable" }) : reply(200, { stage: "questions", questions: [] });
    assert.strictEqual(url, URL_);
    if (server.row && server.now >= server.row.start + LIFETIME) server.row = null;
    if (method === "DELETE") { server.row = null; return reply(200, { discarded: true }); }
    if (method === "GET") return reply(200, server.row ? { round_number: 1, answers: { ...server.row.answers }, ...view() } : null);
    const claimed = body.window_started_at ? Date.parse(body.window_started_at) : null;
    if (claimed !== null && server.now >= claimed + LIFETIME) return reply(410, { detail: "The time limit for keeping these unsent answers has passed." });
    const kept = Object.fromEntries(Object.entries(body.answers).filter(([, t]) => t.trim()));
    if (!Object.keys(kept).length) {
      if (!server.row) return reply(200, { saved: false, window_started_at: null, expires_at: null });
      server.row.answers = {};
      return reply(200, { saved: false, ...view() });
    }
    if (!server.row) server.row = { start: claimed === null ? server.now : claimed, answers: {} };
    if (claimed === null) return reply(200, { saved: false, ...view() });
    server.row.answers = kept;
    return reply(200, { saved: true, ...view() });
  }
  server.fetch = async (url, opts) => {
    const method = (opts && opts.method) || "GET";
    const res = handle(url, method, opts && opts.body ? JSON.parse(opts.body) : null);
    if (server.loseReply > 0) { server.loseReply -= 1; throw new Error("reply lost"); }
    if (server.hold) await server.hold;
    return res;
  };
  server.text = () => (server.row ? server.row.answers.q1 : undefined);
  server.puts = () => server.log.filter((r) => r.url === URL_ && r.method === "PUT");
  return server;
}

function makeEl(tag, id = "") {
  return {
    tagName: tag, id, className: "", hidden: false, disabled: false, value: "", textContent: "", checked: false,
    children: [], attrs: {}, dataset: {}, listeners: {}, style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute(n, v) { this.attrs[n] = String(v); },
    getAttribute(n) { return this.attrs[n] === undefined ? null : this.attrs[n]; },
    addEventListener(t, fn) { this.listeners[t] = fn; },
    appendChild(c) { this.children.push(c); return c; },
    replaceChildren() { this.children = []; },
    set innerHTML(v) { this.children = []; },
    get innerHTML() { return ""; },
    focus() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
}

function page(server) {
  const els = new Map();
  const el = (id) => { if (!els.has(id)) els.set(id, makeEl("div", id)); return els.get(id); };
  el("resume-answer-note").hidden = true;
  const box = Object.assign(makeEl("textarea"), { dataset: { qid: "q1" } });
  const timers = [];
  const sandbox = {
    document: {
      getElementById: el,
      createElement: (t) => makeEl(t),
      querySelector: () => null,
      querySelectorAll: (sel) => (sel.includes("textarea[data-qid]") ? [box] : []),
    },
    window: { addEventListener() {} },
    authedFetch: server.fetch,
    currentPageOwnerSub: () => "acct-synthetic-1",
    formatErrorDetail: (d, f) => (typeof d === "string" && d ? d : f),
    escapeHtml: (s) => String(s),
    startProcessingState: () => {},
    stopProcessingState: () => {},
    setTimeout: (fn) => { timers.push({ fn }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].cleared = true; },
    FormData: class {}, File: class {}, alert: () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(PAGE, sandbox);
  vm.runInContext('resumeStateToken = "tok-1"; currentResumeQuestions = [{ id: "q1", type: "detail", category: "c", question: "Q?" }];', sandbox);
  // collectResumeAnswers reads the rendered cards, which this stand-in page does not build.
  vm.runInContext('collectResumeAnswers = () => [{ id: "q1", category: "c", question: "Q?", answer: "a", type: "detail" }];', sandbox);
  const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  return {
    box,
    note: () => el("resume-answer-note").textContent,
    run: (code) => vm.runInContext(code, sandbox),
    pending: () => timers.filter((t) => !t.cleared && !t.ran).length,
    flush,
    // Types into the box, as the delegated input listener sees it, then lets the debounce fire.
    async type(text) {
      box.value = text;
      el("resume-questions-list").listeners.input({ target: box });
      const due = timers.filter((t) => !t.cleared && !t.ran).pop();
      if (due) { due.ran = true; await due.fn(); }
      await flush();
    },
    async discard() { await el("resume-answer-discard-btn").listeners.click({}); await flush(); },
    async submit() { await el("resume-questions-submit-btn").listeners.click({}); await flush(); },
  };
}

test("a first save opens a window before any text is stored, then stores the text under it", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("first draft");
  const puts = server.puts();
  assert.deepStrictEqual(puts.map((r) => r.body.window_started_at), [null, new Date(T0).toISOString()]);
  assert.strictEqual(server.text(), "first draft");
  assert.match(p.note(), /You can get them back until/);
  assert.ok(!/removed after|deleted/.test(p.note()), "no promise of deletion at a time: nothing schedules the cleanup yet");
});

test("a lost reply to the first request leaves no text stored, and the next keystroke stores it", async () => {
  const server = fakeServer();
  const p = page(server);
  server.loseReply = 1;
  await p.type("first draft");
  assert.strictEqual(server.text(), undefined, "a window may be open, but no text is stored");
  assert.match(p.note(), /could not be kept/);
  await p.type("first draft, more");
  assert.strictEqual(server.text(), "first draft, more");
});

test("a lost reply to the text request cannot lead to a second window: after the time limit the old window is refused", async () => {
  const server = fakeServer();
  const answer = server.fetch;
  let calls = 0;
  // Lose only the second reply: the one that confirms the stored text.
  server.fetch = async (url, opts) => { calls += 1; if (calls === 2) server.loseReply = 1; return answer(url, opts); };
  const p = page(server);
  await p.type("old text");
  assert.strictEqual(server.text(), "old text", "stored, but the page never heard so");
  server.now = T0 + 25 * HOUR;
  server.row = null; // the scheduled cleanup, with no member request
  await p.type("old text plus edit");
  assert.strictEqual(server.puts().at(-1).body.window_started_at, new Date(T0).toISOString(), "the page holds the window it opened");
  assert.strictEqual(server.row, null, "the old text is not stored again under a new window");
  assert.match(p.note(), /time limit/);
});

test("after the time limit, a failed round does not start autosave again with that text", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("old text");
  server.now = T0 + 24 * HOUR;
  await p.type("old text plus edit");
  assert.match(p.note(), /time limit/);
  const before = server.puts().length;
  server.failRound = true;
  await p.submit();
  assert.ok(server.log.some((r) => r.url === "/api/career/resume-discover"), "the round was sent and failed");
  await p.type("old text plus another edit");
  assert.strictEqual(server.puts().length, before, "no save is sent");
  assert.strictEqual(server.row, null);
});

test("control: a failed round inside the time limit starts autosave again", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("draft");
  server.failRound = true;
  await p.submit();
  await p.type("draft, after the failure");
  assert.strictEqual(server.text(), "draft, after the failure");
});

test("after the time limit, removing the answers lets new work be kept under a new window", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("old text");
  server.now = T0 + 30 * HOUR;
  await p.type("old text plus edit");
  await p.discard();
  assert.strictEqual(p.box.value, "", "the old text is gone from the page");
  await p.type("genuinely new answer");
  assert.strictEqual(server.text(), "genuinely new answer");
  assert.strictEqual(server.row.start, server.now);
});

test("emptying the box keeps the same window: typing again does not start a new one", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("first");
  server.now = T0 + 10 * HOUR;
  await p.type("");
  assert.strictEqual(server.text(), undefined, "the text is gone from the server");
  assert.strictEqual(p.note(), "", "no note claims kept text while nothing is kept");
  const sent = server.puts().length;
  await p.type("typed again");
  assert.strictEqual(server.puts().length, sent + 1, "one request: the page still holds its window");
  assert.strictEqual(server.row.start, T0);
  assert.match(p.note(), /You can get them back until/, "the note returns with the text");
});

test("a note saying the text was not kept is replaced once a later save succeeds", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("first");
  server.loseReply = 1;
  await p.type("first, more");
  assert.match(p.note(), /could not be kept/);
  await p.type("first, more again");
  assert.match(p.note(), /You can get them back until/);
});

test("if the server's end time moves earlier, the note gives the new time", async () => {
  const server = fakeServer();
  const p = page(server);
  server.now = T0 + 5 * HOUR;
  await p.type("first");
  const before = p.note();
  server.row.start = T0; // another tab's older window
  await p.type("first, more");
  assert.notStrictEqual(p.note(), before);
  assert.ok(p.note().includes(new Date(T0 + LIFETIME).toLocaleString()), p.note());
});

test("a removal made between opening the window and sending the text means the text is never sent", async () => {
  const server = fakeServer();
  const p = page(server);
  let release;
  server.hold = new Promise((r) => { release = r; }); // the reply that opens the window is slow
  p.box.value = "typed, then removed";
  const saving = p.run("saveResumeAnswers()");
  await p.flush();
  assert.strictEqual(server.puts().length, 1);
  const removing = p.discard();
  server.hold = null;
  release();
  await saving;
  await removing;
  await p.flush();
  assert.strictEqual(server.puts().length, 1, "the text is not sent under the window");
  assert.strictEqual(server.log.at(-1).method, "DELETE");
  assert.strictEqual(server.row, null);
});
