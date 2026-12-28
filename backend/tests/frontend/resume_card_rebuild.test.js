// Resume-card rebuild integrity (#554): the layout menu and the Make default button on each Resumes Built card, when the list is rebuilt
// while a save runs, when a late reply arrives, and when the person is working on another control. Runs the real visualCards.js,
// resumeLayout.js and history.js in one bare VM with a small synthetic DOM and an authedFetch whose replies the test resolves by hand.
// Synthetic data only: no browser, no network, no member data.
// Run:  node --test backend/tests/frontend
// HISTORY_JS may name another copy of history.js; the negative controls run these same cases against the parent commit's copy.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const JS_DIR = path.join(__dirname, "..", "..", "..", "frontend", "career", "js");
const HISTORY_SRC = fs.readFileSync(process.env.HISTORY_JS || path.join(JS_DIR, "history.js"), "utf8");
const LAYOUT_SRC = fs.readFileSync(path.join(JS_DIR, "resumeLayout.js"), "utf8");
const VISUAL_SRC = fs.readFileSync(path.join(JS_DIR, "visualCards.js"), "utf8");

// ---- a synthetic DOM: enough tree, focus and disabled behaviour for these three scripts ----

function within(root, node) {
  if (!node) return false;
  if (root === node) return true;
  return root.children.some((child) => within(child, node));
}

function walk(node, fn) {
  fn(node);
  for (const child of node.children) walk(child, fn);
}

class FakeNode {
  constructor(tag, doc) {
    this.tagName = tag;
    this.ownerDocument = doc;
    this.id = "";
    this.parent = null;
    this.children = [];
    this.isConnected = false;
    this.attrs = {};
    this.dataset = {};
    this.className = "";
    this.hidden = false;
    this.title = "";
    this.value = "";
    this.type = "";
    this.focusCalls = 0;
    this._text = "";
    this._disabled = false;
    this.listeners = {};
  }
  get disabled() { return this._disabled; }
  // A disabled control cannot keep keyboard focus, as in a browser.
  set disabled(on) {
    this._disabled = !!on;
    if (this._disabled && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body;
  }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join("") : this._text; }
  // Setting textContent removes the children. Focus on a removed control falls back to the body, as in a browser.
  set textContent(text) {
    const doc = this.ownerDocument;
    for (const child of this.children) {
      if (within(child, doc.activeElement)) doc.activeElement = doc.body;
      child.detach();
    }
    this.children = [];
    this._text = String(text);
  }
  detach() { this.parent = null; this.setConnected(false); }
  setConnected(on) { this.isConnected = on; for (const child of this.children) child.setConnected(on); }
  appendChild(child) {
    if (child.parent) child.parent.children = child.parent.children.filter((c) => c !== child);
    child.parent = this;
    this.children.push(child);
    child.setConnected(this.isConnected);
    return child;
  }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  removeAttribute(name) { delete this.attrs[name]; } // as in a browser (#660: a Save button drawn again clears its aria-disabled)
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  querySelector() { return null; }
  closest() { return null; }
  focus() {
    this.focusCalls += 1;
    if (this.isConnected && !this._disabled) this.ownerDocument.activeElement = this;
  }
  // A person picks a menu value: the change event follows.
  choose(value) {
    this.value = value;
    for (const fn of this.listeners.change || []) fn({ target: this });
  }
  // A person taps. A disabled or removed control takes no tap, as in a browser. The handlers' promises are returned for the test to await.
  tap() {
    if (this._disabled || !this.isConnected) return [];
    return (this.listeners.click || []).map((fn) => fn({ target: this }));
  }
}

function makeDocument() {
  const doc = { elements: {}, activeElement: null };
  doc.body = new FakeNode("body", doc);
  doc.body.setConnected(true);
  doc.activeElement = doc.body;
  doc.createElement = (tag) => new FakeNode(tag, doc);
  doc.getElementById = (id) => doc.elements[id] || null;
  doc.querySelectorAll = () => [];
  return doc;
}

function staticElement(doc, id, tag = "div") {
  const el = doc.createElement(tag);
  el.id = id;
  el.setConnected(true);
  doc.elements[id] = el;
  return el;
}

