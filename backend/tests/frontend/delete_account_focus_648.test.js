// (#648) "Keep my account" returns keyboard focus to the control that opened the deletion panel, but only when that control is still on the
// page and usable, the dashboard is shown, and the page is not locked. Runs frontend/career/js/deleteAccount.js in a bare VM with stand-in
// page elements (the same approach as delete_account.test.js). Synthetic data only. Browser evidence for the same rules is kept outside this suite.
// Run:  node --test backend/tests/frontend/delete_account_focus_648.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const source = fs.readFileSync(path.join(CAREER, "js", "deleteAccount.js"), "utf8");
const OPENER = "delete-account-start-btn";
const CANCEL = "delete-cancel-btn";
const PANEL = "delete-account-panel";

// opts.locked: the page is locked. opts.hangDelete: the erasure request never answers (a deletion is in progress).
function makePage(opts = {}) {
  const state = { focused: [], locked: !!opts.locked };
  const ids = [OPENER, PANEL, "delete-confirm-input", "delete-confirm-btn", CANCEL, "delete-error", "delete-backup-btn", "delete-readable-btn",
    "export-profile-btn", "export-readable-btn", "step-profile", "nav-signout", "deleted-message", "step-deleted", "step-deleting"];
  const els = {};
  for (const id of ids) {
    const handlers = {};
    els[id] = {
      id, hidden: false, disabled: false, value: "", textContent: "", attrs: {}, isConnected: true,
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      focus() { state.focused.push(this.id); },
      querySelectorAll: () => [],
      click() { return this.fire("click"); },
      fire(type, event = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(event))); },
    };
  }
  els[PANEL].hidden = true;
  els["delete-confirm-btn"].disabled = true;
  els["delete-error"].hidden = true;
  els["step-deleted"].hidden = true;
  els["step-deleting"].hidden = true;
  const sandbox = {
    document: { getElementById: (id) => els[id] || null },
    window: { scrollTo: () => {} },
    setTimeout, clearTimeout, Promise, Error, Object, String, console,
    pageIsLocked: () => state.locked,
    currentPageOwner: () => ({ sub: "synthetic-sub", username: "synthetic-user" }),
    authedFetch: () => (opts.hangDelete
      ? new Promise(() => {}) // a request that never answers
      : Promise.resolve({ ok: true, status: 200, json: async () => ({}) })),
    deleteCurrentCognitoUser: () => new Promise(() => {}),
    lockPageWithoutReload: () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { els, state };
}

// Records focus calls made after `from` (an index into state.focused).
const focusAfter = (state, from) => state.focused.slice(from);

test("Keep my account returns focus to the control that opened the panel", async () => {
  const { els, state } = makePage();
  await els[OPENER].click();
  assert.strictEqual(els[PANEL].hidden, false, "panel should open");
  const mark = state.focused.length;
  await els[CANCEL].click();
  assert.strictEqual(els[PANEL].hidden, true, "panel should close");
  assert.deepStrictEqual(focusAfter(state, mark), [OPENER], "focus should return to the opener");
});

test("the same restore happens after keyboard activation of Keep my account", async () => {
  const { els, state } = makePage();
  await els[OPENER].click();
  const mark = state.focused.length;
  await els[CANCEL].fire("click"); // the browser turns Enter on a focused button into a click
  assert.deepStrictEqual(focusAfter(state, mark), [OPENER]);
});

test("focus is not moved when the opener is disabled", async () => {
  const { els, state } = makePage();
  await els[OPENER].click();
  els[OPENER].disabled = true;
  const mark = state.focused.length;
  await els[CANCEL].click();
  assert.ok(!focusAfter(state, mark).includes(OPENER), "a disabled opener must not receive focus");
});

test("focus is not moved when the opener is no longer on the page", async () => {
  const { els, state } = makePage();
  await els[OPENER].click();
  els[OPENER].isConnected = false;
  const mark = state.focused.length;
  await els[CANCEL].click();
  assert.ok(!focusAfter(state, mark).includes(OPENER), "a removed opener must not receive focus");
});

test("focus is not moved when the dashboard is concealed", async () => {
  const { els, state } = makePage();
  await els[OPENER].click();
  els["step-profile"].hidden = true;
  const mark = state.focused.length;
  await els[CANCEL].click();
  assert.ok(!focusAfter(state, mark).includes(OPENER), "a hidden dashboard must not receive focus");
});

test("focus is not moved while the page is locked", async () => {
  const { els, state } = makePage({ locked: true });
  await els[OPENER].click();
  const mark = state.focused.length;
  await els[CANCEL].click();
  assert.strictEqual(els[PANEL].hidden, true, "the panel still closes");
  assert.ok(!focusAfter(state, mark).includes(OPENER), "a locked page must not move focus");
});

test("Keep my account is ignored while a deletion request is in progress", async () => {
  const { els, state } = makePage({ hangDelete: true });
  await els[OPENER].click();
  els["delete-confirm-input"].value = "DELETE";
  await els["delete-confirm-input"].fire("input");
  els["delete-confirm-btn"].click(); // stays pending: the erasure never answers
  await new Promise((resolve) => setImmediate(resolve));
  const mark = state.focused.length;
  await els[CANCEL].click();
  assert.strictEqual(els[PANEL].hidden, false, "the panel stays open while a deletion is in progress");
  assert.ok(!focusAfter(state, mark).includes(OPENER), "no focus change while a deletion is in progress");
});

test("closing still clears the typed confirmation and any error (existing behavior)", async () => {
  const { els } = makePage();
  await els[OPENER].click();
  els["delete-confirm-input"].value = "DEL";
  els["delete-error"].hidden = false;
  els["delete-error"].textContent = "old message";
  await els[CANCEL].click();
  assert.strictEqual(els["delete-confirm-input"].value, "");
  assert.strictEqual(els["delete-error"].hidden, true);
});
