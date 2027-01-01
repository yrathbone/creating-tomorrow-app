// Bounded speech waits (#607): a pending availability check, a Stop the browser never confirms, a Stop that throws, late answers,
// account lock, owner handoff, close and reopen, and permission or device refusal. Runs the real frontend/career/js/voiceAnswer.js in a
// VM with a MOCKED recognizer and FAKE timers that fire only when the test says so. No microphone, no audio, no network.
// Run:  node --test backend/tests/frontend/voice_bounded_settle.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..", "..");
const SOURCE = fs.readFileSync(path.join(ROOT, "frontend", "career", "js", "voiceAnswer.js"), "utf8");

// Fake timers: nothing runs until fire() is called. Cleared timers never fire.
function makeTimers() {
  const pending = [];
  return {
    set(fn, ms) { const h = { fn, ms, cleared: false, fired: false }; pending.push(h); return h; },
    clear(h) { if (h) h.cleared = true; },
    fire(ms) {
      const list = pending.splice(0);
      const keep = [];
      for (const h of list) {
        if (h.cleared || h.fired) continue;
        if (ms === undefined || h.ms === ms) { h.fired = true; h.fn(); } else keep.push(h);
      }
      pending.push(...keep);
    },
    live() { return pending.filter((h) => !h.cleared && !h.fired).map((h) => h.ms); },
  };
}

// A recognizer that behaves like a browser only where the test says: start() may throw or report an error, stop() may throw, and
// nothing ends the session unless the test calls onend. Every instance is kept in log.instances.
function fakeSR(opts = {}) {
  const log = { instances: [], starts: 0 };
  function SR() {
    const rec = {
      lang: "", continuous: false, interimResults: false, processLocally: undefined,
      started: 0, stopped: 0, aborted: 0, onresult: null, onerror: null, onend: null,
      start() {
        rec.started += 1; log.starts += 1;
        if (opts.startThrows) throw new Error("start failed");
        if (opts.startError) rec.onerror({ error: opts.startError });
      },
      stop() { rec.stopped += 1; if (opts.stopThrows) throw new Error("stop failed"); },
      abort() { rec.aborted += 1; },
    };
    log.instances.push(rec);
    return rec;
  }
  SR.available = () => Promise.resolve("available");
  SR.install = () => Promise.resolve(true);
  SR.log = log;
  return SR;
}

function load(opts = {}) {
  const timers = makeTimers();
  const sandbox = opts.noTimers ? {} : {
    setTimeout: (fn, ms) => timers.set(fn, ms),
    clearTimeout: (h) => timers.clear(h),
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: "voiceAnswer.js" });
  return { VA: sandbox.VoiceAnswer, timers };
}

// One controller bound to a fake page. page.open and page.shown are the lock and card-visibility inputs the real page passes in.
function controller(VA, SR, extra = {}) {
  const page = { open: true, shown: true };
  const states = [];
  const heard = [];
  const c = VA.createVoiceInput(Object.assign({
    SR,
    lang: "en-US",
    onState: (state, message) => states.push([state, message]),
    onFinal: (text) => heard.push(text),
    isPageCurrent: () => page.open,
    isShown: () => page.shown,
  }, extra));
  return { c, page, states, heard };
}

const last = (states) => states[states.length - 1];

// ---- the committed gate and the copy of the busy states ----------------------------------------------------------------------

test("the pilot gate stays off in the committed source (#607 changes no activation)", () => {
  assert.strictEqual(SOURCE.split("var PILOT_VOICE_INPUT_ENABLED = false;").length - 1, 1, "exactly one false gate");
  assert.strictEqual(SOURCE.split("var PILOT_VOICE_INPUT_ENABLED = true;").length - 1, 0, "never on in the source");
  const { VA } = load();
  assert.strictEqual(VA.isVoiceInputEnabled(), false);
});