// ---- the page: two synthetic resumes, the list container and the status line ----

const NAME_A = "Synthetic Resume A";
const NAME_B = "Synthetic Resume B";
const ENTRIES = [
  { id: 101, created_at: "2026-12-20T10:00:00Z", resume_data: { name: NAME_A } },
  { id: 102, created_at: "2026-12-21T10:00:00Z", resume_data: { name: NAME_B } },
];

function world() {
  const doc = makeDocument();
  const container = staticElement(doc, "resume-version-list");
  const status = staticElement(doc, "resume-layout-status");
  status.hidden = true; // the status line starts hidden, as on the page
  const heading = staticElement(doc, "panel-resumes-heading", "h2");
  staticElement(doc, "resume-download-status");
  const state = { locked: false };
  const requests = [];

  const sandbox = {
    document: doc,
    pageIsLocked: () => state.locked,
    // Each request waits until the test answers it with respond(status, body) or fail(error).
    authedFetch(url, opts) {
      return new Promise((resolve, reject) => {
        requests.push({
          url,
          method: (opts && opts.method) || "GET",
          body: opts && opts.body,
          respond(status, body) {
            resolve({ ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => ({}), headers: { get: () => null } });
          },
          fail(err) { reject(err); },
        });
      });
    },
    formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    updateDashboardSummary() {},
    markResumeDownloaded() {},
    // (#617) history.js binds the confirmation to the account that asked for the file; jobMatch.js defines this on the real page.
    currentPageAccount: () => "fictional-owner-a",
    resumeFileName: () => "synthetic.pdf",
    saveResumeBlob() {},
    showResumeDownloadMessage() {},
    clearResumeDownloadMessage() {},
    resumeDownloadErrorText: (err) => (err && err.message) || "Download failed.",
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  for (const src of [VISUAL_SRC, LAYOUT_SRC, HISTORY_SRC]) vm.runInContext(src, sandbox);
  vm.runInContext("preferredLayoutRevision = 0; // a page that has loaded the saved layout and its revision (#580)", sandbox);

  const run = (code) => vm.runInContext(code, sandbox);
  return {
    doc,
    container,
    status,
    heading,
    state,
    requests,
    run,
    pref: () => run("preferredResumeLayout"),
    rebuild: () => run("renderResumeCards();"),
    // Shows exactly these resumes, as the list does for one page.
    setPage(entries) {
      sandbox.__page = entries;
      run("allResumeVersions = __page; resumeVersionTotal = __page.length; resumesLoaded = true; renderResumeCards();");
    },
    puts: () => requests.filter((r) => r.method === "PUT"),
  };
}

// The card for a synthetic resume, found by its menu's label as the page draws it: its layout menu, its Make default button, and its download button.
function card(w, name) {
  let layout = null;
  walk(w.container, (node) => {
    if (node.tagName === "select" && node.getAttribute("aria-label") === "Layout for " + name) layout = node;
  });
  if (!layout) return null;
  const buttons = [];
  walk(layout.parent, (node) => { if (node.tagName === "button") buttons.push(node); });
  return {
    layout,
    makeDefault: buttons.find((b) => ["Make default", "✓ Your default", "Saving..."].includes(b._text)) || null,
    download: buttons.find((b) => b._text === "Download again") || null,
  };
}

// ---- the choice a person made is kept on its card through a rebuild ----

test("control: an unsaved menu choice on one card survives a rebuild of the list", () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("traditional");
  w.rebuild();
  assert.strictEqual(card(w, NAME_A).layout.value, "traditional");
  assert.strictEqual(card(w, NAME_B).layout.value, "classic");
});

