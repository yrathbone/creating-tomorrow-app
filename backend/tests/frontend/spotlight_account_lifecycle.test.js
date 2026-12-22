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

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const source = fs.readFileSync(path.join(FRONTEND, "spotlight.js"), "utf8");

const USER_A = { sub: "fictional-member-a", token: "token-a" };
const USER_B = { sub: "fictional-member-b", token: "token-b" };
const SIGNED_OUT_CODE = "NotAuthorizedException";
const SESSION_ENDED = "Your session has ended. Please sign in again.";
const ACCOUNT_CHANGED_PREFIX = "The signed-in account changed";

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function settle() {
  for (let i = 0; i < 6; i++) await tick();
}

function makeHarness() {
  const byId = new Map();
  const windowListeners = {};
  const calls = [];
  const focusLog = []; // the id of each element that was given keyboard focus, in order (F1: focus after a Review press)
  const textWrites = []; // [id, text] for each text write to a named element (F1: the same message is not announced twice)
  const auth = { session: null, signInAs: null, signInCalls: 0, delaySignIn: false, signInFails: false, pendingSignIns: [] };

  function makeEl(id, tag) {
    const el = {
      id: id || "", tagName: (tag || "div").toUpperCase(), parent: null, children: [], listeners: {},
      // An element starts hidden when spotlight.html gives it the hidden attribute, as a browser would show it.
      hidden: Boolean(id) && new RegExp(`<[^>]*\\bid="${id}"[^>]*\\bhidden\\b`).test(SPOTLIGHT_HTML),
      disabled: false, checked: false, type: "", name: "", dataset: {}, files: [], className: "",
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
      appendChild(child) { child.parent = this; this.children.push(child); return child; },
      append(...nodes) { nodes.forEach((n) => this.appendChild(n)); },
      remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); },
      closest(sel) { let n = this; while (n) { if (n.tagName === sel.toUpperCase()) return n; n = n.parent; } return null; },
      contains(node) { for (let n = node; n; n = n.parent) if (n === this) return true; return false; },
      querySelector() { return null; },
      setAttribute() {}, focus() { focusLog.push(this.id); }, scrollIntoView() {}, select() {},
    };
    let value = "";
    Object.defineProperty(el, "value", {
      get() { return value; },
      set(v) { value = String(v); if (value === "") el.files = []; }, // like a real file input, clearing the value clears the files
    });
    let text = "";
    Object.defineProperty(el, "textContent", {
      get() { return text; },
      set(v) { text = String(v); if (id) textWrites.push([id, text]); if (text === "") el.children = []; },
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
      if (auth.signInFails) return Promise.reject(Object.assign(new Error("Incorrect email or password."), { code: "NotAuthorizedException" }));
      const who = auth.signInAs; // the account this sign-in is for, fixed when it starts
      if (!auth.delaySignIn) {
        auth.session = who;
        return Promise.resolve({ newPasswordRequired: false });
      }
      // Delayed auth: the test completes this sign-in later (a slow Cognito round trip), with the account it started with.
      return new Promise((resolve) => {
        auth.pendingSignIns.push({ who, complete() { auth.session = who; resolve({ newPasswordRequired: false }); } });
      });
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
  };
  vm.createContext(context);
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

  return { el, fire, fireWindow, calls, callsTo, auth, radios, runReview, COMPARE_DATA, BUILD_DATA, windowListeners, focusLog, textWrites, document };
}

// Helpers that read the page the way a person would see it.
const visible = (h, id) => h.el(id).hidden === false;
const signInMessage = (h) => h.el("compare-error").textContent || h.el("build-error").textContent || h.el("input-error").textContent;

// The page's own nesting, read from frontend/spotlight.html (this harness builds no DOM tree). ANCESTORS maps each element id
// to the ids of the elements that contain it. A person sees an element only when it and every container are not hidden, so
// `shownToPerson` checks the containers as well as the element itself. This is what the Codex P2 on #455 showed was missing.
const SPOTLIGHT_HTML = fs.readFileSync(path.join(FRONTEND, "spotlight.html"), "utf8");
const ANCESTORS = (() => {
  const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
  const markup = SPOTLIGHT_HTML.replace(/<!--[\s\S]*?-->/g, "").replace(/<script[\s\S]*?<\/script>/gi, "");
  const map = new Map();
  const stack = [];
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b([^>]*?)(\/?)>/g;
  let m;
  while ((m = tagRe.exec(markup))) {
    const [, closing, rawName, attrs, selfClosing] = m;
    const tag = rawName.toLowerCase();
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) { stack.length = i; break; }
      }
      continue;
    }
    const idMatch = /\bid="([^"]+)"/.exec(attrs);
    if (idMatch) map.set(idMatch[1], stack.map((s) => s.id).filter(Boolean));
    if (!VOID.has(tag) && !selfClosing) stack.push({ tag, id: idMatch ? idMatch[1] : null });
  }
  return map;
})();
const shownToPerson = (h, id) =>
  visible(h, id) && (ANCESTORS.get(id) || []).every((container) => h.el(container).hidden === false);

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
  assert.equal(call.headers.Authorization, "Bearer token-a");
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
  assert.equal(build.headers.Authorization, "Bearer token-b");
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
  h.auth.session = { sub: USER_A.sub, token: "token-a-1" };
  h.fire("tab-build");
  await settle();
  h.fire("build-run-btn");
  await settle();
  h.callsTo("/api/career/linkedin-build")[0].settle(200, h.BUILD_DATA);
  await settle();
  h.auth.session = { sub: USER_A.sub, token: "token-a-2" };
  h.fire("build-run-btn");
  await settle();
  const [first, second] = h.callsTo("/api/career/linkedin-build");
  assert.equal(first.headers.Authorization, "Bearer token-a-1");
  assert.equal(second.headers.Authorization, "Bearer token-a-2");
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
  assert.equal(builds[0].headers.Authorization, "Bearer token-b");
});

