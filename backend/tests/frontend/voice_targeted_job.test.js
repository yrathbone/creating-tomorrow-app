// Targeted-job speech wiring (#604, Section B). Source checks on jobMatch.js, plus behavior of the shared attachVoiceAnswer
// (resumeReview.js) run in a VM with a DOM stub and a MOCKED recognition API. The gate is turned on only inside that sandbox;
// the committed source keeps PILOT_VOICE_INPUT_ENABLED = false. No microphone, no audio, no pack install, no network.
// Run:  node --test backend/tests/frontend/voice_targeted_job.test.js
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const JS_DIR = path.join(ROOT, "frontend", "career", "js");
const read = (name) => fs.readFileSync(path.join(JS_DIR, name), "utf8");
const VOICE = read("voiceAnswer.js");
const RESUME = read("resumeReview.js");
const JOB = read("jobMatch.js");
const SKILL = read("skillScan.js");

const GATE_OFF = "var PILOT_VOICE_INPUT_ENABLED = false;";
const GATE_ON = "var PILOT_VOICE_INPUT_ENABLED = true;";

// ---- source wiring ----------------------------------------------------------------------------------------------------

function fnBody(src, header) {
  const start = src.indexOf(header);
  assert.ok(start > 0, "found " + header);
  const end = src.indexOf("\n}\n", start);
  assert.ok(end > start, "found the end of " + header);
  return src.slice(start, end);
}

test("the committed speech gate is still an explicit false", () => {
  assert.strictEqual(VOICE.split(GATE_OFF).length - 1, 1, "exactly one explicit false gate in voiceAnswer.js");
  assert.strictEqual(VOICE.split(GATE_ON).length - 1, 0, "no true gate in the committed source");
});

test("jobMatch.js: targeted-job answer cards get the shared speech control only on detail questions, in their own registry", () => {
  assert.match(JOB, /const jobVoiceCards = \(typeof window !== "undefined" && window\.VoiceAnswer\)/);
  assert.match(JOB, /window\.VoiceAnswer\.createVoiceRegistry\(\)/);
  const render = fnBody(JOB, "function renderJobQuestionsBatch(");
  const detail = render.indexOf('if (q.type === "detail") {');
  const attach = render.indexOf("attachVoiceAnswer(card, textarea, jobVoiceCards)");
  const elseAt = render.indexOf("} else {", detail);
  assert.ok(detail > 0 && attach > detail && attach < elseAt, "attached inside the detail branch only");
  assert.ok(
    render.indexOf("jobVoiceCards.disposeAll()") < render.indexOf('container.innerHTML = "";'),
    "the previous batch's controllers are forgotten before its cards are removed",
  );
});

test("jobMatch.js: listening stops when the question panel is hidden, the target is retired, answers are sent, the page locks, or the page is left", () => {
  assert.match(fnBody(JOB, "function hideAllJobStates("), /cancelJobVoiceInput\(\);/, "hiding the job states");
  assert.match(fnBody(JOB, "function retireJobTarget("), /cancelJobVoiceInput\(\);/, "the job target changes");
  assert.match(fnBody(JOB, "async function submitJobAnswers("), /cancelJobVoiceInput\(\);/, "answers are sent");
  assert.match(JOB, /window\.addEventListener\("ct:page-locked", \(\) => cancelJobVoiceInput\(\{ quiet: true \}\)\);/, "account lock is quiet");
  assert.match(JOB, /window\.addEventListener\("pagehide", \(\) => cancelJobVoiceInput\(\)\);/, "leaving the page");
});

test("jobMatch.js and skillScan.js add no speech API, no pack install, no recording and no remote recognizer", () => {
  for (const [name, src] of [["jobMatch.js", JOB], ["skillScan.js", SKILL]]) {
    assert.doesNotMatch(src, /SpeechRecognition|webkitSpeech|processLocally|installPack|MediaRecorder|getUserMedia/, name);
  }
});

