// Resume-header draft protection (#548). In the My Career "Your resume header" form, the name, the city, phone and email, and the
// link rows keep what the person typed through delayed, repeated and failed loads, a save in flight, and a closed account.
// Runs the real frontend/career/js/profileBasics.js in a bare VM with a small synthetic DOM, a stub authedFetch whose replies the
// test resolves or rejects by hand, and stand-ins for the editor, the status strip and the layout save. Synthetic data only; no
// browser and no network.  Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career", "js");
const source = fs.readFileSync(path.join(FRONTEND, "profileBasics.js"), "utf8");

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
// the Save button, and the status line.
function makeDocument() {
  const body = new El("body", null);
  const doc = {
    body,
    activeElement: null,
    byId: {},
    getElementById(id) { return this.byId[id] || null; },
    createElement(tag) { return new El(tag, doc); },
    querySelectorAll(selector) { return select(body, selector); },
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
  const field = make("div", "profile-links-field", form);
  make("div", "profile-links-list", field);
  make("p", "profile-links-more", field);
  make("button", "profile-link-add-btn", field);
  make("p", "profile-links-hint", field);
  make("select", "profile-resume-layout", form).value = "classic";
  make("button", "profile-basics-save-btn", form);
  make("span", "profile-basics-msg", form, { hidden: true });
  return doc;
}

const profile = (over = {}) => ({ display_name: null, contact_line: null, links: null, headline: null, summary: null, ...over });
const replyOk = (data) => ({ ok: true, status: 200, json: async () => data });
const replyFail = (status, data) => ({ ok: false, status, json: async () => data });

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function world() {
  const doc = makeDocument();
  const requests = [];
  const replies = [];
  const lock = { locked: false }; // stands in for login.js pageIsLocked()
  const layoutSaves = [];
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
    preferredResumeLayout: "classic",
    savePreferredLayout: async (layout) => { layoutSaves.push(layout); return { ok: true, layout }; },
    setProfileEditorOpen: (open) => { editorOpenings.push(open); },
    renderProfileStatus: () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  const el = (id) => doc.getElementById(id);
  const rows = () => doc.querySelectorAll("#profile-links-list .profile-link-row");
  return {
    sandbox, doc, el, rows, requests, replies, lock, layoutSaves, editorOpenings,
    state: () => JSON.parse(JSON.stringify(vm.runInContext("profileBasics", sandbox))),
    rowValues: () => rows().map((r) => ({
      kind: r.querySelector(".profile-link-kind").value,
      label: r.querySelector(".profile-link-label").value,
      url: r.querySelector(".profile-link-url").value,
    })),
    addLink: () => { el("profile-link-add-btn").click(); const all = rows(); return all[all.length - 1]; },
    removeLink: (index) => rows()[index].querySelector(".profile-link-remove").click(),
    submit: () => Promise.all(el("profile-basics-form").dispatch("submit")),
  };
}

// Starts one page load and answers its request with `reply` (a reply object, or an Error to reject), then waits for the load.
async function loadNow(w, reply) {
  const pending = w.sandbox.loadProfileBasics();
  const request = w.replies[w.replies.length - 1];
  if (reply instanceof Error) request.reject(reply);
  else request.resolve(reply);
  await pending;
}

const SAVED_LINK = { kind: "linkedin", label: "", url: "https://linkedin.example.test/ada" };
const SECOND_LINK = { kind: "website", label: "", url: "https://site.example.test" };

test("a delayed first load does not replace a name typed while it runs; an untouched field takes its saved value", async () => {
  const w = world();
  const pending = w.sandbox.loadProfileBasics();
  w.el("profile-display-name").typeIn("Ada Typed");
  w.replies[0].resolve(replyOk(profile({ display_name: "Ada Saved", contact_line: "London | 555-0100" })));
  await pending;
  assert.strictEqual(w.el("profile-display-name").value, "Ada Typed");
  assert.strictEqual(w.el("profile-city").value, "London");
  assert.strictEqual(w.el("profile-phone").value, "555-0100");
});

test("city, phone and email are kept one by one: typed text stays, a deliberate blank stays, and the others fill in", async () => {
  const w = world();
  const pending = w.sandbox.loadProfileBasics();
  w.el("profile-city").typeIn("Chicago");
  w.el("profile-email").typeIn("");
  w.replies[0].resolve(replyOk(profile({ contact_line: "London | 555-0100 | ada@example.test" })));
  await pending;
  assert.strictEqual(w.el("profile-city").value, "Chicago");
  assert.strictEqual(w.el("profile-phone").value, "555-0100");
  assert.strictEqual(w.el("profile-email").value, "", "a deliberate blank is not refilled");
});

test("a repeated load keeps typed text and link edits, and refreshes the fields the person has not touched", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [SAVED_LINK] })));
  w.el("profile-display-name").typeIn("Ada Lovelace");
  w.addLink().querySelector(".profile-link-url").typeIn("https://portfolio.example.test/ada");
  const second = w.sandbox.loadProfileBasics();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada L.", contact_line: "Paris", links: [SECOND_LINK] })));
  await second;
  assert.strictEqual(w.el("profile-display-name").value, "Ada Lovelace");
  assert.strictEqual(w.el("profile-city").value, "Paris");
  assert.deepStrictEqual(w.rowValues(), [
    SAVED_LINK,
    { kind: "linkedin", label: "", url: "https://portfolio.example.test/ada" },
  ]);
});

