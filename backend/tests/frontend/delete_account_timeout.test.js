// "Delete my data and account" (#513): the wait for the sign-in service is bounded. If it never answers, the page stops waiting and reports the
// sign-in outcome as UNKNOWN. It never claims the sign-in account was removed, and a sign-in prompt is not treated as proof either way.
// Runs the REAL frontend/career/js/deleteAccount.js in a bare VM with stand-in page elements and a controllable timer. Fictional account only.
// Run:  node --test backend/tests/frontend/delete_account_timeout.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const source = fs.readFileSync(path.join(CAREER, "js", "deleteAccount.js"), "utf8");
const OWNER = "aaaaaaaa-0000-4000-8000-00000000000a"; // fictional member A
const OWNER_NAME = "member-a@example.invalid"; // fictional sign-in name of member A (#518)
const flush = () => new Promise((resolve) => setImmediate(resolve));

function element() {
  const handlers = {};
  return {
    hidden: false, disabled: false, value: "", textContent: "", attrs: {},
    addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    setAttribute(k, v) { this.attrs[k] = v; },
    focus() {},
    querySelectorAll: () => [], // (#515) the old dashboard's open dialogs; none in these fixtures
    fire(type) { return Promise.all((handlers[type] || []).map((fn) => fn({}))); },
  };
}

// cognito: "never" (the sign-in service does not answer), "ok" (answers at once), or "fail" (refuses)
function world(cognito) {
  const ids = ["delete-account-start-btn", "delete-account-panel", "delete-confirm-input", "delete-confirm-btn", "delete-cancel-btn", "delete-error",
    "delete-backup-btn", "delete-readable-btn", "export-profile-btn", "export-readable-btn", "step-profile", "nav-signout", "deleted-message", "step-deleted", "step-deleting"];
  const els = Object.fromEntries(ids.map((id) => [id, element()]));
  els["delete-account-panel"].hidden = true;
  els["delete-confirm-btn"].disabled = true;
  els["delete-error"].hidden = true;
  els["step-deleted"].hidden = true;
  els["step-deleting"].hidden = true; // (#515) the progress line is hidden until the erasure is confirmed
  const timers = [];
  const cleared = [];
  const log = [];
  const sandbox = {
    document: { getElementById: (id) => els[id] || null },
    window: { scrollTo() {} },
    authedFetch: async () => ({ ok: true, status: 200, json: async () => ({ deleted: true }) }),
    currentPageOwner: () => ({ sub: OWNER, username: OWNER_NAME }),
    deleteCurrentCognitoUser: () => {
      if (cognito === "never") return new Promise(() => {});
      if (cognito === "fail") return Promise.reject(new Error("NotAuthorizedException"));
      return Promise.resolve();
    },
    clearCognitoSessionKeys() {},
    lockPageWithoutReload: () => log.push("locked"),
    // A controllable timer: the test decides when a bounded wait runs out.
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: (id) => cleared.push(id),
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { els, timers, cleared, log };
}

// Types DELETE, presses the final button, and returns the pending handler.
function pressDelete(w) {
  w.els["delete-confirm-input"].value = "DELETE";
  return w.els["delete-confirm-btn"].fire("click");
}

test("a sign-in service that never answers is waited for a bounded time; then the outcome is reported as unknown, not as removed", { timeout: 5000 }, async () => {
  const w = world("never");
  const done = pressDelete(w);
  await flush();
  const bound = w.timers.find((t) => t.ms >= 5000 && t.ms <= 60000);
  assert.ok(bound, "a timer bounds the wait for the sign-in service");
  bound.fn(); // the bounded wait runs out
  await done;
  const msg = w.els["deleted-message"].textContent;
  assert.strictEqual(w.els["step-deleted"].hidden, false, "the page moves on instead of staying on Deleting...");
  assert.match(msg, /Your saved data has been permanently deleted\./);
  assert.match(msg, /couldn’t confirm whether your sign-in account was removed/);
  assert.match(msg, /does not show either way|does not show that/, "a sign-in prompt is not presented as proof");
  assert.doesNotMatch(msg, /sign-in account have been permanently deleted/, "no success claim for the sign-in account");
  assert.doesNotMatch(msg, /signed out/, "nothing is claimed about sign-out");
  assert.deepStrictEqual(w.log, ["locked"], "the page is locked, and nothing else is done");
});

test("the wait is bounded by a named constant in a reasonable range (10 to 30 seconds)", () => {
  const m = source.match(/DELETE_SIGN_IN_TIMEOUT_MS = (\d+)/);
  assert.ok(m, "the timeout is a named constant");
  assert.ok(Number(m[1]) >= 10000 && Number(m[1]) <= 30000, "between 10 and 30 seconds");
});

test("success within the bound: the timer is cleared and the full success message is shown (passing-head check)", { timeout: 5000 }, async () => {
  const w = world("ok");
  await pressDelete(w);
  assert.strictEqual(w.cleared.length, 1, "the bounded wait is cleared once the answer arrives");
  assert.match(w.els["deleted-message"].textContent, /your sign-in account have been permanently deleted/);
});

test("control: a sign-in refusal keeps the existing 'remove it by email' message, not the unknown-outcome message", { timeout: 5000 }, async () => {
  const w = world("fail");
  await pressDelete(w);
  const msg = w.els["deleted-message"].textContent;
  assert.match(msg, /We couldn’t remove your sign-in account automatically/);
  assert.doesNotMatch(msg, /did not answer in time/);
});

// #513: the outcome text carries the contact email, which has no break points. Without this rule the paragraph spills out of its box at 320 px
// (measured in the browser: scrollWidth 344 for a 320 px viewport). The rule lives in the sign-in page stylesheet, scoped to body.auth-v5.
test("the outcome text can wrap the contact email at narrow widths (overflow-wrap rule on the message, sign-in stylesheet)", () => {
  const css = fs.readFileSync(path.join(CAREER, "auth-v5.css"), "utf8");
  assert.match(css, /body\.auth-v5 #deleted-message \{ overflow-wrap: anywhere; \}/);
});
