// Resume-header draft protection (#548) and the save completion across the layout save (#550). In the My Career "Your resume header"
// form, the name, the city, phone and email, and the link rows keep what the person typed through delayed, repeated and failed loads,
// a save in flight, and a closed account. A Save that also saves the layout keeps the newer text and an honest status through that await.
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
// The pure layout helpers from resumeLayout.js (the layout names, normalizeResumeLayout and the layout messages), read from the page's own
// source. Everything before the "Every menu marked" comment is pure (no DOM), so the test runs the real normalizer (#558).
const layoutSource = fs.readFileSync(path.join(FRONTEND, "resumeLayout.js"), "utf8");
const layoutHelpers = layoutSource.slice(layoutSource.indexOf("const RESUME_LAYOUT_NAMES"), layoutSource.indexOf("// Every menu marked"));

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

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function world(opts = {}) {
  const doc = makeDocument();
  const requests = [];
  const replies = [];
  const lock = { locked: false }; // stands in for login.js pageIsLocked()
  const layoutSaves = [];
  const layoutReplies = []; // with opts.deferLayout, each layout save waits for the test to answer it (#550)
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
    savePreferredLayout: (layout) => {
      layoutSaves.push(layout);
      if (!opts.deferLayout) return Promise.resolve({ ok: true, layout });
      const reply = deferred();
      layoutReplies.push(reply);
      return reply.promise;
    },
    setProfileEditorOpen: (open) => { editorOpenings.push(open); },
    renderProfileStatus: () => {},
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(layoutHelpers, sandbox);
  vm.runInContext(source, sandbox);
  const el = (id) => doc.getElementById(id);
  const rows = () => doc.querySelectorAll("#profile-links-list .profile-link-row");
  return {
    sandbox, doc, el, rows, requests, replies, lock, layoutSaves, layoutReplies, editorOpenings,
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
// What a save reply carries for SAVED_LINK: clean_profile_links stores label null for a link that is not Other (#564). The load replies above
// keep label "", which only the form uses; no save reply returns "".
const STORED_SAVED_LINK = { ...SAVED_LINK, label: null };

test("a delayed first load does not replace a name typed while it runs; an untouched field takes its saved value", async () => {
  const w = world();
  const pending = w.sandbox.loadProfileBasics();
  w.el("profile-display-name").typeIn("Ada Typed");
  w.replies[0].resolve(replyOk(profile({ display_name: "Ada Saved", ...boxes({ city: "London", phone: "555-0100" }) })));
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
  // #668: the boxes come from a confirmed reply. An unconfirmed line is never split into the boxes by position.
  w.replies[0].resolve(replyOk(profile({ ...boxes({ city: "London", phone: "555-0100", email: "ada@example.test" }) })));
  await pending;
  assert.strictEqual(w.el("profile-city").value, "Chicago");
  assert.strictEqual(w.el("profile-phone").value, "555-0100");
  assert.strictEqual(w.el("profile-email").value, "", "a deliberate blank is not refilled");
});

test("a repeated load keeps typed text and link edits, and refreshes the fields the person has not touched", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", ...boxes({ city: "London" }), links: [SAVED_LINK] })));
  w.el("profile-display-name").typeIn("Ada Lovelace");
  w.addLink().querySelector(".profile-link-url").typeIn("https://portfolio.example.test/ada");
  const second = w.sandbox.loadProfileBasics();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada L.", ...boxes({ city: "Paris" }), links: [SECOND_LINK] })));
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
  await loadNow(w, replyOk(profile({ display_name: "Ada Saved", ...boxes({ city: "London", phone: "555-0100" }) })));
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
  w.replies[1].resolve(replyOk(profile({ display_name: "Newer", ...boxes({ city: "Paris" }) })));
  await newer;
  w.replies[0].resolve(replyOk(profile({ display_name: "Older", ...boxes({ city: "London" }) })));
  await older;
  assert.strictEqual(w.el("profile-display-name").value, "Newer");
  assert.strictEqual(w.el("profile-city").value, "Paris");
  assert.strictEqual(w.state().display_name, "Newer");
});

test("a load that began before a save does not revert the saved name when it arrives after the save", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Old Name", ...boxes({ city: "London" }) })));
  const stale = w.sandbox.loadProfileBasics(); // replies[1], answered after the save
  w.el("profile-display-name").typeIn("New Name");
  const save = w.submit(); // replies[2]
  w.replies[2].resolve(replyOk(profile({ display_name: "New Name", ...boxes({ city: "London" }) })));
  await save;
  w.replies[1].resolve(replyOk(profile({ display_name: "Old Name", ...boxes({ city: "London" }) })));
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
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, true, "Save stays off on a locked page (#550)");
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
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London", links: [STORED_SAVED_LINK] })));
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
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London", links: [STORED_SAVED_LINK] })));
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
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada Lovelace", ...boxes({ phone: "555-0100" }) })));
  await save;
  const body = JSON.parse(w.requests[1].opts.body);
  assert.deepStrictEqual(body, {
    display_name: "Ada Lovelace",
    contact_line: "555-0100",
    contact_city: "",
    contact_phone: "555-0100",
    contact_email: "",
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

// ---- Save completion across the layout save (#550) ----
// A Save that also saves the preferred layout awaits two requests. With deferLayout the test holds the layout save open, so typing, a
// load, a lock or a reply can land inside that await. flush() lets the submit handler reach the layout save before the test answers it.
const flush = () => new Promise((resolve) => setImmediate(resolve));
const NEWER_SAVED_MSG = "Saved. Your newer text is still in the box and is not saved yet.";
const SAVED_ADA = profile({ display_name: "Ada", contact_line: "London" });

test("text typed in the name during the layout save is kept, reported as unsaved, and keeps the editor open", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-resume-layout").value = "list";
  const save = w.submit(); // the header request is replies[1]
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  assert.strictEqual(w.layoutSaves.length, 1, "the layout save is running");
  w.el("profile-display-name").typeIn("Ada Lovelace"); // typed while the layout save runs
  w.layoutReplies[0].resolve({ ok: true, layout: "list" });
  await save;
  assert.strictEqual(w.el("profile-display-name").value, "Ada Lovelace");
  assert.strictEqual(w.el("profile-basics-msg").textContent, NEWER_SAVED_MSG);
  assert.deepStrictEqual(w.editorOpenings, [], "the editor is not closed over unsaved text");
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, false);
});

test("a link edited during the layout save keeps the newer text and the editor open", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [SAVED_LINK] })));
  w.el("profile-resume-layout").value = "list";
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London", links: [STORED_SAVED_LINK] })));
  await flush();
  w.rows()[0].querySelector(".profile-link-url").typeIn("https://newer.example.test");
  w.layoutReplies[0].resolve({ ok: true, layout: "list" });
  await save;
  assert.strictEqual(w.el("profile-basics-msg").textContent, NEWER_SAVED_MSG);
  assert.deepStrictEqual(w.rowValues(), [{ kind: "linkedin", label: "", url: "https://newer.example.test" }]);
  assert.deepStrictEqual(w.editorOpenings, []);
});

