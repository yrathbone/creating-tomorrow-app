// Operation keys and the layout revision on the page (#580, migration 0024).
// The helper (frontend/career/js/operationKeys.js) and the layout save (frontend/career/js/resumeLayout.js) run in bare VM sandboxes with a
// stub authedFetch that answers like the server would. Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function helperSandbox(extra = {}) {
  const sandbox = { ...extra };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  return sandbox;
}

// ---- the helper -------------------------------------------------------

test("a key is a random UUID, and the same request in the same slot keeps it", () => {
  const keys = helperSandbox();
  const payload = { name: "Scheduling", source_text: null, experience_id: null };
  const first = keys.CTOperationKeys.headersFor("skill-add", payload)["Idempotency-Key"];
  assert.match(first, UUID);
  assert.strictEqual(keys.CTOperationKeys.headersFor("skill-add", { ...payload })["Idempotency-Key"], first, "same request, same key");
});

test("a different request in the same slot gets a new key, and another slot never shares a key", () => {
  const keys = helperSandbox();
  const a = keys.CTOperationKeys.headersFor("skill-add", { name: "Scheduling" })["Idempotency-Key"];
  const b = keys.CTOperationKeys.headersFor("skill-add", { name: "Bookkeeping" })["Idempotency-Key"];
  const other = keys.CTOperationKeys.headersFor("bulk-skill:7", { name: "Scheduling" })["Idempotency-Key"];
  assert.notStrictEqual(a, b);
  assert.notStrictEqual(a, other);
});

test("a definite answer releases the key: the next save of the same request is a new intent", () => {
  const keys = helperSandbox();
  const payload = { name: "Scheduling" };
  const first = keys.CTOperationKeys.headersFor("skill-add", payload)["Idempotency-Key"];
  keys.CTOperationKeys.resolve("skill-add", 200);
  assert.notStrictEqual(keys.CTOperationKeys.headersFor("skill-add", payload)["Idempotency-Key"], first);
});

test("an uncertain answer keeps the key, so a repeat of the same request replays it", () => {
  const keys = helperSandbox();
  const payload = { name: "Scheduling" };
  const first = keys.CTOperationKeys.headersFor("skill-add", payload)["Idempotency-Key"];
  for (const status of [408, 500, 502, 503]) {
    keys.CTOperationKeys.resolve("skill-add", status);
    assert.strictEqual(keys.CTOperationKeys.headersFor("skill-add", payload)["Idempotency-Key"], first, `status ${status} keeps the key`);
  }
});

test("definite refusals release the key", () => {
  const keys = helperSandbox();
  for (const status of [400, 401, 404, 409, 422]) {
    const payload = { name: "Scheduling " + status };
    const first = keys.CTOperationKeys.headersFor("skill-add", payload)["Idempotency-Key"];
    keys.CTOperationKeys.resolve("skill-add", status);
    assert.notStrictEqual(keys.CTOperationKeys.headersFor("skill-add", payload)["Idempotency-Key"], first, `status ${status} releases the key`);
  }
});

test("only 408 and 5xx are uncertain; a 4xx other than 408 saved nothing", () => {
  const { CTOperationKeys } = helperSandbox();
  for (const status of [408, 500, 503, 599]) assert.strictEqual(CTOperationKeys.answerIsUncertain(status), true, String(status));
  for (const status of [200, 201, 400, 401, 403, 409, 422]) assert.strictEqual(CTOperationKeys.answerIsUncertain(status), false, String(status));
});

test("without secure randomness no key is made: the error says nothing was saved and is marked as not sent", () => {
  const keys = helperSandbox({ crypto: {} });
  assert.throws(() => keys.CTOperationKeys.headersFor("skill-add", { name: "x" }), (err) => err.notSent === true && /nothing was saved/.test(err.message));
});

// ---- every skill save carries a key -----------------------------------

