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
const SIGN_IN_TO_CONTINUE = "Sign in again to continue.";
const NOTHING_SENT = "We couldn’t verify your sign-in, so nothing was sent. Sign in again to continue.";
const HIDDEN_UNFINISHED = "Your unfinished review is hidden. Sign in to the same account to continue. You’ll need to select Review again.";
const HIDDEN_ENTERED = "What you entered for your review is hidden. Sign in to the same account to continue. You’ll need to select Review again.";
const BACK_UNFINISHED = "Your unfinished review is back. Check your details, then select Review.";
const BACK_ENTERED = "What you entered is back. Check your details, then select Review.";

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function settle() {
  for (let i = 0; i < 6; i++) await tick();
}

function makeHarness({ store = new Map() } = {}) {
  const byId = new Map();
  const windowListeners = {};
  const calls = [];
  const auth = { session: null, signInAs: null, signInCalls: 0, transient: false, signInError: null, holdSessionCheck: null };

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
      setAttribute() {}, focus() { document.activeElement = this; }, scrollIntoView() {}, select() {},
      contains(node) { for (let n = node; n; n = n.parent) if (n === this) return true; return false; },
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
    activeElement: null,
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
      if (auth.holdSessionCheck) return auth.holdSessionCheck;
      if (auth.transient) return Promise.reject(Object.assign(new Error("unreachable"), { code: "NetworkError" }));
      if (!auth.session) return Promise.reject(Object.assign(new Error("no session"), { code: SIGNED_OUT_CODE }));
      const user = auth.session;
      return Promise.resolve({
        getAccessToken: () => ({ getJwtToken: () => user.token, decodePayload: () => ({ sub: user.sub }) }),
      });
    },
    signIn() {
      auth.signInCalls += 1;
      if (auth.signInError) return Promise.reject(auth.signInError);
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
  el("step-signin").hidden = true;
  el("step-results").hidden = true; // as in spotlight.html: no review is on the page at first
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
  h.callsTo("/api/career/linkedin-build")[0].settle(200, h.BUILD_DATA); // Build is locked until its request is answered
  await settle();
  h.auth.session = { sub: USER_A.sub, token: tokenFor(USER_A.sub, "-2") };
  h.fire("build-run-btn");
  await settle();
  const [first, second] = h.callsTo("/api/career/linkedin-build");
  assert.equal(first.headers.Authorization, "Bearer " + tokenFor(USER_A.sub, "-1"));
  assert.equal(second.headers.Authorization, "Bearer " + tokenFor(USER_A.sub, "-2"));
});

test("the same account after its sign-in expired does not reuse the old review: it is gone, and nothing is sent by itself", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.auth.session = null;
  h.fire("tab-build");
  await settle();
  assert.ok(visible(h, "build-signin-block"));
  assert.ok(!visible(h, "step-results"), "the review results are cleared");
  h.auth.session = USER_A;
  h.fire("tab-review");
  await settle();
  h.fire("compare-run-btn");
  await settle();
  assert.equal(h.callsTo("/api/career/linkedin-skill-compare").length, 0, "nothing from the ended session is sent");
  assert.equal(h.callsTo("/api/profile-review").length, 1, "the review is not sent again by itself");
});

