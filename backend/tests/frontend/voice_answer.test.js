// Speak-your-answer (resume interview): on-device only, explicit start/stop/cancel, typed answer always available.
// Runs the real frontend/career/js/voiceAnswer.js in a bare VM with a MOCKED recognition API. No microphone, no audio, no network.
// Run:  node --test backend/tests/frontend/voice_answer.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..", "..");
const SOURCE_PATH = path.join(ROOT, "frontend", "career", "js", "voiceAnswer.js");
const source = fs.readFileSync(SOURCE_PATH, "utf8");

function load() {
  const sandbox = { setTimeout: () => 1, clearTimeout: () => {} };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return sandbox.VoiceAnswer;
}

// A fake SpeechRecognition constructor. opts.keepLocal=false models a browser that ignores processLocally.
function fakeSR(opts = {}) {
  const log = { instances: [], starts: 0, stops: 0, aborts: 0, available: [], installs: [] };
  class FakeSR {
    constructor() {
      log.instances.push(this);
      this.lang = "";
      if (opts.keepLocal === false) {
        Object.defineProperty(this, "processLocally", { get: () => false, set: () => {} });
      } else {
        this.processLocally = false;
      }
    }
    start() { log.starts += 1; }
    stop() { log.stops += 1; }
    abort() { log.aborts += 1; }
  }
  FakeSR.available = async (o) => { log.available.push(o); return opts.status === undefined ? "available" : opts.status; };
  FakeSR.install = async (o) => { log.installs.push(o); return opts.installOk === undefined ? true : opts.installOk; };
  FakeSR.log = log;
  return FakeSR;
}

// Code only: full-line comments are removed so the rules are checked against what runs, not against prose.
const codeOnly = source.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
// Objects made inside the VM have another prototype, so compare them as plain JSON.
const plain = (v) => JSON.parse(JSON.stringify(v));

test("the API is used only when unprefixed and complete (available and install present)", () => {
  const VA = load();
  assert.strictEqual(VA.getRecognitionCtor({}), null);
  assert.strictEqual(VA.getRecognitionCtor({ webkitSpeechRecognition: function () {} }), null, "prefixed-only is not used");
  const bare = function () {};
  assert.strictEqual(VA.getRecognitionCtor({ SpeechRecognition: bare }), null, "no available/install means no mic");
  const full = fakeSR();
  assert.strictEqual(VA.getRecognitionCtor({ SpeechRecognition: full }), full);
});

test("availability asks for on-device only (processLocally true) and passes status through", async () => {
  const VA = load();
  const SR = fakeSR({ status: "downloadable" });
  assert.strictEqual(await VA.checkOnDevice(SR, "en-US"), "downloadable");
  assert.deepStrictEqual(plain(SR.log.available[0]), { langs: ["en-US"], processLocally: true });
  assert.strictEqual(await VA.checkOnDevice(null, "en-US"), "unsupported");
  const broken = fakeSR();
  broken.available = () => Promise.reject(new Error("blocked"));
  assert.strictEqual(await VA.checkOnDevice(broken, "en-US"), "error");
});

test("installing a language pack is passed through and a refusal is reported as false", async () => {
  const VA = load();
  const SR = fakeSR({ installOk: true });
  assert.strictEqual(await VA.installPack(SR, "en-US"), true);
  assert.deepStrictEqual(plain(SR.log.installs[0]), { langs: ["en-US"], processLocally: true });
  const refused = fakeSR();
  refused.install = () => Promise.reject(new Error("NotAllowedError"));
  assert.strictEqual(await VA.installPack(refused, "en-US"), false);
});

test("nothing starts when the controller is created; only start() starts it", () => {
  const VA = load();
  const SR = fakeSR();
  VA.createVoiceInput({ SR, onState() {}, onFinal() {} });
  assert.strictEqual(SR.log.instances.length, 0);
  assert.strictEqual(SR.log.starts, 0);
});

