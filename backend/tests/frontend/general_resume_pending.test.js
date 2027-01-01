// General resume pending record (#612): the record of a build is written and read back before its request is sent, so a reload, a lock or a lost
// reply cannot lose it. Only a definite answer removes a record, and only its own. Storage that cannot be read, written or read back refuses the build
// before anything is sent, and an unreadable record is never overwritten. The number of records is bounded and nothing is dropped to make room. A
// recovered unknown is shown as uncertain on a later page; a build still in progress on this page is not. Runs the real generalResumeResult.js,
// requestStatus.js, resumeDownload.js and generalResume.js in one VM per "page", with stand-in elements and a tab storage shared by the pages of a tab.
// Synthetic data only. It is NOT a browser test: the real login.js and real clicks are checked in the synthetic browser run, separately.
// Run:  node --test backend/tests/frontend/general_resume_pending.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");
const UNCERTAIN = "We couldn’t confirm whether your changes were saved.";
const STORAGE = "This tab can’t keep a record of your request, so nothing was sent. Your details are still on the page.";
const FULL = "This tab has too many unconfirmed resume requests, so nothing was sent. Your details are still on the page.";
const KEY = "ct.generalBuild.pending";
const BUILD = "general-resume-build-btn";

const IDS = ["general-resume-empty", "general-resume-form", "general-resume-loading", "general-resume-done", "general-resume-card",
  "general-resume-hero-btn-2", "general-resume-start-btn", "general-resume-cancel-btn", "general-resume-build-btn",
  "general-resume-error", "general-resume-download-btn", "general-resume-template", "general-resume-again-btn", "general-download-msg",
  "general-resume-status", "general-resume-heading"];

// Synthetic result with the generator's shape.
const RESUME = {
  name: "Synthetic Person", contact: "synthetic@example.invalid", headline: "Synthetic headline", summary: "Synthetic summary.",
  skills: ["Synthetic skill"], experience: [{ title: "Synthetic role", subtitle: "Synthetic Org, Springfield, IL", bullets: ["Synthetic result."] }],
  education: ["Synthetic degree"],
};
const READY = () => response(200, { resume_data: RESUME, resume_version_id: 9 });

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => ({}) };
}
function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}
// The tab's storage. Every page of one tab is given the same object.
function makeStore() {
  const data = new Map();
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) };
}
function brokenStore() {
  const fail = () => { throw new Error("storage is unavailable"); };
  return { getItem: fail, setItem: fail, removeItem: fail };
}
// Accepts writes and forgets them: only the read-back can tell.
function forgetfulStore() {
  return { getItem: () => null, setItem: () => {}, removeItem: () => {} };
}

// One page: a fresh VM with the real scripts, the tab storage given, and the account the page holds.
function makeWorld({ owner = "sub-a", store = makeStore(), nextBuild = READY } = {}) {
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
    els, builds: [], downloads: [], store,
    profile: { display_name: "María José Peña-Núñez", contact_line: "Naperville, IL", links: [] },
    nextBuild, nextDownload: () => response(200, {}),
    currentOwner: owner,
    click: (id) => els[id].fire("click"),
    text: (id) => els[id].textContent,
    lock() {
      world.currentOwner = null;
      world.sandbox.CTRequestStatus.clear();
      (listeners["ct:page-locked"] || []).forEach((fn) => fn({ type: "ct:page-locked" }));
    },
  };
  const sandbox = {
    document: {
      getElementById: (id) => els[id] || null,
      createElement: () => ({ click() { world.downloads.push(this.download); }, remove() {} }),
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
      if (/\/api\/generate/.test(url)) return world.nextDownload();
      throw new Error("unexpected request in this test: " + url);
    },
    sessionStorage: store,
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
  };
  sandbox.window = sandbox;
  sandbox.currentPageOwnerSub = () => world.currentOwner;
  vm.createContext(sandbox);
  vm.runInContext([read("js", "generalResumeResult.js"), read("js", "requestStatus.js"), read("js", "resumeDownload.js"), read("js", "generalResume.js")].join("\n;\n"), sandbox);
  sandbox.CTRequestStatus.setOwner("42");
  world.sandbox = sandbox;
  return world;
}

