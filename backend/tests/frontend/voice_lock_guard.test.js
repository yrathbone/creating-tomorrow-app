// Pilot dictation: microphone callbacks after a page lock (#571, on draft #566).
// Runs the real frontend/career/js/voiceAnswer.js and resumeReview.js in a VM with a DOM stub and a MOCKED recognition API.
// ENABLED-MODE FIXTURE: the committed gate literal is changed in memory only, so the real code paths run. Nothing is written to disk,
// and the committed source keeps PILOT_VOICE_INPUT_ENABLED = false (see voice_answer.test.js).
// No real microphone, no browser permission request, no language-pack download, no network, no audio, no AI.
// Run:  node --test backend/tests/frontend/voice_lock_guard.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..", "..");
const JS_DIR = path.join(ROOT, "frontend", "career", "js");
const VOICE_COMMITTED = fs.readFileSync(path.join(JS_DIR, "voiceAnswer.js"), "utf8");
const RESUME_SOURCE = fs.readFileSync(path.join(JS_DIR, "resumeReview.js"), "utf8");
const LOGIN_SOURCE = fs.readFileSync(path.join(ROOT, "frontend", "career", "login.js"), "utf8");
const GATE_OFF = "var PILOT_VOICE_INPUT_ENABLED = false;";
const GATE_ON = "var PILOT_VOICE_INPUT_ENABLED = true;";

function enabledVoiceSource() {
  assert.strictEqual(VOICE_COMMITTED.split(GATE_OFF).length - 1, 1, "the committed gate literal appears exactly once");
  return VOICE_COMMITTED.replace(GATE_OFF, GATE_ON);
}

const QUESTION = { id: "q1", category: "roles", question: "What did you do at the front desk?", type: "detail" };
const tick = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

// Minimal element: records listeners, children, text and state. Enough for the paths these tests reach.
function makeEl(id) {
  return {
    id,
    hidden: false,
    disabled: false,
    value: "",
    textContent: "",
    innerHTML: "",
    className: "",
    dataset: {},
    children: [],
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    appendChild(c) { this.children.push(c); return c; },
    append(...cs) { this.children.push(...cs); },
    replaceChildren(...cs) { this.children = cs; },
    setAttribute() {},
    getAttribute() { return null; },
    removeAttribute() {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    focus() {},
    remove() {},
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    style: {},
  };
}

// A mocked SpeechRecognition constructor. Every instance and every call is recorded; nothing listens to a real microphone.
function makeRecognitionApi({ available, install }) {
  const log = { instances: [], starts: 0, stops: 0, aborts: 0, available: 0, installs: 0 };
  class FakeSR {
    constructor() {
      log.instances.push(this);
      this.lang = "";
      this.processLocally = false;
    }
    start() { log.starts += 1; }
    stop() { log.stops += 1; }
    abort() { log.aborts += 1; }
  }
  FakeSR.available = (opts) => { log.available += 1; return available(opts); };
  FakeSR.install = (opts) => { log.installs += 1; return install(opts); };
  FakeSR.log = log;
  return FakeSR;
}

// One page load of the question step, in enabled mode. page.lock() models the lock login.js makes; page.announceLock() also sends
// the lock event that login.js is expected to send (see the wiring tests at the end of this file).
function openVoicePage({ available = () => Promise.resolve("available"), install = () => Promise.resolve(true), account = "member-a" } = {}) {
  const page = { account, locked: false, listeners: {}, els: {}, sr: null };
  page.sr = makeRecognitionApi({ available, install });
  const sandbox = { setTimeout: () => 1, clearTimeout: () => {} };
  sandbox.window = sandbox;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.setInterval = setInterval;
  sandbox.clearInterval = clearInterval;
  sandbox.SpeechRecognition = page.sr;
  sandbox.addEventListener = (type, fn) => { (page.listeners[type] = page.listeners[type] || []).push(fn); };
  sandbox.matchMedia = () => ({ matches: false });
  // login.js defines pageIsLocked(); the stub returns the page's lock state.
  sandbox.pageIsLocked = () => page.locked;
  sandbox.document = {
    documentElement: { lang: "en" },
    getElementById(id) {
      if (!page.els[id]) page.els[id] = makeEl(id);
      return page.els[id];
    },
    createElement() { return makeEl(""); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  sandbox.authedFetch = async () => { throw new Error("no network in this fixture"); };
  sandbox.formatErrorDetail = (detail, fallback) => (typeof detail === "string" ? detail : fallback);
  sandbox.startProcessingState = () => {};
  sandbox.stopProcessingState = () => {};
  sandbox.allExperiences = [];
  sandbox.allEducation = [];
  sandbox.allCertifications = [];
  sandbox.allSkills = [];
  sandbox.loadExperiences = async () => {};
  sandbox.loadEducation = async () => {};
  sandbox.loadCertifications = async () => {};
  vm.createContext(sandbox);
  vm.runInContext(enabledVoiceSource(), sandbox);
  vm.runInContext(RESUME_SOURCE, sandbox);

  page.run = (code) => vm.runInContext(code, sandbox);
  page.getEl = (id) => {
    if (!page.els[id]) page.els[id] = makeEl(id);
    return page.els[id];
  };
  // Lock as login.js does: the flag only. No event is sent (the window before, or without, the lock announcement).
  page.lock = () => { page.locked = true; };
  // Lock and send the page lock event that login.js announces. Listeners registered with window.addEventListener receive it.
  page.announceLock = () => {
    page.locked = true;
    (page.listeners["ct:page-locked"] || []).forEach((fn) => fn({ type: "ct:page-locked" }));
  };
  page.renderQuestion = () => page.run("renderResumeQuestionsBatch(" + JSON.stringify([QUESTION]) + ")");
  // The first question card, its textarea, and its voice row (mic, cancel and status), found through the stubbed tree.
  page.voice = () => {
    const card = page.getEl("resume-questions-list").children[0];
    const label = card.children[1];
    const row = card.children.find((c) => c.className === "voice-row");
    return { textarea: label.children[0], mic: row.children[0], cancel: row.children[1], status: row.children[2], download: row.children[3] };
  };
  page.press = (control) => control.listeners.click[0]({ preventDefault() {} });
  page.heard = (text, instance) => {
    const inst = instance || page.sr.log.instances[page.sr.log.instances.length - 1];
    inst.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: text } }] });
  };
  return page;
}

