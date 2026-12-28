// (#652) Speech language-pack download control (#83 P2 correction). The member's explicit "Download speech pack" click is the only path
// that asks the browser to install a pack, and only after the availability check says "downloadable". After a successful download the page
// checks again. Speech starts only after a separate "Speak my answer" click. Behavior of the shared attachVoiceAnswer (resumeReview.js) and
// the controller (voiceAnswer.js) runs in a VM with a DOM stub and a MOCKED recognition API. No microphone, no audio, no real pack download,
// no network. The committed source keeps PILOT_VOICE_INPUT_ENABLED = false; the gate is turned on only inside each sandbox.
// Run:  node --test backend/tests/frontend/voice_pack_download_652.test.js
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

const GATE_OFF = "var PILOT_VOICE_INPUT_ENABLED = false;";
const GATE_ON = "var PILOT_VOICE_INPUT_ENABLED = true;";
const ATTACH_SOURCE = RESUME.slice(RESUME.indexOf("function attachVoiceAnswer("), RESUME.indexOf("function collectResumeAnswers("));
const STOPPED = "Speech setup was stopped here. You can type your answer instead.";

// Copies a value out of the VM realm so deepStrictEqual compares plain objects and arrays.
const plain = (v) => JSON.parse(JSON.stringify(v));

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
    focus() { this.focusCount = (this.focusCount || 0) + 1; },
  };
}

// answer: what the browser reports for availability (the test may change it between checks).
// installResult / installError: how install() settles. deferredInstall: install() settles only when the test resolves it.
// page.open = false models a locked page. card.isConnected = false models a removed card. card.hidden = true models a hidden card.
function harness({ gateOn = true, answer = "available", installResult = true, installError = null, deferredInstall = false } = {}) {
  const page = { open: true };
  const sr = {
    instances: [], installCalls: [], availableCalls: [], answer,
    installResult, installError, deferredInstall, installResolvers: [], speechReads: 0,
  };
  function FakeSR() {
    const self = this;
    self.processLocally = false;
    self.started = 0;
    self.start = function () { self.started += 1; sr.instances.push(self); };
    self.stop = function () {};
    self.abort = function () {};
  }
  FakeSR.available = (opts) => { sr.availableCalls.push(plain(opts)); return Promise.resolve(sr.answer); };
  FakeSR.install = (opts) => {
    sr.installCalls.push(plain(opts));
    if (sr.installError) return Promise.reject(new Error(sr.installError));
    if (sr.deferredInstall) return new Promise((resolve) => sr.installResolvers.push(() => resolve(sr.installResult)));
    return Promise.resolve(sr.installResult);
  };

  const sandbox = { setTimeout: () => 1, clearTimeout: () => {} };
  sandbox.window = sandbox;
  sandbox.document = { documentElement: { lang: "en-US" }, createElement: (tag) => makeEl(tag) };
  sandbox.resumeVoicePageOpen = () => page.open;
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
  return {
    sandbox, sr, page, card, textarea, registry, row,
    mic: row ? row.children[0] : null,
    cancel: row ? row.children[1] : null,
    status: row ? row.children[2] : null,
    download: row ? row.children[3] : null,
    press: async (el) => { for (const fn of el.listeners.click || []) await fn(); },
    flush: () => new Promise((resolve) => setImmediate(resolve)),
  };
}

test("gate off (committed): no speech or download control is built, the speech API is never read, and no install is requested", async () => {
  const h = harness({ gateOn: false });
  assert.strictEqual(h.row, null, "no voice row");
  assert.strictEqual(h.card.children.length, 0, "the card is unchanged");
  assert.strictEqual(h.sr.speechReads, 0, "the speech API is not read");
  assert.strictEqual(h.sr.installCalls.length, 0, "no install request");
  assert.strictEqual(h.textarea.value, "typed first", "the typed answer is untouched");
});

test("already ready on this device: one check, the download control stays hidden, no install, and a click starts one on-device session", async () => {
  const h = harness({ answer: "available" });
  assert.ok(!h.download || h.download.hidden === true, "no download control for a ready device");
  await h.press(h.mic);
  assert.deepStrictEqual(h.sr.availableCalls.map((o) => o.processLocally), [true], "one on-device check");
  assert.strictEqual(h.sr.installCalls.length, 0, "no install when the pack is already here");
  assert.strictEqual(h.sr.instances.length, 1, "one session");
  assert.strictEqual(h.sr.instances[0].processLocally, true, "the session is on-device only");
  assert.ok(!h.download || h.download.hidden === true, "still no download control");
});