// ---- behavior of attachVoiceAnswer (copied out of resumeReview.js, run in a VM) ------------------------------------------

const ATTACH_SOURCE = RESUME.slice(RESUME.indexOf("function attachVoiceAnswer("), RESUME.indexOf("function collectResumeAnswers("));

function makeEl(tag) {
  return {
    tagName: tag,
    className: "",
    textContent: "",
    hidden: false,
    disabled: false,
    type: "",
    rows: 0,
    value: "",
    dataset: {},
    attrs: {},
    children: [],
    listeners: {},
    appendChild(child) { this.children.push(child); return child; },
    append(...items) { this.children.push(...items); },
    setAttribute(name, value) { this.attrs[name] = String(value); },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
  };
}

// answer: the availability the browser reports. deferred: availability resolves only when the test says so.
function harness({ gateOn = true, answer = "available", pageOpen = true, deferred = false } = {}) {
  const sr = { instances: [], installs: 0, availableCalls: [], answer, deferred, resolvers: [], speechReads: 0 };
  function FakeSR() {
    const self = this;
    self.processLocally = false;
    self.started = 0;
    self.aborts = 0;
    self.stops = 0;
    self.start = function () { self.started += 1; sr.instances.push(self); };
    self.stop = function () { self.stops += 1; };
    self.abort = function () { self.aborts += 1; };
  }
  FakeSR.available = (opts) => {
    sr.availableCalls.push(opts);
    if (!sr.deferred) return Promise.resolve(sr.answer);
    return new Promise((resolve) => sr.resolvers.push(() => resolve(sr.answer)));
  };
  FakeSR.install = () => { sr.installs += 1; return Promise.resolve(true); };

  const sandbox = { setTimeout: () => 1, clearTimeout: () => {} };
  sandbox.window = sandbox;
  sandbox.document = { documentElement: { lang: "en-US" }, createElement: (tag) => makeEl(tag) };
  sandbox.resumeVoicePageOpen = () => pageOpen;
  Object.defineProperty(sandbox, "SpeechRecognition", {
    get() { sr.speechReads += 1; return FakeSR; },
    enumerable: true,
  });
  vm.createContext(sandbox);
  vm.runInContext(gateOn ? VOICE.replace(GATE_OFF, GATE_ON) : VOICE, sandbox);
  vm.runInContext(ATTACH_SOURCE, sandbox);
  const registry = vm.runInContext("VoiceAnswer.createVoiceRegistry()", sandbox);

  const card = makeEl("div");
  const textarea = makeEl("textarea");
  textarea.value = "typed first";
  sandbox.__card = card;
  sandbox.__textarea = textarea;
  sandbox.__registry = registry;
  vm.runInContext("attachVoiceAnswer(__card, __textarea, __registry);", sandbox);

  const row = card.children.find((c) => c.className === "voice-row") || null;
  const mic = row ? row.children[0] : null;
  const cancel = row ? row.children[1] : null;
  const status = row ? row.children[2] : null;
  const press = async (el) => { for (const fn of el.listeners.click || []) await fn(); };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  return { sr, sandbox, registry, card, textarea, row, mic, cancel, status, press, flush };
}

test("gate off (committed): no speech control is built and the speech API is never read", async () => {
  const h = harness({ gateOn: false });
  assert.strictEqual(h.row, null, "no voice row");
  assert.strictEqual(h.card.children.length, 0, "the card is unchanged");
  assert.strictEqual(h.sr.speechReads, 0, "the speech API is not read");
  assert.strictEqual(h.textarea.value, "typed first", "the typed answer is untouched");
});

