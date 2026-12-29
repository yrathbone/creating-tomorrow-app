// Layout reply confirmation (#562). A save or load of the preferred resume layout confirms a layout only when the reply names one of the three
// layouts. A 200 reply that names none (for example {} or {layout: "not-a-layout"}) confirms nothing: the saved default, the menu's own choice and
// the editor stay as they were, the person is told the layout is not confirmed, and nothing is sent again. Runs the real resumeLayout.js and
// profileBasics.js in one bare VM with a small synthetic DOM and an authedFetch whose replies the test resolves by hand. Synthetic data only;
// no browser and no network.  Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const JS = path.join(__dirname, "..", "..", "..", "frontend", "career", "js");
const layoutSource = fs.readFileSync(path.join(JS, "resumeLayout.js"), "utf8");
const profileSource = fs.readFileSync(path.join(JS, "profileBasics.js"), "utf8");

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
  // A person types: the value changes and the input event follows. A script's own write changes only the value. (Not named `type`:
  // the module sets input.type = "text" on the link inputs.)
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
  prepend(node) { node.detach(); node.parent = this; this.children.unshift(node); }
  before(node) { this.insertBeside(node, 0); }
  after(node) { this.insertBeside(node, 1); }
  insertBeside(node, offset) {
    node.detach();
    node.parent = this.parent;
    this.parent.children.splice(this.parent.children.indexOf(this) + offset, 0, node);
  }
  remove() { this.detach(); }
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

// The "Your resume header" form as the page has it: the inputs, the links field with its list and controls, the layout choice,

// The "Your resume header" form (with its layout menu) and one Resumes Built card: a menu and its "Make default" button, as history.js draws them.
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

const replyOk = (data) => ({ ok: true, status: 200, json: async () => data });
const profile = (over = {}) => ({ display_name: null, contact_line: null, links: null, headline: null, summary: null, ...over });
const SAVED_ADA = profile({ display_name: "Ada", contact_line: "London" });
const flush = () => new Promise((resolve) => setImmediate(resolve));
// Objects made inside the VM have another realm's prototypes; a JSON copy compares as the plain object it is.
const plain = (value) => JSON.parse(JSON.stringify(value));

// Each shape of a 200 reply that names no layout this page knows.
const MALFORMED_BODIES = [{}, { layout: "not-a-layout" }, { layout: null }, { layout: "Modern" }, null];

const HEADER_NOT_CONFIRMED = "Saved. Layout: not confirmed. The reply from the server did not name a layout, so the layout you chose here is not confirmed as saved. Check Preferred Resume Layout, then press Save to send it again.";
const HEADER_OVERTAKEN = "Saved. Layout: not confirmed. A newer default was saved first, so the layout you chose here is not saved. Check Preferred Resume Layout, then press Save to send it again.";
// (#577) Copy changed: a reply that names no layout does not show that the saved default is unchanged, so it says it may or may not have changed.
const BUTTON_NOT_CONFIRMED = "The reply from the server did not name a layout, so this layout is not confirmed as saved. Your saved default may or may not have changed. Check the menu, then press Make default to try again.";
const BUTTON_OVERTAKEN = "A newer default was saved first, so this save is not confirmed. Check the menu, then press Make default to save it.";
const BUTTON_SAVED = "Saved. Your resumes will start on Classic from now on.";

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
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
    preferred: () => vm.runInContext("preferredResumeLayout", sandbox),
    markMenu: (menu) => { sandbox.menu = menu; vm.runInContext("layoutChosenMenus.add(menu)", sandbox); },
    menuMarked: (menu) => { sandbox.menu = menu; return vm.runInContext("layoutChosenMenus.has(menu)", sandbox); },
    submit: () => Promise.all(el("profile-basics-form").dispatch("submit")),
  };
}

async function loadHeader(w, data) {
  const pending = w.sandbox.loadProfileBasics();
  w.replies[w.replies.length - 1].resolve(replyOk(data));
  await pending;
}

