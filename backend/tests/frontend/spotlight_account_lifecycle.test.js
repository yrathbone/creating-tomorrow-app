// Refine My LinkedIn (frontend/spotlight.js): what happens to the page's review, Build draft, Compare results and typed or chosen
// input when the signed-in account changes, a session ends, a reply arrives late, or the page is restored from history.
// It runs the real spotlight.js in a bare VM with a small fake DOM, a stub sign-in library, and a stub fetch. Every user is
// fictional and every request is recorded here; nothing leaves the test.
// Run:  node --test backend/tests/frontend/*.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const nodeCrypto = require("node:crypto");
const operationKeys = require("./operation_keys_support");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const source = fs.readFileSync(path.join(FRONTEND, "spotlight.js"), "utf8");

// Shaped like a real access token (header.payload.signature), so the page's safe-save helper can read the account from it. Nothing is signed.
const tokenFor = (sub, n = "") => ["header", Buffer.from(JSON.stringify({ sub })).toString("base64url"), "signature" + n].join(".");
const USER_A = { sub: "fictional-member-a", token: tokenFor("fictional-member-a") };
const USER_B = { sub: "fictional-member-b", token: tokenFor("fictional-member-b") };
const SIGNED_OUT_CODE = "NotAuthorizedException";
const SESSION_ENDED = "Your session has ended. Please sign in again.";
const ACCOUNT_CHANGED_PREFIX = "The signed-in account changed";

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function settle() {
  for (let i = 0; i < 6; i++) await tick();
}

