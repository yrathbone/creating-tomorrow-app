// General resume behavior (#611): an uncertain answer blocks the same details (for the account, in this tab, across a reload), a changed name is new
// work, only the shared Ready rule shows Ready, and a download is delivered only for the result it started with. Runs the real generalResumeResult.js,
// requestStatus.js, resumeDownload.js and generalResume.js in one VM per "page", with stand-in elements that record what changed. Synthetic data
// only. It is NOT a browser test: the real login.js wrapper and real clicks are checked in the synthetic browser run, separately.
// Run:  node --test backend/tests/frontend/general_resume_block_download.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");
const UNCERTAIN = "We couldn’t confirm whether your changes were saved.";

const IDS = ["general-resume-empty", "general-resume-form", "general-resume-loading", "general-resume-done", "general-resume-card",
  "general-resume-hero-btn-2", "general-resume-start-btn", "general-resume-cancel-btn", "general-resume-build-btn",
  "general-resume-error", "general-resume-download-btn", "general-resume-template", "general-resume-again-btn", "general-download-msg",
  "general-resume-status", "general-resume-heading"];

// Synthetic result with the generator's shape, and a legitimately sparse one.
const RESUME = {
  name: "Synthetic Person", contact: "synthetic@example.invalid", headline: "Synthetic headline", summary: "Synthetic summary.",
  skills: ["Synthetic skill"], experience: [{ title: "Synthetic role", subtitle: "Synthetic Org, Springfield, IL", bullets: ["Synthetic result."] }],
  education: ["Synthetic degree"],
};
const SPARSE = { name: "Synthetic Person", contact: "synthetic@example.invalid", headline: "", summary: "", skills: [], experience: [], education: [] };

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => ({}) };
}
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
function makeStore() {
  const data = new Map();
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) };
}
function brokenStore() {
  const fail = () => { throw new Error("storage is unavailable"); };
  return { getItem: fail, setItem: fail, removeItem: fail };
}

// One page: a fresh VM with the real scripts, the same tab storage when given, and the account that the page holds.
function makeWorld({ owner = "sub-a", store = makeStore(), registry = true, nextBuild = () => response(200, { resume_data: RESUME, resume_version_id: 9 }) } = {}) {
  const els = {};
  for (const id of IDS) {
    const handlers = {};
    els[id] = {
      id, hidden: false, disabled: false, value: "", textContent: "", scrollIntoView() {},
      focus() {},
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      fire(type, event = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(event))); },
    };
  }
  els["general-resume-template"].value = "classic";
  els["general-resume-error"].hidden = true;
  els["general-download-msg"].hidden = true;
  const listeners = {};
  const world = {
    els, saved: [], builds: [], downloads: [], store,
    profile: { display_name: "María José Peña-Núñez", contact_line: "Naperville, IL", links: [] },
    nextBuild, nextDownload: () => response(200, {}),
    click: (id) => els[id].fire("click"),
    text: (id) => els[id].textContent,
    lock() {
      world.currentOwner = null;
      if (registry) sandbox.CTRequestStatus.clear();
      (listeners["ct:page-locked"] || []).forEach((fn) => fn({ type: "ct:page-locked" }));
    },
    setOwner(v) { world.currentOwner = v; },
    currentOwner: owner,
  };
  const sandbox = {
    document: {
      getElementById: (id) => els[id] || null,
      createElement: () => ({ click() { world.saved.push(this.download); }, remove() {} }),
      body: { appendChild() {} },
    },
    URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
    alert() {},
    profileBasics: world.profile,
    headerContactText: (basics) => basics.contact_line,
    confirmHeaderDetails: () => true,
    startProcessingState() {}, stopProcessingState() {},
    formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    loadResumeVersions() {},
    authedFetch: async (url) => {
      if (/build-general-resume/.test(url)) {
        world.builds.push(url);
        return world.nextBuild();
      }
      if (/\/api\/generate/.test(url)) {
        world.downloads.push(url);
        return world.nextDownload();
      }
      throw new Error("unexpected request in this test: " + url);
    },
    sessionStorage: store,
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
  };
  sandbox.window = sandbox;
  sandbox.currentPageOwnerSub = () => world.currentOwner;
  vm.createContext(sandbox);
  const scripts = [read("js", "generalResumeResult.js")];
  if (registry) scripts.push(read("js", "requestStatus.js"));
  scripts.push(read("js", "resumeDownload.js"), read("js", "generalResume.js"));
  vm.runInContext(scripts.join("\n;\n"), sandbox);
  if (registry) sandbox.CTRequestStatus.setOwner("42");
  Object.assign(world, { sandbox });
  return world;
}