// The number of build requests sent from the pages given.
const sent = (...pages) => pages.reduce((n, p) => n + p.builds.length, 0);
const records = (store) => { const raw = store.getItem(KEY); return raw === null ? [] : JSON.parse(raw); };

test("(#612) a reload while the first request is still pending sends nothing; the record holds no name, contact or resume", async () => {
  const store = makeStore();
  const pending = deferred();
  const first = makeWorld({ store, nextBuild: () => pending.promise });
  const outstanding = first.click(BUILD); // not awaited: the request stays in flight
  assert.strictEqual(sent(first), 1, "the first request is sent once");
  assert.strictEqual(records(store).length, 1, "its record is written before the answer");
  assert.doesNotMatch(store.getItem(KEY), /Synthetic|Peña|Naperville|example\.invalid/, "the record holds no name, contact or resume");
  const reloaded = makeWorld({ store }); // the same tab, reloaded
  await reloaded.click(BUILD);
  assert.strictEqual(sent(reloaded), 0, "the reloaded page sends nothing for the same details");
  assert.strictEqual(reloaded.text("general-resume-error"), UNCERTAIN);
  pending.resolve(response(503, {}));
  await outstanding;
});

test("(#612) a lock and a reload before the old response: nothing new is sent; the late Ready clears its own record, then a new build is allowed", async () => {
  const store = makeStore();
  const pending = deferred();
  const first = makeWorld({ store, nextBuild: () => pending.promise });
  const outstanding = first.click(BUILD);
  first.lock();
  const reloaded = makeWorld({ store });
  await reloaded.click(BUILD);
  assert.strictEqual(sent(reloaded), 0, "after the lock and the reload, the same details are not sent");
  assert.strictEqual(reloaded.text("general-resume-error"), UNCERTAIN);
  pending.resolve(READY()); // a valid success, arriving at the page that was locked
  await outstanding;
  assert.strictEqual(records(store).length, 0, "the late success removed its own record");
  const after = makeWorld({ store });
  await after.click(BUILD);
  assert.strictEqual(sent(after), 1, "a definite success lifts the block for these details");
  assert.strictEqual(after.els["general-resume-done"].hidden, false);
});

test("(#612) a lost reply (the request fails after it may have been received) keeps the record; the page and a reload both block the same details", async () => {
  const store = makeStore();
  const first = makeWorld({ store, nextBuild: () => Promise.reject(new Error("connection lost")) });
  await first.click(BUILD);
  assert.strictEqual(sent(first), 1);
  assert.strictEqual(first.text("general-resume-error"), UNCERTAIN);
  await first.click(BUILD);
  assert.strictEqual(sent(first), 1, "the same details are not sent again on this page");
  const reloaded = makeWorld({ store });
  await reloaded.click(BUILD);
  assert.strictEqual(sent(reloaded), 0, "nor after a reload");
  assert.strictEqual(records(store).length, 1);
});

test("(#612) storage that cannot be read, written or read back sends nothing and says so; the details stay on the page", async () => {
  for (const [name, store] of [["unavailable", brokenStore()], ["accepts writes but keeps none", forgetfulStore()]]) {
    const w = makeWorld({ store });
    w.els["general-resume-loading"].hidden = true; // the stand-in starts with every element shown
    await w.click(BUILD);
    assert.strictEqual(sent(w), 0, name);
    assert.strictEqual(w.text("general-resume-error"), STORAGE, name);
    assert.strictEqual(w.els["general-resume-form"].hidden, false, name + ": the details stay on the page");
    assert.strictEqual(w.els["general-resume-loading"].hidden, true, name + ": no loading state");
  }
});

