// Discover Your Fit and My Opportunities: the held-text boundary (issue #473, on draft PR #458).
// Loads the REAL frontend/career/login.js authedFetch, frontend/career/js/jobMatch.js and frontend/career/js/opportunities.js in one
// bare VM. Cognito, fetch, the window and the page are synthetic stand-ins, and every request that reaches fetch is captured, so each
// test can count what left the page. This checks the page's logic, NOT a real browser: the browser race matrix is a separate check.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");
const loginJs = read("login.js");
const jobMatchJs = read("js", "jobMatch.js");
const opportunitiesJs = read("js", "opportunities.js");

// The exact source of one top-level function, found by matching its braces (no copy of the code lives in this test).
function functionSource(src, name) {
  const start = src.indexOf("function " + name + "(");
  assert.ok(start >= 0, "missing function " + name);
  let depth = 0;
  let i = src.indexOf(") {", start) + 2;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") { depth--; if (depth === 0) break; }
  }
  const prefix = src.slice(start - 6, start) === "async " ? "async " : "";
  return prefix + src.slice(start, i + 1);
}

// Same as functionSource, but empty when the function does not exist (so the same tests can run against an earlier version).
function optionalFunctionSource(src, name) {
  return src.indexOf("function " + name + "(") >= 0 ? functionSource(src, name) : "";
}

const POSTING = "A fictional posting for a synthetic role.";
const ENDED = "Your session has ended. Please sign in again.";
const sessionFor = (token) => ({ getAccessToken: () => ({ getJwtToken: () => token }) });
const expired = () => Object.assign(new Error("Refresh Token has expired"), { code: "NotAuthorizedException" });
const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const deferred = () => { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };
const flush = () => new Promise((r) => setTimeout(r, 0));

