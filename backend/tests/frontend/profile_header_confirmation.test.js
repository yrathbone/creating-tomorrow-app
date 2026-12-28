// Resume-header save confirmation (#563). A header Save (PUT /api/career/profile) is confirmed only by a reply that stores the name and the
// contact line as they were sent and, when links were sent, returns the list it stored. A 200 reply that is not JSON, is missing a field,
// has a wrong type or stores different text confirms nothing: the confirmed header, the typed text and the editor stay as they were, the
// person is told plainly that the save is not confirmed, and nothing is sent again. A definite failure keeps the server's own message, and a
// valid clear (null name and contact line) still counts as saved. Runs the real resumeLayout.js and profileBasics.js in one bare VM with a small
// synthetic DOM and an authedFetch whose replies the test resolves by hand. Synthetic data only; no browser and no network.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const JS = path.join(__dirname, "..", "..", "..", "frontend", "career", "js");
const layoutSource = fs.readFileSync(path.join(JS, "resumeLayout.js"), "utf8");
const profileSource = fs.readFileSync(path.join(JS, "profileBasics.js"), "utf8");

// The message a header save shows when its outcome is not confirmed (#563). Kept in step with profileBasics.js.
const HEADER_SAVE_NOT_CONFIRMED = "We couldn’t confirm that your header was saved. What you typed is still here. Press Save to try again.";

// A synthetic element: a tree (parent and children), attributes, and listeners that bubble the way a browser's input, change and
// submit events do. It answers the few selectors the module uses: "#id", ".class", and a space between them (a descendant).
class El {
  constructor(tag, doc) {
    this.tagName = tag;
    this.doc = doc;
    this.id = "";
    this.className = "";
    this.value = "";
    this.hidden = false;
    this.disabled = false;
    this.parent = null;
    this.children = [];
    this.attrs = {};
    this.listeners = {};
    this.text = "";
  }
  get textContent() {
    return this.children.length ? this.children.map((c) => c.textContent).join("") : this.text;
  }
  set textContent(value) {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.text = String(value);
  }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  dispatch(type, extra = {}) {
    const results = [];
    for (let node = this; node; node = node.parent) {
      for (const fn of node.listeners[type] || []) results.push(fn({ target: this, preventDefault() {}, ...extra }));
    }
    return results;
  }
  // A person types: the value changes and the input event follows. A script's own write changes only the value.
  typeIn(text) { this.value = text; this.dispatch("input"); }
  choose(value) { this.value = value; this.dispatch("change"); }
  click() { return this.dispatch("click"); }
  focus() { this.doc.activeElement = this; }
  detach() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  appendChild(node) { node.detach(); node.parent = this; this.children.push(node); return node; }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  querySelector(selector) { return select(this, selector)[0] || null; }
  querySelectorAll(selector) { return select(this, selector); }
}

function matchesOne(node, token) {
  if (token[0] === "#") return node.id === token.slice(1);
  if (token[0] === ".") return node.className.split(/\s+/).includes(token.slice(1));
  return node.tagName === token;
}

// The elements under `scope` that match the last step, whose earlier steps are found, in order, among their ancestors up to `scope`.
function select(scope, selector) {
  const steps = selector.trim().split(/\s+/);
  const last = steps.pop();
  const found = [];
  const visit = (node) => {
    for (const child of node.children) {
      if (matchesOne(child, last) && ancestorsMatch(child, steps, scope)) found.push(child);
      visit(child);
    }
  };
  visit(scope);
  return found;
}

function ancestorsMatch(node, steps, scope) {
  let want = steps.length - 1;
  for (let p = node.parent; p && want >= 0; p = p.parent) {
    if (matchesOne(p, steps[want])) want -= 1;
    if (p === scope) break;
  }
  return want < 0;
}

