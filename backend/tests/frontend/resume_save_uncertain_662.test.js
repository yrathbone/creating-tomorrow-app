// (#662 item 5) The explicit Save of a built résumé when its outcome is uncertain: a lost reply, an unreadable confirmation, a server failure. The
// real saveResumeVersion and its card status run in a bare VM with stand-in card elements and a fake request that the test answers by hand.
// The uncertain outcome is never shown as "Nothing changed", and is never retried automatically. Synthetic data only. Not a browser test.
// Run:  node --test backend/tests/frontend/resume_save_uncertain_662.test.js
// HISTORY_JS may name another copy of history.js; the negative controls run these same cases against the parent commit's copy.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const HISTORY = fs.readFileSync(process.env.HISTORY_JS || path.join(__dirname, "..", "..", "..", "frontend", "career", "js", "history.js"), "utf8");
const UNCONFIRMED = "We couldn’t confirm whether your resume was saved. Check your saved resumes before trying again.";
const NOTHING_CHANGED = "We couldn’t save this resume. Nothing changed. Try again.";
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve)); };

function makeEl(tag, doc) {
  return {
    tagName: tag, textContent: "", attrs: {}, isConnected: true, disabled: false, focusCount: 0,
    setAttribute(k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    focus() { this.focusCount += 1; doc.activeElement = this; },
    tap() { return this.listeners.click({}); },
    listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
  };
}

// One page, with the résumé cards it shows. `entries` are the saved versions; `requests` records each request; `hold` keeps replies back.
function makePage(entries) {
  const doc = { activeElement: null, body: null };
  doc.body = makeEl("body", doc);
  doc.activeElement = doc.body;
  const requests = [];
  const held = [];
  const page = { requests, held, hold: false, doc, focusHeading: 0, entries };
  const sandbox = {
    document: doc,
    allResumeVersions: entries,
    authedFetch: (url, opts) => {
      const method = (opts && opts.method) || "GET";
      const req = { url, method };
      requests.push(req);
      return new Promise((resolve, reject) => {
        req.reply = (status, body) => resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
        req.badJson = (status) => resolve({ ok: status >= 200 && status < 300, status, json: async () => { throw new SyntaxError("unreadable"); } });
        req.lose = () => reject(new Error("connection lost"));
        if (page.hold) held.push(req);
      });
    },
    formatErrorDetail: (d, f) => (typeof d === "string" && d ? d : f),
    focusHistoryHeading: () => { page.focusHeading += 1; },
    Map, Set, Date, Number, Object, Array, JSON, console, Promise, String, Boolean,
  };
  vm.createContext(sandbox);
  const start = HISTORY.indexOf("const resumeCardLayoutChoices = new Map();");
  const end = HISTORY.indexOf("\nfunction renderResumeCards()");
  assert.ok(start > 0 && end > start, "the Save code is present in history.js");
  vm.runInContext(HISTORY.slice(start, end), sandbox);
  page.run = (code) => vm.runInContext(code, sandbox);
  // Draws (or draws again) one card's controls, as renderResumeCards does: new elements each time.
  page.mount = (entry) => {
    const live = { save: makeEl("button", doc), saveStatus: makeEl("p", doc), layout: makeEl("select", doc), makeDefault: makeEl("button", doc), download: makeEl("a", doc), remove: makeEl("button", doc) };
    live.save.listeners = {};
    live.save.addEventListener("click", () => vm.runInContext(`saveResumeVersion(allResumeVersions.find((v) => v.id === ${entry.id}))`, sandbox));
    sandbox.__live = live;
    vm.runInContext(`resumeCardControls.set(${entry.id}, __live); applyResumeSaveView(allResumeVersions.find((v) => v.id === ${entry.id}), __live);`, sandbox);
    return live;
  };
  page.save = (entry) => vm.runInContext(`saveResumeVersion(allResumeVersions.find((v) => v.id === ${entry.id}))`, sandbox);
  page.posts = (id) => requests.filter((r) => r.method === "POST" && r.url === "/api/career/resume-versions/" + id + "/save");
  page.takeHeld = () => held.shift();
  return page;
}

const entryA = () => ({ id: 1, created_at: "2026-12-20T12:00:00Z", saved_at: null });
const entryB = () => ({ id: 2, created_at: "2026-12-21T12:00:00Z", saved_at: null });

test("(#662 item 5) a lost reply is shown as unconfirmed on its card, never as Nothing changed, and is not retried", async () => {
  const page = makePage([entryA()]);
  const entry = page.entries[0];
  const live = page.mount(entry);
  const saving = page.save(entry);
  await flush();
  const post = page.requests[0];
  post.lose();
  await saving;
  await flush();
  assert.strictEqual(live.saveStatus.textContent, UNCONFIRMED);
  assert.ok(!/Nothing changed/.test(live.saveStatus.textContent), "uncertainty is never reported as Nothing changed");
  assert.strictEqual(page.posts(1).length, 1, "no automatic retry");
  assert.strictEqual(live.save.getAttribute("aria-disabled"), null, "the card can be saved again");
  assert.strictEqual(live.save.textContent, "Save this resume");
  assert.strictEqual(entry.saved_at, null, "the card does not say Saved");
});

test("(#662 item 5) a server failure (500) is uncertain: it may have stored the resume before it failed", async () => {
  const page = makePage([entryA()]);
  const entry = page.entries[0];
  const live = page.mount(entry);
  const saving = page.save(entry);
  await flush();
  page.requests[0].reply(500, { detail: "Nothing changed. Try again." });
  await saving;
  assert.strictEqual(live.saveStatus.textContent, UNCONFIRMED);
  assert.strictEqual(page.posts(1).length, 1);
});

test("(#662 item 5) a success with an unreadable body is uncertain, not a confirmed save", async () => {
  const page = makePage([entryA()]);
  const entry = page.entries[0];
  const live = page.mount(entry);
  const saving = page.save(entry);
  await flush();
  page.requests[0].badJson(200);
  await saving;
  assert.strictEqual(live.saveStatus.textContent, UNCONFIRMED);
  assert.strictEqual(entry.saved_at, null);
});

test("(#662 item 5) a success that carries no saved time is uncertain, not a confirmed save", async () => {
  const page = makePage([entryA()]);
  const entry = page.entries[0];
  const live = page.mount(entry);
  const saving = page.save(entry);
  await flush();
  page.requests[0].reply(200, { ok: true });
  await saving;
  assert.strictEqual(live.saveStatus.textContent, UNCONFIRMED);
  assert.strictEqual(entry.saved_at, null);
});

test("(#662 item 5) a definite refusal says what the server said, and is not the uncertain message", async () => {
  const page = makePage([entryA()]);
  const entry = page.entries[0];
  const live = page.mount(entry);
  const saving = page.save(entry);
  await flush();
  page.requests[0].reply(422, { detail: "This resume is approved and cannot be saved again." });
  await saving;
  assert.strictEqual(live.saveStatus.textContent, "This resume is approved and cannot be saved again.");
  assert.ok(!/confirm/.test(live.saveStatus.textContent));
});

test("(#662 item 5) a definite refusal with no detail keeps the plain refusal wording", async () => {
  const page = makePage([entryA()]);
  const entry = page.entries[0];
  const live = page.mount(entry);
  const saving = page.save(entry);
  await flush();
  page.requests[0].reply(404, {});
  await saving;
  assert.strictEqual(live.saveStatus.textContent, NOTHING_CHANGED);
});

test("(#662 item 5) a verified success says Saved and records the server's time", async () => {
  const page = makePage([entryA()]);
  const entry = page.entries[0];
  const live = page.mount(entry);
  const saving = page.save(entry);
  await flush();
  page.requests[0].reply(200, { saved_at: "2026-12-27T12:00:00Z" });
  await saving;
  assert.strictEqual(live.saveStatus.textContent, "Saved.");
  assert.strictEqual(entry.saved_at, "2026-12-27T12:00:00Z");
  assert.strictEqual(live.save.textContent, "Saved");
});

test("(#662 item 5) a commit whose reply was dropped: an explicit retry is one request, keeps the first saved time, and never duplicates", async () => {
  const page = makePage([entryA()]);
  const entry = page.entries[0];
  const live = page.mount(entry);
  const first = page.save(entry);
  await flush();
  page.requests[0].lose();  // the server committed at 12:00 and the reply was lost
  await first;
  await flush();
  assert.strictEqual(live.saveStatus.textContent, UNCONFIRMED);
  assert.strictEqual(page.posts(1).length, 1, "nothing is retried by itself");
  const retry = live.save.tap();
  await flush();
  assert.strictEqual(page.posts(1).length, 2, "the member's explicit retry is one request");
  page.requests[1].reply(200, { saved_at: "2026-12-27T12:00:00Z" });  // the server keeps its first saved time
  await retry;
  assert.strictEqual(entry.saved_at, "2026-12-27T12:00:00Z", "the first saved time is kept");
  assert.strictEqual(live.saveStatus.textContent, "Saved.");
  const again = live.save.tap();
  await flush();
  assert.strictEqual(page.posts(1).length, 2, "a saved resume is not saved again");
  await again;
});

test("(#662 item 5) reconciliation: after a refresh the card shows what the server now holds, and the uncertain message stays until the next attempt when it is still unsaved", async () => {
  const page = makePage([entryA()]);
  const entry = page.entries[0];
  const live = page.mount(entry);
  const saving = page.save(entry);
  await flush();
  page.requests[0].lose();
  await saving;
  await flush();
  assert.strictEqual(live.saveStatus.textContent, UNCONFIRMED);
  // The list is read again, and the server says it is not saved: the message stays on the card until the member tries again.
  page.entries[0] = entryA();  // the list is read again: the same array the page uses, now with the server's copy
  const redrawn = page.mount(page.entries[0]);
  assert.strictEqual(redrawn.saveStatus.textContent, UNCONFIRMED, "the message survives a redraw on the same card");
  // The list is read again, and the server says it is saved: the card says Saved and drops the message.
  page.entries[0] = { ...entryA(), saved_at: "2026-12-27T12:00:00Z" };
  const reread = page.mount(page.entries[0]);
  assert.strictEqual(reread.saveStatus.textContent, "Saved.", "the server's saved time wins over an earlier uncertain message");
});

test("(#662 item 5) the message stays on the correct card across a redraw, and unrelated cards are unaffected", async () => {
  const page = makePage([entryA(), entryB()]);
  const [a, b] = page.entries;
  const liveA = page.mount(a);
  const liveB = page.mount(b);
  const saving = page.save(a);
  await flush();
  page.requests[0].lose();
  await saving;
  await flush();
  const redrawnA = page.mount(a);
  const redrawnB = page.mount(b);
  assert.strictEqual(redrawnA.saveStatus.textContent, UNCONFIRMED, "card A keeps the uncertain message after a redraw");
  assert.strictEqual(redrawnB.saveStatus.textContent, "Draft. Not saved yet.", "card B shows its own state");
  assert.strictEqual(redrawnB.save.getAttribute("aria-disabled"), null, "card B's Save button is unaffected");
  assert.strictEqual(page.posts(2).length, 0, "no save was sent for card B");
  assert.ok(liveA && liveB, "the cards were drawn before the request");
});

test("(#662 item 5) keyboard: focus stays on the card's Save button while the request runs, and returns to it after an uncertain reply if focus was lost", async () => {
  const page = makePage([entryA()]);
  const entry = page.entries[0];
  const live = page.mount(entry);
  live.save.focus();
  const saving = page.save(entry);
  await flush();
  assert.strictEqual(page.doc.activeElement, live.save, "focus stays on Save while the request runs");
  assert.strictEqual(live.save.getAttribute("aria-disabled"), "true", "the button is aria-disabled, not disabled, so focus is kept");
  assert.strictEqual(live.save.disabled, false);
  assert.strictEqual(live.saveStatus.textContent, "Saving…");
  // A redraw removes the element that had focus; the reply then puts focus on the card's new Save button.
  const redrawn = page.mount(entry);
  page.doc.activeElement = page.doc.body;
  page.requests[0].reply(500, {});
  await saving;
  assert.strictEqual(page.doc.activeElement, redrawn.save, "focus is returned to the card's Save button");
  assert.strictEqual(redrawn.saveStatus.textContent, UNCONFIRMED);
  assert.strictEqual(page.focusHeading, 0, "focus is not sent to the page heading while the card is there");
});