function makeHarness({ store = new Map() } = {}) {
  const byId = new Map();
  const windowListeners = {};
  const calls = [];
  const auth = { session: null, signInAs: null, signInCalls: 0 };

  function makeEl(id, tag) {
    const el = {
      id: id || "", tagName: (tag || "div").toUpperCase(), parent: null, children: [], listeners: {},
      hidden: false, disabled: false, checked: false, type: "", name: "", dataset: {}, files: [], className: "",
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
      appendChild(child) { child.parent = this; this.children.push(child); return child; },
      append(...nodes) { nodes.forEach((n) => this.appendChild(n)); },
      remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); },
      closest(sel) { let n = this; while (n) { if (n.tagName === sel.toUpperCase()) return n; n = n.parent; } return null; },
      querySelector() { return null; },
      setAttribute() {}, focus() {}, scrollIntoView() {}, select() {},
    };
    let value = "";
    Object.defineProperty(el, "value", {
      get() { return value; },
      set(v) { value = String(v); if (value === "") el.files = []; }, // like a real file input, clearing the value clears the files
    });
    let text = "";
    Object.defineProperty(el, "textContent", {
      get() { return text; },
      set(v) { text = String(v); if (text === "") el.children = []; },
    });
    Object.defineProperty(el, "innerHTML", {
      get() { return ""; },
      set(v) { if (String(v) === "") el.children = []; },
    });
    return el;
  }

  function el(id) {
    if (!byId.has(id)) byId.set(id, makeEl(id));
    return byId.get(id);
  }

  function sessionNow() {
    if (!auth.session) return Promise.reject(Object.assign(new Error("no session"), { code: SIGNED_OUT_CODE }));
    const user = auth.session;
    return Promise.resolve({
      getAccessToken: () => ({ getJwtToken: () => user.token, decodePayload: () => ({ sub: user.sub }) }),
    });
  }

  const radios = [];
  for (const [value, checked] of [["profile", true], ["resume", false]]) {
    const radio = makeEl(null, "input");
    radio.type = "radio";
    radio.name = "build-source";
    radio.value = value;
    radio.checked = checked;
    radios.push(radio);
  }

  function descendants(node, out = []) {
    for (const c of node.children) { out.push(c); descendants(c, out); }
    return out;
  }

  const document = {
    body: makeEl("body"),
    getElementById: el,
    createElement: (tag) => makeEl(null, tag),
    createTextNode: (text) => { const n = makeEl(null, "#text"); n.textContent = text; return n; },
    createRange: () => ({ selectNodeContents() {} }),
    querySelector(sel) {
      if (sel === 'input[name="build-source"]:checked') return radios.find((r) => r.checked) || null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === 'input[name="build-source"]') return radios;
      const m = /^#([\w-]+) input\[type=checkbox\]$/.exec(sel);
      if (m) return descendants(el(m[1])).filter((n) => n.tagName === "INPUT" && n.type === "checkbox");
      return [];
    },
  };

  const windowObj = {
    addEventListener(type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); },
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
  };

  function fetch(url, opts = {}) {
    let done;
    let fail;
    const promise = new Promise((resolve, reject) => { done = resolve; fail = reject; });
    const record = {
      url,
      method: opts.method || "GET",
      headers: opts.headers || {},
      body: opts.body,
      settle(status, data) { done({ ok: status < 400, status, json: async () => data }); },
      fail(err) { fail(err); },
    };
    calls.push(record);
    return promise;
  }

  class FormData {
    constructor() { this.entries = []; }
    append(key, value) { this.entries.push([key, value]); }
  }

  const context = {
    document,
    window: windowObj,
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    URL: { createObjectURL: () => "blob:fictional", revokeObjectURL() {} },
    FormData,
    fetch,
    getValidSession() {
      // auth.gate, when a test sets it, holds the session check open until it resolves (a slow token refresh).
      if (auth.gate) return auth.gate.then(sessionNow);
      return sessionNow();
    },
    signIn() {
      auth.signInCalls += 1;
      auth.session = auth.signInAs;
      return Promise.resolve({ newPasswordRequired: false });
    },
    startProcessingState() {},
    stopProcessingState() {},
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    console,
    Promise,
    Error,
    TextEncoder,
    atob,
    // The same SHA-256, answered at once: the real Web Crypto call finishes on another thread, after settle() has stopped waiting.
    crypto: {
      randomUUID: () => nodeCrypto.randomUUID(),
      subtle: { digest: async (_name, data) => nodeCrypto.createHash("sha256").update(data).digest() },
    },
    sessionStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
  };
  vm.createContext(context);
  operationKeys.load(context); // spotlight.html loads career/js/operationKeys.js before spotlight.js
  vm.runInContext(source, context);

  function fire(id, type = "click", event = {}) {
    let last;
    for (const fn of el(id).listeners[type] || []) last = fn({ preventDefault() {}, ...event });
    return last;
  }
  function fireWindow(type, event) {
    let last;
    for (const fn of windowListeners[type] || []) last = fn(event);
    return last;
  }
  function callsTo(url) { return calls.filter((c) => c.url === url); }

  // Fictional review and results used by the tests.
  async function runReview() {
    el("paste-about").value = "Fictional about text";
    el("review-btn").disabled = false;
    const p = fire("review-btn");
    await tick();
    const call = callsTo("/api/profile-review").at(-1);
    call.settle(200, { insufficient_information: true, insufficient_information_message: "Fictional message." });
    await p;
    await settle();
    return call;
  }
  const COMPARE_DATA = {
    in_profile_not_on_linkedin: ["Fictional skill one"],
    roles_not_in_profile: [{ title: "Fictional role", organization: "Fictional org", description: null }],
    on_review_not_in_profile: ["Fictional skill two"],
  };
  const BUILD_DATA = {
    headline_options: ["Fictional headline"], about: "Fictional about", skills: ["Fictional skill"],
    experience: [], questions: ["Fictional question?"],
  };

  return { el, fire, fireWindow, calls, callsTo, auth, radios, runReview, COMPARE_DATA, BUILD_DATA, windowListeners };
}

// Helpers that read the page the way a person would see it.
const visible = (h, id) => h.el(id).hidden === false;
const signInMessage = (h) => h.el("compare-error").textContent || h.el("build-error").textContent || h.el("input-error").textContent;

test("no session on load: nothing is sent, and the sign-in forms are the ones offered", async () => {
  const h = makeHarness();
  await settle();
  assert.equal(h.calls.length, 0, "loading the page sends nothing");
  h.fire("tab-build");
  await settle();
  assert.equal(h.calls.length, 0, "opening Build without a session sends nothing");
  assert.ok(visible(h, "build-signin-block") && !visible(h, "build-options"), "Build offers sign-in");
});

test("same-tab reuse: a valid session shows the controls with no sign-in and no profile call", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.fire("tab-build");
  await settle();
  assert.ok(visible(h, "build-options") && !visible(h, "build-signin-block"), "Build shows its options");
  assert.equal(h.auth.signInCalls, 0, "no password is asked for again");
  assert.equal(h.calls.length, 0, "opening Build makes no profile or AI call");
});

