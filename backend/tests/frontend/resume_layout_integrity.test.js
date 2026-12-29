// Resume-layout integrity (#552): the confirmed Career Profile choice, the menus the person has changed, and replies that land after the page
// locked, after a newer save or load, or out of order. Runs the real frontend/career/js/resumeLayout.js in a bare VM with a small synthetic DOM
// and an authedFetch whose replies the test resolves by hand. Synthetic data only: no browser, no network, no member data.
// Run:  node --test backend/tests/frontend
// LAYOUT_JS may name another copy of resumeLayout.js; the negative controls run these same cases against the parent commit's copy.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const DEFAULT_JS = path.join(__dirname, "..", "..", "..", "frontend", "career", "js", "resumeLayout.js");
const SOURCE = fs.readFileSync(process.env.LAYOUT_JS || DEFAULT_JS, "utf8");

// A synthetic element: a value, listeners that a test fires by hand, and the few members the module uses.
function element(id, props = {}) {
  return {
    id,
    value: "",
    disabled: false,
    hidden: true,
    textContent: "",
    attrs: {},
    dataset: {},
    focusCalls: 0,
    listeners: {},
    setAttribute(name, value) { this.attrs[name] = String(value); },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    // A person picks a value: the value changes and the change event follows.
    choose(value) { this.value = value; for (const fn of this.listeners.change || []) fn({ target: this }); },
    // A person taps: each click listener runs; the promises it returns are handed back so the test can wait for them.
    click() { return (this.listeners.click || []).map((fn) => fn({ target: this })); },
    focus() { this.focusCalls += 1; },
    ...props,
  };
}

// Objects made inside the VM context have their own Object prototype, so they are compared as plain JSON.
const plain = (value) => JSON.parse(JSON.stringify(value));