test("Continue's busy sentence names the step the member can take in each state", () => {
  const { VA } = load();
  const SR = fakeSR();
  const { c } = controller(VA, SR);
  c.beginStart();
  assert.match(c.busyMessage(), /^Cancel the speech check, then review your answer\.$/, "checking");
  c.cancel({ quiet: true });
  c.start();
  assert.match(c.busyMessage(), /^Stop the microphone, then review your answer\.$/, "listening");
  c.stop();
  assert.match(c.busyMessage(), /^Wait for the microphone to stop, then review your answer\.$/, "stopping");
});

// ---- availability check: hang, cancel, late answer ----------------------------------------------------------------------

test("a check the browser never answers is cancelled after the bound, says so, and a late answer starts nothing", () => {
  const { VA, timers } = load();
  const SR = fakeSR();
  const { c, states } = controller(VA, SR);
  const t = c.beginStart();
  assert.strictEqual(c.isBusy(), true, "checking counts as busy, so Continue waits");
  assert.strictEqual(last(states)[0], "checking");
  assert.ok(timers.live().includes(VA.CHECK_TIMEOUT_MS), "the check is bounded");
  timers.fire(VA.CHECK_TIMEOUT_MS);
  assert.strictEqual(last(states)[0], "idle");
  assert.match(last(states)[1], /took too long\. You can type your answer instead\./);
  assert.strictEqual(c.isBusy(), false, "Continue is no longer blocked");
  assert.strictEqual(c.isCurrentStart(t), false, "the late answer is refused");
  assert.strictEqual(SR.log.instances.length, 0, "no recognizer was started");
});

test("Cancel during a check ends it at once; a late answer then starts nothing and Continue is free", () => {
  const { VA } = load();
  const SR = fakeSR();
  const { c, states } = controller(VA, SR);
  const t = c.beginStart();
  c.cancel();
  assert.strictEqual(last(states)[0], "idle");
  assert.match(last(states)[1], /Speech check was cancelled\. You can type your answer instead\./);
  assert.strictEqual(c.isBusy(), false);
  assert.strictEqual(c.isCurrentStart(t), false);
  assert.strictEqual(SR.log.instances.length, 0);
});

test("Stop pressed during a check cancels the check: nothing is listening yet", () => {
  const { VA } = load();
  const { c, states } = controller(VA, fakeSR());
  c.beginStart();
  c.stop();
  assert.strictEqual(c.isBusy(), false);
  assert.match(last(states)[1], /Speech check was cancelled/);
});

test("a check answered in time still starts listening (positive control), and its bound is then cleared", () => {
  const { VA, timers } = load();
  const SR = fakeSR();
  const { c, states } = controller(VA, SR);
  const t = c.beginStart();
  assert.strictEqual(c.isCurrentStart(t), true);
  assert.strictEqual(c.start(), true);
  assert.strictEqual(SR.log.instances[0].processLocally, true);
  assert.strictEqual(last(states)[0], "listening");
  assert.ok(!timers.live().includes(VA.CHECK_TIMEOUT_MS), "the check bound was cleared");
  timers.fire(VA.CHECK_TIMEOUT_MS);
  assert.strictEqual(SR.log.instances[0].aborted, 0, "a cleared check bound does not touch the session");
  assert.strictEqual(last(states)[0], "listening");
});

// ---- Stop: hang, throw, late end and results ------------------------------------------------------------------------------

test("a Stop the browser never confirms is aborted after the bound; words heard stay; late results and end are ignored", () => {
  const { VA, timers } = load();
  const SR = fakeSR();
  const { c, states, heard } = controller(VA, SR);
  c.start();
  const rec = SR.log.instances[0];
  rec.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "I led the team." } }] });
  c.stop();
  assert.strictEqual(rec.stopped, 1);
  assert.strictEqual(last(states)[0], "stopping");
  assert.strictEqual(c.isBusy(), true, "stopping still blocks Continue");
  timers.fire(VA.STOP_TIMEOUT_MS);
  assert.strictEqual(rec.aborted, 1, "the page aborted the session");
  assert.strictEqual(last(states)[0], "review");
  assert.match(last(states)[1], /Review what was heard/);
  assert.strictEqual(c.isBusy(), false, "Continue is unblocked after a safe settle");
  const count = states.length;
  rec.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "late words" } }] });
  rec.onend();
  assert.deepStrictEqual(heard, ["I led the team."], "a late result is not appended");
  assert.strictEqual(states.length, count, "a late end writes nothing");
});