test("(#612) a reload whose tab storage cannot be read sends nothing", async () => {
  const store = makeStore();
  const first = makeWorld({ store, nextBuild: () => response(503, {}) });
  await first.click(BUILD);
  const reloaded = makeWorld({ store: brokenStore() });
  await reloaded.click(BUILD);
  assert.strictEqual(sent(reloaded), 0);
  assert.strictEqual(reloaded.text("general-resume-error"), STORAGE);
});

test("(#612) storage that is corrupt or holds anything other than records sends nothing, and is never overwritten", async () => {
  const cases = ["{not json", "", "[1,2]", "{\"owner\":\"sub-a\",\"fp\":\"x\",\"op\":\"y\"}", "[{\"owner\":\"sub-a\"}]"];
  for (const raw of cases) {
    const store = makeStore();
    store.setItem(KEY, raw);
    const w = makeWorld({ store });
    await w.click(BUILD);
    assert.strictEqual(sent(w), 0, JSON.stringify(raw));
    assert.strictEqual(w.text("general-resume-error"), STORAGE, JSON.stringify(raw));
    assert.strictEqual(store.getItem(KEY), raw, "the unreadable record is left as it was");
  }
});

test("(#612) the bound refuses a further build instead of dropping an unresolved record", async () => {
  const store = makeStore();
  const pages = [];
  for (let i = 0; i < 25; i += 1) {
    const w = makeWorld({ store, nextBuild: () => response(503, {}) });
    w.profile.display_name = "Synthetic Person " + i;
    await w.click(BUILD);
    pages.push(w);
  }
  assert.strictEqual(sent(...pages), 25, "each of the 25 details is sent once");
  assert.strictEqual(records(store).length, 25);
  const extra = makeWorld({ store });
  extra.profile.display_name = "Synthetic Person 25";
  await extra.click(BUILD);
  assert.strictEqual(sent(extra), 0, "a 26th set of details is refused");
  assert.strictEqual(extra.text("general-resume-error"), FULL);
  assert.strictEqual(records(store).length, 25, "nothing was dropped to make room");
  const earliest = makeWorld({ store });
  earliest.profile.display_name = "Synthetic Person 0";
  await earliest.click(BUILD);
  assert.strictEqual(sent(earliest), 0, "the earliest details are still blocked after the refusal and a reload");
});

test("(#612) a definite refusal removes only its own record; the other details stay blocked", async () => {
  const store = makeStore();
  const a = makeWorld({ store, nextBuild: () => response(503, {}) });
  await a.click(BUILD); // details A: uncertain, recorded
  a.profile.display_name = "Synthetic Person B";
  a.nextBuild = () => response(422, { detail: "Check the details." });
  await a.click(BUILD); // details B: refused before any write
  assert.strictEqual(sent(a), 2);
  assert.strictEqual(records(store).length, 1, "only details B's record was removed");
  a.profile.display_name = "María José Peña-Núñez";
  await a.click(BUILD);
  assert.strictEqual(sent(a), 2, "details A stay blocked");
  assert.strictEqual(a.text("general-resume-error"), UNCERTAIN);
});

test("(#612) a request that never left the page clears its own record, and the same details may be built again", async () => {
  const store = makeStore();
  const w = makeWorld({ store, nextBuild: () => { throw Object.assign(new Error("Couldn’t reach the sign-in service."), { notSent: true }); } });
  await w.click(BUILD);
  assert.strictEqual(sent(w), 1);
  assert.strictEqual(records(store).length, 0, "nothing was sent, so nothing is recorded");
  w.nextBuild = READY;
  await w.click(BUILD);
  assert.strictEqual(sent(w), 2);
  assert.strictEqual(w.els["general-resume-done"].hidden, false);
});