// #458 F3 (changed): a 401 on Compare on a page with the same account's review keeps that review, as a Compare press that finds the
// session ended does. The sign-in form is offered beside Compare, in place. A different account still clears it (see the F3 tests).
test("a 401 on Compare keeps the same account's review and offers sign-in beside Compare: the request is not sent again", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  showReviewSections(h);
  h.fire("compare-run-btn");
  await settle();
  h.callsTo("/api/career/linkedin-skill-compare")[0].settle(401, {});
  await settle();
  assert.equal(h.el("paste-about").value, "Fictional about text", "the review input is kept for the same account");
  assert.ok(shownToPerson(h, "step-results"), "the review results stay on screen");
  assert.ok(shownToPerson(h, "compare-signin-form") && !shownToPerson(h, "compare-run-btn"), "sign-in is offered beside Compare");
  assert.equal(h.el("compare-error").textContent, SESSION_ENDED);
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

// Each test below is run against the page's markup. A sign-in form placed inside the hidden results cannot be reached.
// keyboard: true when the Review press comes from the keyboard (the button shows a focus ring, :focus-visible); false for a tap.
async function expireOnReview(h, { keyboard = false } = {}) {
  h.auth.session = USER_A;
  await h.runReview();
  h.fire("start-over-btn");
  await settle();
  h.el("paste-about").value = "Fictional about text, typed again";
  h.auth.session = null;
  h.el("review-btn").matches = (sel) => keyboard && sel === ":focus-visible";
  h.fire("review-btn");
  await settle();
}

// F1 (#487, correcting #458): the Review tab's messages are announced, and a Review press that shows the sign-in form moves
// focus to its email field, because the Review button that held focus is disabled while the press is handled.
test("F1: the Review tab's session-ended message and sign-in error are alerts, as the Discover sign-in error is", () => {
  assert.match(SPOTLIGHT_HTML, /<div id="input-error" class="error" role="alert" hidden><\/div>/);
  assert.match(SPOTLIGHT_HTML, /<div id="review-signin-error" class="error" role="alert" hidden><\/div>/);
});

test("F1: a keyboard Review press that finds the session ended moves focus to the sign-in email once the form is shown", async () => {
  const h = makeHarness();
  await expireOnReview(h, { keyboard: true });
  assert.ok(shownToPerson(h, "review-signin-form"), "the sign-in form is shown");
  assert.equal(h.focusLog.at(-1), "review-signin-email", "keyboard focus is on the sign-in email");
});

test("F1: a tap on Review that finds the session ended does not move focus, so a phone does not open its keyboard", async () => {
  const h = makeHarness();
  await expireOnReview(h, { keyboard: false });
  assert.ok(shownToPerson(h, "review-signin-form"), "the sign-in form is still shown for the tap");
  assert.ok(!h.focusLog.includes("review-signin-email"), "no focus move for a tap");
});

test("F1: a repeated keyboard Review press while the sign-in form is already shown does not move focus again", async () => {
  const h = makeHarness();
  await expireOnReview(h, { keyboard: true });
  h.focusLog.length = 0;
  h.el("review-signin-password").focus(); // the person has moved on to the password field
  h.fire("review-btn");
  await settle();
  assert.deepEqual(h.focusLog, ["review-signin-password"], "focus stays where the person put it");
  assert.ok(shownToPerson(h, "review-signin-form"), "the form is still shown");
});

test("F1: a session that ends while the Build tab is checked shows the sign-in form without moving focus", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview(); // A is the known account; the anonymous review is kept
  h.auth.session = null;
  h.focusLog.length = 0;
  h.fire("tab-build");
  await settle();
  assert.equal(h.el("review-signin-form").hidden, false, "the sign-in form is shown for the Review tab");
  assert.ok(!h.focusLog.includes("review-signin-email"), "no focus move from the Build tab check");
});

test("F1: the same session-ended message is not written to the alert again while it is already shown", async () => {
  const h = makeHarness();
  await expireOnReview(h);
  const writesOf = () => h.textWrites.filter(([id, text]) => id === "input-error" && text === SESSION_ENDED).length;
  const before = writesOf();
  assert.equal(before, 1, "the message is written once when the Review press finds the session ended");
  h.fire("tab-build"); // the Build check reaches the same session-ended state while the message is still on screen
  await settle();
  assert.equal(writesOf(), before, "the identical message is not written again, so it is not announced twice");
  assert.equal(h.el("input-error").textContent, SESSION_ENDED);
});