test("a 401 on Compare removes the review and the comparison, keeps the typed text out of sight, and sends nothing again", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.fire("compare-run-btn");
  await settle();
  h.callsTo("/api/career/linkedin-skill-compare")[0].settle(401, {});
  await settle();
  assert.ok(!visible(h, "step-results"), "the review results are hidden");
  assert.ok(!visible(h, "step-input"), "the typed text is not on the page");
  assert.ok(visible(h, "step-signin"), "sign-in is asked for");
  assert.equal(h.el("held-message").textContent, SIGN_IN_TO_CONTINUE, "the request was sent, so the message does not say otherwise");
  assert.equal(h.el("paste-about").value, "Fictional about text", "the typed text is kept");
  h.fire("download-report-btn");
  await settle();
  assert.equal(h.callsTo("/api/spotlight-recap").length, 0, "the old review cannot be used");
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

// --- A sign-in that expired: nothing is sent, and what was typed or chosen waits, out of sight, for the same account -----

const FILE = { name: "fictional-resume.docx" };
const reviews = (h) => h.callsTo("/api/profile-review");
const builds = (h) => h.callsTo("/api/career/linkedin-build");
const partNames = (call) => call.body.entries.map(([name]) => name);

// Signed in as A, one review done, then back on the input step with new text and a chosen resume; then the sign-in expires.
async function typedThenExpired(h) {
  h.auth.session = USER_A;
  await h.runReview();
  h.fire("start-over-btn");
  h.el("paste-about").value = "Fictional new text";
  h.el("resume-input").files = [FILE];
  h.fire("resume-input", "change");
  h.auth.session = null;
}
async function pressReview(h) {
  h.el("review-btn").disabled = false;
  h.fire("review-btn");
  await settle();
}
async function signInOnTheCard(h, user) {
  h.auth.signInAs = user;
  h.el("held-email").value = "fictional@example.com";
  h.el("held-password").value = "fictional-password";
  h.fire("held-signin-form", "submit");
  await settle();
}

test("Review after the sign-in expired sends nothing and keeps the typed text and file, out of sight", async () => {
  const h = makeHarness();
  await typedThenExpired(h);
  await pressReview(h);
  assert.equal(reviews(h).length, 1, "nothing is sent");
  assert.ok(!visible(h, "step-input") && !visible(h, "step-results") && !visible(h, "step-loading"), "nothing typed or made is on the page");
  assert.ok(visible(h, "step-signin"), "sign-in is asked for on the same tab");
  assert.equal(h.el("held-message").textContent, NOTHING_SENT);
  assert.equal(h.el("paste-about").value, "Fictional new text", "the typed text is kept");
  assert.equal(h.el("resume-input").files.length, 1, "the chosen file is kept");
  assert.equal(h.el("input-error").hidden, true, "the old 'everything was cleared' message is not shown");
});

test("the same account signing in gets the typed text and file back, and they are sent only when Review is pressed", async () => {
  const h = makeHarness();
  await typedThenExpired(h);
  await pressReview(h);
  await signInOnTheCard(h, USER_A);
  assert.ok(visible(h, "step-input") && !visible(h, "step-signin"));
  assert.equal(h.el("paste-about").value, "Fictional new text");
  assert.equal(h.el("held-password").value, "", "the password is not left behind");
  assert.equal(h.el("held-email").value, "");
  assert.equal(h.el("review-btn").disabled, false, "Review can be pressed");
  assert.equal(reviews(h).length, 1, "signing in sends nothing");
  h.fire("review-btn");
  await settle();
  assert.equal(reviews(h).length, 2);
  assert.ok(partNames(reviews(h)[1]).includes("resume_file"), "the kept file goes with the review the person asked for");
  assert.deepStrictEqual(reviews(h)[1].body.entries.find(([name]) => name === "about"), ["about", "Fictional new text"]);
});

test("a different account never sees the kept text or file: they are cleared before anything is shown", async () => {
  const h = makeHarness();
  await typedThenExpired(h);
  await pressReview(h);
  await signInOnTheCard(h, USER_B);
  assert.equal(h.el("paste-about").value, "");
  assert.equal(h.el("resume-input").files.length, 0);
  assert.equal(h.el("resume-selected-name").textContent, "");
  assert.ok(visible(h, "step-input") && !visible(h, "step-signin"));
  assert.ok(h.el("input-error").textContent.startsWith(ACCOUNT_CHANGED_PREFIX));
  assert.equal(reviews(h).length, 1, "nothing is sent for either account");
  h.el("paste-about").value = "Fictional text from B";
  await pressReview(h);
  assert.equal(reviews(h).length, 2);
  assert.ok(!partNames(reviews(h)[1]).includes("resume_file"), "A's file is not in B's request");
});

test("noticing the expired sign-in on the Build tab keeps the typed text too, and the Build sign-in brings it back", async () => {
  const h = makeHarness();
  await typedThenExpired(h);
  h.fire("tab-build");
  await settle();
  assert.ok(visible(h, "build-signin-block"));
  assert.ok(!visible(h, "step-input") && !visible(h, "step-signin"), "the Build tab shows only Build");
  assert.equal(h.el("paste-about").value, "Fictional new text", "the typed text is kept");
  h.fire("tab-review");
  await settle();
  assert.ok(visible(h, "step-signin") && !visible(h, "step-input"), "the Review tab asks for sign-in and shows nothing typed");
  assert.equal(h.el("held-message").textContent, SIGN_IN_TO_CONTINUE);
  h.fire("tab-build");
  await settle();
  h.auth.signInAs = USER_A;
  h.el("build-password").value = "fictional-password";
  h.fire("build-signin-form", "submit");
  await settle();
  h.fire("tab-review");
  await settle();
  assert.ok(visible(h, "step-input") && !visible(h, "step-signin"));
  assert.equal(h.el("paste-about").value, "Fictional new text");
  assert.equal(reviews(h).length, 1, "nothing is sent");
});

test("the Build sign-in by a different account clears the kept text", async () => {
  const h = makeHarness();
  await typedThenExpired(h);
  h.fire("tab-build");
  await settle();
  h.auth.signInAs = USER_B;
  h.fire("build-signin-form", "submit");
  await settle();
  assert.equal(h.el("paste-about").value, "");
  h.fire("tab-review");
  await settle();
  assert.ok(visible(h, "step-input") && !visible(h, "step-signin"));
});

test("while text is kept, a second check changes nothing: what is typed into the sign-in card stays", async () => {
  const h = makeHarness();
  await typedThenExpired(h);
  await pressReview(h);
  h.el("held-email").value = "fictional@example.com";
  h.el("held-password").value = "fictional-password";
  h.fire("tab-build");
  await settle();
  h.fire("tab-review");
  await settle();
  assert.equal(h.el("held-email").value, "fictional@example.com");
  assert.equal(h.el("held-password").value, "fictional-password");
  assert.equal(h.el("held-message").textContent, NOTHING_SENT);
});

test("the earlier account's email is not left in the other sign-in forms while text is kept", async () => {
  const h = makeHarness();
  await typedThenExpired(h);
  h.el("build-email").value = "fictional-a@example.com";
  h.el("compare-email").value = "fictional-a@example.com";
  await pressReview(h);
  assert.equal(h.el("build-email").value, "");
  assert.equal(h.el("compare-email").value, "");
});

test("a sign-in that fails keeps the text out of sight and says why; it can be tried again", async () => {
  const h = makeHarness();
  await typedThenExpired(h);
  await pressReview(h);
  h.auth.signInError = Object.assign(new Error("Incorrect username or password."), { code: "NotAuthorizedException" });
  await signInOnTheCard(h, USER_A);
  assert.ok(visible(h, "step-signin") && !visible(h, "step-input"));
  assert.equal(h.el("held-signin-error").textContent, "Incorrect username or password.");
  assert.equal(h.el("held-signin-btn").disabled, false);
  h.auth.signInError = null;
  await signInOnTheCard(h, USER_A);
  assert.ok(visible(h, "step-input"));
  assert.equal(h.el("held-signin-error").hidden, true);
});

test("pressing Sign in twice on the card makes one sign-in attempt", async () => {
  const h = makeHarness();
  await typedThenExpired(h);
  await pressReview(h);
  h.auth.signInAs = USER_A;
  h.fire("held-signin-form", "submit");
  h.fire("held-signin-form", "submit");
  await settle();
  assert.equal(h.auth.signInCalls, 1);
});

test("Start a new review drops the kept text, and the page reviews again without a sign-in", async () => {
  const h = makeHarness();
  await typedThenExpired(h);
  await pressReview(h);
  h.fire("held-start-over-btn");
  await settle();
  assert.ok(visible(h, "step-input") && !visible(h, "step-signin"));
  assert.equal(h.el("paste-about").value, "");
  assert.equal(h.el("resume-input").files.length, 0);
  h.el("paste-about").value = "Fictional anonymous text";
  await pressReview(h);
  assert.equal(reviews(h).length, 2, "the review works signed out, as before");
  assert.ok(!partNames(reviews(h)[1]).includes("resume_file"));
});

test("a review reply still on its way when the expiry is noticed is dropped, and Review works again after sign-in", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.fire("start-over-btn");
  h.el("paste-about").value = "Fictional new text";
  h.el("review-btn").disabled = false;
  const pending = h.fire("review-btn");
  await settle();
  const late = reviews(h)[1];
  h.auth.session = null;
  h.fire("tab-build");
  await settle();
  h.fire("tab-review");
  await settle();
  await signInOnTheCard(h, USER_A);
  late.settle(200, { insufficient_information: true, insufficient_information_message: "Fictional late message." });
  await pending;
  await settle();
  assert.ok(visible(h, "step-input") && !visible(h, "step-results") && !visible(h, "step-loading"), "the late reply shows nothing");
  assert.equal(h.el("review-btn").disabled, false);
  h.fire("review-btn");
  await settle();
  assert.equal(reviews(h).length, 3);
});

