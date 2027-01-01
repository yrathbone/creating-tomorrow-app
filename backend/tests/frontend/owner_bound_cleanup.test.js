// Owner-bound cleanup and session generation (#518, #520). Runs the REAL frontend/career/js/auth.js and frontend/career/js/deleteAccount.js in one
// bare VM, with a fake Cognito SDK whose storage behavior follows amazon-cognito-identity-js 6.3.20 (src/CognitoUser.js): signOut() and deleteUser()
// clear the signed-out name's idToken, accessToken, refreshToken, clockDrift and userData keys and the LastAuthUser pointer WHEN Cognito answers,
// without checking which sign-in wrote them (clearCachedUser, lines 1552-1632; signOut, 1972-1992; deleteUser, 1089-1125). Revoke and delete
// answers are held and released by the test, so another sign-in can start in the same tab while they wait. Timers are faked too.
// Fictional accounts only. No network, no real token, no real sign-in.
// Run:  node --test backend/tests/frontend/owner_bound_cleanup.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");

const CLIENT_ID = "5rfhr0o7799aa41a5odrt9i9hd";
const P = "CognitoIdentityServiceProvider." + CLIENT_ID + ".";
const LAST_AUTH_USER = P + "LastAuthUser";
// The keys the SDK writes for one account on sign-in (cacheTokens) and clears with it (clearCachedUser).
const KEY_NAMES = ["idToken", "accessToken", "refreshToken", "clockDrift", "userData"];

// Fictional accounts. "member-a@example.invalid.au" extends A's sign-in name, so a sloppy prefix match would catch it.
const A_SUB = "aaaaaaaa-0000-4000-8000-00000000000a";
const B_SUB = "bbbbbbbb-0000-4000-8000-00000000000b";
const A_NAME = "member-a@example.invalid";
const A_LONGER_NAME = "member-a@example.invalid.au";
const B_NAME = "member-b@example.invalid";

let tokenCounter = 0;
function jwt(sub) {
  // Each sign-in gets a new token, as Cognito issues one (the iat/jti claims differ), so an unchanged token means no newer sign-in.
  tokenCounter += 1;
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return enc({ alg: "RS256", kid: "fictional" }) + "." + enc({ sub, token_use: "access", n: tokenCounter }) + ".signature";
}

function makeStorage(store) {
  return {
    get length() { return Object.keys(store).length; },
    key: (i) => Object.keys(store)[i] || null,
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
}

// Writes the keys a sign-in leaves in this tab (cacheTokens), and makes that name the current user (LastAuthUser).
function signIn(store, name, sub) {
  KEY_NAMES.forEach((k) => { store[P + name + "." + k] = k === "accessToken" ? jwt(sub) : "value-for-" + sub + "-" + k; });
  store[LAST_AUTH_USER] = name;
}

function element(extra = {}) {
  const handlers = {};
  return Object.assign({
    hidden: false, disabled: false, value: "", textContent: "", attrs: {}, focused: false,
    querySelectorAll() { return []; }, // the page closes any open dialog in the profile panel
    addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    setAttribute(k, v) { this.attrs[k] = v; },
    focus() { this.focused = true; },
    click() { return this.fire("click"); },
    fire(type, event = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(event))); },
  }, extra);
}