test("every POST to /api/career/skills on the page carries a key and is resolved after its answer", () => {
  const files = [
    ["career", "login.js"], ["career", "js", "bulkSkills.js"], ["career", "js", "jobMatch.js"],
    ["career", "js", "skillTidy.js"], ["career", "js", "resumeReview.js"], ["spotlight.js"],
  ];
  const spotlight = fs.readFileSync(path.join(__dirname, "..", "..", "..", "frontend", "spotlight.js"), "utf8");
  let posts = 0;
  for (const parts of files) {
    const source = parts[0] === "career" ? read(...parts.slice(1)) : spotlight;
    const calls = source.match(/(?:authedFetch|fetch)\("\/api\/career\/skills", \{[\s\S]*?\n\s*\}\);?/g) || [];
    for (const call of calls) {
      if (!/method: "POST"/.test(call)) continue;
      posts += 1;
      // The key comes from CTOperationKeys.run (#582) or the legacy headersFor form; either way the request carries it.
      assert.match(call, /\.\.\.(?:headers\b|CTOperationKeys\.headersFor\()/, `a skill save without a key in ${parts.join("/")}: ${call.slice(0, 80)}`);
    }
    const resolves = (source.match(/CTOperationKeys\.(?:run|resolve)\(/g) || []).length;
    const keyedPosts = calls.filter((c) => /method: "POST"/.test(c)).length;
    assert.ok(resolves >= keyedPosts, `${parts.join("/")}: every keyed save is resolved after its answer`);
  }
  assert.strictEqual(posts, 7, "seven skill-save call sites on the page");
});

// ---- the layout save --------------------------------------------------

function layoutWorld(script) {
  const calls = [];
  const sandbox = {
    authedFetch: async (url, opts) => {
      calls.push({ url, opts });
      return script(url, opts, calls);
    },
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(read("js", "resumeLayout.js"), sandbox);
  vm.runInContext("preferredLayoutRevision = 0; // loaded from the server before any save", sandbox);
  return {
    sandbox,
    calls,
    pref: () => vm.runInContext("preferredResumeLayout", sandbox),
    rev: () => vm.runInContext("preferredLayoutRevision", sandbox),
    save: (layout) => vm.runInContext(`savePreferredLayout(${JSON.stringify(layout)}, null)`, sandbox),
  };
}
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const isPut = (c) => c.opts && c.opts.method === "PUT";
const isGet = (c) => !c.opts || !c.opts.method || c.opts.method === "GET";

test("a save names the revision it is based on, carries a key, and moves the page to the new revision", async () => {
  const world = layoutWorld((url, opts, calls) => (calls.length === 1 ? json(200, { layout: "modern", revision: 1 }) : json(200, { layout: "traditional", revision: 2 })));
  const result = JSON.parse(JSON.stringify(await world.save("modern")));
  assert.deepStrictEqual(result, { ok: true, layout: "modern" });
  const first = world.calls[0];
  assert.deepStrictEqual(JSON.parse(first.opts.body), { layout: "modern", expected_revision: 0 });
  assert.match(first.opts.headers["Idempotency-Key"], UUID);
  assert.strictEqual(world.rev(), 1);
  // the next choice is based on revision 1, and it is a new intent with a new key
  const second = JSON.parse(JSON.stringify(await world.save("traditional")));
  assert.deepStrictEqual(second, { ok: true, layout: "traditional" });
  assert.deepStrictEqual(JSON.parse(world.calls[1].opts.body), { layout: "traditional", expected_revision: 1 });
  assert.notStrictEqual(world.calls[1].opts.headers["Idempotency-Key"], first.opts.headers["Idempotency-Key"]);
  assert.strictEqual(world.rev(), 2);
});

test("a stale-revision refusal adopts the server's layout and revision, and says the choice was not saved", async () => {
  const world = layoutWorld(() => json(409, {
    detail: "The resume layout was changed in another tab or on another device.",
    code: "layout_changed",
    layout: "modern",
    revision: 3,
  }));
  const result = JSON.parse(JSON.stringify(await world.save("traditional")));
  assert.strictEqual(result.ok, false);
  assert.match(result.message, /was changed in another tab or on another device, so this choice was not saved/);
  assert.strictEqual(world.pref(), "modern", "the server's layout is the one the page now shows");
  assert.strictEqual(world.rev(), 3, "the server's revision is the one the next save names");
  assert.strictEqual(world.calls.length, 1, "nothing was re-sent after the refusal");
});

test("a replayed answer makes the page read the revision again before its next save", async () => {
  const world = layoutWorld((url, opts, calls) => {
    if (isGet({ opts })) return json(200, { layout: "modern", revision: 4 });
    return calls.length === 1 ? json(200, { layout: "modern", revision: 1, replayed: true }) : json(200, { layout: "traditional", revision: 5 });
  });
  await world.save("modern");
  assert.strictEqual(world.rev(), null, "a replay names an older revision, so none is kept");
  await world.save("traditional");
  assert.ok(world.calls.some((c) => isGet(c)), "the page read the layout before saving again");
  const put = world.calls.filter((c) => isPut(c)).pop();
  assert.deepStrictEqual(JSON.parse(put.opts.body), { layout: "traditional", expected_revision: 4 });
});

test("with no revision known and no way to read one, nothing is sent", async () => {
  const world = layoutWorld(() => json(500, { detail: "unavailable" }));
  vm.runInContext("preferredLayoutRevision = null;", world.sandbox);
  const result = JSON.parse(JSON.stringify(await world.save("modern")));
  assert.strictEqual(result.ok, false);
  assert.match(result.message, /nothing was changed/);
  assert.ok(!world.calls.some((c) => isPut(c)), "no save was sent without a revision");
});

test("a save that is uncertain holds the saves behind it, and the key it used is not released", async () => {
  let puts = 0;
  const world = layoutWorld((url, opts) => {
    if (isPut({ opts })) {
      puts += 1;
      return json(503, { detail: "not available" });
    }
    return json(200, { layout: "classic", revision: 0 });
  });
  const result = JSON.parse(JSON.stringify(await world.save("modern")));
  assert.strictEqual(result.unresolved, true, "a 503 is uncertain, not a refusal");
  const held = JSON.parse(JSON.stringify(await world.save("traditional")));
  assert.strictEqual(puts, 1, "the next save is not sent while this one is unresolved");
  assert.strictEqual(held.unresolved, true);
});

// ---- per-attempt settlement, owner-scoped record and reconcile (#582) --------------------------------------------------

const P1 = { name: "Scheduling", source_text: null, experience_id: null };
const P2 = { name: "Bookkeeping", source_text: null, experience_id: null };
const STORE = "ct.operationKeys.v1";

function storageStub() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
}

test("two unresolved intents in one slot both keep their keys; neither overwrites the other", () => {
  const api = helperSandbox().CTOperationKeys;
  const a = api.begin("skill-add", P1);
  const b = api.begin("skill-add", P2);
  a.finish(503);
  b.finish(503);
  assert.notStrictEqual(a.key, b.key);
  assert.strictEqual(api.headersFor("skill-add", P1)["Idempotency-Key"], a.key, "the first intent kept its key");
  assert.strictEqual(api.headersFor("skill-add", P2)["Idempotency-Key"], b.key, "the second intent kept its key");
});

test("a late definite reply for an older intent releases only that intent, not a newer one in the same slot", () => {
  const api = helperSandbox().CTOperationKeys;
  const older = api.begin("skill-add", P1);
  const newer = api.begin("skill-add", P2);
  newer.finish(503); // the newer intent is still unresolved
  older.finish(200); // a late success for the older intent
  assert.strictEqual(api.headersFor("skill-add", P2)["Idempotency-Key"], newer.key, "the newer intent keeps its key");
  assert.notStrictEqual(api.headersFor("skill-add", P1)["Idempotency-Key"], older.key, "the older intent was released");
});

test("an attempt settles once: an uncertain answer keeps the key, a later finish is ignored, and notSent releases", () => {
  const api = helperSandbox().CTOperationKeys;
  const a = api.begin("skill-add", P1);
  a.finish(503);
  a.finish(200); // ignored: the attempt already settled
  assert.strictEqual(api.headersFor("skill-add", P1)["Idempotency-Key"], a.key, "the uncertain answer kept the key");
  const b = api.begin("bulk", P1);
  b.notSent();
  assert.notStrictEqual(api.headersFor("bulk", P1)["Idempotency-Key"], b.key, "a request that never left the page holds nothing");
});

test("the same request in flight twice keeps its key until both attempts have answered", () => {
  const api = helperSandbox().CTOperationKeys;
  const first = api.begin("skill-add", P1);
  const second = api.begin("skill-add", P1);
  assert.strictEqual(first.key, second.key, "the same request shares one key");
  first.finish(200); // definite, but the second attempt is still in flight
  assert.strictEqual(api.headersFor("skill-add", P1)["Idempotency-Key"], first.key, "still held while the second attempt is in flight");
  second.finish(503);
  // #585 changed this last step: a definite success is final for its key, so a late uncertain answer no longer reopens it (the
  // 584 behavior kept a spurious unresolved record after a confirmed success).
  assert.notStrictEqual(api.headersFor("skill-add", P1)["Idempotency-Key"], first.key, "#585: a late uncertain second answer does not reopen the key");
});

test("run() settles each attempt from its response, keeps the key after a lost reply, and releases it when nothing was sent", async () => {
  const api = helperSandbox().CTOperationKeys;
  let firstKey = null;
  const ok = await api.run("slot", P1, null, async (headers) => {
    firstKey = headers["Idempotency-Key"];
    return { status: 200, ok: true };
  });
  assert.strictEqual(ok.status, 200);
  assert.notStrictEqual(api.headersFor("slot", P1)["Idempotency-Key"], firstKey, "a definite answer released the key");

  let lostKey = null;
  await api.run("slot", P1, null, async (headers) => {
    lostKey = headers["Idempotency-Key"];
    throw new Error("connection lost");
  }).catch((err) => assert.strictEqual(err.message, "connection lost"));
  let retriedKey = null;
  await api.run("slot", P1, null, async (headers) => {
    retriedKey = headers["Idempotency-Key"];
    return { status: 200, ok: true };
  });
  assert.strictEqual(retriedKey, lostKey, "after a lost reply the same request repeats its key, so the server replays it");

  let notSentKey = null;
  await api.run("slot-b", P1, null, async (headers) => {
    notSentKey = headers["Idempotency-Key"];
    const err = new Error("never left");
    err.notSent = true;
    throw err;
  }).catch(() => {});
  assert.notStrictEqual(api.headersFor("slot-b", P1)["Idempotency-Key"], notSentKey, "a request that never left the page releases its key");
});

test("an owner-scoped attempt is recorded by key only: no request content is stored, and a definite answer removes the record", () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("compare-skill:x", { name: "Confidential Skill Name", source_text: null, experience_id: null }, "scope-a");
  const stored = session.getItem(STORE);
  assert.ok(stored.includes(a.key), "the key is recorded for reconcile");
  assert.ok(!stored.includes("Confidential Skill Name"), "no request content is written to storage");
  a.finish(503);
  assert.ok(session.getItem(STORE).includes(a.key), "an uncertain attempt keeps its record");
  const b = api.begin("compare-skill:x", { name: "Confidential Skill Name", source_text: null, experience_id: null }, "scope-a");
  b.finish(200);
  assert.ok(!(session.getItem(STORE) || "").includes(a.key), "a definite answer removes the record");
});

test("reconcile acts only on a confirmed receipt for the same owner and operation; a 404 is not a refusal and keeps its record", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const b = api.begin("s2", P2, "scope-a");
  b.finish(503);
  const c = api.begin("s3", P1, "scope-b");
  c.finish(503);
  const probed = [];
  const routeOf = () => "skills.create";
  const outcomes = JSON.parse(JSON.stringify(await api.reconcile("scope-a", async (key) => {
    probed.push(key);
    return key === a.key ? { status: 200, route: "skills.create" } : 404;
  }, routeOf)));
  assert.deepStrictEqual([...probed].sort(), [a.key, b.key].sort(), "another owner's key is never probed");
  assert.deepStrictEqual(outcomes.find((o) => o.key === a.key), { key: a.key, kind: "s1", saved: true, state: "saved" });
  assert.deepStrictEqual(outcomes.find((o) => o.key === b.key), { key: b.key, kind: "s2", saved: null, state: "not-confirmed" });
  const left = session.getItem(STORE) || "";
  assert.ok(!left.includes(a.key), "a confirmed save removes its record");
  assert.ok(left.includes(b.key), "a 404 is not a refusal: its record is kept");
  assert.ok(left.includes(c.key), "another owner's record is left alone");
});