test("downloadable: the first click only offers the download. Nothing installs, nothing listens, and the typed answer is kept", async () => {
  const h = harness({ answer: "downloadable" });
  await h.press(h.mic);
  assert.strictEqual(h.sr.installCalls.length, 0, "no install request from the mic control");
  assert.strictEqual(h.sr.instances.length, 0, "no recognition session");
  assert.strictEqual(h.download.hidden, false, "the download control is offered");
  assert.strictEqual(h.download.textContent, "Download speech pack", "named for what it does");
  assert.strictEqual(h.mic.disabled, true, "the mic stays off until the pack is ready");
  assert.match(h.status.textContent, /Your browser can download it\./, "says the browser downloads it");
  assert.match(h.status.textContent, /Nothing downloads unless you press Download speech pack\./, "says the download is optional");
  assert.strictEqual(h.textarea.value, "typed first", "the typed answer is untouched");
});

test("explicit download: one local-only install request, then one re-check. Success says ready and does not start listening", async () => {
  const h = harness({ answer: "downloadable" });
  await h.press(h.mic);
  h.sr.answer = "available"; // the browser reports the pack as ready after the download
  await h.press(h.download);
  assert.strictEqual(h.sr.installCalls.length, 1, "exactly one install request");
  assert.deepStrictEqual(h.sr.installCalls[0], { langs: ["en-US"], processLocally: true }, "local-only, same language");
  assert.deepStrictEqual(h.sr.availableCalls.map((o) => o.processLocally), [true, true], "one check before, one re-check after");
  assert.deepStrictEqual(h.sr.availableCalls[1].langs, ["en-US"], "the re-check uses the same language");
  assert.strictEqual(h.sr.instances.length, 0, "no automatic listening after the download");
  assert.match(h.status.textContent, /Speech is ready on this device\. Press Speak my answer when you want to start\./);
  assert.strictEqual(h.mic.disabled, false, "the mic is enabled for a separate click");
  assert.strictEqual(h.download.hidden, true, "the download control goes away once the pack is ready");
  assert.strictEqual(h.textarea.value, "typed first", "typed text kept");
});

test("after a successful download, a separate Speak my answer click starts one on-device session and no second install happens", async () => {
  const h = harness({ answer: "downloadable" });
  await h.press(h.mic);
  h.sr.answer = "available";
  await h.press(h.download);
  assert.strictEqual(h.sr.instances.length, 0, "not started by the download");
  await h.press(h.mic);
  assert.strictEqual(h.sr.instances.length, 1, "one session after the member's own click");
  assert.strictEqual(h.sr.instances[0].processLocally, true, "on-device only");
  assert.strictEqual(h.sr.installCalls.length, 1, "still one install in total");
});

test("a second press of the download control or the mic while the download runs asks for nothing more", async () => {
  const h = harness({ answer: "downloadable", deferredInstall: true });
  await h.press(h.mic);
  const first = h.press(h.download);
  await h.flush();
  assert.strictEqual(h.download.hidden, false, "shown while downloading");
  assert.strictEqual(h.download.textContent, "Downloading speech pack...", "a truthful label while downloading");
  assert.strictEqual(h.download.attrs["aria-disabled"], "true", "marked busy for assistive technology");
  await h.press(h.download);
  await h.press(h.mic);
  assert.strictEqual(h.sr.installCalls.length, 1, "one install request only");
  assert.strictEqual(h.sr.availableCalls.length, 1, "no extra check while downloading");
  h.sr.answer = "available";
  h.sr.installResolvers[0]();
  await first;
  assert.strictEqual(h.sr.instances.length, 0, "no automatic start");
});

test("a refused install shows the typed fallback, offers no retry, and starts nothing", async () => {
  const h = harness({ answer: "downloadable", installResult: false });
  await h.press(h.mic);
  await h.press(h.download);
  assert.strictEqual(h.sr.installCalls.length, 1, "one install request");
  assert.strictEqual(h.sr.availableCalls.length, 1, "no re-check after a refusal");
  assert.strictEqual(h.sr.instances.length, 0, "no session");
  assert.strictEqual(h.download.hidden, true, "no retry control");
  assert.strictEqual(h.mic.disabled, true, "the mic stays off");
  assert.match(h.status.textContent, /The speech pack was not installed on this device\. You can type your answer instead\./);
  assert.strictEqual(h.textarea.value, "typed first", "typed text kept");
});

test("a download the browser rejects (denied or failed) is reported as not installed, with the typed answer kept", async () => {
  const h = harness({ answer: "downloadable", installError: "NotAllowedError" });
  await h.press(h.mic);
  await h.press(h.download);
  assert.strictEqual(h.sr.installCalls.length, 1, "one install request");
  assert.strictEqual(h.sr.instances.length, 0, "no session");
  assert.match(h.status.textContent, /was not installed on this device/);
  assert.strictEqual(h.download.hidden, true, "no retry loop");
  assert.strictEqual(h.textarea.value, "typed first", "typed text kept");
});

