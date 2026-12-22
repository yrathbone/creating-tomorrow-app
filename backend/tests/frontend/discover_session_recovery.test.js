// Discover Your Fit: an expired session during a compare keeps the unsent job description in memory and offers a sign-in in
// place (issue #470, on draft PR #458). The page is not reloaded for that caller; only a sign-in as the same account keeps the
// text. Runs the real frontend/career/login.js auth functions and frontend/career/js/jobMatch.js in a bare VM with stubs. Nothing is
// sent: Cognito, fetch and storage are all stand-ins with synthetic data. It checks the page's logic, NOT a real browser.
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
const myUserIdJs = read("js", "myUserId.js");

// The exact source of one top-level function, found by matching its braces (no copy of the code lives in this test).
function functionSource(src, name) {
  const start = src.indexOf("function " + name + "(");
  assert.ok(start >= 0, "missing function " + name);
  let depth = 0;
  let i = src.indexOf(") {", start) + 2; // the body starts after the parameter list, not at a default value like {}
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") { depth--; if (depth === 0) break; }
  }
  const prefix = src.slice(start - 6, start) === "async " ? "async " : "";
  return prefix + src.slice(start, i + 1);
}

// ---- login.js: the authedFetch hook ---------------------------------------------------------------------------------------------

function loadAuth({ validSession, forced, fetchReplies }) {
  const log = { reloads: 0, notices: [], cleared: 0, handlerCalls: 0, fetchInits: [] };
  const sandbox = {
    sessionEnding: false,
    currentAccessToken: null,
    AUTH_NOTICE_KEY: "ct.auth-notice",
    clearCognitoSessionKeys() { log.cleared++; },
    getValidSession: validSession,
    forceRefreshSession: forced,
    fetch: async (url, init) => { log.fetchInits.push(init); return fetchReplies.shift(); },
    window: {
      location: { reload() { log.reloads++; } },
      sessionStorage: { setItem(k, v) { log.notices.push([k, v]); } },
    },
  };
  const message = loginJs.match(/^const SESSION_ENDED_MESSAGE = .*;$/m)[0];
  vm.createContext(sandbox);
  vm.runInContext([message, functionSource(loginJs, "isTransientAuthError"), functionSource(loginJs, "endSessionAndShowLogin"),
    functionSource(loginJs, "endSessionFor"), functionSource(loginJs, "authedFetch"),
    "this.authedFetch = authedFetch; this.SESSION_ENDED_MESSAGE = SESSION_ENDED_MESSAGE;"].join("\n"), sandbox);
  return { log, sandbox };
}

const sessionOk = (token) => ({ getAccessToken: () => ({ getJwtToken: () => token }) });
const expired = () => Object.assign(new Error("Refresh Token has expired"), { code: "NotAuthorizedException" });

test("login.js: an expired session with an onSessionEnded hook calls the hook, does not reload, and still throws the member message", async () => {
  const { log, sandbox } = loadAuth({ validSession: async () => { throw expired(); }, forced: null, fetchReplies: [] });
  let handlerRan = 0;
  await assert.rejects(sandbox.authedFetch("/api/career/job-compare", { method: "POST", onSessionEnded: () => { handlerRan++; } }),
    (err) => err.message === sandbox.SESSION_ENDED_MESSAGE);
  assert.strictEqual(handlerRan, 1, "the hook runs once");
  assert.strictEqual(log.reloads, 0, "the page is not reloaded for this caller");
  assert.strictEqual(log.notices.length, 0, "no sign-in notice is stored for this caller");
  assert.ok(log.cleared >= 1, "the SDK session keys are still dropped");
  assert.strictEqual(sandbox.currentAccessToken, null);
});

test("login.js: a 401 that cannot be refreshed uses the hook too, and the hook is never sent to the server", async () => {
  const { log, sandbox } = loadAuth({ validSession: async () => sessionOk("t1"), forced: async () => { throw expired(); },
    fetchReplies: [{ status: 401, ok: false }] });
  let handlerRan = 0;
  await assert.rejects(sandbox.authedFetch("/api/career/job-compare", { method: "POST", headers: { A: "1" }, onSessionEnded: () => { handlerRan++; } }));
  assert.strictEqual(handlerRan, 1);
  assert.strictEqual(log.reloads, 0);
  assert.strictEqual(log.fetchInits.length, 1);
  assert.ok(!("onSessionEnded" in log.fetchInits[0]), "the hook is not part of the request");
  assert.strictEqual(log.fetchInits[0].headers.Authorization, "Bearer t1");
});

