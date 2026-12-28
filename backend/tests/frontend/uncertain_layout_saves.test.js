// Uncertain default saves (#576). Runs the real frontend/career/js/resumeLayout.js in a bare VM with synthetic data only. The test answers each
// request by hand and fires the module's bounded waits by hand, so nothing waits in real time. A broken build fails here: it never hangs, because
// every await that could wait forever is raced against a few real milliseconds. LAYOUT_JS may name another copy (the negative controls use one).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const LAYOUT_SOURCE = fs.readFileSync(
  process.env.LAYOUT_JS || path.join(__dirname, "..", "..", "..", "frontend", "career", "js", "resumeLayout.js"),
  "utf8",
);

const settle = () => new Promise((resolve) => setImmediate(resolve));
const plain = (value) => JSON.parse(JSON.stringify(value));
const LOST = () => new Error("Failed to fetch");

// Resolves { timedOut: true } when the promise has not settled within `ms` real milliseconds. A held or unanswered save reports that way.
const within = (promise, ms = 60) => Promise.race([
  promise.then((value) => ({ value })),
  new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), ms)),
]);

function layoutWorld() {
  const state = { requests: [], timers: [] };
  const sandbox = {
    // No menus on this page: the module's own DOM work finds nothing and does nothing.
    document: { getElementById: () => null, querySelectorAll: () => [], activeElement: null },
    resumesLoaded: false,
    pageIsLocked: () => false,
    authedFetch(url, opts) {
      return new Promise((resolve, reject) => {
        state.requests.push({
          url,
          method: (opts && opts.method) || "GET",
          respond(status, body) { resolve({ ok: status >= 200 && status < 300, status, json: async () => body }); },
          fail(err) { reject(err); },
        });
      });
    },
    // The module's bounded waits. Nothing fires until the test fires it.
    setTimeout(fn, ms) {
      const timer = { fn, ms, cleared: false };
      state.timers.push(timer);
      return timer;
    },
    clearTimeout(timer) { if (timer) timer.cleared = true; },
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(LAYOUT_SOURCE, sandbox);
  vm.runInContext("preferredLayoutRevision = 0; // a page that has loaded the saved layout and its revision (#580)", sandbox);
  return {
    state,
    sandbox,
    pref: () => vm.runInContext("preferredResumeLayout", sandbox),
    // Fires every bounded wait that is still open, as if its time had run out. Returns how many there were.
    fireWaits() {
      const live = state.timers.filter((t) => !t.cleared);
      for (const t of live) { t.cleared = true; t.fn(); }
      return live.length;
    },
  };
}

const putsOf = (w) => w.state.requests.filter((r) => r.method === "PUT");
const getsOf = (w) => w.state.requests.filter((r) => r.method === "GET");
// A held save is answered at once, without a request, and says so: it is unresolved, never a plain success.
const isHeld = (r) => !r.timedOut && r.value && r.value.ok === false && r.value.unresolved === true;

test("(#576) a default save whose reply was lost holds the next default change, in both directions", async () => {
  for (const [lostLayout, nextLayout] of [["modern", "traditional"], ["traditional", "modern"]]) {
    const w = layoutWorld();
    const lost = w.sandbox.savePreferredLayout(lostLayout, null);
    w.state.requests[0].fail(LOST());
    const lostResult = plain(await lost);
    assert.strictEqual(lostResult.ok, false);
    assert.strictEqual(lostResult.unresolved, true, "a lost reply is reported as not confirmed, not as a plain failure");
    assert.match(lostResult.message, /couldn’t confirm/i);
    await settle();
    const next = w.sandbox.savePreferredLayout(nextLayout, null);
    const nextResult = await within(next);
    assert.strictEqual(putsOf(w).length, 1, `${nextLayout} is not sent while ${lostLayout} may still be committed (#576)`);
    assert.ok(isHeld(nextResult), `the later ${nextLayout} tap is held and says so`);
  }
});

test("(#576) a read-back that shows the old default does not release a held default change", async () => {
  const w = layoutWorld();
  const lost = w.sandbox.savePreferredLayout("modern", null);
  w.state.requests[0].fail(LOST());
  await lost;
  await settle();
  // The read answers the old default: that is not proof the Modern save will never commit.
  getsOf(w)[0].respond(200, { layout: "classic" });
  await settle();
  const next = w.sandbox.savePreferredLayout("traditional", null);
  const nextResult = await within(next);
  assert.strictEqual(putsOf(w).length, 1, "a read never releases a held save");
  assert.ok(isHeld(nextResult));
});

test("(#576) a server error after a default save is not a refusal: it is not confirmed, and the next change is held", async () => {
  const w = layoutWorld();
  const save = w.sandbox.savePreferredLayout("modern", null);
  w.state.requests[0].respond(500, { detail: "Synthetic server error." });
  const result = plain(await save);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.unresolved, true, "a server error may come after the save was committed");
  assert.match(result.message, /did not confirm/i);
  await settle();
  const next = w.sandbox.savePreferredLayout("traditional", null);
  const nextResult = await within(next);
  assert.strictEqual(putsOf(w).length, 1, "nothing is sent after an uncertain server error");
  assert.ok(isHeld(nextResult));
});