test("Review after the known account's session ended: a sign-in form is shown on the Review tab, and the old results stay hidden", async () => {
  const h = makeHarness();
  await expireOnReview(h);
  assert.ok(ANCESTORS.has("review-signin-form"), "the Review tab has its own sign-in form in the page markup");
  assert.ok(shownToPerson(h, "review-signin-form"), "the form is visible with no hidden container");
  assert.ok(!shownToPerson(h, "step-results"), "the old results are not shown");
  assert.ok(!shownToPerson(h, "compare-signin-form"), "the Compare form stays inside the hidden results and is not offered");
  assert.equal(h.callsTo("/api/profile-review").length, 1, "nothing is sent by the expiry");
});

test("the Review sign-in for the same account sends nothing, keeps the typed text, and Review sends the review once", async () => {
  const h = makeHarness();
  await expireOnReview(h);
  h.auth.signInAs = USER_A;
  h.el("review-signin-email").value = "fictional-member-a@example.test";
  h.el("review-signin-password").value = "fictional-password";
  h.fire("review-signin-form", "submit");
  await settle();
  assert.equal(h.auth.signInCalls, 1, "one sign-in");
  assert.equal(h.callsTo("/api/profile-review").length, 1, "the sign-in sends no review");
  assert.equal(h.el("review-signin-password").value, "", "the password is cleared from the field");
  assert.equal(h.el("paste-about").value, "Fictional about text, typed again", "the typed text is kept");
  assert.ok(!shownToPerson(h, "review-signin-form"), "the form is hidden after sign-in");
  assert.ok(shownToPerson(h, "review-signin-done"), "the page says to press Review again");
  assert.equal(h.el("review-btn").disabled, false, "Review is available again");
  h.fire("review-btn");
  await settle();
  const reviews = h.callsTo("/api/profile-review");
  assert.equal(reviews.length, 2, "one review before the expiry, one after sign-in");
  assert.deepStrictEqual(reviews[1].body.entries.find(([k]) => k === "about"), ["about", "Fictional about text, typed again"]);
});

test("the Review sign-in for a different account clears A's review and typed text, and sends nothing for B", async () => {
  const h = makeHarness();
  await expireOnReview(h);
  h.auth.signInAs = USER_B;
  h.el("review-signin-email").value = "fictional-member-b@example.test";
  h.el("review-signin-password").value = "fictional-password";
  h.fire("review-signin-form", "submit");
  await settle();
  assert.equal(h.callsTo("/api/profile-review").length, 1, "nothing is sent for B");
  assert.equal(h.el("paste-about").value, "", "A's typed text is cleared");
  assert.ok(!shownToPerson(h, "review-signin-form"), "the form is hidden after the account changed");
  assert.ok(h.el("input-error").textContent.startsWith(ACCOUNT_CHANGED_PREFIX), "the account-change message is shown");
  assert.equal(h.el("review-signin-btn").disabled, false, "the sign-in button is not left disabled");
  // The next expiry, for B, offers the form again with its button enabled.
  h.el("paste-about").value = "Fictional about text for B";
  h.auth.session = null;
  h.fire("review-btn");
  await settle();
  assert.ok(shownToPerson(h, "review-signin-form"), "the form is offered again after the next expiry");
  assert.equal(h.el("review-signin-btn").disabled, false, "and its button is enabled");
});

// Assignment #460 (workstream A, P2): the sign-in email typed on the Review tab is former identity data. A different
// account, or an explicit reset, must clear it with the rest of the page; it must not survive into the next account's page.
test("the Review sign-in email is cleared with the page when a different account signs in, and nothing is sent for B", async () => {
  const h = makeHarness();
  await expireOnReview(h);
  h.auth.signInAs = USER_B;
  h.el("review-signin-email").value = "fictional-member-a@example.test";
  h.el("review-signin-password").value = "fictional-password";
  h.fire("review-signin-form", "submit");
  await settle();
  assert.equal(h.callsTo("/api/profile-review").length, 1, "nothing is sent for B");
  assert.equal(h.el("review-signin-email").value, "", "A's sign-in email is not kept on the page after the account changed");
  assert.equal(h.el("paste-about").value, "", "A's typed text is cleared");
});

// Codex P2 on #458 (discussion_r4991231601), assignment #462: a Review sign-in that is still pending keeps its lock across
// Review presses, tab changes and form resets. A second submit cannot start, and a late completion cannot unlock a newer
// attempt or clear text typed after the reset. Every account here is fictional, and each sign-in is completed by the test.
async function startDelayedReviewSignIn(h, who, password = "fictional-password") {
  h.auth.delaySignIn = true;
  h.auth.signInAs = who;
  h.el("review-signin-email").value = who.sub.replace("fictional-member-", "fictional-member-") + "@example.test";
  h.el("review-signin-password").value = password;
  h.fire("review-signin-form", "submit");
  await settle();
  assert.equal(h.auth.pendingSignIns.length, 1, "one sign-in is pending");
  assert.equal(h.el("review-signin-btn").disabled, true, "the sign-in button is locked while it is pending");
}

