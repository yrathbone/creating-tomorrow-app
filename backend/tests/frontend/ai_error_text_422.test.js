// Assignment #422 (first of three): the member-facing AI error text is an allowlist, not a keyword filter. These tests run the
// real Elevate upload step and the real Prepare submit with a mocked fetch and a stub DOM, so the wiring is exercised, not
// just the helper. Synthetic inputs only; no network, no provider, no credentials.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (name) => fs.readFileSync(path.join(FRONTEND, name), "utf8");
const errors = require(path.join(FRONTEND, "member-errors.js"));
const GENERIC = "We couldn’t finish this step just now. Please try again in a few minutes.";

const UPSTREAM = "Upstream connection failed at internal.example.test";
const BUSY = "Our AI helper is busy right now. Please wait a minute and try again. Your work is still here.";
const PAUSED = "Our AI helper has used this month’s free-service budget, so this step is paused. Your work is still here and nothing was lost. You can still edit your profile and download the resumes you have already made. The AI steps will be back when the monthly allowance renews on 2026-12-31. Creating Tomorrow runs on a small budget so it can stay free.";
const RATE = "You’ve used the free tools a lot in a short time. Please wait a few minutes and try again.";
const UNSUPPORTED = "That file type isn’t supported yet. Please upload PNG, JPG, or WEBP screenshots.";
// Copied exactly from backend/upload_screen.py. The server sends these as HTTP 400 only (Assignment #464).
const REFUSED_WORD = "That Word file contains macros, embedded objects, or remote content, which we can’t accept. Save it again as a plain .docx, or paste the text instead.";
const REFUSED_PDF = "That PDF contains scripts, attachments, or interactive content, which we can’t accept. Save or print it again as a plain PDF, or paste the text instead.";
const MALFORMED = Symbol("malformed body");
const SYNTHETIC_JOB = "Synthetic role: coordinate volunteer schedules, track monthly reports and train new volunteers on safe procedures for the team.";

// ---- 1. The helper: an allowlist per status, everything else is the plain sentence ----

test("the upstream text from the report is replaced at every status, including 400 and 503", () => {
  for (const status of [400, 413, 429, 500, 502, 503]) assert.strictEqual(errors.messageFor(status, UPSTREAM), GENERIC, String(status));
});

test("a known sentence is shown only at the status it is written for", () => {
  assert.strictEqual(errors.messageFor(503, BUSY), BUSY);
  assert.strictEqual(errors.messageFor(503, PAUSED), PAUSED);
  assert.strictEqual(errors.messageFor(429, RATE), RATE);
  assert.strictEqual(errors.messageFor(400, UNSUPPORTED), UNSUPPORTED);
  assert.strictEqual(errors.messageFor(400, BUSY), GENERIC, "the busy sentence is not an input message");
  assert.strictEqual(errors.messageFor(502, BUSY), GENERIC, "a 502 is never the service's own busy answer");
  assert.strictEqual(errors.messageFor(500, UNSUPPORTED), GENERIC);
});

test("a known sentence with anything added or changed is not shown", () => {
  assert.strictEqual(errors.messageFor(400, UNSUPPORTED + " " + UPSTREAM), GENERIC);
  assert.strictEqual(errors.messageFor(400, "Unsupported file type: .exe (expected .docx, .pdf, or .txt) at /srv/app"), GENERIC);
  assert.strictEqual(errors.messageFor(503, BUSY.replace("busy", "overloaded")), GENERIC);
});

test("the sentences that carry a number are matched by their shape, and only that shape", () => {
  assert.strictEqual(errors.messageFor(400, "That PDF has too many pages to read (more than 150)."), "That PDF has too many pages to read (more than 150).");
  assert.strictEqual(
    errors.messageFor(400, "That job posting is too long (9000 characters, 8000 max) — please paste just the posting text."),
    "That job posting is too long (9000 characters, 8000 max) — please paste just the posting text.",
  );
  assert.strictEqual(errors.messageFor(400, "That PDF has too many pages to read (more than many)."), GENERIC);
});