test("reconcile keeps a record when the answer is not definite", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const outcomes = JSON.parse(JSON.stringify(await api.reconcile("scope-a", async () => 503)));
  assert.deepStrictEqual(outcomes, [{ key: a.key, kind: "s1", saved: null, state: "unknown" }]);
  assert.ok(session.getItem(STORE).includes(a.key), "an unknown answer keeps the record for a later check");
});

test("a delayed commit: a 404 keeps the record, and a receipt that lands later still resolves it", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const routeOf = () => "skills.create";
  const first = JSON.parse(JSON.stringify(await api.reconcile("scope-a", async () => 404, routeOf)));
  assert.deepStrictEqual(first.map((o) => o.state), ["not-confirmed"]);
  assert.ok(session.getItem(STORE).includes(a.key), "the record survives the 404");
  const second = JSON.parse(JSON.stringify(await api.reconcile("scope-a", async () => ({ status: 200, route: "skills.create" }), routeOf)));
  assert.deepStrictEqual(second.map((o) => o.state), ["saved"], "the receipt that landed later is found");
  assert.ok(!(session.getItem(STORE) || "").includes(a.key), "the confirmed save leaves no record");
});

test("a receipt for a different operation is not accepted as this save, and its record is kept", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const outcomes = JSON.parse(JSON.stringify(await api.reconcile("scope-a",
    async () => ({ status: 200, route: "resume-layout.set" }), () => "skills.create")));
  assert.deepStrictEqual(outcomes.map((o) => o.state), ["route-mismatch"]);
  assert.ok(session.getItem(STORE).includes(a.key), "a mismatched receipt does not clear the record");
});

test("after a reload, a fresh page makes no second key while the same owner's save in that slot is unconfirmed", () => {
  const session = storageStub();
  const before = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = before.begin("s1", P1, "scope-a");
  a.finish(503);
  const fresh = helperSandbox({ sessionStorage: session }).CTOperationKeys; // a reload: a new page, the same tab storage
  assert.throws(() => fresh.begin("s1", P1, "scope-a"), (err) => err.notSent === true && /Nothing was sent/.test(err.message), "the same request is refused");
  assert.throws(() => fresh.begin("s1", P2, "scope-a"), (err) => err.notSent === true, "a different request in that slot is refused too");
  const other = fresh.begin("s2", P2, "scope-a");
  other.notSent();
  assert.ok(session.getItem(STORE).includes(a.key), "the refusals leave the unconfirmed record in place");
});

test("the hold on a slot lifts when the server confirms the earlier save, and the next request is a new intent", async () => {
  const session = storageStub();
  const earlier = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = earlier.begin("s1", P1, "scope-a");
  a.finish(503);
  const fresh = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  assert.throws(() => fresh.begin("s1", P1, "scope-a"), (err) => err.notSent === true);
  await fresh.reconcile("scope-a", async () => ({ status: 200, route: "skills.create" }), () => "skills.create");
  const next = fresh.begin("s1", P1, "scope-a");
  assert.notStrictEqual(next.key, a.key, "after confirmation the save is a new intent with a new key");
  next.finish(200);
});

test("another owner's identical request gets its own key and leaves the first owner's record in place", () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("compare-skill:x", P1, "scope-a");
  a.finish(503);
  const b = api.begin("compare-skill:x", P1, "scope-b");
  assert.notStrictEqual(b.key, a.key, "no key is shared across owners");
  b.finish(503);
  const stored = session.getItem(STORE) || "";
  assert.ok(stored.includes(a.key) && stored.includes(b.key), "both owners' records are kept");
  assert.ok(stored.includes('"scope":"scope-a"') && stored.includes('"scope":"scope-b"'), "each record keeps its own owner");
});

