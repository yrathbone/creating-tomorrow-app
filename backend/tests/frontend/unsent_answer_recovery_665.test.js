// (#665) Unsent résumé-interview answers: an unsuccessful interview request must not reopen autosave while a removal is unresolved.
// The whole resumeReview.js runs in a bare VM with stand-in page elements, as in unsent_answer_window_661.test.js. The fake server follows
// the #664 contract for Remove and for the saved-copy read, and can fail the interview round. Synthetic data only. Not a browser test:
// it proves the page's state, its requests and its status text, not layout or announcements.
// Run:  node --test backend/tests/frontend/unsent_answer_recovery_665.test.js
// RESUME_REVIEW_JS may name another copy of resumeReview.js; the parent control runs these same cases against the parent's file.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PAGE = fs.readFileSync(process.env.RESUME_REVIEW_JS || path.join(__dirname, "..", "..", "..", "frontend", "career", "js", "resumeReview.js"), "utf8");
const URL_ = "/api/career/resume-answer-draft";
const DISCOVER = "/api/career/resume-discover";
const HOUR = 3600 * 1000;
const LIFETIME = 23 * HOUR; // answer_drafts.ANSWER_DRAFT_LIFETIME
const T0 = Date.parse("2026-12-27T12:00:00Z");

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

// A gate: a request waits at it until the test opens it.
function gate() {
  let open;
  const promise = new Promise((resolve) => { open = resolve; });
  return { promise, open };
}

// The saved copy and the endpoints. deleteMode: "removed" (confirmed), "refused" (403, nothing changes), "lost_before" (no reply, nothing
// changes), "lost_after" (removed, but no reply). getFails: the saved-copy read answers 500. discoverFails: the interview round answers 503.
function fakeServer() {
  const server = {
    row: null,
    log: [],
    deleteMode: "removed",
    deleteGate: null,
    getFails: false,
    getGate: null,
    discoverFails: false,
  };
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
  const view = () => ({ window_started_at: new Date(server.row.start).toISOString(), expires_at: new Date(server.row.start + LIFETIME).toISOString() });
  function handle(url, method, body) {
    server.log.push({ url, method, body });
    if (url === DISCOVER) return server.discoverFails ? reply(503, { detail: "provider unavailable" }) : reply(200, { stage: "questions", questions: [] });
    if (url !== URL_) throw new Error("unexpected URL " + url);
    if (method === "DELETE") {
      if (server.deleteMode === "refused") return reply(403, { detail: "not allowed" });
      if (server.deleteMode === "lost_before") throw new Error("reply lost");
      server.row = null;
      if (server.deleteMode === "lost_after") throw new Error("reply lost");
      return reply(200, { discarded: true });
    }
    if (method === "GET") {
      if (server.getFails) return reply(500, { detail: "failed" });
      return reply(200, server.row ? { round_number: 1, answers: { ...server.row.answers }, ...view() } : null);
    }
    const claimed = body.window_started_at ? Date.parse(body.window_started_at) : null;
    const kept = Object.fromEntries(Object.entries(body.answers).filter(([, t]) => t.trim()));
    if (!Object.keys(kept).length) {
      if (!server.row) return reply(200, { saved: false, window_started_at: null, expires_at: null });
      server.row.answers = {};
      return reply(200, { saved: false, ...view() });
    }
    if (!server.row) server.row = { start: claimed === null ? T0 : claimed, answers: {} };
    if (claimed === null) return reply(200, { saved: false, ...view() });
    server.row.answers = kept;
    return reply(200, { saved: true, ...view() });
  }
  server.fetch = async (url, opts) => {
    const method = (opts && opts.method) || "GET";
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    if (method === "DELETE" && server.deleteGate) await server.deleteGate.promise;
    if (method === "GET" && url === URL_ && server.getGate) await server.getGate.promise;
    return handle(url, method, body);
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

// One tab running the whole page. Its one answer box is q1.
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
  // Due timers run without being awaited: a save held behind a waiting read must not block the test.
  const runDueTimers = async () => {
    for (const t of timers.filter((x) => !x.cleared && !x.ran)) { t.ran = true; Promise.resolve(t.fn()).catch(() => {}); }
    await flush();
  };
  return {
    box,
    note: () => el("resume-answer-note").textContent,
    run: (code) => vm.runInContext(code, sandbox),
    async type(text) {
      box.value = text;
      el("resume-questions-list").listeners.input({ target: box });
      await runDueTimers();
    },
    async discard() { await el("resume-answer-discard-btn").listeners.click({}); await flush(); },
    startDiscard() { return el("resume-answer-discard-btn").listeners.click({}); },
    async submit() { await el("resume-questions-submit-btn").listeners.click({}); await flush(); },
    runDueTimers,
    flush,
  };
}

test("(#665) an unsuccessful interview request does not reopen saving while a refused removal is unresolved", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("synthetic discarded text");
  server.deleteMode = "refused";
  server.getFails = true;
  const mark = server.log.length;
  await p.discard();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), true, "the page has stopped saving after the refusal");
  server.discoverFails = true;
  await p.submit();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), true, "ending the unsuccessful request keeps saving paused");
  const before = server.puts().length;
  await p.type("synthetic new text");
  assert.strictEqual(server.puts().length, before, "no save is sent while the removal is unresolved");
  assert.ok(!server.log.slice(mark).some((r) => r.method === "PUT" && JSON.stringify(r.body).includes("synthetic discarded text")), "the discarded text is never sent again");
  assert.strictEqual(p.box.value, "synthetic new text", "newly typed text stays in its box");
  assert.match(p.note(), /has stopped saving/, "the status still says saving has stopped");
});