function world() {
  const log = { reloads: 0, notices: [], signIn: [], requests: [], focus: [], winHandlers: {}, docHandlers: {} };
  const control = {
    session: async () => sessionFor("tok-A"),
    forced: async () => { throw expired(); },
    signIn: async () => ({ accessToken: "tok-A2" }),
    me: async () => reply(200, { id: 42 }),
    compare: async () => reply(200, {}),
    opportunities: async () => reply(200, []),
  };
  const els = {};
  const make = (id) => {
    const handlers = {};
    return {
      id, hidden: false, disabled: false, value: "", textContent: "", innerHTML: "", className: "", dataset: {}, style: {}, children: [],
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      scrollIntoView() {}, appendChild() {}, append() {}, remove() {}, setAttribute() {}, getAttribute: () => null, removeAttribute() {},
      querySelector: () => null, querySelectorAll: () => [], replaceChildren() {}, reset() {},
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      focus() { log.focus.push(id); },
      matches: () => false,
      fire(type, event = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(Object.assign({ preventDefault() {} }, event)))); },
    };
  };
  const getEl = (id) => (els[id] = els[id] || make(id));
  for (const id of ["job-target-empty", "job-loading-state", "job-match-state", "job-questions-state", "job-build-form-state", "job-keywords-state",
    "job-build-loading-state", "job-build-done-state", "job-resignin-form", "job-compare-error", "job-resignin-error", "opportunity-form"]) getEl(id).hidden = true;
  getEl("job-input-state").hidden = false;
  getEl("opportunities-card").hidden = false;
  getEl("job-description-input").value = POSTING;

  const sandbox = {
    window: {
      location: { reload() { log.reloads++; } },
      sessionStorage: { setItem(k, v) { log.notices.push([k, v]); } },
      confirm: () => true,
      addEventListener(type, fn) { (log.winHandlers[type] = log.winHandlers[type] || []).push(fn); },
    },
    document: {
      getElementById: getEl, createElement: () => make("created"), createTextNode: () => make("text"), querySelector: () => null,
      querySelectorAll: () => [], body: { appendChild() {} }, visibilityState: "visible", activeElement: null,
      addEventListener(type, fn) { (log.docHandlers[type] = log.docHandlers[type] || []).push(fn); },
    },
    AUTH_NOTICE_KEY: "ct.auth-notice",
    sessionEnding: false,
    currentAccessToken: null,
    clearCognitoSessionKeys() {},
    getValidSession: () => control.session(),
    forceRefreshSession: () => control.forced(),
    signIn: (email, password) => { log.signIn.push({ email, password }); return control.signIn(email, password); },
    signInProblem: (err) => (err && err.message) || "We couldn’t sign you in. Please try again.",
    fetch: async (url, init = {}) => {
      log.requests.push({ url, method: init.method || "GET", auth: init.headers && init.headers.Authorization, body: init.body });
      if (/job-compare$/.test(url)) return control.compare(url, init);
      if (/api\/career\/me$/.test(url)) return control.me(url, init);
      if (/api\/career\/opportunities$/.test(url)) return control.opportunities(url, init);
      return reply(200, {});
    },
    myUserIdState: { email: "member@example.com", id: 42 },
    formatErrorDetail: (d, f) => f,
    startProcessingState() {}, stopProcessingState() {}, clearOpportunityContext() {}, escapeHtml: (t) => String(t),
    prefillResumeHeader() {}, carryLayoutChoice() {}, todayIso: () => "2026-12-21", revealCareerProfileSections() {},
    loadScanHistory: async () => {}, loadResumeVersions: async () => {}, loadSkills: async () => {}, allScanHistory: [],
    setTimeout, clearTimeout,
  };
  const loginMessage = loginJs.match(/^const SESSION_ENDED_MESSAGE = .*;$/m)[0];
  vm.createContext(sandbox);
  vm.runInContext([
    loginMessage,
    optionalFunctionSource(loginJs, "sendRefusedError"),
    functionSource(loginJs, "isTransientAuthError"),
    functionSource(loginJs, "endSessionAndShowLogin"),
    functionSource(loginJs, "endSessionFor"),
    functionSource(loginJs, "authedFetch"),
    read("js", "resumeDownload.js"),
    read("js", "evidenceView.js"),
    jobMatchJs,
    opportunitiesJs,
  ].join("\n"), sandbox);
  // The page's DOMContentLoaded work registers the My Opportunities refresh on focus and visibility.
  for (const fn of log.docHandlers.DOMContentLoaded || []) fn();

  const run = (code) => vm.runInContext(code, sandbox);
  return {
    log, control, getEl, sandbox, run,
    submitCompare: () => getEl("job-compare-form").fire("submit"),
    pressSignIn: (email, password) => {
      getEl("job-resignin-email").value = email;
      getEl("job-resignin-password").value = password;
      return getEl("job-resignin-form").fire("submit");
    },
    focusWindow: () => (log.winHandlers.focus || []).forEach((fn) => fn()),
    visibilityChange: () => (log.docHandlers.visibilitychange || []).forEach((fn) => fn()),
    compareSent: () => log.requests.filter((r) => /job-compare$/.test(r.url)).length,
    opportunitySent: () => log.requests.filter((r) => /api\/career\/opportunities$/.test(r.url)).length,
    // undefined when this version has no held state; the tests then fail on their behavior, not on the probe.
    held: () => { try { return vm.runInContext("jobResignHeld", sandbox); } catch (err) { return undefined; } },
    resignVisible: () => getEl("job-resignin-form").hidden === false,
  };
}

// Puts the page in the state a compare leaves when the session ends during it: the text is held and the sign-in is offered.
async function expireDuringCompare(w) {
  w.control.session = async () => { throw expired(); };
  await w.submitCompare();
  await flush();
  w.control.session = async () => sessionFor("tok-A");
}

// ---- P1: the held text is never sent, and only a verified same-account sign-in releases it ----------------------------------------

test("P1: an expired session during Compare sends nothing, keeps the text, reloads nothing, and offers sign-in", async () => {
  const w = world();
  w.control.session = async () => { throw expired(); };
  await w.submitCompare();
  await flush();
  assert.strictEqual(w.compareSent(), 0, "no compare request left the page");
  assert.strictEqual(w.log.reloads, 0);
  assert.strictEqual(w.getEl("job-description-input").value, POSTING, "text stays in the box");
  assert.strictEqual(w.getEl("job-compare-error").textContent, ENDED);
  assert.strictEqual(w.resignVisible(), true);
  assert.deepStrictEqual(w.log.notices, [], "nothing written to browser storage");
});