test("the review works signed out: it is sent once and shows its results without any sign-in", async () => {
  const h = makeHarness();
  await h.runReview();
  assert.equal(h.callsTo("/api/profile-review").length, 1);
  assert.equal(h.auth.signInCalls, 0);
  assert.ok(visible(h, "step-results"));
});

test("Compare sends nothing until the person presses it, then sends this page's review with the session's token", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 0, "reviewing does not compare");
  assert.ok(visible(h, "compare-run-btn") && !visible(h, "compare-signin-form"));
  h.fire("compare-run-btn");
  await settle();
  const [call] = h.callsTo("/api/career/linkedin-skill-compare");
  assert.ok(call, "one comparison request after the press");
  assert.equal(call.headers.Authorization, "Bearer " + USER_A.token);
  assert.deepStrictEqual(JSON.parse(call.body).review.insufficient_information, true);
});

test("the Compare hint matches the state: the sign-in prompt when signed out, the Compare note when signed in", async () => {
  const h = makeHarness();
  await h.runReview();
  assert.ok(visible(h, "compare-hint-out") && !visible(h, "compare-hint-in"), "signed out");
  h.auth.session = USER_A;
  h.fire("tab-review");
  await settle();
  assert.ok(!visible(h, "compare-hint-out") && visible(h, "compare-hint-in"), "signed in: no sign-in prompt");
});

test("two users: switching from A to B clears A's review, comparison, draft, typed fields, and file choices", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.fire("compare-run-btn");
  await settle();
  h.callsTo("/api/career/linkedin-skill-compare")[0].settle(200, h.COMPARE_DATA);
  await settle();
  assert.ok(visible(h, "compare-results"), "A's comparison is on the page");
  assert.ok(h.el("compare-profile-list").children.length > 0);

  h.el("compare-email").value = "fictional-a@example.com";
  h.el("build-email").value = "fictional-a@example.com";
  h.el("paste-about").value = "Fictional about text";
  h.el("build-resume-input").files = [{ name: "fictional-a.pdf" }];

  h.auth.session = USER_B;
  h.fire("tab-build");
  await settle();

  assert.ok(!visible(h, "compare-results"), "A's comparison is gone");
  assert.equal(h.el("compare-profile-list").children.length, 0, "A's skills are gone");
  assert.equal(h.el("compare-email").value, "");
  assert.equal(h.el("build-email").value, "");
  assert.equal(h.el("paste-about").value, "", "typed review text is gone");
  assert.equal(h.el("build-resume-input").files.length, 0, "A's file is gone");
  assert.ok(visible(h, "build-options"), "B sees Build for B's account");

  h.fire("tab-review");
  await settle();
  assert.ok(visible(h, "step-input"), "B is asked to review again");
  assert.ok(h.el("input-error").textContent.startsWith(ACCOUNT_CHANGED_PREFIX), "the page says why");

  const before = h.calls.length;
  h.fire("compare-run-btn");
  await settle();
  assert.equal(h.calls.length, before, "Compare cannot use A's review: nothing is sent");
});

test("a review reply that arrives after an account switch is dropped", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.el("paste-about").value = "Fictional about text";
  h.el("review-btn").disabled = false;
  const p = h.fire("review-btn");
  await tick();
  const reviewCall = h.callsTo("/api/profile-review")[0];
  h.auth.session = USER_B;
  h.fire("tab-build");
  await settle();
  reviewCall.settle(200, { insufficient_information: true, insufficient_information_message: "Fictional message." });
  await p;
  await settle();
  h.fire("tab-review");
  await settle();
  assert.ok(!visible(h, "step-results"), "A's review does not appear for B");
  assert.ok(visible(h, "step-input"), "B is asked to review");
  h.fire("compare-run-btn");
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 0);
});

test("a Build draft that arrives after an account switch is dropped, and nothing from it is shown", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.fire("tab-build");
  await settle();
  h.fire("build-run-btn");
  await settle();
  const build = h.callsTo("/api/career/linkedin-build")[0];
  assert.ok(build, "A's draft was requested");
  h.auth.session = USER_B;
  h.fire("tab-build");
  await settle();
  build.settle(200, h.BUILD_DATA);
  await settle();
  assert.ok(!visible(h, "build-results"), "A's draft is not shown");
  assert.equal(h.el("build-headlines").children.length, 0);
  assert.equal(h.el("build-about").textContent, "");
  assert.equal(h.el("build-run-btn").disabled, false, "B can press Build again");
  assert.equal(h.el("build-loading").hidden, true, "no loading message is left for A");
});

