// Optional interview question speech (#506): the player rules, run in a bare VM with a MOCKED Web Audio API and a mocked
// fetch. No audio device, no network, no provider. Run:  node --test backend/tests/frontend/question_speech.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..", "..");
const SOURCE_PATH = path.join(ROOT, "frontend", "career", "js", "questionSpeech.js");
const source = fs.readFileSync(SOURCE_PATH, "utf8");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

function fakeContext(log) {
  const ctx = {
    state: "running",
    destination: { kind: "destination" },
    suspends: 0,
    resumes: 0,
    closes: 0,
    createBufferSource() {
      const node = {
        buffer: null,
        playbackRate: { value: 1 },
        onended: null,
        started: false,
        stopped: false,
        start() { this.started = true; log.starts.push(this); },
        stop() { this.stopped = true; log.stops += 1; },
        connect() {},
        disconnect() {},
      };
      log.sources.push(node);
      return node;
    },
    createGain() {
      const gain = { gain: { value: 1 }, connect() {}, disconnect() {} };
      log.gains.push(gain);
      return gain;
    },
    decodeAudioData(bytes) {
      log.decodes.push(bytes);
      if (log.decodeFail) return Promise.reject(new Error("decode failed"));
      if (log.slowDecode) {
        const pending = deferred();
        log.pendingDecodes.push(pending);
        return pending.promise;
      }
      return Promise.resolve({ duration: 1, index: log.decodes.length });
    },
    suspend() { ctx.state = "suspended"; ctx.suspends += 1; return Promise.resolve(); },
    resume() { ctx.state = "running"; ctx.resumes += 1; return Promise.resolve(); },
    close() { ctx.closes += 1; return Promise.resolve(); },
  };
  return ctx;
}

// opts.auto: fetchAudio resolves at once with bytes. Otherwise each call waits for the test to resolve it.
function load(opts = {}) {
  const log = {
    sources: [], starts: [], stops: 0, gains: [], decodes: [], contexts: 0, fetches: [], decodeFail: !!opts.decodeFail,
    slowDecode: !!opts.slowDecode, pendingDecodes: [],
  };
  const sandbox = { AudioContext: function () {} };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  const api = sandbox.QuestionSpeech;
  let latestContext = null;
  const registry = api.createSpeechRegistry({
    createContext: () => {
      log.contexts += 1;
      latestContext = fakeContext(log);
      return latestContext;
    },
    fetchAudio: (questionId) => {
      if (opts.fetchFails) return Promise.reject(opts.fetchFails);
      if (opts.auto) {
        log.fetches.push({ questionId });
        return Promise.resolve(new ArrayBuffer(8));
      }
      const pending = deferred();
      log.fetches.push({ questionId, pending });
      return pending.promise;
    },
  });
  return { api, registry, log, ctx: () => latestContext };
}

const view = (list) => list[list.length - 1];

test("nothing is fetched, decoded or played until the member presses Listen", async () => {
  const { registry, log } = load({ auto: true });
  const states = [];
  registry.create("q1", (s) => states.push(s));
  await Promise.resolve();
  assert.strictEqual(log.fetches.length, 0);
  assert.strictEqual(log.contexts, 0);
  assert.strictEqual(log.starts.length, 0);
  assert.strictEqual(states.length, 0);
});

test("Listen fetches once, decodes once, starts one source and reports playing", async () => {
  const { registry, log } = load({ auto: true });
  const states = [];
  const player = registry.create("q1", (s) => states.push(s));
  await player.play();
  assert.deepStrictEqual(log.fetches.map((f) => f.questionId), ["q1"]);
  assert.strictEqual(log.decodes.length, 1);
  assert.strictEqual(log.starts.length, 1);
  assert.strictEqual(view(states).state, "playing");
  assert.strictEqual(log.contexts, 1);
});

test("a second press while the audio is loading does not fetch again", async () => {
  const { registry, log } = load();
  const player = registry.create("q1", () => {});
  const first = player.play();
  const second = player.play();
  assert.strictEqual(log.fetches.length, 1);
  log.fetches[0].pending.resolve(new ArrayBuffer(8));
  await Promise.all([first, second]);
  assert.strictEqual(log.starts.length, 1);
});

test("pause suspends the context, resume continues it, and neither starts a new source", async () => {
  const { registry, log, ctx } = load({ auto: true });
  const player = registry.create("q1", () => {});
  await player.play();
  await player.pause();
  assert.strictEqual(player.getState().state, "paused");
  assert.strictEqual(ctx().suspends, 1);
  await player.resume();
  assert.strictEqual(player.getState().state, "playing");
  assert.strictEqual(ctx().resumes, 1);
  assert.strictEqual(log.starts.length, 1);
});

test("Replay plays the kept audio again without a second fetch", async () => {
  const { registry, log } = load({ auto: true });
  const player = registry.create("q1", () => {});
  await player.play();
  log.sources[0].onended();
  assert.strictEqual(player.getState().state, "ended");
  assert.strictEqual(player.getState().hasAudio, true);
  await player.replay();
  assert.strictEqual(log.starts.length, 2);
  assert.strictEqual(log.fetches.length, 1);
  assert.strictEqual(log.decodes.length, 1);
});

test("mute silences the gain, and speed changes only among the approved values", async () => {
  const { registry, log } = load({ auto: true });
  const player = registry.create("q1", () => {});
  player.toggleMute();
  await player.play();
  assert.strictEqual(log.gains[0].gain.value, 0, "mute set before play applies to the first source");
  player.toggleMute();
  assert.strictEqual(log.gains[0].gain.value, 1, "unmute applies to the live source");
  player.setSpeed(1.25);
  assert.strictEqual(log.sources[0].playbackRate.value, 1.25);
  assert.strictEqual(player.setSpeed(2), 1.25, "an unapproved speed is refused");
  assert.strictEqual(log.sources[0].playbackRate.value, 1.25);
});