test("the same owner after a token refresh keeps the key of an unconfirmed save", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session, TextEncoder: globalThis.TextEncoder, atob: globalThis.atob }).CTOperationKeys;
  const tokenOf = (exp) => "h." + Buffer.from(JSON.stringify({ sub: "user-123", exp })).toString("base64url") + ".s";
  const scopeBefore = await api.scopeFor(tokenOf(1));
  const scopeAfter = await api.scopeFor(tokenOf(2));
  assert.strictEqual(scopeAfter, scopeBefore, "one person has one scope across token refreshes");
  const a = api.begin("s1", P1, scopeBefore);
  a.finish(503);
  const again = api.begin("s1", P1, scopeAfter);
  assert.strictEqual(again.key, a.key, "the identical request for the same person repeats its key, so the server replays it");
  again.finish(200);
});

test("an owner-scoped save is refused, with no key made, when this tab cannot record it", () => {
  const none = helperSandbox().CTOperationKeys; // no sessionStorage at all
  assert.throws(() => none.begin("s1", P1, "scope-a"), (err) => err.notSent === true && /cannot keep the record/.test(err.message));
  const full = { getItem: () => null, setItem: () => { throw new Error("quota"); }, removeItem: () => {} };
  const api = helperSandbox({ sessionStorage: full }).CTOperationKeys;
  assert.throws(() => api.begin("s1", P1, "scope-a"), (err) => err.notSent === true, "a write that fails is refused before sending");
  const unreadable = { getItem: () => "not json", setItem: () => {}, removeItem: () => {} };
  const api2 = helperSandbox({ sessionStorage: unreadable }).CTOperationKeys;
  assert.throws(() => api2.begin("s1", P1, "scope-a"), (err) => err.notSent === true, "unreadable storage is not treated as empty");
  assert.match(none.headersFor("s1", P1)["Idempotency-Key"], UUID, "an unscoped save is unchanged");
});

test("KNOWN GAP (tracked, #583): each tab has its own storage, so a second tab does not hold a first tab's unconfirmed save", () => {
  const tabA = storageStub();
  const tabB = storageStub();
  const a = helperSandbox({ sessionStorage: tabA }).CTOperationKeys.begin("s1", P1, "scope-a");
  a.finish(503);
  const b = helperSandbox({ sessionStorage: tabB }).CTOperationKeys.begin("s1", P1, "scope-a");
  assert.notStrictEqual(b.key, a.key, "current behavior: the second tab makes its own key; a cross-tab hold is not implemented");
  b.notSent();
});

test("the durable record keeps the operation kind, never the slot's name, the request content or a token", () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const payload = { name: "Confidential Skill Name", source_text: "private note", experience_id: null };
  const a = api.begin("compare-skill:scope-a:Confidential Skill Name", payload, "scope-a");
  const stored = session.getItem(STORE);
  assert.ok(stored.includes('"kind":"compare-skill"'), "the operation kind is recorded");
  assert.ok(stored.includes(a.key), "the key is recorded");
  assert.ok(!stored.includes("Confidential"), "the skill name is not stored");
  assert.ok(!stored.includes("private note"), "no request content is stored");
  assert.ok(!stored.includes("token") && !stored.includes("Bearer"), "no token is stored");
  a.notSent();
});

test("in one tab, an unconfirmed save does not hold a different skill of the same kind (per-request precision is kept)", () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const first = api.begin("compare-skill:x:Alpha", { name: "Alpha" }, "scope-a");
  first.finish(503);
  const second = api.begin("compare-skill:x:Beta", { name: "Beta" }, "scope-a");
  assert.notStrictEqual(second.key, first.key, "a different request gets its own key in the same tab");
  second.finish(201);
  assert.ok(session.getItem(STORE).includes(first.key), "the unconfirmed record is still kept");
});

test("after a reload, the hold covers the owner's operation kind: a different skill of that kind is refused as well", () => {
  const session = storageStub();
  const earlier = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = earlier.begin("compare-skill:x:Alpha", { name: "Alpha" }, "scope-a");
  a.finish(503);
  const fresh = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  assert.throws(() => fresh.begin("compare-skill:x:Beta", { name: "Beta" }, "scope-a"), (err) => err.notSent === true,
    "a fresh page cannot tell that the other skill was not the unconfirmed one, so it holds the kind");
  assert.throws(() => fresh.begin("compare-skill:x:Alpha", { name: "Alpha" }, "scope-a"), (err) => err.notSent === true);
  const other = fresh.begin("review-skill:Alpha", { name: "Alpha" }, "scope-a");
  other.notSent();
});

test("the owner scope is a hash of the token's subject, stable for one person and absent for an unreadable token", async () => {
  const api = helperSandbox({ TextEncoder: globalThis.TextEncoder, atob: globalThis.atob }).CTOperationKeys;
  const token = "h." + Buffer.from(JSON.stringify({ sub: "user-123" })).toString("base64url") + ".s";
  const scope = await api.scopeFor(token);
  assert.match(scope, /^[0-9a-f]{64}$/);
  assert.ok(!scope.includes("user-123"), "the subject itself is not stored");
  assert.strictEqual(await api.scopeFor(token), scope);
  assert.strictEqual(await api.scopeFor("not-a-token"), null);
});

// ---- regressions found in review of #583 (#584): an uncertain key is not released by a later refusal, a storage fault or a bad receipt ----

test("#584: a request that never left the page does not release a key an earlier uncertain attempt still needs", () => {
  const api = helperSandbox().CTOperationKeys;
  const a = api.begin("skill-add", P1);
  a.finish(503);
  const retry = api.begin("skill-add", P1); // the explicit retry of the same request
  assert.strictEqual(retry.key, a.key, "the retry replays the uncertain key");
  retry.notSent();
  const again = api.begin("skill-add", P1);
  assert.strictEqual(again.key, a.key, "the uncertain key is still held after the refused retry");
  again.notSent();
});

test("#584: a definite 401 on a repeat does not remove the durable record of an earlier uncertain attempt", () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("compare-skill:x", P1, "scope-a");
  a.finish(503);
  const b = api.begin("compare-skill:x", P1, "scope-a");
  assert.strictEqual(b.key, a.key, "the repeat replays the uncertain key");
  b.finish(401);
  assert.ok(session.getItem(STORE).includes(a.key), "the uncertain record stays");
  const c = api.begin("compare-skill:x", P1, "scope-a");
  assert.strictEqual(c.key, a.key, "the same request still replays the held key");
  c.notSent();
});

test("#584: on a page that already knows the kind, an owner-scoped save is refused when its records cannot be read, and nothing is overwritten", () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const before = session.getItem(STORE);
  const realGet = session.getItem;
  session.getItem = () => "not json"; // a read failure after this page has already recorded an attempt of the kind
  assert.throws(() => api.begin("s1", P2, "scope-a"), (err) => err.notSent === true && /cannot keep the record/.test(err.message), "refused, nothing sent");
  session.getItem = () => { throw new Error("storage access denied"); };
  assert.throws(() => api.begin("s1", P2, "scope-a"), (err) => err.notSent === true, "a thrown read is refused too");
  session.getItem = realGet;
  assert.strictEqual(session.getItem(STORE), before, "the prior uncertain record is intact");
});

