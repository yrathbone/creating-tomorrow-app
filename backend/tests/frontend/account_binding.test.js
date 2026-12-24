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

// One dashboard tab. sdk.user is the single account the tab's SDK holds right now (null = signed out).
// (#567) world(previous) builds a reloaded page on the SAME tab: the same storage and the same SDK. A reload runs login.js again, as a browser does.
function world(previous) {
  const store = previous ? previous.store : {};
  const storage = {
    get length() { return Object.keys(store).length; },
    key: (i) => Object.keys(store)[i] || null,
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  const w = {
    store, reloads: 0, pageshow: null, fetches: [], timers: [],
    sdk: previous ? previous.sdk : { user: null, getSessionError: null, onRefresh: (u) => ({ sub: u.sub, seq: u.seq + 1 }), holdSession: false, heldSessions: [], holdRefresh: false, heldRefreshes: [] },
    deleted: [],
    // Answers each scripted request. Default: 200 with an empty body.
    respond: async () => ({ status: 200, body: {} }),
  };
  const session = (u) => ({
    isValid: () => true,
    getAccessToken: () => ({ getJwtToken: () => jwt(u.sub, u.seq) }),
    getRefreshToken: () => ({ getToken: () => "refresh-" + u.sub }),
  });
  class CognitoUser {
    // As the real SDK: the user object carries its username (#512). In this fake the username is the account's sub.
    // The SDK's constructor takes { Username, Pool, Storage } (the page's calls); the pool's current user passes the name alone.
    constructor(arg) { this.username = arg !== null && typeof arg === "object" ? arg.Username : arg; }
    getUsername() { return this.username; }
    getSession(cb) {
      if (w.sdk.holdSession) return w.sdk.heldSessions.push(cb);
      if (w.sdk.getSessionError) return cb(w.sdk.getSessionError, null);
      if (!w.sdk.user) return cb(new Error("No current user"), null);
      const s = session(w.sdk.user);
      w.store["CognitoIdentityServiceProvider." + CLIENT_ID + "." + this.username + ".accessToken"] = s.getAccessToken().getJwtToken();
      cb(null, s);
    }
    refreshSession(refreshToken, cb) {
      if (w.sdk.holdRefresh) return w.sdk.heldRefreshes.push(cb);
      if (!w.sdk.user) return cb(new Error("No current user"), null);
      w.sdk.user = w.sdk.onRefresh(w.sdk.user);
      cb(null, session(w.sdk.user));
    }
    signOut(cb) { w.sdk.user = null; cb(); }
    deleteUser(cb) { w.deleted.push(w.sdk.user ? w.sdk.user.sub : null); cb(null, "SUCCESS"); }
  }
  class CognitoUserPool {
    // As the real SDK (#516): the user is the one LastAuthUser names. When a test stores no pointer, the username is the account's sub.
    getCurrentUser() { return w.sdk.user ? new CognitoUser(w.store[LAST_AUTH_USER_KEY] || w.sdk.user.sub) : null; }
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
        // A test can hold the body read open (#512): the body is handed over only once w.bodyGate resolves.
        json: async () => { if (w.bodyGate) await w.bodyGate(); return r.body; }, text: async () => JSON.stringify(r.body),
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
    " currentPageOwnerSub: typeof currentPageOwnerSub === 'function' ? currentPageOwnerSub : () => null," +
    " currentPageOwner: typeof currentPageOwner === 'function' ? currentPageOwner : () => null," +
    " deleteCurrentCognitoUser: typeof deleteCurrentCognitoUser === 'function' ? deleteCurrentCognitoUser : null," +
    " finishSignIn: typeof finishSignIn === 'function' ? finishSignIn : null };";
  vm.runInContext(preload.join("\n") + "\n" + read("login.js") + exportsLine, sandbox);
  w.api = sandbox.__api;
  w.noticeFor = () => storage.getItem(NOTICE_KEY);
  w.el = (id) => sandbox.document.getElementById(id);
  w.session = session;
  w.releaseSessions = (user) => { const held = w.sdk.heldSessions.splice(0); held.forEach((cb) => cb(null, session(user))); };
  w.releaseRefresh = (user) => { const held = w.sdk.heldRefreshes.splice(0); held.forEach((cb) => cb(null, session(user))); };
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

test("same-account 401 on a read: one refresh for the same account, then the read is resent once with the fresh token", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  let first = true;
  w.respond = async () => {
    if (first) { first = false; return { status: 401, body: { detail: "expired" } }; }
    return { status: 200, body: { saved: true } };
  };
  const res = await w.api.authedFetch("/api/career/me");
  assert.strictEqual(res.status, 200);
  assert.strictEqual(w.fetches.length, 2, "one retry, not a loop");
  assert.strictEqual(w.fetches[0].auth, "Bearer " + jwt(A, 1));
  assert.strictEqual(w.fetches[1].auth, "Bearer " + jwt(A, 2), "the retry uses the same account's fresh token");
  assert.strictEqual(w.reloads, 0);
});

// #513: a save or delete is never sent again automatically. The server refuses an expired token before any route handler runs (backend/auth/
// dependencies.py), so nothing changed. The token is still refreshed for the SAME account, and the person is told to send it again on purpose.
for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
  test(`same-account 401 on a ${method}: refreshed for the same account, NOT sent again, and the person is told nothing changed`, async () => {
    const w = world();
    w.sdk.user = { sub: A, seq: 1 };
    let first = true;
    w.respond = async () => {
      if (first) { first = false; return { status: 401, body: { detail: "expired" } }; }
      return { status: 200, body: { saved: true } };
    };
    const request = Object.assign({}, SAVE, { method });
    await assert.rejects(w.api.authedFetch("/api/career/experiences", request), /nothing was changed/);
    assert.strictEqual(w.fetches.length, 1, "the mutation was not replayed");
    assert.strictEqual(w.reloads, 0);
    assert.strictEqual(w.api.currentPageOwnerSub(), A, "the page stays bound to the same account");
    // The person sends it again on purpose: the refreshed token for the same account is used, once.
    const again = await w.api.authedFetch("/api/career/experiences", request);
    assert.strictEqual(again.status, 200);
    assert.strictEqual(w.fetches.length, 2);
    assert.strictEqual(w.fetches[1].auth, "Bearer " + jwt(A, 2));
  });
}

test("#513 control: a save whose 401 refresh answers for ANOTHER account is never sent, and nothing of B's is used", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  w.sdk.onRefresh = () => ({ sub: B, seq: 2 });
  let first = true;
  w.respond = async () => {
    if (first) { first = false; return { status: 401, body: { detail: "expired" } }; }
    return { status: 200, body: {} };
  };
  await assert.rejects(w.api.authedFetch("/api/career/experiences", SAVE), CHANGED);
  assert.strictEqual(w.fetches.length, 1, "the save is not sent again, and never with B's token");
  assert.ok(w.fetches.every((f) => f.auth !== "Bearer " + jwt(B, 2)));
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

// ---- #510 (from the #509 audit): one irreversible lock per page ------------------------------------------------------------
// Each test below fails on the pinned base (#509, 215c86d) and passes on the corrected head. Fictional accounts only.

test("P1 #510: a late answer for A is refused after the page locked on B, even when the sign-in service later reports A again", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  let release;
  w.respond = (call) => (call.url === "/api/career/experiences" ? new Promise((resolve) => { release = resolve; }) : { status: 200, body: {} });
  const pending = w.api.authedFetch("/api/career/experiences");
  await settle();
  w.sdk.user = { sub: B, seq: 1 };
  await assert.rejects(w.api.authedFetch("/api/career/me"), CHANGED); // the page locks on B
  assert.strictEqual(w.reloads, 1);
  w.sdk.user = { sub: A, seq: 2 }; // the sign-in service reports A again
  release({ status: 200, body: { secret: "A's entries" } });
  await assert.rejects(pending, CHANGED, "A's late answer is not handed back");
  assert.strictEqual(w.fetches.length, 1, "only A's first request left the page; B's check was refused before anything was sent");
  assert.strictEqual(w.api.currentPageOwnerSub(), null);
});

test("P1 #510: a sign-out in flight refuses a late answer, even if the sign-in service still reports the account", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  await w.api.authedFetch("/api/career/me"); // the page is bound to A
  let release;
  w.respond = () => new Promise((resolve) => { release = resolve; });
  const pending = w.api.authedFetch("/api/career/experiences");
  await settle();
  await w.el("nav-signout").fire("click"); // Sign Out starts
  w.sdk.user = { sub: A, seq: 2 }; // the sign-in service still answers for A
  assert.strictEqual(w.api.currentPageOwnerSub(), null, "a page that is signing out owns nothing");
  release({ status: 200, body: { secret: "A's entries" } });
  await assert.rejects(pending, CHANGED, "nothing from A is handed back after Sign Out");
});