test("(#665) while the saved copy is still being read, a failed interview request keeps saving paused, and the read then decides", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("synthetic discarded text");
  server.deleteMode = "refused";
  server.getGate = gate();
  const removing = p.startDiscard();
  await p.flush();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), true, "paused while the read waits");
  server.discoverFails = true;
  await p.submit();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), true, "the unsuccessful request does not resume saving before the read decides");
  const before = server.puts().length;
  await p.type("synthetic new text");
  assert.strictEqual(server.puts().length, before, "no save is sent before the read decides");
  server.getGate.open();
  server.getGate = null;
  await removing;
  await p.flush();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), false, "the read found the server's copy, so saving resumes");
  await p.type("synthetic new text, after the read");
  assert.ok(server.puts().length > before, "a save is sent once the read has decided");
  assert.strictEqual(server.text(), "synthetic new text, after the read");
});

test("(#665) after the server reports no copy, a failed interview request leaves ordinary saving on", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("synthetic discarded text");
  server.deleteMode = "lost_after";
  await p.discard();
  assert.strictEqual(server.row, null, "the server removed its copy");
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), false, "the read found no copy, so saving resumed");
  server.discoverFails = true;
  await p.submit();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), false, "a failed request does not pause saving once the state is known");
  await p.type("synthetic new text");
  assert.strictEqual(server.text(), "synthetic new text", "new text is saved as new work, as before");
});

test("(#665) after the read finds the server's copy, a failed interview request leaves ordinary saving on", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("synthetic discarded text");
  server.deleteMode = "refused";
  await p.discard();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), false, "the read found the copy, so saving resumed");
  server.discoverFails = true;
  await p.submit();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), false, "a failed request does not pause saving once the state is known");
  const before = server.puts().length;
  await p.type("synthetic new text");
  assert.ok(server.puts().length > before, "saving continues, as before");
});

test("(#665) control: a failed interview request with no removal restarts saving, as before", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("synthetic answer one");
  server.discoverFails = true;
  await p.submit();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), false, "no removal is pending, so saving restarts");
  const before = server.puts().length;
  await p.type("synthetic answer two");
  assert.ok(server.puts().length > before, "a save is sent");
  assert.strictEqual(server.text(), "synthetic answer two");
});

test("(#665) control: after a confirmed removal, a failed interview request leaves new text saving", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("synthetic discarded text");
  await p.discard();
  assert.strictEqual(server.row, null, "the server removed its copy");
  server.discoverFails = true;
  await p.submit();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), false, "a confirmed removal leaves nothing pending");
  await p.type("synthetic new text");
  assert.strictEqual(server.text(), "synthetic new text", "new text is saved as new work");
});

test("(#665) a failed interview request while Remove is still in flight keeps saving paused until the removal settles", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("synthetic discarded text");
  server.deleteGate = gate();
  const removing = p.startDiscard();
  await p.flush();
  server.discoverFails = true;
  await p.submit();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), true, "the unsuccessful request does not resume saving while Remove is in flight");
  const before = server.puts().length;
  await p.type("synthetic new text");
  assert.strictEqual(server.puts().length, before, "no save is sent while Remove is in flight");
  server.deleteGate.open();
  server.deleteGate = null;
  await removing;
  await p.flush();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), false, "the confirmed removal settles the pause");
  await p.runDueTimers();
  assert.strictEqual(server.text(), "synthetic new text", "the text typed during Remove is saved as new work");
});

test("(#665) a refused removal settled by a confirmed one lets a failed interview request restart saving", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("synthetic discarded text");
  server.deleteMode = "refused";
  server.getFails = true;
  await p.discard();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), true, "paused after the unresolved removal");
  server.deleteMode = "removed";
  server.getFails = false;
  await p.discard();
  assert.strictEqual(server.row, null, "the second Remove removed the server's copy");
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), false, "the confirmed removal settles the pause");
  server.discoverFails = true;
  await p.submit();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), false, "a failed request restarts saving, as before");
  await p.type("synthetic new text");
  assert.strictEqual(server.text(), "synthetic new text");
});

test("(#665) Start over ends an unresolved removal, so the next interview's failed request does not inherit the pause", async () => {
  const server = fakeServer();
  const p = page(server);
  await p.type("synthetic discarded text");
  server.deleteMode = "refused";
  server.getFails = true;
  await p.discard();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), true, "paused after the unresolved removal");
  p.run("resetResumeFlow()");
  p.run('resumeStateToken = "tok-2"; currentResumeQuestions = [{ id: "q1", type: "detail", category: "c", question: "Q?" }];');
  server.getFails = false;
  server.discoverFails = true;
  await p.submit();
  assert.strictEqual(p.run("resumeAnswerSavesStopped"), false, "the reset ended the pause for the new interview");
  const before = server.puts().length;
  await p.type("synthetic answer after reset");
  assert.ok(server.puts().length > before, "a save is sent for the new interview");
});