test("control: a normal default save makes the card follow the default, names it, and puts focus on the panel heading", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  card(w, NAME_A).makeDefault.focus();
  const clicked = card(w, NAME_A).makeDefault.tap();
  assert.strictEqual(w.puts().length, 1);
  assert.strictEqual(w.puts()[0].method, "PUT");
  assert.deepStrictEqual(JSON.parse(w.puts()[0].body), { layout: "modern", expected_revision: 0 });
  w.puts()[0].respond(200, { layout: "modern", revision: 1 });
  await Promise.all(clicked);
  assert.strictEqual(w.pref(), "modern");
  assert.strictEqual(card(w, NAME_A).layout.value, "modern");
  assert.strictEqual(card(w, NAME_B).layout.value, "modern");
  assert.strictEqual(card(w, NAME_A).makeDefault.textContent, "✓ Your default");
  assert.strictEqual(card(w, NAME_A).makeDefault.disabled, true);
  assert.strictEqual(w.status.hidden, false);
  assert.strictEqual(w.status.textContent, "Saved. Your resumes will start on Modern from now on.");
  assert.strictEqual(w.doc.activeElement, w.heading);
});

test("control: a failed default save keeps the card's choice, says why, and returns focus to that card's menu", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  card(w, NAME_A).makeDefault.focus();
  const clicked = card(w, NAME_A).makeDefault.tap();
  w.puts()[0].respond(409, { detail: "The database upgrade has not been applied yet." }); // (#577) a 503 is uncertain now, so this refusal control answers with a definite 409.
  await Promise.all(clicked);
  assert.strictEqual(w.pref(), "classic");
  assert.strictEqual(card(w, NAME_A).layout.value, "modern");
  assert.strictEqual(card(w, NAME_A).makeDefault.textContent, "Make default");
  assert.strictEqual(card(w, NAME_A).makeDefault.disabled, false);
  assert.strictEqual(w.status.textContent, "The database upgrade has not been applied yet.");
  assert.strictEqual(w.doc.activeElement, card(w, NAME_A).layout);
});

test("a late Modern reply does not erase a Traditional choice made on the rebuilt card", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  const first = card(w, NAME_A).makeDefault.tap();
  w.rebuild(); // the list is drawn again while the save runs
  card(w, NAME_A).layout.choose("traditional"); // the person picks Traditional on the replacement card
  w.puts()[0].respond(200, { layout: "modern", revision: 1 }); // the older Modern save answers
  await Promise.all(first);
  w.rebuild();
  assert.strictEqual(card(w, NAME_A).layout.value, "traditional", "the newer Traditional choice was lost");
  assert.strictEqual(card(w, NAME_A).makeDefault.disabled, false);
  assert.strictEqual(card(w, NAME_A).makeDefault.textContent, "Make default");
  // the kept choice is saved only when the person asks for it
  assert.strictEqual(w.puts().length, 1);
  const next = card(w, NAME_A).makeDefault.tap();
  assert.strictEqual(w.puts().length, 2);
  assert.deepStrictEqual(JSON.parse(w.puts()[1].body), { layout: "traditional", expected_revision: 1 });
  w.puts()[1].respond(200, { layout: "traditional" });
  await Promise.all(next);
  assert.strictEqual(w.pref(), "traditional");
});

test("control: re-choosing the saved layout on the rebuilt card leaves the card on the default", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  const clicked = card(w, NAME_A).makeDefault.tap();
  w.rebuild();
  card(w, NAME_A).layout.choose("modern");
  w.puts()[0].respond(200, { layout: "modern" });
  await Promise.all(clicked);
  assert.strictEqual(card(w, NAME_A).layout.value, "modern");
  assert.strictEqual(card(w, NAME_A).makeDefault.textContent, "✓ Your default");
  assert.strictEqual(card(w, NAME_A).makeDefault.disabled, true);
});

test("a failed save that a newer choice has overtaken still reports the failure and keeps the newer choice", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  const clicked = card(w, NAME_A).makeDefault.tap();
  w.rebuild();
  card(w, NAME_A).layout.choose("traditional");
  w.puts()[0].respond(409, { detail: "Couldn’t save that right now." }); // (#577) refusal control: a 503 is uncertain now, so a definite 409 is used.
  await Promise.all(clicked);
  assert.strictEqual(w.pref(), "classic");
  assert.strictEqual(card(w, NAME_A).layout.value, "traditional");
  assert.strictEqual(card(w, NAME_A).makeDefault.disabled, false);
  assert.strictEqual(w.status.textContent, "Couldn’t save that right now.");
});