// The "Your resume header" form with its layout menu, and one Resumes Built card, as the page has them.
function makeDocument() {
  const body = new El("body", null);
  const doc = {
    body,
    activeElement: null,
    byId: {},
    layoutButtons: [],
    getElementById(id) { return this.byId[id] || null; },
    createElement(tag) { return new El(tag, doc); },
    querySelectorAll(selector) {
      if (selector === "[data-layout-default]") return this.layoutButtons;
      return select(body, selector);
    },
  };
  body.doc = doc;
  const make = (tag, id, parent, props = {}) => {
    const node = new El(tag, doc);
    node.id = id;
    Object.assign(node, props);
    doc.byId[id] = node;
    parent.appendChild(node);
    return node;
  };
  const form = make("form", "profile-basics-form", body);
  make("input", "profile-display-name", form);
  make("input", "profile-city", form);
  make("input", "profile-phone", form);
  make("input", "profile-email", form);
  make("select", "profile-resume-layout", form).value = "classic";
  make("button", "profile-basics-save-btn", form);
  make("span", "profile-basics-msg", form, { hidden: true });
  const card = make("div", "resume-card", body);
  make("select", "resume-card-layout", card).value = "classic";
  doc.layoutButtons.push(make("button", "resume-card-default", card, { dataset: { layoutDefault: "resume-card-layout", layoutMsg: "resume-card-msg" } }));
  make("span", "resume-card-msg", card, { hidden: true });
  return doc;
}

const profile = (over = {}) => ({ display_name: null, contact_line: null, links: null, headline: null, summary: null, ...over });

// A saved contact in the #667 contract: the three boxes, confirmed by the server, and the joined line they make.
const boxes = ({ city = null, phone = null, email = null } = {}) => ({
  contact_line: [city, phone, email].filter(Boolean).join(" | ") || null,
  contact_confirmed: true,
  contact_city: city,
  contact_phone: phone,
  contact_email: email,
});
const replyOk = (data) => ({ ok: true, status: 200, json: async () => data });
const replyFail = (status, data) => ({ ok: false, status, json: async () => data });
const replyNotJson = () => ({
  ok: true,
  status: 200,
  json: async () => { throw new SyntaxError("Unexpected token < in JSON at position 0"); },
});
const SAVED = profile({ display_name: "Ada", ...boxes({ city: "London" }) });
const SAVED_STATE = { display_name: "Ada", contact_line: "London", links: null, headline: null, summary: null };
const flush = () => new Promise((resolve) => setImmediate(resolve));
// Waits for a save to finish. A save still waiting on a reply the test never gave (for example a layout save that should not have started)
// fails this test at once, instead of stalling the run and cancelling the tests after it.
async function finish(promise) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("the save is still waiting for a reply it should not need")), 1000);
  });
  try {
    await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
// Objects made inside the VM have another realm's prototypes; a JSON copy compares as the plain object it is.
const plain = (value) => JSON.parse(JSON.stringify(value));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// The real resumeLayout.js and profileBasics.js share one context, as on the page. The saved default starts as `preferred`.
function world(preferred = "classic") {
  const doc = makeDocument();
  const requests = [];
  const replies = [];
  const lock = { locked: false };
  const editorOpenings = [];
  const sandbox = {
    authedFetch: (url, opts) => {
      requests.push({ url, opts });
      const reply = deferred();
      replies.push(reply);
      return reply.promise;
    },
    document: doc,
    pageIsLocked: () => lock.locked,
    setProfileEditorOpen: (open) => { editorOpenings.push(open); },
    renderProfileStatus: () => {},
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(layoutSource, sandbox);
  vm.runInContext("preferredLayoutRevision = 0; // a page that has loaded the saved layout and its revision (#580)", sandbox);
  vm.runInContext(profileSource, sandbox);
  vm.runInContext(`preferredResumeLayout = ${JSON.stringify(preferred)};`, sandbox);
  const el = (id) => doc.getElementById(id);
  return {
    sandbox, doc, el, lock, requests, replies, editorOpenings,
    layoutRequests: () => requests.filter((r) => r.url === "/api/career/resume-layout"),
    profilePuts: () => requests.filter((r) => r.url === "/api/career/profile" && r.opts && r.opts.method === "PUT"),
    preferred: () => vm.runInContext("preferredResumeLayout", sandbox),
    state: () => {
      // The five header fields the save tests compare. The #667 contact fields are checked by their own tests.
      const s = plain(vm.runInContext("profileBasics", sandbox));
      return { display_name: s.display_name, contact_line: s.contact_line, links: s.links, headline: s.headline, summary: s.summary };
    },
    submit: () => Promise.all(el("profile-basics-form").dispatch("submit")),
  };
}

// Starts one page load and answers its request with `reply`, then waits for the load to apply.
async function loadNow(w, reply) {
  const pending = w.sandbox.loadProfileBasics();
  w.replies[w.replies.length - 1].resolve(reply);
  await pending;
}

// The person types the name and the city (the contact line is the city, then the phone and the email, joined).
function typeHeader(w, name, city) {
  w.el("profile-display-name").typeIn(name);
  w.el("profile-city").typeIn(city);
}

// What an unconfirmed header save must look like: a plain message, Save back on, the editor open, no layout save, and no second send.
function assertUnconfirmed(w) {
  const msg = w.el("profile-basics-msg");
  assert.strictEqual(msg.hidden, false, "the outcome is reported");
  assert.strictEqual(msg.textContent, HEADER_SAVE_NOT_CONFIRMED);
  assert.strictEqual(msg.className, "hint error");
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, false, "Save is back on so the person can try again");
  assert.deepStrictEqual(w.layoutRequests(), [], "no layout save follows an unconfirmed header save");
  assert.strictEqual(w.profilePuts().length, 1, "nothing is sent again automatically");
  assert.deepStrictEqual(w.editorOpenings, [], "the editor stays open");
}

test("a 200 reply that is an empty object confirms nothing: the saved header, the typed text and the editor stay as they were", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED));
  typeHeader(w, "Ada Lovelace", "Paris");
  const save = w.submit();
  w.replies[1].resolve(replyOk({}));
  await finish(save);
  assertUnconfirmed(w);
  assert.deepStrictEqual(w.state(), SAVED_STATE, "the confirmed header is not cleared or overwritten");
  assert.strictEqual(w.el("profile-display-name").value, "Ada Lovelace");
  assert.strictEqual(w.el("profile-city").value, "Paris");
});