test("#462: pressing Review while a Review sign-in is pending keeps the sign-in locked, and a second submit cannot start", async () => {
  const h = makeHarness();
  await expireOnReview(h);
  await startDelayedReviewSignIn(h, USER_A);
  h.fire("review-btn");
  await settle();
  assert.equal(h.el("review-signin-btn").disabled, true, "the reset does not unlock the pending sign-in");
  assert.ok(shownToPerson(h, "review-signin-form"), "the form is still offered so the sign-in can be finished");
  h.fire("review-signin-form", "submit");
  await settle();
  assert.equal(h.auth.signInCalls, 1, "no concurrent second sign-in starts while one is pending");
  assert.equal(h.callsTo("/api/profile-review").length, 1, "nothing is sent by the reset or the blocked submit");
});

test("#462: a pending same-account sign-in finishes after a tab change and a Review press, keeps the typed text, and sends nothing", async () => {
  const h = makeHarness();
  await expireOnReview(h);
  await startDelayedReviewSignIn(h, USER_A);
  h.fire("tab-build", "click");
  await settle();
  h.fire("tab-review", "click");
  await settle();
  h.fire("review-btn");
  await settle();
  assert.equal(h.el("review-signin-btn").disabled, true, "still locked while the sign-in is pending");
  h.auth.pendingSignIns[0].complete();
  await settle();
  assert.equal(h.el("review-signin-btn").disabled, false, "unlocked once the pending sign-in has completed");
  assert.ok(shownToPerson(h, "review-signin-done"), "the page says to press Review again");
  assert.ok(!shownToPerson(h, "review-signin-form"), "the form is hidden after the sign-in");
  assert.equal(h.callsTo("/api/profile-review").length, 1, "the sign-in sends no review (no auto-submit)");
  assert.equal(h.el("paste-about").value, "Fictional about text, typed again", "the typed text is kept");
});

test("#462: a late completion does not clear a password typed after the reset", async () => {
  const h = makeHarness();
  await expireOnReview(h);
  await startDelayedReviewSignIn(h, USER_A);
  h.fire("review-btn");
  await settle();
  h.el("review-signin-password").value = "typed-after-the-reset";
  h.auth.pendingSignIns[0].complete();
  await settle();
  assert.equal(h.el("review-signin-password").value, "typed-after-the-reset", "text typed after the reset is not cleared by the older completion");
  assert.equal(h.callsTo("/api/profile-review").length, 1, "nothing is sent");
});

test("#462: a pending sign-in for a different account clears A's review on completion, and sends nothing for B", async () => {
  const h = makeHarness();
  await expireOnReview(h);
  await startDelayedReviewSignIn(h, USER_B);
  h.fire("review-btn");
  await settle();
  h.auth.pendingSignIns[0].complete();
  await settle();
  assert.equal(h.callsTo("/api/profile-review").length, 1, "nothing is sent for B");
  assert.equal(h.el("paste-about").value, "", "A's typed text is cleared");
  assert.equal(h.el("review-signin-email").value, "", "the sign-in email for the earlier account is cleared");
  assert.ok(h.el("input-error").textContent.startsWith(ACCOUNT_CHANGED_PREFIX), "the account-change message is shown");
  assert.equal(h.el("review-signin-btn").disabled, false, "the sign-in button is unlocked after the attempt settles");
});

// --- #458 F2 to F4 (synthetic, fake DOM; no real sign-in, no AI, no member data) -----------------------------------------------------

// F2: a keyboard sign-in hides its own button, so focus must go to the next action when it succeeds. A tap moves nothing.
test("F2: a keyboard sign-in on the Review tab moves focus to Review my profile once it succeeds, and the success is announced", async () => {
  const h = makeHarness();
  await expireOnReview(h, { keyboard: true });
  h.auth.signInAs = USER_A;
  h.el("review-signin-password").value = "fictional-password";
  h.focusLog.length = 0;
  h.fire("review-signin-form", "keydown");
  h.fire("review-signin-form", "submit");
  await settle();
  assert.ok(shownToPerson(h, "review-signin-done"), "the success message is shown (its wording is in the page markup)");
  assert.deepStrictEqual(h.focusLog, ["review-btn"], "focus moves once, to the next action");
});

test("F2: a keyboard sign-in that succeeds after focus moved elsewhere leaves that focus alone", async () => {
  const h = makeHarness();
  await expireOnReview(h, { keyboard: true });
  h.auth.signInAs = USER_A;
  h.el("review-signin-password").value = "fictional-password";
  h.focusLog.length = 0;
  h.fire("review-signin-form", "keydown");
  h.fire("review-signin-form", "submit");
  h.auth.delaySignIn = false;
  h.document.activeElement = h.el("paste-about"); // the person tabbed to the review text while the sign-in was pending
  await settle();
  assert.ok(shownToPerson(h, "review-signin-done"), "the success message is shown");
  assert.deepStrictEqual(h.focusLog, [], "focus that the person moved is not taken");
});