// ---- one save per card: a rebuilt card keeps the Saving state until its reply ----

test("a Make default tap on a card rebuilt while its save runs sends no second request", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  const first = card(w, NAME_A).makeDefault.tap();
  w.rebuild();
  card(w, NAME_A).makeDefault.tap(); // the replacement button is off while the save runs
  assert.strictEqual(w.puts().length, 1, "a second save was sent");
  w.puts()[0].respond(200, { layout: "modern" });
  await Promise.all(first);
  assert.strictEqual(w.puts().length, 1);
});

test("the Saving state survives repeated rebuilds until the reply, then the card shows the default", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  const clicked = card(w, NAME_A).makeDefault.tap();
  w.rebuild();
  w.rebuild();
  assert.strictEqual(card(w, NAME_A).makeDefault.textContent, "Saving...");
  assert.strictEqual(card(w, NAME_A).makeDefault.disabled, true);
  w.puts()[0].respond(200, { layout: "modern" });
  await Promise.all(clicked);
  assert.strictEqual(card(w, NAME_A).makeDefault.textContent, "✓ Your default");
  assert.strictEqual(card(w, NAME_A).makeDefault.disabled, true);
  assert.strictEqual(w.puts().length, 1);
});

test("the Saving state is kept when the person pages away from the card and back", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  const clicked = card(w, NAME_A).makeDefault.tap();
  w.setPage([ENTRIES[1]]);
  assert.strictEqual(card(w, NAME_A), null);
  w.setPage(ENTRIES);
  assert.strictEqual(card(w, NAME_A).makeDefault.textContent, "Saving...");
  assert.strictEqual(card(w, NAME_A).makeDefault.disabled, true);
  assert.deepStrictEqual(card(w, NAME_A).makeDefault.tap(), []);
  w.puts()[0].respond(200, { layout: "modern" });
  await Promise.all(clicked);
  assert.strictEqual(w.puts().length, 1);
  assert.strictEqual(card(w, NAME_A).makeDefault.textContent, "✓ Your default");
});

test("a repeated tap while a save runs sends one request", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  const first = card(w, NAME_A).makeDefault.tap();
  const second = card(w, NAME_A).makeDefault.tap();
  assert.strictEqual(w.puts().length, 1);
  w.puts()[0].respond(200, { layout: "modern" });
  await Promise.all([...first, ...second]);
  assert.strictEqual(w.puts().length, 1);
});

test("(#574) a second card's default save is sent after the first is answered, in the order it was tapped", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  card(w, NAME_B).layout.choose("traditional");
  const a = card(w, NAME_A).makeDefault.tap();
  const b = card(w, NAME_B).makeDefault.tap();
  assert.strictEqual(w.puts().length, 1, "the second save waits for the first to be answered (#574)");
  w.puts()[0].respond(200, { layout: "modern" });
  await Promise.all(a);
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(w.puts().length, 2, "the second save is sent once the first is answered");
  w.puts()[1].respond(200, { layout: "traditional" });
  await Promise.all(b);
  assert.strictEqual(w.pref(), "traditional");
  assert.strictEqual(card(w, NAME_B).makeDefault.textContent, "✓ Your default");
  assert.strictEqual(card(w, NAME_A).layout.value, "traditional");
});

// ---- the late reply, the locked page, and the keyboard ----

test("control: on a page locked mid-save, the reply shows nothing, moves no focus, and the button stays off", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  card(w, NAME_A).makeDefault.focus();
  const clicked = card(w, NAME_A).makeDefault.tap();
  w.state.locked = true;
  w.puts()[0].respond(200, { layout: "modern" });
  await Promise.all(clicked);
  assert.strictEqual(w.status.hidden, true);
  assert.strictEqual(w.status.textContent, "");
  assert.notStrictEqual(w.doc.activeElement, w.heading);
  assert.strictEqual(card(w, NAME_A).makeDefault.disabled, true);
  assert.strictEqual(w.pref(), "classic");
  assert.deepStrictEqual(card(w, NAME_A).makeDefault.tap(), []);
  assert.strictEqual(w.puts().length, 1);
});

