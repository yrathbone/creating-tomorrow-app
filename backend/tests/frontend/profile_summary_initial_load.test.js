// Headline and summary during the initial profile load (#540). A load reply must not overwrite text the person has typed in a
// field, including an intentional empty edit. An untouched field takes its saved value. An older reply never replaces a newer one,
// and a reply that began before a save or clear is not applied after it. Runs the real frontend/career/js/profileBasics.js in a bare
// VM with stub elements and replies the test controls, so the test can type, save or switch accounts while a request is in flight.
// Synthetic data only; no browser needed.  Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career", "js");
const source = fs.readFileSync(path.join(FRONTEND, "profileBasics.js"), "utf8");

// A stub element: a value, listeners, and a click() that runs the click listener, as a browser would.
function element(value = "") {
  return {
    value, disabled: false, hidden: false, textContent: "", className: "", listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
    click() { return this.listeners.click(); },
  };
}

// In a browser, typing changes the value and fires the input event. A script's own write changes only the value.
function type(el, text) {
  el.value = text;
  if (el.listeners.input) el.listeners.input();
}

// A reply the test resolves or rejects by hand.
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const ok = (body) => ({ ok: true, json: async () => body });
const unauthorized = () => ({ ok: false, status: 401, json: async () => ({}) });
const state = (ctx) => JSON.parse(JSON.stringify(vm.runInContext("profileBasics", ctx)));