// A header Save that also saves the layout: the header reply (request 1 after the load), then the layout reply `layoutReply`.
async function headerSaveWithLayout(w, layoutReply) {
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  w.replies[2].resolve(layoutReply);
  await save;
}

// "Make default" on the card's menu, with the menu set to `menuValue`. Its layout request is the latest one sent.
async function makeDefault(w, menuValue, layoutReply) {
  w.el("resume-card-layout").value = menuValue;
  const pending = Promise.all(w.doc.layoutButtons[0].dispatch("click"));
  w.replies[w.replies.length - 1].resolve(layoutReply);
  await pending;
  return w.doc.layoutButtons[0];
}

// ---- A header Save whose layout reply names no layout ----

for (const body of MALFORMED_BODIES) {
  test(`a header Save whose layout reply is ${JSON.stringify(body)} keeps the saved default, the menu choice and the editor (#562)`, async () => {
    const w = world("modern");
    await loadHeader(w, SAVED_ADA);
    w.el("profile-resume-layout").value = "classic"; // the menu asks for Classic; the saved default is Modern
    await headerSaveWithLayout(w, replyOk(body));
    assert.strictEqual(w.el("profile-basics-msg").textContent, HEADER_NOT_CONFIRMED);
    assert.strictEqual(w.preferred(), "modern", "the confirmed default is not replaced");
    assert.strictEqual(w.el("profile-resume-layout").value, "classic", "the choice stays on the menu for the next Save");
    assert.deepStrictEqual(w.editorOpenings, [], "the editor stays open over the unconfirmed layout");
    assert.strictEqual(w.el("profile-basics-save-btn").disabled, false);
    assert.strictEqual(w.layoutRequests().length, 1, "the layout is not sent again automatically");
    assert.strictEqual(w.requests.length, 3, "one load, one header save and one layout save");
  });
}

test("after a layout reply names no layout, the next Save sends the layout again, and a confirmed reply then closes the editor (#562)", async () => {
  const w = world("modern");
  await loadHeader(w, SAVED_ADA);
  w.el("profile-resume-layout").value = "classic";
  await headerSaveWithLayout(w, replyOk({}));
  const second = w.submit();
  w.replies[3].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  w.replies[4].resolve(replyOk({ layout: "classic" }));
  await second;
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.strictEqual(w.preferred(), "classic");
  assert.deepStrictEqual(w.editorOpenings, [false]);
  assert.strictEqual(w.layoutRequests().length, 2, "the second Save sent the layout once");
});

test("control: a header Save whose layout reply names the layout asked for says Saved and closes the editor (#562)", async () => {
  const w = world("modern");
  await loadHeader(w, SAVED_ADA);
  w.el("profile-resume-layout").value = "classic";
  await headerSaveWithLayout(w, replyOk({ layout: "classic" }));
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.strictEqual(w.preferred(), "classic");
  assert.deepStrictEqual(w.editorOpenings, [false]);
});

test("control: a header Save whose layout reply names a newer default is still reported as overtaken, and the editor stays open (#558)", async () => {
  const w = world("modern");
  await loadHeader(w, SAVED_ADA);
  w.el("profile-resume-layout").value = "classic";
  await headerSaveWithLayout(w, replyOk({ layout: "traditional" }));
  assert.strictEqual(w.el("profile-basics-msg").textContent, HEADER_OVERTAKEN);
  assert.strictEqual(w.preferred(), "traditional");
  assert.deepStrictEqual(w.editorOpenings, []);
});

// ---- "Make default" on a Resumes Built card ----

for (const body of MALFORMED_BODIES) {
  test(`Make default whose reply is ${JSON.stringify(body)} is not reported as saved, and the saved default is unchanged (#562)`, async () => {
    const w = world("modern");
    const button = await makeDefault(w, "classic", replyOk(body));
    const msg = w.el("resume-card-msg");
    assert.strictEqual(msg.textContent, BUTTON_NOT_CONFIRMED);
    assert.strictEqual(msg.hidden, false);
    assert.strictEqual(w.preferred(), "modern");
    assert.strictEqual(button.disabled, false);
    assert.strictEqual(w.layoutRequests().length, 1, "the save is sent once");
  });
}

