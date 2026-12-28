// Deletion callback isolation (#512, from the #510 source review). "Delete my data and account" runs the REAL frontend/career/js/auth.js,
// login.js and deleteAccount.js in a bare VM. The Cognito SDK is a stand-in that keeps tokens in this tab's storage the way
// amazon-cognito-identity-js 6.3.20 does: cacheTokens() writes one account's keys and points LastAuthUser at it; deleteUser() on success
// calls clearCachedUser(), which removes that account's tokens AND LastAuthUser whichever account LastAuthUser names (checked in the SDK
// source, src/CognitoUser.js). The delete callback is held by the test, so another sign-in can happen while it is pending.
// Fictional accounts only; no network; no real sign-in; no real token.
// Run:  node --test backend/tests/frontend/deletion_callback_isolation.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");

const CLIENT_ID = "5rfhr0o7799aa41a5odrt9i9hd";
const PREFIX = "CognitoIdentityServiceProvider." + CLIENT_ID + ".";
const LAST = PREFIX + "LastAuthUser";
const key = (username, suffix) => PREFIX + username + "." + suffix;

// Fictional members. The org-suffixed name starts with A's name: it must never be treated as A.
const A_USER = "member-a@example.test", A_SUB = "aaaaaaaa-0000-4000-8000-00000000000a";
const B_USER = "member-b@example.test", B_SUB = "bbbbbbbb-0000-4000-8000-00000000000b";
const C_USER = "member-a@example.test.org", C_SUB = "cccccccc-0000-4000-8000-00000000000c";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
async function settleMany(n = 12) { for (let i = 0; i < n; i += 1) await settle(); }

function jwt(sub, seq) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return enc({ alg: "RS256", kid: "fictional" }) + "." + enc({ sub, token_use: "access", seq }) + ".signature";
}

function stubElement(id) {
  const handlers = {};
  return {
    id, hidden: false, disabled: false, value: "", textContent: "", innerHTML: "", className: "", dataset: {}, style: {}, children: [],
    attrs: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute: () => null, removeAttribute() {}, removeChild() {}, remove() {},
    focus() {}, scrollIntoView() {}, appendChild(c) { this.children.push(c); return c; },
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    fire(type, ev = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(Object.assign({ preventDefault() {}, currentTarget: this }, ev)))); },
  };
}