test("P1 #510: a request still waiting for its session when Sign Out starts sends nothing", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  w.sdk.holdSession = true;
  const pending = w.api.authedFetch("/api/career/experiences", SAVE);
  await settle();
  await w.el("nav-signout").fire("click");
  w.releaseSessions({ sub: A, seq: 1 }); // the session answer that was pending arrives with A
  await assert.rejects(pending, CHANGED);
  assert.strictEqual(w.fetches.length, 0, "no token was used and nothing was sent after Sign Out");
});

test("P1 #510: a 401 retry whose refresh answers after the page locked is never sent", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  let first = true;
  w.respond = async () => {
    if (first) { first = false; return { status: 401, body: { detail: "expired" } }; }
    return { status: 200, body: {} };
  };
  w.sdk.holdRefresh = true;
  const pending = w.api.authedFetch("/api/career/experiences", SAVE);
  await settle(); // the 401 came back; the refresh is waiting
  w.sdk.user = { sub: B, seq: 1 };
  await assert.rejects(w.api.authedFetch("/api/career/me"), CHANGED); // the page locks on B
  w.releaseRefresh({ sub: A, seq: 2 }); // the refresh now answers for A
  await assert.rejects(pending, CHANGED);
  assert.strictEqual(w.fetches.length, 1, "A's request was not resent after the lock");
  assert.strictEqual(w.reloads, 1);
});

