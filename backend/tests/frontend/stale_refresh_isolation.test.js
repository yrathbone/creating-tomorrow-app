// Delayed session refresh ownership (#516, from the #515 audit). A token refresh that was already running can finish after the page has locked
// (the account's erasure was confirmed), after the tab's sign-out, or after another account signed in. The real SDK (amazon-cognito-identity-js
// 6.3.20) writes tokens and the LastAuthUser pointer when the refresh answers, for the account it read when the refresh started, and on a
// NotAuthorizedException it clears LastAuthUser whichever account it names. This file models those storage effects in a fake SDK whose storage is
// the tab's real storage object. It runs the REAL frontend/career/js/auth.js and frontend/career/login.js in a bare VM. Accounts are fictional;
// no network, no real token, no real sign-in.
// Run:  node --test backend/tests/frontend/stale_refresh_isolation.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");

const A = "aaaaaaaa-0000-4000-8000-00000000000a"; // fictional member A
const B = "bbbbbbbb-0000-4000-8000-00000000000b"; // fictional member B
const CLIENT_ID = "5rfhr0o7799aa41a5odrt9i9hd";
const P = "CognitoIdentityServiceProvider." + CLIENT_ID + ".";
const LAST = P + "LastAuthUser";
const CHANGED = /closed because the sign-in changed/;

// A fake access token. The sub is the account; seq tells two tokens for one account apart; lifetime < 0 makes it expired.
function jwt(sub, seq, lifetime = 3600) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return enc({ alg: "RS256", kid: "fictional" }) + "." + enc({ sub, token_use: "access", seq, iat: now, exp: now + lifetime }) + ".signature";
}

function sessionFrom(access, refresh) {
  const claims = JSON.parse(Buffer.from(access.split(".")[1], "base64url").toString());
  return {
    isValid: () => claims.exp * 1000 > Date.now(),
    getAccessToken: () => ({ getJwtToken: () => access }),
    getIdToken: () => ({ getJwtToken: () => access }),
    getRefreshToken: () => ({ getToken: () => refresh }),
    getClockDrift: () => 0,
  };
}

function stubElement(id) {
  const handlers = {};
  return {
    id, hidden: false, disabled: false, value: "", textContent: "", innerHTML: "", className: "", dataset: {}, style: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, getAttribute: () => null, removeAttribute() {}, removeChild() {}, remove() {}, focus() {}, scrollIntoView() {},
    appendChild(c) { this.children.push(c); return c; },
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    fire(type, ev = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(Object.assign({ preventDefault() {}, currentTarget: this }, ev)))); },
  };
}