test("F2: a tap on the sign-in button moves no focus when it succeeds", async () => {
  const h = makeHarness();
  await expireOnReview(h, { keyboard: false });
  h.auth.signInAs = USER_A;
  h.el("review-signin-password").value = "fictional-password";
  h.focusLog.length = 0;
  h.fire("review-signin-form", "pointerdown");
  h.fire("review-signin-form", "submit");
  await settle();
  assert.ok(shownToPerson(h, "review-signin-done"), "the success message is shown");
  assert.deepStrictEqual(h.focusLog, [], "a tap moves no focus, so a phone does not change its focus");
});

test("F2: a key press followed by a tap is a tap: the later sign-in moves no focus", async () => {
  const h = makeHarness();
  await expireOnReview(h, { keyboard: true });
  h.auth.signInAs = USER_A;
  h.el("review-signin-password").value = "fictional-password";
  h.focusLog.length = 0;
  h.fire("review-signin-form", "keydown");
  h.fire("review-signin-form", "pointerdown");
  h.fire("review-signin-form", "submit");
  await settle();
  assert.deepStrictEqual(h.focusLog, [], "the tap after the key press decides it");
});

test("F2: when Review cannot be pressed yet, a keyboard sign-in moves focus to the success message", async () => {
  const h = makeHarness();
  await expireOnReview(h, { keyboard: true });
  h.auth.signInAs = USER_A;
  h.el("paste-about").value = ""; // no content: Review is disabled once the form is hidden
  h.el("review-signin-password").value = "fictional-password";
  h.focusLog.length = 0;
  h.fire("review-signin-form", "keydown");
  h.fire("review-signin-form", "submit");
  await settle();
  assert.equal(h.el("review-btn").disabled, true, "Review cannot be pressed without content");
  assert.deepStrictEqual(h.focusLog, ["review-signin-done"], "focus goes to the message, not the page body");
});

test("F2: a keyboard sign-in that fails moves no focus and keeps the password for a retry", async () => {
  const h = makeHarness();
  await expireOnReview(h, { keyboard: true });
  h.auth.signInAs = USER_A;
  h.auth.signInFails = true;
  h.el("review-signin-password").value = "fictional-wrong";
  h.focusLog.length = 0;
  h.fire("review-signin-form", "keydown");
  h.fire("review-signin-form", "submit");
  await settle();
  assert.match(h.el("review-signin-error").textContent, /Incorrect email or password/);
  assert.equal(h.el("review-signin-password").value, "fictional-wrong", "the typed password is kept for a retry");
  assert.deepStrictEqual(h.focusLog, [], "no focus move on a failed attempt");
});

// F4: a repeated Review press while its sign-in form is open must not clear the password typed into it.
test("F4: repeated keyboard Review presses while the sign-in form is open keep the typed password and send nothing", async () => {
  const h = makeHarness();
  await expireOnReview(h, { keyboard: true });
  h.el("review-signin-password").value = "fictional-password";
  h.fire("review-btn");
  await settle();
  h.fire("review-btn");
  await settle();
  assert.equal(h.el("review-signin-password").value, "fictional-password", "the typed password is kept");
  assert.ok(shownToPerson(h, "review-signin-form"), "the form is still shown");
  assert.equal(h.callsTo("/api/profile-review").length, 1, "only the review sent while the session was valid");
});

test("F4: repeated taps on Review while the sign-in form is open keep the typed password", async () => {
  const h = makeHarness();
  await expireOnReview(h, { keyboard: false });
  h.el("review-signin-password").value = "fictional-password";
  h.fire("review-btn");
  await settle();
  h.fire("review-btn");
  await settle();
  assert.equal(h.el("review-signin-password").value, "fictional-password", "the typed password is kept across taps");
});

test("F4: a Review press while a Review sign-in is pending keeps the password typed for it, and the lock", async () => {
  const h = makeHarness();
  await expireOnReview(h);
  h.auth.signInAs = USER_A;
  h.auth.delaySignIn = true;
  h.el("review-signin-password").value = "fictional-password";
  h.fire("review-signin-form", "submit");
  await settle();
  h.fire("review-btn");
  await settle();
  assert.equal(h.el("review-signin-password").value, "fictional-password", "the password for the pending sign-in is kept");
  assert.equal(h.el("review-signin-btn").disabled, true, "the sign-in stays locked");
  assert.equal(h.auth.signInCalls, 1, "the Review press started no second sign-in");
  h.auth.pendingSignIns[0].complete();
  await settle();
  assert.equal(h.el("review-signin-password").value, "", "the submitted password is cleared on success");
  assert.equal(h.callsTo("/api/profile-review").length, 1, "nothing is sent by the sign-in or the press");
});