// ---- Positive controls: same account, no lock. These must pass before and after the fix. ----

test("positive control: a click starts listening on-device and a final transcript lands in the answer box", async () => {
  const page = openVoicePage();
  page.renderQuestion();
  const v = page.voice();
  await page.press(v.mic);
  await tick();
  assert.strictEqual(page.sr.log.starts, 1, "one recognition start after the member's click");
  assert.strictEqual(page.sr.log.instances[0].processLocally, true, "on-device only");
  page.heard("I ran the front desk.");
  assert.strictEqual(v.textarea.value, "I ran the front desk.", "the final transcript is appended to the typed box");
});

test("positive control: a fresh page after a reload starts normally for the same member", async () => {
  const first = openVoicePage();
  first.renderQuestion();
  first.lock();
  const second = openVoicePage();
  second.renderQuestion();
  const v = second.voice();
  await second.press(v.mic);
  await tick();
  assert.strictEqual(second.sr.log.starts, 1, "the reloaded page is not locked and starts after a click");
  second.heard("Trained two new hires.");
  assert.strictEqual(v.textarea.value, "Trained two new hires.");
});

test("regression control: replacing the question cards cancels a pending availability check (existing guard)", async () => {
  const gate = deferred();
  const page = openVoicePage({ available: () => gate.promise });
  page.renderQuestion();
  const v = page.voice();
  const pending = page.press(v.mic);
  page.renderQuestion(); // the card is replaced while the check runs
  gate.resolve("available");
  await pending;
  await tick();
  assert.strictEqual(page.sr.log.starts, 0, "a replaced card's deferred check does not start listening");
});

// ---- Gaps: a page locked after the member has started, or while a check or pack install is running. ----

test("gap: a page locked without a reload (account deletion) stops listening at once and a late transcript is not appended", async () => {
  const page = openVoicePage();
  page.renderQuestion();
  const v = page.voice();
  await page.press(v.mic);
  await tick();
  const inst = page.sr.log.instances[0];
  page.announceLock();
  assert.ok(page.sr.log.aborts >= 1, "the recognition session is aborted on the lock");
  page.heard("late words after the lock", inst);
  assert.strictEqual(v.textarea.value, "", "nothing is appended to the answer box after the lock");
});

test("gap: a page whose lock flag is set before any event still drops late transcripts and shows no status", async () => {
  const page = openVoicePage();
  page.renderQuestion();
  const v = page.voice();
  await page.press(v.mic);
  await tick();
  const inst = page.sr.log.instances[0];
  const statusBefore = v.status.textContent;
  page.lock();
  page.heard("late words after the lock", inst);
  inst.onerror({ error: "network" });
  inst.onend();
  assert.strictEqual(v.textarea.value, "", "no transcript after the lock");
  assert.strictEqual(v.status.textContent, statusBefore, "no status or DOM update after the lock");
});

test("gap: an availability answer that arrives after a lock does not start listening", async () => {
  const gate = deferred();
  const page = openVoicePage({ available: () => gate.promise });
  page.renderQuestion();
  const v = page.voice();
  const pending = page.press(v.mic);
  page.announceLock();
  gate.resolve("available");
  await pending;
  await tick();
  assert.strictEqual(page.sr.log.starts, 0, "a delayed availability answer cannot start listening on a locked page");
});

test("gap: a click on a page that is already locked checks nothing and starts nothing", async () => {
  const page = openVoicePage();
  page.renderQuestion();
  const v = page.voice();
  page.announceLock();
  await page.press(v.mic);
  await tick();
  assert.strictEqual(page.sr.log.available, 0, "no availability query is sent from a locked page");
  assert.strictEqual(page.sr.log.starts, 0, "nothing starts on a locked page");
});

