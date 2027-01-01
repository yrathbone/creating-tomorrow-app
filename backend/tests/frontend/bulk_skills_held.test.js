// Bulk skills, uncertain saves (#574): a save whose reply was lost is held as "not confirmed" and is not sent again until the saved list, read from
// the server, shows whether it was saved. Runs the real frontend/career/js/bulkSkills.js in a bare VM with a small synthetic DOM, an authedFetch whose
// replies the test resolves by hand, and a loadSkills the test controls. Synthetic names only: no network, no member data.
// BULK_JS may name another copy of bulkSkills.js; the negative controls run these same cases against the parent commit's copy.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const DEFAULT_JS = path.join(__dirname, "..", "..", "..", "frontend", "career", "js", "bulkSkills.js");
const SOURCE = fs.readFileSync(process.env.BULK_JS || DEFAULT_JS, "utf8");

const SAVED = { ok: true, status: 201 };
const settle = () => new Promise((resolve) => setImmediate(resolve));

function makeElement(tag) {
  const listeners = {};
  const children = [];
  const classes = new Set();
  let text = "";
  let id = "";
  const el = {
    tagName: tag.toUpperCase(), className: "", dataset: {}, htmlFor: "", type: "", value: "", maxLength: 0, autocomplete: "",
    hidden: false, disabled: false, readOnly: false, focusCount: 0, listeners, children,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, on) => { const f = on === undefined ? !classes.has(c) : Boolean(on); if (f) classes.add(c); else classes.delete(c); return f; },
      contains: (c) => classes.has(c),
    },
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    appendChild(child) { children.push(child); return child; },
    focus() { this.focusCount += 1; },
  };
  Object.defineProperty(el, "textContent", {
    get: () => text,
    set: (v) => { text = String(v); if (text === "") children.length = 0; },
  });
  Object.defineProperty(el, "id", {
    get: () => id,
    set: (v) => { id = String(v); },
  });
  return el;
}

