// Account binding on the career dashboard (#509, from the #458 finding): every protected request, refresh, retry and late result belongs to
// ONE verified account. Runs the REAL frontend/career/js/auth.js and frontend/career/login.js in a bare VM with a FAKE Cognito SDK, a scripted
// fetch and stand-in page elements. Accounts are fictional; no network, no real token, no real sign-in.
// Run:  node --test backend/tests/frontend/account_binding.test.js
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
const LAST_AUTH_USER_KEY = "CognitoIdentityServiceProvider." + CLIENT_ID + ".LastAuthUser";
const NOTICE_KEY = "ct.auth-notice";
const CHANGED = /closed because the sign-in changed/;

// A fake access token for an account. sub omitted = a token whose identity cannot be read.
function jwt(sub, seq) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const payload = sub === undefined ? { token_use: "access", seq } : { sub, token_use: "access", seq };
  return enc({ alg: "RS256", kid: "fictional" }) + "." + enc(payload) + ".signature";
}

function stubElement(id) {
  return {
    id, hidden: false, disabled: false, value: "", textContent: "", innerHTML: "", className: "", dataset: {}, style: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, getAttribute: () => null, removeAttribute() {}, removeChild() {}, remove() {}, focus() {}, scrollIntoView() {},
    appendChild(c) { this.children.push(c); return c; },
    querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
  };
}

// One dashboard tab. sdk.user is the single account the tab's SDK holds right now (null = signed out).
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
    store, reloads: 0, pageshow: null, fetches: [], timers: [],
    sdk: { user: null, getSessionError: null, onRefresh: (u) => ({ sub: u.sub, seq: u.seq + 1 }) },
    // Answers each scripted request. Default: 200 with an empty body.
    respond: async () => ({ status: 200, body: {} }),
  };
  const session = (u) => ({
    isValid: () => true,
    getAccessToken: () => ({ getJwtToken: () => jwt(u.sub, u.seq) }),
    getRefreshToken: () => ({ getToken: () => "refresh-" + u.sub }),
  });
  class CognitoUser {
    getSession(cb) {
      if (w.sdk.getSessionError) return cb(w.sdk.getSessionError, null);
      if (!w.sdk.user) return cb(new Error("No current user"), null);
      cb(null, session(w.sdk.user));
    }
    refreshSession(refreshToken, cb) {
      if (!w.sdk.user) return cb(new Error("No current user"), null);
      w.sdk.user = w.sdk.onRefresh(w.sdk.user);
      cb(null, session(w.sdk.user));
    }
    signOut(cb) { w.sdk.user = null; cb(); }
  }
  class CognitoUserPool {
    getCurrentUser() { return w.sdk.user ? new CognitoUser() : null; }
  }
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
      const call = { url, method: init.method || "GET", auth: headers.Authorization || null, body: init.body === undefined ? null : init.body };
      w.fetches.push(call);
      return w.respond(call).then((r) => ({
        status: r.status, ok: r.status >= 200 && r.status < 300,
        json: async () => r.body, text: async () => JSON.stringify(r.body),
      }));
    },
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    setTimeout, clearTimeout, console,
    AmazonCognitoIdentity: { CognitoUserPool, CognitoUser, CognitoUserAttribute: class {} },
  };
  sandbox.window = {
    location: { reload() { w.reloads += 1; }, replace() {} },
    sessionStorage: storage,
    localStorage: { length: 0, key: () => null, getItem: () => null, removeItem() {}, setItem() {} },
    addEventListener(type, fn) { if (type === "pageshow") w.pageshow = fn; },
  };
  vm.createContext(sandbox);
  // The page loads these before login.js (see login.html), in this order.
  const preload = [read("js", "auth.js"), fs.readFileSync(path.join(CAREER, "..", "loading.js"), "utf8"), read("js", "visualCards.js"),
    read("js", "resumeLayout.js"), read("js", "resumeDownload.js"), read("js", "roleConfirmation.js")];
  // Exports only what exists, so the same file can also run against an older login.js (a positive control).
  const exportsLine = "\nthis.__api = { authedFetch," +
    " confirmPageOwner: typeof confirmPageOwner === 'function' ? confirmPageOwner : null," +
    " currentPageOwnerSub: typeof currentPageOwnerSub === 'function' ? currentPageOwnerSub : () => null };";
  vm.runInContext(preload.join("\n") + "\n" + read("login.js") + exportsLine, sandbox);
  w.api = sandbox.__api;
  w.noticeFor = () => storage.getItem(NOTICE_KEY);
  return w;
}

// Lets queued promise callbacks and timers run.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const SAVE = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "A's entry" }) };

// ---- same-account controls --------------------------------------------------------------------------------------------------
test("same account: the request carries that account's token, and the page binds to that account", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  const res = await w.api.authedFetch("/api/career/me");
  assert.strictEqual(res.status, 200);
  assert.strictEqual(w.fetches.length, 1);
  assert.strictEqual(w.fetches[0].auth, "Bearer " + jwt(A, 1));
  assert.strictEqual(w.api.currentPageOwnerSub(), A);
  assert.strictEqual(w.reloads, 0);
});

test("same account, repeated calls keep working and never lock the page", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  for (let i = 0; i < 3; i += 1) assert.strictEqual((await w.api.authedFetch("/api/career/me")).status, 200);
  assert.strictEqual(w.fetches.length, 3);
  assert.strictEqual(w.reloads, 0);
  assert.strictEqual(w.api.currentPageOwnerSub(), A);
});