test("a 200 reply that is not JSON gives the plain message, not the parser's text, and confirms nothing", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED));
  typeHeader(w, "Ada Lovelace", "Paris");
  const save = w.submit();
  w.replies[1].resolve(replyNotJson());
  await finish(save);
  assertUnconfirmed(w);
  assert.doesNotMatch(w.el("profile-basics-msg").textContent, /Unexpected token|JSON|SyntaxError/);
  assert.deepStrictEqual(w.state(), SAVED_STATE);
  assert.strictEqual(w.el("profile-display-name").value, "Ada Lovelace");
});

// Each reply below is a 200 that does not confirm the save that was sent (name "Ada Lovelace", contact "Paris", no links).
const NOT_CONFIRMING_REPLIES = [
  ["has no contact line", { display_name: "Ada Lovelace" }],
  ["has no name", { contact_line: "Paris", links: null }],
  ["has a name that is a number", { display_name: 42, contact_line: "Paris", links: null }],
  ["has a contact line that is an object", { display_name: "Ada Lovelace", contact_line: { city: "Paris" }, links: null }],
  ["has links that are not a list", { display_name: "Ada Lovelace", contact_line: "Paris", links: "none" }],
  ["stores a different name", { display_name: "Ada", contact_line: "Paris", links: null }],
  ["stores a different contact line", { display_name: "Ada Lovelace", contact_line: "London", links: null }],
  ["is null", null],
  ["is a list", [{ display_name: "Ada Lovelace", contact_line: "Paris", links: null }]],
  ["is text", "Saved"],
];
for (const [label, body] of NOT_CONFIRMING_REPLIES) {
  test(`a 200 reply that ${label} confirms nothing`, async () => {
    const w = world();
    await loadNow(w, replyOk(SAVED));
    typeHeader(w, "Ada Lovelace", "Paris");
    const save = w.submit();
    w.replies[1].resolve(replyOk(body));
    await finish(save);
    assertUnconfirmed(w);
    assert.deepStrictEqual(w.state(), SAVED_STATE);
    assert.strictEqual(w.el("profile-display-name").value, "Ada Lovelace", "the typed name is kept");
  });
}