test("an uncertain answer (503) is shown as uncertain, and the same details are not sent again on this page", async () => {
  for (const registry of [true, false]) {
    const w = makeWorld({ registry, nextBuild: () => response(503, { detail: "Try again later." }) });
    await w.click("general-resume-build-btn");
    assert.strictEqual(w.builds.length, 1, "the first build is sent once");
    assert.strictEqual(w.text("general-resume-error"), UNCERTAIN);
    await w.click("general-resume-build-btn");
    assert.strictEqual(w.builds.length, 1, "the unchanged build is refused, nothing is sent (registry " + registry + ")");
    assert.strictEqual(w.text("general-resume-error"), UNCERTAIN);
    assert.strictEqual(w.els["general-resume-done"].hidden, true, "no Ready state");
  }
});

test("the form says so as it opens while the same details are blocked", async () => {
  const w = makeWorld({ nextBuild: () => response(503, {}) });
  await w.click("general-resume-build-btn");
  w.els["general-resume-error"].textContent = "";
  await w.click("general-resume-start-btn");
  assert.strictEqual(w.text("general-resume-error"), UNCERTAIN, "the copy is shown on open, not only after a press");
  assert.strictEqual(w.els["general-resume-error"].hidden, false);
});

test("a changed name or contact is different work and is sent; the earlier details stay blocked", async () => {
  const w = makeWorld({ nextBuild: () => response(503, {}) });
  await w.click("general-resume-build-btn");
  w.profile.display_name = "Changed Person";
  w.nextBuild = () => response(200, { resume_data: { ...RESUME, name: "Changed Person" }, resume_version_id: 11 });
  await w.click("general-resume-build-btn");
  assert.strictEqual(w.builds.length, 2, "the changed details are sent");
  assert.strictEqual(w.els["general-resume-done"].hidden, false, "and their Ready result is shown");
  w.profile.display_name = "María José Peña-Núñez";
  await w.click("general-resume-again-btn");
  await w.click("general-resume-build-btn");
  assert.strictEqual(w.builds.length, 2, "the original details are still refused after the Ready result of other details");
});

test("the block is kept for the tab across a reload, applies to the same account only, and holds when storage is unavailable", async () => {
  const store = makeStore();
  const first = makeWorld({ store, nextBuild: () => response(503, {}) });
  await first.click("general-resume-build-btn");
  const reloaded = makeWorld({ store }); // a reload of the same tab: the same storage, a new page
  await reloaded.click("general-resume-build-btn");
  assert.strictEqual(reloaded.builds.length, 0, "the same details are refused after a reload");
  assert.strictEqual(reloaded.text("general-resume-error"), UNCERTAIN);
  const otherAccount = makeWorld({ store, owner: "sub-b" });
  await otherAccount.click("general-resume-build-btn");
  assert.strictEqual(otherAccount.builds.length, 1, "another account in the same tab is not blocked by this one");
  const broken = makeWorld({ store: brokenStore(), nextBuild: () => response(503, {}) });
  await broken.click("general-resume-build-btn");
  await broken.click("general-resume-build-btn");
  assert.strictEqual(broken.builds.length, 0, "(#612) with storage unavailable nothing is sent: the record cannot be written and read back first");
  assert.strictEqual(broken.text("general-resume-error"), "This tab can’t keep a record of your request, so nothing was sent. Your details are still on the page.");
  assert.strictEqual(broken.els["general-resume-form"].hidden, false, "the details stay on the page");
});

test("only a valid Ready shows the result: 202, an empty object, a nonsense object, a missing version and a text status are all uncertain", async () => {
  const cases = [
    { status: 202, body: { resume_data: RESUME, resume_version_id: 9 } },
    { status: 200, body: { resume_data: {}, resume_version_id: 9 } },
    { status: 200, body: { resume_data: { foo: 1, bar: [] }, resume_version_id: 9 } },
    { status: 200, body: { resume_data: { name: "Synthetic Person" }, resume_version_id: 9 } },
    { status: 200, body: { resume_data: RESUME } },
    { status: 200, body: { resume_data: RESUME, resume_version_id: 0 } },
    { status: 200, body: { resume_data: RESUME, resume_version_id: "9" } },
    { status: "200", body: { resume_data: RESUME, resume_version_id: 9 } },
  ];
  for (const c of cases) {
    const w = makeWorld({ nextBuild: () => response(c.status, c.body) });
    await w.click("general-resume-build-btn");
    assert.strictEqual(w.els["general-resume-done"].hidden, true, `not Ready: ${JSON.stringify(c)}`);
    assert.strictEqual(w.text("general-resume-error"), UNCERTAIN, `uncertain copy: ${JSON.stringify(c)}`);
    assert.strictEqual(w.saved.length, 0);
  }
});

test("a legitimately sparse result is Ready and shown", async () => {
  const w = makeWorld({ nextBuild: () => response(200, { resume_data: SPARSE, resume_version_id: 9 }) });
  await w.click("general-resume-build-btn");
  assert.strictEqual(w.els["general-resume-done"].hidden, false);
  assert.strictEqual(w.els["general-resume-error"].hidden, true);
});