test("F4: going to Build and back to Review keeps the typed password while the same session is still ended", async () => {
  const h = makeHarness();
  await expireOnReview(h);
  h.el("review-signin-password").value = "fictional-password";
  h.fire("tab-build");
  await settle();
  h.fire("tab-review");
  await settle();
  assert.equal(h.el("review-signin-password").value, "fictional-password", "the same form and session keep the password");
  assert.ok(shownToPerson(h, "review-signin-form"), "the sign-in form is back");
});

test("F4: a page restored from history clears the typed Review sign-in password", async () => {
  const h = makeHarness();
  await expireOnReview(h);
  h.el("review-signin-password").value = "fictional-password";
  for (const fn of h.windowListeners.pageshow || []) fn({ persisted: true });
  await settle();
  assert.equal(h.el("review-signin-password").value, "", "the restored page keeps no password");
  assert.ok(shownToPerson(h, "review-signin-form"), "the session is still ended, so the sign-in form is offered again, empty");
});

test("F4: a different account signing in from Build clears the typed Review sign-in password and the review", async () => {
  const h = makeHarness();
  await expireOnReview(h);
  h.el("review-signin-password").value = "fictional-password-a";
  h.fire("tab-build");
  await settle();
  h.auth.signInAs = USER_B;
  h.el("build-email").value = "fictional-member-b";
  h.el("build-password").value = "fictional-password-b";
  h.fire("build-signin-form", "submit");
  await settle();
  assert.equal(h.el("review-signin-password").value, "", "A's typed password is cleared");
  assert.equal(h.el("paste-about").value, "", "A's review text is cleared");
  assert.equal(h.callsTo("/api/profile-review").length, 1, "nothing is sent for B");
});

// The Compare block sits in the review sections, which a review with results shows. The harness answers with "insufficient
// information" (no sections), so these tests show the sections as a review with results would.
function showReviewSections(h) {
  h.el("results-sections").hidden = false;
}

// F3: a Compare press that finds the session ended, on a page whose review belongs to the same account signed in before.
async function comparePressWithSessionEnded(h, { keyboard = false } = {}) {
  h.auth.session = USER_A;
  await h.runReview();
  showReviewSections(h);
  h.el("compare-run-btn").matches = (sel) => keyboard && sel === ":focus-visible";
  h.auth.session = null;
  h.fire("compare-run-btn");
  await settle();
}

test("F3: a Compare press that finds the session ended keeps the review and offers sign-in beside Compare, in place", async () => {
  const h = makeHarness();
  await comparePressWithSessionEnded(h);
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 0, "nothing is sent");
  assert.equal(h.el("paste-about").value, "Fictional about text", "the review is kept");
  assert.ok(shownToPerson(h, "step-results"), "the review results stay on screen");
  assert.ok(shownToPerson(h, "compare-signin-form"), "the Compare sign-in form is shown where the person pressed Compare");
  assert.ok(!shownToPerson(h, "compare-run-btn"), "Compare waits for the sign-in");
  assert.ok(shownToPerson(h, "compare-error") && h.el("compare-error").textContent === SESSION_ENDED, "the message is beside the form");
  assert.equal(h.el("compare-signin-btn").textContent, "Sign in", "the button says what it does: it does not compare");
});

test("F3: a same-account sign-in beside Compare sends nothing; Compare is pressed again, and sends the review once with the new token", async () => {
  const h = makeHarness();
  await comparePressWithSessionEnded(h);
  h.auth.signInAs = USER_A;
  h.el("compare-email").value = "fictional-member-a@example.test";
  h.el("compare-password").value = "fictional-password";
  h.fire("compare-signin-form", "submit");
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 0, "the sign-in sends no comparison");
  assert.ok(shownToPerson(h, "compare-run-btn") && !shownToPerson(h, "compare-signin-form"), "Compare is offered again");
  assert.equal(h.el("compare-password").value, "", "the password is cleared on success");
  assert.ok(shownToPerson(h, "compare-recovered"), "the same-account message is shown");
  assert.match(h.el("compare-recovered").textContent, /Signed in again\. Your review is still here\. Press Compare with my Career Profile to continue\./);
  assert.equal(h.el("compare-signin-btn").textContent, "Sign in and compare", "the label goes back to its first-time wording");
  h.fire("compare-run-btn");
  await settle();
  const sent = h.callsTo("/api/career/linkedin-skill-compare");
  assert.equal(sent.length, 1, "Compare sends the review once, when pressed");
  assert.equal(sent[0].headers.Authorization, "Bearer token-a", "with the token of the session checked at the press");
});

test("F3: a keyboard Compare press moves focus to the sign-in email, and a keyboard sign-in moves it to Compare", async () => {
  const h = makeHarness();
  await comparePressWithSessionEnded(h, { keyboard: true });
  assert.equal(h.focusLog.at(-1), "compare-email", "focus is on the sign-in email");
  h.auth.signInAs = USER_A;
  h.focusLog.length = 0;
  h.fire("compare-signin-form", "keydown");
  h.fire("compare-signin-form", "submit");
  await settle();
  assert.deepStrictEqual(h.focusLog, ["compare-run-btn"], "focus moves to Compare, the next action");
});