test("start() sets processLocally true before starting, and starts exactly once", () => {
  const VA = load();
  const SR = fakeSR();
  const states = [];
  const c = VA.createVoiceInput({ SR, lang: "en-US", onState: (s) => states.push(s) });
  assert.strictEqual(c.start(), true);
  assert.strictEqual(SR.log.starts, 1);
  assert.strictEqual(SR.log.instances[0].processLocally, true);
  assert.strictEqual(SR.log.instances[0].lang, "en-US");
  assert.strictEqual(c.start(), false, "a second start while listening does nothing");
  assert.strictEqual(SR.log.starts, 1);
  assert.ok(states.includes("listening"));
});

test("no remote fallback: a browser that will not keep on-device mode is refused and never started", () => {
  const VA = load();
  const SR = fakeSR({ keepLocal: false });
  const states = [];
  const c = VA.createVoiceInput({ SR, onState: (s, m) => states.push([s, m]) });
  assert.strictEqual(c.start(), false);
  assert.strictEqual(SR.log.starts, 0, "rec.start() must never run without confirmed on-device mode");
  assert.match(states[states.length - 1][1], /not confirmed to run on this device/);
});

test("no API means no start and a typed-answer message", () => {
  const VA = load();
  const states = [];
  const c = VA.createVoiceInput({ SR: null, onState: (s, m) => states.push([s, m]) });
  assert.strictEqual(c.start(), false);
  assert.match(states[0][1], /You can type your answer instead/);
});

test("stop() ends listening and keeps the final text that was already heard", () => {
  const VA = load();
  const SR = fakeSR();
  const heard = [];
  const c = VA.createVoiceInput({ SR, onFinal: (t) => heard.push(t) });
  c.start();
  const rec = SR.log.instances[0];
  rec.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: "I led a team" }], { isFinal: true })] });
  c.stop();
  assert.strictEqual(SR.log.stops, 1);
  assert.deepStrictEqual(heard, ["I led a team"]);
});

test("interim text is shown as a status, never appended", () => {
  const VA = load();
  const SR = fakeSR();
  const heard = [];
  const states = [];
  const c = VA.createVoiceInput({ SR, onFinal: (t) => heard.push(t), onState: (s, m) => states.push([s, m]) });
  c.start();
  SR.log.instances[0].onresult({ resultIndex: 0, results: [Object.assign([{ transcript: "I led" }], { isFinal: false })] });
  assert.deepStrictEqual(heard, []);
  assert.ok(states.some(([s, m]) => s === "listening" && /Hearing: I led/.test(m)));
});

test("cancel() aborts, and results that arrive afterwards are dropped", () => {
  const VA = load();
  const SR = fakeSR();
  const heard = [];
  const c = VA.createVoiceInput({ SR, onFinal: (t) => heard.push(t) });
  c.start();
  const rec = SR.log.instances[0];
  c.cancel();
  assert.strictEqual(SR.log.aborts, 1);
  rec.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: "late words" }], { isFinal: true })] });
  assert.deepStrictEqual(heard, []);
  assert.strictEqual(c.isListening(), false);
});

test("errors give a plain message, and the controller does not restart by itself", () => {
  const VA = load();
  const SR = fakeSR();
  const states = [];
  const c = VA.createVoiceInput({ SR, onState: (s, m) => states.push([s, m]) });
  c.start();
  SR.log.instances[0].onerror({ error: "not-allowed" });
  assert.match(states[states.length - 1][1], /Microphone access was blocked/);
  assert.strictEqual(SR.log.starts, 1, "no automatic retry");
  assert.strictEqual(c.isListening(), false);
  c.start();
  SR.log.instances[1].onerror({ error: "language-not-supported" });
  assert.match(states[states.length - 1][1], /not available on this device/);
  assert.strictEqual(SR.log.starts, 2, "a new start only from a new click");
});

test("every error code has a typed-answer path in its message (except aborted)", () => {
  const VA = load();
  for (const code of ["not-allowed", "service-not-allowed", "no-speech", "audio-capture", "language-not-supported", "language-unavailable", "network", "other"]) {
    assert.match(VA.errorMessage(code), /type|typed|Try again/i, code);
  }
});