test("a late save reply does not move focus the person has put on another card's menu", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  const clicked = card(w, NAME_A).makeDefault.tap();
  card(w, NAME_B).layout.focus(); // the person moves to Resume B's menu while the save runs
  w.puts()[0].respond(200, { layout: "modern" });
  await Promise.all(clicked);
  assert.strictEqual(w.doc.activeElement, card(w, NAME_B).layout, "focus was moved away from the menu the person is using");
});

test("a rebuild while the person is on a card's menu keeps keyboard focus on that card's menu", () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.focus();
  w.rebuild();
  assert.strictEqual(w.doc.activeElement, card(w, NAME_A).layout);
});

test("control: Download again uses the card's own menu choice and sends no save", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("traditional");
  const clicked = card(w, NAME_A).download.tap();
  assert.strictEqual(w.requests.length, 1);
  assert.match(w.requests[0].url, /\/api\/career\/resume-versions\/101\/download\?template=traditional$/);
  assert.strictEqual(w.puts().length, 0);
  w.requests[0].respond(503, { detail: "Not ready." });
  await Promise.all(clicked);
});

// ---- #556: a save reply overtaken by a newer default confirms nothing; focus stays on the card a person is using ----

const UNCONFIRMED = "A newer default was saved first, so this save is not confirmed. Check the menu, then press Make default to save it.";

// A button on one card, found by the text it shows (Download again, Delete, Make default, ...).
function cardButton(w, name, label) {
  const c = card(w, name);
  if (!c) return null;
  const buttons = [];
  walk(c.layout.parent, (node) => { if (node.tagName === "button") buttons.push(node); });
  return buttons.find((b) => b._text === label) || null;
}

test("(#556, #574) a save answered before a newer default is confirmed for its own layout, and the newer default is the one kept", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  card(w, NAME_B).layout.choose("traditional");
  const a = card(w, NAME_A).makeDefault.tap();
  const b = card(w, NAME_B).makeDefault.tap();
  assert.strictEqual(w.puts().length, 1, "the newer save waits for the older one (#574)");
  w.puts()[0].respond(200, { layout: "modern", revision: 1 }); // the older save is answered first
  await Promise.all(a);
  await new Promise((resolve) => setImmediate(resolve));
  w.puts()[1].respond(200, { layout: "traditional", revision: 2 }); // then the newer save
  await Promise.all(b);
  assert.strictEqual(w.pref(), "traditional");
  assert.strictEqual(w.status.textContent, "Saved. Your resumes will start on Traditional from now on.", "the newer save is the one reported");
  assert.strictEqual(card(w, NAME_A).layout.value, "traditional", "card A's own save was confirmed, so its menu follows the newer default");
  assert.strictEqual(card(w, NAME_A).makeDefault.textContent, "✓ Your default", "its menu now shows the default, so the button says so");
  assert.strictEqual(card(w, NAME_A).makeDefault.disabled, true, "a button whose menu already shows the saved default is off");
  w.rebuild();
  assert.strictEqual(card(w, NAME_A).layout.value, "traditional", "a menu that follows the default changed silently on a rebuild");
  assert.strictEqual(card(w, NAME_B).layout.value, "traditional");
  assert.strictEqual(w.puts().length, 2, "a save was sent again without a tap");
  // only the person's own tap saves it again: the person picks Modern on card A, then taps its Make default
  card(w, NAME_A).layout.choose("modern");
  const again = card(w, NAME_A).makeDefault.tap();
  assert.strictEqual(w.puts().length, 3);
  assert.deepStrictEqual(JSON.parse(w.puts()[2].body), { layout: "modern", expected_revision: 2 });
  w.puts()[2].respond(200, { layout: "modern" });
  await Promise.all(again);
  assert.strictEqual(w.pref(), "modern");
  assert.strictEqual(w.status.textContent, "Saved. Your resumes will start on Modern from now on.");
});

