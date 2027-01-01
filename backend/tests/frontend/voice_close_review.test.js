// Dictation correction (#36 P2 and the Data review gaps) for targeted-job and resume answers. Source checks on the real files, plus
// behavior of the REAL code run in a VM: voiceAnswer.js, the attachVoiceAnswer closure from resumeReview.js, the job speech registry
// and the job-close handler from jobMatch.js and login.js, and the job-card observer. Only the browser recognizer is MOCKED, and the
// DOM is a small stub. The gate is turned on only inside that sandbox; the committed source keeps PILOT_VOICE_INPUT_ENABLED = false.
// No microphone, no audio, no network, no language-pack install, no provider call.
// Run:  node --test backend/tests/frontend/voice_close_review.test.js
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const CAREER = path.join(ROOT, "frontend", "career");
const JS_DIR = path.join(CAREER, "js");
const read = (p) => fs.readFileSync(p, "utf8");
const VOICE = read(path.join(JS_DIR, "voiceAnswer.js"));
const RESUME = read(path.join(JS_DIR, "resumeReview.js"));
const JOB = read(path.join(JS_DIR, "jobMatch.js"));
const LOGIN = read(path.join(CAREER, "login.js"));
const HTML = read(path.join(CAREER, "login.html"));

const GATE_OFF = "var PILOT_VOICE_INPUT_ENABLED = false;";
const GATE_ON = "var PILOT_VOICE_INPUT_ENABLED = true;";

function fnBody(src, header) {
  const start = src.indexOf(header);
  assert.ok(start > 0, "found " + header);
  const end = src.indexOf("\n}\n", start);
  assert.ok(end > start, "found the end of " + header);
  return src.slice(start, end);
}

// The real snippets, cut out of the real files so that nothing is retyped.
const ATTACH_SRC = RESUME.slice(RESUME.indexOf("function attachVoiceAnswer("), RESUME.indexOf("function collectResumeAnswers("));
const REGISTRY_SRC = JOB.slice(JOB.indexOf("const jobVoiceCards = "), JOB.indexOf("function cancelJobVoiceInput(opts) { jobVoiceCards.cancelAll(opts); }") + "function cancelJobVoiceInput(opts) { jobVoiceCards.cancelAll(opts); }".length);
const OBSERVER_SRC = JOB.slice(JOB.indexOf("(function stopSpeechWhenJobCardHidden()"), JOB.indexOf("\n})();", JOB.indexOf("(function stopSpeechWhenJobCardHidden()")) + "\n})();".length);
const CLOSE_START = LOGIN.indexOf('document.getElementById("job-close-btn").addEventListener("click"');
const CLOSE_SRC = LOGIN.slice(CLOSE_START, LOGIN.indexOf("\n});", CLOSE_START) + "\n});".length);

// ---- source wiring ----------------------------------------------------------------------------------------------------

test("the committed speech gate is still an explicit false", () => {
  assert.strictEqual(VOICE.split(GATE_OFF).length - 1, 1, "exactly one explicit false gate");
  assert.strictEqual(VOICE.split(GATE_ON).length - 1, 0, "no true gate in the committed source");
});

test("login.js: the job close button stops listening before it hides the card", () => {
  assert.ok(CLOSE_SRC.includes("cancelJobVoiceInput({ quiet: true })"), "close cancels the job registry");
  assert.ok(CLOSE_SRC.indexOf("cancelJobVoiceInput") < CLOSE_SRC.indexOf(".hidden = true"), "cancel comes before the card is hidden");
});

test("jobMatch.js: the job card, or anything around it, being hidden cancels listening; only a hidden card cancels", () => {
  assert.match(OBSERVER_SRC, /observer\.observe\(n, \{ attributes: true, attributeFilter: \["hidden"\] \}\)/, "observes the card and its ancestors");
  assert.match(OBSERVER_SRC, /for \(let n = card; n && n\.nodeType === 1; n = n\.parentElement\)/, "walks up to the top");
  assert.match(OBSERVER_SRC, /if \(!window\.VoiceAnswer\.isShown\(card\)\) cancelJobVoiceInput\(\{ quiet: true \}\);/, "cancels only when hidden");
});

