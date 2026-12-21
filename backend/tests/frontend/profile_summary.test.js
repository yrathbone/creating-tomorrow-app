// Professional headline and summary (migration 0016): the dashboard form. Runs the real frontend/career/js/profileBasics.js
// in a bare VM with stub inputs and a stub authedFetch - no browser needed.  Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career", "js");
const source = fs.readFileSync(path.join(FRONTEND, "profileBasics.js"), "utf8");

// `calls` records every request. `document` is a stub holding only the two summary inputs; the header form is absent,
// so the form-wiring block in the module does not run here. `let profileBasics` is not a property of the sandbox, so the
// state is read and set through the context.
function load(fetchImpl) {
  const calls = [];
  const inputs = { "profile-headline": { value: "" }, "profile-summary": { value: "" } };
  const sandbox = {
    authedFetch: async (url, opts) => { calls.push({ url, opts }); return fetchImpl(url, opts); },
    document: { getElementById: (id) => inputs[id] || null },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { sandbox, calls, inputs };
}
const state = (ctx) => JSON.parse(JSON.stringify(vm.runInContext("profileBasics", ctx)));
const setState = (ctx, value) => vm.runInContext(`profileBasics = ${JSON.stringify(value)}`, ctx);
const ok = (body) => async () => ({ ok: true, json: async () => body });
const fail = (status, detail) => async () => ({ ok: false, status, json: async () => (detail === undefined ? {} : { detail }) });
const sentBody = (calls, i) => JSON.parse(calls[i].opts.body);

test("loads the saved headline and summary and fills the form fields on load", async () => {
  const { sandbox, calls, inputs } = load(ok({ display_name: "Ada", contact_line: null, links: [], headline: "Data analyst", summary: "Line one\nLine two" }));
  await sandbox.loadProfileBasics();
  assert.strictEqual(calls[0].url, "/api/career/profile");
  assert.strictEqual(inputs["profile-headline"].value, "Data analyst");
  assert.strictEqual(inputs["profile-summary"].value, "Line one\nLine two", "line breaks come back exactly");
});

test("nothing saved leaves both fields empty", async () => {
  const { sandbox, inputs } = load(ok({ display_name: null, contact_line: null, headline: null, summary: null }));
  await sandbox.loadProfileBasics();
  assert.strictEqual(inputs["profile-headline"].value, "");
  assert.strictEqual(inputs["profile-summary"].value, "");
});

test("a server that has not been upgraded (no headline fields) leaves the form empty and the page working", async () => {
  const { sandbox, inputs } = load(ok({ display_name: "Ada", contact_line: "London" }));
  await sandbox.loadProfileBasics();
  assert.strictEqual(inputs["profile-headline"].value, "");
  assert.strictEqual(state(sandbox).display_name, "Ada");
});

test("saves through its own route, sending the typed text as it is (the server trims and checks it)", async () => {
  const { sandbox, calls } = load(ok({ headline: "Data analyst", summary: "Two\nlines" }));
  const result = await sandbox.sendProfileSummary({ headline: "  Data analyst  ", summary: "Two\nlines" });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(calls[0].url, "/api/career/profile/summary");
  assert.strictEqual(calls[0].opts.method, "PUT");
  assert.deepStrictEqual(sentBody(calls, 0), { headline: "  Data analyst  ", summary: "Two\nlines" });
  assert.strictEqual(state(sandbox).headline, "Data analyst");
  assert.strictEqual(state(sandbox).summary, "Two\nlines");
});

test("clear sends only the clear flag, which is the one way to remove both", async () => {
  const { sandbox, calls } = load(ok({ headline: null, summary: null }));
  const result = await sandbox.sendProfileSummary({ clear: true });
  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual(sentBody(calls, 0), { clear: true });
  assert.strictEqual(state(sandbox).headline, null);
  assert.strictEqual(state(sandbox).summary, null);
});

test("a refused save returns the server's plain message and leaves the saved values alone", async () => {
  const { sandbox } = load(fail(400, "Keep the headline to one line."));
  setState(sandbox, { display_name: null, contact_line: null, links: null, headline: "Kept", summary: "Kept too" });
  const result = await sandbox.sendProfileSummary({ headline: "a\nb" });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.message, "Keep the headline to one line.");
  assert.strictEqual(state(sandbox).headline, "Kept");
  assert.strictEqual(state(sandbox).summary, "Kept too");
});

test("a network failure or an error without a message keeps the typed text and shows a plain sentence", async () => {
  for (const impl of [async () => { throw new Error("offline"); }, fail(503)]) {
    const { sandbox } = load(impl);
    const result = await sandbox.sendProfileSummary({ headline: "Typed" });
    assert.strictEqual(result.ok, false);
    assert.match(result.message, /What you typed is still here/);
    assert.ok(!/undefined|Error|offline/.test(result.message));
  }
});

test("saving the header never erases the saved headline or summary", async () => {
  const { sandbox } = load(ok({ display_name: "Ada Lovelace", contact_line: "London", links: [] }));
  setState(sandbox, { display_name: null, contact_line: null, links: null, headline: "Keep me", summary: "Keep this too" });
  const result = await sandbox.saveProfileBasics("Ada Lovelace", "London", null);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(state(sandbox).headline, "Keep me");
  assert.strictEqual(state(sandbox).summary, "Keep this too");
  assert.strictEqual(state(sandbox).display_name, "Ada Lovelace");
});

test("the header save does not refill the summary fields, so unsaved typing is kept", async () => {
  const { sandbox, inputs } = load(ok({ display_name: "Ada", contact_line: "London", headline: "Saved", summary: "Saved summary" }));
  await sandbox.loadProfileBasics();
  inputs["profile-headline"].value = "Typed but not yet saved";
  await sandbox.saveProfileBasics("Ada Lovelace", "London", null);
  assert.strictEqual(inputs["profile-headline"].value, "Typed but not yet saved");
});