test("empty, missing, structured and non-numeric status values get the plain sentence", () => {
  assert.strictEqual(errors.messageFor(400, undefined), GENERIC);
  assert.strictEqual(errors.messageFor(400, ""), GENERIC);
  assert.strictEqual(errors.messageFor(400, null), GENERIC);
  assert.strictEqual(errors.messageFor(400, [{ msg: "Field required" }]), GENERIC);
  assert.strictEqual(errors.messageFor(400, { message: UNSUPPORTED }), GENERIC);
  assert.strictEqual(errors.messageFor(undefined, UNSUPPORTED), GENERIC);
  assert.strictEqual(errors.messageFor("400", UNSUPPORTED), GENERIC);
});

test("textFor shows only a member-safe error; a network failure or a bug shows the plain sentence", () => {
  assert.strictEqual(errors.textFor(errors.memberError(400, UNSUPPORTED)), UNSUPPORTED);
  assert.strictEqual(errors.textFor(errors.memberError(400, UPSTREAM)), GENERIC);
  assert.strictEqual(errors.textFor(new TypeError("Failed to fetch")), GENERIC);
  assert.strictEqual(errors.textFor(new SyntaxError("Unexpected token < in JSON")), GENERIC);
  assert.strictEqual(errors.textFor(undefined), GENERIC);
});

// ---- 2. The real Elevate and Prepare scripts, with a stub DOM and a mocked fetch ----

function runPage(scripts) {
  const nodes = {};
  const handlers = {};
  const node = (id) => {
    if (!nodes[id]) {
      nodes[id] = {
        id, hidden: false, disabled: false, value: "", textContent: "", innerHTML: "", files: [], dataset: {}, style: {},
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        addEventListener(type, fn) { handlers[`${id}:${type}`] = fn; },
        querySelectorAll() { return []; }, querySelector() { return null; }, appendChild() {}, append() {}, remove() {},
        setAttribute() {}, removeAttribute() {}, getAttribute() { return null; }, focus() {}, click() {}, reset() {},
      };
    }
    return nodes[id];
  };
  const document = {
    getElementById: node, querySelector: () => null, querySelectorAll: () => [], createElement: () => node("created"),
    addEventListener() {}, body: node("body"), documentElement: node("html"),
  };
  let fetchImpl = async () => { throw new Error("fetch was not mocked"); };
  const sandbox = {
    document, console: { log() {}, warn() {}, error() {} },
    FormData: class { constructor() { this.parts = []; } append(k, v) { this.parts.push([k, v]); } },
    fetch: (url, opts) => fetchImpl(url, opts),
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    URL, JSON, Math, Date, Promise, Error, TypeError, SyntaxError,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const name of scripts) vm.runInContext(read(name), sandbox, { filename: name });
  return { nodes: new Proxy({}, { get: (_, id) => node(String(id)) }), handlers, setFetch: (fn) => { fetchImpl = fn; } };
}

function reply(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (body === MALFORMED) throw new SyntaxError("Unexpected token < in JSON at position 0");
      return body;
    },
  };
}

async function runPrepare(response) {
  const page = runPage(["loading.js", "member-errors.js", "prepare.js"]);
  page.nodes["job-description"].value = SYNTHETIC_JOB;
  page.setFetch(async () => (response instanceof Error ? Promise.reject(response) : response));
  await page.handlers["prepare-form:submit"]({ preventDefault() {} });
  return {
    text: page.nodes["prepare-error"].textContent,
    shown: page.nodes["prepare-error"].hidden === false,
    inputBack: page.nodes["step-input"].hidden === false,
    retryable: page.nodes["prepare-btn"].disabled === false,
  };
}

async function runElevate(response) {
  const page = runPage(["loading.js", "member-errors.js", "elevate.js"]);
  page.nodes["resume-file"].files = [{ name: "synthetic-resume.pdf", size: 1024 }];
  page.setFetch(async () => (response instanceof Error ? Promise.reject(response) : response));
  await page.handlers["upload-form:submit"]({ preventDefault() {} });
  return {
    text: page.nodes["upload-error"].textContent,
    shown: page.nodes["upload-error"].hidden === false,
    inputBack: page.nodes["upload-form"].hidden === false,
    retryable: page.nodes["upload-btn"].disabled === false,
  };
}