test("a name the person cleared stays empty on a repeated load", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada" })));
  w.el("profile-display-name").typeIn("");
  await loadNow(w, replyOk(profile({ display_name: "Ada" })));
  assert.strictEqual(w.el("profile-display-name").value, "", "the intentional blank is kept");
});

test("a link row the person added and left without an address is kept on a repeated load", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ contact_line: "London", links: [] })));
  w.addLink();
  await loadNow(w, replyOk(profile({ contact_line: "London", links: [] })));
  assert.strictEqual(w.rows().length, 1);
  assert.strictEqual(w.rowValues()[0].url, "");
});

test("removing a link is the person's edit: a repeated load does not bring it back", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ links: [SAVED_LINK, SECOND_LINK] })));
  w.removeLink(0);
  await loadNow(w, replyOk(profile({ links: [SAVED_LINK, SECOND_LINK] })));
  assert.deepStrictEqual(w.rowValues(), [SECOND_LINK]);
});

test("a link list the server did not send (migration not applied) does not clear the links being edited", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ links: [SAVED_LINK] })));
  w.rows()[0].querySelector(".profile-link-url").typeIn("https://edited.example.test");
  await loadNow(w, replyOk(profile({ display_name: "Ada" })));
  assert.strictEqual(w.rows().length, 1);
  assert.strictEqual(w.rowValues()[0].url, "https://edited.example.test");
  assert.strictEqual(w.el("profile-links-field").hidden, false);
});

test("without any link edit, a link list the server did not send keeps the links field hidden", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada" })));
  assert.strictEqual(w.el("profile-links-field").hidden, true);
  assert.strictEqual(w.rows().length, 0);
});

test("a failed load does not erase a name typed while it ran, and is not shown as a failed save", async () => {
  const w = world();
  const pending = w.sandbox.loadProfileBasics();
  w.el("profile-display-name").typeIn("Ada Typed");
  w.replies[0].reject(new Error("offline"));
  await assert.doesNotReject(pending);
  assert.strictEqual(w.el("profile-display-name").value, "Ada Typed");
  assert.strictEqual(w.el("profile-basics-msg").hidden, true);
});

test("after a failed load, the same account's next load fills what was not typed and keeps what was", async () => {
  const w = world();
  await loadNow(w, new Error("offline"));
  w.el("profile-display-name").typeIn("Ada Typed");
  await loadNow(w, replyOk(profile({ display_name: "Ada Saved", contact_line: "London | 555-0100" })));
  assert.strictEqual(w.el("profile-display-name").value, "Ada Typed");
  assert.strictEqual(w.el("profile-city").value, "London");
  assert.strictEqual(w.el("profile-phone").value, "555-0100");
});