test("jobMatch.js and resumeReview.js: Continue is not sent while speech is listening or waiting; the guard comes before any cancel", () => {
  const job = fnBody(JOB, "async function submitJobAnswers(");
  assert.ok(job.indexOf("VoiceAnswer.isBusy()") >= 0 && job.indexOf("VoiceAnswer.isBusy()") < job.indexOf("cancelJobVoiceInput();"), "job guard first");
  assert.match(job, /getElementById\("job-questions-error"\)/, "shown in the job error region");
  assert.match(job, /textContent = window\.VoiceAnswer\.busyMessage\(\)/, "says what to do, for the state it is in");
  const resume = fnBody(RESUME, "async function submitResumeAnswers(");
  assert.ok(resume.indexOf("VoiceAnswer.isBusy()") >= 0 && resume.indexOf("VoiceAnswer.isBusy()") < resume.indexOf("cancelResumeVoiceInput();"), "resume guard first");
  assert.match(resume, /getElementById\("resume-questions-error"\)/, "shown in the resume error region");
});

test("resumeReview.js: a speech controller is told when its card is hidden or removed", () => {
  assert.match(fnBody(RESUME, "function attachVoiceAnswer("), /isShown: \(\) => VA\.isShown\(card\)/);
});

test("voiceAnswer.js: one session per page, a pending check claims it, in-page links and hash changes cancel it", () => {
  const starts = VOICE.split("claimOwner(ctl);").length - 1;
  assert.ok(starts >= 2, "start() and beginStart() both claim the page session");
  assert.match(VOICE, /document\.addEventListener\("click", function \(e\) \{[\s\S]*?closest\('a\[href\^="#"\]'\)\) cancelActive\(\);[\s\S]*?\}, true\);/, "capture click on in-page links");
  assert.match(VOICE, /window\.addEventListener\("hashchange", function \(\) \{ cancelActive\(\); \}\);/, "hash changes");
  assert.match(VOICE, /isBusy: isSpeechBusy,/, "exposed to the Continue guard");
});

test("login.html: each dashboard overview link is covered: an in-page jump by the click listener, a page link by pagehide", () => {
  const links = HTML.match(/class="dash-overview-link"[^>]*>/g) || [];
  assert.ok(links.length >= 6, "the six overview links are present");
  for (const link of links) {
    if (/href="#[a-z0-9-]+"/.test(link)) continue; // in-page: the capture click listener in voiceAnswer.js
    assert.match(link, /href="\.\.\/[a-z0-9-]+\.html"/, "a page link, which leaves the page: " + link);
  }
  assert.match(JOB, /window\.addEventListener\("pagehide", \(\) => cancelJobVoiceInput\(\)\);/, "job speech stops on pagehide");
  assert.match(RESUME, /window\.addEventListener\("pagehide", \(\) => cancelResumeVoiceInput\(\)\);/, "resume speech stops on pagehide");
});

// ---- behavior: real code in a VM, mocked recognizer only -------------------------------------------------------------

function el(extra) {
  const node = {
    nodeType: 1,
    hidden: false,
    isConnected: true,
    parentNode: null,
    parentElement: null,
    children: [],
    listeners: {},
    className: "",
    textContent: "",
    value: "",
    disabled: false,
    type: "",
    attrs: {},
    appendChild(child) { this.children.push(child); return child; },
    append(...items) { this.children.push(...items); },
    setAttribute(name, value) { this.attrs[name] = String(value); },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
  };
  return Object.assign(node, extra || {});
}

// Puts a child under a parent, setting both links the real DOM has.
function under(parent, child) {
  child.parentNode = parent;
  child.parentElement = parent;
  parent.children.push(child);
  return child;
}