test("a reply that stores the header as sent confirms the save, shows it, and closes the editor", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED));
  typeHeader(w, "  Ada Lovelace  ", "Paris");
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada Lovelace", ...boxes({ city: "Paris" }) })));
  await finish(save);
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.strictEqual(w.el("profile-basics-msg").className, "hint mc-saved");
  assert.deepStrictEqual(w.state(), { ...SAVED_STATE, display_name: "Ada Lovelace", contact_line: "Paris" });
  assert.deepStrictEqual(w.editorOpenings, [false]);
  assert.deepStrictEqual(plain(JSON.parse(w.requests[1].opts.body)), {
    display_name: "Ada Lovelace",
    contact_line: "Paris",
    contact_city: "Paris",
    contact_phone: "",
    contact_email: "",
  });
});

test("a reply that stores a cleared name and contact line confirms the clear, as the contract allows", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED));
  typeHeader(w, "", "");
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: null, ...boxes({}) })));
  await finish(save);
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.deepStrictEqual(w.state(), { ...SAVED_STATE, display_name: null, contact_line: null });
  assert.deepStrictEqual(w.editorOpenings, [false]);
});

test("text typed during an unconfirmed save is kept, and the unconfirmed reply does not replace it", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED));
  typeHeader(w, "Ada Lovelace", "Paris");
  const save = w.submit();
  w.el("profile-display-name").typeIn("Ada L.");
  w.replies[1].resolve(replyOk({}));
  await finish(save);
  assert.strictEqual(w.el("profile-display-name").value, "Ada L.");
  assert.deepStrictEqual(w.state(), SAVED_STATE);
  assert.strictEqual(w.el("profile-basics-msg").textContent, HEADER_SAVE_NOT_CONFIRMED);
});

test("a page locked while the reply is pending shows nothing, keeps Save off, and sends nothing more", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED));
  typeHeader(w, "Ada Lovelace", "Paris");
  w.el("profile-resume-layout").choose("modern");
  const save = w.submit();
  w.lock.locked = true;
  w.replies[1].resolve(replyOk({}));
  await finish(save);
  assert.strictEqual(w.el("profile-basics-msg").hidden, true, "nothing from the page is shown");
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, true, "Save stays off on a locked page (#550)");
  assert.deepStrictEqual(w.layoutRequests(), [], "no layout save follows");
  assert.strictEqual(w.profilePuts().length, 1);
});

test("an unconfirmed header save with a layout change sends no layout save; a second Save is the person's own action", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED));
  typeHeader(w, "Ada Lovelace", "Paris");
  w.el("profile-resume-layout").choose("modern");
  const first = w.submit();
  w.replies[1].resolve(replyOk({}));
  await finish(first);
  assertUnconfirmed(w);
  assert.strictEqual(w.preferred(), "classic", "the saved default is unchanged");

  const second = w.submit();
  assert.strictEqual(w.profilePuts().length, 2, "the second send is the person's own Save");
  w.replies[2].resolve(replyOk(profile({ display_name: "Ada Lovelace", ...boxes({ city: "Paris" }) })));
  await flush();
  w.replies[3].resolve(replyOk({ layout: "modern" }));
  await finish(second);
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.strictEqual(w.preferred(), "modern");
  assert.strictEqual(w.layoutRequests().length, 1);
});

test("a definite failure keeps the server's own message and does not call the save unconfirmed", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED));
  typeHeader(w, "Ada Lovelace", "Paris");
  const save = w.submit();
  w.replies[1].resolve(replyFail(400, { detail: "Name is too long (200 characters max)." }));
  await finish(save);
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Name is too long (200 characters max).");
  assert.strictEqual(w.el("profile-basics-msg").className, "hint error");
  assert.deepStrictEqual(w.state(), SAVED_STATE);
  assert.deepStrictEqual(w.editorOpenings, []);
});