test("a failed load after the page was closed for another account shows nothing and erases nothing", async () => {
  const w = world();
  const pending = w.sandbox.loadProfileBasics();
  w.el("profile-display-name").typeIn("Ada Typed");
  w.lock.locked = true;
  w.replies[0].reject(new Error("account changed"));
  await pending;
  assert.strictEqual(w.el("profile-display-name").value, "Ada Typed");
  assert.strictEqual(w.state().display_name, null);
});

test("an older load reply that arrives after a newer one does not replace the header", async () => {
  const w = world();
  const older = w.sandbox.loadProfileBasics();
  const newer = w.sandbox.loadProfileBasics();
  w.replies[1].resolve(replyOk(profile({ display_name: "Newer", contact_line: "Paris" })));
  await newer;
  w.replies[0].resolve(replyOk(profile({ display_name: "Older", contact_line: "London" })));
  await older;
  assert.strictEqual(w.el("profile-display-name").value, "Newer");
  assert.strictEqual(w.el("profile-city").value, "Paris");
  assert.strictEqual(w.state().display_name, "Newer");
});

test("a load that began before a save does not revert the saved name when it arrives after the save", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Old Name", contact_line: "London" })));
  const stale = w.sandbox.loadProfileBasics(); // replies[1], answered after the save
  w.el("profile-display-name").typeIn("New Name");
  const save = w.submit(); // replies[2]
  w.replies[2].resolve(replyOk(profile({ display_name: "New Name", contact_line: "London" })));
  await save;
  w.replies[1].resolve(replyOk(profile({ display_name: "Old Name", contact_line: "London" })));
  await stale;
  assert.strictEqual(w.el("profile-display-name").value, "New Name");
  assert.strictEqual(w.state().display_name, "New Name");
});

test("a save reply keeps newer typing, says so, and leaves the editor open", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  w.el("profile-display-name").typeIn("Ada Lovelace");
  const save = w.submit(); // sends "Ada Lovelace" and "London"
  w.el("profile-city").typeIn("Paris"); // typed while the save runs
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada Lovelace", contact_line: "London" })));
  await save;
  assert.strictEqual(w.el("profile-display-name").value, "Ada Lovelace");
  assert.strictEqual(w.el("profile-city").value, "Paris", "the newer text is kept");
  assert.strictEqual(w.el("profile-basics-msg").textContent,
    "Saved. Your newer text is still in the box and is not saved yet.");
  assert.deepStrictEqual(w.editorOpenings, [], "the editor is not closed over unsaved text");
});

test("a save with nothing typed during it shows the saved values and closes the editor", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  w.el("profile-display-name").typeIn("Ada Lovelace");
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada Lovelace", contact_line: "London" })));
  await save;
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.strictEqual(w.el("profile-display-name").value, "Ada Lovelace");
  assert.deepStrictEqual(w.editorOpenings, [false]);
});

test("a failed save keeps everything typed, shows the error, sends nothing again, and leaves the editor open", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  w.el("profile-display-name").typeIn("Ada Lovelace");
  w.el("profile-resume-layout").value = "list";
  const save = w.submit();
  w.replies[1].resolve(replyFail(400, { detail: "Name is too long (200 characters max)." }));
  await save;
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Name is too long (200 characters max).");
  assert.strictEqual(w.el("profile-basics-msg").className, "hint error");
  assert.strictEqual(w.el("profile-display-name").value, "Ada Lovelace");
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, false);
  assert.deepStrictEqual(w.editorOpenings, []);
  assert.deepStrictEqual(w.layoutSaves, [], "the layout is not saved after a refused header save");
  assert.strictEqual(w.requests.length, 2, "one load and one save: nothing is resubmitted automatically");
});

test("a save reply for a closed account changes nothing, shows nothing, and does not save the layout", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  w.el("profile-display-name").typeIn("Ada Lovelace");
  w.el("profile-resume-layout").value = "list";
  const save = w.submit();
  w.lock.locked = true;
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada Lovelace", contact_line: "London" })));
  await save;
  assert.strictEqual(w.state().display_name, "Ada", "the reply is not applied");
  assert.strictEqual(w.el("profile-display-name").value, "Ada Lovelace");
  assert.strictEqual(w.el("profile-basics-msg").hidden, true);
  assert.deepStrictEqual(w.layoutSaves, []);
  assert.deepStrictEqual(w.editorOpenings, []);
});