test("P1: repeated Compare presses while held send nothing and keep the sign-in form in view", async () => {
  const w = world();
  await expireDuringCompare(w);
  w.control.session = async () => sessionFor("tok-A");
  for (let i = 0; i < 3; i++) await w.submitCompare();
  await flush();
  assert.strictEqual(w.compareSent(), 0, "held: the submit is refused before any request");
  assert.strictEqual(w.resignVisible(), true);
  assert.match(w.getEl("job-resignin-error").textContent, /Nothing was sent/);
  assert.strictEqual(w.log.reloads, 0);
});

test("P1 delayed auth: a sign-in that is still pending keeps Compare refused, a second press starts nothing, and the verified same account then sends once", async () => {
  const w = world();
  await expireDuringCompare(w);
  const pending = deferred();
  w.control.signIn = () => pending.promise;
  w.pressSignIn("member@example.com", "synthetic-pass-1");
  w.pressSignIn("member@example.com", "synthetic-pass-1");
  await w.submitCompare();
  await flush();
  assert.strictEqual(w.log.signIn.length, 1, "one sign-in attempt, however many presses");
  assert.strictEqual(w.compareSent(), 0, "Compare refused while the sign-in is pending");
  w.control.session = async () => sessionFor("tok-A2");
  pending.resolve({ accessToken: "tok-A2" });
  await flush();
  assert.strictEqual(w.held(), false, "verified same account releases the hold");
  assert.strictEqual(w.compareSent(), 0, "no automatic re-send after sign-in");
  await w.submitCompare();
  await flush();
  assert.strictEqual(w.compareSent(), 1, "Compare sends the text exactly once");
  assert.strictEqual(w.log.requests.find((r) => /job-compare$/.test(r.url)).auth, "Bearer tok-A2", "under the account that was verified");
  assert.strictEqual(w.log.reloads, 0);
});

test("P1 account change (A to B), delayed auth: B signs in, A's text is never sent, the page reloads once, nothing is kept", async () => {
  const w = world();
  await expireDuringCompare(w);
  w.control.signIn = async () => ({ accessToken: "tok-B" });
  w.control.session = async () => sessionFor("tok-B");
  w.control.me = async () => reply(200, { id: 99 });
  await w.pressSignIn("other@example.com", "synthetic-pass-2");
  await flush();
  await w.submitCompare();
  await flush();
  assert.strictEqual(w.compareSent(), 0, "A's text is not sent under B's session, before or after the reload");
  assert.strictEqual(w.log.reloads, 1);
  assert.strictEqual(w.getEl("job-description-input").value, "", "A's text is cleared");
  assert.strictEqual(w.log.notices.length, 1);
  assert.ok(!w.log.notices[0][1].includes(POSTING), "the notice does not repeat the posting");
});

test("P1 slow verification: Compare stays refused while /api/career/me is pending, then the verified same account sends the held text once", async () => {
  const w = world();
  await expireDuringCompare(w);
  const me = deferred();
  w.control.me = () => me.promise;
  w.control.session = async () => sessionFor("tok-A2");
  w.pressSignIn("member@example.com", "synthetic-pass-1"); // not awaited: the verification is held open on purpose
  await flush();
  await flush();
  await w.submitCompare();
  await flush();
  assert.strictEqual(w.compareSent(), 0, "identity not yet confirmed: nothing sent");
  me.resolve(reply(200, { id: 42 }));
  await flush();
  assert.strictEqual(w.held(), false);
  await w.submitCompare();
  await flush();
  assert.strictEqual(w.compareSent(), 1);
  assert.match(w.log.requests.find((r) => /job-compare$/.test(r.url)).body, /A fictional posting/);
});

test("P1 verification 503: Compare is refused; retrying the same account after the error sends once", async () => {
  const w = world();
  await expireDuringCompare(w);
  let calls = 0;
  w.control.me = async () => (++calls === 1 ? reply(503, {}) : reply(200, { id: 42 }));
  w.control.session = async () => sessionFor("tok-A2");
  await w.pressSignIn("member@example.com", "synthetic-pass-1");
  await flush();
  assert.match(w.getEl("job-resignin-error").textContent, /Couldn’t check your account/);
  assert.strictEqual(w.held(), true, "still held after the verification error");
  await w.submitCompare();
  await flush();
  assert.strictEqual(w.compareSent(), 0, "refused while held");
  await w.pressSignIn("member@example.com", "synthetic-pass-1");
  await flush();
  assert.strictEqual(w.held(), false);
  await w.submitCompare();
  await flush();
  assert.strictEqual(w.compareSent(), 1);
  assert.strictEqual(w.log.reloads, 0);
});