test("control (#576): a definite refusal (409) is not held: the next default change is sent at once and saved", async () => {
  const w = layoutWorld();
  const save = w.sandbox.savePreferredLayout("modern", null);
  w.state.requests[0].respond(409, { detail: "Synthetic refusal." });
  assert.deepStrictEqual(plain(await save), { ok: false, message: "Synthetic refusal." }, "the refusal is reported as before");
  const next = w.sandbox.savePreferredLayout("traditional", null);
  await settle();
  assert.strictEqual(putsOf(w).length, 2, "a refusal saved nothing, so the next change is sent");
  putsOf(w)[1].respond(200, { layout: "traditional" });
  assert.deepStrictEqual(plain(await next), { ok: true, layout: "traditional" });
  assert.strictEqual(w.pref(), "traditional");
});

test("control (#576): a normal default save is sent and confirmed, and the next change follows it", async () => {
  const w = layoutWorld();
  const first = w.sandbox.savePreferredLayout("modern", null);
  await settle();
  w.state.requests[0].respond(200, { layout: "modern" });
  assert.deepStrictEqual(plain(await first), { ok: true, layout: "modern" });
  const second = w.sandbox.savePreferredLayout("traditional", null);
  await settle();
  assert.strictEqual(putsOf(w).length, 2);
  putsOf(w)[1].respond(200, { layout: "traditional" });
  assert.deepStrictEqual(plain(await second), { ok: true, layout: "traditional" });
});

test("(#576) a stalled default save is bounded: its tap and the taps behind it report not confirmed, and nothing else is sent", async () => {
  const w = layoutWorld();
  const first = w.sandbox.savePreferredLayout("modern", null);
  const second = w.sandbox.savePreferredLayout("traditional", null);
  const fired = w.fireWaits();
  assert.ok(fired >= 1, "the page has bounded waits, so a stall cannot hold the page forever");
  const firstResult = await within(first);
  const secondResult = await within(second);
  assert.strictEqual(putsOf(w).length, 1, "Traditional is not sent while Modern is unanswered (#576)");
  assert.ok(!firstResult.timedOut && firstResult.value.unresolved === true, "the stalled tap reports that it is not confirmed yet");
  assert.ok(!secondResult.timedOut && secondResult.value.unresolved === true, "the tap behind it reports that it is not confirmed yet");
  assert.match(firstResult.value.message, /not confirmed/i);
  assert.strictEqual(w.pref(), "classic", "nothing is shown as saved");
});

test("(#576) a late answer to a stalled save is applied, and only then is the next change sent", async () => {
  const w = layoutWorld();
  const first = w.sandbox.savePreferredLayout("modern", null);
  w.fireWaits();
  await within(first);
  // The stalled reply arrives later and names Modern: it is a definite answer, so it is applied and releases the hold.
  w.state.requests[0].respond(200, { layout: "modern" });
  await settle();
  assert.strictEqual(w.pref(), "modern", "a late, definite answer is applied");
  const third = w.sandbox.savePreferredLayout("traditional", null);
  await settle();
  assert.strictEqual(putsOf(w).length, 2, "after the late answer the next change is sent");
  putsOf(w)[1].respond(200, { layout: "traditional" });
  assert.deepStrictEqual(plain(await third), { ok: true, layout: "traditional" });
});

test("(#576) a late answer to a stalled save is reported to the tap that was given up on", async () => {
  const w = layoutWorld();
  const reports = [];
  const first = w.sandbox.savePreferredLayout("modern", null, (late) => reports.push(plain(late)));
  w.fireWaits();
  assert.ok(!(await within(first)).timedOut);
  assert.deepStrictEqual(reports, [], "nothing is reported before the late answer");
  w.state.requests[0].respond(200, { layout: "modern" });
  await settle();
  assert.deepStrictEqual(reports, [{ ok: true, layout: "modern" }], "the late answer is reported to its own tap");
});