test("gate on, on-device capability ready: the mic starts with processLocally true and never installs a pack", async () => {
  const h = harness({ answer: "available" });
  assert.ok(h.row, "voice row added");
  await h.press(h.mic);
  assert.deepStrictEqual(h.sr.availableCalls.map((o) => o.processLocally), [true], "availability asked for on-device only");
  assert.deepStrictEqual([...h.sr.availableCalls[0].langs], ["en-US"], "langs copied out of the VM realm before comparing");
  assert.strictEqual(h.sr.instances.length, 1, "one recognition session");
  assert.strictEqual(h.sr.instances[0].processLocally, true, "the session is on-device only");
  assert.strictEqual(h.sr.installs, 0, "no language pack is installed");
});

test("the transcript goes into the typed box only; nothing is submitted by the control", async () => {
  const h = harness({ answer: "available" });
  await h.press(h.mic);
  const inst = h.sr.instances[0];
  inst.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: " I led the weekly report " } }] });
  assert.strictEqual(h.textarea.value, "typed first I led the weekly report", "appended to the typed text");
  assert.strictEqual(h.sr.instances.length, 1, "no second session");
});

test("gate on, downloadable (#652): the first click offers the pack. No install, no session, and the typed answer is kept", async () => {
  const h = harness({ answer: "downloadable" });
  await h.press(h.mic);
  assert.strictEqual(h.sr.installs, 0, "no install call until the member presses Download speech pack");
  assert.strictEqual(h.sr.instances.length, 0, "no recognition session");
  assert.strictEqual(h.mic.disabled, true, "the mic is turned off until the pack is ready");
  assert.match(h.status.textContent, /Nothing downloads unless you press Download speech pack\./);
  assert.match(h.status.textContent, /You can type your answer instead\./);
  assert.strictEqual(h.textarea.value, "typed first", "the typed answer is untouched");
});

test("gate on, downloading (#652): the browser is already downloading. A typed fallback only: no install, no session, typed answer kept", async () => {
  const h = harness({ answer: "downloading" });
  await h.press(h.mic);
  assert.strictEqual(h.sr.installs, 0, "no install call");
  assert.strictEqual(h.sr.instances.length, 0, "no recognition session");
  assert.strictEqual(h.mic.disabled, true, "the mic is turned off for this card");
  assert.match(h.status.textContent, /is still downloading on this device\. You can type your answer instead\./);
  assert.strictEqual(h.textarea.value, "typed first", "the typed answer is untouched");
});

test("gate on, not available on this device: the mic is turned off and the typed answer remains", async () => {
  const h = harness({ answer: "unavailable" });
  await h.press(h.mic);
  assert.strictEqual(h.sr.instances.length, 0);
  assert.strictEqual(h.sr.installs, 0);
  assert.strictEqual(h.mic.disabled, true);
  assert.match(h.status.textContent, /is not available here/);
});

test("a locked page: a click checks nothing and starts nothing", async () => {
  const h = harness({ answer: "available", pageOpen: false });
  await h.press(h.mic);
  assert.strictEqual(h.sr.availableCalls.length, 0, "no availability query on a locked page");
  assert.strictEqual(h.sr.instances.length, 0);
});

test("an availability answer that arrives after the card's listening was cancelled does not start listening", async () => {
  const h = harness({ answer: "available", deferred: true });
  const pending = h.press(h.mic);
  h.registry.cancelAll(); // the question batch was cancelled, submitted or replaced while the check ran
  h.sr.resolvers.forEach((resolve) => resolve());
  await pending;
  assert.strictEqual(h.sr.instances.length, 0, "a stale answer starts nothing");
});

test("a cancel while listening stops the session at once and says so", async () => {
  const h = harness({ answer: "available" });
  await h.press(h.mic);
  const inst = h.sr.instances[0];
  h.registry.cancelAll();
  assert.strictEqual(inst.aborts, 1, "the browser session is aborted");
  assert.strictEqual(h.status.textContent, "Listening was cancelled.");
});

test("the speech status region is one polite live region on the card", async () => {
  const h = harness({ answer: "available" });
  assert.strictEqual(h.status.attrs.role, "status");
  assert.strictEqual(h.status.attrs["aria-live"], "polite");
});