for (const after of ["downloadable", "downloading", "unavailable", "unsupported", "error"]) {
  test(`install resolved true but the re-check says "${after}": truthful typed fallback, no listening, no retry loop`, async () => {
    const h = harness({ answer: "downloadable" });
    await h.press(h.mic);
    h.sr.answer = after;
    await h.press(h.download);
    assert.strictEqual(h.sr.availableCalls.length, 2, "one re-check after the install");
    assert.strictEqual(h.sr.instances.length, 0, "no session");
    assert.strictEqual(h.mic.disabled, true, "the mic stays off");
    assert.strictEqual(h.download.hidden, true, "no retry control");
    assert.match(h.status.textContent, /is still not ready\. You can type your answer instead\./);
    assert.strictEqual(h.textarea.value, "typed first", "typed text kept");
  });
}

test("a download answer that arrives after the page locks changes no status, starts nothing, and asks for no re-check", async () => {
  const h = harness({ answer: "downloadable", deferredInstall: true });
  await h.press(h.mic);
  const pending = h.press(h.download);
  await h.flush();
  const before = h.status.textContent;
  h.page.open = false;                   // the account is locked
  h.registry.cancelAll({ quiet: true }); // what the page's lock event does
  h.sr.answer = "available";
  h.sr.installResolvers[0]();
  await pending;
  await h.flush();
  assert.strictEqual(h.status.textContent, before, "no status update after the lock");
  assert.strictEqual(h.sr.availableCalls.length, 1, "no re-check on a locked page");
  assert.strictEqual(h.sr.instances.length, 0, "nothing starts");
});

test("a stale download answer after the card is removed changes nothing and asks for no re-check", async () => {
  const h = harness({ answer: "downloadable", deferredInstall: true });
  await h.press(h.mic);
  const pending = h.press(h.download);
  await h.flush();
  const before = h.status.textContent;
  h.card.isConnected = false; // the card was removed from the page
  h.sr.answer = "available";
  h.sr.installResolvers[0]();
  await pending;
  assert.strictEqual(h.status.textContent, before, "no status update for a removed card");
  assert.strictEqual(h.sr.availableCalls.length, 1, "no re-check for a removed card");
  assert.strictEqual(h.sr.instances.length, 0, "nothing starts");
});

test("a stale download answer after the member leaves or cancels is ignored, and the card says the setup was stopped", async () => {
  const h = harness({ answer: "downloadable", deferredInstall: true });
  await h.press(h.mic);
  const pending = h.press(h.download);
  await h.flush();
  h.registry.cancelAll(); // a leave by an in-page link, a hash change or another field starting
  assert.strictEqual(h.status.textContent, STOPPED, "the card reports the stop");
  assert.strictEqual(h.download.hidden, true, "the download control is reset");
  h.sr.answer = "available";
  h.sr.installResolvers[0]();
  await pending;
  assert.strictEqual(h.status.textContent, STOPPED, "the late answer does not overwrite the stop");
  assert.strictEqual(h.sr.availableCalls.length, 1, "no re-check from a stale answer");
  assert.strictEqual(h.sr.instances.length, 0, "nothing starts");
  assert.strictEqual(h.mic.disabled, false, "the card is idle and the member may check again");
});

test("a downloading state reported by the first check is a typed fallback only: no download control and no install", async () => {
  const h = harness({ answer: "downloading" });
  await h.press(h.mic);
  assert.strictEqual(h.sr.installCalls.length, 0, "no install while the browser is already downloading");
  assert.ok(!h.download || h.download.hidden === true, "no download control");
  assert.strictEqual(h.mic.disabled, true, "the mic stays off");
  assert.match(h.status.textContent, /is still downloading on this device\. You can type your answer instead\./);
});

test("the download control does nothing unless the card is offering it (no check yet, or a ready device)", async () => {
  const h = harness({ answer: "available" });
  await h.press(h.download);
  assert.strictEqual(h.sr.installCalls.length, 0, "no install before a downloadable check");
  assert.strictEqual(h.sr.availableCalls.length, 0, "no check from the download control");
  assert.strictEqual(h.sr.instances.length, 0, "no session");
});

test("a locked page: the download control starts no download and asks for no check", async () => {
  const h = harness({ answer: "downloadable" });
  await h.press(h.mic); // one check while the page was open
  h.page.open = false;
  h.registry.cancelAll({ quiet: true });
  await h.press(h.download);
  assert.strictEqual(h.sr.installCalls.length, 0, "no install on a locked page");
  assert.strictEqual(h.sr.availableCalls.length, 1, "no check on a locked page");
  assert.strictEqual(h.sr.instances.length, 0, "nothing starts");
});

