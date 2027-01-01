// Spoken-question playback and the page lock (#666, item 3; the #663 safety scope). A page lock or sign-out must stop spoken-question playback at once:
// the audio that is playing, a request still on its way, a decoded question still being decoded, and any decoded question kept for Replay. Nothing
// restarts by itself, and a lock says nothing to the member. Runs the REAL questionSpeech.js and the REAL resumeReview.js in one VM, with a mocked Web
// Audio API and a controllable request. The lock is delivered through the page's own ct:page-locked listeners. No audio device, no network, no provider.
// Run:  node --test backend/tests/frontend/page_lock_playback_666.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// Any DOM element or document: every property is another stand-in, so the page's load-time code runs without a browser.
function universal() {
  const target = () => {};
  return new Proxy(target, {
    get(_t, prop) {
      if (prop === Symbol.toPrimitive) return () => "";
      if (prop === "then" || prop === Symbol.iterator) return undefined;
      if (prop === "length") return 0;
      return universal();
    },
    set() { return true; },
    apply() { return universal(); },
  });
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function harness() {
  const listeners = {};
  const log = { starts: [], stops: 0, decodes: [], messages: [] };
  const fetches = [];

  class MockAudioContext {
    constructor() { this.state = "running"; this.destination = { synthetic: true }; }
    createBufferSource() {
      const node = {
        buffer: null, playbackRate: { value: 1 }, onended: null,
        start() { log.starts.push(node); },
        stop() { log.stops += 1; },
        connect() {}, disconnect() {},
      };
      return node;
    }
    createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
    decodeAudioData(bytes) {
      const pending = deferred();
      log.decodes.push({ bytes, resolve: pending.resolve, reject: pending.reject });
      return pending.promise;
    }
    resume() { return Promise.resolve(); }
    suspend() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
  }

  const sandbox = {
    console, Promise, Array, Object, String, Number, Error, Symbol, setImmediate,
    document: universal(),
    AudioContext: MockAudioContext,
    fetch: () => Promise.resolve(),   // only its presence matters: the page checks it before using audio
    resumeStateToken: "tok-synthetic-1",
    // The one request the player makes: the question's audio. Each call waits until the test answers it.
    authedFetch: (url, opts) => {
      const pending = deferred();
      fetches.push({ url, body: opts && opts.body, resolve: pending.resolve, reject: pending.reject });
      return pending.promise;
    },
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); };
  vm.createContext(sandbox);
  vm.runInContext(read("js", "questionSpeech.js"), sandbox);
  vm.runInContext(read("js", "resumeReview.js"), sandbox);

  const player = vm.runInContext("resumeSpeech", sandbox).create("q-synthetic-1", (view) => { log.messages.push(view); });
  const bytes = { synthetic: "audio bytes" };
  const decoded = { synthetic: "decoded buffer" };
  return {
    player, log, fetches, bytes, decoded,
    lock() { (listeners["ct:page-locked"] || []).forEach((fn) => fn({ type: "ct:page-locked" })); },
    answerFetch(i) { fetches[i].resolve({ ok: true, status: 200, arrayBuffer: async () => bytes }); },
    failFetch(i, memberMessage) { fetches[i].reject(Object.assign(new Error("boom"), { memberMessage })); },
    answerDecode(i) { log.decodes[i].resolve(decoded); },
    lastView() { return log.messages[log.messages.length - 1]; },
  };
}

test("the page registers its lock listener on the real resumeReview.js (one listener is enough to act on the lock)", () => {
  const h = harness();
  assert.ok(h.player, "the speech player is the page's own registry");
  // The page's lock listener is registered once when resumeReview.js loads.
  const source = read("js", "resumeReview.js");
  assert.strictEqual(source.split('window.addEventListener("ct:page-locked"').length - 1, 1, "one page-lock listener in resumeReview.js");
});

test("control: not locked, Listen plays normally from request to audio, and Pause and Resume work", async () => {
  const h = harness();
  const playing = h.player.play();
  h.answerFetch(0);
  await flush();
  h.answerDecode(0);
  await playing;
  await flush();
  assert.strictEqual(h.fetches.length, 1, "one request for the question audio");
  assert.strictEqual(h.log.starts.length, 1, "the audio starts");
  assert.strictEqual(h.player.getState().state, "playing");
  h.player.pause();
  assert.strictEqual(h.player.getState().state, "paused");
  h.player.resume();
  assert.strictEqual(h.player.getState().state, "playing");
  assert.strictEqual(h.log.stops, 0, "nothing is stopped when no lock comes");
});