test("(#612) a late answer of an older attempt clears only its own record and never a newer one", async () => {
  const store = makeStore();
  const old = deferred();
  const w = makeWorld({ store, nextBuild: () => old.promise });
  const outstanding = w.click(BUILD); // details A in flight
  w.lock();
  w.currentOwner = "sub-a"; // signed in again on this page
  w.sandbox.CTRequestStatus.setOwner("42");
  w.profile.display_name = "Synthetic Person B";
  const newer = deferred();
  w.nextBuild = () => newer.promise;
  const second = w.click(BUILD); // details B in flight
  assert.strictEqual(records(store).length, 2);
  old.resolve(READY()); // A's late success
  await outstanding;
  const left = records(store);
  assert.strictEqual(left.length, 1, "only A's record was removed");
  assert.strictEqual(left[0].fp !== undefined, true);
  newer.resolve(response(503, {}));
  await second;
  const reloaded = makeWorld({ store });
  reloaded.profile.display_name = "Synthetic Person B";
  await reloaded.click(BUILD);
  assert.strictEqual(sent(reloaded), 0, "B is still blocked, so the newer attempt's record survived");
  reloaded.profile.display_name = "María José Peña-Núñez";
  await reloaded.click(BUILD);
  assert.strictEqual(sent(reloaded), 1, "A was released by its own success");
});

test("(#612) another account in the same tab is not blocked by this account's record", async () => {
  const store = makeStore();
  const a = makeWorld({ store, nextBuild: () => response(503, {}) });
  await a.click(BUILD);
  const b = makeWorld({ store, owner: "sub-b", nextBuild: READY });
  await b.click(BUILD);
  assert.strictEqual(sent(b), 1, "account B sends its own build");
  assert.strictEqual(b.els["general-resume-done"].hidden, false);
  assert.strictEqual(records(store).length, 1, "A's record is still there, and B's was removed by its own Ready");
});

test("(#612) a second press while the first request is in flight is the active duplicate: nothing is sent and nothing is shown as uncertain", async () => {
  const store = makeStore();
  const pending = deferred();
  const w = makeWorld({ store, nextBuild: () => pending.promise });
  const outstanding = w.click(BUILD);
  await w.click(BUILD);
  assert.strictEqual(sent(w), 1);
  assert.strictEqual(records(store).length, 1, "no second record");
  assert.strictEqual(w.text("general-resume-error"), "", "the active duplicate shows no uncertain copy");
  assert.strictEqual(w.sandbox.CTGeneralResumePending.recovered().length, 0, "a live request is not a recovered unknown");
  pending.resolve(response(503, {}));
  await outstanding;
});

test("(#612) a recovered unknown is listed as uncertain on a later page; this page's own request is listed through the registry, never twice", async () => {
  const store = makeStore();
  const pending = deferred();
  const first = makeWorld({ store, nextBuild: () => pending.promise });
  const outstanding = first.click(BUILD);
  assert.strictEqual(first.sandbox.CTRequestStatus.hasActive("general-build"), true, "this page shows it as active");
  const later = makeWorld({ store });
  const items = later.sandbox.CTGeneralResumePending.recovered();
  assert.strictEqual(items.length, 1, "one recovered unknown");
  assert.strictEqual(items[0].label, "General resume");
  assert.strictEqual(items[0].state, "uncertain");
  assert.strictEqual(items[0].message, UNCERTAIN);
  assert.strictEqual(later.sandbox.CTRequestStatus.hasActive("general-build"), false, "a later page never shows it as active");
  pending.resolve(response(503, {}));
  await outstanding;
  assert.strictEqual(first.sandbox.CTGeneralResumePending.recovered().length, 0, "the registry shows this page's own uncertain item");
  assert.strictEqual(later.sandbox.CTGeneralResumePending.recovered().length, 1);
});

test("(#612) a refused build keeps the result already on the page, and changes no card state", async () => {
  let failing = false;
  const inner = makeStore();
  const store = {
    getItem: (k) => { if (failing) throw new Error("unavailable"); return inner.getItem(k); },
    setItem: (k, v) => { if (failing) throw new Error("unavailable"); inner.setItem(k, v); },
    removeItem: (k) => { if (failing) throw new Error("unavailable"); inner.removeItem(k); },
  };
  const w = makeWorld({ store });
  await w.click(BUILD);
  assert.strictEqual(w.els["general-resume-done"].hidden, false, "the first result is shown");
  failing = true;
  await w.click(BUILD);
  assert.strictEqual(sent(w), 1, "the second build was not sent");
  assert.strictEqual(w.text("general-resume-error"), STORAGE);
  assert.strictEqual(w.els["general-resume-done"].hidden, false, "the earlier result stays");
  assert.notStrictEqual(vm.runInContext("generalResumeState.resumeData", w.sandbox), null, "the earlier result is still held");
});