// [name, HTTP status, body, the text the member should see]
const CASES = [
  ["400 with the upstream text", 400, { detail: UPSTREAM }, GENERIC],
  ["503 with the upstream text", 503, { detail: UPSTREAM }, GENERIC],
  ["502 with the upstream text", 502, { detail: UPSTREAM }, GENERIC],
  ["500 with a traceback", 500, { detail: "Traceback (most recent call last): ValueError" }, GENERIC],
  ["400 with an empty detail", 400, { detail: "" }, GENERIC],
  ["400 with no detail", 400, {}, GENERIC],
  ["400 with a structured detail", 400, { detail: [{ msg: "Field required" }] }, GENERIC],
  ["400 with a malformed body", 400, MALFORMED, GENERIC],
  ["503 with a malformed body", 503, MALFORMED, GENERIC],
  ["502 with an empty body", 502, {}, GENERIC],
  ["200 with a malformed success body", 200, MALFORMED, GENERIC],
  ["503 busy, the service's own sentence", 503, { detail: BUSY }, BUSY],
  ["503 paused, with the resume date", 503, { detail: PAUSED }, PAUSED],
  ["429 rate limit, the server's sentence", 429, { detail: RATE }, RATE],
  ["400 unsupported file, actionable", 400, { detail: UNSUPPORTED }, UNSUPPORTED],
  ["413 file too large, actionable", 413, { detail: "File too large (5 MB max)." }, "File too large (5 MB max)."],
  ["400 Word refusal, the server's sentence", 400, { detail: REFUSED_WORD }, REFUSED_WORD],
  ["400 PDF refusal, the server's sentence", 400, { detail: REFUSED_PDF }, REFUSED_PDF],
  ["413 Word refusal is not shown", 413, { detail: REFUSED_WORD }, GENERIC],
  ["413 PDF refusal is not shown", 413, { detail: REFUSED_PDF }, GENERIC],
];

for (const [name, status, body, expected] of CASES) {
  test(`Prepare: ${name} shows the right text, keeps the form and allows a retry`, async () => {
    const r = await runPrepare(reply(status, body));
    assert.strictEqual(r.text, expected);
    assert.ok(r.shown && r.inputBack && r.retryable, "error shown, input back, button enabled");
  });
  test(`Elevate: ${name} shows the right text, keeps the form and allows a retry`, async () => {
    const r = await runElevate(reply(status, body));
    assert.strictEqual(r.text, expected);
    assert.ok(r.shown && r.inputBack && r.retryable, "error shown, form back, button enabled");
  });
}

test("Prepare and Elevate: a network failure shows the plain sentence, never the browser's own wording", async () => {
  const fail = new TypeError("NetworkError when attempting to fetch resource.");
  assert.strictEqual((await runPrepare(fail)).text, GENERIC);
  assert.strictEqual((await runElevate(fail)).text, GENERIC);
});

test("Prepare and Elevate: a known input sentence from the server reaches the member unchanged", async () => {
  assert.strictEqual((await runPrepare(reply(400, { detail: "Please paste the job description." }))).text, "Please paste the job description.");
  assert.strictEqual((await runElevate(reply(400, { detail: UNSUPPORTED }))).text, UNSUPPORTED);
});

// ---- 3. Both scripts send every failure through the helper, with no raw detail or browser text left ----

test("elevate.js and prepare.js throw memberError and show textFor, and keep no raw detail or fallback text", () => {
  for (const f of ["elevate.js", "prepare.js"]) {
    const src = read(f);
    assert.ok(!/throw new Error\(CTMemberError\.messageFor/.test(src), f + " throws through the helper directly");
    assert.ok(!/err\.message \|\|/.test(src), f + " shows raw err.message");
    assert.ok(/throw CTMemberError\.memberError\(res\.status, err\.detail\);/.test(src), f + " throws member-safe errors");
    assert.ok(/CTMemberError\.textFor\(err\)/.test(src), f + " shows member-safe text");
  }
});