test("#556 a failed save answered after a newer default keeps the card's choice, says why, and does not take focus the person is on", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  card(w, NAME_B).layout.choose("traditional");
  const a = card(w, NAME_A).makeDefault.tap();
  const b = card(w, NAME_B).makeDefault.tap();
  assert.strictEqual(w.puts().length, 1, "the newer save waits for the older one (#574)");
  w.puts()[0].respond(409, { detail: "Couldn’t save that right now." }); // (#577) refusal control: a 503 is uncertain now, so a definite 409 is used.
  await Promise.all(a);
  assert.strictEqual(w.status.textContent, "Couldn’t save that right now.");
  await new Promise((resolve) => setImmediate(resolve));
  w.puts()[1].respond(200, { layout: "traditional" });
  await Promise.all(b);
  assert.strictEqual(w.pref(), "traditional");
  assert.strictEqual(w.status.textContent, "Saved. Your resumes will start on Traditional from now on.");
  assert.strictEqual(card(w, NAME_A).layout.value, "modern");
  assert.strictEqual(card(w, NAME_A).makeDefault.disabled, false);
  // (#574) The older save is answered first. Focus was already lost when its failure arrived, so it returns to card A's menu, as the
  // failed-save rule says; the newer reply then finds focus on that menu and does not move it.
  assert.strictEqual(w.doc.activeElement, card(w, NAME_A).layout);
});

test("#556 a failed save answered before the newer default's reply returns focus to that card's menu, and the newer reply does not take it", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  card(w, NAME_B).layout.choose("traditional");
  const a = card(w, NAME_A).makeDefault.tap();
  const b = card(w, NAME_B).makeDefault.tap();
  w.puts()[0].respond(409, { detail: "Couldn’t save that right now." }); // (#577) refusal control: a 503 is uncertain now, so a definite 409 is used.
  await Promise.all(a);
  assert.strictEqual(w.doc.activeElement, card(w, NAME_A).layout, "a failed save did not return focus to its card");
  w.puts()[1].respond(200, { layout: "traditional" });
  await Promise.all(b);
  assert.strictEqual(w.pref(), "traditional");
  assert.strictEqual(w.doc.activeElement, card(w, NAME_A).layout, "the newer default's reply took focus from the card the person is using");
  assert.strictEqual(card(w, NAME_A).layout.value, "modern");
});

test("#556 a confirmed save does not replace a newer choice made on the same card while it ran", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  const a = card(w, NAME_A).makeDefault.tap();
  card(w, NAME_A).layout.choose("classic"); // a newer explicit choice on the same card
  w.puts()[0].respond(200, { layout: "modern" });
  await Promise.all(a);
  assert.strictEqual(w.pref(), "modern");
  assert.strictEqual(w.status.textContent, "Saved. Your resumes will start on Modern from now on.");
  assert.strictEqual(card(w, NAME_A).layout.value, "classic");
  assert.strictEqual(card(w, NAME_A).makeDefault.textContent, "Make default");
  assert.strictEqual(card(w, NAME_A).makeDefault.disabled, false);
});

test("#556 a save reply does not move focus away from an unrelated control the person is using", async () => {
  const w = world();
  w.setPage(ENTRIES);
  const other = staticElement(w.doc, "scan-filter-chip", "button");
  card(w, NAME_A).layout.choose("modern");
  const a = card(w, NAME_A).makeDefault.tap();
  other.focus();
  w.puts()[0].respond(200, { layout: "modern" });
  await Promise.all(a);
  assert.strictEqual(w.doc.activeElement, other, "focus was moved from the control the person is using");
  assert.strictEqual(w.status.textContent, "Saved. Your resumes will start on Modern from now on.");
});

test("#556 keyboard focus on another card's Download again survives a save on this card, and repeated rebuilds keep it", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  const a = card(w, NAME_A).makeDefault.tap();
  cardButton(w, NAME_B, "Download again").focus();
  w.puts()[0].respond(200, { layout: "modern" });
  await Promise.all(a);
  assert.strictEqual(w.doc.activeElement, cardButton(w, NAME_B, "Download again"), "focus on Resume B's Download again was lost");
  assert.notStrictEqual(w.doc.activeElement, w.heading, "focus was taken to the heading");
  assert.strictEqual(w.status.textContent, "Saved. Your resumes will start on Modern from now on.");
  w.rebuild();
  w.rebuild();
  assert.strictEqual(w.doc.activeElement, cardButton(w, NAME_B, "Download again"));
});