test("lock during active playback: the audio stops, the decoded question is dropped, and nothing restarts", async () => {
  const h = harness();
  const playing = h.player.play();
  h.answerFetch(0);
  await flush();
  h.answerDecode(0);
  await playing;
  await flush();
  assert.strictEqual(h.log.starts.length, 1, "the question is playing");
  h.lock();
  assert.ok(h.log.stops >= 1, "the audio that is playing is stopped at the lock");
  assert.strictEqual(h.player.getState().state, "idle", "the player is idle at the lock");
  assert.strictEqual(h.player.getState().hasAudio, false, "the decoded question is dropped");
  await flush();
  assert.strictEqual(h.log.starts.length, 1, "nothing starts again by itself");
  assert.strictEqual(h.fetches.length, 1, "the lock makes no request of its own");
});

test("lock while the question is still being fetched: the late reply is not decoded or played", async () => {
  const h = harness();
  h.player.play(); // the request is on its way
  h.lock();
  h.answerFetch(0);
  await flush();
  await flush();
  assert.strictEqual(h.log.decodes.length, 0, "the late reply is not decoded");
  assert.strictEqual(h.log.starts.length, 0, "the late reply is not played");
  assert.strictEqual(h.player.getState().state, "idle", "the player stays idle");
});

test("lock while the question is still being decoded: the late decode is dropped and no audio is kept", async () => {
  const h = harness();
  const playing = h.player.play();
  h.answerFetch(0);
  await flush();
  assert.strictEqual(h.log.decodes.length, 1, "the decode is in progress");
  h.lock();
  h.answerDecode(0);
  await playing;
  await flush();
  assert.strictEqual(h.log.starts.length, 0, "the late decode is not played");
  assert.strictEqual(h.player.getState().hasAudio, false, "no decoded question is kept");
  assert.strictEqual(h.player.getState().state, "idle");
});

test("lock drops a decoded question that was kept for Replay, so Replay cannot play it after the lock", async () => {
  const h = harness();
  const playing = h.player.play();
  h.answerFetch(0);
  await flush();
  h.answerDecode(0);
  await playing;
  await flush();
  h.player.halt(); // stopped by the member, but the decoded question is kept for Replay
  assert.strictEqual(h.player.getState().hasAudio, true, "the question is kept for Replay before the lock");
  h.lock();
  h.player.replay();
  await flush();
  assert.strictEqual(h.log.starts.length, 1, "Replay after the lock starts nothing");
  assert.strictEqual(h.player.getState().hasAudio, false);
});

test("the lock says nothing to the member: the last view after it is idle with no message", async () => {
  const h = harness();
  h.player.play();
  h.answerFetch(0);
  await flush();
  h.lock();
  const view = h.lastView();
  assert.strictEqual(view.state, "idle");
  assert.strictEqual(view.message, "", "no message is shown for a lock");
});

test("after a lock, a new Listen is the member's own click: it makes a fresh request and never replays old audio", async () => {
  const h = harness();
  const playing = h.player.play();
  h.answerFetch(0);
  await flush();
  h.answerDecode(0);
  await playing;
  await flush();
  h.lock();
  const again = h.player.play();
  assert.strictEqual(h.fetches.length, 2, "the new click asks for the audio again");
  h.answerFetch(1);
  await flush();
  h.answerDecode(1);
  await again;
  await flush();
  assert.strictEqual(h.log.starts.length, 2, "the fresh audio plays once");
});

test("typed fallback regression: a failed request shows the member's message, not the raw error text", async () => {
  const h = harness();
  h.player.play();
  h.failFetch(0, "Synthetic member message for this test.");
  await flush();
  await flush();
  assert.strictEqual(h.player.getState().state, "error");
  assert.strictEqual(h.player.getState().message, "Synthetic member message for this test.");
  assert.ok(!h.player.getState().message.includes("boom"), "the raw error text is never shown");
});