// Every request gets its own deferred reply, numbered in the order the page sent the requests.
function load() {
  const calls = [];
  const replies = [];
  const lock = { locked: false }; // stands in for login.js pageIsLocked()
  const els = {
    "profile-headline": element(""),
    "profile-summary": element(""),
    "profile-summary-form": element(),
    "profile-summary-save-btn": element(),
    "profile-summary-clear-btn": element(),
    "profile-summary-msg": element(),
  };
  const sandbox = {
    authedFetch: async (url, opts) => {
      calls.push({ url, opts });
      const reply = deferred();
      replies.push(reply);
      return reply.promise;
    },
    document: { getElementById: (id) => els[id] || null },
    window: { confirm: () => true },
    pageIsLocked: () => lock.locked,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { sandbox, calls, replies, els, lock };
}

const saved = (headline, summary) => ok({ display_name: null, contact_line: null, links: null, headline, summary });

test("text typed while the first load is still running is kept, and the untouched summary takes its saved value", async () => {
  const { sandbox, els, replies, calls } = load();
  const pending = sandbox.loadProfileBasics();
  type(els["profile-headline"], "My own headline");
  replies[0].resolve(saved("Saved headline", "Saved summary"));
  await pending;
  assert.strictEqual(els["profile-headline"].value, "My own headline");
  assert.strictEqual(els["profile-summary"].value, "Saved summary");
  assert.strictEqual(state(sandbox).headline, "Saved headline", "the saved state is current while the box keeps newer text");
  assert.strictEqual(state(sandbox).summary, "Saved summary");
  assert.strictEqual(calls.length, 1, "a load sends one read and no write");
  assert.ok(!calls[0].opts || !calls[0].opts.method || calls[0].opts.method === "GET");
});

test("typing in the summary keeps only the summary; the headline is still filled from the saved value", async () => {
  const { sandbox, els, replies } = load();
  const pending = sandbox.loadProfileBasics();
  type(els["profile-summary"], "My summary");
  replies[0].resolve(saved("Saved headline", "Saved summary"));
  await pending;
  assert.strictEqual(els["profile-headline"].value, "Saved headline");
  assert.strictEqual(els["profile-summary"].value, "My summary");
});

test("a field typed and then emptied while the load runs stays empty", async () => {
  const { sandbox, els, replies } = load();
  const pending = sandbox.loadProfileBasics();
  type(els["profile-headline"], "x");
  type(els["profile-headline"], "");
  replies[0].resolve(saved("Saved headline", null));
  await pending;
  assert.strictEqual(els["profile-headline"].value, "", "a deliberate empty edit is not refilled");
});

test("a repeat load does not refill a field the person deliberately emptied", async () => {
  const { sandbox, els, replies } = load();
  const first = sandbox.loadProfileBasics();
  replies[0].resolve(saved("Saved headline", "Saved summary"));
  await first;
  type(els["profile-headline"], ""); // select all and delete
  const second = sandbox.loadProfileBasics();
  replies[1].resolve(saved("Saved headline", "Saved summary"));
  await second;
  assert.strictEqual(els["profile-headline"].value, "", "the empty edit is kept");
  assert.strictEqual(els["profile-summary"].value, "Saved summary");
});

test("a repeat load refreshes the fields the person has not touched and keeps the one they have", async () => {
  const { sandbox, els, replies } = load();
  const first = sandbox.loadProfileBasics();
  replies[0].resolve(saved("First headline", "First summary"));
  await first;
  type(els["profile-summary"], "My summary");
  const second = sandbox.loadProfileBasics();
  replies[1].resolve(saved("Second headline", "Second summary"));
  await second;
  assert.strictEqual(els["profile-headline"].value, "Second headline");
  assert.strictEqual(els["profile-summary"].value, "My summary");
  assert.strictEqual(state(sandbox).summary, "Second summary");
});

test("an older load reply that arrives after a newer one does not replace it", async () => {
  const { sandbox, els, replies } = load();
  const older = sandbox.loadProfileBasics();
  const newer = sandbox.loadProfileBasics();
  replies[1].resolve(ok({ display_name: "Newer name", contact_line: null, links: null, headline: "Newer headline", summary: null }));
  await newer;
  replies[0].resolve(ok({ display_name: "Older name", contact_line: null, links: null, headline: "Older headline", summary: "Older summary" }));
  await older;
  assert.strictEqual(els["profile-headline"].value, "Newer headline");
  assert.strictEqual(state(sandbox).headline, "Newer headline");
  assert.strictEqual(state(sandbox).display_name, "Newer name");
  assert.strictEqual(els["profile-summary"].value, "");
});

test("a load reply that arrives while a save is in flight does not replace the typed text or report it as newer", async () => {
  const { sandbox, els, replies } = load();
  const first = sandbox.loadProfileBasics();
  replies[0].resolve(saved("Old headline", "Old summary"));
  await first;
  type(els["profile-headline"], "Typed headline");
  const save = els["profile-summary-save-btn"].click(); // replies[1]
  const during = sandbox.loadProfileBasics(); // replies[2], answered before the save completes
  replies[2].resolve(saved("Server headline before the save", "Server summary before the save"));
  await during;
  assert.strictEqual(els["profile-headline"].value, "Typed headline", "the typed text is still there");
  assert.strictEqual(els["profile-summary"].value, "Old summary");
  replies[1].resolve(saved("Typed headline", "Old summary"));
  await save;
  assert.strictEqual(els["profile-headline"].value, "Typed headline");
  assert.strictEqual(els["profile-summary-msg"].textContent, "Saved.", "nothing was typed after the save, so no newer-text note");
  assert.strictEqual(state(sandbox).headline, "Typed headline");
  assert.strictEqual(state(sandbox).summary, "Old summary");
});

test("a load reply that began before a save and arrives after it does not write back the older saved text", async () => {
  const { sandbox, els, replies } = load();
  const pending = sandbox.loadProfileBasics(); // replies[0]
  type(els["profile-headline"], "New headline");
  const save = els["profile-summary-save-btn"].click(); // replies[1]
  replies[1].resolve(saved("New headline", null));
  await save;
  replies[0].resolve(saved("Before the save", "Before the save"));
  await pending;
  assert.strictEqual(els["profile-headline"].value, "New headline");
  assert.strictEqual(els["profile-summary"].value, "");
  assert.strictEqual(state(sandbox).headline, "New headline");
  assert.strictEqual(state(sandbox).summary, null);
});

test("a failed load never erases text the person typed, and shows no message", async () => {
  const { sandbox, els, replies } = load();
  const pending = sandbox.loadProfileBasics();
  type(els["profile-headline"], "Typed headline");
  replies[0].reject(new Error("offline"));
  await pending;
  assert.strictEqual(els["profile-headline"].value, "Typed headline");
  assert.strictEqual(els["profile-summary-msg"].textContent, "", "a failed prefill is not reported as a failed save");
  assert.strictEqual(state(sandbox).headline, null);
});

test("an expired or unverified session on load changes nothing: typed text stays and no write is sent", async () => {
  const { sandbox, els, replies, calls } = load();
  const pending = sandbox.loadProfileBasics();
  type(els["profile-headline"], "Typed headline");
  replies[0].resolve(unauthorized());
  await pending;
  assert.strictEqual(els["profile-headline"].value, "Typed headline");
  assert.strictEqual(state(sandbox).headline, null);
  assert.strictEqual(calls.length, 1);
  assert.ok(!calls[0].opts || !calls[0].opts.method || calls[0].opts.method === "GET");
});

test("a load reply after the page was closed for another account is not applied, even when text is typed", async () => {
  const { sandbox, els, replies, lock } = load();
  const pending = sandbox.loadProfileBasics();
  type(els["profile-headline"], "Typed headline");
  lock.locked = true;
  replies[0].resolve(ok({ display_name: "Other account", contact_line: null, links: null, headline: "Other headline", summary: "Other summary" }));
  await pending;
  assert.strictEqual(els["profile-headline"].value, "Typed headline");
  assert.strictEqual(els["profile-summary"].value, "");
  assert.strictEqual(state(sandbox).headline, null);
  assert.strictEqual(state(sandbox).display_name, null);
});