test("with nothing typed or chosen, an expired sign-in clears the page as it did before", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  h.fire("tab-build");
  await settle();
  h.auth.session = null;
  h.fire("tab-build");
  await settle();
  h.fire("tab-review");
  await settle();
  assert.ok(visible(h, "step-input") && !visible(h, "step-signin"), "no sign-in is required to use the review");
});

test("leaving the page for history drops kept text, and the restored page asks for nothing", async () => {
  const h = makeHarness();
  await typedThenExpired(h);
  await pressReview(h);
  h.fireWindow("pagehide", { persisted: true });
  h.fireWindow("pageshow", { persisted: true });
  await settle();
  assert.equal(h.el("paste-about").value, "");
  assert.ok(visible(h, "step-input") && !visible(h, "step-signin"));
});

// --- One Build request per press ---------------------------------------------------------------------------------------

async function onBuildAs(h, user) {
  h.auth.session = user;
  h.fire("tab-build");
  await settle();
}

test("a quick double press on Build makes one request, and Build works again when it is answered", async () => {
  const h = makeHarness();
  await onBuildAs(h, USER_A);
  h.fire("build-run-btn");
  assert.equal(h.el("build-run-btn").disabled, true, "the button is locked before the session check answers");
  h.fire("build-run-btn");
  await settle();
  assert.equal(builds(h).length, 1);
  builds(h)[0].settle(200, h.BUILD_DATA);
  await settle();
  assert.ok(visible(h, "build-results"));
  assert.equal(h.el("build-run-btn").disabled, false);
  h.fire("build-run-btn");
  await settle();
  assert.equal(builds(h).length, 2, "a later press is a new request");
});