test("a name cleared during the layout save is a deliberate edit, not a saved blank", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-resume-layout").value = "list";
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  w.el("profile-display-name").typeIn("");
  w.layoutReplies[0].resolve({ ok: true, layout: "list" });
  await save;
  assert.strictEqual(w.el("profile-display-name").value, "");
  assert.strictEqual(w.el("profile-basics-msg").textContent, NEWER_SAVED_MSG);
  assert.deepStrictEqual(w.editorOpenings, []);
});

test("text typed back to the saved value during the layout save is no longer unsaved, and the editor closes", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-display-name").typeIn("Ada Lovelace");
  w.el("profile-resume-layout").value = "list";
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada Lovelace", contact_line: "London" })));
  await flush();
  w.el("profile-display-name").typeIn("Ada Lovelace X");
  w.el("profile-display-name").typeIn("Ada Lovelace");
  w.layoutReplies[0].resolve({ ok: true, layout: "list" });
  await save;
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.deepStrictEqual(w.editorOpenings, [false]);
});

test("a load that lands during the layout save keeps the typed name, and that text is still reported as unsaved", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-resume-layout").value = "list";
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  const load = w.sandbox.loadProfileBasics(); // replies[2], answered while the layout save still runs
  w.el("profile-display-name").typeIn("Ada Typed");
  w.replies[2].resolve(replyOk(profile({ display_name: "Ada Saved", contact_line: "London" })));
  await load;
  w.layoutReplies[0].resolve({ ok: true, layout: "list" });
  await save;
  assert.strictEqual(w.el("profile-display-name").value, "Ada Typed");
  assert.strictEqual(w.el("profile-basics-msg").textContent, NEWER_SAVED_MSG);
  assert.deepStrictEqual(w.editorOpenings, []);
});