test("a comparison that arrives after an account switch is dropped", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.fire("compare-run-btn");
  await settle();
  const compare = h.callsTo("/api/career/linkedin-skill-compare")[0];
  h.auth.session = USER_B;
  h.fire("tab-build");
  await settle();
  compare.settle(200, h.COMPARE_DATA);
  await settle();
  assert.ok(!visible(h, "compare-results"));
  assert.equal(h.el("compare-linkedin-list").textContent, "");
});

test("a file chosen for A is not sent when B presses Build: the switch clears it and the choice goes back to the Career Profile", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.fire("tab-build");
  await settle();
  h.radios[0].checked = false;
  h.radios[1].checked = true;
  h.el("build-resume-input").files = [{ name: "fictional-a.pdf" }];
  h.auth.session = USER_B;
  h.fire("build-run-btn");
  await settle();
  const [build] = h.callsTo("/api/career/linkedin-build");
  assert.ok(build, "B's draft is requested once");
  assert.equal(build.headers.Authorization, "Bearer " + USER_B.token);
  const names = build.body.entries.map(([k]) => k);
  assert.ok(!names.includes("resume_file"), "A's file is not in the request");
  assert.deepStrictEqual(build.body.entries.find(([k]) => k === "use_resume"), ["use_resume", "false"]);
});

test("B who chooses a resume without a file is asked for one, and nothing is sent", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.fire("tab-build");
  await settle();
  h.auth.session = USER_B;
  h.fire("tab-build");
  await settle();
  h.radios[0].checked = false;
  h.radios[1].checked = true;
  h.fire("build-run-btn");
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-build").length, 0);
  assert.ok(visible(h, "build-error"), "the page asks for a resume");
});

test("a 401 on a comparison ends the signed-in output once: the sign-in form returns and nothing is sent again", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.fire("compare-run-btn");
  await settle();
  h.callsTo("/api/career/linkedin-skill-compare")[0].settle(401, {});
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 1, "the request is not sent again");
  assert.ok(visible(h, "compare-signin-form") && !visible(h, "compare-run-btn"), "sign-in is offered");
  assert.ok(!visible(h, "compare-results"), "A's comparison is removed");
  assert.equal(h.el("compare-error").textContent, SESSION_ENDED);
});

test("the session ending at the Build click ends the signed-in output and offers sign-in", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.fire("tab-build");
  await settle();
  h.auth.session = null;
  h.fire("build-run-btn");
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-build").length, 0, "no request without a session");
  assert.ok(visible(h, "build-signin-block") && !visible(h, "build-options"));
  assert.equal(h.el("build-error").textContent, SESSION_ENDED);
});

test("a 401 on a Build draft offers sign-in and does not retry", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.fire("tab-build");
  await settle();
  h.fire("build-run-btn");
  await settle();
  h.callsTo("/api/career/linkedin-build")[0].settle(401, {});
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-build").length, 1);
  assert.ok(visible(h, "build-signin-block"));
});

test("the token is read from the session at each click, not kept on the page", async () => {
  const h = makeHarness();
  h.auth.session = { sub: USER_A.sub, token: tokenFor(USER_A.sub, "-1") };
  h.fire("tab-build");
  await settle();
  h.fire("build-run-btn");
  await settle();
  h.callsTo("/api/career/linkedin-build")[0].settle(200, h.BUILD_DATA);
  await settle();
  h.auth.session = { sub: USER_A.sub, token: tokenFor(USER_A.sub, "-2") };
  h.fire("build-run-btn");
  await settle();
  const [first, second] = h.callsTo("/api/career/linkedin-build");
  assert.equal(first.headers.Authorization, "Bearer " + tokenFor(USER_A.sub, "-1"));
  assert.equal(second.headers.Authorization, "Bearer " + tokenFor(USER_A.sub, "-2"));
});

