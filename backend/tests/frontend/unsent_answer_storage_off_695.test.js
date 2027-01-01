// (#695) Unsent résumé-interview answers while the server's storage switch is off (the default). The whole resumeReview.js runs in a bare VM
// with stand-in page elements, as in unsent_answer_recovery_665.test.js. The fake server answers as backend/career/answer_drafts.py does while
// the switch is off: a read gives {storage_enabled: false}, and a save is refused with 404 and code answer_storage_off, with nothing stored.
// Synthetic data only. Not a browser test: it proves the page's requests and its status text, not layout or announcements.
// Run:  node --test backend/tests/frontend/unsent_answer_storage_off_695.test.js
// RESUME_REVIEW_JS may name another copy of resumeReview.js.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PAGE = fs.readFileSync(process.env.RESUME_REVIEW_JS || path.join(__dirname, "..", "..", "..", "frontend", "career", "js", "resumeReview.js"), "utf8");
const URL_ = "/api/career/resume-answer-draft";
const OFF_TEXT = "Unsent answers won’t be kept for you to return to after you leave or reload this page. Send your answers, or copy them, before you leave.";
const NOT_KEPT_TEXT = "Your unsent answers could not be kept on our server just now. Send your answers, or copy them, before you leave this page.";

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

// read: "off" (storage_enabled: false), "on" (no saved copy), or "fails" (500). save: "off" (404 with the switch's code) or "on" (200, not stored).
function fakeServer({ read = "off", save = "off" } = {}) {
  const server = { log: [] };
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
  server.fetch = async (url, opts) => {
    const method = (opts && opts.method) || "GET";
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    server.log.push({ url, method, body });
    if (url !== URL_) throw new Error("unexpected URL " + url);
    if (method === "GET") {
      if (read === "fails") return reply(500, { detail: "failed" });
      return reply(200, read === "off" ? { storage_enabled: false } : null);
    }
    if (method === "PUT") {
      if (save === "off") return reply(404, { detail: "Unsent answers are not kept on this server, so nothing was saved.", code: "answer_storage_off" });
      return reply(200, { saved: false, window_started_at: null, expires_at: null, version: null });
    }
    if (method === "DELETE") return reply(200, { discarded: true, removed: false });
    throw new Error("unexpected method " + method);
  };
  server.count = (method) => server.log.filter((r) => r.method === method).length;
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
    FormData: class {},
    File: class {},
    alert: () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(PAGE, sandbox);
  vm.runInContext('resumeStateToken = "tok-1"; currentResumeQuestions = [{ id: "q1", type: "detail", category: "c", question: "Q?" }];', sandbox);
  // Due timers run without being awaited, so a save held behind a waiting request cannot block the test.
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
    runDueTimers,
    flush,
  };
}

test("storage off on load: typing sends no unsent text, and the page says once that nothing will come back", async () => {
  const server = fakeServer({ read: "off" });
  const p = page(server);
  p.run("restoreResumeAnswers(1).catch(() => {})");
  await p.flush();
  assert.strictEqual(server.count("GET"), 1, "the page reads the saved copy once, on load");
  await p.type("A first draft of my answer (synthetic).");
  await p.type("A first draft of my answer (synthetic), revised.");
  assert.strictEqual(server.count("PUT"), 0, "no unsent text is sent while storage is off");
  assert.strictEqual(p.note(), OFF_TEXT);
  assert.strictEqual(p.box.value, "A first draft of my answer (synthetic), revised.", "the person's own typing stays in the box");
});

test("an empty box while storage is off shows no note and sends nothing", async () => {
  const server = fakeServer({ read: "off" });
  const p = page(server);
  p.run("restoreResumeAnswers(1).catch(() => {})");
  await p.flush();
  await p.type("");
  assert.strictEqual(server.count("PUT"), 0);
  assert.strictEqual(p.note(), "", "nothing typed, so nothing is noted");
});

test("a save refused by the switch stops the page's saves, shows the accurate note, and is not repeated", async () => {
  const server = fakeServer({ read: "fails", save: "off" }); // the read fails, so the page does not learn the switch on load
  const p = page(server);
  await p.type("Typed before the page knows (synthetic).");
  assert.strictEqual(server.count("PUT"), 1, "the first save reaches the server and is refused");
  assert.strictEqual(p.note(), OFF_TEXT);
  await p.type("Typed again (synthetic).");
  await p.type("And again (synthetic).");
  assert.strictEqual(server.count("PUT"), 1, "no further save is sent after the refusal");
  assert.strictEqual(p.note(), OFF_TEXT);
  assert.notStrictEqual(p.note(), NOT_KEPT_TEXT, "the accurate note replaces the could-not-be-kept note");
});

test("the setting holds across a new batch: a reset does not start saving again", async () => {
  const server = fakeServer({ read: "off" });
  const p = page(server);
  p.run("restoreResumeAnswers(1).catch(() => {})");
  await p.flush();
  p.run("resetResumeAnswerKeeping()");
  await p.type("After a reset (synthetic).");
  assert.strictEqual(server.count("PUT"), 0);
  assert.strictEqual(p.note(), OFF_TEXT);
});

test("a reload restores nothing while storage is off, and the typed text is not taken from the server", async () => {
  const server = fakeServer({ read: "off" });
  const p = page(server);
  p.run("restoreResumeAnswers(1).catch(() => {})");
  await p.flush();
  assert.strictEqual(p.box.value, "", "no saved text is put back into the box");
  assert.ok(!/kept your unsent answers from before/.test(p.note()), "the page does not claim that answers were kept");
});

test("Remove still reaches the server while storage is off, and nothing is sent afterwards", async () => {
  const server = fakeServer({ read: "off" });
  const p = page(server);
  p.run("restoreResumeAnswers(1).catch(() => {})");
  await p.flush();
  await p.type("Text to remove (synthetic).");
  await p.discard();
  assert.strictEqual(server.count("DELETE"), 1, "the removal reaches the server");
  assert.strictEqual(server.count("PUT"), 0, "nothing is saved after the removal");
});

test("with storage on, a typed answer is still sent: the normal path is unchanged", async () => {
  const server = fakeServer({ read: "on", save: "on" });
  const p = page(server);
  p.run("restoreResumeAnswers(1).catch(() => {})");
  await p.flush();
  await p.type("Typed with storage on (synthetic).");
  assert.strictEqual(server.count("PUT"), 1, "the save is sent as before");
  assert.notStrictEqual(p.note(), OFF_TEXT, "the switch-off note is not shown when storage is on");
});