test("#584: a retry refused because storage cannot be written does not forget the earlier uncertain record", () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const realSet = session.setItem;
  session.setItem = () => { throw new Error("quota"); };
  assert.throws(() => api.begin("s1", P1, "scope-a"), (err) => err.notSent === true && /cannot keep the record/.test(err.message), "refused before sending");
  session.setItem = realSet;
  assert.ok(session.getItem(STORE).includes(a.key), "the uncertain record is still there");
  const again = api.begin("s1", P1, "scope-a");
  assert.strictEqual(again.key, a.key, "once storage works again, the same request replays the held key");
  again.notSent();
});

test("#584: reconcile does not accept a 200 when there is no expected route to check it against", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const noRouteFn = JSON.parse(JSON.stringify(await api.reconcile("scope-a", async () => ({ status: 200, route: "skills.create" }))));
  assert.deepStrictEqual(noRouteFn, [{ key: a.key, kind: "s1", saved: null, state: "unknown" }], "no routeFor: not saved");
  const noRouteValue = JSON.parse(JSON.stringify(await api.reconcile("scope-a", async () => ({ status: 200, route: "skills.create" }), () => undefined)));
  assert.deepStrictEqual(noRouteValue, [{ key: a.key, kind: "s1", saved: null, state: "unknown" }], "routeFor gives nothing: not saved");
  assert.ok(session.getItem(STORE).includes(a.key), "the record is kept");
});

test("#584: a receipt that confirms a save retires its key, so the same request afterwards is a new intent", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const outcomes = JSON.parse(JSON.stringify(await api.reconcile("scope-a", async () => ({ status: 200, route: "skills.create" }), () => "skills.create")));
  assert.deepStrictEqual(outcomes, [{ key: a.key, kind: "s1", saved: true, state: "saved" }]);
  assert.ok(!(session.getItem(STORE) || "").includes(a.key), "the record is removed");
  const b = api.begin("s1", P1, "scope-a");
  assert.notStrictEqual(b.key, a.key, "a new intent, with a new key");
  b.notSent();
});

test("#584: the legacy slot form also keeps a key that an uncertain answer left unresolved", () => {
  const keys = helperSandbox();
  const first = keys.CTOperationKeys.headersFor("skill-add", P1)["Idempotency-Key"];
  keys.CTOperationKeys.resolve("skill-add", 503);
  keys.CTOperationKeys.resolve("skill-add", 401);
  assert.strictEqual(keys.CTOperationKeys.headersFor("skill-add", P1)["Idempotency-Key"], first, "a definite refusal after an uncertain answer keeps the key");
});

test("#584 control: a definite success after an uncertain answer releases the key, so the next save is a new intent", () => {
  const api = helperSandbox().CTOperationKeys;
  const a = api.begin("skill-add", P1);
  a.finish(503);
  const b = api.begin("skill-add", P1);
  b.finish(200);
  const c = api.begin("skill-add", P1);
  assert.notStrictEqual(c.key, a.key, "released by the success");
  c.notSent();
});

test("#584 control: an ordinary definite refusal with no earlier uncertain answer still releases the key", () => {
  const api = helperSandbox().CTOperationKeys;
  const a = api.begin("skill-add", P1);
  a.finish(422);
  const b = api.begin("skill-add", P1);
  assert.notStrictEqual(b.key, a.key, "released as before");
  b.notSent();
});

// ---- #585: malformed or unreadable record list, truthful reconcile state, monotonic success ----------------------------------------

test("#585: a malformed record makes the list unreadable: a scoped send is refused, and the stored list is not overwritten", () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const good = JSON.parse(session.getItem(STORE));
  const malformed = [
    JSON.stringify([...good, { scope: "scope-a", kind: "s1" }]), // no key
    JSON.stringify([...good, null]), // not a record
    JSON.stringify([...good, { scope: "scope-a", kind: "s1", key: "short" }]), // key of the wrong shape
    JSON.stringify([...good, { scope: "", kind: "s1", key: a.key }]), // empty owner scope
    JSON.stringify({ scope: "scope-a", kind: "s1", key: a.key }), // a record, not a list
  ];
  for (const raw of malformed) {
    session.setItem(STORE, raw);
    assert.throws(() => api.begin("s1", P2, "scope-a"), (err) => err.notSent === true && /cannot keep the record/.test(err.message), "refused, nothing sent");
    assert.throws(() => api.begin("s2", P2, "scope-b"), (err) => err.notSent === true, "another owner's send is refused as well");
    assert.strictEqual(session.getItem(STORE), raw, "the list is not rewritten");
  }
});

test("#585: a definite success while the list is unreadable does not rewrite it", () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  session.setItem(STORE, "not json");
  a.finish(200);
  assert.strictEqual(session.getItem(STORE), "not json", "nothing is written over the unreadable list");
});

test("#585: reconcile reports unable-to-check, and probes nothing, when the list cannot be read", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const intact = session.getItem(STORE);
  let probes = 0;
  const probe = async () => { probes += 1; return { status: 200, route: "skills.create" }; };
  const unable = [{ key: null, kind: null, saved: null, state: "unable-to-check" }];
  session.setItem(STORE, "{ broken");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(await api.reconcile("scope-a", probe, () => "skills.create"))), unable, "malformed JSON");
  const realGet = session.getItem;
  session.getItem = () => { throw new Error("storage access denied"); };
  const thrown = JSON.parse(JSON.stringify(await api.reconcile("scope-a", probe, () => "skills.create")));
  session.getItem = realGet;
  assert.deepStrictEqual(thrown, unable, "a thrown read");
  assert.strictEqual(probes, 0, "no receipt is looked up while the list is unreadable");
  assert.strictEqual(session.getItem(STORE), "{ broken", "nothing is changed");
  session.setItem(STORE, intact);
  assert.ok(session.getItem(STORE).includes(a.key), "the record is intact once it can be read again");
});

test("#585: the storage refusal no longer tells the member to retry in a new tab, and points to the Skills list", () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  session.setItem(STORE, "not json");
  let message = "";
  try { api.begin("s1", P1, "scope-a"); } catch (err) { message = err.message; }
  assert.match(message, /cannot keep the record/);
  assert.doesNotMatch(message, /new tab/i, "a new tab cannot see this record, so it is not offered as a retry");
  assert.match(message, /Check your Skills list/);
});

test("#585: success, then a late uncertain answer for the same key: the record stays gone and the key is released", () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  const b = api.begin("s1", P1, "scope-a");
  assert.strictEqual(b.key, a.key, "two attempts of one request share the key");
  a.finish(200);
  assert.strictEqual(session.getItem(STORE), null, "the definite success removes the record at once");
  b.finish(503);
  assert.strictEqual(session.getItem(STORE), null, "the late uncertain answer does not bring the record back");
  const c = api.begin("s1", P1, "scope-a");
  assert.notStrictEqual(c.key, a.key, "the succeeded key is released: the next save is a new intent");
  c.notSent();
});