// Codex P2 on #450: opening Build after the known account's session ended must keep the unsent Review input, so the same
// account can sign in on this page and continue. Nothing is sent until the person presses Review again.
test("the same account after a sign-out, opened from Build, keeps the unsent review and signs back in on the same page", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.auth.session = null;
  h.fire("tab-build");
  await settle();
  assert.ok(visible(h, "build-signin-block"), "the sign-in form is reachable from Build");
  assert.equal(h.el("paste-about").value, "Fictional about text", "the unsent review input is kept");
  assert.ok(!visible(h, "step-results"), "the review results are hidden");
  assert.equal(h.el("input-error").textContent, SESSION_ENDED, "the page says the session ended");
  h.el("build-email").value = "fictional-member-a@example.test";
  h.el("build-password").value = "fictional-password";
  h.auth.signInAs = USER_A;
  h.fire("build-signin-form", "submit");
  await settle();
  assert.ok(visible(h, "build-options"), "same account: the Build options are shown again");
  assert.equal(h.el("paste-about").value, "Fictional about text", "still kept after the same-account sign-in");
  assert.equal(h.callsTo("/api/career/linkedin-build").length, 0, "signing in sends no draft");
  h.fire("tab-review");
  await settle();
  h.fire("review-btn");
  await settle();
  const reviews = h.callsTo("/api/profile-review");
  assert.equal(reviews.length, 2, "one review before the session ended, one after the person presses Review again");
  assert.deepStrictEqual(reviews[1].body.entries.find(([k]) => k === "about"), ["about", "Fictional about text"]);
});

test("Compare's check after the session ended keeps the unsent review input too, on return to Review", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.auth.session = null;
  h.fire("tab-review");
  await settle();
  assert.equal(h.el("paste-about").value, "Fictional about text", "the unsent review input is kept");
  assert.ok(visible(h, "step-input"), "the review input is shown");
  assert.equal(h.el("input-error").textContent, SESSION_ENDED);
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 0, "nothing is sent");
});

test("a different account signing in from Build after the session ended: the review is cleared, not kept", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.auth.session = null;
  h.fire("tab-build");
  await settle();
  h.el("build-email").value = "fictional-member-b@example.test";
  h.el("build-password").value = "fictional-password";
  h.auth.signInAs = USER_B;
  h.fire("build-signin-form", "submit");
  await settle();
  assert.equal(h.el("paste-about").value, "", "A's review input is cleared for B");
  assert.match(h.el("input-error").textContent, /^The signed-in account changed/);
  assert.equal(h.callsTo("/api/profile-review").length, 1, "nothing from A is sent for B");
});

// Codex P2 on #450: a Build press that is checking the session, when the page is cleared, must send nothing.
test("a page clear while the Build session check is pending sends nothing, and releases the button afterwards", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.fire("tab-build");
  await settle();
  let release;
  h.auth.gate = new Promise((resolve) => { release = resolve; });
  h.fire("build-run-btn");
  h.fireWindow("pagehide", { persisted: true });
  release();
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-build").length, 0, "the reset run sends nothing");
  assert.equal(h.el("build-run-btn").disabled, false, "the button is free again");
});

// Codex P2 on #450: a page clear (here, a restore that is not from history) must not free the Build button while its request
// is still pending, so a second press cannot send a second request. The reply is then dropped.
test("a page clear while a Build request is pending does not allow a second request, and the late reply is dropped", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.fire("tab-build");
  await settle();
  h.fire("build-run-btn");
  await settle();
  h.fireWindow("pageshow", { persisted: false });
  h.fire("build-run-btn");
  await settle();
  const builds = h.callsTo("/api/career/linkedin-build");
  assert.equal(builds.length, 1, "one request while the first is pending");
  builds[0].settle(200, h.BUILD_DATA);
  await settle();
  assert.equal(h.el("build-headlines").children.length, 0, "the late reply is not shown after the clear");
  assert.equal(h.el("build-run-btn").disabled, false, "the button is free after the reply settles");
});

// Codex P2 on #450: switching from A to B at the Build click re-enables the button in the reset; the request for B still
// stays single, so a second press while it is pending sends nothing more.
test("switching A to B at the Build click sends one request for B, even when pressed again while it is pending", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.fire("tab-build");
  await settle();
  h.auth.session = USER_B;
  h.fire("build-run-btn");
  await settle();
  h.fire("build-run-btn");
  await settle();
  const builds = h.callsTo("/api/career/linkedin-build");
  assert.equal(builds.length, 1, "one request for B");
  assert.equal(builds[0].headers.Authorization, "Bearer " + USER_B.token);
});