test("the page locked for another account during the layout save shows nothing, closes nothing, and keeps Save off", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-display-name").typeIn("Ada Lovelace");
  w.el("profile-resume-layout").value = "list";
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada Lovelace", contact_line: "London" })));
  await flush();
  w.lock.locked = true;
  w.layoutReplies[0].resolve({ ok: true, layout: "list" });
  await save;
  assert.strictEqual(w.el("profile-basics-msg").hidden, true, "nothing from the old account is reported");
  assert.deepStrictEqual(w.editorOpenings, []);
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, true, "Save stays off on a locked page");
});

test("a refused layout save is reported beside the saved header, and the editor stays open so the message is seen", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-display-name").typeIn("Ada Lovelace");
  w.el("profile-resume-layout").value = "list";
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada Lovelace", contact_line: "London" })));
  await flush();
  w.layoutReplies[0].resolve({ ok: false, message: "Couldn’t save that right now." });
  await save;
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved. Layout: Couldn’t save that right now.");
  assert.strictEqual(w.el("profile-basics-msg").className, "hint mc-saved");
  assert.deepStrictEqual(w.editorOpenings, [], "the editor stays open over the layout message");
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, false);
  assert.strictEqual(w.el("profile-display-name").value, "Ada Lovelace");
});

test("after a refused layout save, a second Save sends the header and the layout once more, then settles", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-display-name").typeIn("Ada Lovelace");
  w.el("profile-resume-layout").value = "list";
  const first = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada Lovelace", contact_line: "London" })));
  await flush();
  w.layoutReplies[0].resolve({ ok: false, message: "Couldn’t save that right now." });
  await first;
  const again = w.submit();
  w.replies[2].resolve(replyOk(profile({ display_name: "Ada Lovelace", contact_line: "London" })));
  await flush();
  w.layoutReplies[1].resolve({ ok: true, layout: "list" });
  await again;
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.deepStrictEqual(w.editorOpenings, [false]);
  assert.strictEqual(w.requests.length, 3, "one load and one header save per Save tap, nothing replayed");
  assert.deepStrictEqual(w.layoutSaves, ["list", "list"]);
});

test("normal control: a save with a layout change and nothing typed says Saved and closes the editor", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-resume-layout").value = "list";
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  w.layoutReplies[0].resolve({ ok: true, layout: "list" });
  await save;
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, false);
  assert.deepStrictEqual(w.editorOpenings, [false]);
  assert.deepStrictEqual(w.layoutSaves, ["list"]);
});

test("a layout chosen during the header save is not made the default by that save: the save sends the layout as it began (#552)", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-resume-layout").value = "list";
  const save = w.submit();
  w.el("profile-resume-layout").value = "other"; // a newer menu choice, not yet saved
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  w.layoutReplies[0].resolve({ ok: true, layout: "list" });
  await save;
  assert.deepStrictEqual(w.layoutSaves, ["list"], "the save sent the layout chosen as it began");
  assert.strictEqual(w.el("profile-resume-layout").value, "other", "the newer choice stays on the menu");
});

test("a header save that fails in transit says it is not confirmed (#563), keeps the typed text, saves no layout, and is not sent again", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-display-name").typeIn("Ada Lovelace");
  w.el("profile-resume-layout").value = "list";
  const save = w.submit();
  w.replies[1].reject(new Error("The connection dropped."));
  await save;
  assert.strictEqual(w.el("profile-basics-msg").textContent, "We couldn’t confirm that your header was saved. What you typed is still here. Press Save to try again.", "a save that gets no reply has an unknown outcome, so the raw error text is not shown");
  assert.strictEqual(w.el("profile-basics-msg").className, "hint error");
  assert.strictEqual(w.el("profile-display-name").value, "Ada Lovelace");
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, false);
  assert.deepStrictEqual(w.layoutSaves, [], "no layout save after an unknown header outcome");
  assert.strictEqual(w.requests.length, 2, "nothing is sent again automatically");
  assert.strictEqual(w.state().display_name, "Ada", "the saved name is not changed by a reply that never came");
});