test("onend returns to idle without starting again", () => {
  const VA = load();
  const SR = fakeSR();
  const states = [];
  const c = VA.createVoiceInput({ SR, onState: (s) => states.push(s) });
  c.start();
  SR.log.instances[0].onend();
  assert.strictEqual(states[states.length - 1], "idle");
  assert.strictEqual(SR.log.starts, 1);
});

test("transcript is appended to the typed text; typed text is never removed", () => {
  const VA = load();
  assert.strictEqual(VA.appendTranscript("", "Hello there"), "Hello there");
  assert.strictEqual(VA.appendTranscript("I managed a store.  ", "We grew sales."), "I managed a store. We grew sales.");
  assert.strictEqual(VA.appendTranscript("Typed first", "   "), "Typed first");
  assert.strictEqual(VA.appendTranscript(null, "Spoken"), "Spoken");
});

test("the module makes no network request, records no audio and stores nothing", () => {
  for (const banned of ["fetch(", "XMLHttpRequest", "sendBeacon", "MediaRecorder", "getUserMedia", "new Blob", "localStorage", "sessionStorage", "indexedDB", "FormData", "WebSocket"]) {
    assert.ok(!codeOnly.includes(banned), "voiceAnswer.js code must not contain " + banned);
  }
});

test("the browser-default (remote) setting is never requested: processLocally is only ever set to true", () => {
  const sets = codeOnly.match(/processLocally\s*=\s*[^;]+/g) || [];
  assert.deepStrictEqual(sets, ["processLocally = true"]);
  assert.ok(!/processLocally:\s*false/.test(codeOnly), "no availability check with processLocally false");
});

test("no unverified size claim: the language-pack text never states a download size", () => {
  const rr = fs.readFileSync(path.join(ROOT, "frontend", "career", "js", "resumeReview.js"), "utf8");
  const html = fs.readFileSync(path.join(ROOT, "frontend", "career", "login.html"), "utf8");
  for (const text of [source, rr, html]) {
    assert.ok(!/\b\d+\s*MB\b/.test(text), "no megabyte figure");
  }
});

test("submit is explicit: Send answers and continue, with the disclosure immediately above it", () => {
  const html = fs.readFileSync(path.join(ROOT, "frontend", "career", "login.html"), "utf8");
  const disclosureAt = html.indexOf('id="resume-questions-disclosure"');
  const submitAt = html.indexOf('id="resume-questions-submit-btn"');
  assert.ok(disclosureAt > 0 && submitAt > disclosureAt, "disclosure comes before the submit button");
  const tail = html.slice(html.indexOf("</p>", disclosureAt), html.lastIndexOf("<button", submitAt));
  assert.ok(/^<\/p>\s*$/.test(tail), "only whitespace sits between the disclosure and the button");
  assert.match(html, /id="resume-questions-submit-btn">Send answers and continue<\/button>/);
  const disclosure = html.slice(disclosureAt, html.indexOf("</p>", disclosureAt));
  assert.match(disclosure, /AI service/, "answers go to the AI service for analysis");
  assert.match(disclosure, /spoken transcript/, "a spoken transcript is named");
  assert.match(disclosure, /removed from this page/, "answers are removed after analysis");
  assert.match(disclosure, /only those suggestions are kept/, "suggestions are kept for review");
  assert.match(disclosure, /Earlier questions keep your answers on this page/, "answers stay on the page between rounds");
  assert.match(disclosure, /until you save/, "nothing reaches the profile before Save");
  assert.match(disclosure, /do not control how the AI service keeps data/i, "no provider-deletion promise");
  assert.doesNotMatch(disclosure, /saved in your interview draft/, "old wording is gone");
  assert.match(disclosure, /discard the interview/);
});