test("P1 verification session ends: no reload, the sign-in form stays, and nothing is sent", async () => {
  const w = world();
  await expireDuringCompare(w);
  w.control.session = async () => sessionFor("tok-A2");
  w.control.me = async () => reply(401, {});
  await w.pressSignIn("member@example.com", "synthetic-pass-1");
  await flush();
  assert.strictEqual(w.log.reloads, 0, "the verification never reloads the page");
  assert.strictEqual(w.getEl("job-resignin-error").textContent, ENDED);
  assert.strictEqual(w.held(), true);
  assert.strictEqual(w.compareSent(), 0);
});

test("P1 new-password path: nothing is sent, the text is cleared as the message says, and the hold stays", async () => {
  const w = world();
  await expireDuringCompare(w);
  w.control.signIn = async () => ({ newPasswordRequired: true, completeNewPassword() {} });
  await w.pressSignIn("member@example.com", "temporary-synthetic");
  await flush();
  assert.match(w.getEl("job-resignin-error").textContent, /new password first/);
  assert.strictEqual(w.getEl("job-description-input").value, "");
  assert.strictEqual(w.held(), true);
  await w.submitCompare();
  await flush();
  assert.strictEqual(w.compareSent(), 0);
  assert.strictEqual(w.log.reloads, 0);
});

test("P1 unknown identity: a sign-in cannot match the text to an account, so it is cleared and the page reloads; nothing is sent", async () => {
  const w = world();
  w.sandbox.myUserIdState.id = null;
  await expireDuringCompare(w);
  w.control.signIn = async () => ({ accessToken: "tok-A2" });
  w.control.session = async () => sessionFor("tok-A2");
  await w.pressSignIn("member@example.com", "synthetic-pass-1");
  await flush();
  assert.strictEqual(w.log.reloads, 1);
  assert.strictEqual(w.getEl("job-description-input").value, "");
  assert.strictEqual(w.compareSent(), 0);
});

test("P1 request boundary: a sign-in that completes while a compare waits for its session is refused before the request leaves", async () => {
  const w = world();
  const session = deferred();
  w.control.session = () => session.promise;
  const pendingCompare = w.submitCompare(); // not held yet: the request waits for the session
  await flush();
  w.run("showDiscoverResignIn(42)"); // another request ends the session while this one waits (the hold is set)
  session.resolve(sessionFor("tok-B")); // the sign-in on the page has now replaced the session
  await pendingCompare;
  await flush();
  assert.strictEqual(w.compareSent(), 0, "authedFetch refused at the request boundary: nothing sent under B's token");
  assert.strictEqual(w.resignVisible(), true, "the sign-in form comes back in place of the request");
  assert.match(w.getEl("job-resignin-error").textContent, /Nothing was sent/);
  assert.strictEqual(w.getEl("job-description-input").value, POSTING, "text kept for the verified-account check");
});

test("P1 stale callback: a late session-ended callback can only re-offer sign-in; it cannot unlock or send", async () => {
  const w = world();
  await expireDuringCompare(w);
  w.control.session = async () => sessionFor("tok-A2");
  await w.pressSignIn("member@example.com", "synthetic-pass-1");
  await flush();
  assert.strictEqual(w.held(), false, "verified");
  w.run("showDiscoverResignIn(42)"); // a late callback from an earlier request
  assert.strictEqual(w.held(), true, "re-held, failing closed");
  await w.submitCompare();
  await flush();
  assert.strictEqual(w.compareSent(), 0, "still refused: nothing sent by the stale callback or the press");
});