test("a page clear while a Build request is on its way does not unlock Build", async () => {
  const h = makeHarness();
  await onBuildAs(h, USER_A);
  h.fire("build-run-btn");
  await settle();
  h.auth.transient = true;
  h.fire("tab-build");
  await settle();
  h.auth.transient = false;
  assert.equal(h.el("build-run-btn").disabled, true);
  h.fire("build-run-btn");
  await settle();
  assert.equal(builds(h).length, 1, "no second request while the first is unanswered");
  builds(h)[0].settle(200, h.BUILD_DATA);
  await settle();
  assert.ok(!visible(h, "build-results"), "the cleared page does not show the late draft");
  assert.equal(h.el("build-run-btn").disabled, false);
});

test("a page clear while Build is still checking the session means nothing is sent", async () => {
  const h = makeHarness();
  await onBuildAs(h, USER_A);
  let answer;
  h.auth.holdSessionCheck = new Promise((resolve) => { answer = resolve; });
  h.fire("build-run-btn");
  await settle();
  h.fireWindow("pageshow", { persisted: false });
  h.auth.holdSessionCheck = null;
  answer({ getAccessToken: () => ({ getJwtToken: () => USER_A.token, decodePayload: () => ({ sub: USER_A.sub }) }) });
  await settle();
  assert.equal(builds(h).length, 0);
  assert.equal(h.el("build-run-btn").disabled, false);
});