function world(opts = {}) {
  const store = {};
  const storage = makeStorage(store);
  const timers = [];
  const sdk = { heldSignOuts: [], holdSignOut: !!opts.holdSignOut, heldDeletes: [], holdDelete: !!opts.holdDelete, deleteError: opts.deleteError || null, deleted: [] };
  const log = [];

  // Mirrors the SDK's storage behavior: a CognitoUser works in the storage it was constructed with, and clears there (clearCachedUser).
  class CognitoUser {
    constructor(data) { this.name = data.Username; this.storage = data.Storage; this.session = null; }
    getUsername() { return this.name; }
    clearCachedUser() {
      [P + this.name + ".idToken", P + this.name + ".accessToken", P + this.name + ".refreshToken", LAST_AUTH_USER,
        P + this.name + ".clockDrift", P + this.name + ".userData"].forEach((key) => this.storage.removeItem(key));
    }
    getSession(cb) {
      const token = this.storage.getItem(P + this.name + ".accessToken");
      if (!token || opts.sessionError) return cb(opts.sessionError || new Error("No saved session."), null);
      this.session = { isValid: () => true, getAccessToken: () => ({ getJwtToken: () => token }), getRefreshToken: () => ({ getToken: () => "rt" }) };
      cb(null, this.session);
    }
    // signOut: getSession, then the revoke, then cleanClientData (clearCachedUser), then the callback. The clear happens when Cognito answers.
    signOut(cb) {
      this.getSession((err) => {
        if (err) return cb(err);
        const finish = () => { this.session = null; this.clearCachedUser(); cb(); };
        if (sdk.holdSignOut) return sdk.heldSignOuts.push(finish);
        finish();
      });
    }
    // deleteUser: needs a session; clears only on success, when Cognito answers.
    deleteUser(cb) {
      if (!this.session) return cb(new Error("User is not authenticated"), null);
      sdk.deleted.push(this.name);
      const answer = (err) => { if (!err) this.clearCachedUser(); cb(err || null, err ? undefined : "SUCCESS"); };
      if (sdk.holdDelete) return sdk.heldDeletes.push(answer);
      answer(sdk.deleteError);
    }
  }
  class CognitoUserPool {
    getCurrentUser() { return store[LAST_AUTH_USER] ? new CognitoUser({ Username: store[LAST_AUTH_USER], Pool: this, Storage: storage }) : null; }
  }

  const els = Object.fromEntries(["delete-account-start-btn", "delete-account-panel", "delete-confirm-input", "delete-confirm-btn", "delete-cancel-btn", "delete-error", "delete-backup-btn", "delete-readable-btn", "export-profile-btn", "export-readable-btn", "step-profile", "nav-signout", "deleted-message", "step-deleted", "step-deleting"].map((id) => [id, element()]));
  els["delete-account-panel"].hidden = true;
  els["delete-confirm-btn"].disabled = true;
  els["delete-error"].hidden = true;
  els["step-deleted"].hidden = true;

  const sandbox = {
    AmazonCognitoIdentity: { CognitoUserPool, CognitoUser, CognitoUserAttribute: class {} },
    document: { getElementById: (id) => els[id] || null },
    window: {
      sessionStorage: storage,
      localStorage: { length: 0, key: () => null, getItem: () => null, removeItem() {}, setItem() {} },
      location: { origin: "https://creatingtomorrow.net", reload() {}, replace() {} },
      scrollTo() {},
      addEventListener() {},
    },
    // login.js is stood in here: the account the page belongs to is A, with its sign-in name, unless a test says otherwise.
    authedFetch: async (url, options) => { log.push({ fetch: url, body: JSON.parse(options.body) }); return { ok: true, status: 200, json: async () => ({ deleted: true }) }; },
    currentPageOwner: () => (opts.owner === undefined ? { sub: A_SUB, username: A_NAME } : opts.owner),
    lockPageWithoutReload: () => { log.push("locked"); },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: (id) => { const t = timers[id - 1]; if (t) t.cleared = true; },
    Buffer, atob: (s) => Buffer.from(s, "base64").toString("binary"), console,
  };
  vm.createContext(sandbox);
  const exportsLine = "\nthis.__api = { signOutCurrentUser, deleteCurrentCognitoUser, clearCognitoSessionKeysFor, moveSessionEpoch };";
  vm.runInContext(read("js", "auth.js") + "\n" + read("js", "deleteAccount.js") + exportsLine, sandbox);

  const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
  return {
    store, storage, sdk, log, els, api: sandbox.__api, flush,
    // A sign-in in this tab: the page's signIn() moves the session generation first (auth.js), then the SDK writes the keys.
    signIn: (name, sub) => { sandbox.__api.moveSessionEpoch(); signIn(store, name, sub); },
    fireTimers: () => { timers.filter((t) => !t.cleared).forEach((t) => { t.cleared = true; t.fn(); }); },
    releaseSignOut: () => sdk.heldSignOuts.splice(0).forEach((cb) => cb()),
    releaseDelete: () => sdk.heldDeletes.splice(0).forEach((answer) => answer()),
    typeWord: () => { els["delete-confirm-input"].value = "DELETE"; return els["delete-confirm-input"].fire("input"); },
  };
}