test("#556 keyboard focus on another card's Delete survives a save on this card", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  const a = card(w, NAME_A).makeDefault.tap();
  cardButton(w, NAME_B, "Delete").focus();
  w.puts()[0].respond(200, { layout: "modern" });
  await Promise.all(a);
  assert.strictEqual(w.doc.activeElement, cardButton(w, NAME_B, "Delete"), "focus on Resume B's Delete was lost");
});

test("#556 when the focused card control has gone (the card was removed), a successful save puts focus on the panel heading", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  const a = card(w, NAME_A).makeDefault.tap();
  cardButton(w, NAME_B, "Download again").focus();
  w.setPage([ENTRIES[0]]); // Resume B is no longer on the page
  assert.strictEqual(w.doc.activeElement, w.doc.body);
  w.puts()[0].respond(200, { layout: "modern" });
  await Promise.all(a);
  assert.strictEqual(w.doc.activeElement, w.heading);
  assert.strictEqual(w.status.textContent, "Saved. Your resumes will start on Modern from now on.");
});

test("#556 a failed save for a card that was paged away reports the failure and puts focus on the panel heading", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  const a = card(w, NAME_A).makeDefault.tap();
  w.setPage([ENTRIES[1]]); // Resume A is no longer on the page
  w.puts()[0].respond(409, { detail: "Couldn’t save that right now." }); // (#577) refusal control: a 503 is uncertain now, so a definite 409 is used.
  await Promise.all(a);
  assert.strictEqual(w.status.textContent, "Couldn’t save that right now.");
  assert.strictEqual(w.doc.activeElement, w.heading);
});

test("#556 on a locked page, a rebuild does not put focus back on a card control", async () => {
  const w = world();
  w.setPage(ENTRIES);
  card(w, NAME_A).layout.choose("modern");
  const a = card(w, NAME_A).makeDefault.tap();
  cardButton(w, NAME_B, "Download again").focus();
  w.state.locked = true;
  w.puts()[0].respond(200, { layout: "modern" });
  await Promise.all(a);
  assert.strictEqual(w.status.hidden, true);
  assert.notStrictEqual(w.doc.activeElement, w.heading);
  w.rebuild();
  assert.notStrictEqual(w.doc.activeElement, cardButton(w, NAME_B, "Download again"), "focus was put back on a page that is locked");
});

// ---- (#660) the explicit Save of a built resume survives a rebuild of the list while its request runs -------------------------

// The Save button and the status line of one card, as the page draws them.
function saveButtonOf(w, name) {
  const c = card(w, name);
  if (!c) return null;
  const buttons = [];
  walk(c.layout.parent, (node) => { if (node.tagName === "button") buttons.push(node); });
  return buttons.find((b) => b._text === "Save this resume" || b._text === "Saved") || null;
}
function saveStatusOf(w, name) {
  const c = card(w, name);
  if (!c) return null;
  let found = null;
  walk(c.layout.parent, (node) => { if (node.tagName === "p" && node.getAttribute("role") === "status") found = node; });
  return found;
}
const savePosts = (w) => w.requests.filter((r) => r.method === "POST");
// Fresh copies: a Save sets saved_at on the entry it was pressed for, so each test starts from an unsaved list.
const saveEntries = () => ENTRIES.map((e) => ({ ...e }));