test("repeated taps on Save while a save runs send one request, not two", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-display-name").typeIn("Ada Lovelace");
  const first = w.submit();
  const second = w.submit(); // a repeated tap while Save is off
  const reply = replyOk(profile({ display_name: "Ada Lovelace", contact_line: "London" }));
  w.replies[1].resolve(reply);
  if (w.replies[2]) w.replies[2].resolve(reply); // only reached if a repeated tap sent a second save
  await Promise.all([first, second]);
  assert.strictEqual(w.requests.length, 2, "one load and one save: a repeated tap sends nothing");
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
});

// ---- The layout a header save asks for (#558) ----
// A Save that also sets the preferred layout is confirmed only by a reply that names the layout asked for. Each test drives a newer default
// or a newer menu choice through the header and layout awaits, with catalog layouts (classic, modern, traditional) and synthetic names.
// As the real layout save does, the test moves preferredResumeLayout when a save is applied, and sets it to a newer default when another save wins.
const OVERTAKEN_MSG = "Saved. Layout: not confirmed. A newer default was saved first, so the layout you chose here is not saved. Check Preferred Resume Layout, then press Save to send it again.";
const NEWER_LAYOUT_MSG = "Saved. Your newer layout choice is still in Preferred Resume Layout and is not saved yet.";

test("a layout reply overtaken by a newer default is not reported as saved, the editor stays open, and nothing is sent again (#558)", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-display-name").typeIn("Ada Lovelace");
  w.el("profile-resume-layout").value = "modern";
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada Lovelace", contact_line: "London" })));
  await flush();
  w.sandbox.preferredResumeLayout = "traditional"; // a newer default was saved first
  w.layoutReplies[0].resolve({ ok: true, layout: "traditional" }); // the reply names the newer default, not the layout asked for
  await save;
  assert.strictEqual(w.el("profile-basics-msg").textContent, OVERTAKEN_MSG);
  assert.deepStrictEqual(w.editorOpenings, [], "the editor stays open while the layout is unsaved");
  assert.strictEqual(w.el("profile-resume-layout").value, "modern", "the choice asked for stays on the menu for the person's next Save");
  assert.strictEqual(w.el("profile-display-name").value, "Ada Lovelace", "the header that did save keeps its text");
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, false);
  assert.deepStrictEqual(w.layoutSaves, ["modern"]);
  assert.strictEqual(w.requests.length, 2, "one load and one header save: the layout is not sent again automatically");
});

test("a layout chosen during the header save stays on the menu, is reported as unsaved, and the editor stays open (#558)", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-resume-layout").value = "modern";
  const save = w.submit();
  w.el("profile-resume-layout").choose("traditional"); // a newer menu choice while the header request is pending
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  w.sandbox.preferredResumeLayout = "modern"; // the save sent the layout as it began, and it is confirmed
  w.layoutReplies[0].resolve({ ok: true, layout: "modern" });
  await save;
  assert.deepStrictEqual(w.layoutSaves, ["modern"], "the save sent the layout chosen as it began");
  assert.strictEqual(w.el("profile-basics-msg").textContent, NEWER_LAYOUT_MSG);
  assert.deepStrictEqual(w.editorOpenings, []);
  assert.strictEqual(w.el("profile-resume-layout").value, "traditional", "the newer choice stays on the menu");
});

test("a layout chosen during the layout save stays on the menu, is reported as unsaved, and the editor stays open (#558)", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-resume-layout").value = "modern";
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  w.el("profile-resume-layout").choose("traditional"); // a newer menu choice while the layout request is pending
  w.sandbox.preferredResumeLayout = "modern";
  w.layoutReplies[0].resolve({ ok: true, layout: "modern" });
  await save;
  assert.strictEqual(w.el("profile-basics-msg").textContent, NEWER_LAYOUT_MSG);
  assert.deepStrictEqual(w.editorOpenings, []);
  assert.strictEqual(w.el("profile-resume-layout").value, "traditional");
});

test("a menu choice made during a header save that sends no layout change is reported as unsaved, and the editor stays open (#558)", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  const save = w.submit(); // the menu holds the saved default, so no layout save is sent
  w.el("profile-resume-layout").choose("modern");
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await save;
  assert.deepStrictEqual(w.layoutSaves, [], "no layout save was sent");
  assert.strictEqual(w.el("profile-basics-msg").textContent, NEWER_LAYOUT_MSG);
  assert.deepStrictEqual(w.editorOpenings, []);
  assert.strictEqual(w.el("profile-resume-layout").value, "modern");
});