// The keys of exactly one sign-in name that are still in the tab. The part after the name has no dot, so a longer name is not counted.
const keysOf = (store, name) => Object.keys(store).filter((k) => k.indexOf(P + name + ".") === 0 && k.slice((P + name + ".").length).indexOf(".") === -1);
const lastAuthUser = (store) => store[LAST_AUTH_USER] || null;

// ---- sign-out, no interleaving: the owner's own sign-out is complete ----------------------------------------------------------------
test("sign-out (control): the signed-out user's keys and LastAuthUser are removed once the revoke answers", async () => {
  const w = world();
  w.signIn(A_NAME, A_SUB);
  await w.api.signOutCurrentUser();
  assert.deepStrictEqual(keysOf(w.store, A_NAME), [], "every key of A is removed");
  assert.strictEqual(lastAuthUser(w.store), null);
});

test("sign-out (control, delayed revoke, nothing else happens): the keys are removed when the revoke answers", async () => {
  const w = world({ holdSignOut: true });
  w.signIn(A_NAME, A_SUB);
  const signingOut = w.api.signOutCurrentUser();
  await w.flush();
  assert.strictEqual(keysOf(w.store, A_NAME).length, KEY_NAMES.length, "nothing is removed while the revoke is pending");
  w.releaseSignOut();
  await signingOut;
  assert.deepStrictEqual(keysOf(w.store, A_NAME), []);
  assert.strictEqual(lastAuthUser(w.store), null);
});

test("the dot rule: signing out A does not touch a sign-in name that extends A's", async () => {
  const w = world();
  w.signIn(A_LONGER_NAME, B_SUB);
  w.signIn(A_NAME, A_SUB); // A is current
  await w.api.signOutCurrentUser();
  assert.deepStrictEqual(keysOf(w.store, A_NAME), []);
  assert.strictEqual(keysOf(w.store, A_LONGER_NAME).length, KEY_NAMES.length, "the longer name's keys are untouched");
});

test("LastAuthUser naming another user is never removed by a sign-out of a different name", async () => {
  const w = world();
  w.signIn(B_NAME, B_SUB);
  w.signIn(A_NAME, A_SUB); // A is current, B's keys are still in the tab
  await w.api.signOutCurrentUser();
  assert.strictEqual(keysOf(w.store, B_NAME).length, KEY_NAMES.length, "B's keys are untouched");
});

test("no current sign-in: sign-out removes nothing (never a clear-all fallback)", async () => {
  const w = world();
  w.storage.setItem(P + B_NAME + ".accessToken", jwt(B_SUB)); // a key with no pointer
  await w.api.signOutCurrentUser();
  assert.strictEqual(w.store[P + B_NAME + ".accessToken"] !== undefined, true, "the stray key is left alone");
});

// ---- sign-out with a delayed revoke: a sign-in that starts during the wait ----------------------------------------------------------
test("sign-out, delayed revoke, DIFFERENT account signs in: that account keeps its keys and the pointer; A's unchanged keys are removed", async () => {
  const w = world({ holdSignOut: true });
  w.signIn(A_NAME, A_SUB);
  const signingOut = w.api.signOutCurrentUser();
  await w.flush();
  w.signIn(B_NAME, B_SUB);
  w.releaseSignOut();
  await signingOut;
  assert.deepStrictEqual(keysOf(w.store, A_NAME), [], "A's stale keys (unchanged since its sign-out began) are removed");
  assert.strictEqual(keysOf(w.store, B_NAME).length, KEY_NAMES.length, "B's keys survive A's delayed sign-out");
  assert.strictEqual(lastAuthUser(w.store), B_NAME, "B is still the signed-in account");
});

