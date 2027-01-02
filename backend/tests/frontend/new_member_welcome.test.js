// The one-time welcome for a new member. Runs the REAL frontend/career/js/auth.js and frontend/career/login.js in a bare VM with a FAKE Cognito
// SDK, a scripted fetch and stand-in page elements, from the invitation's temporary password to the dashboard. Accounts are fictional; no
// network, no real token, no real sign-in. Timing of the screen-reader announcement and the layout are not covered here.
// Run:  node --test backend/tests/frontend/new_member_welcome.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");

const A = "aaaaaaaa-0000-4000-8000-00000000000a"; // fictional member
const CLIENT_ID = "5rfhr0o7799aa41a5odrt9i9hd";
const KEY = "CognitoIdentityServiceProvider." + CLIENT_ID + ".";
const WORDS = "Thank you for joining Creating Tomorrow. We\u2019re glad you\u2019re here. Start with one small step, whenever you\u2019re ready.";

const jwt = (sub) => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return enc({ alg: "RS256", kid: "fictional" }) + "." + enc({ sub, token_use: "access" }) + ".signature";
};

function stubElement(id) {
  const handlers = {};
  return {
    id, hidden: false, disabled: false, value: "", textContent: "", innerHTML: "", className: "", dataset: {}, style: {}, children: [], focused: 0,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, getAttribute: () => null, removeAttribute() {}, removeChild() {}, remove() {}, scrollIntoView() {}, reset() {},
    focus() { this.focused += 1; },
    appendChild(c) { this.children.push(c); return c; },
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    fire(type) { return Promise.all((handlers[type] || []).map((fn) => fn({ preventDefault() {}, currentTarget: this }))); },
  };
}