test("(#612) an invalid or unclear answer keeps the record: 202, an empty object, a nonsense object, a missing version, a text status", async () => {
  const answers = [
    response(202, { resume_data: RESUME, resume_version_id: 9 }),
    response(200, { resume_data: {}, resume_version_id: 9 }),
    response(200, { resume_data: { foo: 1, bar: [] }, resume_version_id: 9 }),
    response(200, { resume_data: RESUME }),
    { status: "200", ok: true, json: async () => ({ resume_data: RESUME, resume_version_id: 9 }), blob: async () => ({}) },
  ];
  for (const answer of answers) {
    const store = makeStore();
    const w = makeWorld({ store, nextBuild: () => answer });
    await w.click(BUILD);
    assert.strictEqual(w.els["general-resume-done"].hidden, true, "never Ready");
    assert.strictEqual(records(store).length, 1, "the record is kept");
    const reloaded = makeWorld({ store });
    await reloaded.click(BUILD);
    assert.strictEqual(sent(reloaded), 0, "the same details stay blocked after a reload");
  }
});

test("(#612) a definite refusal (422) is refused without a record, and the same details may be sent again", async () => {
  const store = makeStore();
  const w = makeWorld({ store, nextBuild: () => response(422, { detail: "Check the details." }) });
  await w.click(BUILD);
  assert.strictEqual(records(store).length, 0);
  assert.strictEqual(w.text("general-resume-error"), "Check the details.");
  w.nextBuild = READY;
  await w.click(BUILD);
  assert.strictEqual(sent(w), 2);
});

// (#613) A lock ends the build in progress. Its unresolved record is then a recovered unknown on this page, once, even when the same account is
// verified again without a reload. The #612 P2: the lock left the attempt marked as live, so the record stayed hidden and the count was 0, not 1.
const reverify = (w) => { w.currentOwner = "sub-a"; w.sandbox.CTRequestStatus.setOwner("42"); };
const summaryCounts = (w) => {
  const s = w.sandbox.CTRequestStatus.summary();
  return { active: s.active.length, attention: s.needsAttention.length, ready: s.ready.length };
};

test("(#613) a lock while the request is pending, then deliberate re-verification of the same account without a reload: one recovered unknown, uncertain copy, never Active or Ready", async () => {
  const store = makeStore();
  const pending = deferred();
  const w = makeWorld({ store, nextBuild: () => pending.promise });
  const outstanding = w.click(BUILD);
  w.lock();
  reverify(w);
  const items = w.sandbox.CTGeneralResumePending.recovered();
  assert.strictEqual(items.length, 1, "exactly one unresolved same-owner item");
  assert.strictEqual(items[0].label, "General resume");
  assert.strictEqual(items[0].state, "uncertain");
  assert.strictEqual(items[0].message, UNCERTAIN);
  assert.strictEqual(w.sandbox.CTRequestStatus.hasActive("general-build"), false, "never Active");
  assert.deepStrictEqual(summaryCounts(w), { active: 0, attention: 0, ready: 0 }, "the registry holds nothing for the ended build");
  await w.click(BUILD);
  assert.strictEqual(sent(w), 1, "the same details stay blocked after the re-verification");
  assert.strictEqual(w.text("general-resume-error"), UNCERTAIN);
  pending.resolve(response(503, {})); // the old answer keeps its own record
  await outstanding;
  assert.strictEqual(records(store).length, 1, "the uncertain answer keeps the record");
  assert.strictEqual(w.sandbox.CTGeneralResumePending.recovered().length, 1, "still one item");
  assert.strictEqual(w.els["general-resume-done"].hidden, true, "the locked page shows no card for the old answer");
});