test("control: a menu choice changed back to the layout the save sent is not newer, and the editor closes (#558)", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-resume-layout").value = "modern";
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  w.el("profile-resume-layout").choose("traditional");
  w.el("profile-resume-layout").choose("modern"); // back to what the save sends
  w.sandbox.preferredResumeLayout = "modern";
  w.layoutReplies[0].resolve({ ok: true, layout: "modern" });
  await save;
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.deepStrictEqual(w.editorOpenings, [false]);
});

test("control: a layout confirmed as asked, with nothing newer typed or chosen, says Saved and closes the editor (#558)", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-resume-layout").value = "traditional";
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  w.sandbox.preferredResumeLayout = "traditional";
  w.layoutReplies[0].resolve({ ok: true, layout: "traditional" });
  await save;
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.deepStrictEqual(w.editorOpenings, [false]);
  assert.deepStrictEqual(w.layoutSaves, ["traditional"]);
});

test("a page locked for another account while an overtaken layout reply lands shows nothing and closes nothing (#558)", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-resume-layout").value = "modern";
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  w.lock.locked = true;
  w.sandbox.preferredResumeLayout = "traditional";
  w.layoutReplies[0].resolve({ ok: true, layout: "traditional" });
  await save;
  assert.strictEqual(w.el("profile-basics-msg").hidden, true, "nothing from the old account is reported");
  assert.deepStrictEqual(w.editorOpenings, []);
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, true, "Save stays off on a locked page");
});

test("after an overtaken layout reply, the person's next Save sends the layout again, and a confirmed reply then closes the editor (#558)", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-resume-layout").value = "modern";
  const first = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  w.sandbox.preferredResumeLayout = "traditional";
  w.layoutReplies[0].resolve({ ok: true, layout: "traditional" });
  await first;
  assert.strictEqual(w.el("profile-basics-msg").textContent, OVERTAKEN_MSG);
  const again = w.submit(); // the person presses Save again; nothing ran before this
  w.replies[2].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  w.sandbox.preferredResumeLayout = "modern";
  w.layoutReplies[1].resolve({ ok: true, layout: "modern" });
  await again;
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.deepStrictEqual(w.editorOpenings, [false]);
  assert.deepStrictEqual(w.layoutSaves, ["modern", "modern"]);
  assert.strictEqual(w.requests.length, 3, "one load and one header save per Save press");
});

// ---- A header-only Save and a default another action saves during it (#560) ----
// A Save asks for a layout only when its menu differs from the saved default at the moment the Save is pressed. A default that another
// layout action saves while the header request is pending (for example "Make this my default" on a download menu) must not turn a
// header-only Save into a layout write. An untouched menu follows that default, as applyPreferredLayout does on the page.
function anotherActionSavesDefault(w, layout) {
  w.sandbox.preferredResumeLayout = layout;
  w.el("profile-resume-layout").value = layout; // the untouched menu follows the new default
}

test("a header-only Save does not send the old layout when another action saves a newer default during the header request (#560)", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED_ADA));
  const save = w.submit(); // the menu holds the saved default (classic), so this Save asks for no layout change
  anotherActionSavesDefault(w, "modern");
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await save;
  assert.deepStrictEqual(w.layoutSaves, [], "no layout was asked for, so the newer default is not overwritten with the old one");
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.deepStrictEqual(w.editorOpenings, [false]);
  assert.strictEqual(w.el("profile-resume-layout").value, "modern", "the menu keeps the default another action saved");
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, false);
  assert.strictEqual(w.requests.length, 2, "one load and one header save: nothing is sent again");
});

test("control: a header-only Save with the default unchanged sends no layout, says Saved and closes the editor (#560)", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED_ADA));
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await save;
  assert.deepStrictEqual(w.layoutSaves, []);
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.deepStrictEqual(w.editorOpenings, [false]);
});

test("control: a layout asked for at submit is still sent when another action saves a different default during the header request (#560)", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-resume-layout").value = "traditional"; // the person asks for a layout change when Save is pressed
  const save = w.submit();
  w.sandbox.preferredResumeLayout = "modern"; // another action saves a default; the person's menu choice is not replaced
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  assert.deepStrictEqual(w.layoutSaves, ["traditional"], "the layout the person asked for is still sent");
  w.sandbox.preferredResumeLayout = "traditional";
  w.layoutReplies[0].resolve({ ok: true, layout: "traditional" });
  await save;
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.deepStrictEqual(w.editorOpenings, [false]);
  assert.strictEqual(w.el("profile-resume-layout").value, "traditional");
});