// opts.gateOn (default true): the gate is on only inside this sandbox. opts.deferred: availability answers only when the test says so.
function sandbox(opts = {}) {
  const docListeners = [];
  const winListeners = {};
  const elements = {};
  const created = [];
  const log = { instances: [], installs: 0, available: [], deferred: !!opts.deferred, answer: opts.answer || "available", resolvers: [] };
  function FakeSR() {
    const rec = { lang: "", continuous: false, interimResults: false, processLocally: false, starts: 0, stops: 0, aborts: 0, onresult: null, onerror: null, onend: null };
    rec.start = function () { rec.starts += 1; log.instances.push(rec); };
    rec.stop = function () { rec.stops += 1; };
    rec.abort = function () { rec.aborts += 1; };
    return rec;
  }
  FakeSR.available = function (o) {
    log.available.push(o);
    if (!log.deferred) return Promise.resolve(log.answer);
    return new Promise((resolve) => log.resolvers.push(() => resolve(log.answer)));
  };
  FakeSR.install = function () { log.installs += 1; return Promise.resolve(true); };
  const win = {
    SpeechRecognition: FakeSR,
    setTimeout: () => 1, clearTimeout: () => {}, // timers the bounded waits need; no-op handles keep these tests event-driven
    addEventListener(type, fn) { (winListeners[type] = winListeners[type] || []).push(fn); },
  };
  const doc = {
    documentElement: { lang: "en-US" },
    addEventListener(type, fn, capture) { docListeners.push({ type, fn, capture: !!capture }); },
    getElementById(id) { return elements[id] || null; },
    createElement() { const node = el(); created.push(node); return node; },
  };
  const ctx = { window: win, document: doc, console, Promise, MutationObserver: opts.MutationObserver, setTimeout: () => 1, clearTimeout: () => {} };
  vm.createContext(ctx);
  const voice = opts.gateOn === false ? VOICE : VOICE.replace(GATE_OFF, GATE_ON);
  vm.runInContext(voice, ctx, { filename: "voiceAnswer.js" });
  return { ctx, win, doc, elements, created, docListeners, winListeners, log, SR: FakeSR, VA: win.VoiceAnswer };
}

// Runs the real attachVoiceAnswer (resumeReview.js) on a card. Returns the controls it created, in order: row, mic, cancel, status.
function attachCard(s, card, textarea, registry) {
  vm.runInContext("function resumeVoicePageOpen() { return true; }\n" + ATTACH_SRC + "\n;globalThis.__attach = attachVoiceAnswer;", s.ctx);
  const before = s.created.length;
  s.ctx.__attach(card, textarea, registry || s.VA.createVoiceRegistry());
  const made = s.created.slice(before);
  return { row: made[0], mic: made[1], cancel: made[2], status: made[3] };
}

function setupJobRegistry(s) {
  // A top-level const is not a property of the context, so the snippet also copies it out.
  vm.runInContext(REGISTRY_SRC + "\n;globalThis.__jobVoiceCards = jobVoiceCards;", s.ctx);
  return s.ctx.__jobVoiceCards;
}

function jobCardTree(s) {
  const main = el({ id: "main" });
  const jobCard = under(main, el({ id: "job-card" }));
  const closeBtn = el({ id: "job-close-btn" });
  s.elements["job-card"] = jobCard;
  s.elements["job-close-btn"] = closeBtn;
  return { main, jobCard, closeBtn };
}

function finalResult(text) {
  return { resultIndex: 0, results: [{ isFinal: true, 0: { transcript: text } }] };
}

async function clickMic(mic) { await mic.listeners.click[0](); }

test("with the gate off (the committed source), no speech control is added and the recognizer is never constructed", () => {
  const s = sandbox({ gateOn: false });
  const card = under(el(), el());
  const made = attachCard(s, card, { value: "" });
  assert.strictEqual(made.mic, undefined, "no mic control");
  assert.strictEqual(s.log.instances.length, 0);
  assert.strictEqual(s.log.available.length, 0, "availability is never asked");
});

test("closing the job card with its button stops a live session, and the recognizer's late results are dropped", async () => {
  const s = sandbox();
  const registry = setupJobRegistry(s);
  const { jobCard, closeBtn } = jobCardTree(s);
  const qCard = under(jobCard, el());
  const textarea = { value: "Typed start" };
  const made = attachCard(s, qCard, textarea, registry);
  vm.runInContext(CLOSE_SRC, s.ctx); // the real close handler from login.js registers on the close button
  await clickMic(made.mic);
  const rec = s.log.instances[0];
  assert.ok(rec, "listening started");
  assert.strictEqual(rec.processLocally, true, "on-device only");
  assert.strictEqual(s.VA.isBusy(), true);
  closeBtn.listeners.click[0]();
  assert.strictEqual(rec.aborts, 1, "the browser session is aborted at close");
  assert.strictEqual(jobCard.hidden, true, "the card is hidden");
  assert.strictEqual(s.VA.isBusy(), false, "nothing is listening after close");
  rec.onresult(finalResult("late words"));
  assert.strictEqual(textarea.value, "Typed start", "no late words reach the typed answer");
});