test("a request that gets no reply is unconfirmed, and no raw error text is shown", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED));
  typeHeader(w, "Ada Lovelace", "Paris");
  const save = w.submit();
  w.replies[1].reject(new Error("Failed to fetch"));
  await finish(save);
  assertUnconfirmed(w);
  assert.doesNotMatch(w.el("profile-basics-msg").textContent, /Failed to fetch/);
  assert.deepStrictEqual(w.state(), SAVED_STATE);
});

test("when links were sent, only a reply that returns the list it stored confirms the save", async () => {
  const w = world();
  const answer = (body) => { w.sandbox.authedFetch = async () => replyOk(body); };
  for (const body of [{ display_name: "Ada", contact_line: "Paris" }, { display_name: "Ada", contact_line: "Paris", links: null }]) {
    answer(body);
    assert.deepStrictEqual(plain(await w.sandbox.saveProfileBasics("Ada", "Paris", [])), { ok: false, unconfirmed: true, message: HEADER_SAVE_NOT_CONFIRMED });
  }
  assert.deepStrictEqual(w.state().links, null, "no links were confirmed");
  answer({ display_name: "Ada", contact_line: "Paris", links: [] });
  assert.deepStrictEqual(plain(await w.sandbox.saveProfileBasics("Ada", "Paris", [])), { ok: true });
  assert.deepStrictEqual(w.state().links, []);
});

test("when no links were sent, a reply that omits links still confirms the name and contact line and keeps the saved links", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [{ kind: "website", label: "", url: "https://site.example.test" }] })));
  w.sandbox.authedFetch = async () => replyOk({ display_name: "Ada Lovelace", contact_line: "Paris" });
  assert.deepStrictEqual(plain(await w.sandbox.saveProfileBasics("Ada Lovelace", "Paris", null)), { ok: true });
  assert.deepStrictEqual(w.state().links, [{ kind: "website", label: "", url: "https://site.example.test" }]);
});

// Link lists (#564). A save that sends links is confirmed only by the list the server stores for them: the same rows, in the same order, as
// clean_profile_links stores them (fixtures/profile_links_contract.json). A reply that omits the links it was sent, returns null, or returns
// a different list confirms nothing. These tests run the save function itself, with a synthetic reply.
const OLD_LINK = { kind: "website", label: null, url: "https://old.example.test" };
const LINK_SENT = [{ kind: "github", label: "", url: "https://github.com/ada" }];
const STORED_GITHUB = { kind: "github", label: null, url: "https://github.com/ada" };
const STORED_OTHER = { kind: "other", label: "Blog", url: "https://ada.dev" };

// Each reply below is a 200 that does not confirm a save that sent LINK_SENT (name "Ada Lovelace", contact "Paris").
const NOT_CONFIRMING_LINK_REPLIES = [
  ["has a null row where a link was sent", [null]],
  ["has a row that is a number", [42]],
  ["has a row that is text", ["https://github.com/ada"]],
  ["has a row with no address", [{ kind: "github", label: null }]],
  ["stores a link kind the server does not know", [{ kind: "twitter", label: null, url: "https://github.com/ada" }]],
  ["stores a link that is not a web address", [{ kind: "github", label: null, url: "javascript:alert(1)" }]],
  ["stores a different address", [{ kind: "github", label: null, url: "https://github.com/grace" }]],
  ["stores a different kind for the same address", [{ kind: "website", label: null, url: "https://github.com/ada" }]],
  ["stores a label on a link that is not Other", [{ kind: "github", label: "Ada", url: "https://github.com/ada" }]],
  ["stores an empty list for a link that was sent", []],
  ["stores the same link twice", [STORED_GITHUB, STORED_GITHUB]],
  ["stores the links as text", "https://github.com/ada"],
  ["returns null for the links that were sent", null],
  ["omits the links that were sent", undefined],
];
for (const [label, links] of NOT_CONFIRMING_LINK_REPLIES) {
  test(`a save that sent a link is unconfirmed when the reply ${label}`, async () => {
    const w = world();
    await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [OLD_LINK] })));
    const before = w.state();
    const data = links === undefined ? { display_name: "Ada Lovelace", contact_line: "Paris" } : { display_name: "Ada Lovelace", contact_line: "Paris", links };
    w.sandbox.authedFetch = async () => replyOk(data);
    assert.deepStrictEqual(plain(await w.sandbox.saveProfileBasics("Ada Lovelace", "Paris", LINK_SENT)), { ok: false, unconfirmed: true, message: HEADER_SAVE_NOT_CONFIRMED });
    assert.deepStrictEqual(w.state(), before, "the saved header and links are not changed");
  });
}