test("after a successful save the in-memory answers and suggestions are cleared, and no browser storage holds interview answers", () => {
  const rr = fs.readFileSync(path.join(ROOT, "frontend", "career", "js", "resumeReview.js"), "utf8");
  const saveAt = rr.indexOf('document.getElementById("resume-save-btn").addEventListener');
  assert.ok(saveAt > 0, "save handler found");
  const saveBody = rr.slice(saveAt, rr.indexOf("saveBtn.disabled = false;", saveAt));
  assert.match(saveBody, /resumeState\.history = \[\];/, "answer history cleared after save");
  assert.match(saveBody, /resumeState\.discoveredFacts = \[\];/, "suggestions cleared after save");
  assert.match(saveBody, /currentResumeQuestions = \[\];/, "pending questions cleared after save");
  assert.match(saveBody, /resume-questions-list"\);\s*if \(questionsList\) questionsList\.replaceChildren\(\);/, "answer boxes removed after save");
  for (const f of ["resumeReview.js", "voiceAnswer.js"]) {
    const text = fs.readFileSync(path.join(ROOT, "frontend", "career", "js", f), "utf8");
    assert.ok(!/localStorage|sessionStorage|indexedDB/.test(text), f + " stores no answers in browser storage");
  }
});

test("raw answers are cleared at the analysis-to-review step, keeping the suggestions, and kept on a failed call so a retry is safe", () => {
  const rr = fs.readFileSync(path.join(ROOT, "frontend", "career", "js", "resumeReview.js"), "utf8");
  const start = rr.indexOf("async function submitResumeAnswers");
  const end = rr.indexOf("document.getElementById(\"resume-questions-submit-btn\")", start);
  const fn = rr.slice(start, end);
  const confirmAt = fn.indexOf('if (data.stage === "confirm")');
  const elseAt = fn.indexOf("} else {", confirmAt);
  const confirmBlock = fn.slice(confirmAt, elseAt);
  assert.ok(confirmAt > 0, "confirm branch found");
  assert.match(confirmBlock, /resumeState\.history = \[\];/, "answers cleared when suggestions arrive");
  assert.match(confirmBlock, /currentResumeQuestions = \[\];/);
  assert.match(confirmBlock, /replaceChildren\(\)/, "answer boxes removed at review");
  assert.match(confirmBlock, /resumeState\.discoveredFacts = data\.discovered_facts/, "suggestions kept");
  // (#653) The round's own catch follows its request; an earlier catch guards the card read and is not the round's error path.
  const catchAt = fn.indexOf("} catch (err) {", fn.indexOf("resume-discover"));
  assert.ok(catchAt > 0, "error path found");
  assert.ok(!/history = \[\]/.test(fn.slice(catchAt)), "a failed call does not clear the answers");
});

test("the finish button is still there (it also sends answers, so the same disclosure covers it)", () => {
  const html = fs.readFileSync(path.join(ROOT, "frontend", "career", "login.html"), "utf8");
  assert.ok(html.indexOf('id="resume-questions-finish-btn"') > html.indexOf('id="resume-questions-submit-btn"'));
});

test("wiring: only the detail (free-text) answer gets the mic, and the page loads the module first", () => {
  const rr = fs.readFileSync(path.join(ROOT, "frontend", "career", "js", "resumeReview.js"), "utf8");
  const detailBlock = rr.slice(rr.indexOf('if (q.type === "detail")'), rr.indexOf("} else {", rr.indexOf('if (q.type === "detail")')));
  assert.match(detailBlock, /attachVoiceAnswer\(card, textarea\)/);
  const html = fs.readFileSync(path.join(ROOT, "frontend", "career", "login.html"), "utf8");
  assert.ok(html.indexOf("js/voiceAnswer.js") > 0 && html.indexOf("js/voiceAnswer.js") < html.indexOf("js/resumeReview.js"));
});

// ---- Restart, teardown and deferred start (PR #74 correction, #478). Mocked recognition only; no real microphone. ----

// Mirrors the mic click in resumeReview.js: take a ticket, await the availability answer, start only if still current.
async function clickMic(controller, availability) {
  const ticket = controller.beginStart();
  const state = await availability;
  if (!controller.isCurrentStart(ticket)) return "stale";
  return controller.start() ? "started" : "not-started:" + state;
}

test("late result, error and end from a cancelled session cannot touch a newer session after a rapid restart", () => {
  const VA = load();
  const SR = fakeSR();
  const heard = [];
  const states = [];
  const c = VA.createVoiceInput({ SR, onFinal: (t) => heard.push(t), onState: (s, m) => states.push([s, m]) });
  assert.strictEqual(c.start(), true);
  const oldRec = SR.log.instances[0];
  c.cancel();
  assert.strictEqual(c.start(), true, "a restart right after cancel is allowed");
  const newRec = SR.log.instances[1];

  // The aborted recognizer keeps delivering callbacks after the restart.
  oldRec.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: "stale words" }], { isFinal: true })] });
  oldRec.onerror({ error: "not-allowed" });
  oldRec.onend();
  assert.deepStrictEqual(heard, [], "no stale text reaches the new answer");
  assert.strictEqual(c.isListening(), true, "the newer session is still listening");
  assert.ok(!states.some(([s, m]) => s === "idle" && /blocked/.test(m || "")), "no error from the old session reaches the new one");
  assert.strictEqual(states[states.length - 1][0], "listening");

  // The newer session's own results still arrive.
  newRec.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: "fresh words" }], { isFinal: true })] });
  assert.deepStrictEqual(heard, ["fresh words"]);
});