test("#585: a late uncertain answer, then success for the same key: the record is removed and the key is released", () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  const b = api.begin("s1", P1, "scope-a");
  a.finish(503);
  assert.ok(session.getItem(STORE).includes(a.key), "the uncertain answer keeps the record while the other attempt is in flight");
  b.finish(200);
  assert.strictEqual(session.getItem(STORE), null, "the later success removes the record");
  const c = api.begin("s1", P1, "scope-a");
  assert.notStrictEqual(c.key, a.key, "the succeeded key is released: the next save is a new intent");
  c.notSent();
});

test("#585: a receipt that confirms a save while an attempt is still in flight stays final when that attempt answers 503", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  const outcomes = JSON.parse(JSON.stringify(await api.reconcile("scope-a", async () => ({ status: 200, route: "skills.create" }), () => "skills.create")));
  assert.deepStrictEqual(outcomes.map((o) => o.state), ["saved"]);
  assert.strictEqual(session.getItem(STORE), null, "the receipt removes the record");
  a.finish(503);
  assert.strictEqual(session.getItem(STORE), null, "the late uncertain answer does not bring the record back");
  const c = api.begin("s1", P1, "scope-a");
  assert.notStrictEqual(c.key, a.key, "the confirmed key is released: the next save is a new intent");
  c.notSent();
});

test("#585: a receipt for one owner does not retire another owner's identical unconfirmed save", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const b = api.begin("s1", P1, "scope-b");
  b.finish(503);
  const outcomes = JSON.parse(JSON.stringify(await api.reconcile("scope-a", async () => ({ status: 200, route: "skills.create" }), () => "skills.create")));
  assert.deepStrictEqual(outcomes.map((o) => o.state), ["saved"]);
  assert.ok(session.getItem(STORE).includes(b.key), "the other owner's record stays");
  assert.ok(!session.getItem(STORE).includes(a.key), "only this owner's record is removed");
  const again = api.begin("s1", P1, "scope-b");
  assert.strictEqual(again.key, b.key, "the other owner's uncertain save still replays its own key");
  again.notSent();
});

test("#585: a receipt for one owner removes only that owner's record, even where another owner's record carries the same key", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  // Synthetic: a second owner's record with the same key (random keys make this impossible in practice; the owner check must hold anyway).
  const list = JSON.parse(session.getItem(STORE));
  session.setItem(STORE, JSON.stringify(list.concat([{ scope: "scope-b", kind: "s1", key: a.key }])));
  const outcomes = JSON.parse(JSON.stringify(await api.reconcile("scope-a", async () => ({ status: 200, route: "skills.create" }), () => "skills.create")));
  assert.deepStrictEqual(outcomes.map((o) => o.state), ["saved"]);
  assert.deepStrictEqual(JSON.parse(session.getItem(STORE)), [{ scope: "scope-b", kind: "s1", key: a.key }], "only scope-a's record is removed");
});

// ---- #586: the bounded correction after the #585 audit (synthetic, offline) -----------------------------------------------

test("#586: a sessionStorage getter that throws is contained: reconcile reports unable-to-check, probes nothing, and a scoped send is refused", async () => {
  const sandbox = helperSandbox();
  // The accessor is defined on the context's own global: a property set on the host object is not seen as a throwing getter inside the context.
  vm.runInContext('Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get() { throw new Error("storage access denied"); } })', sandbox);
  assert.throws(() => vm.runInContext("globalThis.sessionStorage", sandbox), /storage access denied/, "the storage getter throws in this sandbox");
  const api = sandbox.CTOperationKeys;
  let probes = 0;
  const outcomes = JSON.parse(JSON.stringify(await api.reconcile("scope-a", async () => { probes += 1; return 200; }, () => "skills.create")));
  assert.deepStrictEqual(outcomes, [{ key: null, kind: null, saved: null, state: "unable-to-check" }], "reported, not rejected");
  assert.strictEqual(probes, 0, "no receipt is looked up while storage cannot be read");
  assert.throws(() => api.begin("s1", P1, "scope-a"), (err) => err.notSent === true && /cannot keep the record/.test(err.message), "a scoped send is refused, nothing sent");
  const plain = api.begin("s1", P1, null); // an unscoped attempt does not need storage
  assert.match(plain.key, UUID);
  plain.finish(200);
});

test("#586: an empty stored value is unreadable, not an empty list: a scoped send is refused, the bytes are kept, and reconcile reports unable-to-check", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const inflight = api.begin("s1", P1, "scope-a"); // shares a's key while the list is still readable
  session.setItem(STORE, "");
  assert.throws(() => api.begin("s1", P2, "scope-a"), (err) => err.notSent === true && /cannot keep the record/.test(err.message), "the same owner's send is refused");
  assert.throws(() => api.begin("s2", P2, "scope-b"), (err) => err.notSent === true, "another owner's send is refused as well");
  inflight.finish(200);
  assert.strictEqual(session.getItem(STORE), "", "a definite success does not overwrite the unreadable value");
  const outcomes = JSON.parse(JSON.stringify(await api.reconcile("scope-a", async () => 200, () => "skills.create")));
  assert.deepStrictEqual(outcomes, [{ key: null, kind: null, saved: null, state: "unable-to-check" }]);
  assert.strictEqual(session.getItem(STORE), "", "nothing is changed by the check");
});

// A receipt lookup the test controls: the probe waits on `answer(status)`, so a same-key success can land while it is in flight.
function gatedLookup() {
  let answer;
  const gate = new Promise((resolve) => { answer = resolve; });
  return { probe: async () => gate, answer };
}

test("#586: a delayed receipt lookup that answers 404 after the same key's definite 2xx reports saved, not a stale not-confirmed", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const lookup = gatedLookup();
  const pending = api.reconcile("scope-a", lookup.probe, () => "skills.create");
  const again = api.begin("s1", P1, "scope-a");
  assert.strictEqual(again.key, a.key, "the same request shares the key");
  again.finish(200);
  lookup.answer(404);
  const outcomes = JSON.parse(JSON.stringify(await pending));
  assert.deepStrictEqual(outcomes, [{ key: a.key, kind: "s1", saved: true, state: "saved" }]);
  assert.strictEqual(session.getItem(STORE), null, "the confirmed save leaves no record");
});

test("#586: a 404 answered before the same key's success is still not-confirmed at that time, and the later success removes the record", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const lookup = gatedLookup();
  const pending = api.reconcile("scope-a", lookup.probe, () => "skills.create");
  lookup.answer(404);
  const outcomes = JSON.parse(JSON.stringify(await pending));
  assert.deepStrictEqual(outcomes, [{ key: a.key, kind: "s1", saved: null, state: "not-confirmed" }]);
  assert.ok(session.getItem(STORE).includes(a.key), "the record is kept when the lookup finished before the success");
  const again = api.begin("s1", P1, "scope-a");
  again.finish(200);
  assert.strictEqual(session.getItem(STORE), null, "the later success removes the record");
});