test("gap: a language pack installed after a lock changes no status, button or listening state", async () => {
  const install = deferred();
  const page = openVoicePage({
    available: () => Promise.resolve("downloadable"),
    install: () => install.promise,
  });
  page.renderQuestion();
  const v = page.voice();
  await page.press(v.mic); // the check says a pack can be downloaded: the page offers it and installs nothing (#652)
  await tick();
  assert.strictEqual(page.sr.log.installs, 0, "the mic control installs nothing");
  const pendingDownload = page.press(v.download); // the member's own click on Download speech pack
  const statusBefore = v.status.textContent;
  const buttonBefore = v.download.textContent;
  page.announceLock();
  install.resolve(true);
  await pendingDownload;
  await tick();
  assert.strictEqual(page.sr.log.installs, 1, "the pack was requested once, by the member's click");
  assert.strictEqual(page.sr.log.starts, 0, "no start after the pack finishes on a locked page");
  assert.strictEqual(v.status.textContent, statusBefore, "no status update after the lock");
  assert.strictEqual(v.download.textContent, buttonBefore, "no button update after the lock");
});

// ---- Both account orientations, page level: the page was opened for one account and the tab then changes to the other. ----

for (const [opened, switchedTo] of [["member-a", "member-b"], ["member-b", "member-a"]]) {
  test(`orientation ${opened} to ${switchedTo}: a page locked by the account change drops late speech and cannot restart`, async () => {
    const page = openVoicePage({ account: opened });
    page.renderQuestion();
    const v = page.voice();
    await page.press(v.mic);
    await tick();
    const inst = page.sr.log.instances[0];
    page.announceLock(); // the tab now holds switchedTo; the page for opened is locked
    page.heard(`words from ${switchedTo}`, inst);
    await page.press(v.mic);
    await tick();
    assert.strictEqual(v.textarea.value, "", "no transcript crosses into the locked page");
    assert.strictEqual(page.sr.log.starts, 1, "no second start after the lock");
  });
}

// ---- Wiring: the real login.js and resumeReview.js must send the lock and must check it. ----

function functionBody(source, header) {
  const start = source.indexOf(header);
  assert.ok(start >= 0, "found " + header);
  const end = source.indexOf("\n}\n", start);
  assert.ok(end > start, "found the end of " + header);
  return source.slice(start, end);
}

test("wiring: every lock path in login.js announces the lock to the page (account change, unreadable account, deletion, session end, sign-out)", () => {
  assert.match(LOGIN_SOURCE, /function announcePageLocked\(\)/, "login.js defines the announcement helper");
  assert.match(functionBody(LOGIN_SOURCE, "function endSessionAndShowLogin("), /announcePageLocked\(\);/);
  assert.match(functionBody(LOGIN_SOURCE, "function failClosedOnAccountChange("), /announcePageLocked\(\);/);
  assert.match(functionBody(LOGIN_SOURCE, "function failClosedUnreadableAccount("), /announcePageLocked\(\);/);
  assert.match(functionBody(LOGIN_SOURCE, "function lockPageWithoutReload("), /announcePageLocked\(\);/);
  const signOut = LOGIN_SOURCE.slice(LOGIN_SOURCE.indexOf('getElementById("nav-signout")'), LOGIN_SOURCE.indexOf('window.location.replace("login.html")'));
  assert.match(signOut, /sessionEnding = true;\s*\n\s*announcePageLocked\(\);/, "sign-out announces the lock as soon as it starts");
});

test("wiring: resumeReview.js stops listening on the lock event and checks the page before every check and start", () => {
  // (#666) The lock stops listening quietly and also stops spoken-question playback (cancelResumeSpeech), so both are checked here.
  assert.match(RESUME_SOURCE, /window\.addEventListener\("ct:page-locked", \(\) => \{ resumeVoiceCards\.cancelAll\(\{ quiet: true \}\); cancelResumeSpeech\(\); \}\)/);
  assert.match(RESUME_SOURCE, /isPageCurrent: resumeVoicePageOpen/, "the controller is given the page check");
  const micHandler = RESUME_SOURCE.slice(RESUME_SOURCE.indexOf("micBtn.addEventListener(\"click\""), RESUME_SOURCE.indexOf("downloadBtn.addEventListener(\"click\""));
  assert.match(micHandler, /if \(!controller\.canBegin\(\)\) return;/, "a locked page starts no check or start");
  assert.ok(micHandler.indexOf("canBegin()") < micHandler.indexOf("checkOnDevice"), "the page check comes before the availability query");
  // (#652) The mic control never installs a speech language pack. Only the explicit download control does, after its own click.
  assert.doesNotMatch(micHandler, /installPack/, "the mic control never installs a language pack");
  const downloadHandler = RESUME_SOURCE.slice(RESUME_SOURCE.indexOf("downloadBtn.addEventListener(\"click\""), RESUME_SOURCE.indexOf("function collectResumeAnswers"));
  assert.match(downloadHandler, /if \(!controller\.canBegin\(\)\) return;/, "a locked page downloads nothing");
  assert.match(downloadHandler, /installPack\(SR, lang\)/, "the install happens only in the explicit download handler");
});