test("focus stays with the member: when the download control is hidden while focused, focus moves to Speak my answer once the pack is ready", async () => {
  const h = harness({ answer: "downloadable" });
  await h.press(h.mic);
  h.sandbox.document.activeElement = h.download; // the member is on the download control
  h.sr.answer = "available";
  await h.press(h.download);
  assert.strictEqual(h.mic.focusCount, 1, "focus moves to Speak my answer");
  assert.strictEqual(h.textarea.focusCount, undefined, "focus does not move into the typed answer");
});

test("focus stays with the member: when a download fails while focused, focus moves to the typed answer", async () => {
  const h = harness({ answer: "downloadable", installResult: false });
  await h.press(h.mic);
  h.sandbox.document.activeElement = h.download;
  await h.press(h.download);
  assert.strictEqual(h.textarea.focusCount, 1, "focus moves to the typed answer");
  assert.strictEqual(h.mic.focusCount, undefined, "the mic is off, so it does not take focus");
});

test("focus: after a downloadable check the mic is turned off, so focus moves to the download offer", async () => {
  const h = harness({ answer: "downloadable" });
  h.sandbox.document.activeElement = h.mic; // the member pressed Speak my answer
  await h.press(h.mic);
  assert.strictEqual(h.download.focusCount, 1, "focus moves to Download speech pack");
  assert.strictEqual(h.mic.focusCount, undefined, "focus is not left on the disabled mic");
});

test("focus: after an unavailable check the mic is turned off, so focus moves to the typed answer", async () => {
  const h = harness({ answer: "unavailable" });
  h.sandbox.document.activeElement = h.mic;
  await h.press(h.mic);
  assert.strictEqual(h.textarea.focusCount, 1, "focus moves to the typed answer");
});

test("the download control is a native button with an accessible name, and stays in place while busy", async () => {
  const h = harness({ answer: "downloadable", deferredInstall: true });
  await h.press(h.mic);
  assert.strictEqual(h.download.type, "button", "does not submit a form");
  assert.strictEqual(h.download.textContent, "Download speech pack");
  const pending = h.press(h.download);
  await h.flush();
  assert.strictEqual(h.download.hidden, false, "stays in place, so focus is not lost");
  assert.strictEqual(h.download.attrs["aria-disabled"], "true", "busy state is exposed");
  h.sr.answer = "available";
  h.sr.installResolvers[0]();
  await pending;
  assert.strictEqual(h.download.hidden, true, "hidden again once the pack is ready");
});

test("source wiring: the mic control never installs; only the download control's handler does, once, after an offered download", () => {
  const micAt = RESUME.indexOf('micBtn.addEventListener("click"');
  const downloadAt = RESUME.indexOf('downloadBtn.addEventListener("click"');
  const endAt = RESUME.indexOf("function collectResumeAnswers(");
  assert.ok(micAt > 0 && downloadAt > micAt && endAt > downloadAt, "the mic and download handlers exist, in that order");
  const micHandler = RESUME.slice(micAt, downloadAt);
  const downloadHandler = RESUME.slice(downloadAt, endAt);
  assert.doesNotMatch(micHandler, /installPack/, "the mic control never installs a pack");
  assert.strictEqual(downloadHandler.split("installPack(").length - 1, 1, "exactly one install call in the download handler");
  assert.match(downloadHandler, /installPack\(SR, lang\)/, "installs the pack for the page's language");
  assert.match(downloadHandler, /if \(uiState !== "downloadable"\) return;/, "only an offered download starts");
  assert.match(downloadHandler, /controller\.canBegin\(\)/, "a locked or removed card downloads nothing");
  assert.match(downloadHandler, /controller\.isCurrentInstall\(t\)/, "a stale result is ignored");
});

test("controller: the install is the only SR.install call in voiceAnswer.js, and the controller exposes the install ticket", () => {
  const codeOnly = VOICE.split("\n").filter((line) => !/^\s*\/\//.test(line)).join("\n");
  assert.strictEqual((codeOnly.match(/\.install\s*\(/g) || []).length, 1, "one SR.install call in the file");
  assert.match(VOICE, /function beginInstall\(\)/);
  assert.match(VOICE, /function isCurrentInstall\(t\)/);
  assert.match(VOICE, /function endInstall\(t\)/);
  assert.match(VOICE, /beginInstall: beginInstall,/);
  assert.match(VOICE, /isCurrentInstall: isCurrentInstall,/);
  assert.match(VOICE, /endInstall: endInstall,/);
});