test("a pending availability check cannot start listening after the card is closed; reopening needs a new click", async () => {
  const s = sandbox({ deferred: true });
  const registry = setupJobRegistry(s);
  const { jobCard, closeBtn } = jobCardTree(s);
  const qCard = under(jobCard, el());
  const textarea = { value: "" };
  const made = attachCard(s, qCard, textarea, registry);
  vm.runInContext(CLOSE_SRC, s.ctx);
  const pending = made.mic.listeners.click[0]();
  assert.strictEqual(s.VA.isBusy(), true, "a pending check counts as busy");
  closeBtn.listeners.click[0]();
  assert.strictEqual(s.VA.isBusy(), false, "close ends the pending check");
  s.log.resolvers[0]();
  await pending;
  assert.strictEqual(s.log.instances.length, 0, "the delayed answer does not start listening on the closed card");
  jobCard.hidden = false; // reopened
  const again = made.mic.listeners.click[0]();
  s.log.resolvers[1]();
  await again;
  assert.strictEqual(s.log.instances.length, 1, "a fresh click after reopening starts one new session");
});

test("a card hidden by an ancestor cannot start, and a live session on it ends quietly when its next result arrives", async () => {
  const s = sandbox();
  const registry = setupJobRegistry(s);
  const { main, jobCard } = jobCardTree(s);
  const qCard = under(jobCard, el());
  const textarea = { value: "Typed" };
  const made = attachCard(s, qCard, textarea, registry);
  await clickMic(made.mic);
  const rec = s.log.instances[0];
  main.hidden = true; // an ancestor, hidden by some other control
  rec.onresult(finalResult("should not land"));
  assert.strictEqual(textarea.value, "Typed", "nothing is appended on a hidden card");
  assert.strictEqual(rec.aborts, 1, "the browser session is aborted");
  await clickMic(made.mic);
  assert.strictEqual(s.log.instances.length, 1, "no new session starts while the ancestor is hidden");
});

test("the job-card observer cancels listening only when the card is actually hidden, including through an ancestor", async () => {
  let observers = [];
  class FakeMO {
    constructor(cb) { this.cb = cb; this.targets = []; observers.push(this); }
    observe(target, options) { this.targets.push({ target, options }); }
  }
  const s = sandbox({ MutationObserver: FakeMO });
  const registry = setupJobRegistry(s);
  const { main, jobCard } = jobCardTree(s);
  vm.runInContext(OBSERVER_SRC, s.ctx);
  assert.strictEqual(observers.length, 1, "one observer");
  const watched = observers[0].targets.map((t) => t.target);
  assert.ok(watched.length === 2 && watched[0] === jobCard && watched[1] === main, "the card and its ancestors are watched");
  const qCard = under(jobCard, el());
  const textarea = { value: "" };
  const made = attachCard(s, qCard, textarea, registry);
  await clickMic(made.mic);
  const rec = s.log.instances[0];
  observers[0].cb(); // a change that leaves the card shown
  assert.strictEqual(rec.aborts, 0, "a shown card keeps listening");
  main.hidden = true; // an ancestor hidden
  observers[0].cb();
  assert.strictEqual(rec.aborts, 1, "an ancestor hidden cancels listening");
  assert.strictEqual(s.VA.isBusy(), false);
});

test("an in-page link (the dashboard overview jump or the skip link) stops listening; ordinary clicks and typed text do not", async () => {
  const s = sandbox();
  const registry = s.VA.createVoiceRegistry();
  const card = under(el(), el());
  const textarea = { value: "Typed" };
  const made = attachCard(s, card, textarea, registry);
  await clickMic(made.mic);
  const rec = s.log.instances[0];
  const clickListener = s.docListeners.find((l) => l.type === "click" && l.capture).fn;
  clickListener({ target: { closest: () => null } });
  assert.strictEqual(rec.aborts, 0, "an ordinary click leaves listening alone");
  clickListener({ target: { closest: (sel) => (sel === 'a[href^="#"]' ? {} : null) } });
  assert.strictEqual(rec.aborts, 1, "the in-page link ends listening");
  assert.strictEqual(s.VA.isBusy(), false);
  assert.strictEqual(textarea.value, "Typed", "typed text stays");
  await clickMic(made.mic);
  const hashChange = s.winListeners.hashchange[0];
  hashChange();
  assert.strictEqual(s.log.instances[1].aborts, 1, "back and forward (hashchange) also stop listening");
});

