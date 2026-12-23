// Owner-bound cleanup (#518). Runs the REAL frontend/career/js/auth.js and frontend/career/js/deleteAccount.js in one bare VM, with a FAKE
// Cognito SDK that keeps its keys in a fake tab storage using the SDK's key layout (CognitoIdentityServiceProvider.<client>.<name>.<key>, and
// LastAuthUser). The fake SDK never clears anything by itself, so every cleanup seen here is the app's own. Delayed revoke and delete callbacks
// are held and released by the test, so another sign-in can start in the same tab while they wait. Timers are faked too: nothing waits in real time.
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
const KEY_NAMES = ["idToken", "accessToken", "refreshToken", "clockDrift", "userData"];

// Fictional accounts. "member-a@example.invalid.au" extends A's sign-in name, so a sloppy prefix match would catch it.
const A_SUB = "aaaaaaaa-0000-4000-8000-00000000000a";
const B_SUB = "bbbbbbbb-0000-4000-8000-00000000000b";
const A_NAME = "member-a@example.invalid";
const A_LONGER_NAME = "member-a@example.invalid.au";
const B_NAME = "member-b@example.invalid";

function jwt(sub) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return enc({ alg: "RS256", kid: "fictional" }) + "." + enc({ sub, token_use: "access" }) + ".signature";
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

// Writes the keys a sign-in leaves in this tab (what the SDK does on a successful sign-in).
function signIn(store, name, sub) {
  KEY_NAMES.forEach((k) => { store[P + name + "." + k] = k === "accessToken" ? jwt(sub) : "value-for-" + sub + "-" + k; });
  store[LAST_AUTH_USER] = name;
}

function element(extra = {}) {
  const handlers = {};
  return Object.assign({
    hidden: false, disabled: false, value: "", textContent: "", attrs: {}, focused: false,
    addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    setAttribute(k, v) { this.attrs[k] = v; },
    focus() { this.focused = true; },
    click() { return this.fire("click"); },
    fire(type, event = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(event))); },
  }, extra);
}

// The page's own view: which account it belongs to (login.js). It is set by the test, the way login.js would have bound it.
function world(opts = {}) {
  const store = {};
  const storage = makeStorage(store);
  const timers = [];
  const sdk = { heldSignOuts: [], holdSignOut: !!opts.holdSignOut, heldDeletes: [], holdDelete: !!opts.holdDelete, deleteError: opts.deleteError || null, deleted: [] };
  const log = [];

  class CognitoUser {
    constructor(name) { this.name = name; }
    getUsername() { return this.name; }
    getSession(cb) {
      const hasKeys = !!store[P + this.name + ".accessToken"];
      if (!hasKeys || opts.sessionError) return cb(opts.sessionError || new Error("No saved session."), null);
      const token = store[P + this.name + ".accessToken"];
      cb(null, { isValid: () => true, getAccessToken: () => ({ getJwtToken: () => token }), getRefreshToken: () => ({ getToken: () => "rt" }) });
    }
    // The SDK keeps its keys until its callback runs; the fake SDK then removes nothing (the app must do its own cleanup).
    signOut(cb) { if (sdk.holdSignOut) return sdk.heldSignOuts.push(cb); cb(); }
    deleteUser(cb) {
      sdk.deleted.push(this.name);
      const answer = (err) => cb(err || null, err ? undefined : "SUCCESS");
      if (sdk.holdDelete) return sdk.heldDeletes.push(answer);
      answer(sdk.deleteError);
    }
  }
  class CognitoUserPool {
    getCurrentUser() { return store[LAST_AUTH_USER] ? new CognitoUser(store[LAST_AUTH_USER]) : null; }
  }

  const els = Object.fromEntries(["delete-account-start-btn", "delete-account-panel", "delete-confirm-input", "delete-confirm-btn", "delete-cancel-btn",
    "delete-error", "delete-backup-btn", "delete-readable-btn", "export-profile-btn", "export-readable-btn", "step-profile", "nav-signout",
    "deleted-message", "step-deleted"].map((id) => [id, element()]));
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
      location: { reload() {}, replace() {} },
      scrollTo() {},
      addEventListener() {},
    },
    // The page's authedFetch and binding (login.js) are stood in here; the account the page belongs to is A, with its sign-in name.
    authedFetch: async (url, options) => { log.push({ fetch: url, body: JSON.parse(options.body) }); return { ok: true, status: 200, json: async () => ({ deleted: true }) }; },
    currentPageOwner: () => (opts.owner === undefined ? { sub: A_SUB, username: A_NAME } : opts.owner),
    lockPageWithoutReload: () => { log.push("locked"); },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: (id) => { const t = timers[id - 1]; if (t) t.cleared = true; },
    Buffer, atob: (s) => Buffer.from(s, "base64").toString("binary"), console,
  };
  vm.createContext(sandbox);
  // Exports only what exists, so this same file can run against an older auth.js (a positive control, see the commit notes).
  const exportsLine = "\nthis.__api = { signOutCurrentUser," +
    " clearCognitoKeysForUser: typeof clearCognitoKeysForUser === 'function' ? clearCognitoKeysForUser : () => { throw new Error('not implemented'); }," +
    " deleteCurrentCognitoUser };";
  vm.runInContext(read("js", "auth.js") + "\n" + read("js", "deleteAccount.js") + exportsLine, sandbox);

  const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
  return {
    store, storage, sdk, log, els, api: sandbox.__api, flush,
    signIn: (name, sub) => signIn(store, name, sub),
    fireTimers: () => { timers.filter((t) => !t.cleared).forEach((t) => { t.cleared = true; t.fn(); }); },
    releaseSignOut: () => sdk.heldSignOuts.splice(0).forEach((cb) => cb()),
    releaseDelete: () => sdk.heldDeletes.splice(0).forEach((answer) => answer()),
    typeWord: () => { els["delete-confirm-input"].value = "DELETE"; return els["delete-confirm-input"].fire("input"); },
  };
}