test("(#660) a Save reply after a rebuild lands on the card on the page, and focus stays on that card's Save button", async () => {
  const w = world();
  w.setPage(saveEntries());
  const first = saveButtonOf(w, NAME_A);
  first.focus();
  const clicked = first.tap();
  w.rebuild(); // the card is drawn again while the save runs
  const drawn = saveButtonOf(w, NAME_A);
  assert.notStrictEqual(drawn, first, "the card was drawn again");
  assert.strictEqual(w.doc.activeElement, drawn, "keyboard focus follows the Save button through the rebuild");
  assert.strictEqual(drawn.getAttribute("aria-disabled"), "true", "the replacement shows the request is running");
  assert.strictEqual(saveStatusOf(w, NAME_A).textContent, "Saving…");
  assert.strictEqual(savePosts(w).length, 1);
  assert.strictEqual(savePosts(w)[0].url, "/api/career/resume-versions/" + ENTRIES[0].id + "/save", "the request names this resume");
  savePosts(w)[0].respond(200, { saved_at: "2026-12-27T12:00:00Z" });
  await Promise.all(clicked);
  const after = saveButtonOf(w, NAME_A);
  assert.strictEqual(after.textContent, "Saved", "the card on the page says Saved");
  assert.strictEqual(saveStatusOf(w, NAME_A).textContent, "Saved.");
  assert.strictEqual(w.doc.activeElement, after, "focus stays on the card's Save button");
  w.rebuild(); // a later rebuild shows the saved state from the page's own record
  assert.strictEqual(saveStatusOf(w, NAME_A).textContent, "Saved.");
  assert.strictEqual(saveButtonOf(w, NAME_A).getAttribute("aria-disabled"), "true");
  assert.strictEqual(savePosts(w).length, 1, "no second save was sent");
});

test("(#660) a failed Save reply after a rebuild says so on the card on the page, and the card can be saved again", async () => {
  const w = world();
  w.setPage(saveEntries());
  const clicked = saveButtonOf(w, NAME_A).tap();
  w.rebuild();
  savePosts(w)[0].respond(500, { detail: "Nothing changed. Try again." });
  await Promise.all(clicked);
  // (#662 item 5) A 500 may have been stored before it failed, so the outcome is uncertain: the card does not say "Nothing changed".
  assert.strictEqual(saveStatusOf(w, NAME_A).textContent, "We couldn’t confirm whether your resume was saved. Check your saved resumes before trying again.", "the failure is on the card on the page");
  assert.strictEqual(saveButtonOf(w, NAME_A).getAttribute("aria-disabled"), null, "the card can be saved again");
  assert.strictEqual(saveButtonOf(w, NAME_A).textContent, "Save this resume");
  w.rebuild(); // the failure stays on the card until the next attempt
  assert.strictEqual(saveStatusOf(w, NAME_A).textContent, "We couldn’t confirm whether your resume was saved. Check your saved resumes before trying again.");
  const retry = saveButtonOf(w, NAME_A).tap();
  assert.strictEqual(savePosts(w).length, 2, "the retry is one new request");
  savePosts(w)[1].respond(200, { saved_at: "2026-12-27T12:05:00Z" });
  await Promise.all(retry);
  assert.strictEqual(saveStatusOf(w, NAME_A).textContent, "Saved.");
});

test("(#660) a Save tap on a card drawn again while its save runs sends no second request", async () => {
  const w = world();
  w.setPage(saveEntries());
  const clicked = saveButtonOf(w, NAME_A).tap();
  w.rebuild();
  saveButtonOf(w, NAME_A).tap(); // the replacement is marked as saving, and a tap on it is refused
  assert.strictEqual(savePosts(w).length, 1, "a second save was sent");
  savePosts(w)[0].respond(200, { saved_at: "2026-12-27T12:00:00Z" });
  await Promise.all(clicked);
  assert.strictEqual(savePosts(w).length, 1);
});

test("(#660) on a locked page, a Save reply moves no focus, and the saved time is kept for the next draw", async () => {
  const w = world();
  w.setPage(saveEntries());
  const clicked = saveButtonOf(w, NAME_A).tap();
  w.state.locked = true;
  savePosts(w)[0].respond(200, { saved_at: "2026-12-27T12:00:00Z" });
  await Promise.all(clicked);
  assert.notStrictEqual(w.doc.activeElement, w.heading, "focus was not moved on a locked page");
  w.state.locked = false;
  w.rebuild();
  assert.strictEqual(saveStatusOf(w, NAME_A).textContent, "Saved.", "the record kept the saved time");
});