test("P1 #510: a response body read after the page locked is not handed back to the page", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  w.respond = async () => ({ status: 200, body: { secret: "A's entries" } });
  const res = await w.api.authedFetch("/api/career/experiences");
  w.sdk.user = { sub: B, seq: 1 };
  await assert.rejects(w.api.authedFetch("/api/career/me"), CHANGED); // the page locks on B
  await assert.rejects(res.json(), CHANGED, "the body is not read out to the page");
});

test("P1 #510: a body read before any lock still works (control)", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  w.respond = async () => ({ status: 200, body: { entries: [] } });
  const res = await w.api.authedFetch("/api/career/experiences");
  assert.deepStrictEqual(await res.json(), { entries: [] });
});

// ---- #510: account deletion (a direct SDK action) is checked against the account the page belongs to ----------------------
test("P1 #510: account deletion never removes another account that is now in this tab", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  await w.api.authedFetch("/api/career/me"); // the page is bound to A
  w.sdk.user = { sub: B, seq: 1 }; // this tab now holds B
  await assert.rejects(w.api.deleteCurrentCognitoUser(A, A), /different account/);
  assert.deepStrictEqual(w.deleted, [], "B's sign-in account was not deleted");
});

test("P1 #510: account deletion removes the page's own account (control)", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  await w.api.deleteCurrentCognitoUser(A, A); // the page's sign-in name is the one the tab holds (no pointer: the sub)
  assert.deepStrictEqual(w.deleted, [A]);
});

// ---- #518: the page keeps its account and that account's sign-in name, for owner-bound cleanup ----------------------------------
test("P1 #518: the page records its account and that account's sign-in name at binding, and owns nothing once locked", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  w.store[LAST_AUTH_USER_KEY] = "member@example.invalid"; // the sign-in name the SDK keeps this account under
  assert.strictEqual(w.api.currentPageOwner(), null, "nothing is bound before the first verified request");
  await w.api.authedFetch("/api/career/me");
  const owner = w.api.currentPageOwner(); // an object from the VM, so compare its fields rather than its prototype
  assert.strictEqual(owner.sub, A);
  assert.strictEqual(owner.username, "member@example.invalid");
  w.sdk.user = { sub: B, seq: 1 };
  await assert.rejects(w.api.authedFetch("/api/career/me"), CHANGED); // the page locks on B
  assert.strictEqual(w.api.currentPageOwner(), null, "a locked page owns nothing");
});