test("login.js: a caller without the hook keeps the existing reload and sign-in notice", async () => {
  const { log, sandbox } = loadAuth({ validSession: async () => { throw expired(); }, forced: null, fetchReplies: [] });
  await assert.rejects(sandbox.authedFetch("/api/career/me"), (err) => err.message === sandbox.SESSION_ENDED_MESSAGE);
  assert.strictEqual(log.reloads, 1, "other flows still reload, as before");
  assert.deepStrictEqual(log.notices, [["ct.auth-notice", sandbox.SESSION_ENDED_MESSAGE]]);
});

test("login.js: a network hiccup is not an ended session: the hook is not called and nothing is dropped", async () => {
  const { log, sandbox } = loadAuth({ validSession: async () => { throw Object.assign(new Error("offline"), { code: "NetworkError" }); }, forced: null, fetchReplies: [] });
  let handlerRan = 0;
  await assert.rejects(sandbox.authedFetch("/api/career/job-compare", { onSessionEnded: () => { handlerRan++; } }),
    (err) => /Couldn’t reach the sign-in service/.test(err.message));
  assert.strictEqual(handlerRan, 0);
  assert.strictEqual(log.reloads, 0);
  assert.strictEqual(log.cleared, 0);
});

test("login.js: the hook is opt-in per call; the Discover compare holds its text, and the sign-in check passes a hook that does nothing", () => {
  assert.match(loginJs, /function endSessionFor\(options\) \{\s*if \(typeof options\.onSessionEnded !== "function"\) \{\s*endSessionAndShowLogin\(\);/);
  const callers = jobMatchJs.match(/onSessionEnded:/g) || [];
  // Issue #473: the sign-in verification also passes a hook, one that keeps the sign-in form in place and reloads nothing.
  assert.strictEqual(callers.length, 2, "the Discover compare and the sign-in check pass onSessionEnded");
  assert.match(jobMatchJs, /authedFetch\("\/api\/career\/me", \{ onSessionEnded: \(\) => \{\} \}\)/);
  assert.match(jobMatchJs, /authedFetch\("\/api\/career\/job-compare", \{[\s\S]*?onSessionEnded: \(\) => showDiscoverResignIn\(accountAtSubmit\),/);
  assert.ok(!/onSessionEnded/.test(read("js", "resumeReview.js") + read("js", "generalResume.js")), "other tools keep the reload");
});

// ---- jobMatch.js: the Discover card ---------------------------------------------------------------------------------------------

function discoverWorld({ signInImpl, meImpl, compareFails = true }) {
  const log = { reloads: 0, notices: [], focus: [], status: [], compareCalls: 0, meCalls: 0, signInCalls: [], fetches: [] };
  const els = {};
  const make = (id) => {
    const handlers = {};
    return {
      id, hidden: false, disabled: false, value: "", textContent: "", innerHTML: "", className: "", dataset: {}, style: {}, children: [],
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      scrollIntoView() {}, appendChild() {}, setAttribute() {}, getAttribute: () => null, querySelector: () => null, querySelectorAll: () => [],
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      focus() { log.focus.push(id); },
      matches: () => false,
      fire(type, event = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(Object.assign({ preventDefault() {} }, event)))); },
    };
  };
  const getEl = (id) => (els[id] = els[id] || make(id));
  // The three states the compare step moves between start hidden, as on the real page.
  for (const id of ["job-target-empty", "job-loading-state", "job-match-state", "job-questions-state", "job-build-form-state", "job-keywords-state",
    "job-build-loading-state", "job-build-done-state", "job-resignin-form", "job-compare-error", "job-resignin-error"]) getEl(id).hidden = true;
  getEl("job-input-state").hidden = false;
  getEl("job-description-input").value = "A fictional posting for a synthetic role.";
  getEl("job-resignin-form").hidden = true;

  const sandbox = {
    window: { location: { reload() { log.reloads++; } }, sessionStorage: { setItem(k, v) { log.notices.push([k, v]); } }, confirm: () => true },
    document: { getElementById: getEl, createElement: () => make("created"), createTextNode: () => make("text"), querySelector: () => null, querySelectorAll: () => [], body: { appendChild() {} } },
    AUTH_NOTICE_KEY: "ct.auth-notice",
    myUserIdState: { email: "member@example.com", id: 42 },
    currentAccessToken: null,
    signInProblem: (err) => (err && err.message) || "We couldn’t sign you in. Please try again.",
    signIn: (email, password) => { log.signInCalls.push({ email, password }); return signInImpl(email, password); },
    authedFetch: async (url, options = {}) => {
      log.fetches.push(url);
      if (/job-compare$/.test(url)) {
        log.compareCalls++;
        if (compareFails) {
          if (options.onSessionEnded) options.onSessionEnded();
          throw new Error("Your session has ended. Please sign in again.");
        }
        return { ok: true, json: async () => ({}) };
      }
      if (/api\/career\/me$/.test(url)) { log.meCalls++; return meImpl(); }
      return { ok: true, json: async () => ({}) };
    },
    formatErrorDetail: (d, f) => f,
    startProcessingState() {}, stopProcessingState() {}, clearOpportunityContext() {}, escapeHtml: (t) => String(t),
    prefillResumeHeader() {}, carryLayoutChoice() {}, todayIso: () => "2026-12-21", revealCareerProfileSections() {},
    loadScanHistory: async () => {}, loadResumeVersions: async () => {}, loadSkills: async () => {}, allScanHistory: [],
    setTimeout, clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(read("js", "resumeDownload.js") + "\n" + read("js", "evidenceView.js") + "\n" + jobMatchJs, sandbox);
  return { log, getEl, sandbox };
}

const submitCompare = (w) => w.getEl("job-compare-form").fire("submit");
const pressSignIn = (w, email, password) => {
  w.getEl("job-resignin-email").value = email;
  w.getEl("job-resignin-password").value = password;
  return w.getEl("job-resignin-form").fire("submit");
};
const flush = () => new Promise((r) => setTimeout(r, 0));
const POSTING = "A fictional posting for a synthetic role.";

test("Discover: an expired session during Compare keeps the text, reloads nothing, and offers sign-in in the card", async () => {
  const w = discoverWorld({ signInImpl: async () => ({ accessToken: "unused" }), meImpl: async () => ({ ok: true, json: async () => ({ id: 42 }) }) });
  await submitCompare(w);
  await flush();
  assert.strictEqual(w.log.reloads, 0, "no reload: the typed text would be lost");
  assert.strictEqual(w.log.compareCalls, 1);
  assert.strictEqual(w.getEl("job-resignin-form").hidden, false, "sign-in offered in the card");
  assert.strictEqual(w.getEl("job-resignin-email").value, "member@example.com", "email prefilled from the account card");
  assert.strictEqual(w.getEl("job-resignin-password").value, "", "password never kept");
  assert.strictEqual(w.getEl("job-description-input").value, POSTING, "the text stays in the box");
  assert.strictEqual(w.getEl("job-compare-error").textContent, "Your session has ended. Please sign in again.");
  assert.deepStrictEqual(w.log.notices, [], "nothing is written to browser storage");
});

test("Discover: the same account signs in again, the text is still there, and nothing is sent until Compare is pressed", async () => {
  const w = discoverWorld({ signInImpl: async () => ({ accessToken: "tok-2" }), meImpl: async () => ({ ok: true, json: async () => ({ id: 42 }) }) });
  await submitCompare(w);
  await flush();
  await pressSignIn(w, "member@example.com", "synthetic-pass-1");
  assert.strictEqual(w.log.reloads, 0, "same account: no reload");
  assert.strictEqual(w.log.compareCalls, 1, "no automatic re-submit");
  assert.strictEqual(w.getEl("job-description-input").value, POSTING, "text kept");
  assert.strictEqual(w.getEl("job-resignin-form").hidden, true, "sign-in form closes");
  assert.strictEqual(w.getEl("job-resignin-password").value, "", "password cleared after use");
  assert.strictEqual(w.sandbox.currentAccessToken, "tok-2", "new token used for the next request");
  assert.ok(w.log.focus.includes("job-compare-btn"), "focus moves to Compare");
  assert.deepStrictEqual(w.log.notices, []);
});

test("Discover: a different account clears the text and reloads once, with a plain notice", async () => {
  const w = discoverWorld({ signInImpl: async () => ({ accessToken: "tok-9" }), meImpl: async () => ({ ok: true, json: async () => ({ id: 99 }) }) });
  await submitCompare(w);
  await flush();
  await pressSignIn(w, "other@example.com", "synthetic-pass-2");
  assert.strictEqual(w.log.reloads, 1);
  assert.strictEqual(w.getEl("job-description-input").value, "", "the earlier account's text is cleared");
  assert.strictEqual(w.log.compareCalls, 1, "nothing is sent for the earlier text");
  assert.strictEqual(w.log.notices.length, 1);
  assert.strictEqual(w.log.notices[0][0], "ct.auth-notice");
  assert.ok(!w.log.notices[0][1].includes(POSTING), "the notice does not repeat the posting");
});

test("Discover: when the account the text was written under is not known, sign-in never keeps the text", async () => {
  const w = discoverWorld({ signInImpl: async () => ({ accessToken: "tok-3" }), meImpl: async () => ({ ok: true, json: async () => ({ id: 42 }) }) });
  w.sandbox.myUserIdState.id = null;
  await submitCompare(w);
  await flush();
  await pressSignIn(w, "member@example.com", "synthetic-pass-1");
  assert.strictEqual(w.log.reloads, 1, "cannot verify the account, so start clean");
  assert.strictEqual(w.getEl("job-description-input").value, "");
});

test("Discover: a wrong password shows the sign-in service's message, keeps the text, and reloads nothing", async () => {
  const w = discoverWorld({ signInImpl: async () => { throw Object.assign(new Error("Incorrect username or password."), { code: "NotAuthorizedException" }); },
    meImpl: async () => ({ ok: true, json: async () => ({ id: 42 }) }) });
  await submitCompare(w);
  await flush();
  await pressSignIn(w, "member@example.com", "wrong-synthetic");
  assert.strictEqual(w.log.reloads, 0);
  assert.strictEqual(w.getEl("job-resignin-error").textContent, "Incorrect username or password.");
  assert.strictEqual(w.getEl("job-resignin-error").hidden, false);
  assert.strictEqual(w.getEl("job-resignin-form").hidden, false, "still offered");
  assert.strictEqual(w.getEl("job-description-input").value, POSTING);
  assert.strictEqual(w.sandbox.currentAccessToken, null, "no token kept from a failed sign-in");
});

test("Discover: a second press while a sign-in is in flight is ignored (one request, not two)", async () => {
  let release;
  const pending = new Promise((r) => { release = r; });
  const w = discoverWorld({ signInImpl: () => pending, meImpl: async () => ({ ok: true, json: async () => ({ id: 42 }) }) });
  await submitCompare(w);
  await flush();
  const first = pressSignIn(w, "member@example.com", "synthetic-pass-1");
  const second = pressSignIn(w, "member@example.com", "synthetic-pass-1");
  release({ accessToken: "tok-4" });
  await Promise.all([first, second]);
  assert.strictEqual(w.log.signInCalls.length, 1, "signIn called once");
  assert.strictEqual(w.log.reloads, 0);
});

test("Discover: a first sign-in that needs a new password does not finish here, and the text is cleared as the message says (#473)", async () => {
  const w = discoverWorld({ signInImpl: async () => ({ newPasswordRequired: true, completeNewPassword() {} }), meImpl: async () => ({ ok: true, json: async () => ({ id: 42 }) }) });
  await submitCompare(w);
  await flush();
  await pressSignIn(w, "member@example.com", "temporary-synthetic");
  assert.strictEqual(w.log.reloads, 0);
  assert.strictEqual(w.sandbox.currentAccessToken, null);
  assert.match(w.getEl("job-resignin-error").textContent, /new password first/);
  // The account is not verified yet, so the text is not kept: the message already says "will not be kept".
  assert.strictEqual(w.getEl("job-description-input").value, "", "text cleared, not kept for an unverified account");
});

test("Discover: the card never writes member text to browser storage (only the notice key is used)", () => {
  assert.ok(!/localStorage/.test(jobMatchJs), "no localStorage in the Discover card");
  const storageWrites = jobMatchJs.match(/sessionStorage\.\w+\(\s*[^,)]+/g) || [];
  assert.deepStrictEqual(storageWrites.map((s) => s.replace(/\s+/g, " ")), ["sessionStorage.setItem(AUTH_NOTICE_KEY"]);
});

test("the card markup and the sign-in wiring are present, and the button keeps the existing sign-in styling", () => {
  const html = read("login.html");
  assert.match(html, /<form id="job-resignin-form" hidden>/);
  assert.match(html, /<input type="email" id="job-resignin-email" autocomplete="username" required>/);
  assert.match(html, /<input type="password" id="job-resignin-password" autocomplete="current-password" required>/);
  assert.match(html, /<button type="submit" id="job-resignin-btn">Sign in<\/button>/);
  assert.match(html, /<div id="job-resignin-error" class="error" role="alert" hidden><\/div>/);
  assert.match(myUserIdJs, /myUserIdState\.id = me\.id \|\| null;/);
  assert.match(myUserIdJs, /const myUserIdState = \{ email: null, id: null \};/);
});