// One dashboard tab with a storage-backed fake SDK.
function world() {
  const store = {};
  const storage = {
    get length() { return Object.keys(store).length; },
    key: (i) => Object.keys(store)[i] || null,
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  const w = {
    store, storage, reloads: 0, fetches: [], refreshCalls: [], heldRefreshes: [], holdRefresh: false, seq: {},
    respond: async () => ({ status: 200, body: {} }),
  };

  // Completes one refresh the way the network would: an error (NotAuthorizedException) or a new token pair for the account that started it.
  w.finishRefresh = (entry, outcome = {}) => {
    if (outcome.error) return entry.done(Object.assign(new Error("Refresh token revoked"), { code: outcome.error }), null);
    const seq = (w.seq[entry.username] || 1) + 1;
    w.seq[entry.username] = seq;
    entry.done(null, { access: jwt(entry.username, seq), refresh: "refresh-" + entry.username + "-" + seq });
  };

  class CognitoUser {
    constructor({ Username, Storage }) { this.username = Username; this.storage = Storage; }
    getUsername() { return this.username; }
    getSession(cb) {
      const key = (suffix) => P + this.username + "." + suffix;
      if (!this.storage.getItem(key("idToken"))) return cb(new Error("Local storage is missing an ID Token, Please authenticate"), null);
      const access = this.storage.getItem(key("accessToken"));
      const refresh = this.storage.getItem(key("refreshToken"));
      const session = sessionFrom(access, refresh);
      if (session.isValid()) return cb(null, session);
      return this.refreshSession(refresh, cb);
    }
    // As the SDK: the account refreshed is the LastAuthUser pointer read when the refresh starts, and the answer is written for that account.
    refreshSession(refreshToken, cb) {
      const last = this.storage.getItem(LAST);
      if (last) this.username = last;
      const entry = {
        username: this.username,
        done: (err, tokens) => {
          if (err) {
            if (err.code === "NotAuthorizedException") this.clearCachedTokens();
            return cb(err, null);
          }
          const session = sessionFrom(tokens.access, tokens.refresh);
          this.cacheTokens(session);
          return cb(null, session);
        },
      };
      w.refreshCalls.push(entry);
      if (w.holdRefresh) return w.heldRefreshes.push(entry);
      setTimeout(() => w.finishRefresh(entry, {}), 0);
      return undefined;
    }
    cacheTokens(session) {
      this.storage.setItem(P + this.username + ".idToken", "id-" + this.username);
      this.storage.setItem(P + this.username + ".accessToken", session.getAccessToken().getJwtToken());
      this.storage.setItem(P + this.username + ".refreshToken", session.getRefreshToken().getToken());
      this.storage.setItem(P + this.username + ".clockDrift", "0");
      this.storage.setItem(LAST, this.username);
    }
    clearCachedTokens() {
      ["idToken", "accessToken", "refreshToken", "clockDrift"].forEach((s) => this.storage.removeItem(P + this.username + "." + s));
      this.storage.removeItem(LAST);
    }
  }
  class CognitoUserPool {
    getCurrentUser() { const last = storage.getItem(LAST); return last ? new CognitoUser({ Username: last, Storage: storage }) : null; }
  }

  // Simulates the tab's sign-in for an account (what the SDK writes after authenticateUser).
  w.signInAs = (sub, seq = 1) => {
    w.seq[sub] = seq;
    storage.setItem(P + sub + ".idToken", "id-" + sub);
    storage.setItem(P + sub + ".accessToken", jwt(sub, seq));
    storage.setItem(P + sub + ".refreshToken", "refresh-" + sub + "-" + seq);
    storage.setItem(P + sub + ".clockDrift", "0");
    storage.setItem(LAST, sub);
  };
  // Makes an account's access token expired (its refresh token still works).
  w.expire = (sub) => storage.setItem(P + sub + ".accessToken", jwt(sub, w.seq[sub] || 1, -60));

  const elements = new Map();
  const sandbox = {
    document: {
      readyState: "complete",
      body: stubElement("body"),
      getElementById: (id) => { if (!elements.has(id)) elements.set(id, stubElement(id)); return elements.get(id); },
      querySelector: () => null, querySelectorAll: () => [], createElement: () => stubElement("created"),
      addEventListener() {},
    },
    fetch: (url, init = {}) => {
      const headers = init.headers || {};
      const call = { url, method: init.method || "GET", auth: headers.Authorization || null };
      w.fetches.push(call);
      return Promise.resolve(w.respond(call)).then((r) => ({
        status: r.status, ok: r.status >= 200 && r.status < 300,
        json: async () => r.body, text: async () => JSON.stringify(r.body),
      }));
    },
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    setTimeout, clearTimeout, console,
    AmazonCognitoIdentity: { CognitoUserPool, CognitoUser, CognitoUserAttribute: class {} },
  };
  sandbox.window = {
    location: { origin: "https://creatingtomorrow.net", reload() { w.reloads += 1; }, replace() {} },
    sessionStorage: storage,
    localStorage: { length: 0, key: () => null, getItem: () => null, removeItem() {}, setItem() {} },
    addEventListener() {},
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  const preload = [read("js", "auth.js"), fs.readFileSync(path.join(CAREER, "..", "loading.js"), "utf8"), read("js", "visualCards.js"),
    read("js", "resumeLayout.js"), read("js", "resumeDownload.js"), read("js", "roleConfirmation.js")];
  vm.runInContext(preload.join("\n") + "\n" + read("login.js") + "\nthis.__api = { authedFetch };", sandbox);
  w.api = sandbox.__api;
  w.ctx = (code) => vm.runInContext(code, sandbox);
  return w;
}

// Lets queued promise callbacks and timers run.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
async function until(cond) { for (let i = 0; i < 200 && !cond(); i += 1) await settle(); assert.ok(cond(), "condition never became true"); }

const ERASE = { method: "DELETE", lockPageOnSuccess: true };

// ---- controls (must pass before and after the fix) ---------------------------------------------------------------------------------
test("control: a 401 for the same account refreshes once, retries the read, and stores the refreshed tokens", async () => {
  const w = world();
  w.signInAs(A);
  let gets = 0;
  w.respond = async (call) => {
    if (call.method !== "GET") return { status: 200, body: {} };
    gets += 1;
    return gets === 1 ? { status: 401, body: {} } : { status: 200, body: { ok: true } };
  };
  const res = await w.api.authedFetch("/api/career/experiences");
  assert.strictEqual(res.status, 200);
  assert.strictEqual(w.refreshCalls.length, 1);
  assert.strictEqual(w.reloads, 0, "same-account refresh must not reload the page");
  assert.match(w.fetches[1].auth, /^Bearer /);
  assert.strictEqual(JSON.parse(Buffer.from(w.fetches[1].auth.slice(7).split(".")[1], "base64url")).seq, 2);
  assert.strictEqual(w.storage.getItem(P + A + ".accessToken"), w.fetches[1].auth.slice(7));
  assert.strictEqual(w.storage.getItem(LAST), A);
});

test("control: an ordinary read with a valid session is sent with that account's token and no refresh", async () => {
  const w = world();
  w.signInAs(A);
  const res = await w.api.authedFetch("/api/career/experiences");
  assert.strictEqual(res.status, 200);
  assert.strictEqual(w.refreshCalls.length, 0);
  assert.strictEqual(w.fetches.length, 1);
});

// ---- regressions: must fail on the base, pass after the fix -------------------------------------------------------------------------
test("a 401 that arrives after the page is locked starts no session refresh (probe 1)", async () => {
  const w = world();
  w.signInAs(A);
  let release;
  w.respond = (call) => {
    if (call.method === "DELETE") return Promise.resolve({ status: 200, body: {} });
    return new Promise((resolve) => { release = () => resolve({ status: 401, body: {} }); });
  };
  const pending = w.api.authedFetch("/api/career/experiences");
  await until(() => w.fetches.length === 1);
  await w.api.authedFetch("/api/career/me", ERASE); // the erasure is confirmed: the page locks
  release();
  await assert.rejects(pending, CHANGED);
  assert.strictEqual(w.refreshCalls.length, 0, "no refresh may be started from a locked page");
  assert.strictEqual(w.fetches.length, 2, "nothing is sent after the lock");
});

test("a refresh held across an erase and a newer sign-in cannot write the old account's tokens or move the pointer (probe 2)", async () => {
  const w = world();
  w.signInAs(A);
  w.holdRefresh = true;
  w.respond = async (call) => (call.method === "DELETE" ? { status: 200, body: {} } : { status: 401, body: {} });
  const pending = w.api.authedFetch("/api/career/experiences");
  await until(() => w.heldRefreshes.length === 1);
  await w.api.authedFetch("/api/career/me", ERASE); // locks the page
  w.ctx(`clearCognitoSessionKeysFor(${JSON.stringify(A)})`); // the deletion cleans up A's keys
  w.signInAs(B); // another account signs in
  w.finishRefresh(w.heldRefreshes.shift(), {}); // A's held refresh now answers successfully
  await assert.rejects(pending, CHANGED);
  assert.strictEqual(w.storage.getItem(LAST), B, "A's late refresh must not move the sign-in pointer to A");
  assert.ok(w.storage.getItem(P + B + ".accessToken"), "B's sign-in is still stored");
  assert.strictEqual(w.storage.getItem(P + A + ".accessToken"), null, "A's erased tokens are not restored");
});

test("a held refresh that comes back NotAuthorized after a newer sign-in does not clear that sign-in's pointer", async () => {
  const w = world();
  w.signInAs(A);
  w.holdRefresh = true;
  w.respond = async (call) => (call.method === "DELETE" ? { status: 200, body: {} } : { status: 401, body: {} });
  const pending = w.api.authedFetch("/api/career/experiences");
  await until(() => w.heldRefreshes.length === 1);
  await w.api.authedFetch("/api/career/me", ERASE);
  w.ctx(`clearCognitoSessionKeysFor(${JSON.stringify(A)})`);
  w.signInAs(B);
  w.finishRefresh(w.heldRefreshes.shift(), { error: "NotAuthorizedException" });
  await assert.rejects(pending);
  assert.strictEqual(w.storage.getItem(LAST), B, "the SDK's clear on NotAuthorized must not remove B's pointer");
  assert.ok(w.storage.getItem(P + B + ".accessToken"), "B's sign-in is still stored");
});

test("a 401 after another account signed in here starts no refresh for that account, and closes the page", async () => {
  const w = world();
  w.signInAs(A);
  let release;
  w.respond = (call) => (call.method === "DELETE" ? Promise.resolve({ status: 200, body: {} })
    : new Promise((resolve) => { release = () => resolve({ status: 401, body: {} }); }));
  const pending = w.api.authedFetch("/api/career/experiences");
  await until(() => w.fetches.length === 1);
  w.signInAs(B); // another account signs in on this tab while A's read is in flight
  release();
  await assert.rejects(pending, CHANGED);
  assert.strictEqual(w.refreshCalls.length, 0, "no refresh may be started for a different account than the page's own");
  assert.strictEqual(w.reloads, 1, "the page closes, as for any account change");
});

test("a session refresh running across a sign-out does not restore the signed-out account's tokens or send its request", async () => {
  const w = world();
  w.signInAs(A);
  w.expire(A); // the access token has expired, so the read starts a session refresh
  w.holdRefresh = true;
  w.respond = async () => ({ status: 200, body: {} });
  const pending = w.api.authedFetch("/api/career/experiences");
  await until(() => w.heldRefreshes.length === 1);
  w.ctx("clearCognitoSessionKeys()"); // sign out clears this tab's SDK keys
  w.finishRefresh(w.heldRefreshes.shift(), {});
  await assert.rejects(pending, CHANGED);
  assert.strictEqual(w.fetches.length, 0, "the read is not sent with the signed-out account's token");
  assert.strictEqual(w.storage.getItem(P + A + ".accessToken"), null, "the signed-out tokens are not written back");
  assert.strictEqual(w.storage.getItem(LAST), null);
});

// ---- #517: a stale session call must stop before its next provider call, and must not clear a newer sign-in ------------------------
// A newer sign-in in this tab, as signIn() does it: the epoch moves, then the SDK writes the new account's tokens.
function newerSignIn(w, sub) {
  w.ctx("moveSessionEpoch()");
  w.signInAs(sub);
}
const STALE = /sign-in changed/;
const subOf = (token) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub;
// The SDK's keys only. The page also writes its one-time sign-in notice into this tab's storage, which is not part of the sign-in.
const sdkKeys = (w) => Object.fromEntries(Object.entries(w.store).filter(([key]) => key.startsWith(P)));

test("#517 (A): a first session call held across a lock and a newer sign-in starts no second SDK refresh and changes no storage", async () => {
  const w = world();
  w.signInAs(A);
  w.holdRefresh = true;
  let release;
  w.respond = (call) => (call.method === "DELETE" ? Promise.resolve({ status: 200, body: {} })
    : new Promise((resolve) => { release = () => resolve({ status: 401, body: {} }); }));
  const pending = w.api.authedFetch("/api/career/experiences");
  await until(() => w.fetches.length === 1);
  w.expire(A); // the token expires while the read is in flight, so the forced refresh's first session call refreshes
  release();
  await until(() => w.heldRefreshes.length === 1);
  w.ctx("lockPageWithoutReload()"); // the erasure is confirmed: the old page locks
  w.ctx(`clearCognitoSessionKeysFor(${JSON.stringify(A)})`); // A's keys are cleared
  newerSignIn(w, B);
  const before = sdkKeys(w);
  w.holdRefresh = false; // if the fix is missing, the second refresh completes instead of hanging the test
  w.finishRefresh(w.heldRefreshes.shift(), {}); // A's first session call answers after the lock and the switch
  await assert.rejects(pending, CHANGED);
  assert.strictEqual(w.refreshCalls.length, 1, "no second SDK refresh may start from a stale call");
  assert.strictEqual(w.fetches.length, 1, "nothing else is sent");
  assert.deepStrictEqual(sdkKeys(w), before, "neither account's storage changes");
});

test("#517 (B): a first session call that errors after a newer sign-in is stale: the page closes and the newer sign-in stays", async () => {
  const w = world();
  w.signInAs(A);
  w.holdRefresh = true;
  let release;
  w.respond = (call) => (call.method === "DELETE" ? Promise.resolve({ status: 200, body: {} })
    : new Promise((resolve) => { release = () => resolve({ status: 401, body: {} }); }));
  const pending = w.api.authedFetch("/api/career/experiences");
  await until(() => w.fetches.length === 1);
  w.expire(A);
  release();
  await until(() => w.heldRefreshes.length === 1);
  newerSignIn(w, B); // the old page is not locked; another sign-in lands in this tab
  const before = sdkKeys(w);
  w.holdRefresh = false;
  w.finishRefresh(w.heldRefreshes.shift(), { error: "NotAuthorizedException" });
  await assert.rejects(pending, CHANGED);
  assert.strictEqual(w.reloads, 1, "the old page closes");
  assert.strictEqual(w.refreshCalls.length, 1, "no second SDK refresh");
  assert.strictEqual(w.storage.getItem(LAST), B);
  assert.deepStrictEqual(sdkKeys(w), before, "the stale NotAuthorized clears nothing: B's sign-in and A's keys are as they were");
});

test("#517 (B): a forced refresh that comes back NotAuthorized after a newer sign-in closes the old page and clears nothing", async () => {
  const w = world();
  w.signInAs(A);
  w.holdRefresh = true;
  w.respond = (call) => Promise.resolve(call.method === "DELETE" ? { status: 200, body: {} } : { status: 401, body: {} });
  const pending = w.api.authedFetch("/api/career/experiences");
  await until(() => w.heldRefreshes.length === 1);
  newerSignIn(w, B); // the page is still open; nothing has locked it
  const before = sdkKeys(w);
  w.holdRefresh = false;
  w.finishRefresh(w.heldRefreshes.shift(), { error: "NotAuthorizedException" });
  await assert.rejects(pending, CHANGED);
  assert.strictEqual(w.reloads, 1, "the old page closes");
  assert.strictEqual(w.refreshCalls.length, 1);
  assert.deepStrictEqual(sdkKeys(w), before, "the stale NotAuthorized clears nothing");
});

test("control #517: a NotAuthorized refresh for the page's own, still-current account ends that session and clears its keys", async () => {
  const w = world();
  w.signInAs(A);
  w.holdRefresh = true;
  w.respond = (call) => Promise.resolve(call.method === "DELETE" ? { status: 200, body: {} } : { status: 401, body: {} });
  const pending = w.api.authedFetch("/api/career/experiences");
  await until(() => w.heldRefreshes.length === 1);
  w.holdRefresh = false;
  w.finishRefresh(w.heldRefreshes.shift(), { error: "NotAuthorizedException" });
  await assert.rejects(pending, /Your session has ended/);
  assert.strictEqual(w.reloads, 1);
  assert.strictEqual(w.storage.getItem(LAST), null);
  assert.strictEqual(w.storage.getItem(P + A + ".accessToken"), null, "the expired session of the current account is cleared");
});

test("#517 (A/B): a forced refresh that succeeds after a newer sign-in writes nothing and closes the old page", async () => {
  const w = world();
  w.signInAs(A);
  w.holdRefresh = true;
  w.respond = (call) => Promise.resolve(call.method === "DELETE" ? { status: 200, body: {} } : { status: 401, body: {} });
  const pending = w.api.authedFetch("/api/career/experiences");
  await until(() => w.heldRefreshes.length === 1);
  newerSignIn(w, B);
  const before = sdkKeys(w);
  w.holdRefresh = false;
  w.finishRefresh(w.heldRefreshes.shift(), {}); // A's refresh answers with a new token pair
  await assert.rejects(pending, CHANGED);
  assert.strictEqual(w.reloads, 1);
  assert.strictEqual(w.refreshCalls.length, 1);
  assert.deepStrictEqual(sdkKeys(w), before, "A's late tokens are not written and B's sign-in is kept");
});

test("#517 (B): a 401 for a read sent before a newer sign-in starts no refresh and keeps the newer sign-in", async () => {
  const w = world();
  w.signInAs(A);
  let release;
  w.respond = (call) => (call.method === "DELETE" ? Promise.resolve({ status: 200, body: {} })
    : new Promise((resolve) => { release = () => resolve({ status: 401, body: {} }); }));
  const pending = w.api.authedFetch("/api/career/experiences");
  await until(() => w.fetches.length === 1);
  newerSignIn(w, B);
  const before = sdkKeys(w);
  release();
  await assert.rejects(pending, CHANGED);
  assert.strictEqual(w.refreshCalls.length, 0, "no refresh may be started for a different account");
  assert.strictEqual(w.reloads, 1);
  assert.deepStrictEqual(sdkKeys(w), before, "B's sign-in is not cleared by the page closing");
});

test("#517 (A/B): a session call started before a newer sign-in is never handed to a call made after it", async () => {
  const w = world();
  w.signInAs(A);
  w.expire(A);
  w.holdRefresh = true;
  const first = w.ctx("getValidSession()");
  first.catch(() => {}); // settled by the test below
  await until(() => w.heldRefreshes.length === 1);
  newerSignIn(w, B);
  let second = null;
  w.ctx("getValidSession()").then((session) => { second = { session }; }, (error) => { second = { error }; });
  await until(() => second !== null);
  assert.ok(second.session, "the new call gets a session");
  assert.strictEqual(subOf(second.session.getAccessToken().getJwtToken()), B, "and it is B's session");
  const before = sdkKeys(w);
  w.holdRefresh = false;
  w.finishRefresh(w.heldRefreshes.shift(), {}); // A's old call answers now
  await assert.rejects(first, STALE);
  assert.strictEqual(w.refreshCalls.length, 1, "B's valid session needed no refresh");
  assert.strictEqual(w.storage.getItem(LAST), B);
  assert.deepStrictEqual(sdkKeys(w), before, "A's late answer writes nothing");
});