test("control: a menu choice made after another action saves the default during a header-only Save stays on the menu and the editor stays open (#560)", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED_ADA));
  const save = w.submit();
  anotherActionSavesDefault(w, "modern");
  w.el("profile-resume-layout").choose("traditional"); // a newer menu choice, not yet saved
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await save;
  assert.deepStrictEqual(w.layoutSaves, [], "the header-only Save sends no layout");
  assert.strictEqual(w.el("profile-basics-msg").textContent, NEWER_LAYOUT_MSG);
  assert.deepStrictEqual(w.editorOpenings, []);
  assert.strictEqual(w.el("profile-resume-layout").value, "traditional", "the newer choice stays on the menu");
});

test("control: a page locked during a header-only Save shows nothing and sends no layout, even after another action saves a newer default (#560)", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED_ADA));
  const save = w.submit();
  anotherActionSavesDefault(w, "modern");
  w.lock.locked = true;
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await save;
  assert.deepStrictEqual(w.layoutSaves, []);
  assert.strictEqual(w.el("profile-basics-msg").hidden, true, "nothing from the locked page is reported");
  assert.deepStrictEqual(w.editorOpenings, []);
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, true, "Save stays off on a locked page");
});

// ---- A header-only Save that ends on the original layout after a newer default (#561) ----
// The Save began on the saved default (classic), so it asks for no layout change. Another action saves a newer default, the untouched menu
// follows it, and the person selects the original layout again. That choice is not saved, and this Save never asked for it, so the status
// says it is unsaved and the editor stays open. Nothing is written automatically.

test("a header-only Save keeps an original layout re-selected after another action saved a newer default unsaved, and the editor stays open (#561)", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED_ADA));
  const save = w.submit(); // the menu holds the saved default (classic), so this Save asks for no layout change
  anotherActionSavesDefault(w, "modern"); // another action saves a newer default; the untouched menu follows it
  w.el("profile-resume-layout").choose("classic"); // the person selects the original layout again; it is not saved
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await save;
  assert.deepStrictEqual(w.layoutSaves, [], "this Save asked for no layout, so nothing is written");
  assert.strictEqual(w.el("profile-basics-msg").textContent, NEWER_LAYOUT_MSG, "classic is not the saved default, so the status says it is unsaved");
  assert.deepStrictEqual(w.editorOpenings, [], "the editor stays open over the unsaved choice");
  assert.strictEqual(w.el("profile-resume-layout").value, "classic", "the person's choice stays on the menu for their next Save");
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, false);
  assert.strictEqual(w.requests.length, 2, "one load and one header save: nothing is sent again");
});

test("control: a header-only Save whose menu matches the default another action saved says Saved and closes the editor (#561)", async () => {
  const w = world();
  await loadNow(w, replyOk(SAVED_ADA));
  const save = w.submit();
  anotherActionSavesDefault(w, "modern");
  w.el("profile-resume-layout").choose("modern"); // the menu matches the saved default, so nothing is unsaved
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await save;
  assert.deepStrictEqual(w.layoutSaves, []);
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.deepStrictEqual(w.editorOpenings, [false]);
});

test("control: a layout asked for at submit that is confirmed stays excluded, even after a newer default and a re-selected original (#561)", async () => {
  const w = world({ deferLayout: true });
  await loadNow(w, replyOk(SAVED_ADA));
  w.el("profile-resume-layout").value = "traditional"; // the Save asks for traditional when Save is pressed
  const save = w.submit();
  anotherActionSavesDefault(w, "modern");
  w.el("profile-resume-layout").choose("traditional"); // the requested layout is back on the menu
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await flush();
  w.sandbox.preferredResumeLayout = "traditional"; // the requested layout is confirmed
  w.layoutReplies[0].resolve({ ok: true, layout: "traditional" });
  await save;
  assert.deepStrictEqual(w.layoutSaves, ["traditional"]);
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.deepStrictEqual(w.editorOpenings, [false]);
});