test("two answer boxes never listen at once: a second field's check or start ends the first", async () => {
  const s = sandbox();
  const registry = s.VA.createVoiceRegistry();
  const cardA = under(el(), el());
  const cardB = under(el(), el());
  const taA = { value: "" };
  const taB = { value: "" };
  const a = attachCard(s, cardA, taA, registry);
  const b = attachCard(s, cardB, taB, registry);
  await clickMic(a.mic);
  const recA = s.log.instances[0];
  await clickMic(b.mic);
  assert.strictEqual(recA.aborts, 1, "the first field stops when the second starts");
  assert.strictEqual(s.log.instances.length, 2, "the second field listens");
  assert.strictEqual(s.VA.isBusy(), true);
  recA.onresult(finalResult("from the first"));
  assert.strictEqual(taA.value, "", "the first field receives nothing after it stopped");
  s.log.instances[1].onresult(finalResult("from the second"));
  assert.strictEqual(taB.value, "from the second");
});

test("Stop keeps the captured words in an editable box, asks for a review and sends nothing", async () => {
  const s = sandbox();
  const registry = s.VA.createVoiceRegistry();
  const card = under(el(), el());
  const textarea = { value: "Typed start" };
  const made = attachCard(s, card, textarea, registry);
  await clickMic(made.mic);
  const rec = s.log.instances[0];
  rec.onresult(finalResult("I led the onboarding team."));
  assert.strictEqual(textarea.value, "Typed start I led the onboarding team.");
  await clickMic(made.mic); // the mic button reads Stop while listening
  assert.strictEqual(rec.stops, 1, "Stop asks the browser to finish");
  rec.onend();
  assert.strictEqual(made.status.textContent, s.VA.REVIEW_PROMPT, "the review prompt is shown");
  assert.strictEqual(made.mic.textContent, "Speak my answer", "the mic is ready again");
  assert.strictEqual(s.VA.isBusy(), false, "Continue is no longer blocked once stopped");
  assert.strictEqual(textarea.value, "Typed start I led the onboarding team.", "the text stays in the box for editing");
  assert.strictEqual(s.log.instances.length, 1, "nothing starts again on its own");
});

test("Cancel and a stop with no words give no review prompt, and typed text is kept", async () => {
  const s = sandbox();
  const registry = s.VA.createVoiceRegistry();
  const card = under(el(), el());
  const textarea = { value: "Typed" };
  const made = attachCard(s, card, textarea, registry);
  await clickMic(made.mic);
  made.cancel.listeners.click[0]();
  assert.strictEqual(made.status.textContent, "Listening was cancelled.");
  assert.strictEqual(textarea.value, "Typed", "typed text is kept after Cancel");
  await clickMic(made.mic);
  await clickMic(made.mic); // Stop with nothing heard
  s.log.instances[1].onend();
  assert.strictEqual(made.status.textContent, "", "no review prompt when nothing was captured");
  assert.strictEqual(textarea.value, "Typed");
});

test("an unsupported or downloadable on-device state never installs a pack, starts a session, or uses a remote recognizer", async () => {
  for (const answer of ["downloadable", "unavailable"]) {
    const s = sandbox({ answer });
    const registry = s.VA.createVoiceRegistry();
    const card = under(el(), el());
    const made = attachCard(s, card, { value: "" }, registry);
    await clickMic(made.mic);
    assert.strictEqual(s.log.instances.length, 0, answer + ": no session");
    assert.strictEqual(s.log.installs, 0, answer + ": no install");
    assert.ok(s.log.available.every((o) => o.processLocally === true), answer + ": only on-device checks");
    assert.strictEqual(made.mic.disabled, true, answer + ": the mic is disabled");
  }
});