test("speed chosen while idle carries into the next source", async () => {
  const { registry, log } = load({ auto: true });
  const player = registry.create("q1", () => {});
  player.setSpeed(0.75);
  await player.play();
  assert.strictEqual(log.sources[0].playbackRate.value, 0.75);
});

test("a reply that arrives after Stop-all is dropped unplayed and nothing is kept", async () => {
  const { registry, log } = load();
  const player = registry.create("q1", () => {});
  const playing = player.play();
  registry.cancelAll();
  log.fetches[0].pending.resolve(new ArrayBuffer(8));
  await playing;
  assert.strictEqual(log.decodes.length, 0);
  assert.strictEqual(log.starts.length, 0);
  assert.strictEqual(player.getState().state, "idle");
  assert.strictEqual(player.getState().hasAudio, false);
});

test("a reply that arrives after the page's players are disposed is dropped unplayed", async () => {
  const { registry, log } = load();
  const player = registry.create("q1", () => {});
  const playing = player.play();
  registry.disposeAll();
  log.fetches[0].pending.resolve(new ArrayBuffer(8));
  await playing;
  assert.strictEqual(log.starts.length, 0);
  await player.play();
  assert.strictEqual(log.fetches.length, 1, "a disposed player never fetches again");
});

test("a reply stopped while it is being decoded is not played", async () => {
  const { registry, log } = load({ auto: true, slowDecode: true });
  const player = registry.create("q1", () => {});
  const playing = player.play();
  await new Promise((resolve) => setImmediate(resolve));  // the fetch has resolved; decoding is in progress
  assert.strictEqual(log.pendingDecodes.length, 1);
  registry.cancelAll();
  log.pendingDecodes[0].resolve({ duration: 1 });
  await playing;
  assert.strictEqual(log.starts.length, 0);
  assert.strictEqual(player.getState().hasAudio, false);
});

test("starting a second question stops the first, which keeps its audio for Replay", async () => {
  const { registry, log } = load({ auto: true });
  const first = registry.create("q1", () => {});
  const second = registry.create("q2", () => {});
  await first.play();
  await second.play();
  assert.strictEqual(log.sources[0].stopped, true);
  assert.strictEqual(first.getState().state, "idle");
  assert.strictEqual(first.getState().hasAudio, true);
  assert.strictEqual(second.getState().state, "playing");
  await first.play();
  assert.strictEqual(log.fetches.length, 2, "the first question was not fetched again");
  assert.strictEqual(log.starts.length, 3);
});

test("a late end event from a stopped source does not report the question as finished", async () => {
  const { registry, log } = load({ auto: true });
  const first = registry.create("q1", () => {});
  const second = registry.create("q2", () => {});
  await first.play();
  const stopped = log.sources[0];
  await second.play();
  if (stopped.onended) stopped.onended();
  assert.notStrictEqual(first.getState().state, "ended");
});

test("Stop-all drops the kept audio, so the next Listen fetches again", async () => {
  const { registry, log } = load({ auto: true });
  const player = registry.create("q1", () => {});
  await player.play();
  log.sources[0].onended();
  registry.cancelAll();
  assert.strictEqual(player.getState().hasAudio, false);
  await player.play();
  assert.strictEqual(log.fetches.length, 2);
});

test("a member-facing message from the server is shown, and raw error text never is", async () => {
  const served = Object.assign(new Error("speech unavailable"), { memberMessage: "Read it on the screen instead." });
  const { registry } = load({ fetchFails: served });
  const player = registry.create("q1", () => {});
  await player.play();
  assert.strictEqual(player.getState().state, "error");
  assert.strictEqual(player.getState().message, "Read it on the screen instead.");

  const raw = load({ fetchFails: new TypeError("secret internals: token abc") });
  const other = raw.registry.create("q1", () => {});
  await other.play();
  assert.strictEqual(other.getState().message, raw.api.FALLBACK_MESSAGE);
  assert.doesNotMatch(other.getState().message, /secret|token/);
});

test("audio the browser cannot decode falls back to the plain message", async () => {
  const { registry } = load({ auto: true, decodeFail: true });
  const player = registry.create("q1", () => {});
  await player.play();
  assert.strictEqual(player.getState().state, "error");
  assert.strictEqual(player.getState().message, load().api.FALLBACK_MESSAGE);
});

test("the page shares one audio context and releases it when the page's players are disposed", async () => {
  const { registry, log } = load({ auto: true });
  const a = registry.create("q1", () => {});
  const b = registry.create("q2", () => {});
  await a.play();
  await b.play();
  assert.strictEqual(log.contexts, 1, "one shared context for the page");
  const closed = log.contexts;
  registry.disposeAll();
  assert.strictEqual(closed, 1);
  const again = registry.create("q3", () => {});
  await again.play();
  assert.strictEqual(log.contexts, 2, "a new context is made only when audio is next wanted");
});

test("support is reported only where the Web Audio API and fetch both exist", () => {
  const supported = { AudioContext: function () {}, fetch: () => {} };
  supported.window = supported;
  vm.createContext(supported);
  vm.runInContext(source, supported);
  assert.strictEqual(supported.QuestionSpeech.isSupported(), true);

  const bare = {};
  bare.window = bare;
  vm.createContext(bare);
  vm.runInContext(source, bare);
  assert.strictEqual(bare.QuestionSpeech.isSupported(), false);
});