test("a Stop where stop() throws settles at once with an abort and no timer left behind", () => {
  const { VA, timers } = load();
  const SR = fakeSR({ stopThrows: true });
  const { c, states } = controller(VA, SR);
  c.start();
  const rec = SR.log.instances[0];
  c.stop();
  assert.strictEqual(rec.aborted, 1);
  assert.strictEqual(c.isBusy(), false);
  assert.strictEqual(last(states)[0], "idle", "nothing was captured, so no review prompt");
  assert.match(last(states)[1], /Listening was stopped\./);
  assert.ok(!timers.live().includes(VA.STOP_TIMEOUT_MS), "no stop bound is left running");
});

test("a Stop that was never confirmed and captured nothing says it stopped, with no review prompt", () => {
  const { VA, timers } = load();
  const SR = fakeSR();
  const { c, states } = controller(VA, SR);
  c.start();
  c.stop();
  timers.fire(VA.STOP_TIMEOUT_MS);
  assert.strictEqual(last(states)[0], "idle");
  assert.strictEqual(last(states)[1], "Listening was stopped.");
});

test("Stop is not repeated: a second Stop while stopping does not call the browser again", () => {
  const { VA } = load();
  const SR = fakeSR();
  const { c } = controller(VA, SR);
  c.start();
  c.stop();
  c.stop();
  assert.strictEqual(SR.log.instances[0].stopped, 1);
});

test("interim words during a Stop show as stopping, not as listening", () => {
  const { VA } = load();
  const SR = fakeSR();
  const { c, states } = controller(VA, SR);
  c.start();
  c.stop();
  SR.log.instances[0].onresult({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: "almost" } }] });
  assert.strictEqual(last(states)[0], "stopping");
  assert.strictEqual(last(states)[1], "Hearing: almost");
});

// ---- account lock, owner handoff, close and reopen ---------------------------------------------------------------------

test("an account lock while a check is pending writes nothing afterwards, and the late answer starts nothing", () => {
  const { VA, timers } = load();
  const SR = fakeSR();
  const { c, page, states } = controller(VA, SR);
  const t = c.beginStart();
  page.open = false;
  c.cancel({ quiet: true });
  const count = states.length;
  timers.fire(VA.CHECK_TIMEOUT_MS);
  assert.strictEqual(c.isCurrentStart(t), false);
  assert.strictEqual(states.length, count, "no state write on a locked page");
  assert.strictEqual(SR.log.instances.length, 0);
});

test("an account lock while stopping aborts the session quietly; the bound then writes nothing", () => {
  const { VA, timers } = load();
  const SR = fakeSR();
  const { c, page, states, heard } = controller(VA, SR);
  c.start();
  const rec = SR.log.instances[0];
  c.stop();
  page.open = false;
  c.cancel({ quiet: true });
  const count = states.length;
  timers.fire(VA.STOP_TIMEOUT_MS);
  rec.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "after lock" } }] });
  assert.strictEqual(rec.aborted >= 1, true, "the browser session was aborted");
  assert.strictEqual(states.length, count, "nothing is written after the lock");
  assert.deepStrictEqual(heard, [], "nothing from the locked session is kept");
  assert.strictEqual(c.isBusy(), false);
});

test("owner handoff: a second field's check ends the first field's pending check, and the first field's late answer is refused", () => {
  const { VA } = load();
  const A = controller(VA, fakeSR());
  const B = controller(VA, fakeSR());
  const tA = A.c.beginStart();
  B.c.beginStart();
  assert.match(last(A.states)[1], /Speech check was cancelled/, "A is told it was taken over");
  assert.strictEqual(A.c.isCurrentStart(tA), false);
  assert.strictEqual(B.c.isBusy(), true);
  assert.strictEqual(VA.isBusy(), true, "the page has one owner");
});