test("P1 sign-out is untouched: the sign-out control still leaves the page without the session hook", () => {
  assert.match(loginJs, /document\.getElementById\("nav-signout"\)\.addEventListener\("click", async \(e\) => \{[\s\S]*?await signOutCurrentUser\(\);[\s\S]*?window\.location\.replace\("login\.html"\);/);
});

// ---- P2: My Opportunities never reloads the page during the Discover recovery -------------------------------------------------------

test("P2: a focus while the text is held requests nothing, reloads nothing, and the text survives", async () => {
  const w = world();
  await expireDuringCompare(w);
  w.focusWindow();
  await flush();
  assert.strictEqual(w.opportunitySent(), 0, "no background request while the text is held");
  assert.strictEqual(w.log.reloads, 0);
  assert.strictEqual(w.getEl("job-description-input").value, POSTING);
  assert.strictEqual(w.resignVisible(), true);
});

test("P2: a visibility change while the text is held requests nothing and reloads nothing", async () => {
  const w = world();
  await expireDuringCompare(w);
  w.visibilityChange();
  await flush();
  assert.strictEqual(w.opportunitySent(), 0);
  assert.strictEqual(w.log.reloads, 0);
  assert.strictEqual(w.getEl("job-description-input").value, POSTING);
});

test("P2: a background request still waiting on its session when the text becomes held does not reload when that session ends", async () => {
  const w = world();
  const session = deferred();
  w.control.session = () => session.promise;
  w.focusWindow(); // the background refresh starts and waits for the session
  await flush();
  w.run("showDiscoverResignIn(42)"); // a compare's session end holds the text meanwhile
  session.reject(expired());
  await flush();
  await flush();
  assert.strictEqual(w.log.reloads, 0, "no reload while the Discover text is held");
  assert.strictEqual(w.log.notices.length, 0, "no sign-in notice for this case");
  assert.strictEqual(w.getEl("opportunities-card").hidden, false, "the card keeps its state");
  assert.strictEqual(w.opportunitySent(), 0, "the expired request never left the page");
  assert.strictEqual(w.getEl("job-description-input").value, POSTING);
});

test("P2 race: a background refresh and a compare fail on the same expired session at once: no reload, and the text is held", async () => {
  const w = world();
  const session = deferred();
  w.control.session = () => session.promise;
  w.focusWindow(); // background refresh, waiting on the session
  await flush();
  const pending = w.submitCompare(); // compare, waiting on the same session; it is now in flight
  await flush();
  session.reject(expired());
  await pending;
  await flush();
  await flush();
  assert.strictEqual(w.log.reloads, 0, "whichever failure lands first, nothing reloads the page");
  assert.strictEqual(w.held(), true, "the compare's session end holds the text");
  assert.strictEqual(w.resignVisible(), true);
  assert.strictEqual(w.compareSent(), 0);
  assert.strictEqual(w.getEl("job-description-input").value, POSTING);
});

test("P2 normal expiry is unchanged: a background refresh whose session ends with no text held still goes to the sign-in page", async () => {
  const w = world();
  w.control.session = async () => { throw expired(); };
  w.focusWindow();
  await flush();
  await flush();
  assert.strictEqual(w.log.reloads, 1, "the same reload as before");
  assert.deepStrictEqual(w.log.notices, [["ct.auth-notice", ENDED]]);
});

test("P2: while a compare is in flight, the background refresh waits and resumes once the compare ends", async () => {
  const w = world();
  const compare = deferred();
  w.control.compare = () => compare.promise;
  const pending = w.submitCompare(); // in flight
  await flush();
  w.focusWindow();
  await flush();
  assert.strictEqual(w.opportunitySent(), 0, "refresh waits while the compare is in flight");
  compare.resolve(reply(500, {}));
  await pending;
  await flush();
  w.focusWindow();
  await flush();
  assert.strictEqual(w.opportunitySent(), 1, "the refresh resumes after the compare ends");
});

test("P2: a user-started load keeps the existing sign-in redirect when the session ends", async () => {
  const w = world();
  w.control.session = async () => { throw expired(); };
  w.run("loadOpportunities()");
  await flush();
  await flush();
  assert.strictEqual(w.log.reloads, 1);
  assert.deepStrictEqual(w.log.notices, [["ct.auth-notice", ENDED]]);
});

// ---- Wiring checks: the boundary is present in the shipped source ---------------------------------------------------------------------

test("source: every compare request passes the send check, and the refresh passes its own session-ended handler", () => {
  assert.match(jobMatchJs, /canSend: \(\) => !jobResignHeld,/);
  assert.match(loginJs, /delete fetchOptions\.canSend;/);
  assert.match(opportunitiesJs, /authedFetch\("\/api\/career\/opportunities", options\.background \? \{ onSessionEnded: backgroundSessionEnded \} : \{\}\)/);
  assert.match(opportunitiesJs, /loadOpportunities\(\{ background: true \}\);/);
});