test("a 401 on Compare ends the whole prior session: the review, its inputs and results are cleared before sign-in", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.fire("compare-run-btn");
  await settle();
  h.callsTo("/api/career/linkedin-skill-compare")[0].settle(401, {});
  await settle();
  assert.equal(h.el("paste-about").value, "", "the review input is cleared");
  assert.ok(!visible(h, "step-results"), "the review results are hidden");
  assert.match(h.el("input-error").textContent, /Sign in again, then review your profile to continue\./);
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 1, "the request is not sent again");
});

test("a page that was never signed in keeps its anonymous review, and the first sign-in can compare it", async () => {
  const h = makeHarness();
  await h.runReview();
  assert.equal(h.el("paste-about").value, "Fictional about text", "the anonymous review stays");
  h.fire("compare-run-btn");
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 0, "nothing is sent without a session");
  h.auth.signInAs = USER_A;
  h.el("compare-password").value = "fictional-password";
  h.fire("compare-signin-form", "submit");
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 1, "the first sign-in sends the kept review once");
});

test("signed out, then a different account: the review is cleared, because it changed hands", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.auth.session = null;
  h.fire("tab-build");
  await settle();
  h.auth.session = USER_B;
  h.fire("tab-review");
  await settle();
  assert.ok(visible(h, "step-input") && !visible(h, "step-results"));
  h.fire("compare-run-btn");
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 0);
});

test("an addition that is started by A and finishes after the switch to B changes nothing", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.fire("compare-run-btn");
  await settle();
  h.callsTo("/api/career/linkedin-skill-compare")[0].settle(200, h.COMPARE_DATA);
  await settle();
  h.fire("compare-add-btn");
  await settle();
  const add = h.callsTo("/api/career/skills")[0];
  assert.ok(add, "A's addition was sent");
  h.auth.session = USER_B;
  h.fire("tab-build");
  await settle();
  add.settle(200, {});
  await settle();
  assert.equal(h.el("compare-add-msg").textContent, "", "no 'added' message for A's skill");
  assert.ok(!visible(h, "compare-add-msg"));
});

test("an addition from a page whose comparison belongs to another account is refused, and sends nothing", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.fire("compare-run-btn");
  await settle();
  h.callsTo("/api/career/linkedin-skill-compare")[0].settle(200, h.COMPARE_DATA);
  await settle();
  h.auth.session = USER_B;
  h.fire("compare-add-btn");
  await settle();
  assert.equal(h.callsTo("/api/career/skills").length, 0, "nothing is added to B's profile from A's comparison");
  assert.ok(!visible(h, "compare-results"));
  assert.ok(h.el("input-error").textContent.startsWith(ACCOUNT_CHANGED_PREFIX));
});

test("restoring the page from history clears the review, its inputs and the signed-in output, and checks the session again", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.el("paste-about").value = "Fictional about text";
  h.fire("compare-run-btn");
  await settle();
  h.callsTo("/api/career/linkedin-skill-compare")[0].settle(200, h.COMPARE_DATA);
  await settle();
  assert.ok(visible(h, "compare-results"));
  h.auth.session = null;
  h.fireWindow("pageshow", { persisted: true });
  await settle();
  assert.ok(!visible(h, "step-results"), "the review is removed on return");
  assert.equal(h.el("paste-about").value, "", "typed review text is gone");
  assert.ok(visible(h, "step-input"), "the review starts again from the input step");
  assert.ok(!visible(h, "compare-results"), "the comparison is removed on return");
  assert.ok(visible(h, "compare-signin-form"), "sign-in is offered");
  assert.equal(h.calls.length, 2, "restoring sends nothing: only the review and the comparison made earlier");
});

test("a review reply that arrives after the page was restored from history is dropped", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.el("paste-about").value = "Fictional about text";
  h.el("review-btn").disabled = false;
  const pending = h.fire("review-btn");
  await tick();
  const call = h.callsTo("/api/profile-review").at(-1);
  h.fireWindow("pageshow", { persisted: true });
  await settle();
  call.settle(200, { insufficient_information: true, insufficient_information_message: "Fictional message." });
  await pending;
  await settle();
  assert.ok(!visible(h, "step-results"), "the late reply does not show a review");
  assert.ok(!visible(h, "step-loading"));
  assert.equal(h.el("paste-about").value, "", "nothing typed before the restore comes back");
});