test("after cancel and an immediate restart, Stop and Cancel act on the new recognizer", () => {
  const VA = load();
  const SR = fakeSR();
  const c = VA.createVoiceInput({ SR, onFinal() {} });
  c.start();
  c.cancel();
  c.start();
  c.stop();
  assert.strictEqual(SR.log.stops, 1, "stop reaches the new recognizer");
  assert.strictEqual(SR.log.aborts, 1, "only the first session was aborted so far");
  c.cancel();
  assert.strictEqual(SR.log.aborts, 2, "cancel reaches the new recognizer");
  assert.strictEqual(c.isListening(), false);
});

test("dispose() aborts listening, drops late results and refuses to start again", () => {
  const VA = load();
  const SR = fakeSR();
  const heard = [];
  const c = VA.createVoiceInput({ SR, onFinal: (t) => heard.push(t) });
  c.start();
  const rec = SR.log.instances[0];
  c.dispose();
  assert.strictEqual(SR.log.aborts, 1);
  rec.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: "after removal" }], { isFinal: true })] });
  assert.deepStrictEqual(heard, []);
  assert.strictEqual(c.start(), false);
  assert.strictEqual(SR.log.starts, 1, "no recognizer is created after dispose");
  c.dispose();
  assert.strictEqual(SR.log.aborts, 1, "repeated teardown is harmless");
});

test("a deferred availability check cannot start listening after cancel (submit) or dispose (card removed)", async () => {
  const VA = load();
  const SR = fakeSR();
  const c = VA.createVoiceInput({ SR, onState() {} });
  let answer;
  const pending = new Promise((resolve) => { answer = resolve; });
  const click = clickMic(c, pending);
  c.cancel(); // the member sends answers while the check is still pending
  answer("available");
  assert.strictEqual(await click, "stale");
  assert.strictEqual(SR.log.starts, 0, "nothing starts after the cancel");

  let answer2;
  const pending2 = new Promise((resolve) => { answer2 = resolve; });
  const click2 = clickMic(c, pending2);
  c.dispose(); // the card is replaced while the check is pending
  answer2("available");
  assert.strictEqual(await click2, "stale");
  assert.strictEqual(SR.log.starts, 0, "nothing starts on a removed card");
});

test("a deferred availability check that is not interrupted still starts (positive control)", async () => {
  const VA = load();
  const SR = fakeSR();
  const c = VA.createVoiceInput({ SR, onState() {} });
  assert.strictEqual(await clickMic(c, Promise.resolve("available")), "started");
  assert.strictEqual(SR.log.starts, 1);
  assert.strictEqual(c.isListening(), true);
});