test("P1 #518: a same-account renewal keeps the sign-in name the page bound to (control)", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  await w.api.authedFetch("/api/career/me");
  const bound = w.api.currentPageOwner();
  w.sdk.user = { sub: A, seq: 2 }; // the SDK refreshed the same account's token
  await w.api.authedFetch("/api/career/me");
  assert.deepStrictEqual(w.api.currentPageOwner(), bound);
});

// ---- #510: back and forward, before the account is verified again ----------------------------------------------------------
test("back/forward #510: the restored copy is hidden until its account is verified again, then shown", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  w.store[LAST_AUTH_USER_KEY] = "member@example.invalid";
  await w.api.authedFetch("/api/career/me");
  w.sdk.holdSession = true;
  w.pageshow({ persisted: true });
  assert.strictEqual(w.el("main-content").hidden, true, "nothing from the restored copy is shown while it is verified");
  w.releaseSessions({ sub: A, seq: 1 });
  await settle();
  assert.strictEqual(w.el("main-content").hidden, false, "shown again: the same account is still signed in");
  assert.strictEqual(w.reloads, 0);
});

test("back/forward #510: a transient sign-in error keeps the restored copy hidden and reloads to the normal check", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  w.store[LAST_AUTH_USER_KEY] = "member@example.invalid";
  await w.api.authedFetch("/api/career/me");
  w.sdk.getSessionError = Object.assign(new Error("offline"), { code: "NetworkError" });
  w.pageshow({ persisted: true });
  assert.strictEqual(w.el("main-content").hidden, true);
  await settle();
  assert.strictEqual(w.el("main-content").hidden, true, "still hidden: its account is not verified");
  assert.strictEqual(w.reloads, 1, "the page reloads to the normal sign-in check");
});

// ---- owner switch during the response body read (#512 probe) ----------------------------------------------------------------
test("control: same owner during a body read (token refreshed meanwhile) hands the body back", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  const res = await w.api.authedFetch("/api/career/me");
  let open;
  w.bodyGate = () => new Promise((resolve) => { open = resolve; });
  const reading = res.json();
  w.sdk.user = { sub: A, seq: 2 }; // the same account's token is refreshed while the body is read
  open();
  assert.deepStrictEqual(await reading, {});
  assert.strictEqual(w.api.currentPageOwnerSub(), A);
  assert.strictEqual(w.reloads, 0);
});

test("owner switch during a body read: A's body is not handed back, and the page locks", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  w.respond = async () => ({ status: 200, body: { resume_data: "A's data" } });
  const res = await w.api.authedFetch("/api/career/me");
  let open;
  w.bodyGate = () => new Promise((resolve) => { open = resolve; });
  const reading = res.json();
  w.sdk.user = { sub: B, seq: 1 }; // the sign-in service now reports B while A's body is being read
  open();
  await assert.rejects(reading, CHANGED);
  assert.strictEqual(w.api.currentPageOwnerSub(), null, "the page is locked to nobody");
  const sent = w.fetches.length;
  await assert.rejects(w.api.authedFetch("/api/career/me"), CHANGED);
  assert.strictEqual(w.fetches.length, sent, "nothing more is sent from this page");
});

// (#567) The page reloads after a fail-closed account change. The tab's stored sign-in is kept (#517), so the reloaded page must not bind to it
// without a new sign-in: it shows the notice, and nothing is sent from it until the person signs in again on that page.
test("#567 P1: the page reloaded after a cross-account refresh shows the notice and sends nothing, although the tab holds B", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  let first = true;
  w.respond = async () => { if (first) { first = false; return { status: 401, body: {} }; } return { status: 200, body: {} }; };
  w.sdk.onRefresh = () => ({ sub: B, seq: 1 });
  await assert.rejects(w.api.authedFetch("/api/career/me"), CHANGED);
  assert.strictEqual(w.reloads, 1, "the page reloads to the sign-in form");
  assert.strictEqual(w.sdk.user.sub, B, "the tab now holds B's sign-in");
  const before = Object.keys(w.store).filter((k) => k !== NOTICE_KEY).sort().join("|");
  const page = world(w);
  await settle();
  assert.strictEqual(page.fetches.length, 0, "the reloaded page sends nothing, as A or as B");
  assert.strictEqual(page.el("step-login").hidden, false, "the sign-in form is shown");
  assert.strictEqual(page.el("login-error").hidden, false);
  assert.match(page.el("login-error").textContent, CHANGED, "with the notice");
  assert.strictEqual(page.reloads, 0);
  assert.strictEqual(Object.keys(page.store).filter((k) => k !== NOTICE_KEY).sort().join("|"), before, "no stored key is removed or written");
  await assert.rejects(page.api.authedFetch("/api/career/me"), CHANGED);
  assert.strictEqual(page.fetches.length, 0, "a request from the awaiting page is refused before anything is sent");
});