test("a page shown from history without the browser's cache clears any text the browser filled back into the form", async () => {
  const h = makeHarness();
  h.el("paste-about").value = "Fictional about text put back by the browser";
  h.fireWindow("pageshow", { persisted: false });
  await settle();
  assert.equal(h.el("paste-about").value, "", "the restored text is cleared");
  assert.ok(visible(h, "step-input"));
});

test("after a restore, switching tabs does not bring back the cleared review or the comparison", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.auth.session = null;
  h.fireWindow("pageshow", { persisted: true });
  await settle();
  h.fire("tab-build");
  await settle();
  h.fire("tab-review");
  await settle();
  assert.ok(!visible(h, "step-results"), "switching tabs does not re-show the old review");
  h.fire("compare-run-btn");
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 0, "there is no review left to compare");
});

test("leaving the page for history forgets the review in memory, so nothing can be compared from it", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.fireWindow("pagehide", { persisted: true });
  await settle();
  h.auth.session = USER_A;
  h.fireWindow("pageshow", { persisted: true });
  await settle();
  h.fire("compare-run-btn");
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 0, "the review was cleared when the page was left");
});

// Codex P2 on #446 (frozen head b910169): a signed-in page whose session has ended must not send the review, because the reply
// would be discarded as soon as it arrived. Fixed in frontend/spotlight.js (reviewBtn handler and stopReviewForEndedSession).
test("Review after the known account's session ended sends nothing, keeps the typed text, and asks for sign-in", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.fire("start-over-btn");
  await settle();
  h.el("paste-about").value = "Fictional about text, typed again";
  h.auth.session = null;
  h.fire("review-btn");
  await settle();
  assert.equal(h.callsTo("/api/profile-review").length, 1, "only the review sent while the session was valid is in the record");
  assert.equal(h.el("paste-about").value, "Fictional about text, typed again", "the typed text is kept");
  assert.equal(h.el("input-error").textContent, SESSION_ENDED, "the page says the session ended");
  assert.equal(h.el("review-btn").disabled, false, "Review is available again once the person signs in");
  assert.ok(visible(h, "build-signin-block") && !visible(h, "build-options"), "the sign-in form is offered");
  assert.ok(visible(h, "step-input"), "the review input stays on screen");
});

test("Review after the session ended, then signed in again as the same account, sends the review once with the typed text", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.fire("start-over-btn");
  await settle();
  h.el("paste-about").value = "Fictional about text, typed again";
  h.auth.session = null;
  h.fire("review-btn");
  await settle();
  h.auth.session = USER_A;
  h.fire("review-btn");
  await settle();
  const reviews = h.callsTo("/api/profile-review");
  assert.equal(reviews.length, 2, "one review before the session ended, one after sign-in");
  const sent = reviews[1].body.entries.find(([k]) => k === "about");
  assert.deepStrictEqual(sent, ["about", "Fictional about text, typed again"]);
});

test("a page that was never signed in still sends its anonymous review", async () => {
  const h = makeHarness();
  h.auth.session = null;
  await h.runReview();
  assert.equal(h.callsTo("/api/profile-review").length, 1);
});

// Codex P2 on #446: a second press of Build while the session check is pending must not start a second draft. The button is
// disabled before the first await; a validation or sign-in failure enables it again.
test("two presses of Build while the session check is pending send exactly one draft request", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.fire("tab-build");
  await settle();
  let release;
  h.auth.gate = new Promise((resolve) => { release = resolve; });
  h.fire("build-run-btn");
  h.fire("build-run-btn");
  release();
  await settle();
  const builds = h.callsTo("/api/career/linkedin-build");
  assert.equal(builds.length, 1, "one request");
  builds[0].settle(200, h.BUILD_DATA);
  await settle();
  assert.equal(h.el("build-run-btn").disabled, false, "the button is enabled again after the draft arrives");
  assert.equal(h.el("build-headlines").children.length > 0, true, "the single draft is shown");
});

test("Build stays enabled after a validation error, so a corrected press can run", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.fire("tab-build");
  await settle();
  h.radios[0].checked = false;
  h.radios[1].checked = true; // resume chosen, but no file
  h.fire("build-run-btn");
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-build").length, 0, "nothing is sent without a file");
  assert.equal(h.el("build-run-btn").disabled, false, "the button is enabled again");
  assert.equal(h.el("build-loading").hidden, true, "no loading state is left showing");
  assert.ok(signInMessage(h).length > 0, "the person is told what to do");
});