// (#577) This replaces the #576 control that read a 503 as a refusal. The schema guard's 503 is raised before a write, but the page cannot tell it
// from a proxy or gateway 503 that may come after a commit, and no machine-readable marker proves it. So every 503 is uncertain, as the 500 is.
test("(#577) a 503 is not read as a refusal, whatever its body: the save is not confirmed and the next default change is held, not sent", async () => {
  for (const body of [{ detail: "The preferred resume layout is not available yet: the database upgrade has not been applied." }, "<html>Service Unavailable</html>"]) {
    const w = layoutWorld();
    const save = w.sandbox.savePreferredLayout("modern", null);
    w.state.requests[0].respond(503, body);
    const result = plain(await save);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.unresolved, true, "a 503 is not a refusal: the outcome is not known");
    assert.match(result.message, /may or may not have been saved/);
    await settle();
    const next = w.sandbox.savePreferredLayout("traditional", null);
    const nextResult = await within(next);
    assert.strictEqual(putsOf(w).length, 1, "nothing is sent after a 503 that is not proven to be a refusal");
    assert.ok(isHeld(nextResult), "the later default change is held and says so");
  }
});

// (#577) The copy never tells the member that reloading makes a new change safe. Reload clears this page's wait, so the copy must say so.
test("(#577) no default-save message says that reloading makes a new change safe, and each one says what reloading does", async () => {
  const messages = [];
  const lost = layoutWorld();
  const lostSave = lost.sandbox.savePreferredLayout("modern", null);
  lost.state.requests[0].fail(LOST());
  messages.push(plain(await lostSave).message);
  await settle();
  const held = await within(lost.sandbox.savePreferredLayout("traditional", null));
  messages.push(held.value.message);
  for (const status of [500, 503]) {
    const w = layoutWorld();
    const save = w.sandbox.savePreferredLayout("modern", null);
    w.state.requests[0].respond(status, { detail: "Synthetic." });
    messages.push(plain(await save).message);
  }
  const stalled = layoutWorld();
  const stalledSave = stalled.sandbox.savePreferredLayout("modern", null);
  stalled.fireWaits();
  messages.push(plain(await stalledSave).message);
  assert.strictEqual(messages.length, 5);
  for (const message of messages) {
    assert.match(message, /Reloading the page shows the saved default, but it cannot confirm this change/, message);
    assert.match(message, /reloading does not make a new change safe/, message);
    assert.match(message, /wait for the server/, message);
    assert.doesNotMatch(message, /Reload the page to check|before changing it again/, message);
  }
});

test("(#576) the Make default button shows a late answer in its message, and a late answer moves no focus", async () => {
  const timers = [];
  const requests = [];
  const button = {
    dataset: { layoutDefault: "menu", layoutMsg: "msg" }, disabled: false, focusCount: 0, handler: null,
    addEventListener(type, fn) { if (type === "click") this.handler = fn; },
    focus() { this.focusCount += 1; },
  };
  const select = { value: "modern" };
  const msg = { hidden: true, textContent: "" };
  const elements = { menu: select, msg };
  const doc = { activeElement: button, getElementById: (id) => elements[id] || null, querySelectorAll: () => [button] };
  const sandbox = {
    document: doc,
    resumesLoaded: false,
    pageIsLocked: () => false,
    authedFetch(url, opts) {
      return new Promise((resolve, reject) => requests.push({ method: (opts && opts.method) || "GET", resolve, reject }));
    },
    setTimeout(fn, ms) { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimeout(t) { if (t) t.cleared = true; },
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(LAYOUT_SOURCE, sandbox);
  vm.runInContext("preferredLayoutRevision = 0; // a page that has loaded the saved layout and its revision (#580)", sandbox);
  const tap = button.handler();
  // The reply stalls: the bounded wait runs out.
  for (const t of timers) if (!t.cleared) { t.cleared = true; t.fn(); }
  assert.ok(!(await within(tap)).timedOut, "the tap is answered once its bound runs out");
  assert.match(msg.textContent, /not confirmed/i, "the tap says the save is not confirmed yet");
  assert.strictEqual(button.disabled, false, "the button is usable again");
  assert.strictEqual(button.focusCount, 1, "focus returns to the button once, after the tap's own answer");
  // The stalled reply arrives later and names Modern.
  requests[0].resolve({ ok: true, status: 200, json: async () => ({ layout: "modern" }) });
  await settle();
  assert.strictEqual(vm.runInContext("preferredResumeLayout", sandbox), "modern", "the late, definite answer is applied");
  assert.strictEqual(msg.textContent, "Saved. Your resumes will start on Modern from now on.", "the late answer replaces the message");
  assert.strictEqual(button.focusCount, 1, "a late answer moves no focus");
});