function world(opts = {}) {
  // opts.controlledTimers (#514): timers are recorded and run only when a test fires them, so the bounded wait can be ended on demand.
  const timers = [];
  const store = {};
  const storage = {
    get length() { return Object.keys(store).length; },
    key: (i) => Object.keys(store)[i] || null,
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  const w = {
    store, reloads: 0, fetches: [], timers,
    sdk: { seq: 0, holdDelete: false, heldDeletes: [], deleteError: null, holdSession: false, heldSessions: [] },
    respond: async () => ({ status: 200, body: {} }),
  };

  // amazon-cognito-identity-js 6.3.20, cacheTokens(): this account's tokens, then LastAuthUser names it.
  w.signIn = (username, sub) => {
    w.sdk.seq += 1;
    const token = jwt(sub, w.sdk.seq);
    store[key(username, "idToken")] = token;
    store[key(username, "accessToken")] = token;
    store[key(username, "refreshToken")] = "refresh-" + username;
    store[key(username, "clockDrift")] = "0";
    store[LAST] = username;
  };
  // clearCachedUser() / clearCachedTokens() in 6.3.20: this user's keys, and LastAuthUser whoever it names.
  const clearCachedUserLikeSdk = (username) => {
    ["idToken", "accessToken", "refreshToken", "clockDrift"].forEach((s) => { delete store[key(username, s)]; });
    delete store[LAST];
  };

  const sessionFor = (token) => ({
    isValid: () => true,
    getAccessToken: () => ({ getJwtToken: () => token }),
    getIdToken: () => ({ getJwtToken: () => token }),
    getRefreshToken: () => ({ getToken: () => "refresh" }),
  });
  class CognitoUser {
    constructor(opts) { this.username = opts.Username; this.session = null; }
    getUsername() { return this.username; }
    getSession(cb) {
      // (#514) A held lookup answers only when a test releases it, like a sign-in service that is slow to answer.
      if (w.sdk.holdSession) return w.sdk.heldSessions.push(() => this.answerSession(cb));
      this.answerSession(cb);
    }
    answerSession(cb) {
      const token = store[key(this.username, "accessToken")];
      if (!token) return cb(new Error("No saved session."), null);
      this.session = sessionFor(token);
      cb(null, this.session);
    }
    deleteUser(cb) {
      if (!this.session) return cb(new Error("User is not authenticated"), null);
      const finish = (err) => {
        if (!err) clearCachedUserLikeSdk(this.username); // the SDK clears on success only, before it calls back
        cb(err || null, err ? null : "SUCCESS");
      };
      if (w.sdk.holdDelete) return w.sdk.heldDeletes.push(finish);
      return finish(w.sdk.deleteError);
    }
  }
  class CognitoUserPool {
    // As 6.3.20: the account named by LastAuthUser, or null.
    getCurrentUser() { const u = store[LAST]; return u ? new CognitoUser({ Username: u }) : null; }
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
    setTimeout: opts.controlledTimers ? (fn, ms) => { timers.push({ fn, ms, live: true }); return timers.length; } : setTimeout,
    clearTimeout: opts.controlledTimers ? (id) => { if (timers[id - 1]) timers[id - 1].live = false; } : clearTimeout,
    console,
    AmazonCognitoIdentity: { CognitoUserPool, CognitoUser, CognitoUserAttribute: class {} },
  };
  sandbox.window = {
    location: { origin: "https://creatingtomorrow.net", reload() { w.reloads += 1; }, replace() {} },
    sessionStorage: storage,
    localStorage: { length: 0, key: () => null, getItem: () => null, removeItem() {}, setItem() {} },
    addEventListener() {},
    scrollTo() {},
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  // Same order as login.html: auth.js and its neighbours, then login.js, then deleteAccount.js (which needs authedFetch from login.js).
  const preload = [read("js", "auth.js"), fs.readFileSync(path.join(CAREER, "..", "loading.js"), "utf8"), read("js", "visualCards.js"),
    read("js", "resumeLayout.js"), read("js", "resumeDownload.js"), read("js", "roleConfirmation.js")];
  const exportsLine = "\nthis.__api = { authedFetch, currentPageOwnerSub, deleteCurrentCognitoUser };";
  vm.runInContext(preload.join("\n") + "\n" + read("login.js") + exportsLine, sandbox);
  vm.runInContext(read("js", "deleteAccount.js"), sandbox);
  w.api = sandbox.__api;
  w.el = (id) => sandbox.document.getElementById(id);
  // The page's starting state (login.html): the panel, the error line and the final screen are hidden.
  // (#515) step-deleting is the progress line shown while the sign-in service is asked; it is hidden at the start like the final screen.
  ["delete-account-panel", "delete-error", "step-deleted", "step-deleting"].forEach((id) => { w.el(id).hidden = true; });
  w.keysOf = (username) => Object.keys(store).filter((k) => k.startsWith(PREFIX + username + "."));
  return w;
}

// The page binds to the account it was signed in as (its first verified request), then the person presses the final button.
async function bindPageTo(w, username) {
  w.signIn(username, { [A_USER]: A_SUB, [B_USER]: B_SUB, [C_USER]: C_SUB }[username]);
  await w.api.authedFetch("/api/career/me");
}
function startDelete(w) {
  w.el("delete-confirm-input").value = "DELETE";
  return w.el("delete-confirm-btn").fire("click");
}

test("control: with no other sign-in in the tab, the deleted account's keys go and the page reports the account deleted", async () => {
  const w = world();
  await bindPageTo(w, A_USER);
  const finished = startDelete(w);
  await finished;
  assert.deepStrictEqual(w.keysOf(A_USER), [], "A's keys are removed");
  assert.strictEqual(w.store[LAST], undefined, "nothing is signed in");
  assert.strictEqual(w.el("step-deleted").hidden, false);
  assert.match(w.el("deleted-message").textContent, /sign-in account have been permanently deleted/);
});

test("control: while the deletion callback is pending nothing is reported as deleted and the request for the server is sent once", async () => {
  const w = world();
  await bindPageTo(w, A_USER);
  w.sdk.holdDelete = true;
  const finished = startDelete(w);
  await settleMany();
  assert.strictEqual(w.sdk.heldDeletes.length, 1, "Cognito's answer for A is still pending");
  assert.strictEqual(w.el("step-deleted").hidden, true, "no confirmation yet");
  assert.strictEqual(w.fetches.filter((c) => c.url === "/api/career/account/delete").length, 1);
  w.sdk.heldDeletes.splice(0)[0](null);
  await finished;
  assert.strictEqual(w.el("step-deleted").hidden, false);
});

test("a sign-in for B that completes while A's deletion callback is held keeps B's keys and B's sign-in pointer", async () => {
  const w = world();
  await bindPageTo(w, A_USER);
  w.sdk.holdDelete = true;
  const finished = startDelete(w);
  await settleMany();
  assert.strictEqual(w.sdk.heldDeletes.length, 1);
  w.signIn(B_USER, B_SUB); // another sign-in in this tab, while the callback for A is held
  w.sdk.heldDeletes.splice(0)[0](null); // Cognito now answers for A: A's account was deleted
  await finished;
  assert.ok(w.store[key(B_USER, "accessToken")], "B's access token is kept");
  assert.ok(w.store[key(B_USER, "refreshToken")], "B's refresh token is kept");
  assert.strictEqual(w.store[LAST], B_USER, "the tab still points at B's sign-in");
  assert.deepStrictEqual(w.keysOf(A_USER), [], "A's keys are removed");
  // The deletion report is about A's account only, and this page now belongs to nobody.
  assert.match(w.el("deleted-message").textContent, /sign-in account have been permanently deleted/);
  assert.strictEqual(w.api.currentPageOwnerSub(), null, "the page is locked after the deletion");
});

test("after that callback this page sends nothing: no request carries B's token or asks for A's data", async () => {
  const w = world();
  await bindPageTo(w, A_USER);
  w.sdk.holdDelete = true;
  const finished = startDelete(w);
  await settleMany();
  w.signIn(B_USER, B_SUB);
  w.sdk.heldDeletes.splice(0)[0](null);
  await finished;
  const before = w.fetches.length;
  await assert.rejects(w.api.authedFetch("/api/career/me"), /closed because the sign-in changed/);
  assert.strictEqual(w.fetches.length, before, "no request left the page");
});

test("a failed removal of A while B is signed in removes A's keys only and keeps B's", async () => {
  const w = world();
  await bindPageTo(w, A_USER);
  w.sdk.holdDelete = true;
  const finished = startDelete(w);
  await settleMany();
  w.signIn(B_USER, B_SUB);
  w.sdk.heldDeletes.splice(0)[0](new Error("NotAuthorizedException"));
  await finished;
  assert.ok(w.store[key(B_USER, "accessToken")], "B's access token is kept after A's failed removal");
  assert.strictEqual(w.store[LAST], B_USER, "the tab still points at B's sign-in");
  assert.deepStrictEqual(w.keysOf(A_USER), [], "A's keys are removed, so A is signed out of this tab");
  assert.match(w.el("deleted-message").textContent, /couldn['’]t remove your sign-in account automatically/);
});

test("boundary: a sign-in whose name starts with the deleted account's name is not touched", async () => {
  const w = world();
  await bindPageTo(w, A_USER);
  w.sdk.holdDelete = true;
  const finished = startDelete(w);
  await settleMany();
  w.signIn(C_USER, C_SUB); // "member-a@example.test.org" begins with "member-a@example.test"
  w.sdk.heldDeletes.splice(0)[0](null);
  await finished;
  assert.ok(w.store[key(C_USER, "accessToken")], "the other sign-in's access token is kept");
  assert.ok(w.store[key(C_USER, "idToken")], "the other sign-in's id token is kept");
  assert.strictEqual(w.store[LAST], C_USER);
});

test("control: if another sign-in is in the tab before the final button is pressed, nothing is sent to the server and the page locks", async () => {
  const w = world();
  await bindPageTo(w, A_USER);
  w.signIn(B_USER, B_SUB); // B is in the tab before the person presses the final button
  await startDelete(w);
  assert.strictEqual(w.fetches.filter((c) => c.url === "/api/career/account/delete").length, 0, "the page's own account check refuses before any request");
  assert.strictEqual(w.el("step-deleted").hidden, true);
  assert.strictEqual(w.api.currentPageOwnerSub(), null, "the page is locked");
  // Nothing was sent, so the page says so (#520). It does not claim the outcome is unknown.
  assert.match(w.el("delete-error").textContent, /couldn['’]t send your deletion request, so nothing was deleted/);
  assert.doesNotMatch(w.el("delete-error").textContent, /may or may not have been deleted/);
});

test("a dropped deletion request does not let a sign-in prompt stand in for proof that the data was deleted", async () => {
  const w = world();
  await bindPageTo(w, A_USER);
  w.respond = async (call) => { if (call.url === "/api/career/account/delete") throw new Error("Failed to fetch"); return { status: 200, body: {} }; };
  await startDelete(w);
  const msg = w.el("delete-error").textContent;
  assert.match(msg, /couldn['’]t confirm whether the deletion finished/);
  assert.match(msg, /may or may not have been deleted/);
  assert.match(msg, /sign-in prompt alone does not mean/i, "a sign-in prompt is not presented as evidence either way");
  assert.doesNotMatch(msg, /(^|\. )Your (saved )?data (was|has been) deleted/, "no sentence claims the data was deleted");
  assert.doesNotMatch(msg, /if it asks you to sign in again/, "the old rule that treated a sign-in prompt as proof is gone");
  assert.strictEqual(w.el("step-deleted").hidden, true);
  assert.strictEqual(w.el("delete-confirm-btn").disabled, false, "they can try again");
});

// ---- #514: a confirmed deletion locks the page at once, before the sign-in service is asked --------------------------------------------
// The server's 200 means the saved data is erased. From that moment this page must not send, hand back or render anything more for the deleted
// account, even while Cognito's answer is still pending. The first three tests fail on the page as it was before #514, where the lock waited for Cognito.
const SAVE = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "A's entry" }) };
const DELETE_URL = "/api/career/account/delete";
const EXPERIENCES_URL = "/api/career/experiences";
const LOCKED = /closed because the sign-in changed/;
const sentTo = (w, url) => w.fetches.filter((c) => c.url === url).length;

test("#514: once the server confirms the deletion, a save and a read are refused while Cognito's answer is still pending, and nothing is sent", async () => {
  const w = world({ controlledTimers: true });
  await bindPageTo(w, A_USER);
  w.sdk.holdDelete = true;
  const finished = startDelete(w);
  await settleMany();
  assert.strictEqual(sentTo(w, DELETE_URL), 1, "the server confirmed the deletion");
  assert.strictEqual(w.sdk.heldDeletes.length, 1, "Cognito's answer for A is still pending");
  const before = w.fetches.length;
  await assert.rejects(w.api.authedFetch(EXPERIENCES_URL, SAVE), LOCKED);
  await assert.rejects(w.api.authedFetch("/api/career/me"), LOCKED);
  assert.strictEqual(w.fetches.length, before, "no request left the page after the confirmation");
  assert.strictEqual(w.api.currentPageOwnerSub(), null, "the page is locked");
  w.sdk.heldDeletes.splice(0)[0](null);
  await finished;
  assert.match(w.el("deleted-message").textContent, /sign-in account have been permanently deleted/);
  assert.strictEqual(w.fetches.length, before, "still nothing sent once Cognito answers");
});

test("#514: a read that was already in flight when the deletion is confirmed is never handed back to the page", async () => {
  const w = world({ controlledTimers: true });
  await bindPageTo(w, A_USER);
  let answerRead = null;
  w.respond = (call) => {
    if (call.url === DELETE_URL) return Promise.resolve({ status: 200, body: { deleted: true } });
    if (call.url === EXPERIENCES_URL) return new Promise((resolve) => { answerRead = () => resolve({ status: 200, body: { items: [] } }); });
    return Promise.resolve({ status: 200, body: {} });
  };
  w.sdk.holdDelete = true;
  const read = w.api.authedFetch(EXPERIENCES_URL);
  await settleMany();
  assert.strictEqual(sentTo(w, EXPERIENCES_URL), 1, "the read left the page before the deletion");
  const finished = startDelete(w);
  await settleMany();
  assert.strictEqual(sentTo(w, DELETE_URL), 1, "the server confirmed the deletion while the read was still open");
  answerRead(); // the stale read answers after the confirmation
  await assert.rejects(read, LOCKED, "the stale result is not handed back");
  w.sdk.heldDeletes.splice(0)[0](null);
  await finished;
});

test("#514: a save still waiting for its sign-in token when the deletion is confirmed is refused, not sent", async () => {
  const w = world({ controlledTimers: true });
  await bindPageTo(w, A_USER);
  w.sdk.holdDelete = true;
  let answerDelete = null;
  w.respond = (call) => (call.url === DELETE_URL
    ? new Promise((resolve) => { answerDelete = () => resolve({ status: 200, body: { deleted: true } }); })
    : Promise.resolve({ status: 200, body: {} }));
  const finished = startDelete(w);
  await settleMany();
  // The save asks for its token after the deletion request has left; the token lookup is held.
  w.sdk.holdSession = true;
  const save = w.api.authedFetch(EXPERIENCES_URL, SAVE);
  await settleMany();
  assert.strictEqual(w.sdk.heldSessions.length, 1, "the save is waiting for its sign-in token");
  answerDelete(); // the server confirms the deletion
  await settleMany();
  w.sdk.holdSession = false; // later lookups answer at once
  w.sdk.heldSessions.shift()(); // the save's token arrives after the confirmation
  await assert.rejects(save, LOCKED);
  assert.strictEqual(sentTo(w, EXPERIENCES_URL), 0, "the save was never sent");
  while (w.sdk.heldSessions.length) w.sdk.heldSessions.shift()(); // the deletion's own lookup, then Cognito's answer
  await settleMany();
  w.sdk.heldDeletes.splice(0)[0](null);
  await finished;
  assert.match(w.el("deleted-message").textContent, /sign-in account have been permanently deleted/);
});

test("#514 control: a sign-in for B that starts after the confirmation sends B nothing from this page", async () => {
  const w = world({ controlledTimers: true });
  await bindPageTo(w, A_USER);
  w.sdk.holdDelete = true;
  const finished = startDelete(w);
  await settleMany();
  w.signIn(B_USER, B_SUB);
  const before = w.fetches.length;
  await assert.rejects(w.api.authedFetch("/api/career/me"), LOCKED);
  assert.strictEqual(w.fetches.length, before, "no request for B left the page");
  w.sdk.heldDeletes.splice(0)[0](null);
  await finished;
  assert.strictEqual(w.fetches.length, before, "nothing else was sent");
});

test("#514: when the sign-in service never answers, the bounded wait ends in the unknown outcome and the page stays locked", async () => {
  const w = world({ controlledTimers: true });
  await bindPageTo(w, A_USER);
  w.sdk.holdDelete = true;
  const finished = startDelete(w);
  await settleMany();
  const bound = w.timers.find((t) => t.live && t.ms >= 10000 && t.ms <= 30000);
  assert.ok(bound, "the bounded wait is armed");
  bound.fn(); // the wait runs out
  await finished;
  assert.match(w.el("deleted-message").textContent, /couldn’t confirm whether your sign-in account was removed/);
  await assert.rejects(w.api.authedFetch(EXPERIENCES_URL, SAVE), LOCKED);
  assert.strictEqual(sentTo(w, EXPERIENCES_URL), 0, "nothing was sent after the timeout");
  w.sdk.heldDeletes.splice(0)[0](null); // a late Cognito answer changes nothing on this page
  await settleMany();
  assert.match(w.el("deleted-message").textContent, /couldn’t confirm whether your sign-in account was removed/);
});

test("#514 control: a deletion the server refuses does not lock the page, so the person can still save", async () => {
  const w = world({ controlledTimers: true });
  await bindPageTo(w, A_USER);
  w.respond = async (call) => (call.url === DELETE_URL
    ? { status: 500, body: { detail: "Something went wrong." } }
    : { status: 200, body: {} });
  await startDelete(w);
  assert.strictEqual(w.el("step-deleted").hidden, true, "nothing is reported as deleted");
  assert.strictEqual(w.api.currentPageOwnerSub(), A_SUB, "the page is still bound to its account");
  const res = await w.api.authedFetch(EXPERIENCES_URL, SAVE);
  assert.strictEqual(res.status, 200, "a refused deletion changed nothing, so saving still works");
});

// ---- #515: a confirmed deletion conceals the old dashboard at once, before the sign-in service answers -----------------------------------
// #514 stopped requests at the confirmation, but the dashboard stayed on screen until Cognito answered (up to DELETE_SIGN_IN_TIMEOUT_MS). The
// first, second and third tests fail on the page as it was at c2637b7, where step-profile was hidden only after the bounded wait.
test("#515: once the server confirms the erasure, the old dashboard is hidden while Cognito's answer is still pending", async () => {
  const w = world({ controlledTimers: true });
  await bindPageTo(w, A_USER);
  assert.strictEqual(w.el("step-profile").hidden, false, "the dashboard is on screen before the deletion");
  w.sdk.holdDelete = true;
  const finished = startDelete(w);
  await settleMany();
  assert.strictEqual(sentTo(w, DELETE_URL), 1, "the server confirmed the deletion");
  assert.strictEqual(w.sdk.heldDeletes.length, 1, "Cognito's answer for A is still pending");
  assert.strictEqual(w.el("step-profile").hidden, true, "the old dashboard is concealed before Cognito answers");
  assert.strictEqual(w.el("nav-signout").hidden, true, "the sign-out link for the old session is concealed too");
  assert.strictEqual(w.el("step-deleting").hidden, false, "a progress line is shown in its place");
  assert.strictEqual(w.el("step-deleted").hidden, true, "no final confirmation is shown yet");
  w.sdk.heldDeletes.splice(0)[0](null);
  await finished;
  assert.strictEqual(w.el("step-profile").hidden, true, "the dashboard stays concealed after Cognito answers");
  assert.strictEqual(w.el("step-deleting").hidden, true, "the progress line gives way to the final confirmation");
  assert.strictEqual(w.el("step-deleted").hidden, false);
  assert.match(w.el("deleted-message").textContent, /sign-in account have been permanently deleted/);
});

test("#515: an open dialog inside the old dashboard is closed at the confirmation, before Cognito answers", async () => {
  const w = world({ controlledTimers: true });
  await bindPageTo(w, A_USER);
  const closes = [];
  const openDialog = { close() { closes.push("closed"); } };
  w.el("step-profile").querySelectorAll = (selector) => (selector === "dialog[open]" ? [openDialog] : []);
  w.sdk.holdDelete = true;
  const finished = startDelete(w);
  await settleMany();
  assert.strictEqual(w.sdk.heldDeletes.length, 1, "Cognito's answer is still pending");
  assert.deepStrictEqual(closes, ["closed"], "the open dialog was closed at the confirmation");
  w.sdk.heldDeletes.splice(0)[0](null);
  await finished;
});

test("#515: keyboard focus moves from the old dashboard to the progress line, then to the final confirmation", async () => {
  const w = world({ controlledTimers: true });
  await bindPageTo(w, A_USER);
  const focused = [];
  ["step-deleting", "step-deleted"].forEach((id) => { w.el(id).focus = () => focused.push(id); });
  w.sdk.holdDelete = true;
  const finished = startDelete(w);
  await settleMany();
  assert.deepStrictEqual(focused, ["step-deleting"], "focus is on the progress line while Cognito is pending");
  w.sdk.heldDeletes.splice(0)[0](null);
  await finished;
  assert.deepStrictEqual(focused, ["step-deleting", "step-deleted"], "focus moves to the final confirmation");
});

test("#515: when the sign-in service never answers, the dashboard stays concealed, the unknown outcome is shown, and a late answer changes nothing", async () => {
  const w = world({ controlledTimers: true });
  await bindPageTo(w, A_USER);
  w.sdk.holdDelete = true;
  const finished = startDelete(w);
  await settleMany();
  assert.strictEqual(w.el("step-profile").hidden, true, "the dashboard is concealed while the wait runs");
  const bound = w.timers.find((t) => t.live && t.ms >= 10000 && t.ms <= 30000);
  assert.ok(bound, "the bounded wait is armed");
  bound.fn();
  await finished;
  assert.match(w.el("deleted-message").textContent, /couldn’t confirm whether your sign-in account was removed/);
  assert.strictEqual(w.el("step-profile").hidden, true, "the dashboard is not shown again after the timeout");
  assert.strictEqual(w.el("step-deleting").hidden, true, "the progress line is gone");
  w.sdk.heldDeletes.splice(0)[0](null); // a late Cognito answer
  await settleMany();
  assert.strictEqual(w.el("step-profile").hidden, true, "a late answer does not bring the dashboard back");
  assert.match(w.el("deleted-message").textContent, /couldn’t confirm whether your sign-in account was removed/);
});

test("#515 control: a deletion the server refuses keeps the dashboard on screen and shows no progress line", async () => {
  const w = world({ controlledTimers: true });
  await bindPageTo(w, A_USER);
  w.respond = async (call) => (call.url === DELETE_URL
    ? { status: 500, body: { detail: "Something went wrong." } }
    : { status: 200, body: {} });
  await startDelete(w);
  assert.strictEqual(w.el("step-profile").hidden, false, "the dashboard stays, because nothing was deleted");
  assert.strictEqual(w.el("step-deleting").hidden, true, "no progress line");
  assert.strictEqual(w.el("step-deleted").hidden, true, "nothing is reported as deleted");
  assert.match(w.el("delete-error").textContent, /Nothing was deleted/);
});

test("#515 control: a dropped deletion request keeps the dashboard visible, because the outcome is unknown", async () => {
  const w = world({ controlledTimers: true });
  await bindPageTo(w, A_USER);
  w.respond = async (call) => { if (call.url === DELETE_URL) throw new Error("Failed to fetch"); return { status: 200, body: {} }; };
  await startDelete(w);
  assert.strictEqual(w.el("step-profile").hidden, false, "the page is not locked on an unknown outcome, so the person can retry");
  assert.strictEqual(w.el("step-deleting").hidden, true, "no progress line");
  assert.strictEqual(w.el("step-deleted").hidden, true, "nothing is reported as deleted");
});