test("a re-render while a header save runs does not change the form", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [SAVED_LINK] })));
  w.el("profile-display-name").typeIn("Ada Lovelace");
  w.addLink().querySelector(".profile-link-url").typeIn("https://portfolio.example.test/ada");
  const save = w.submit();
  w.sandbox.renderProfileBasicsForm(); // what reopening the editor does
  assert.strictEqual(w.el("profile-display-name").value, "Ada Lovelace");
  assert.strictEqual(w.rows().length, 2);
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada Lovelace", contact_line: "London", links: [SAVED_LINK] })));
  await save;
});

test("reopening the editor keeps typed text and unsaved link edits", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [SAVED_LINK] })));
  w.el("profile-display-name").typeIn("Ada Typed");
  w.addLink().querySelector(".profile-link-url").typeIn("https://portfolio.example.test/ada");
  w.sandbox.renderProfileBasicsForm();
  assert.strictEqual(w.el("profile-display-name").value, "Ada Typed");
  assert.strictEqual(w.rows().length, 2);
  assert.strictEqual(w.rowValues()[1].url, "https://portfolio.example.test/ada");
});

test("a blank link row the person added survives a save, and the save sends only rows with an address", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [SAVED_LINK] })));
  w.addLink();
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London", links: [SAVED_LINK] })));
  await save;
  assert.deepStrictEqual(JSON.parse(w.requests[1].opts.body).links, [SAVED_LINK]);
  assert.strictEqual(w.rows().length, 2, "the blank row is still there after the save");
  assert.strictEqual(w.rowValues()[1].url, "");
});

test("links changed during a save keep the newer text, and the editor stays open", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [SAVED_LINK] })));
  const save = w.submit();
  w.rows()[0].querySelector(".profile-link-url").typeIn("https://newer.example.test");
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London", links: [SAVED_LINK] })));
  await save;
  assert.deepStrictEqual(w.rowValues(), [{ kind: "linkedin", label: "", url: "https://newer.example.test" }]);
  assert.match(w.el("profile-basics-msg").textContent, /Your newer text is still in the box/);
  assert.deepStrictEqual(w.editorOpenings, []);
});

test("the link limit holds at five rows, and the save sends the trimmed fields with blank meaning none", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ links: [] })));
  for (let i = 0; i < 5; i += 1) {
    const row = w.addLink();
    if (i < 4) row.querySelector(".profile-link-url").typeIn(`https://site${i}.example.test`);
  }
  assert.strictEqual(w.el("profile-link-add-btn").disabled, true, "Add is off at five rows");
  w.el("profile-display-name").typeIn("  Ada Lovelace  ");
  w.el("profile-city").typeIn("   ");
  w.el("profile-phone").typeIn("555-0100");
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada Lovelace", contact_line: "555-0100" })));
  await save;
  const body = JSON.parse(w.requests[1].opts.body);
  assert.deepStrictEqual(body, {
    display_name: "Ada Lovelace",
    contact_line: "555-0100",
    links: [0, 1, 2, 3].map((i) => ({ kind: "linkedin", label: "", url: `https://site${i}.example.test` })),
  });
  assert.strictEqual(w.requests[1].opts.method, "PUT");
  assert.strictEqual(w.requests[1].url, "/api/career/profile");
});

test("focus stays in the field being typed when a load or a save reply lands, and Add a link moves focus to the new address", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [] })));
  w.el("profile-display-name").focus();
  w.el("profile-display-name").typeIn("Ada Lovelace");
  const load = w.sandbox.loadProfileBasics();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "Paris", links: [] })));
  await load;
  assert.strictEqual(w.doc.activeElement, w.el("profile-display-name"));
  const save = w.submit();
  w.replies[2].resolve(replyOk(profile({ display_name: "Ada Lovelace", contact_line: "Paris", links: [] })));
  await save;
  assert.strictEqual(w.doc.activeElement, w.el("profile-display-name"));
  const row = w.addLink();
  assert.strictEqual(w.doc.activeElement, row.querySelector(".profile-link-url"));
});
