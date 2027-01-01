// Lost replies and failed reads (#574). Two parts, each run against the real frontend code in a bare VM with synthetic data only:
//  1. resumeLayout.js: a default save whose reply was lost reads the saved default back, applies it only when no other save is pending, and sends
//     nothing else. A save that never left the page reads nothing back.
//  2. login.js loadSkills(): reports whether it read the saved list, and a failed or malformed reply leaves the list and the screen as they were.
// LAYOUT_JS and LOGIN_JS may name other copies of these files; the negative controls run these same cases against the parent commit's copies.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER_JS = path.join(__dirname, "..", "..", "..", "frontend", "career");
const LAYOUT_SOURCE = fs.readFileSync(process.env.LAYOUT_JS || path.join(CAREER_JS, "js", "resumeLayout.js"), "utf8");
const LOGIN_SOURCE = fs.readFileSync(process.env.LOGIN_JS || path.join(CAREER_JS, "login.js"), "utf8");

const settle = () => new Promise((resolve) => setImmediate(resolve));
const plain = (value) => JSON.parse(JSON.stringify(value));

// ---- 1. resumeLayout.js ----

function layoutWorld({ locked = false } = {}) {
  const state = { locked, requests: [] };
  const sandbox = {
    // No menus on this page: the module's own DOM work finds nothing and does nothing.
    document: { getElementById: () => null, querySelectorAll: () => [], activeElement: null },
    resumesLoaded: false,
    pageIsLocked: () => state.locked,
    authedFetch(url, opts) {
      return new Promise((resolve, reject) => {
        state.requests.push({
          url,
          method: (opts && opts.method) || "GET",
          respond(status, body) { resolve({ ok: status >= 200 && status < 300, status, json: async () => body }); },
          fail(err) { reject(err); },
        });
      });
    },
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(LAYOUT_SOURCE, sandbox);
  vm.runInContext("preferredLayoutRevision = 0; // a page that has loaded the saved layout and its revision (#580)", sandbox);
  return { state, sandbox, pref: () => vm.runInContext("preferredResumeLayout", sandbox) };
}

const putsOf = (w) => w.state.requests.filter((r) => r.method === "PUT");
const getsOf = (w) => w.state.requests.filter((r) => r.method === "GET");

test("a Make default whose reply was lost reads the saved default back and applies what the server holds", async () => {
  const w = layoutWorld();
  const save = w.sandbox.savePreferredLayout("modern", null);
  w.state.requests[0].fail(new Error("Failed to fetch"));
  // (#576) Old assumption replaced: a lost reply was reported as the network error, which reads as a failure. The save may have been committed,
  // so the tap now says it is not confirmed, and later default saves are held (see uncertain_layout_saves.test.js).
  const result = plain(await save);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.unresolved, true, "a lost reply is not confirmed, not a plain failure");
  assert.match(result.message, /couldn’t confirm/i);
  await settle();
  assert.strictEqual(getsOf(w).length, 1, "one read of the saved default after the lost reply");
  assert.strictEqual(putsOf(w).length, 1, "the save itself is not sent again");
  getsOf(w)[0].respond(200, { layout: "traditional" }); // the server committed Traditional from another tab or the lost reply
  await settle();
  assert.strictEqual(w.pref(), "traditional", "the page shows the saved default, not the one whose reply was lost");
});

// (#576) Replaces the old test, which asserted that the next save was sent right after a lost reply. That is the ordering defect: the lost Modern
// save may still commit after a Traditional save, so the next save is held until the server answers for the lost one.
test("(#576) a read-back after a lost reply does not release the next default save, which is held and not sent", async () => {
  const w = layoutWorld();
  const lost = w.sandbox.savePreferredLayout("modern", null);
  const next = w.sandbox.savePreferredLayout("traditional", null);
  w.state.requests[0].fail(new Error("Failed to fetch"));
  await lost;
  const held = plain(await next);
  await settle();
  const get = getsOf(w)[0];
  assert.ok(get, "the read-back was sent");
  assert.strictEqual(putsOf(w).length, 1, "the next save is not sent while the lost one may still commit");
  assert.strictEqual(held.unresolved, true, "the next save reports that it was held");
  get.respond(200, { layout: "modern" }); // the read shows the server's saved default: it is applied, and it releases nothing
  await settle();
  assert.strictEqual(w.pref(), "modern", "the read-back shows what the server holds");
  assert.strictEqual(putsOf(w).length, 1, "reading the default sends nothing");
});

test("a save that never left the page (not sent) reads nothing back", async () => {
  const w = layoutWorld();
  const save = w.sandbox.savePreferredLayout("modern", null);
  const notSent = new Error("Couldn’t reach the sign-in service. Please try again.");
  notSent.notSent = true;
  w.state.requests[0].fail(notSent);
  assert.deepStrictEqual(plain(await save), { ok: false, message: notSent.message });
  await settle();
  assert.strictEqual(w.state.requests.length, 1, "nothing is sent after a save that was not sent");
  assert.strictEqual(w.pref(), "classic");
});

test("a save waiting its turn is not sent once the page has closed for another account", async () => {
  const w = layoutWorld();
  const first = w.sandbox.savePreferredLayout("modern", null);
  const second = w.sandbox.savePreferredLayout("traditional", null);
  w.state.locked = true;
  w.state.requests[0].respond(200, { layout: "modern" });
  await first;
  await settle();
  assert.strictEqual(w.state.requests.length, 1, "nothing is sent after the page closed");
  assert.deepStrictEqual(plain(await second), { ok: false, stale: true });
});

// ---- 2. login.js loadSkills() ----

// The function is taken from login.js as written and run in a VM with the globals it touches stubbed.
function loadSkillsWorld(replies) {
  const match = LOGIN_SOURCE.match(/async function loadSkills\(\) \{[\s\S]*?\n\}\n/);
  assert.ok(match, "loadSkills is found in login.js");
  const container = { textContent: "", children: [], appendChild(c) { this.children.push(c); return c; } };
  const sandbox = {
    document: { getElementById: (id) => (id === "skill-detail-list" ? container : null) },
    allSkills: [{ id: 1, name: "Previous skill" }],
    authedFetch: async () => replies.shift(),
    updateDashboardSummary: () => {},
    renderDetailCard: () => {},
    SKILL_FIELD_DEFS: {},
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(match[0], sandbox);
  return { sandbox, container, run: () => vm.runInContext("loadSkills()", sandbox) };
}

test("loadSkills reads the saved list and reports that it did", async () => {
  const list = [{ id: 2, name: "SQL" }];
  const w = loadSkillsWorld([{ ok: true, status: 200, json: async () => list }]);
  assert.strictEqual(await w.run(), true);
  assert.deepStrictEqual(plain(w.sandbox.allSkills), list);
});

test("a failed skills read keeps the list on screen and in allSkills, and reports that nothing was read", async () => {
  const w = loadSkillsWorld([{ ok: false, status: 500, json: async () => ({ detail: "Synthetic server error." }) }]);
  assert.strictEqual(await w.run(), false);
  assert.deepStrictEqual(plain(w.sandbox.allSkills), [{ id: 1, name: "Previous skill" }], "a failed read is not read as no skills");
  assert.strictEqual(w.container.children.length, 0, "the list was not redrawn as empty");
});

test("a malformed skills reply is not read as an empty list", async () => {
  const w = loadSkillsWorld([{ ok: true, status: 200, json: async () => ({ detail: "unexpected" }) }]);
  assert.strictEqual(await w.run(), false);
  assert.deepStrictEqual(plain(w.sandbox.allSkills), [{ id: 1, name: "Previous skill" }]);
});