test("a build that a lock ends: its late answer changes no card state, and the same details stay blocked when the answer is uncertain", async () => {
  const store = makeStore();
  const w = makeWorld({ store });
  const pending = deferred();
  w.nextBuild = () => pending.promise;
  const running = w.click("general-resume-build-btn");
  w.lock();
  assert.strictEqual(w.els["general-resume-empty"].hidden, false, "the lock returns the card to its empty state");
  pending.resolve(response(503, {}));
  await running;
  assert.strictEqual(w.els["general-resume-done"].hidden, true, "the late answer shows no result");
  assert.strictEqual(w.els["general-resume-error"].hidden, true, "and no message");
  assert.strictEqual(w.els["general-resume-empty"].hidden, false, "and no state change");
  w.setOwner("sub-a");
  w.sandbox.CTRequestStatus.setOwner("42");
  await w.click("general-resume-build-btn");
  assert.strictEqual(w.builds.length, 1, "the same details are not sent again after the late uncertain answer");
});

test("a current download delivers the file once, bound to the result it started with", async () => {
  const w = makeWorld();
  await w.click("general-resume-build-btn");
  await w.click("general-resume-download-btn");
  assert.strictEqual(w.downloads.length, 1);
  assert.strictEqual(w.saved.length, 1, "the file is delivered");
  assert.match(w.saved[0], /\.docx$/);
  assert.strictEqual(w.els["general-resume-download-btn"].disabled, false);
});

test("a download in flight is never delivered after Build again", async () => {
  const w = makeWorld();
  await w.click("general-resume-build-btn");
  const pending = deferred();
  w.nextDownload = () => pending.promise;
  const download = w.click("general-resume-download-btn");
  await w.click("general-resume-again-btn");
  pending.resolve(response(200, {}));
  await download;
  assert.deepStrictEqual(w.saved, [], "no file is delivered for the discarded result");
  assert.strictEqual(w.els["general-resume-download-btn"].disabled, false, "the button is free again");
  assert.strictEqual(w.els["general-download-msg"].hidden, true, "no message is written");
});

test("a download in flight is never delivered after a new result replaces it", async () => {
  const w = makeWorld();
  await w.click("general-resume-build-btn");
  const pending = deferred();
  w.nextDownload = () => pending.promise;
  const download = w.click("general-resume-download-btn");
  w.nextBuild = () => response(200, { resume_data: { ...RESUME, name: "Second Person" }, resume_version_id: 12 });
  await w.click("general-resume-build-btn");
  pending.resolve(response(200, {}));
  await download;
  assert.deepStrictEqual(w.saved, [], "the earlier result is not delivered");
  assert.strictEqual(w.els["general-resume-download-btn"].disabled, false);
});

test("a download in flight is never delivered after a lock", async () => {
  const w = makeWorld();
  await w.click("general-resume-build-btn");
  const pending = deferred();
  w.nextDownload = () => pending.promise;
  const download = w.click("general-resume-download-btn");
  w.lock();
  pending.resolve(response(200, {}));
  await download;
  assert.deepStrictEqual(w.saved, [], "nothing from a locked page is delivered");
});

test("a stale download failure writes no message, a current one shows the server's words", async () => {
  const stale = makeWorld();
  await stale.click("general-resume-build-btn");
  const pending = deferred();
  stale.nextDownload = () => pending.promise;
  const download = stale.click("general-resume-download-btn");
  await stale.click("general-resume-again-btn");
  pending.reject(new Error("Synthetic failure after the result was discarded."));
  await download;
  assert.strictEqual(stale.els["general-download-msg"].hidden, true, "no message for a discarded result");

  const current = makeWorld();
  await current.click("general-resume-build-btn");
  current.nextDownload = () => response(500, { detail: "Synthetic server words." });
  await current.click("general-resume-download-btn");
  assert.strictEqual(current.els["general-download-msg"].hidden, false);
  assert.strictEqual(current.text("general-download-msg"), "Synthetic server words.");
  assert.deepStrictEqual(current.saved, []);
});

test("a request that never left the page is a known failure: it shows its own message, blocks nothing, and the same details may be sent", async () => {
  const w = makeWorld({ nextBuild: () => { throw Object.assign(new Error("Synthetic: nothing was sent"), { notSent: true }); } });
  await w.click("general-resume-build-btn");
  assert.strictEqual(w.builds.length, 1, "the page attempted one send that authedFetch refused before it left");
  assert.strictEqual(w.text("general-resume-error"), "Synthetic: nothing was sent", "the known failure is shown as itself, not as uncertain");
  assert.strictEqual(w.saved.length, 0);
  w.nextBuild = () => response(200, { resume_data: RESUME, resume_version_id: 9 });
  await w.click("general-resume-build-btn");
  assert.strictEqual(w.builds.length, 2, "nothing was saved, so the same details are not blocked");
  assert.strictEqual(w.els["general-resume-done"].hidden, false);
});