function world() {
  const state = { locked: false };
  const requests = [];
  let renders = 0;

  const header = element("profile-resume-layout", { value: "classic" });
  const job = element("job-resume-template", { value: "classic" });
  const general = element("general-resume-template", { value: "classic" });
  const jobBuild = element("job-build-layout", { value: "classic" });
  const menus = [header, job, general, jobBuild];

  const jobBtn = element("job-layout-default", { dataset: { layoutDefault: "job-resume-template", layoutMsg: "job-layout-msg" } });
  const msg = element("job-layout-msg", { hidden: true });
  const preview = element("profile-layout-preview");
  const byId = {};
  for (const el of [...menus, jobBtn, msg, preview]) byId[el.id] = el;

  const doc = {
    activeElement: null,
    getElementById(id) { return byId[id] || null; },
    querySelectorAll(selector) {
      if (selector === "select[data-resume-layout]") return menus;
      if (selector === "[data-layout-default]") return [jobBtn];
      return [];
    },
  };

  const sandbox = {
    document: doc,
    resumesLoaded: true,
    pageIsLocked: () => state.locked,
    renderResumeCards: () => { renders += 1; },
    // Each request waits until the test answers it with respond(status, body) or fail(error).
    authedFetch(url, opts) {
      return new Promise((resolve, reject) => {
        requests.push({
          url,
          method: (opts && opts.method) || "GET",
          body: opts && opts.body,
          respond(status, body) { resolve({ ok: status >= 200 && status < 300, status, json: async () => body }); },
          fail(err) { reject(err); },
        });
      });
    },
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(SOURCE, sandbox);
  vm.runInContext("preferredLayoutRevision = 0; // a page that has loaded the saved layout and its revision (#580)", sandbox);

  return {
    state,
    requests,
    header,
    job,
    general,
    jobBuild,
    jobBtn,
    msg,
    preview,
    doc,
    sandbox,
    pref: () => vm.runInContext("preferredResumeLayout", sandbox),
    get renders() { return renders; },
  };
}

// ---- guard before a request, and after every await ----

test("a locked page sends no load, no save and no default-button request", async () => {
  const w = world();
  w.state.locked = true;
  const load = w.sandbox.loadResumeLayoutPreference();
  const save = w.sandbox.savePreferredLayout("modern", w.header);
  w.job.value = "traditional";
  const tap = w.jobBtn.click();
  // Any request that was sent is answered here so the test can finish; the assertion below says whether anything was sent at all.
  const sent = w.requests.length;
  for (const r of w.requests) r.respond(200, { layout: "modern" });
  await Promise.all([load, save, ...tap]);
  assert.strictEqual(sent, 0, "a request was sent from a locked page");
  assert.deepStrictEqual(plain(await save), { ok: false, stale: true });
  assert.strictEqual(w.pref(), "classic");
  assert.strictEqual(w.jobBtn.disabled, false);
});

test("a load reply that lands after the page locked changes no preference, menu, preview or card", async () => {
  const w = world();
  const pending = w.sandbox.loadResumeLayoutPreference();
  w.state.locked = true;
  w.requests[0].respond(200, { layout: "modern" });
  await pending;
  assert.strictEqual(w.pref(), "classic");
  for (const m of [w.header, w.job, w.general, w.jobBuild]) assert.strictEqual(m.value, "classic");
  assert.strictEqual(w.renders, 0);
});

test("a save reply that lands after the page locked is stale: nothing is shown, kept or rendered", async () => {
  const w = world();
  const pending = w.sandbox.savePreferredLayout("modern", w.header);
  w.state.locked = true;
  w.requests[0].respond(200, { layout: "modern" });
  assert.deepStrictEqual(plain(await pending), { ok: false, stale: true });
  assert.strictEqual(w.pref(), "classic");
  assert.strictEqual(w.header.value, "classic");
  assert.strictEqual(w.job.value, "classic");
  assert.strictEqual(w.renders, 0);
});

test("the default button on a page locked mid-save stays off and shows and focuses nothing", async () => {
  const w = world();
  w.job.choose("traditional");
  w.doc.activeElement = w.jobBtn;
  const clicked = w.jobBtn.click();
  w.state.locked = true;
  w.requests[0].respond(200, { layout: "traditional" });
  await Promise.all(clicked);
  assert.strictEqual(w.jobBtn.disabled, true);
  assert.strictEqual(w.msg.hidden, true);
  assert.strictEqual(w.msg.textContent, "");
  assert.strictEqual(w.jobBtn.focusCalls, 0);
  assert.strictEqual(w.pref(), "classic");
});

// ---- the choice a person made is kept; the confirmed preference is what the other menus follow ----

test("a menu changed while a save is in flight keeps its choice; untouched menus follow the saved default", async () => {
  const w = world();
  w.header.choose("modern");
  const pending = w.sandbox.savePreferredLayout("modern", w.header);
  w.job.choose("traditional");
  w.requests[0].respond(200, { layout: "modern" });
  assert.deepStrictEqual(plain(await pending), { ok: true, layout: "modern" });
  assert.strictEqual(w.pref(), "modern");
  assert.strictEqual(w.job.value, "traditional");
  assert.strictEqual(w.general.value, "modern");
  assert.strictEqual(w.header.value, "modern");
  assert.strictEqual(w.preview.attrs["data-layout"], "modern");
});

test("a menu whose choice was saved as the default follows later default changes again", async () => {
  const w = world();
  w.header.choose("modern");
  const pending = w.sandbox.savePreferredLayout("modern", w.header);
  w.requests[0].respond(200, { layout: "modern" });
  await pending;
  const later = w.sandbox.loadResumeLayoutPreference();
  w.requests[1].respond(200, { layout: "classic" });
  await later;
  assert.strictEqual(w.header.value, "classic");
  assert.strictEqual(w.general.value, "classic");
});

test("a menu changed while a load is in flight keeps its one-download choice; the saved choice reaches the rest", async () => {
  const w = world();
  const pending = w.sandbox.loadResumeLayoutPreference();
  w.general.choose("traditional");
  w.requests[0].respond(200, { layout: "modern" });
  await pending;
  assert.strictEqual(w.pref(), "modern");
  assert.strictEqual(w.general.value, "traditional");
  assert.strictEqual(w.job.value, "modern");
  assert.strictEqual(w.header.value, "modern");
});

test("a one-download choice on a menu survives a later default save made from another menu", async () => {
  const w = world();
  w.general.choose("traditional");
  w.job.choose("modern");
  const clicked = w.jobBtn.click();
  w.requests[0].respond(200, { layout: "modern" });
  await Promise.all(clicked);
  assert.strictEqual(w.general.value, "traditional");
  assert.strictEqual(w.job.value, "modern");
  assert.strictEqual(w.header.value, "modern");
});

// ---- replies that arrive late or out of order ----

test("a load overtaken by a save is not applied: the newer confirmed choice stands", async () => {
  const w = world();
  const load = w.sandbox.loadResumeLayoutPreference();
  const save = w.sandbox.savePreferredLayout("traditional", w.header);
  w.requests[1].respond(200, { layout: "traditional" });
  await save;
  w.requests[0].respond(200, { layout: "modern" });
  await load;
  assert.strictEqual(w.pref(), "traditional");
  assert.strictEqual(w.job.value, "traditional");
});

test("an older load that answers after a newer load was applied is dropped", async () => {
  const w = world();
  const first = w.sandbox.loadResumeLayoutPreference();
  const second = w.sandbox.loadResumeLayoutPreference();
  w.requests[1].respond(200, { layout: "traditional" });
  await second;
  w.requests[0].respond(200, { layout: "modern" });
  await first;
  assert.strictEqual(w.pref(), "traditional");
  assert.strictEqual(w.job.value, "traditional");
});

test("(#574) saves are answered in the order they were made, so the newer choice is the one that stays", async () => {
  const w = world();
  const older = w.sandbox.savePreferredLayout("classic", w.job);
  const newer = w.sandbox.savePreferredLayout("modern", w.header);
  // The newer save is not sent until the older one is answered, so the server commits in the order the replies are applied.
  assert.strictEqual(w.requests.length, 1, "the newer save waits for the older one");
  w.requests[0].respond(200, { layout: "classic" });
  assert.deepStrictEqual(plain(await older), { ok: true, layout: "classic" });
  await new Promise((resolve) => setImmediate(resolve));
  w.requests[1].respond(200, { layout: "modern" });
  assert.deepStrictEqual(plain(await newer), { ok: true, layout: "modern" });
  assert.strictEqual(w.pref(), "modern");
  assert.strictEqual(w.general.value, "modern");
});

// ---- normal, failed, and repeated actions ----

test("a normal default save: the menu follows the saved default, the message names it, and focus returns to the button", async () => {
  const w = world();
  w.job.choose("modern");
  w.doc.activeElement = w.jobBtn;
  const clicked = w.jobBtn.click();
  assert.deepStrictEqual(JSON.parse(w.requests[0].body), { layout: "modern", expected_revision: 0 });
  assert.strictEqual(w.requests[0].method, "PUT");
  w.requests[0].respond(200, { layout: "modern" });
  await Promise.all(clicked);
  assert.strictEqual(w.pref(), "modern");
  assert.strictEqual(w.general.value, "modern");
  assert.strictEqual(w.job.value, "modern");
  assert.strictEqual(w.msg.textContent, "Saved. Your resumes will start on Modern from now on.");
  assert.strictEqual(w.msg.hidden, false);
  assert.strictEqual(w.jobBtn.disabled, false);
  assert.strictEqual(w.jobBtn.focusCalls, 1);
});

test("a save that fails keeps the confirmed choice and the person's menu choice, and says why", async () => {
  const w = world();
  w.job.choose("traditional");
  const clicked = w.jobBtn.click();
  // (#577) A 503 is uncertain now, so this definite refusal answers 409 and keeps the server's message.
  w.requests[0].respond(409, { detail: "The database upgrade has not been applied yet." });
  await Promise.all(clicked);
  assert.strictEqual(w.pref(), "classic");
  assert.strictEqual(w.job.value, "traditional");
  assert.strictEqual(w.general.value, "classic");
  assert.strictEqual(w.jobBtn.disabled, false);
  assert.strictEqual(w.msg.textContent, "The database upgrade has not been applied yet.");
  assert.strictEqual(w.msg.hidden, false);
});

test("a save whose request fails on the network reports that it is not confirmed and keeps the choices (#576)", async () => {
  const w = world();
  w.job.choose("modern");
  const clicked = w.jobBtn.click();
  w.requests[0].fail(new Error("network down"));
  await Promise.all(clicked);
  assert.strictEqual(w.pref(), "classic");
  assert.strictEqual(w.job.value, "modern");
  // (#576) The network error is no longer shown as the answer: the request may have been committed, so the page says it is not confirmed.
  assert.match(w.msg.textContent, /couldn’t confirm/i);
  assert.doesNotMatch(w.msg.textContent, /network down/, "the lost reply is not reported as a plain failure");
  assert.strictEqual(w.jobBtn.disabled, false);
});

test("a load that fails keeps the current choice and never blocks the page", async () => {
  const w = world();
  w.general.choose("traditional");
  const pending = w.sandbox.loadResumeLayoutPreference();
  w.requests[0].respond(503, { detail: "not available yet" });
  await pending;
  assert.strictEqual(w.pref(), "classic");
  assert.strictEqual(w.general.value, "traditional");
  assert.strictEqual(w.job.value, "classic");
});

test("a repeated tap while a save runs sends one request and leaves the button off until the reply", async () => {
  const w = world();
  w.job.choose("modern");
  const first = w.jobBtn.click();
  const second = w.jobBtn.click();
  assert.strictEqual(w.requests.length, 1);
  assert.strictEqual(w.jobBtn.disabled, true);
  w.requests[0].respond(200, { layout: "modern" });
  await Promise.all([...first, ...second]);
  assert.strictEqual(w.requests.length, 1);
  assert.strictEqual(w.jobBtn.disabled, false);
});

test("a good load applies the saved choice to every untouched menu, sets the preview, and renders the cards once", async () => {
  const w = world();
  const pending = w.sandbox.loadResumeLayoutPreference();
  w.requests[0].respond(200, { layout: "traditional" });
  await pending;
  assert.strictEqual(w.pref(), "traditional");
  for (const m of [w.header, w.job, w.general, w.jobBuild]) assert.strictEqual(m.value, "traditional");
  assert.strictEqual(w.preview.attrs["data-layout"], "traditional");
  assert.strictEqual(w.renders, 1);
});

test("a save with no menu (the Resumes Built default) still saves, applies and reports", async () => {
  const w = world();
  const pending = w.sandbox.savePreferredLayout("modern");
  w.requests[0].respond(200, { layout: "modern" });
  assert.deepStrictEqual(plain(await pending), { ok: true, layout: "modern" });
  assert.strictEqual(w.pref(), "modern");
  assert.strictEqual(w.job.value, "modern");
});

// ---- #556: a build-screen Make default reply overtaken by a newer default is not reported as saved ----

test("(#556, #574) a build-screen Make default is answered before the newer save, and the newer default is the one kept", async () => {
  const w = world();
  w.job.choose("modern");
  const clicked = w.jobBtn.click();
  assert.strictEqual(w.requests.length, 1);
  const newer = w.sandbox.savePreferredLayout("traditional", w.header);
  assert.strictEqual(w.requests.length, 1, "the newer save waits for the older one (#574)");
  w.requests[0].respond(200, { layout: "modern" }); // the older Modern save is answered first
  await Promise.all(clicked);
  assert.strictEqual(w.msg.hidden, false);
  assert.strictEqual(w.msg.textContent, "Saved. Your resumes will start on Modern from now on.");
  await new Promise((resolve) => setImmediate(resolve));
  w.requests[1].respond(200, { layout: "traditional" });
  await newer;
  assert.strictEqual(w.pref(), "traditional");
  assert.strictEqual(w.jobBtn.disabled, false);
  assert.strictEqual(w.jobBtn.focusCalls, 0, "focus was moved to the button by a reply that confirmed nothing");
  assert.strictEqual(w.job.value, "traditional", "a menu whose own save was confirmed follows the newer default");
});