// The keys of exactly one sign-in name that are still in the tab. Same rule as the app: the part after the name has no dot, so a longer name is not counted.
const keysOf = (store, name) => Object.keys(store).filter((k) => k.indexOf(P + name + ".") === 0 && k.slice((P + name + ".").length).indexOf(".") === -1);
const lastAuthUser = (store) => store[LAST_AUTH_USER] || null;

// ---- the helper itself: only the named user's keys go -----------------------------------------------------------------------------------
test("clearCognitoKeysForUser removes that user's keys and LastAuthUser when it names that user", () => {
  const w = world();
  w.signIn(A_NAME, A_SUB);
  w.api.clearCognitoKeysForUser(A_NAME);
  assert.deepStrictEqual(keysOf(w.store, A_NAME), [], "every key of A is removed");
  assert.strictEqual(lastAuthUser(w.store), null, "LastAuthUser named A and is removed");
});

test("a sign-in name that extends another's name is not matched (the dot rule)", () => {
  const w = world();
  w.signIn(A_NAME, A_SUB);
  w.signIn(A_LONGER_NAME, B_SUB);
  w.api.clearCognitoKeysForUser(A_NAME);
  assert.deepStrictEqual(keysOf(w.store, A_NAME), []);
  assert.strictEqual(keysOf(w.store, A_LONGER_NAME).length, KEY_NAMES.length, "the longer name's keys are untouched");
});

test("LastAuthUser naming another user is left alone", () => {
  const w = world();
  w.signIn(A_NAME, A_SUB);
  w.signIn(B_NAME, B_SUB); // B is the most recent sign-in in this tab
  w.api.clearCognitoKeysForUser(A_NAME);
  assert.deepStrictEqual(keysOf(w.store, A_NAME), []);
  assert.strictEqual(keysOf(w.store, B_NAME).length, KEY_NAMES.length, "B's keys are untouched");
  assert.strictEqual(lastAuthUser(w.store), B_NAME, "B is still the signed-in account");
});