test("a cancelled card can be used again by a fresh click; a denied start leaves typing available", async () => {
  const VA = load();
  const SR = fakeSR();
  const states = [];
  const c = VA.createVoiceInput({ SR, onState: (s, m) => states.push([s, m]) });
  c.start();
  c.cancel();
  assert.strictEqual(await clickMic(c, Promise.resolve("available")), "started", "a new click after cancel works");
  SR.log.instances[1].onerror({ error: "not-allowed" });
  assert.strictEqual(c.isListening(), false);
  assert.match(states[states.length - 1][1], /You can type your answer instead/);
  assert.strictEqual(await clickMic(c, Promise.resolve("available")), "started", "the member may try again with a new click");
});

test("the registry: cancelAll() stops every card and keeps it usable; disposeAll() also forgets the cards", () => {
  const VA = load();
  const SR = fakeSR();
  const reg = VA.createVoiceRegistry();
  const a = reg.add(VA.createVoiceInput({ SR, onFinal() {} }));
  const b = reg.add(VA.createVoiceInput({ SR, onFinal() {} }));
  assert.strictEqual(a.start(), true);
  assert.strictEqual(b.start(), true);
  reg.cancelAll();
  assert.strictEqual(a.isListening(), false);
  assert.strictEqual(b.isListening(), false);
  assert.strictEqual(SR.log.aborts, 2);
  assert.strictEqual(a.start(), true, "still usable after cancelAll");
  reg.disposeAll();
  assert.strictEqual(a.isListening(), false);
  assert.strictEqual(SR.log.aborts, 3);
  assert.strictEqual(a.start(), false, "disposed cards never start again");
  assert.strictEqual(b.start(), false);
  reg.cancelAll();
  assert.strictEqual(SR.log.aborts, 3, "nothing is left to cancel");
});

// ---- Wiring in resumeReview.js (source-level: the DOM is not loaded here; see the synthetic browser check for behavior). ----

test("resume question cards: sending answers cancels listening first; replaced and cleared cards are disposed before the DOM changes", () => {
  const rr = fs.readFileSync(path.join(ROOT, "frontend", "career", "js", "resumeReview.js"), "utf8");
  const between = (from, to) => {
    const a = rr.indexOf(from);
    const b = rr.indexOf(to, a);
    assert.ok(a > 0 && b > a, "found: " + from);
    return rr.slice(a, b);
  };
  const batch = between("function renderResumeQuestionsBatch(", 'const container = document.getElementById("resume-questions-list");');
  assert.match(batch, /disposeResumeVoiceInput\(\);/, "replacing the cards disposes their controllers");
  const submit = between("async function submitResumeAnswers(", "let answered;"); // (#653) answers are read inside a guarded block after this point
  assert.match(submit, /cancelResumeVoiceInput\(\);/, "submit cancels listening before answers are read");
  const confirm = between('if (data.stage === "confirm")', "} else {");
  assert.ok(confirm.indexOf("disposeResumeVoiceInput();") > 0 && confirm.indexOf("disposeResumeVoiceInput();") < confirm.indexOf("replaceChildren()"), "disposed before the answer boxes are removed");
  const save = between('document.getElementById("resume-save-btn").addEventListener', "if (isCurrentSave()) resumeSaveBtn.disabled = false;");
  assert.ok(save.indexOf("disposeResumeVoiceInput();") > 0 && save.indexOf("disposeResumeVoiceInput();") < save.indexOf("currentResumeQuestions = [];"), "disposed after a successful save");
  assert.match(between("async function checkForResumeDraft(", "resumeDraftPrompt.hidden = true;"), /cancelResumeVoiceInput\(\);/, "leaving the upload step cancels listening");
});