test("close while listening (quiet cancel) resets the control to idle; a reopened card starts on a fresh click, never with a stale Stop", () => {
  const { VA } = load();
  const SR = fakeSR();
  const { c, page, states } = controller(VA, SR);
  c.start();
  const first = SR.log.instances[0];
  page.shown = false;      // the card is hidden by its close button
  c.cancel({ quiet: true });
  assert.strictEqual(first.aborted, 1);
  assert.deepStrictEqual(last(states), ["idle", ""], "the control shows idle, not listening");
  assert.strictEqual(c.isBusy(), false);
  assert.strictEqual(c.canBegin(), false, "a hidden card cannot start");
  page.shown = true;       // reopened
  assert.strictEqual(c.canBegin(), true);
  assert.strictEqual(c.start(), true);
  assert.strictEqual(SR.log.instances.length, 2, "exactly one new session");
});

test("an ancestor hidden while listening ends the session and resets the control, even when the browser ends it later", () => {
  const { VA } = load();
  const SR = fakeSR();
  const { c, page, states } = controller(VA, SR);
  c.start();
  const rec = SR.log.instances[0];
  page.shown = false;
  rec.onend();
  assert.strictEqual(rec.aborted, 1);
  assert.deepStrictEqual(last(states), ["idle", ""]);
});

test("a card removed while a check is pending (dispose) refuses the answer and starts nothing", () => {
  const { VA } = load();
  const SR = fakeSR();
  const { c, states } = controller(VA, SR);
  const t = c.beginStart();
  c.dispose();
  assert.strictEqual(c.isCurrentStart(t), false);
  assert.strictEqual(c.canBegin(), false);
  assert.strictEqual(c.start(), false);
  assert.strictEqual(SR.log.instances.length, 0);
  assert.strictEqual(c.isBusy(), false);
  assert.strictEqual(last(states)[0], "idle");
});

// ---- refusals: permission, unsupported, no timers --------------------------------------------------------------------

test("permission denied is its own state with a plain message; typing stays; no session remains", () => {
  const { VA } = load();
  const SR = fakeSR({ startError: "not-allowed" });
  const { c, states } = controller(VA, SR);
  assert.strictEqual(c.start(), false);
  assert.strictEqual(last(states)[0], "denied");
  assert.match(last(states)[1], /Microphone access was blocked/);
  assert.strictEqual(c.isBusy(), false);
});

test("no speech API: the controller says so, starts nothing and leaves busy false", () => {
  const { VA } = load();
  const { c, states } = controller(VA, null);
  assert.strictEqual(c.start(), false);
  assert.strictEqual(last(states)[0], "idle");
  assert.match(last(states)[1], /not available in this browser/);
  assert.strictEqual(c.isBusy(), false);
});

test("without page timers the controller refuses to check or start: nothing runs unbounded", () => {
  const { VA } = load({ noTimers: true });
  const SR = fakeSR();
  const { c, states } = controller(VA, SR);
  assert.strictEqual(c.canBegin(), false);
  assert.strictEqual(c.start(), false);
  assert.strictEqual(SR.log.instances.length, 0);
  assert.match(last(states)[1], /could not start/);
});

test("the module exposes the bounds the tests and the page rely on", () => {
  const { VA } = load();
  assert.strictEqual(typeof VA.CHECK_TIMEOUT_MS, "number");
  assert.strictEqual(typeof VA.STOP_TIMEOUT_MS, "number");
  assert.ok(VA.CHECK_TIMEOUT_MS > 0 && VA.CHECK_TIMEOUT_MS <= 15000, "a bounded, short wait");
  assert.ok(VA.STOP_TIMEOUT_MS > 0 && VA.STOP_TIMEOUT_MS <= 10000, "a bounded, short wait");
  assert.strictEqual(typeof VA.busyMessage, "function");
});