test("control: Make default whose reply names the layout asked for says Saved and sets the default (#562)", async () => {
  const w = world("modern");
  await makeDefault(w, "classic", replyOk({ layout: "classic" }));
  assert.strictEqual(w.el("resume-card-msg").textContent, BUTTON_SAVED);
  assert.strictEqual(w.preferred(), "classic");
});

test("control: Make default whose reply names a different layout is still reported as not confirmed (#556)", async () => {
  const w = world("modern");
  await makeDefault(w, "classic", replyOk({ layout: "traditional" }));
  assert.strictEqual(w.el("resume-card-msg").textContent, BUTTON_OVERTAKEN);
  assert.strictEqual(w.preferred(), "traditional");
});

// ---- savePreferredLayout ----

for (const body of MALFORMED_BODIES) {
  test(`savePreferredLayout whose reply is ${JSON.stringify(body)} confirms nothing: the default and the menu's own choice stay (#562)`, async () => {
    const w = world("modern");
    const menu = w.el("resume-card-layout");
    menu.value = "classic";
    w.markMenu(menu);
    const pending = w.sandbox.savePreferredLayout("classic", menu);
    w.replies[0].resolve(replyOk(body));
    const result = await pending;
    assert.deepStrictEqual(plain(result), { ok: false, unconfirmed: true, message: BUTTON_NOT_CONFIRMED });
    assert.strictEqual(w.preferred(), "modern");
    assert.strictEqual(w.menuMarked(menu), true, "the menu still shows the person's own choice");
    assert.strictEqual(w.layoutRequests().length, 1);
  });
}

test("a malformed reply to an older save confirms nothing, and the newer save that follows it is the one that stands (#562, #574)", async () => {
  const w = world("classic");
  const older = w.sandbox.savePreferredLayout("modern", null); // replies[0]
  const newer = w.sandbox.savePreferredLayout("traditional", null); // sent only after the older one is answered (#574)
  assert.strictEqual(w.replies.length, 1, "the newer save waits for the older one");
  w.replies[0].resolve(replyOk({}));
  const result = await older;
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.unconfirmed, true);
  assert.strictEqual(w.preferred(), "classic");
  await new Promise((resolve) => setImmediate(resolve));
  w.replies[1].resolve(replyOk({ layout: "traditional" }));
  assert.deepStrictEqual(plain(await newer), { ok: true, layout: "traditional" });
  assert.strictEqual(w.preferred(), "traditional");
});

test("a malformed layout reply that lands after the page was locked changes nothing and is reported to no one (#562)", async () => {
  const w = world("modern");
  const pending = w.sandbox.savePreferredLayout("classic", null);
  w.lock.locked = true;
  w.replies[0].resolve(replyOk({}));
  assert.deepStrictEqual(plain(await pending), { ok: false, stale: true });
  assert.strictEqual(w.preferred(), "modern");
});

// ---- loadResumeLayoutPreference ----

for (const body of MALFORMED_BODIES) {
  test(`loading the saved layout whose reply is ${JSON.stringify(body)} keeps the confirmed default (#562)`, async () => {
    const w = world("modern");
    const pending = w.sandbox.loadResumeLayoutPreference();
    w.replies[0].resolve(replyOk(body));
    await pending;
    assert.strictEqual(w.preferred(), "modern");
  });
}

test("control: loading the saved layout that names a layout applies it (#562)", async () => {
  const w = world("modern");
  const pending = w.sandbox.loadResumeLayoutPreference();
  w.replies[0].resolve(replyOk({ layout: "traditional" }));
  await pending;
  assert.strictEqual(w.preferred(), "traditional");
});