test("(#613) after the lock and the re-verification, a late success removes only its own item, and the same details may then be built", async () => {
  const store = makeStore();
  const pending = deferred();
  const w = makeWorld({ store, nextBuild: () => pending.promise });
  const outstanding = w.click(BUILD);
  w.lock();
  reverify(w);
  assert.strictEqual(w.sandbox.CTGeneralResumePending.recovered().length, 1);
  pending.resolve(READY());
  await outstanding;
  assert.strictEqual(records(store).length, 0, "the late success removed its own record");
  assert.strictEqual(w.sandbox.CTGeneralResumePending.recovered().length, 0, "no item remains");
  assert.strictEqual(w.els["general-resume-done"].hidden, true, "a late success on a locked page shows no card");
  await w.click(BUILD);
  assert.strictEqual(sent(w), 2, "the same details may be built after a definite success");
  assert.strictEqual(w.els["general-resume-done"].hidden, false);
});

test("(#613) after the lock and the re-verification: a late refusal clears its own item; a late 408, 429 or 500 keeps it", async () => {
  const cases = [[response(422, { detail: "Check the details." }), false], [response(408, {}), true], [response(429, {}), true], [response(500, {}), true]];
  for (const [answer, remains] of cases) {
    const store = makeStore();
    const pending = deferred();
    const w = makeWorld({ store, nextBuild: () => pending.promise });
    const outstanding = w.click(BUILD);
    w.lock();
    reverify(w);
    assert.strictEqual(w.sandbox.CTGeneralResumePending.recovered().length, 1, "status " + answer.status + ": listed once while the late answer is awaited");
    pending.resolve(answer);
    await outstanding;
    const label = "status " + answer.status;
    assert.strictEqual(records(store).length, remains ? 1 : 0, label + ": the record is kept only for an uncertain answer");
    assert.strictEqual(w.sandbox.CTGeneralResumePending.recovered().length, remains ? 1 : 0, label + ": the item");
  }
});

test("(#613) a request that never returns: another account sees nothing; the same account sees one after re-verification and after a reload", async () => {
  const store = makeStore();
  const w = makeWorld({ store, nextBuild: () => new Promise(() => {}) }); // never answers
  w.click(BUILD);
  w.lock();
  const other = makeWorld({ store, owner: "sub-b" });
  assert.strictEqual(other.sandbox.CTGeneralResumePending.recovered().length, 0, "another account sees nothing");
  reverify(w);
  assert.strictEqual(w.sandbox.CTGeneralResumePending.recovered().length, 1, "the same account sees exactly one");
  const later = makeWorld({ store });
  assert.strictEqual(later.sandbox.CTGeneralResumePending.recovered().length, 1, "and so does a reload");
  assert.strictEqual(sent(w, later), 1, "nothing was sent again");
});

test("(#613) after the lock and the re-verification, a different build is Active and the old unknown is listed once, never as Active", async () => {
  const store = makeStore();
  const old = deferred();
  const w = makeWorld({ store, nextBuild: () => old.promise });
  const outstanding = w.click(BUILD);
  w.lock();
  reverify(w);
  w.profile.display_name = "Synthetic Person B";
  const newer = deferred();
  w.nextBuild = () => newer.promise;
  const second = w.click(BUILD);
  assert.deepStrictEqual(summaryCounts(w), { active: 1, attention: 0, ready: 0 }, "the new build is the only Active item");
  const items = w.sandbox.CTGeneralResumePending.recovered();
  assert.strictEqual(items.length, 1, "the old attempt is listed once");
  assert.strictEqual(items[0].state, "uncertain");
  newer.resolve(response(503, {}));
  old.resolve(response(503, {}));
  await Promise.all([outstanding, second]);
  assert.strictEqual(records(store).length, 2, "both uncertain answers keep their own records");
});
