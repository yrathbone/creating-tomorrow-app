// Headline and summary: the person's newer text is kept while a save or clear is in flight (#528), and a reply for an account the
// page has left is never shown (two-account case). Runs the real frontend/career/js/profileBasics.js in a bare VM with stub
// elements and a controllable authedFetch - no browser needed. Synthetic data only.  Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career", "js");
const source = fs.readFileSync(path.join(FRONTEND, "profileBasics.js"), "utf8");

// A stub element: a value, a disabled flag, listeners and a click() that runs the click listener, as a browser would.
function element(value = "") {
  return {
    value, disabled: false, hidden: false, textContent: "", className: "", listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
    click() { return this.listeners.click(); },
  };
}

// A reply the test resolves by hand, so the test can type or switch accounts while a request is in flight.
function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

const ok = (body) => ({ ok: true, json: async () => body });

function load(fetchImpl) {
  const calls = [];
  const lock = { locked: false }; // stands in for login.js pageIsLocked(): true once the page is closed for an account change
  const els = {
    "profile-headline": element(""),
    "profile-summary": element(""),
    "profile-summary-form": element(),
    "profile-summary-save-btn": element(),
    "profile-summary-clear-btn": element(),
    "profile-summary-msg": element(),
  };
  const sandbox = {
    authedFetch: async (url, opts) => { calls.push({ url, opts }); return fetchImpl(url, opts); },
    document: { getElementById: (id) => els[id] || null },
    window: { confirm: () => true },
    pageIsLocked: () => lock.locked,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { sandbox, calls, els, lock };
}

const state = (ctx) => JSON.parse(JSON.stringify(vm.runInContext("profileBasics", ctx)));
const setState = (ctx, value) => vm.runInContext(`profileBasics = ${JSON.stringify(value)}`, ctx);

test("load fills both fields even when the box holds text from an earlier session (no carry-over between accounts)", async () => {
  const { sandbox, els } = load(async () => ok({ headline: "Second account headline", summary: null }));
  els["profile-headline"].value = "Typed by the first account";
  els["profile-summary"].value = "Also from the first account";
  await sandbox.loadProfileBasics();
  assert.strictEqual(els["profile-headline"].value, "Second account headline");
  assert.strictEqual(els["profile-summary"].value, "");
});

test("text typed while a save is in flight is kept; the saved text does not replace it", async () => {
  const reply = deferred();
  const { sandbox, els, calls } = load(() => reply.promise);
  els["profile-headline"].value = "Data analyst";
  els["profile-summary"].value = "Old summary";

  const pending = els["profile-summary-save-btn"].click();
  els["profile-headline"].value = "Data analyst and coach"; // typed after the save was sent
  assert.deepStrictEqual(JSON.parse(calls[0].opts.body), { headline: "Data analyst", summary: "Old summary" });

  reply.resolve(ok({ headline: "Data analyst", summary: "Old summary" }));
  await pending;

  assert.strictEqual(els["profile-headline"].value, "Data analyst and coach", "the newer text is still in the box");
  assert.strictEqual(els["profile-summary"].value, "Old summary", "an unchanged field takes the saved value");
  assert.strictEqual(state(sandbox).headline, "Data analyst", "the saved value is what the page now holds as saved");
  assert.match(els["profile-summary-msg"].textContent, /Saved\. Your newer text is still in the box and is not saved yet\./);
  assert.strictEqual(els["profile-summary-msg"].hidden, false);
  assert.strictEqual(els["profile-summary-save-btn"].disabled, false);
});

test("a save with nothing typed afterwards shows the trimmed saved value and the plain saved message", async () => {
  const { sandbox, els } = load(() => ({ ok: true, json: async () => ({ headline: "Data analyst", summary: "Two\nlines" }) }));
  els["profile-headline"].value = "  Data analyst  ";
  els["profile-summary"].value = "Two\nlines";
  await els["profile-summary-save-btn"].click();
  assert.strictEqual(els["profile-headline"].value, "Data analyst");
  assert.strictEqual(els["profile-summary"].value, "Two\nlines");
  assert.strictEqual(els["profile-summary-msg"].textContent, "Saved.");
  assert.strictEqual(state(sandbox).summary, "Two\nlines");
});

test("a clear that lands while newer text is in the box keeps that text and does not say it is saved", async () => {
  const reply = deferred();
  const { sandbox, els, calls } = load(() => reply.promise);
  setState(sandbox, { display_name: null, contact_line: null, links: null, headline: "Old headline", summary: "Old summary" });
  els["profile-headline"].value = "Old headline";
  els["profile-summary"].value = "Old summary";

  const pending = els["profile-summary-clear-btn"].click();
  els["profile-headline"].value = "A new headline";
  assert.deepStrictEqual(JSON.parse(calls[0].opts.body), { clear: true });

  reply.resolve(ok({ headline: null, summary: null }));
  await pending;

  assert.strictEqual(els["profile-headline"].value, "A new headline");
  assert.strictEqual(els["profile-summary"].value, "", "the unchanged summary is cleared");
  assert.strictEqual(state(sandbox).headline, null);
  assert.strictEqual(state(sandbox).summary, null);
  assert.strictEqual(els["profile-summary-msg"].textContent, "Removed. Your newer text is still in the box and is not saved yet.");
});

test("a save reply that arrives after the page was closed for another account is not shown, kept or reported", async () => {
  const reply = deferred();
  const { sandbox, els, lock } = load(() => reply.promise);
  setState(sandbox, { display_name: null, contact_line: null, links: null, headline: "First account headline", summary: null });
  els["profile-headline"].value = "First account headline";
  els["profile-summary"].value = "";

  const pending = els["profile-summary-save-btn"].click();
  els["profile-headline"].value = "Typed before the switch";
  lock.locked = true; // the sign-in changed while the request was in flight
  reply.resolve(ok({ headline: "First account headline, edited", summary: "Saved for the first account" }));
  await pending;

  assert.strictEqual(state(sandbox).headline, "First account headline", "the other reply is not applied to the page");
  assert.strictEqual(state(sandbox).summary, null);
  assert.strictEqual(els["profile-headline"].value, "Typed before the switch", "the box is not rewritten after the switch");
  assert.strictEqual(els["profile-summary-msg"].hidden, true, "no message is shown for a reply the page no longer owns");
  assert.strictEqual(els["profile-summary-save-btn"].disabled, false, "the buttons are released");
});

test("a failed request after the page was closed reports nothing: it is not a failed save of this account", async () => {
  const reply = deferred();
  const { sandbox, els, lock } = load(() => reply.promise);
  const pending = els["profile-summary-save-btn"].click();
  lock.locked = true;
  reply.resolve({ ok: false, status: 503, json: async () => ({ detail: "Our tools are busy right now." }) });
  await pending;
  assert.strictEqual(els["profile-summary-msg"].hidden, true);
  assert.strictEqual(state(sandbox).headline, null);
});

test("a network error while the page is still open keeps the typed text and shows the plain sentence", async () => {
  const { els } = load(async () => { throw new Error("offline"); });
  els["profile-headline"].value = "Typed";
  await els["profile-summary-save-btn"].click();
  assert.strictEqual(els["profile-headline"].value, "Typed");
  assert.match(els["profile-summary-msg"].textContent, /What you typed is still here/);
  assert.ok(!/offline/.test(els["profile-summary-msg"].textContent));
});

test("a load reply that arrives after the page was closed for another account is not applied", async () => {
  const reply = deferred();
  const { sandbox, els, lock } = load(() => reply.promise);
  const pending = sandbox.loadProfileBasics();
  lock.locked = true;
  reply.resolve(ok({ display_name: "First account", headline: "First account headline", summary: "Private summary" }));
  await pending;
  assert.strictEqual(state(sandbox).headline, null);
  assert.strictEqual(state(sandbox).display_name, null);
  assert.strictEqual(els["profile-headline"].value, "");
  assert.strictEqual(els["profile-summary"].value, "");
});