// One browser tab. `server` is the account as the backend holds it; passing the same object to a second tab() is a second tab or device.
// `invited` = the first sign-in uses a temporary password, so Cognito requires a new one.
function tab(server, { invited = false, consentAnswer = null } = {}) {
  const store = {};
  const storage = {
    get length() { return Object.keys(store).length; },
    key: (i) => Object.keys(store)[i] || null,
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  const w = { store, fetches: [], windowHandlers: {}, signedIn: false };
  const session = () => ({
    isValid: () => true,
    getAccessToken: () => ({ getJwtToken: () => jwt(A) }),
    getIdToken: () => ({ getJwtToken: () => "ID" }),
    getRefreshToken: () => ({ getToken: () => "refresh" }),
  });
  const signedIn = () => {
    w.signedIn = true;
    store[KEY + "LastAuthUser"] = A;
    store[KEY + A + ".accessToken"] = jwt(A);
    return session();
  };
  class CognitoUser {
    constructor(arg) { this.username = arg !== null && typeof arg === "object" ? arg.Username : arg; }
    getUsername() { return this.username; }
    getSession(cb) { return w.signedIn ? cb(null, session()) : cb(new Error("No current user"), null); }
    authenticateUser(details, cbs) { return invited ? cbs.newPasswordRequired({}, []) : cbs.onSuccess(signedIn()); }
    completeNewPasswordChallenge(password, attrs, cbs) { return cbs.onSuccess(signedIn()); }
    signOut(cb) { w.signedIn = false; cb(); }
  }
  class CognitoUserPool { getCurrentUser() { return w.signedIn ? new CognitoUser(A) : null; } }
  const elements = new Map();
  const sandbox = {
    document: {
      readyState: "complete",
      body: stubElement("body"),
      getElementById: (id) => { if (!elements.has(id)) elements.set(id, stubElement(id)); return elements.get(id); },
      querySelector: () => null, querySelectorAll: () => [], createElement: () => stubElement("created"),
      addEventListener() {},
    },
    fetch: async (url, init = {}) => {
      const method = init.method || "GET";
      w.fetches.push(method + " " + url);
      let status = 200;
      let body = {};
      if (url === "/api/career/me") body = { id: 1, email: null, consent_given: server.consented };
      if (url === "/api/career/consent") {
        if (server.failNextConsent) { server.failNextConsent = false; status = 500; body = { detail: "Couldn’t save consent." }; } else {
          body = { consent_given: true, career_profile_id: 1, first_consent: !server.consented };
          server.consented = true;
          if (consentAnswer) body = consentAnswer(body);
        }
      }
      return { status, ok: status >= 200 && status < 300, json: async () => { if (body === null) throw new Error("not JSON"); return body; }, text: async () => JSON.stringify(body) };
    },
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    AuthenticationDetails: class {},
    setTimeout, clearTimeout, console: { log() {}, warn() {}, error() {} },
    AmazonCognitoIdentity: { CognitoUserPool, CognitoUser, CognitoUserAttribute: class {}, AuthenticationDetails: class {} },
  };
  sandbox.window = {
    location: { origin: "https://creatingtomorrow.net", reload() {}, replace() {} },
    sessionStorage: storage,
    localStorage: { length: 0, key: () => null, getItem: () => null, removeItem() {}, setItem() {} },
    addEventListener(type, fn) { (w.windowHandlers[type] = w.windowHandlers[type] || []).push(fn); },
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  const preload = [read("js", "auth.js"), fs.readFileSync(path.join(CAREER, "..", "loading.js"), "utf8"), read("js", "visualCards.js"),
    read("js", "resumeLayout.js"), read("js", "resumeDownload.js"), read("js", "roleConfirmation.js")];
  vm.runInContext(preload.join("\n") + "\n" + read("login.js"), sandbox);
  w.el = (id) => sandbox.document.getElementById(id);
  w.welcome = () => w.el("new-member-welcome").textContent;
  w.signIn = async () => { w.el("login-email").value = "someone@example.com"; w.el("login-password").value = "fictional-password"; await w.el("login-form").fire("submit"); };
  w.choosePassword = async () => {
    w.el("newpassword-input").value = "fictional-password-2";
    w.el("newpassword-confirm").value = "fictional-password-2";
    await w.el("newpassword-form").fire("submit");
  };
  w.consent = async () => { await w.el("consent-btn").fire("click"); };
  w.leavePage = () => (w.windowHandlers.pagehide || []).forEach((fn) => fn({ persisted: true }));
  return w;
}

// Long enough for the welcome's short delay to have passed.
const settle = () => new Promise((resolve) => setTimeout(resolve, 320));
const account = () => ({ consented: false });

test("an invited person sees the welcome once: temporary password, own password, consent, dashboard", async () => {
  const w = tab(account(), { invited: true });
  await w.signIn();
  await w.choosePassword();
  await settle();
  assert.strictEqual(w.el("step-consent").hidden, false, "consent comes first");
  assert.strictEqual(w.welcome(), "", "nothing before the dashboard");
  await w.consent();
  assert.strictEqual(w.el("step-profile").hidden, false);
  assert.strictEqual(w.welcome(), "", "the status region is met empty, then filled");
  await settle();
  assert.strictEqual(w.welcome(), WORDS);
  assert.strictEqual(w.el("new-member-welcome").focused, 0, "focus is not moved to it");
});

test("an interrupted setup still gets it: password chosen, tab closed before consent, later sign-in", async () => {
  const server = account();
  const first = tab(server, { invited: true });
  await first.signIn();
  await first.choosePassword();
  await settle();
  assert.strictEqual(first.welcome(), "");
  const later = tab(server); // an ordinary sign-in, later
  await later.signIn();
  await later.consent();
  await settle();
  assert.strictEqual(later.welcome(), WORDS);
});

test("never again: a reload, a later sign-in or another device of a member who has consented", async () => {
  const server = account();
  const first = tab(server);
  await first.signIn();
  await first.consent();
  await settle();
  assert.strictEqual(first.welcome(), WORDS);
  const other = tab(server); // a new tab or device signs in to the same account
  await other.signIn();
  await settle();
  assert.strictEqual(other.el("step-profile").hidden, false, "straight to the dashboard");
  assert.strictEqual(other.welcome(), "");
});

test("an established member never sees it", async () => {
  const w = tab({ consented: true });
  await w.signIn();
  await settle();
  assert.strictEqual(w.el("step-profile").hidden, false);
  assert.strictEqual(w.welcome(), "");
});

test("two tabs left on the consent screen: only the one whose consent is recorded first shows it", async () => {
  const server = account();
  const one = tab(server);
  const two = tab(server);
  await one.signIn();
  await two.signIn();
  await one.consent();
  await two.consent();
  await settle();
  assert.strictEqual(one.welcome(), WORDS);
  assert.strictEqual(two.el("step-profile").hidden, false);
  assert.strictEqual(two.welcome(), "");
});

test("a consent that fails shows nothing; the retry that saves it shows the welcome", async () => {
  const server = account();
  server.failNextConsent = true;
  const w = tab(server);
  await w.signIn();
  await w.consent();
  await settle();
  assert.strictEqual(w.el("step-consent").hidden, false, "still on consent");
  assert.strictEqual(w.welcome(), "");
  await w.consent();
  await settle();
  assert.strictEqual(w.welcome(), WORDS);
});

test("if the consent answer cannot be read or says nothing about it, the dashboard still opens, without the welcome", async () => {
  for (const consentAnswer of [() => null, () => ({ consent_given: true, career_profile_id: 1 }), (b) => Object.assign(b, { first_consent: "yes" })]) {
    const w = tab(account(), { consentAnswer });
    await w.signIn();
    await w.consent();
    await settle();
    assert.strictEqual(w.el("step-profile").hidden, false);
    assert.strictEqual(w.welcome(), "");
  }
});

test("leaving the page removes it, also when it has not been filled yet", async () => {
  const w = tab(account());
  await w.signIn();
  await w.consent();
  await settle();
  assert.strictEqual(w.welcome(), WORDS);
  w.leavePage();
  assert.strictEqual(w.welcome(), "", "a copy brought back by Back does not show it");

  const quick = tab(account());
  await quick.signIn();
  await quick.consent();
  quick.leavePage(); // before the short delay has passed
  await settle();
  assert.strictEqual(quick.welcome(), "");
});

test("nothing is stored in the browser for it", async () => {
  const w = tab(account());
  await w.signIn();
  await w.consent();
  await settle();
  assert.deepStrictEqual(Object.keys(w.store).filter((k) => !k.startsWith(KEY)), []);
});

test("the page: one empty polite status region directly under the dashboard heading, before the first action", () => {
  const html = read("login.html");
  assert.strictEqual((html.match(/id="new-member-welcome"/g) || []).length, 1);
  assert.match(html, /<h1><span class="hero-h1-line1">Your Career,<\/span> <span class="hero-h1-line2">All in One Place\.<\/span><\/h1>\s*(<!--[^>]*-->\s*)?<p id="new-member-welcome" class="new-member-welcome" role="status"><\/p>/);
  assert.ok(html.indexOf('id="new-member-welcome"') < html.indexOf('id="upload-resume-btn"'));
});

test("the style is scoped to the signed-in dashboard, readable over the picture, and draws nothing while empty", () => {
  const css = read("dashboard-v8.css");
  const rule = css.match(/body\.chrome-v6\.dashboard-v4 \.dashboard-hero > p\.new-member-welcome \{([^}]*)\}/)[1];
  assert.match(rule, /background:\s*var\(--v4-card\)/, "a solid background, so the words stay readable over the picture");
  assert.match(rule, /color:\s*var\(--v4-ink\)/);
  assert.match(read("dashboard-v4.css"), /--v4-card:\s*#ffffff/);
  const empty = css.match(/body\.chrome-v6\.dashboard-v4 \.dashboard-hero > p\.new-member-welcome:empty \{([^}]*)\}/)[1];
  for (const need of [/position:\s*absolute/, /width:\s*1px/, /height:\s*1px/, /padding:\s*0/, /border:\s*0/, /overflow:\s*hidden/]) assert.match(empty, need);
  assert.ok(!/display:\s*none|visibility:\s*hidden/.test(empty), "it stays available to screen readers while empty");
});