test("#567 back/forward on the awaiting page: the restored copy does not reload and does not bind to the tab's account", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  let first = true;
  w.respond = async () => { if (first) { first = false; return { status: 401, body: {} }; } return { status: 200, body: {} }; };
  w.sdk.onRefresh = () => ({ sub: B, seq: 1 });
  await assert.rejects(w.api.authedFetch("/api/career/me"), CHANGED);
  w.store[LAST_AUTH_USER_KEY] = B; // the tab's sign-in pointer names B, as the SDK leaves it
  const page = world(w);
  await settle();
  assert.strictEqual(page.reloads, 0);
  await page.pageshow({ persisted: true });
  await settle();
  assert.strictEqual(page.reloads, 0, "a restored copy of the awaiting page is not reloaded into B's account");
  assert.strictEqual(page.fetches.length, 0, "nothing is sent");
  assert.strictEqual(page.el("step-login").hidden, false, "the sign-in form stays on screen");
});

test("#567 a deliberate sign-in on the awaiting page binds it to the account that signed in, and only that account", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  let first = true;
  w.respond = async () => { if (first) { first = false; return { status: 401, body: {} }; } return { status: 200, body: {} }; };
  w.sdk.onRefresh = () => ({ sub: B, seq: 1 });
  await assert.rejects(w.api.authedFetch("/api/career/me"), CHANGED);
  w.store[LAST_AUTH_USER_KEY] = B;
  const page = world(w);
  await settle();
  // The person signs in again on this page as A. The sign-in service and the tab's pointer now name A.
  page.sdk.user = { sub: A, seq: 2 };
  page.store[LAST_AUTH_USER_KEY] = A;
  await page.api.finishSignIn(jwt(A, 2));
  const sentAs = page.fetches.map((f) => f.auth);
  assert.ok(sentAs.length >= 1, "the signed-in page makes its first request");
  assert.ok(sentAs.every((a) => a && a.includes(jwt(A, 2))), "every request carries A's token");
  assert.ok(sentAs.every((a) => !a.includes(jwt(B, 1))), "no request carries B's token");
  assert.strictEqual(page.api.currentPageOwnerSub(), A, "the page is bound to A after the sign-in");
});

test("#567 the awaiting state is set only by the account-changed notice, and cleared only by a sign-in on the page", () => {
  const login = read("login.js");
  const restoreAt = login.indexOf("async function restoreSession()");
  const noticeAt = login.indexOf("if (notice === ACCOUNT_CHANGED_MESSAGE) {", restoreAt);
  const storedAt = login.indexOf("if (!hasStoredSessionKeys()) {", restoreAt);
  assert.ok(restoreAt > 0 && noticeAt > restoreAt, "the notice check is in restoreSession");
  assert.ok(noticeAt < storedAt, "the notice check runs before the stored sign-in is used");
  assert.match(login, /awaitingSignIn = true;\n\s*showLoginForm\(notice\);\n\s*return;/, "the notice path shows the sign-in form and returns");
  const fetchAt = login.indexOf("async function authedFetch(");
  assert.match(login.slice(fetchAt, fetchAt + 400), /pageIsLocked\(\) \|\| awaitingSignIn/, "authedFetch refuses while awaiting");
  const finishAt = login.indexOf("async function finishSignIn(");
  assert.match(login.slice(finishAt, finishAt + 200), /awaitingSignIn = false;/, "finishSignIn clears it before its request");
  assert.match(login, /if \(awaitingSignIn\) return;/, "the back/forward handler does not bind an awaiting page");
});