test("same-account 401: one refresh for the same account, then the request is resent once with the fresh token", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  let first = true;
  w.respond = async () => {
    if (first) { first = false; return { status: 401, body: { detail: "expired" } }; }
    return { status: 200, body: { saved: true } };
  };
  const res = await w.api.authedFetch("/api/career/experiences", SAVE);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(w.fetches.length, 2, "one retry, not a loop");
  assert.strictEqual(w.fetches[0].auth, "Bearer " + jwt(A, 1));
  assert.strictEqual(w.fetches[1].auth, "Bearer " + jwt(A, 2), "the retry uses the same account's fresh token");
  assert.strictEqual(w.fetches[1].body, SAVE.body, "the same request body, sent once more for the same account");
  assert.strictEqual(w.reloads, 0);
});

// ---- the #458 P1: a refresh that resolves to ANOTHER account -------------------------------------------------------------
test("P1: a 401 whose refresh resolves to another account never sends A's request with B's token and fails closed", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  let first = true;
  w.respond = async () => {
    if (first) { first = false; return { status: 401, body: { detail: "expired" } }; }
    return { status: 200, body: {} };
  };
  w.sdk.onRefresh = () => ({ sub: B, seq: 1 });
  await assert.rejects(w.api.authedFetch("/api/career/experiences", SAVE), CHANGED);
  assert.strictEqual(w.fetches.length, 1, "the A-authored request is not resent");
  assert.ok(w.fetches.every((f) => !f.auth.includes(jwt(B, 1))), "no request carries B's token");
  assert.strictEqual(w.reloads, 1, "the page reloads to the sign-in form");
  assert.match(w.noticeFor(), CHANGED);
  await assert.rejects(w.api.authedFetch("/api/career/me"), CHANGED);
  assert.strictEqual(w.fetches.length, 1, "a locked page sends nothing further");
});

test("account switch before sending: another account's token is refused and nothing is sent", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  await w.api.authedFetch("/api/career/me");
  w.sdk.user = { sub: B, seq: 1 };
  await assert.rejects(w.api.authedFetch("/api/career/experiences", SAVE), CHANGED);
  assert.strictEqual(w.fetches.length, 1, "only the first, A-owned request was sent");
  assert.strictEqual(w.reloads, 1);
});

test("late answer after an account switch: the result is never handed back to the page", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  let release;
  w.respond = () => new Promise((resolve) => { release = resolve; });
  const pending = w.api.authedFetch("/api/career/experiences");
  await settle();
  w.sdk.user = { sub: B, seq: 1 }; // the tab now holds B while A's request is still out
  release({ status: 200, body: { secret: "A's entries" } });
  await assert.rejects(pending, CHANGED);
  assert.strictEqual(w.reloads, 1);
});

test("late answer after logout: the result is refused and the page reloads to the sign-in form", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  let release;
  w.respond = () => new Promise((resolve) => { release = resolve; });
  const pending = w.api.authedFetch("/api/career/experiences");
  await settle();
  w.sdk.user = null; // signed out while the request is in flight
  release({ status: 200, body: { secret: "A's entries" } });
  await assert.rejects(pending, CHANGED);
  assert.strictEqual(w.reloads, 1);
});

test("a token whose account cannot be read fails closed before anything is sent", async () => {
  const w = world();
  w.sdk.user = { sub: undefined, seq: 1 };
  await assert.rejects(w.api.authedFetch("/api/career/me"), CHANGED);
  assert.strictEqual(w.fetches.length, 0);
  assert.strictEqual(w.reloads, 1);
});

test("a transient sign-in service error on the late check is reported as such and does not end the session", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  let release;
  w.respond = () => new Promise((resolve) => { release = resolve; });
  const pending = w.api.authedFetch("/api/career/me");
  await settle();
  w.sdk.getSessionError = Object.assign(new Error("offline"), { code: "NetworkError" });
  release({ status: 200, body: {} });
  await assert.rejects(pending, /Couldn’t reach the sign-in service/);
  assert.strictEqual(w.reloads, 0, "a network hiccup is not a change of account");
  assert.strictEqual(w.api.currentPageOwnerSub(), A);
});

// ---- back and forward ------------------------------------------------------------------------------------------------------
test("back/forward: a restored copy reloads if its account is no longer the one signed in here", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  w.store[LAST_AUTH_USER_KEY] = "member@example.invalid";
  await w.api.authedFetch("/api/career/me");
  w.sdk.user = { sub: B, seq: 1 };
  w.pageshow({ persisted: true });
  await settle();
  assert.strictEqual(w.reloads, 1);
});

test("back/forward: a restored copy of the same account stays, with its unsent work", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  w.store[LAST_AUTH_USER_KEY] = "member@example.invalid";
  await w.api.authedFetch("/api/career/me");
  w.pageshow({ persisted: true });
  await settle();
  assert.strictEqual(w.reloads, 0);
});

test("back/forward: a restored copy with no sign-in left still reloads, as before", () => {
  const w = world();
  w.pageshow({ persisted: true });
  assert.strictEqual(w.reloads, 1);
});

test("a normal page load (not restored from the back/forward cache) does nothing extra", () => {
  const w = world();
  w.pageshow({ persisted: false });
  assert.strictEqual(w.reloads, 0);
});