test("sign-out, delayed revoke, SAME account signs in again: its newer keys and pointer survive the SDK's delayed clear", async () => {
  const w = world({ holdSignOut: true });
  w.signIn(A_NAME, A_SUB);
  const oldToken = w.store[P + A_NAME + ".accessToken"];
  const signingOut = w.api.signOutCurrentUser();
  await w.flush();
  w.signIn(A_NAME, A_SUB); // the same account signs in again in this tab while the old revoke waits
  const newToken = w.store[P + A_NAME + ".accessToken"];
  assert.notStrictEqual(newToken, oldToken, "the new sign-in wrote a new token");
  w.releaseSignOut(); // the SDK's delayed clear runs now
  await signingOut;
  assert.strictEqual(w.store[P + A_NAME + ".accessToken"], newToken, "the newer access token is kept");
  assert.strictEqual(keysOf(w.store, A_NAME).length, KEY_NAMES.length, "all of the newer sign-in's keys are kept");
  assert.strictEqual(lastAuthUser(w.store), A_NAME, "the newer sign-in is still the current account");
});

test("sign-out whose revoke never answers (4-second give-up), then the same account signs in, then the late SDK callback arrives", async () => {
  const w = world({ holdSignOut: true });
  w.signIn(A_NAME, A_SUB);
  const signingOut = w.api.signOutCurrentUser();
  await w.flush();
  w.fireTimers(); // give-up: the page stops waiting for Cognito
  await signingOut;
  w.signIn(A_NAME, A_SUB); // a new sign-in after the give-up
  const newToken = w.store[P + A_NAME + ".accessToken"];
  w.releaseSignOut(); // the late SDK callback clears what it can reach
  await w.flush();
  assert.strictEqual(w.store[P + A_NAME + ".accessToken"], newToken, "the late callback does not reach the newer sign-in's keys");
  assert.strictEqual(lastAuthUser(w.store), A_NAME);
});

test("sign-out whose revoke never answers, DIFFERENT account signs in before the give-up: that account is kept", async () => {
  const w = world({ holdSignOut: true });
  w.signIn(A_NAME, A_SUB);
  const signingOut = w.api.signOutCurrentUser();
  await w.flush();
  w.signIn(B_NAME, B_SUB);
  w.fireTimers();
  await signingOut;
  w.releaseSignOut(); // late SDK callback
  await w.flush();
  assert.strictEqual(keysOf(w.store, B_NAME).length, KEY_NAMES.length, "B's keys are kept");
  assert.strictEqual(lastAuthUser(w.store), B_NAME);
});

// ---- account deletion: the removal callback can arrive after another sign-in has started in this tab ---------------------------
test("account deletion (control): the deleted account's keys and LastAuthUser are removed after the callback", async () => {
  const w = world();
  w.signIn(A_NAME, A_SUB);
  await w.typeWord();
  await w.els["delete-confirm-btn"].click();
  assert.deepStrictEqual(w.sdk.deleted, [A_NAME], "the sign-in account of the page's own name was removed");
  assert.deepStrictEqual(keysOf(w.store, A_NAME), []);
  assert.strictEqual(lastAuthUser(w.store), null);
  assert.ok(w.log.includes("locked"));
});

test("account deletion, delayed callback, DIFFERENT account signs in: A's unchanged keys are removed and B is kept", async () => {
  const w = world({ holdDelete: true });
  w.signIn(A_NAME, A_SUB);
  await w.typeWord();
  const deleting = w.els["delete-confirm-btn"].click();
  await w.flush();
  assert.deepStrictEqual(w.sdk.deleted, [A_NAME], "A's removal is waiting on its callback");
  w.signIn(B_NAME, B_SUB);
  w.releaseDelete();
  await deleting;
  assert.deepStrictEqual(keysOf(w.store, A_NAME), [], "A's keys are removed");
  assert.strictEqual(keysOf(w.store, B_NAME).length, KEY_NAMES.length, "B's keys survive the late callback");
  assert.strictEqual(lastAuthUser(w.store), B_NAME, "B is still the signed-in account");
  assert.match(w.els["deleted-message"].textContent, /sign-in account have been permanently deleted/);
});