test("a reply that stores a link as the server normalizes it confirms the save and shows the stored list", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [OLD_LINK] })));
  w.sandbox.authedFetch = async () => replyOk({ display_name: "Ada Lovelace", contact_line: "Paris", links: [STORED_GITHUB] });
  assert.deepStrictEqual(plain(await w.sandbox.saveProfileBasics("Ada Lovelace", "Paris", [{ kind: " GitHub ", label: "Ignored", url: " github.com/ada " }])), { ok: true });
  assert.deepStrictEqual(w.state().links, [STORED_GITHUB]);
});

test("a duplicate the server removes, and a valid clear, both confirm the save", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [OLD_LINK] })));
  w.sandbox.authedFetch = async () => replyOk({ display_name: "Ada Lovelace", contact_line: "Paris", links: [STORED_GITHUB] });
  assert.deepStrictEqual(plain(await w.sandbox.saveProfileBasics("Ada Lovelace", "Paris", [LINK_SENT[0], { kind: "github", label: "", url: "github.com/ada" }])), { ok: true });
  assert.deepStrictEqual(w.state().links, [STORED_GITHUB]);
  w.sandbox.authedFetch = async () => replyOk({ display_name: "Ada Lovelace", contact_line: "Paris", links: [] });
  assert.deepStrictEqual(plain(await w.sandbox.saveProfileBasics("Ada Lovelace", "Paris", [{ kind: "github", label: "", url: "  " }])), { ok: true });
  assert.deepStrictEqual(w.state().links, []);
});

test("when no links were sent, a well-formed list the reply returns is applied as the saved links", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [OLD_LINK] })));
  w.sandbox.authedFetch = async () => replyOk({ display_name: "Ada Lovelace", contact_line: "Paris", links: [STORED_OTHER] });
  assert.deepStrictEqual(plain(await w.sandbox.saveProfileBasics("Ada Lovelace", "Paris", null)), { ok: true });
  assert.deepStrictEqual(w.state().links, [STORED_OTHER]);
});

const MALFORMED_LINKS_WITHOUT_A_SEND = [
  ["a null row", [null]],
  ["a link kind the server does not know", [{ kind: "twitter", label: null, url: "https://x.example.test" }]],
  ["a link that is not a web address", [{ kind: "website", label: null, url: "javascript:alert(1)" }]],
  ["a label that is not text", [{ kind: "other", label: 5, url: "https://ada.dev" }]],
];
for (const [label, links] of MALFORMED_LINKS_WITHOUT_A_SEND) {
  test(`when no links were sent, a reply whose links include ${label} confirms nothing and applies nothing`, async () => {
    const w = world();
    await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [OLD_LINK] })));
    const before = w.state();
    w.sandbox.authedFetch = async () => replyOk({ display_name: "Ada Lovelace", contact_line: "Paris", links });
    assert.deepStrictEqual(plain(await w.sandbox.saveProfileBasics("Ada Lovelace", "Paris", null)), { ok: false, unconfirmed: true, message: HEADER_SAVE_NOT_CONFIRMED });
    assert.deepStrictEqual(w.state(), before);
  });
}

test("a page locked while a save that sent links is pending shows nothing, even when the reply is malformed", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [OLD_LINK] })));
  w.sandbox.authedFetch = async () => { w.lock.locked = true; return replyOk({ display_name: "Ada Lovelace", contact_line: "Paris", links: [null] }); };
  assert.deepStrictEqual(plain(await w.sandbox.saveProfileBasics("Ada Lovelace", "Paris", LINK_SENT)), { ok: false, stale: true });
  assert.deepStrictEqual(w.state().links, [OLD_LINK]);
});