test("Build ends with the sign-in form and an enabled button when the session has ended before the press", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.fire("tab-build");
  await settle();
  h.auth.session = null;
  h.fire("build-run-btn");
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-build").length, 0, "no request without a session");
  assert.equal(h.el("build-run-btn").disabled, false, "the button is enabled again");
});

// --- Stage 1 merge: the keyed skill saves (#580, #582, #583) inside the live session checks --------------------------

async function comparedAs(h, user) {
  h.auth.session = user;
  await h.runReview();
  h.fire("compare-run-btn");
  await settle();
  h.callsTo("/api/career/linkedin-skill-compare").at(-1).settle(200, h.COMPARE_DATA);
  await settle();
}
const lookups = (h) => h.calls.filter((c) => c.url.startsWith("/api/career/operations/"));
const skillPosts = (h) => h.callsTo("/api/career/skills");
async function pressAdd(h) {
  h.fire("compare-add-btn");
  await settle();
}
async function loseTheAnswer(h) {
  await pressAdd(h);
  skillPosts(h).at(-1).fail(new Error("no answer"));
  await settle();
}

test("a skill add carries a save key, and a save with no answer keeps its key for the next press", async () => {
  const h = makeHarness();
  await comparedAs(h, USER_A);
  await loseTheAnswer(h);
  assert.equal(h.el("compare-add-msg").textContent, "Couldn’t add those skills. Please try again.");
  await pressAdd(h);
  const [first, second] = skillPosts(h);
  assert.equal(first.headers.Authorization, "Bearer " + USER_A.token);
  assert.ok(first.headers["Idempotency-Key"], "the save is keyed");
  assert.equal(second.headers["Idempotency-Key"], first.headers["Idempotency-Key"], "the same save is not given a second key");
  second.settle(201, {});
  await settle();
  assert.equal(h.el("compare-add-msg").textContent, "1 skill added to your Career Profile. Nothing left to add.");
});

test("after a reload, an unconfirmed save is looked up before the list is built, and is not sent a second time", async () => {
  const store = new Map(); // the tab's storage, which a reload keeps
  const before = makeHarness({ store });
  await comparedAs(before, USER_A);
  await loseTheAnswer(before);
  const key = skillPosts(before)[0].headers["Idempotency-Key"];

  const after = makeHarness({ store });
  after.auth.session = USER_A;
  await after.runReview();
  after.fire("compare-run-btn");
  await settle();
  assert.equal(after.callsTo("/api/career/linkedin-skill-compare").length, 0, "the list waits for the lookup");
  assert.deepStrictEqual(lookups(after).map((c) => [c.url, c.method, c.headers.Authorization]),
    [["/api/career/operations/" + key, "GET", "Bearer " + USER_A.token]]);
  lookups(after)[0].settle(404, {});
  await settle();
  after.callsTo("/api/career/linkedin-skill-compare")[0].settle(200, after.COMPARE_DATA);
  await settle();
  assert.match(after.el("compare-add-msg").textContent, /has not been confirmed yet/);
  await pressAdd(after);
  assert.equal(skillPosts(after).length, 0, "nothing is sent while the earlier save is unconfirmed");
});

test("one account's unconfirmed save is neither looked up nor reused under another account", async () => {
  const h = makeHarness();
  await comparedAs(h, USER_A);
  await loseTheAnswer(h);
  h.auth.session = USER_B;
  h.fire("tab-build"); // the page notices the account change and clears A's review and list
  await settle();
  h.fire("tab-review");
  await settle();
  await comparedAs(h, USER_B);
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 2, "B has a list of their own");
  assert.equal(lookups(h).length, 0, "B does not ask about A's save");
  await pressAdd(h);
  const [fromA, fromB] = skillPosts(h);
  assert.equal(fromB.headers.Authorization, "Bearer " + USER_B.token);
  assert.notEqual(fromB.headers["Idempotency-Key"], fromA.headers["Idempotency-Key"]);
});

test("no skill is sent when the account cannot be read from the session, so no save record can be kept", async () => {
  const h = makeHarness();
  await comparedAs(h, { sub: "fictional-member-c", token: "not-a-readable-token" });
  await pressAdd(h);
  assert.equal(skillPosts(h).length, 0);
  assert.equal(h.el("compare-add-msg").textContent, "Couldn’t add those skills. Please sign in again.");
});