test("no sign-in name means nothing is removed (never a clear-all fallback)", () => {
  const w = world();
  w.signIn(A_NAME, A_SUB);
  w.api.clearCognitoKeysForUser(null);
  w.api.clearCognitoKeysForUser("");
  assert.strictEqual(keysOf(w.store, A_NAME).length, KEY_NAMES.length);
  assert.strictEqual(lastAuthUser(w.store), A_NAME);
});

// ---- sign-out: the revoke can be delayed (the SDK's callback, or the 4-second give-up) -------------------------------------------
test("sign-out (control): the signed-out user's keys and LastAuthUser are removed once the revoke answers", async () => {
  const w = world();
  w.signIn(A_NAME, A_SUB);
  await w.api.signOutCurrentUser();
  assert.deepStrictEqual(keysOf(w.store, A_NAME), []);
  assert.strictEqual(lastAuthUser(w.store), null);
});

test("sign-out with a delayed revoke: a sign-in that starts during the wait keeps its keys and stays signed in", async () => {
  const w = world({ holdSignOut: true });
  w.signIn(A_NAME, A_SUB);
  const signingOut = w.api.signOutCurrentUser();
  await w.flush();
  w.signIn(B_NAME, B_SUB); // B signs in in this tab while A's revoke is still waiting
  w.releaseSignOut();
  await signingOut;
  assert.deepStrictEqual(keysOf(w.store, A_NAME), [], "A's keys are removed");
  assert.strictEqual(keysOf(w.store, B_NAME).length, KEY_NAMES.length, "B's keys survive A's delayed sign-out");
  assert.strictEqual(lastAuthUser(w.store), B_NAME, "B is still the signed-in account");
});

test("sign-out whose revoke never answers (the 4-second give-up): a later sign-in still keeps its keys", async () => {
  const w = world({ holdSignOut: true });
  w.signIn(A_NAME, A_SUB);
  const signingOut = w.api.signOutCurrentUser();
  await w.flush();
  w.signIn(B_NAME, B_SUB);
  w.fireTimers(); // the give-up fires; the revoke never answered
  await signingOut;
  assert.deepStrictEqual(keysOf(w.store, A_NAME), []);
  assert.strictEqual(keysOf(w.store, B_NAME).length, KEY_NAMES.length);
  assert.strictEqual(lastAuthUser(w.store), B_NAME);
});

// ---- account deletion: the removal callback can arrive after another sign-in has started in this tab -------------------------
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

test("account deletion with a delayed callback: B signs in while A's removal is pending, and A's cleanup keeps B", async () => {
  const w = world({ holdDelete: true });
  w.signIn(A_NAME, A_SUB);
  await w.typeWord();
  const deleting = w.els["delete-confirm-btn"].click();
  await w.flush();
  assert.deepStrictEqual(w.sdk.deleted, [A_NAME], "A's removal is waiting on its callback");
  w.signIn(B_NAME, B_SUB); // another sign-in in this tab while the callback is pending
  w.releaseDelete();
  await deleting;
  assert.deepStrictEqual(keysOf(w.store, A_NAME), [], "A's keys are removed");
  assert.strictEqual(keysOf(w.store, B_NAME).length, KEY_NAMES.length, "B's keys survive the late callback");
  assert.strictEqual(lastAuthUser(w.store), B_NAME, "B is still the signed-in account");
  assert.match(w.els["deleted-message"].textContent, /sign-in account have been permanently deleted/);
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

test("account removal refused by Cognito: A is signed out of this tab and B's keys are kept", async () => {
  const w = world({ deleteError: Object.assign(new Error("NotAuthorizedException"), { code: "NotAuthorizedException" }) });
  w.signIn(B_NAME, B_SUB);
  w.signIn(A_NAME, A_SUB);
  await w.typeWord();
  await w.els["delete-confirm-btn"].click();
  assert.deepStrictEqual(keysOf(w.store, A_NAME), [], "A is signed out here");
  assert.strictEqual(keysOf(w.store, B_NAME).length, KEY_NAMES.length, "B's keys are kept");
  assert.strictEqual(lastAuthUser(w.store), null, "LastAuthUser named A, so it is cleared; B's keys remain for a later sign-in to replace");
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