// --- What the card and the restored page say (#712 wording) ---------------------------------------------------------------

test("an unfinished review that is hidden for sign-in is described, and the approved sentence stays as it was", async () => {
  const h = makeHarness();
  await typedThenExpired(h);
  await pressReview(h);
  assert.equal(h.el("held-message").textContent, NOTHING_SENT);
  assert.equal(h.el("held-detail").textContent, HIDDEN_UNFINISHED);
  assert.equal(h.el("restore-status").textContent, "", "nothing is announced as restored while it is still hidden");
});

test("the same account is told its unfinished review is back, until Review is selected", async () => {
  const h = makeHarness();
  await typedThenExpired(h);
  await pressReview(h);
  await signInOnTheCard(h, USER_A);
  assert.equal(h.el("restore-status").textContent, BACK_UNFINISHED);
  h.fire("review-btn");
  assert.equal(h.el("restore-status").textContent, "", "cleared as soon as Review is selected");
  await settle();
});

test("when a finished review was on the page, neither message says that a review is coming back", async () => {
  const h = makeHarness();
  h.auth.session = USER_A;
  await h.runReview();
  h.auth.session = null;
  h.fire("tab-build"); // the session check there notices the expired sign-in
  await settle();
  h.fire("tab-review");
  await settle();
  assert.equal(h.el("held-message").textContent, SIGN_IN_TO_CONTINUE);
  assert.equal(h.el("held-detail").textContent, HIDDEN_ENTERED);
  await signInOnTheCard(h, USER_A);
  assert.equal(h.el("restore-status").textContent, BACK_ENTERED);
  assert.ok(!visible(h, "step-results"), "the finished review is not back");
});

test("nothing is announced as restored for a different account or after Start a new review", async () => {
  const other = makeHarness();
  await typedThenExpired(other);
  await pressReview(other);
  await signInOnTheCard(other, USER_B);
  assert.equal(other.el("restore-status").textContent, "");

  const dropped = makeHarness();
  await typedThenExpired(dropped);
  await pressReview(dropped);
  dropped.fire("held-start-over-btn");
  await settle();
  assert.equal(dropped.el("restore-status").textContent, "");
  assert.equal(dropped.el("paste-about").value, "");
});

test("a sign-in that expires again removes the earlier restored message", async () => {
  const h = makeHarness();
  await typedThenExpired(h);
  await pressReview(h);
  await signInOnTheCard(h, USER_A);
  h.auth.session = null;
  h.fire("tab-build");
  await settle();
  assert.equal(h.el("restore-status").textContent, "");
});

test("the card warns before Start a new review, and both new messages are wired for screen readers", () => {
  const html = fs.readFileSync(path.join(FRONTEND, "spotlight.html"), "utf8");
  assert.match(html, /id="held-message"[^>]*aria-describedby="held-detail"/);
  assert.match(html, /<p class="hint" id="held-detail"><\/p>/);
  assert.match(html, /id="held-start-over-btn"[^>]*aria-describedby="held-start-over-note"/);
  assert.match(html, /<p class="hint" id="held-start-over-note">Starting a new review clears your unfinished text and files from this page\.<\/p>/);
  // The status sits outside the cards, so it is on the page (and can be announced) when the input card comes back.
  assert.match(html, /<\/section>\s*(?:<!--[^>]*-->\s*)?<p class="hint" id="restore-status" role="status"><\/p>/);
});