// Real layout helper integration (#561): the page's own resumeLayout.js runs in the same context as profileBasics.js. The default that another
// action saves then goes through the real savePreferredLayout (its request, its reply and its state), and the header Save reads that same default.
// The untouched menu's follow is simulated, since the synthetic document does not match the page's attribute selectors.
function realLayoutWorld() {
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
  vm.runInContext(source, sandbox);
  const el = (id) => doc.getElementById(id);
  return { sandbox, doc, el, requests, replies, editorOpenings, submit: () => Promise.all(el("profile-basics-form").dispatch("submit")) };
}

test("real layout helper: a default saved during a header-only Save is written once by its own action, and the re-selected original stays unsaved (#561)", async () => {
  const w = realLayoutWorld();
  await loadNow(w, replyOk(SAVED_ADA));
  const save = w.submit(); // the menu holds the saved default (classic), so this Save asks for no layout change
  const otherAction = vm.runInContext('savePreferredLayout("modern", null)', w.sandbox); // "Make this my default" on another menu
  w.el("profile-resume-layout").value = "modern"; // the untouched menu follows the new default
  w.el("profile-resume-layout").choose("classic"); // the person selects the original layout again
  w.replies[2].resolve(replyOk({ layout: "modern" }));
  await otherAction;
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London" })));
  await save;
  const layoutWrites = w.requests.filter((r) => r.url === "/api/career/resume-layout");
  assert.strictEqual(layoutWrites.length, 1, "only the other action wrote a layout; the header Save wrote none");
  assert.strictEqual(JSON.parse(layoutWrites[0].opts.body).layout, "modern");
  assert.strictEqual(vm.runInContext("preferredResumeLayout", w.sandbox), "modern", "the real savePreferredLayout set the new default");
  assert.strictEqual(w.el("profile-basics-msg").textContent, NEWER_LAYOUT_MSG);
  assert.deepStrictEqual(w.editorOpenings, [], "the editor stays open over the unsaved choice");
  assert.strictEqual(w.el("profile-resume-layout").value, "classic");
});

// Links in a real Save (#564). The reply must store the links as the server stores them (clean_profile_links), or the save is not confirmed:
// the typed rows and the editor stay, no layout save follows, and nothing is sent again.
const HEADER_NOT_CONFIRMED = "We couldn’t confirm that your header was saved. What you typed is still here. Press Save to try again.";
test("a save reply that stores different links from those sent does not confirm the save: the typed address stays, the editor stays open, and no layout save follows", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [SAVED_LINK] })));
  w.rows()[0].querySelector(".profile-link-url").typeIn("github.com/ada");
  w.el("profile-resume-layout").choose("modern");
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London", links: [STORED_SAVED_LINK] })));
  await save;
  assert.strictEqual(w.el("profile-basics-msg").textContent, HEADER_NOT_CONFIRMED);
  assert.strictEqual(w.el("profile-basics-msg").className, "hint error");
  assert.strictEqual(w.rowValues()[0].url, "github.com/ada", "the typed address is kept");
  assert.deepStrictEqual(w.state().links, [SAVED_LINK], "the saved links are not replaced by the reply");
  assert.deepStrictEqual(w.editorOpenings, []);
  assert.deepStrictEqual(w.layoutSaves, [], "no layout save follows an unconfirmed header save");
  assert.strictEqual(w.requests.filter((r) => r.url === "/api/career/profile").length, 2, "the load and one save; nothing is sent again");
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, false, "Save is back on");
});

test("a save reply that stores the link as the server normalizes it confirms the save, and the rows show the stored address", async () => {
  const w = world();
  await loadNow(w, replyOk(profile({ display_name: "Ada", contact_line: "London", links: [SAVED_LINK] })));
  w.rows()[0].querySelector(".profile-link-url").typeIn("linkedin.example.test/ada");
  const save = w.submit();
  w.replies[1].resolve(replyOk(profile({ display_name: "Ada", contact_line: "London", links: [{ kind: "linkedin", label: null, url: "https://linkedin.example.test/ada" }] })));
  await save;
  assert.strictEqual(w.el("profile-basics-msg").textContent, "Saved.");
  assert.strictEqual(w.el("profile-basics-msg").className, "hint mc-saved");
  assert.deepStrictEqual(w.state().links, [{ kind: "linkedin", label: null, url: "https://linkedin.example.test/ada" }]);
  assert.strictEqual(w.rowValues()[0].url, "https://linkedin.example.test/ada");
  assert.deepStrictEqual(w.editorOpenings, [false]);
});