test("F3: a tap on Compare that finds the session ended moves no focus", async () => {
  const h = makeHarness();
  await comparePressWithSessionEnded(h, { keyboard: false });
  assert.ok(!h.focusLog.includes("compare-email"), "no focus move for a tap");
});

test("F3: a wrong password beside Compare shows the error, keeps the form and the typed password, and sends nothing", async () => {
  const h = makeHarness();
  await comparePressWithSessionEnded(h);
  h.auth.signInAs = USER_A;
  h.auth.signInFails = true;
  h.el("compare-password").value = "fictional-wrong";
  h.fire("compare-signin-form", "submit");
  await settle();
  assert.match(h.el("compare-error").textContent, /Incorrect email or password/);
  assert.ok(shownToPerson(h, "compare-signin-form") && !shownToPerson(h, "compare-run-btn"), "the form stays, and Compare stays hidden");
  assert.equal(h.el("compare-password").value, "fictional-wrong", "the typed password is kept for a retry");
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 0, "nothing is sent");
});

test("F3: a different account signing in beside Compare clears A's review and typed fields, and sends nothing for B", async () => {
  const h = makeHarness();
  await comparePressWithSessionEnded(h);
  h.auth.signInAs = USER_B;
  h.el("compare-email").value = "fictional-member-b@example.test";
  h.el("compare-password").value = "fictional-password-b";
  h.fire("compare-signin-form", "submit");
  await settle();
  assert.equal(h.el("paste-about").value, "", "A's review text is cleared");
  assert.ok(!shownToPerson(h, "step-results"), "A's results are hidden");
  assert.ok(h.el("input-error").textContent.startsWith(ACCOUNT_CHANGED_PREFIX), "the account-change message is shown");
  assert.equal(h.el("compare-password").value, "", "the typed password is cleared");
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 0, "nothing is sent for B");
  assert.equal(h.callsTo("/api/profile-review").length, 1, "only A's review, sent while A was signed in");
});

// --- #492 (Codex P2 on #458): a Compare recovery sign-in keeps its intent while it is pending (synthetic; fictional accounts) -------

const COMPARE_URL = "/api/career/linkedin-skill-compare";

// A slow Compare recovery sign-in: the session ended on Compare, the person signs in from the form beside it, and the
// authentication round trip is held open until the test completes it.
async function startDelayedCompareRecoverySignIn(h, who, email) {
  await comparePressWithSessionEnded(h);
  assert.ok(shownToPerson(h, "compare-signin-form") && h.el("compare-signin-btn").textContent === "Sign in", "recovery form is offered");
  h.auth.delaySignIn = true;
  h.auth.signInAs = who;
  h.el("compare-email").value = email;
  h.el("compare-password").value = "fictional-password";
  h.fire("compare-signin-form", "submit");
  await settle();
  assert.equal(h.auth.pendingSignIns.length, 1, "one Compare sign-in is pending");
  assert.equal(h.el("compare-signin-btn").disabled, true, "its button is locked while it is pending");
}

test("#492: a slow same-account Compare sign-in sends nothing when Build is visited and left while it is pending; one explicit press sends once", async () => {
  const h = makeHarness();
  await startDelayedCompareRecoverySignIn(h, USER_A, "fictional-member-a@example.test");
  h.fire("tab-build", "click");
  await settle();
  h.fire("tab-review", "click");
  await settle();
  assert.equal(h.callsTo(COMPARE_URL).length, 0, "nothing is sent while the sign-in is pending");
  h.auth.pendingSignIns[0].complete();
  await settle();
  assert.equal(h.callsTo(COMPARE_URL).length, 0, "the completed sign-in sends no comparison: it was a sign-in-only attempt");
  assert.ok(shownToPerson(h, "compare-run-btn") && !shownToPerson(h, "compare-signin-form"), "Compare is offered again");
  assert.match(h.el("compare-recovered").textContent, /Signed in again\. Your review is still here\./);
  h.fire("compare-run-btn");
  await settle();
  const sent = h.callsTo(COMPARE_URL);
  assert.equal(sent.length, 1, "one request, after the explicit Compare press");
  assert.equal(sent[0].headers.Authorization, "Bearer token-a", "with the token of the session checked at that press");
});

test("#492: the same account signing in while Build is open sends nothing; Compare, pressed on return, sends once", async () => {
  const h = makeHarness();
  await startDelayedCompareRecoverySignIn(h, USER_A, "fictional-member-a@example.test");
  h.fire("tab-build", "click");
  await settle();
  h.auth.pendingSignIns[0].complete();
  await settle();
  assert.equal(h.callsTo(COMPARE_URL).length, 0, "nothing is sent while Build is open");
  h.fire("tab-review", "click");
  await settle();
  assert.ok(shownToPerson(h, "compare-run-btn"), "Compare is offered on return");
  assert.equal(h.callsTo(COMPARE_URL).length, 0, "returning to Review sends nothing");
  h.fire("compare-run-btn");
  await settle();
  assert.equal(h.callsTo(COMPARE_URL).length, 1, "one request for the explicit press");
});