test("account deletion, delayed callback, SAME account signs in again: the newer keys and pointer survive", async () => {
  const w = world({ holdDelete: true });
  w.signIn(A_NAME, A_SUB);
  await w.typeWord();
  const deleting = w.els["delete-confirm-btn"].click();
  await w.flush();
  w.signIn(A_NAME, A_SUB); // the same account signs in again while the removal waits
  const newToken = w.store[P + A_NAME + ".accessToken"];
  w.releaseDelete();
  await deleting;
  assert.strictEqual(w.store[P + A_NAME + ".accessToken"], newToken, "the newer access token is kept");
  assert.strictEqual(keysOf(w.store, A_NAME).length, KEY_NAMES.length, "all of the newer keys are kept");
  assert.strictEqual(lastAuthUser(w.store), A_NAME);
});

test("account deletion when another account is active in this tab: nothing is cleared and that account is untouched", async () => {
  const w = world();
  w.signIn(A_NAME, A_SUB);
  w.signIn(B_NAME, B_SUB); // B holds the tab when the page asks to delete A
  await w.typeWord();
  await w.els["delete-confirm-btn"].click();
  assert.deepStrictEqual(w.sdk.deleted, [], "B's sign-in account was not deleted");
  assert.strictEqual(keysOf(w.store, B_NAME).length, KEY_NAMES.length, "B's keys are untouched");
  assert.strictEqual(lastAuthUser(w.store), B_NAME);
  assert.match(w.els["deleted-message"].textContent, /a different sign-in was active on this page/);
});

test("the page's sign-in name does not match the current sign-in: nothing is deleted at Cognito (#518)", async () => {
  const w = world({ owner: { sub: A_SUB, username: A_LONGER_NAME } });
  w.signIn(A_NAME, A_SUB);
  await w.typeWord();
  await w.els["delete-confirm-btn"].click();
  assert.deepStrictEqual(w.sdk.deleted, [], "no removal is attempted under a name the page did not capture");
  assert.strictEqual(keysOf(w.store, A_NAME).length, KEY_NAMES.length, "the tab's keys are untouched");
});

test("account removal refused by Cognito: A is signed out of this tab and B's keys are kept", async () => {
  const w = world({ deleteError: Object.assign(new Error("NotAuthorizedException"), { code: "NotAuthorizedException" }) });
  w.signIn(B_NAME, B_SUB);
  w.signIn(A_NAME, A_SUB);
  await w.typeWord();
  await w.els["delete-confirm-btn"].click();
  assert.deepStrictEqual(keysOf(w.store, A_NAME), [], "A is signed out here");
  assert.strictEqual(keysOf(w.store, B_NAME).length, KEY_NAMES.length, "B's keys are kept");
  assert.strictEqual(lastAuthUser(w.store), B_NAME, "the pointer is restored to the other account that is still in the tab");
  assert.match(w.els["deleted-message"].textContent, /couldn’t remove your sign-in account automatically/);
});

test("an unreadable session for the page's account: the page's own keys are cleared and nothing is deleted at Cognito", async () => {
  const w = world({ sessionError: new Error("Session is not valid.") });
  w.signIn(B_NAME, B_SUB);
  w.signIn(A_NAME, A_SUB);
  await w.typeWord();
  await w.els["delete-confirm-btn"].click();
  assert.deepStrictEqual(w.sdk.deleted, [], "no removal is attempted from an unverified session");
  assert.deepStrictEqual(keysOf(w.store, A_NAME), []);
  assert.strictEqual(keysOf(w.store, B_NAME).length, KEY_NAMES.length, "B's keys are kept");
});
