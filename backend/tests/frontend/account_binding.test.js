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
const REAUTH_KEY = "ct.reauth-required"; // (#568) the tab's reauthentication requirement, as login.js names it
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
// (#568) faults = { read: true } or { write: true }: the tab's storage refuses that operation on the reauthentication key only.
function world(previous, faults) {
  const store = previous ? previous.store : {};
  const storage = {
    get length() { return Object.keys(store).length; },
    key: (i) => Object.keys(store)[i] || null,
    getItem: (k) => {
      if (k === REAUTH_KEY && w.faults.read) throw new Error("storage read refused");
      return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null;
    },
    setItem: (k, v) => {
      if (k === REAUTH_KEY && w.faults.write) throw new Error("storage write refused");
      store[k] = String(v);
    },
    removeItem: (k) => {
      if (k === REAUTH_KEY && w.faults.write) throw new Error("storage write refused");
      delete store[k];
    },
  };
  const w = {
    store, faults: faults || {}, reloads: 0, pageshow: null, fetches: [], timers: [],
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
    location: { origin: "https://creatingtomorrow.net", reload() { w.reloads += 1; }, replace() {} },
    sessionStorage: storage,
    localStorage: { length: 0, key: () => null, getItem: () => null, removeItem() {}, setItem() {} },
    addEventListener(type, fn) { if (type === "pageshow") w.pageshow = fn; },
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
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

test("#567 the awaiting state is set only by the account-changed notice or the #568 requirement, and cleared only by a verified sign-in on the page", () => {
  const login = read("login.js");
  const restoreAt = login.indexOf("async function restoreSession()");
  const noticeAt = login.indexOf("if (notice === ACCOUNT_CHANGED_MESSAGE || reauthRequired()) {", restoreAt);
  const storedAt = login.indexOf("if (!hasStoredSessionKeys()) {", restoreAt);
  assert.ok(restoreAt > 0 && noticeAt > restoreAt, "the notice-or-requirement check is in restoreSession");
  assert.ok(noticeAt < storedAt, "the notice-or-requirement check runs before the stored sign-in is used");
  assert.match(login, /awaitingSignIn = true;\n\s*showLoginForm\(notice === ACCOUNT_CHANGED_MESSAGE \|\| hasStoredSessionKeys\(\) \? ACCOUNT_CHANGED_MESSAGE : notice\);\n\s*return;/,
    "the awaiting path shows the sign-in form and returns");
  const fetchAt = login.indexOf("async function authedFetch(");
  assert.match(login.slice(fetchAt, fetchAt + 900), /const mayRequest = \(\) => !pageIsLocked\(\) && \(!awaitingSignIn \|\| !!options\.verifyingSignIn\);/,
    "authedFetch refuses while awaiting, except the verification of a sign-in");
  const finishAt = login.indexOf("async function finishSignIn(");
  const finishEnd = login.indexOf("\n}\n", finishAt);
  const finish = login.slice(finishAt, finishEnd);
  // (#568) The verification comes first; the awaiting state and the requirement are cleared only after it has answered for this sign-in.
  assert.ok(finish.indexOf("verifyingSignIn: true") > 0, "finishSignIn verifies the sign-in with the backend");
  assert.ok(finish.indexOf("verifyingSignIn: true") < finish.indexOf("awaitingSignIn = false;"), "the awaiting state is cleared only after the verification");
  assert.ok(finish.indexOf("awaitingSignIn = false;") < finish.indexOf("clearReauthRequired();"), "the requirement is lifted only after the awaiting state is cleared");
  assert.strictEqual((login.match(/clearReauthRequired\(\);/g) || []).length, 1, "the requirement is lifted at exactly one place");
  assert.match(finish, /if \(!res\.ok\) throw/, "a refused verification throws before anything is cleared");
  assert.match(finish, /tokenSubject\(accessToken\) !== pageOwnerSub/, "only a verification for the account that signed in clears the requirement");
  assert.match(login, /if \(awaitingSignIn\) return;/, "the back/forward handler does not bind an awaiting page");
});

test("#568 source: the requirement is stored before a fail-closed reload, and kept only when the store accepted it", () => {
  const login = read("login.js");
  const failAt = login.indexOf("function failClosedOnAccountChange()");
  const failBody = login.slice(failAt, login.indexOf("\n}\n", failAt));
  assert.match(failBody, /const stored = rememberReauthRequired\(\);\s*\n\s*endSessionAndShowLogin\(ACCOUNT_CHANGED_MESSAGE, \{ keepStoredSignIn: stored \}\);/,
    "the requirement is stored first, and the stored sign-in is kept only when it was");
  const rememberAt = login.indexOf("function rememberReauthRequired()");
  assert.match(login.slice(rememberAt, rememberAt + 260), /getItem\(REAUTH_REQUIRED_KEY\) === "1"/, "the requirement is read back before it counts as stored");
  const reauthAt = login.indexOf("function reauthRequired()");
  assert.match(login.slice(reauthAt, reauthAt + 200), /catch \(e\) \{\s*\n\s*return true;/, "a requirement that cannot be read counts as set");
  assert.strictEqual((login.match(/sessionStorage\.(setItem|removeItem)\(REAUTH_REQUIRED_KEY/g) || []).length, 2, "only the store and the clear write the key");
  assert.match(login, /if \(reauthRequired\(\)\) \{\s*\n\s*window\.location\.reload\(\);/, "a back/forward copy from before the requirement reloads");
});

// ---- #568: the tab keeps the reauthentication requirement across repeated reloads, back/forward, refused and delayed checks --------------------

// The awaiting page after a cross-account refresh (#567): the page was bound to A, the refresh answered for B, and the fail-closed reload ran.
// Returns the reloaded page (the first load after the switch).
async function awaitingAfterSwitch(faults) {
  const w = world(undefined, faults);
  w.sdk.user = { sub: A, seq: 1 };
  let first = true;
  w.respond = async () => { if (first) { first = false; return { status: 401, body: {} }; } return { status: 200, body: {} }; };
  w.sdk.onRefresh = () => ({ sub: B, seq: 1 });
  await assert.rejects(w.api.authedFetch("/api/career/me"), CHANGED);
  return world(w, faults);
}

const SIGN_IN_PREFIX = "CognitoIdentityServiceProvider." + CLIENT_ID + ".";

test("#568 P1: the second and third reloads after a cross-account refresh still show the sign-in form, send nothing, and keep the tab's sign-ins", async () => {
  const first = await awaitingAfterSwitch();
  first.store[LAST_AUTH_USER_KEY] = B; // the tab still holds B's sign-in, as the SDK leaves it after the refresh
  const keysAfterSwitch = Object.keys(first.store).filter((k) => k !== NOTICE_KEY).sort().join("|");
  const second = world(first);
  await settle();
  assert.strictEqual(second.fetches.length, 0, "the second load sends nothing, as A or as B");
  assert.strictEqual(second.el("step-login").hidden, false, "the sign-in form is shown");
  const third = world(second);
  await settle();
  assert.strictEqual(third.fetches.length, 0, "the third load sends nothing, as A or as B");
  assert.strictEqual(third.el("step-login").hidden, false, "the sign-in form is still shown");
  assert.match(third.el("login-error").textContent, CHANGED, "the notice is shown again while the tab still holds a sign-in");
  assert.strictEqual(third.reloads, 0, "the awaiting page does not reload into the other account");
  assert.strictEqual(third.store[REAUTH_KEY], "1", "the requirement is still set");
  assert.strictEqual(Object.keys(third.store).filter((k) => k !== NOTICE_KEY).sort().join("|"), keysAfterSwitch, "no stored key is removed or written");
  await assert.rejects(third.api.authedFetch("/api/career/me"), CHANGED);
  assert.strictEqual(third.fetches.length, 0, "a request from the awaiting page is still refused before anything is sent");
});

test("#568 back/forward after repeated reloads: the restored awaiting copy does not reload and does not bind to the tab's account", async () => {
  const first = await awaitingAfterSwitch();
  first.store[LAST_AUTH_USER_KEY] = B; // the tab's sign-in pointer names B, as the SDK leaves it
  const second = world(first);
  await settle();
  const third = world(second);
  await settle();
  await third.pageshow({ persisted: true });
  await settle();
  assert.strictEqual(third.reloads, 0, "a restored copy of the awaiting page is not reloaded into B's account");
  assert.strictEqual(third.fetches.length, 0, "nothing is sent");
  assert.strictEqual(third.el("step-login").hidden, false, "the sign-in form stays on screen");
});

test("#568 back/forward: a copy from before the requirement was set reloads instead of being checked against the tab's account", async () => {
  const w = world();
  w.sdk.user = { sub: A, seq: 1 };
  await w.api.authedFetch("/api/career/me"); // bound to A, as before the switch
  // Another page of this tab records the requirement, and the tab now holds B's sign-in.
  w.store[REAUTH_KEY] = "1";
  w.store[LAST_AUTH_USER_KEY] = B;
  w.sdk.user = { sub: B, seq: 1 };
  const sentBefore = w.fetches.length;
  await w.pageshow({ persisted: true });
  await settle();
  assert.strictEqual(w.reloads, 1, "the old copy reloads to the sign-in form");
  assert.strictEqual(w.fetches.length, sentBefore, "nothing is sent from the old copy");
  assert.ok(!w.fetches.some((f) => f.auth && f.auth.includes(jwt(B, 1))), "nothing is sent as B");
});

test("#568: a sign-in whose verification is refused keeps the requirement, and the reloaded page still sends nothing", async () => {
  const page = await awaitingAfterSwitch();
  page.sdk.user = { sub: A, seq: 2 };
  page.store[LAST_AUTH_USER_KEY] = A;
  page.respond = async () => ({ status: 500, body: {} });
  await assert.rejects(page.api.finishSignIn(jwt(A, 2)), /sign you in/);
  assert.strictEqual(page.store[REAUTH_KEY], "1", "the refused verification clears nothing");
  const reloaded = world(page);
  await settle();
  assert.strictEqual(reloaded.fetches.length, 0, "the reloaded page sends nothing");
  assert.match(reloaded.el("login-error").textContent, CHANGED, "with the notice");
});

test("#568 delayed verification: the requirement stays set until the check answers, then clears for the account that signed in", async () => {
  const page = await awaitingAfterSwitch();
  page.sdk.user = { sub: A, seq: 2 };
  page.store[LAST_AUTH_USER_KEY] = A;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  page.respond = async () => { await gate; return { status: 200, body: {} }; };
  const pending = page.api.finishSignIn(jwt(A, 2));
  await settle();
  assert.strictEqual(page.fetches.length, 1, "the one verification request is in flight");
  assert.strictEqual(page.store[REAUTH_KEY], "1", "still set while the check is pending");
  release();
  await pending;
  assert.strictEqual(page.store[REAUTH_KEY], undefined, "cleared once the check answered for the signed-in account");
  assert.strictEqual(page.reloads, 0);
});

test("#568: a sign-in result for an account other than the one the tab verified clears nothing", async () => {
  const page = await awaitingAfterSwitch();
  page.sdk.user = { sub: A, seq: 2 };
  page.store[LAST_AUTH_USER_KEY] = A;
  await assert.rejects(page.api.finishSignIn(jwt(B, 1)), CHANGED);
  assert.strictEqual(page.store[REAUTH_KEY], "1", "the requirement stays set");
  const reloaded = world(page);
  await settle();
  assert.strictEqual(reloaded.fetches.length, 0, "the reloaded page sends nothing");
});

test("#568 storage refuses to read the requirement: the page shows the sign-in form and sends nothing", async () => {
  const first = await awaitingAfterSwitch();
  first.store[LAST_AUTH_USER_KEY] = B; // the tab holds B's sign-in, so a restore would send a request
  const second = world(first);
  await settle();
  const third = world(second, { read: true });
  await settle();
  assert.strictEqual(third.fetches.length, 0, "nothing is sent while the requirement cannot be read");
  assert.strictEqual(third.el("step-login").hidden, false, "the sign-in form is shown");
  assert.strictEqual(third.reloads, 0);
});

test("#568 storage refuses to store the requirement: the stored sign-in is cleared, so the reloaded page cannot restore either account", async () => {
  const w = world(undefined, { write: true });
  w.sdk.user = { sub: A, seq: 1 };
  let first = true;
  w.respond = async () => { if (first) { first = false; return { status: 401, body: {} }; } return { status: 200, body: {} }; };
  w.sdk.onRefresh = () => ({ sub: B, seq: 1 });
  await assert.rejects(w.api.authedFetch("/api/career/me"), CHANGED);
  assert.strictEqual(w.reloads, 1, "the page reloads to the sign-in form");
  const signInKeys = Object.keys(w.store).filter((k) => k.indexOf(SIGN_IN_PREFIX) === 0);
  assert.deepStrictEqual(signInKeys, [], "the stored sign-in is cleared, because the requirement could not be kept");
  const page = world(w, { write: true });
  await settle();
  assert.strictEqual(page.fetches.length, 0, "the reloaded page sends nothing, as A or as B");
  assert.strictEqual(page.el("step-login").hidden, false, "the sign-in form is shown");
});

for (const account of [A, B]) {
  const other = account === A ? B : A;
  const name = account === A ? "A" : "B";
  test(`#568 control: a verified deliberate sign-in as ${name} lifts the requirement, a later reload restores ${name}, and the other account's stored sign-in is kept`, async () => {
    const page = await awaitingAfterSwitch();
    const otherKey = SIGN_IN_PREFIX + other + ".accessToken";
    page.store[otherKey] = "stored-for-the-other-account";
    page.sdk.user = { sub: account, seq: 2 };
    page.store[LAST_AUTH_USER_KEY] = account;
    await page.api.finishSignIn(jwt(account, 2));
    assert.strictEqual(page.store[REAUTH_KEY], undefined, "the verified sign-in lifts the requirement");
    const later = world(page);
    await settle();
    assert.ok(later.fetches.length >= 1, "the reloaded page restores the signed-in account");
    assert.ok(later.fetches.every((f) => f.auth && f.auth.includes(jwt(account, 2))), "every request carries that account's token");
    assert.ok(later.fetches.every((f) => !f.auth || !f.auth.includes(jwt(other, 1))), "no request carries the other account's token");
    assert.strictEqual(later.store[otherKey], "stored-for-the-other-account", "the other account's stored sign-in is kept");
    assert.strictEqual(later.reloads, 0);
  });
}

test("#568: after a sign-out the requirement is kept, and the reloaded page shows the plain sign-in form and sends nothing", async () => {
  const page = await awaitingAfterSwitch();
  for (const k of Object.keys(page.store)) if (k.indexOf(SIGN_IN_PREFIX) === 0) delete page.store[k];
  const reloaded = world(page);
  await settle();
  assert.strictEqual(reloaded.fetches.length, 0, "nothing is sent");
  assert.strictEqual(reloaded.el("step-login").hidden, false, "the sign-in form is shown");
  assert.strictEqual(reloaded.el("login-error").textContent, "", "no account-changed notice once nothing is stored");
  assert.strictEqual(reloaded.store[REAUTH_KEY], "1", "the requirement is kept until a verified sign-in");
});

test("#568: a sign-in the backend refuses with 401 keeps the requirement and the other account's stored sign-in, and nothing is restored", async () => {
  const page = await awaitingAfterSwitch();
  page.sdk.user = { sub: A, seq: 2 };
  page.store[LAST_AUTH_USER_KEY] = A;
  const otherKey = SIGN_IN_PREFIX + B + ".accessToken";
  page.store[otherKey] = "stored-for-b";
  // The refresh answers for the same account (the SDK's shared fake still names B from the switch above, so it is set here).
  page.sdk.onRefresh = (u) => ({ sub: u.sub, seq: u.seq + 1 });
  page.respond = async () => ({ status: 401, body: {} }); // refused, and still refused after one refresh for the same account
  await assert.rejects(page.api.finishSignIn(jwt(A, 2)), /sign you in/);
  assert.strictEqual(page.store[REAUTH_KEY], "1", "the requirement stays set");
  assert.strictEqual(page.store[otherKey], "stored-for-b", "the other account's stored sign-in is not removed by the refusal");
  assert.strictEqual(page.reloads, 0, "the refusal does not reload the page into an ended session");
  const reloaded = world(page);
  await settle();
  assert.strictEqual(reloaded.fetches.length, 0, "the reloaded page sends nothing");
  assert.match(reloaded.el("login-error").textContent, CHANGED, "with the notice");
});

test("#568: a verification whose 401 refresh answers for ANOTHER account fails closed, keeps the requirement and both stored sign-ins", async () => {
  const page = await awaitingAfterSwitch(); // the shared fake's refresh still answers for B
  page.sdk.user = { sub: A, seq: 2 };
  page.store[LAST_AUTH_USER_KEY] = A;
  const otherKey = SIGN_IN_PREFIX + B + ".accessToken";
  page.store[otherKey] = "stored-for-b";
  page.respond = async () => ({ status: 401, body: {} });
  await assert.rejects(page.api.finishSignIn(jwt(A, 2)), CHANGED);
  assert.strictEqual(page.reloads, 1, "the page reloads to the sign-in form, as for any account change");
  assert.strictEqual(page.store[REAUTH_KEY], "1", "the requirement stays set");
  assert.strictEqual(page.store[otherKey], "stored-for-b", "the other account's stored sign-in is kept");
  const reloaded = world(page);
  await settle();
  assert.strictEqual(reloaded.fetches.length, 0, "the reloaded page sends nothing, as A or as B");
  assert.strictEqual(reloaded.reloads, 0);
});

// ---- #569: the account a deliberate sign-in is for is fixed from the sign-in result, before anything is sent ---------------------------------------
// The verification of a deliberate sign-in names the account the person just signed in as, read from the sign-in result itself and never from the
// SDK's current session. The SDK's session is compared with it before any protected request, owner binding or retry. A mismatch (the other account,
// a delayed SDK switch, an unreadable or missing account) sends nothing and binds nothing. The requirement and the tab's stored sign-ins stay as they were.

const NAME = { [A]: "A", [B]: "B" };
const STORED_KEY = (sub) => SIGN_IN_PREFIX + sub + ".accessToken";

// The reported case (#569): the page awaits a deliberate sign-in, the SDK still holds A, and the person signs in as B.
test("#569 P1: a deliberate sign-in for B while the SDK still holds A sends nothing, binds nothing and fails closed", async () => {
  const page = await awaitingAfterSwitch();
  page.sdk.user = { sub: A, seq: 2 };
  page.store[LAST_AUTH_USER_KEY] = A;
  page.store[STORED_KEY(B)] = "stored-for-b";
  await assert.rejects(page.api.finishSignIn(jwt(B, 1)), CHANGED);
  assert.strictEqual(page.fetches.length, 0, "no protected request is sent, as A or as B");
  assert.strictEqual(page.api.currentPageOwnerSub(), null, "the page is bound to no account");
  assert.strictEqual(page.store[REAUTH_KEY], "1", "the requirement stays set");
  assert.strictEqual(page.store[STORED_KEY(B)], "stored-for-b", "B's stored sign-in is kept");
  const reloaded = world(page);
  await settle();
  assert.strictEqual(reloaded.fetches.length, 0, "the reloaded page sends nothing");
  assert.strictEqual(reloaded.el("step-login").hidden, false, "the sign-in form is shown");
});

// Both directions: the SDK holds one account and the person signs in as the other.
for (const [holds, signsInAs] of [[A, B], [B, A]]) {
  test(`#569 both directions: the SDK holds ${NAME[holds]}, a deliberate sign-in as ${NAME[signsInAs]} sends nothing and binds nothing`, async () => {
    const page = await awaitingAfterSwitch();
    page.sdk.user = { sub: holds, seq: 2 };
    page.store[LAST_AUTH_USER_KEY] = holds;
    page.store[STORED_KEY(signsInAs)] = "stored-for-" + NAME[signsInAs];
    await assert.rejects(page.api.finishSignIn(jwt(signsInAs, 1)), CHANGED);
    assert.strictEqual(page.fetches.length, 0, "nothing is sent");
    assert.strictEqual(page.api.currentPageOwnerSub(), null, "the page is bound to no account");
    assert.strictEqual(page.store[REAUTH_KEY], "1", "the requirement stays set");
    assert.strictEqual(page.store[STORED_KEY(signsInAs)], "stored-for-" + NAME[signsInAs], "the stored sign-in of that account is kept");
  });
}

// A sign-in result with no readable, non-empty account has no expected account, so nothing is sent, bound or cleared.
for (const [label, value] of [["not a token", "not-a-token"], ["an empty value", ""], ["a token with no account", jwt(undefined, 1)], ["a token with an empty account", jwt("", 1)]]) {
  test(`#569 malformed sign-in intent (${label}): refused before anything is sent, nothing bound, requirement and stored sign-ins kept`, async () => {
    const page = await awaitingAfterSwitch();
    page.sdk.user = { sub: A, seq: 2 };
    page.store[LAST_AUTH_USER_KEY] = A;
    page.store[STORED_KEY(B)] = "stored-for-b";
    await assert.rejects(page.api.finishSignIn(value), /sign you in/);
    assert.strictEqual(page.fetches.length, 0, "nothing is sent");
    assert.strictEqual(page.api.currentPageOwnerSub(), null, "the page is bound to no account");
    assert.strictEqual(page.store[REAUTH_KEY], "1", "the requirement stays set");
    assert.strictEqual(page.store[STORED_KEY(B)], "stored-for-b", "B's stored sign-in is kept");
    assert.strictEqual(page.reloads, 0, "the refusal does not reload the page");
  });
}

test("#569 delayed SDK switch: refused while the SDK still holds A; once the SDK holds B, a fresh deliberate sign-in as B is verified", async () => {
  const page = await awaitingAfterSwitch();
  page.sdk.user = { sub: A, seq: 2 };
  page.store[LAST_AUTH_USER_KEY] = A;
  await assert.rejects(page.api.finishSignIn(jwt(B, 1)), CHANGED);
  assert.strictEqual(page.fetches.length, 0, "refused while the SDK holds A");
  page.sdk.user = { sub: B, seq: 2 };
  page.store[LAST_AUTH_USER_KEY] = B;
  await page.api.finishSignIn(jwt(B, 2));
  assert.strictEqual(page.fetches.length >= 1, true, "the verification is sent");
  assert.strictEqual(page.fetches[0].auth, "Bearer " + jwt(B, 2), "the first request is sent as B");
  assert.ok(page.fetches.every((f) => !String(f.auth).includes(jwt(A, 2))), "no request carries A's token");
  assert.strictEqual(page.store[REAUTH_KEY], undefined, "the verified sign-in lifts the requirement");
  assert.strictEqual(page.api.currentPageOwnerSub(), B);
});

test("#569 401 refresh wrong owner during B's verification: A's refreshed token is never sent, and the page fails closed keeping both sign-ins", async () => {
  const page = await awaitingAfterSwitch();
  page.sdk.user = { sub: B, seq: 2 };
  page.store[LAST_AUTH_USER_KEY] = B;
  page.store[STORED_KEY(A)] = "stored-for-a";
  page.respond = async () => ({ status: 401, body: {} });
  page.sdk.onRefresh = () => ({ sub: A, seq: 3 });
  await assert.rejects(page.api.finishSignIn(jwt(B, 2)), CHANGED);
  assert.strictEqual(page.fetches.length, 1, "only B's own verification was sent");
  assert.strictEqual(page.fetches[0].auth, "Bearer " + jwt(B, 2));
  assert.ok(page.fetches.every((f) => !String(f.auth).includes(jwt(A, 3))), "A's refreshed token was never sent");
  assert.strictEqual(page.store[REAUTH_KEY], "1", "the requirement stays set");
  assert.strictEqual(page.store[STORED_KEY(A)], "stored-for-a", "A's stored sign-in is kept");
  const reloaded = world(page);
  await settle();
  assert.strictEqual(reloaded.fetches.length, 0, "the reloaded page sends nothing");
});

// Controls: the same account, and a deliberate sign-in that matches the SDK, still verify and bind as before.
for (const account of [A, B]) {
  test(`#569 control: a deliberate sign-in as ${NAME[account]} with the SDK holding ${NAME[account]} is verified as ${NAME[account]} and binds the page to it`, async () => {
    const page = await awaitingAfterSwitch();
    page.sdk.user = { sub: account, seq: 2 };
    page.store[LAST_AUTH_USER_KEY] = account;
    await page.api.finishSignIn(jwt(account, 2));
    assert.ok(page.fetches.length >= 1, "the verification is sent");
    assert.strictEqual(page.fetches[0].auth, "Bearer " + jwt(account, 2));
    assert.ok(page.fetches.every((f) => String(f.auth).includes(jwt(account, 2))), "every request carries that account's token");
    assert.strictEqual(page.api.currentPageOwnerSub(), account);
    assert.strictEqual(page.store[REAUTH_KEY], undefined, "the verified sign-in lifts the requirement");
    assert.strictEqual(page.reloads, 0);
  });
}

test("#569 late result: the SDK switches to A while B's verification is pending; the answer is refused and the requirement stays", async () => {
  const page = await awaitingAfterSwitch();
  page.sdk.user = { sub: B, seq: 2 };
  page.store[LAST_AUTH_USER_KEY] = B;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  page.respond = async () => { await gate; return { status: 200, body: {} }; };
  const pending = page.api.finishSignIn(jwt(B, 2));
  await settle();
  assert.strictEqual(page.fetches.length, 1, "B's own verification is in flight");
  page.sdk.user = { sub: A, seq: 3 };
  page.store[LAST_AUTH_USER_KEY] = A;
  release();
  await assert.rejects(pending, CHANGED);
  assert.strictEqual(page.fetches.length, 1, "nothing else was sent");
  assert.strictEqual(page.store[REAUTH_KEY], "1", "the requirement stays set");
  assert.strictEqual(page.api.currentPageOwnerSub(), null, "the page is locked to no account");
});