test("#586: an uncertain answer during the lookup is not a save: a 404 afterwards stays not-confirmed and keeps the record", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const lookup = gatedLookup();
  const pending = api.reconcile("scope-a", lookup.probe, () => "skills.create");
  const again = api.begin("s1", P1, "scope-a");
  again.finish(503);
  lookup.answer(404);
  const outcomes = JSON.parse(JSON.stringify(await pending));
  assert.deepStrictEqual(outcomes, [{ key: a.key, kind: "s1", saved: null, state: "not-confirmed" }]);
  assert.ok(session.getItem(STORE).includes(a.key), "the uncertain record survives");
});

test("#586: a record that disappears during the lookup is not treated as saved: the 404 reports not-confirmed", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const lookup = gatedLookup();
  const pending = api.reconcile("scope-a", lookup.probe, () => "skills.create");
  session.removeItem(STORE); // absence is not evidence of a save: no definite 2xx was seen for this key
  lookup.answer(404);
  const outcomes = JSON.parse(JSON.stringify(await pending));
  assert.deepStrictEqual(outcomes, [{ key: a.key, kind: "s1", saved: null, state: "not-confirmed" }]);
  assert.strictEqual(session.getItem(STORE), null, "nothing is written back");
});

test("#586: another owner's definite success does not make this owner's lookup report saved", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const b = api.begin("s1", P1, "scope-b");
  b.finish(503);
  // Synthetic: scope-a's record carries scope-b's key (random keys make this impossible in practice; the owner check must hold anyway).
  const list = JSON.parse(session.getItem(STORE));
  session.setItem(STORE, JSON.stringify(list.concat([{ scope: "scope-a", kind: "s1", key: b.key }])));
  const lookup = gatedLookup();
  const pending = api.reconcile("scope-a", lookup.probe, () => "skills.create");
  const again = api.begin("s1", P1, "scope-b");
  assert.strictEqual(again.key, b.key, "the same request for scope-b shares its key");
  again.finish(200);
  lookup.answer(404);
  const outcomes = JSON.parse(JSON.stringify(await pending));
  assert.deepStrictEqual(outcomes, [{ key: b.key, kind: "s1", saved: null, state: "not-confirmed" }]);
  assert.deepStrictEqual(JSON.parse(session.getItem(STORE)), [{ scope: "scope-a", kind: "s1", key: b.key }], "scope-b's success removes only scope-b's record");
});

test("#586: a definite 2xx seen during an earlier lookup does not answer a later lookup for the same key", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const first = gatedLookup();
  const pending = api.reconcile("scope-a", first.probe, () => "skills.create");
  const again = api.begin("s1", P1, "scope-a");
  again.finish(200);
  first.answer(404);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(await pending)), [{ key: a.key, kind: "s1", saved: true, state: "saved" }]);
  // Synthetic: the record survives (for example, its removal failed). The 2xx belonged to the earlier lookup's window only.
  session.setItem(STORE, JSON.stringify([{ scope: "scope-a", kind: "s1", key: a.key }]));
  const second = JSON.parse(JSON.stringify(await api.reconcile("scope-a", async () => 404, () => "skills.create")));
  assert.deepStrictEqual(second, [{ key: a.key, kind: "s1", saved: null, state: "not-confirmed" }]);
});

// ---- #587: receipt lookups that overlap (one window: from the first lookup until the last one ends) -----------------------------

const routeSkillsCreate = () => "skills.create";
const OK_SAVED = { status: 200, route: "skills.create" };

test("#587: overlapping lookups, a route-verified 200 first and a delayed 404 second: both report saved, and the record is gone", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const first = gatedLookup();
  const second = gatedLookup();
  const p1 = api.reconcile("scope-a", first.probe, routeSkillsCreate);
  const p2 = api.reconcile("scope-a", second.probe, routeSkillsCreate);
  first.answer(OK_SAVED);
  const o1 = JSON.parse(JSON.stringify(await p1));
  second.answer(404);
  const o2 = JSON.parse(JSON.stringify(await p2));
  assert.deepStrictEqual(o1, [{ key: a.key, kind: "s1", saved: true, state: "saved" }]);
  assert.deepStrictEqual(o2, [{ key: a.key, kind: "s1", saved: true, state: "saved" }], "the 404 that completes last does not revert the success");
  assert.strictEqual(session.getItem(STORE), null, "the confirmed save leaves no record");
});

test("#587: overlapping lookups, a delayed 404 completing first: it reports not-confirmed at that time, then the route-verified 200 reports saved", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const notYet = gatedLookup();
  const found = gatedLookup();
  const p1 = api.reconcile("scope-a", notYet.probe, routeSkillsCreate);
  const p2 = api.reconcile("scope-a", found.probe, routeSkillsCreate);
  notYet.answer(404);
  const o1 = JSON.parse(JSON.stringify(await p1));
  assert.deepStrictEqual(o1, [{ key: a.key, kind: "s1", saved: null, state: "not-confirmed" }], "no success was seen when this lookup ended");
  assert.ok(session.getItem(STORE).includes(a.key), "the record is kept until a success is confirmed");
  found.answer(OK_SAVED);
  const o2 = JSON.parse(JSON.stringify(await p2));
  assert.deepStrictEqual(o2, [{ key: a.key, kind: "s1", saved: true, state: "saved" }]);
  assert.strictEqual(session.getItem(STORE), null, "the confirmed save leaves no record");
});

test("#587: three overlapping lookups around one route-verified 200: each 404 that completes after it reports saved, in reverse completion order", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const l1 = gatedLookup();
  const l2 = gatedLookup();
  const l3 = gatedLookup();
  const p1 = api.reconcile("scope-a", l1.probe, routeSkillsCreate);
  const p2 = api.reconcile("scope-a", l2.probe, routeSkillsCreate);
  const p3 = api.reconcile("scope-a", l3.probe, routeSkillsCreate);
  l2.answer(OK_SAVED);
  const o2 = JSON.parse(JSON.stringify(await p2));
  l3.answer(404);
  const o3 = JSON.parse(JSON.stringify(await p3));
  l1.answer(404);
  const o1 = JSON.parse(JSON.stringify(await p1));
  const saved = [{ key: a.key, kind: "s1", saved: true, state: "saved" }];
  assert.deepStrictEqual(o2, saved);
  assert.deepStrictEqual(o3, saved);
  assert.deepStrictEqual(o1, saved);
  assert.strictEqual(session.getItem(STORE), null);
});