test("resume question cards: the mic takes a ticket before the availability await and starts only if the ticket is still current", () => {
  const rr = fs.readFileSync(path.join(ROOT, "frontend", "career", "js", "resumeReview.js"), "utf8");
  const a = rr.indexOf('micBtn.addEventListener("click", async () => {');
  const b = rr.indexOf("function collectResumeAnswers(", a);
  assert.ok(a > 0 && b > a, "mic handler found");
  const mic = rr.slice(a, b);
  const beginAt = mic.indexOf("const ticket = controller.beginStart();");
  const checkAt = mic.indexOf("const state = await VA.checkOnDevice(SR, lang);");
  // The guard appears twice (after the pack install, and after the availability check); the check-path guard is the one with the comment.
  const gateAt = mic.indexOf("if (!controller.isCurrentStart(ticket)) return; // cancelled");
  const startAt = mic.indexOf("controller.start();");
  assert.ok(gateAt > 0, "availability-path guard found");
  assert.ok(beginAt > 0 && beginAt < checkAt, "ticket taken before the availability check");
  assert.ok(checkAt < gateAt && gateAt < startAt, "checked after the await and before start()");
  assert.match(rr, /controller = cards\.add\(VA\.createVoiceInput\(/, "each card's controller is registered in its page's registry");
  assert.match(rr, /const cards = registry \|\| resumeVoiceCards;/, "resume cards use the resume registry unless a page passes its own");
});

test("leaving the question step stops listening: hidden resume section or profile step, and page exit", () => {
  const rr = fs.readFileSync(path.join(ROOT, "frontend", "career", "js", "resumeReview.js"), "utf8");
  assert.match(rr, /"resume-entry-section", "step-profile"/, "the two elements that mark leaving the step");
  assert.match(rr, /new MutationObserver\(/);
  assert.match(rr, /attributeFilter: \["hidden"\]/);
  assert.match(rr, /window\.addEventListener\("pagehide", \(\) => cancelResumeVoiceInput\(\)\);/);
});

// Pilot voice hold (#567). Speech input is OFF by default. These tests keep it that way until a separate, approved change says otherwise.
test("pilot voice hold: the gate is an explicit false and stays off even when the browser exposes the speech API", () => {
  assert.match(source, /var PILOT_VOICE_INPUT_ENABLED = false;/, "the gate is an explicit false in the source");
  const VA = load();
  assert.strictEqual(VA.isVoiceInputEnabled(), false, "off by default");
  // A browser that exposes a speech constructor does not turn the gate on: the gate reads only its own constant.
  const sandbox = { SpeechRecognition: fakeSR(), setTimeout: () => 1, clearTimeout: () => {} };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  assert.strictEqual(sandbox.VoiceAnswer.isVoiceInputEnabled(), false, "still off with a speech API present");
});

test("pilot voice hold: resumeReview.js checks the gate before it reads the speech API or builds any control", () => {
  const rr = fs.readFileSync(path.join(ROOT, "frontend", "career", "js", "resumeReview.js"), "utf8");
  const a = rr.indexOf("function attachVoiceAnswer(card, textarea, registry) {");
  const b = rr.indexOf("function collectResumeAnswers(", a);
  assert.ok(a > 0 && b > a, "attachVoiceAnswer found");
  const body = rr.slice(a, b);
  const gate = body.indexOf("if (!VA || !VA.isVoiceInputEnabled()) return;");
  const ctor = body.indexOf("VA.getRecognitionCtor(window)");
  const control = body.indexOf('row.className = "voice-row";');
  assert.ok(gate > 0, "gate present in attachVoiceAnswer");
  assert.ok(gate < ctor, "gate runs before the speech API is read");
  assert.ok(gate < control, "gate runs before the microphone control is built");
  assert.doesNotMatch(body.slice(0, gate), /getRecognitionCtor|createElement/, "nothing before the gate touches the speech API or the DOM");
});

test("pilot voice hold: the written-only fallback starts nothing and reports that speech is unavailable", () => {
  const VA = load();
  const states = [];
  const controller = VA.createVoiceInput({ SR: null, onState: (state, message) => states.push([state, message]) });
  assert.strictEqual(controller.start(), false, "no listening without a speech API");
  assert.strictEqual(controller.isListening(), false);
  assert.strictEqual(states[0][0], "idle");
  assert.match(states[0][1], /You can type your answer instead/, "the member is pointed to the typed answer");
});