test("#492 guard: a same-account Compare sign-in that completes with no tab change sends nothing, and one press sends once", async () => {
  const h = makeHarness();
  await startDelayedCompareRecoverySignIn(h, USER_A, "fictional-member-a@example.test");
  h.auth.pendingSignIns[0].complete();
  await settle();
  assert.equal(h.callsTo(COMPARE_URL).length, 0, "nothing is sent by the sign-in");
  assert.ok(shownToPerson(h, "compare-recovered"), "the same-account message is shown");
  h.fire("compare-run-btn");
  await settle();
  assert.equal(h.callsTo(COMPARE_URL).length, 1, "one request for one press");
});

test("#492: a second press of the Compare sign-in while one is pending starts no second sign-in, even after a Build visit re-enabled its button", async () => {
  const h = makeHarness();
  await startDelayedCompareRecoverySignIn(h, USER_A, "fictional-member-a@example.test");
  h.fire("tab-build", "click");
  await settle();
  h.fire("tab-review", "click");
  await settle();
  assert.equal(h.el("compare-signin-btn").disabled, true, "still locked while the first sign-in is pending");
  h.fire("compare-signin-form", "submit");
  await settle();
  assert.equal(h.auth.signInCalls, 1, "no second sign-in starts while one is pending");
  h.auth.pendingSignIns[0].complete();
  await settle();
  assert.equal(h.callsTo(COMPARE_URL).length, 0, "nothing is sent");
  assert.equal(h.el("compare-signin-btn").disabled, false, "the button is released once the sign-in has settled");
});

test("#492: a Review sign-in that completes first, then the pending Compare recovery sign-in, sends nothing for either", async () => {
  const h = makeHarness();
  await startDelayedCompareRecoverySignIn(h, USER_A, "fictional-member-a@example.test");
  h.fire("tab-build", "click");
  await settle();
  h.fire("tab-review", "click");
  await settle();
  // The Review button is pressed on the same page and its sign-in form is used while the Compare sign-in is still pending.
  h.fire("review-btn");
  await settle();
  h.el("review-signin-email").value = "fictional-member-a@example.test";
  h.el("review-signin-password").value = "fictional-password";
  h.fire("review-signin-form", "submit");
  await settle();
  assert.equal(h.auth.pendingSignIns.length, 2, "two sign-ins are pending, one per form");
  h.auth.pendingSignIns[1].complete(); // the later sign-in finishes first (reordered callbacks)
  await settle();
  h.auth.pendingSignIns[0].complete();
  await settle();
  assert.equal(h.callsTo(COMPARE_URL).length, 0, "neither sign-in sends a comparison");
  assert.equal(h.callsTo("/api/profile-review").length, 1, "only the review sent before the session ended");
  h.fire("compare-run-btn");
  await settle();
  assert.equal(h.callsTo(COMPARE_URL).length, 1, "one request, after the explicit Compare press");
});

test("#492: a different account completing a pending Compare recovery sign-in clears A's review and sends nothing for B", async () => {
  const h = makeHarness();
  await startDelayedCompareRecoverySignIn(h, USER_B, "fictional-member-b@example.test");
  h.fire("tab-build", "click");
  await settle();
  h.fire("tab-review", "click");
  await settle();
  h.auth.pendingSignIns[0].complete();
  await settle();
  assert.equal(h.callsTo(COMPARE_URL).length, 0, "nothing is sent for B");
  assert.equal(h.el("paste-about").value, "", "A's review text is cleared");
  assert.ok(h.el("input-error").textContent.startsWith(ACCOUNT_CHANGED_PREFIX), "the account-change message is shown");
});

test("#492: a history restore while the Compare recovery sign-in is pending clears the review, and the late completion sends nothing", async () => {
  const h = makeHarness();
  await startDelayedCompareRecoverySignIn(h, USER_A, "fictional-member-a@example.test");
  h.fireWindow("pageshow", { persisted: true });
  await settle();
  h.auth.pendingSignIns[0].complete();
  await settle();
  assert.equal(h.callsTo(COMPARE_URL).length, 0, "nothing is sent by the late completion");
  assert.equal(h.el("paste-about").value, "", "the review was cleared by the restore");
});

test("#492 guard: a Sign in and compare press that was not a recovery still compares once after sign-in", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  showReviewSections(h);
  h.auth.session = null;
  h.fire("tab-build", "click");
  await settle();
  h.fire("tab-review", "click");
  await settle();
  assert.equal(h.el("compare-signin-btn").textContent, "Sign in and compare", "the ordinary label is shown");
  h.auth.signInAs = USER_A;
  h.el("compare-email").value = "fictional-member-a@example.test";
  h.el("compare-password").value = "fictional-password";
  h.fire("compare-signin-form", "submit");
  await settle();
  const sent = h.callsTo(COMPARE_URL);
  assert.equal(sent.length, 1, "the ordinary Sign in and compare press compares once");
  assert.equal(sent[0].headers.Authorization, "Bearer token-a");
});