test("#587: a route mismatch and an uncertain answer in an overlapping window confirm nothing, and both keep the record", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const wrongRoute = gatedLookup();
  const uncertain = gatedLookup();
  const p1 = api.reconcile("scope-a", wrongRoute.probe, routeSkillsCreate);
  const p2 = api.reconcile("scope-a", uncertain.probe, routeSkillsCreate);
  wrongRoute.answer({ status: 200, route: "skills.list" });
  const o1 = JSON.parse(JSON.stringify(await p1));
  uncertain.answer({ status: 503 });
  const o2 = JSON.parse(JSON.stringify(await p2));
  assert.deepStrictEqual(o1, [{ key: a.key, kind: "s1", saved: null, state: "route-mismatch" }]);
  assert.deepStrictEqual(o2, [{ key: a.key, kind: "s1", saved: null, state: "unknown" }]);
  assert.ok(session.getItem(STORE).includes(a.key), "neither answer confirms the save, so the record stays");
});

test("#587: after an overlapping route-verified success, a later route mismatch or uncertain answer for the same key still reports saved and does not reopen the record", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const success = gatedLookup();
  const later = gatedLookup();
  const other = gatedLookup();
  const p1 = api.reconcile("scope-a", success.probe, routeSkillsCreate);
  const p2 = api.reconcile("scope-a", later.probe, routeSkillsCreate);
  const p3 = api.reconcile("scope-a", other.probe, routeSkillsCreate);
  success.answer(OK_SAVED);
  await p1;
  later.answer({ status: 200, route: "skills.list" });
  other.answer({ status: 503 });
  const o2 = JSON.parse(JSON.stringify(await p2));
  const o3 = JSON.parse(JSON.stringify(await p3));
  assert.deepStrictEqual(o2, [{ key: a.key, kind: "s1", saved: true, state: "saved" }]);
  assert.deepStrictEqual(o3, [{ key: a.key, kind: "s1", saved: true, state: "saved" }]);
  assert.strictEqual(session.getItem(STORE), null, "the success is final: nothing is written back");
});

test("#587: a lookup whose probe throws after an overlapping route-verified success reports saved, not unknown", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const success = gatedLookup();
  const p1 = api.reconcile("scope-a", success.probe, routeSkillsCreate);
  let fail;
  const thrown = new Promise((_, reject) => { fail = reject; });
  const p2 = api.reconcile("scope-a", async () => thrown, routeSkillsCreate);
  success.answer(OK_SAVED);
  await p1;
  fail(new Error("network")); // the second lookup's request fails after the success has been seen in this window
  const o2 = JSON.parse(JSON.stringify(await p2));
  assert.deepStrictEqual(o2, [{ key: a.key, kind: "s1", saved: true, state: "saved" }]);
});

test("#587: within an overlapping window, another owner's route-verified success does not make this owner's lookup report saved", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const b = api.begin("s1", P1, "scope-b");
  b.finish(503);
  // Synthetic: scope-a's record carries scope-b's key (random keys make this impossible in practice; the owner check must hold anyway).
  const list = JSON.parse(session.getItem(STORE));
  session.setItem(STORE, JSON.stringify(list.concat([{ scope: "scope-a", kind: "s1", key: b.key }])));
  const forB = gatedLookup();
  const forA = gatedLookup();
  const pB = api.reconcile("scope-b", forB.probe, routeSkillsCreate);
  const pA = api.reconcile("scope-a", forA.probe, routeSkillsCreate);
  forB.answer(OK_SAVED);
  const oB = JSON.parse(JSON.stringify(await pB));
  forA.answer(404);
  const oA = JSON.parse(JSON.stringify(await pA));
  assert.deepStrictEqual(oB, [{ key: b.key, kind: "s1", saved: true, state: "saved" }]);
  assert.deepStrictEqual(oA, [{ key: b.key, kind: "s1", saved: null, state: "not-confirmed" }], "scope-a's lookup is not answered by scope-b's receipt");
  assert.deepStrictEqual(JSON.parse(session.getItem(STORE)), [{ scope: "scope-a", kind: "s1", key: b.key }], "scope-b's record goes; scope-a's stays");
});

test("#587: the window closes when its last lookup ends: a later lookup for a record that is still stored decides from its own answer", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const success = gatedLookup();
  const late = gatedLookup();
  const p1 = api.reconcile("scope-a", success.probe, routeSkillsCreate);
  const p2 = api.reconcile("scope-a", late.probe, routeSkillsCreate);
  success.answer(OK_SAVED);
  await p1;
  late.answer(404);
  await p2;
  // Synthetic: the removal did not persist, so the record is still stored after the window has closed.
  session.setItem(STORE, JSON.stringify([{ scope: "scope-a", kind: "s1", key: a.key }]));
  const fresh = JSON.parse(JSON.stringify(await api.reconcile("scope-a", async () => 404, routeSkillsCreate)));
  assert.deepStrictEqual(fresh, [{ key: a.key, kind: "s1", saved: null, state: "not-confirmed" }], "no success from the closed window carries over");
  assert.ok(session.getItem(STORE).includes(a.key), "the record is kept");
});

test("#587: a lookup that starts after a definite 2xx has removed the record, while the window is open, does not probe it; the 404 in flight still reports saved", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const inFlight = gatedLookup();
  const p1 = api.reconcile("scope-a", inFlight.probe, routeSkillsCreate);
  const again = api.begin("s1", P1, "scope-a");
  again.finish(200);
  let probed = 0;
  const p2 = api.reconcile("scope-a", async () => { probed += 1; return 404; }, routeSkillsCreate);
  const o2 = JSON.parse(JSON.stringify(await p2));
  assert.deepStrictEqual(o2, [], "the record is already gone, so nothing is probed for it");
  assert.strictEqual(probed, 0);
  inFlight.answer(404);
  const o1 = JSON.parse(JSON.stringify(await p1));
  assert.deepStrictEqual(o1, [{ key: a.key, kind: "s1", saved: true, state: "saved" }]);
});

test("#587: a record removed during overlapping lookups, with no success seen, is not taken as saved by either 404", async () => {
  const session = storageStub();
  const api = helperSandbox({ sessionStorage: session }).CTOperationKeys;
  const a = api.begin("s1", P1, "scope-a");
  a.finish(503);
  const first = gatedLookup();
  const second = gatedLookup();
  const p1 = api.reconcile("scope-a", first.probe, routeSkillsCreate);
  const p2 = api.reconcile("scope-a", second.probe, routeSkillsCreate);
  session.removeItem(STORE); // absence is not evidence of a save: no authoritative success was seen for this key
  first.answer(404);
  second.answer(404);
  const o1 = JSON.parse(JSON.stringify(await p1));
  const o2 = JSON.parse(JSON.stringify(await p2));
  assert.deepStrictEqual(o1, [{ key: a.key, kind: "s1", saved: null, state: "not-confirmed" }]);
  assert.deepStrictEqual(o2, [{ key: a.key, kind: "s1", saved: null, state: "not-confirmed" }]);
  assert.strictEqual(session.getItem(STORE), null, "nothing is written back");
});