// A page with an empty saved list. The test may change `saved` (what the server holds) and `listReply` (what the next list read answers).
function page({ locked = false } = {}) {
  const byId = {};
  const register = (el) => { byId[el.id] = el; return el; };
  for (const id of ["bulk-skill-section", "bulk-skill-paste-area", "bulk-skill-text", "bulk-skill-paste-msg", "bulk-skill-check-btn",
    "bulk-skill-preview", "bulk-skill-preview-heading", "bulk-skill-summary", "bulk-skill-rows", "bulk-skill-save-btn",
    "bulk-skill-start-over-btn", "bulk-skill-result"]) {
    const el = makeElement("div");
    el.id = id;
    register(el);
  }
  byId["bulk-skill-preview"].hidden = true;
  byId["bulk-skill-result"].hidden = true;
  const state = { locked, requests: [], reads: 0, listReply: "fail" };
  const sandbox = {
    document: {
      getElementById: (id) => byId[id] || null,
      createElement: (tag) => makeElement(tag),
    },
    allSkills: [],
    formatErrorDetail: (detail, fallback) => detail || fallback,
    pageIsLocked: () => state.locked,
    // The list read: "list" answers with the server's list (true), "fail" answers that the read failed (false), "throw" rejects.
    loadSkills: async () => {
      state.reads += 1;
      if (state.listReply === "throw") throw new Error("Couldn’t reach the sign-in service. Please try again.");
      if (state.listReply === "fail") return false;
      return true;
    },
    authedFetch: (pathName, options) => new Promise((resolve, reject) => {
      state.requests.push({ path: pathName, body: options && options.body ? JSON.parse(options.body) : null, resolve, reject });
    }),
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(SOURCE, sandbox);
  return { byId, state, sandbox, saved: (names) => { sandbox.allSkills = names.map((name) => ({ name })); } };
}

function rowControls(byId) {
  const find = (el, pred) => {
    for (const child of el.children) {
      if (pred(child)) return child;
      const hit = find(child, pred);
      if (hit) return hit;
    }
    return null;
  };
  const hasClass = (name) => (el) => String(el.className || "").split(" ").includes(name);
  return byId["bulk-skill-rows"].children.map((li) => ({
    input: find(li, (el) => el.tagName === "INPUT"),
    remove: find(li, hasClass("bulk-skill-remove")),
    status: find(li, hasClass("bulk-skill-status")),
  }));
}

// A click on a disabled control does nothing, as in a browser.
function tap(el) {
  if (el.disabled) return Promise.resolve();
  return Promise.all((el.listeners.click || []).map((fn) => fn({ preventDefault() {} })));
}

async function paste(p, text) {
  p.byId["bulk-skill-text"].value = text;
  await tap(p.byId["bulk-skill-check-btn"]);
}

async function answer(p, index, res) {
  await settle();
  assert.ok(p.state.requests[index], "request " + index + " should have been sent");
  p.state.requests[index].resolve(res);
  await settle();
}

function sentNames(p) {
  return p.state.requests.filter((r) => r.path === "/api/career/skills").map((r) => r.body.name);
}

const LOST = () => new Error("Failed to fetch");

test("a lost reply holds its name: the next Save sends nothing for it while the saved list cannot be read", async () => {
  const p = page();
  await paste(p, "SQL\nExcel");
  const first = tap(p.byId["bulk-skill-save-btn"]);
  await settle();
  p.state.requests[0].reject(LOST());
  await first;
  assert.deepStrictEqual(sentNames(p), ["SQL"], "the stop sends nothing after the lost reply");
  const controls = rowControls(p.byId);
  assert.strictEqual(controls.length, 2, "the held row stays in the list");
  assert.match(controls[0].status.textContent, /couldn’t confirm/i, "the held row says it is not confirmed");

  p.state.listReply = "fail";
  const second = tap(p.byId["bulk-skill-save-btn"]);
  await answer(p, 1, SAVED); // Excel, the row that was never tried, is sent by the second press
  await second;
  assert.deepStrictEqual(sentNames(p), ["SQL", "Excel"], "SQL is not sent again: the check could not confirm it was missing");
  assert.match(p.byId["bulk-skill-result"].textContent, /not confirmed as saved/);
});

test("a lost reply whose save did commit is confirmed from the saved list and is never sent again", async () => {
  const p = page();
  await paste(p, "SQL");
  const first = tap(p.byId["bulk-skill-save-btn"]);
  await settle();
  p.state.requests[0].reject(LOST());
  await first;
  // The server did save it: the list read at the end of the batch shows it.
  p.saved(["SQL"]);
  p.state.listReply = "list";
  const again = tap(p.byId["bulk-skill-save-btn"]);
  await settle();
  await again;
  assert.deepStrictEqual(sentNames(p), ["SQL"], "no second POST for a skill the server already holds");
  assert.strictEqual(rowControls(p.byId).length, 0, "the confirmed row leaves the list");
  assert.strictEqual(p.byId["bulk-skill-result"].textContent, "Saved 1 skill.", "the saved row is reported as saved once, from the list");
});

// (#576) Replaces the old assumption that a successful list which omits a lost name proves the save failed (it made SQL a normal row that a
// deliberate Save sent a second time). The original request may still be waiting to commit, so the name stays held: the list must show it.
test("(#576) a lost reply that a successful check does not list stays held: no Save sends it again", async () => {
  const p = page();
  await paste(p, "SQL");
  const first = tap(p.byId["bulk-skill-save-btn"]);
  await settle();
  p.state.requests[0].reject(LOST());
  await first;
  p.state.listReply = "list";
  const again = tap(p.byId["bulk-skill-save-btn"]);
  await answerRemaining(p, 1);
  await again;
  assert.deepStrictEqual(sentNames(p), ["SQL"], "SQL is not sent again: an absent list does not prove the lost save failed");
  assert.match(rowControls(p.byId)[0].status.textContent, /couldn’t confirm/i, "the row stays held");
});

test("a failed refresh at the end of the batch keeps the lost name held and says so; the other rows are still saved", async () => {
  const p = page();
  await paste(p, "SQL\nExcel");
  p.state.listReply = "throw";
  const save = tap(p.byId["bulk-skill-save-btn"]);
  await settle();
  p.state.requests[0].reject(LOST());
  await save;
  const controls = rowControls(p.byId);
  assert.strictEqual(controls.length, 2, "nothing is discarded when the refresh fails");
  assert.match(controls[0].status.textContent, /couldn’t confirm/i);
  assert.strictEqual(controls[1].status.textContent, "Ready to save.", "the row that was never tried stays ready");
  assert.match(p.byId["bulk-skill-result"].textContent, /not confirmed as saved/);
  assert.match(p.byId["bulk-skill-result"].textContent, /Failed to fetch/, "the person is told why the batch stopped");
  // (#577) Reloading clears the hold (it lives only in this page), so the summary must not present a reload as a safe check.
  assert.match(p.byId["bulk-skill-result"].textContent, /Reloading this page clears this hold, so check your Skills list before adding these names again\./, "the summary warns that a reload clears the hold");
  assert.strictEqual(p.byId["bulk-skill-save-btn"].disabled, false, "Save stays available to check again");
});

test("repeated Save presses while the check runs send nothing extra", async () => {
  const p = page();
  await paste(p, "SQL");
  const first = tap(p.byId["bulk-skill-save-btn"]);
  await settle();
  p.state.requests[0].reject(LOST());
  await first;
  // Only the first read (the check) waits for the gate, and then answers that the list does not hold SQL. (#576) That answer does not release
  // SQL: the lost request may still commit, so the check sends nothing for it. This replaces the old assumption that it was sent once more here.
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  let calls = 0;
  p.sandbox.loadSkills = async () => {
    calls += 1;
    if (calls === 1) { await gate; return true; }
    return false;
  };
  const checking = tap(p.byId["bulk-skill-save-btn"]);
  await tap(p.byId["bulk-skill-save-btn"]); // disabled while the check runs
  await settle();
  assert.strictEqual(p.state.requests.length, 1, "no POST is sent while the check runs");
  open();
  await settle();
  await answerRemaining(p, 1); // a build that sends SQL here is answered, so the test fails instead of leaving a promise pending
  await checking;
  assert.strictEqual(p.state.requests.length, 1, "the check that does not list SQL releases nothing (#576)");
  assert.deepStrictEqual(sentNames(p), ["SQL"], "repeated presses sent SQL once, with the lost request");
});

test("a definite refusal is not held: its retry is sent as before, without a check", async () => {
  const p = page();
  await paste(p, "SQL\nExcel");
  const save = tap(p.byId["bulk-skill-save-btn"]);
  await answer(p, 0, { ok: false, status: 400, json: async () => ({ detail: "Synthetic refusal." }) });
  await answer(p, 1, SAVED);
  await save;
  const controls = rowControls(p.byId);
  assert.strictEqual(controls.length, 1);
  assert.strictEqual(controls[0].status.textContent, "Synthetic refusal.", "a refusal keeps its own message");
  assert.doesNotMatch(p.byId["bulk-skill-result"].textContent, /not confirmed/);
  const readsBefore = p.state.reads;
  const retry = tap(p.byId["bulk-skill-save-btn"]);
  await answer(p, 2, SAVED);
  await retry;
  assert.deepStrictEqual(sentNames(p), ["SQL", "Excel", "SQL"], "the retry sends only the refused row");
  assert.strictEqual(p.state.reads - readsBefore, 1, "the retry reads the list once, at the end, and no check is needed before it");
});

test("a partial batch with a lost reply stops, holds that name, saves what the list confirms, and sends nothing after the stop", async () => {
  const p = page();
  await paste(p, "SQL\nExcel\nWriting");
  const save = tap(p.byId["bulk-skill-save-btn"]);
  await answer(p, 0, SAVED);
  await settle();
  p.state.requests[1].reject(LOST());
  // The end-of-batch read shows Excel was in fact saved, so that row is confirmed and leaves the list.
  p.saved(["SQL", "Excel"]);
  p.state.listReply = "list";
  await save;
  assert.deepStrictEqual(sentNames(p), ["SQL", "Excel"], "Writing is not sent after the stop");
  const controls = rowControls(p.byId);
  assert.strictEqual(controls.length, 1, "only the row that was never tried is left");
  assert.strictEqual(controls[0].input.value, "Writing");
  assert.strictEqual(controls[0].status.textContent, "Ready to save.");
  assert.match(p.byId["bulk-skill-result"].textContent, /Saved 2 skills\./);
});

test("a page closed for another account keeps no held name and shows nothing from the batch", async () => {
  const p = page();
  await paste(p, "SQL\nExcel");
  const save = tap(p.byId["bulk-skill-save-btn"]);
  await settle();
  p.state.locked = true;
  p.state.requests[0].reject(LOST());
  await save;
  assert.strictEqual(rowControls(p.byId).length, 0, "no row from the closed account is shown");
  assert.strictEqual(sentNames(p).length, 1, "nothing is sent after the page closed");
});

// ---- #576: an absent list is not proof that an uncertain save failed, and a server error after a save is not a refusal ----

// Answers each request the page sends from index `from` on, one at a time, so a build that sends too much still ends the test.
async function answerRemaining(p, from) {
  for (let i = from; i < 10; i += 1) {
    await settle();
    if (i >= p.state.requests.length) break;
    p.state.requests[i].resolve(SAVED);
  }
  await settle();
}

test("(#576) an absent list after a lost reply does not release the name: the next Save sends only the row never tried", async () => {
  const p = page();
  await paste(p, "SQL\nExcel");
  const first = tap(p.byId["bulk-skill-save-btn"]);
  await settle();
  p.state.requests[0].reject(LOST());
  await first;
  // The original request may still be waiting to commit on the server, so a read that does not show SQL yet proves nothing.
  p.state.listReply = "list";
  const second = tap(p.byId["bulk-skill-save-btn"]);
  await answerRemaining(p, 1);
  await second;
  assert.deepStrictEqual(sentNames(p), ["SQL", "Excel"], "SQL is not sent again: an absent list does not prove the first request failed");
  const controls = rowControls(p.byId);
  assert.strictEqual(controls.length, 1, "only the held row is left: Excel was saved");
  assert.match(controls[0].status.textContent, /couldn’t confirm/i, "SQL stays held");
});

test("(#576) a server error after a save is not a refusal: the name is held, the batch stops, and the page does not say it failed", async () => {
  const p = page();
  await paste(p, "SQL\nExcel");
  const save = tap(p.byId["bulk-skill-save-btn"]);
  await settle();
  // A 500 can come after the server committed the row, so it is not read as a refusal.
  p.state.requests[0].resolve({ ok: false, status: 500, json: async () => ({ detail: "Synthetic server error." }) });
  await answerRemaining(p, 1);
  await save;
  assert.deepStrictEqual(sentNames(p), ["SQL"], "the batch stops at the uncertain save: Excel is not sent");
  const controls = rowControls(p.byId);
  assert.match(controls[0].status.textContent, /couldn’t confirm/i, "SQL is held, not shown as refused");
  assert.strictEqual(controls[1].status.textContent, "Ready to save.", "Excel was never tried and stays ready");
  const result = p.byId["bulk-skill-result"].textContent;
  assert.doesNotMatch(result, /could not be saved/, "no false failure message for a save that may have happened");
  assert.match(result, /not confirmed as saved/);
  // While the list does not show SQL, a Save sends nothing for it; Excel is the only row sent.
  p.state.listReply = "list";
  const again = tap(p.byId["bulk-skill-save-btn"]);
  await answerRemaining(p, 1);
  await again;
  assert.deepStrictEqual(sentNames(p), ["SQL", "Excel"], "SQL is not sent again after the server error");
});

test("(#576) a 500 whose saved list then shows the name confirms it, and it is never sent again", async () => {
  const p = page();
  await paste(p, "SQL");
  const save = tap(p.byId["bulk-skill-save-btn"]);
  await settle();
  p.state.requests[0].resolve({ ok: false, status: 500, json: async () => ({}) });
  await save;
  p.saved(["SQL"]);
  p.state.listReply = "list";
  const again = tap(p.byId["bulk-skill-save-btn"]);
  await answerRemaining(p, 1);
  await again;
  assert.deepStrictEqual(sentNames(p), ["SQL"], "no second POST for a skill the list now holds");
  assert.strictEqual(rowControls(p.byId).length, 0, "the confirmed row leaves the list");
  assert.strictEqual(p.byId["bulk-skill-result"].textContent, "Saved 1 skill.");
});

test("control (#576): a definite refusal (422) is not held: the row shows its message, and a retry sends only that row", async () => {
  const p = page();
  await paste(p, "SQL\nExcel");
  const save = tap(p.byId["bulk-skill-save-btn"]);
  await settle();
  p.state.requests[0].resolve({ ok: false, status: 422, json: async () => ({ detail: "Synthetic refusal." }) });
  await answerRemaining(p, 1);
  await save;
  assert.deepStrictEqual(sentNames(p), ["SQL", "Excel"], "the refusal does not stop the batch, as before");
  const controls = rowControls(p.byId);
  assert.strictEqual(controls.length, 1);
  assert.strictEqual(controls[0].status.textContent, "Synthetic refusal.", "the refused row keeps its own message");
  const retry = tap(p.byId["bulk-skill-save-btn"]);
  await answerRemaining(p, 2);
  await retry;
  assert.deepStrictEqual(sentNames(p), ["SQL", "Excel", "SQL"], "the retry sends the refused row once");
  assert.strictEqual(p.byId["bulk-skill-result"].textContent, "Saved 1 skill.");
});

// The skills route has no verified answer that is returned before any write (its only 503s are in other routes), so a 503 here is treated like
// any server error: held, and the batch stops. The layout route's 503 is a verified pre-write refusal and is tested in uncertain_layout_saves.test.js.
test("(#576) a 503 from the skills route is held like any server error: it is not read as a refusal", async () => {
  const p = page();
  await paste(p, "SQL\nExcel");
  const save = tap(p.byId["bulk-skill-save-btn"]);
  await settle();
  p.state.requests[0].resolve({ ok: false, status: 503, json: async () => ({ detail: "Synthetic not ready." }) });
  await answerRemaining(p, 1);
  await save;
  assert.deepStrictEqual(sentNames(p), ["SQL"], "the batch stops at the uncertain save");
  assert.match(rowControls(p.byId)[0].status.textContent, /couldn’t confirm/i, "the row is held, not shown as refused");
});
