// Request status registry (#609, A2 first flow): the verified owner rules (a positive safe integer, canonical), handle identity and
// generation, endpoint-specific settling (HTTP 200 with the expected answer is the only definite success; 202 is not complete; a refusal is
// a 4xx other than 408 and 429; every other answer is uncertain), malformed statuses rejected without changing a record, no duplicate
// active request, stale and wrong-owner answers discarded, and no record restored after a clear. Synthetic and offline.
// Runs the real frontend/career/js/requestStatus.js in a VM. The module path can be overridden with REQUEST_STATUS_SOURCE so that the same
// tests can be run against a previous candidate as a control: that control must fail where this slice changed behavior.
// Run:  node --test backend/tests/frontend/request_status_registry.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..", "..");
const SOURCE_PATH = process.env.REQUEST_STATUS_SOURCE || path.join(ROOT, "frontend", "career", "js", "requestStatus.js");
const SOURCE = fs.readFileSync(SOURCE_PATH, "utf8");
// (#611) The one shared Ready rule. The registry asks it, so it is loaded first, into the same context.
const RULE_SOURCE = fs.readFileSync(path.join(ROOT, "frontend", "career", "js", "generalResumeResult.js"), "utf8");

// A fresh registry per test. Cross-realm objects are normalized with JSON before comparison.
function load() {
  const ctx = vm.createContext({});
  vm.runInContext(RULE_SOURCE, ctx, { filename: "generalResumeResult.js" });
  vm.runInContext(SOURCE, ctx, { filename: "requestStatus.js" });
  const api = ctx.CTRequestStatus;
  const view = (v) => JSON.parse(JSON.stringify(v));
  return { api, view };
}

// Synthetic answers. The names and numbers are fictional. The resume has the generator's shape (backend/career/job_match.py).
const SYNTHETIC_RESUME = {
  name: "Synthetic Person", contact: "synthetic@example.invalid", headline: "Synthetic headline", summary: "Synthetic summary.",
  skills: ["Synthetic skill"], experience: [{ title: "Synthetic role", subtitle: "Synthetic Org, Springfield, IL", bullets: ["Synthetic result."] }],
  education: ["Synthetic degree"],
};
const GOOD = { resume_data: SYNTHETIC_RESUME, resume_version_id: 7 };
const UNCERTAIN_COPY = "We couldn’t confirm whether your changes were saved.";

test("source guards: no network, no storage, no DOM access, no retry, and no unwired operation types", () => {
  assert.doesNotMatch(SOURCE, /\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket/);
  assert.doesNotMatch(SOURCE, /localStorage|sessionStorage|indexedDB|document\.|innerHTML|window\.location/);
  assert.doesNotMatch(SOURCE, /\bretry\b|\bresend\b|\bre-?send\b/i);
  assert.match(SOURCE, /OPERATIONS = Object\.freeze\(/);
  const { api } = load();
  api.setOwner("42");
  for (const type of ["job-build-resume", "opportunity-add", "profile-save", "toString", "__proto__", "constructor"]) {
    assert.strictEqual(api.start(type), null, "not a wired operation: " + type);
  }
  assert.ok(api.start("general-build"), "the one wired operation starts");
});

test("the uncertain copy is the plain wording: no check control is promised, and no server text is shown", () => {
  assert.ok(SOURCE.includes(UNCERTAIN_COPY));
  assert.doesNotMatch(SOURCE, /Check the status/);
  const { api, view } = load();
  api.setOwner("42");
  const h = api.start("general-build");
  api.settle(h, 503);
  assert.deepStrictEqual(view(api.summary()).needsAttention.map((i) => i.message), [UNCERTAIN_COPY]);
});

test("a verified account is a positive safe integer, stored in its canonical string form", () => {
  const { api } = load();
  api.setOwner(42);
  assert.strictEqual(api.currentOwner(), "42");
  api.setOwner("42");
  assert.strictEqual(api.currentOwner(), "42", "a number and its canonical string are the same account");
  api.setOwner(Number.MAX_SAFE_INTEGER);
  assert.strictEqual(api.currentOwner(), String(Number.MAX_SAFE_INTEGER));
});

test("zero, malformed, non-canonical, unsafe and non-integer account ids are not an owner, so nothing starts", () => {
  const bad = [0, -1, 1.5, NaN, Infinity, "0", "00", "042", "+42", " 42", "42 ", "4 2", "4e2", "1.0", "abc", "", null, undefined, {}, [], true,
    9007199254740992, "9007199254740992", "x@example.invalid"];
  for (const id of bad) {
    const { api } = load();
    api.setOwner(id);
    assert.strictEqual(api.currentOwner(), null, "rejected: " + String(id));
    assert.strictEqual(api.start("general-build"), null, "nothing starts for: " + String(id));
  }
});

test("a binding is never applicable to general-build: a binding of any value refuses the start", () => {
  const { api } = load();
  api.setOwner("42");
  assert.strictEqual(api.start("general-build", "job_7"), null);
  assert.strictEqual(api.start("general-build", 7), null);
  assert.strictEqual(api.start("general-build", ""), null);
  assert.ok(api.start("general-build", null), "no binding (null) is the ordinary case");
});

test("only one request of a type is active for an account; a finished one does not block the next", () => {
  const { api } = load();
  api.setOwner("42");
  const first = api.start("general-build");
  assert.ok(first);
  assert.strictEqual(api.start("general-build"), null, "no duplicate while one is still active");
  api.settle(first, 200, GOOD);
  assert.ok(api.start("general-build"), "a settled request does not block a new one");
});

test("handles are accepted only as the very objects start() returned", () => {
  const { api } = load();
  api.setOwner("42");
  const h = api.start("general-build");
  assert.strictEqual(api.settle({ id: h.id, type: "general-build", owner: "42", generation: h.generation }, 200, GOOD), "invalid", "a look-alike is refused");
  assert.strictEqual(api.settle({ ...h }, 200, GOOD), "invalid", "a copy of a real handle is refused");
  assert.strictEqual(api.settle(null, 200, GOOD), "invalid");
  assert.strictEqual(api.settle(undefined, 200, GOOD), "invalid");
  assert.strictEqual(api.settle("r1", 200, GOOD), "invalid");
  const { api: other } = load();
  other.setOwner("42");
  const theirs = other.start("general-build");
  assert.strictEqual(api.settle(theirs, 200, GOOD), "invalid", "a handle from another registry is refused");
  assert.strictEqual(api.settle(h, 200, GOOD), "settled", "the real handle still works");
});

test("a handle is frozen and carries no account data beyond its own identity", () => {
  const { api } = load();
  api.setOwner("42");
  const h = api.start("general-build");
  assert.ok(Object.isFrozen(h));
  h.owner = "43";
  assert.strictEqual(h.owner, "42");
});

test("an answer for another account, after a sign-out, or after a lock is discarded and nothing comes back", () => {
  const { api, view } = load();
  api.setOwner("42");
  const a = api.start("general-build");
  api.setOwner("43");
  assert.strictEqual(api.settle(a, 200, GOOD), "discarded", "the other account's answer is refused");
  assert.deepStrictEqual(view(api.summary()), { active: [], needsAttention: [], ready: [] });
  api.setOwner("42");
  assert.strictEqual(api.settle(a, 200, GOOD), "discarded", "the same account returning does not revive the old handle");
  assert.deepStrictEqual(view(api.summary()), { active: [], needsAttention: [], ready: [] }, "no record is restored after a switch");

  const b = api.start("general-build");
  api.clear();
  assert.strictEqual(api.currentOwner(), null);
  assert.strictEqual(api.settle(b, 200, GOOD), "discarded", "an answer after sign-out is refused");
  api.setOwner("42");
  assert.strictEqual(api.settle(b, 200, GOOD), "discarded", "an answer after a lock never settles, even if the same account signs in again");
  assert.deepStrictEqual(view(api.summary()), { active: [], needsAttention: [], ready: [] });
});

test("the same account keeps its active request when its id is verified again", () => {
  const { api } = load();
  api.setOwner("42");
  const h = api.start("general-build");
  api.setOwner("42");
  assert.strictEqual(api.settle(h, 200, GOOD), "settled", "a repeat check of the same account changes nothing");
});

test("a dismissed or cleared record cannot be settled into again (a stale same-owner replacement)", () => {
  const { api, view } = load();
  api.setOwner("42");
  const old = api.start("general-build");
  api.settle(old, 400);
  api.clear();
  api.setOwner("42");
  const fresh = api.start("general-build");
  assert.strictEqual(api.settle(old, 200, GOOD), "discarded", "the old handle cannot settle a new record");
  assert.strictEqual(api.settle(fresh, 200, GOOD), "settled");
  assert.strictEqual(view(api.summary()).ready.length, 1);
  assert.strictEqual(view(api.summary()).needsAttention.length, 0);
});

test("a definite success needs HTTP 200 and the expected answer: the generated resume and the saved version id", () => {
  const cases = [
    { body: GOOD, ready: true, why: "the expected answer" },
    { body: undefined, ready: false, why: "no body" },
    { body: null, ready: false, why: "a null body" },
    { body: {}, ready: false, why: "no resume_data" },
    { body: { resume_data: null, resume_version_id: 7 }, ready: false, why: "null resume_data" },
    { body: { resume_data: [], resume_version_id: 7 }, ready: false, why: "an array as resume_data" },
    { body: { resume_data: "text", resume_version_id: 7 }, ready: false, why: "text as resume_data" },
    { body: { resume_data: GOOD.resume_data }, ready: false, why: "no saved version id" },
    { body: { resume_data: GOOD.resume_data, resume_version_id: 0 }, ready: false, why: "a zero version id" },
    { body: { resume_data: GOOD.resume_data, resume_version_id: "7" }, ready: false, why: "a version id as text" },
    { body: { resume_data: GOOD.resume_data, resume_version_id: 7.5 }, ready: false, why: "a fractional version id" },
    { body: { resume_data: GOOD.resume_data, resume_version_id: -3 }, ready: false, why: "a negative version id" },
  ];
  for (const c of cases) {
    const { api, view } = load();
    api.setOwner("42");
    const h = api.start("general-build");
    const outcome = api.settle(h, 200, c.body);
    assert.strictEqual(outcome, "settled", c.why);
    const s = view(api.summary());
    if (c.ready) assert.deepStrictEqual(s.ready.map((i) => i.message), ["Your resume is ready to review."], c.why);
    else {
      assert.strictEqual(s.ready.length, 0, "not ready: " + c.why);
      assert.deepStrictEqual(s.needsAttention.map((i) => i.message), [UNCERTAIN_COPY], "uncertain: " + c.why);
    }
  }
});

test("202 is not complete, even with a body that looks like the expected answer", () => {
  for (const status of [201, 202, 203, 204]) {
    const { api, view } = load();
    api.setOwner("42");
    const h = api.start("general-build");
    api.settle(h, status, GOOD);
    const s = view(api.summary());
    assert.strictEqual(s.ready.length, 0, "HTTP " + status + " is not Ready");
    assert.deepStrictEqual(s.needsAttention.map((i) => i.message), [UNCERTAIN_COPY], "HTTP " + status + " is uncertain");
  }
});

test("a refusal is a 4xx other than 408 and 429: the request did not start working, so it is refused", () => {
  for (const status of [400, 401, 403, 404, 409, 410, 413, 422]) {
    const { api, view } = load();
    api.setOwner("42");
    const h = api.start("general-build");
    assert.strictEqual(api.settle(h, status), "settled", "HTTP " + status);
    const s = view(api.summary());
    assert.deepStrictEqual(s.needsAttention.map((i) => i.message), ["We couldn’t create your resume."], "HTTP " + status);
  }
});

test("every other answer is uncertain, never a false refusal: timeouts, rate limits, server errors, redirects, no answer", () => {
  const others = [100, 101, 301, 302, 304, 408, 429, 500, 502, 503, 504, 599, null];
  for (const status of others) {
    const { api, view } = load();
    api.setOwner("42");
    const h = api.start("general-build");
    api.settle(h, status);
    const s = view(api.summary());
    assert.strictEqual(s.ready.length, 0, "not ready: " + status);
    assert.deepStrictEqual(s.needsAttention.map((i) => i.message), [UNCERTAIN_COPY], "uncertain, not a refusal: " + status);
  }
});

test("a malformed status (not an integer from 100 to 599) is rejected and changes nothing", () => {
  const malformed = ["200", "503", 200.5, NaN, Infinity, 99, 600, -1, 0, undefined, true, {}, [200]];
  for (const status of malformed) {
    const { api, view } = load();
    api.setOwner("42");
    const h = api.start("general-build");
    assert.strictEqual(api.settle(h, status, GOOD), "invalid", "rejected: " + String(status));
    assert.strictEqual(view(api.summary()).active.length, 1, "still active, not settled: " + String(status));
  }
});

test("a settled Ready is final: a later answer cannot change it", () => {
  const { api, view } = load();
  api.setOwner("42");
  const h = api.start("general-build");
  api.settle(h, 200, GOOD);
  assert.strictEqual(api.settle(h, 400), "ignored");
  assert.strictEqual(api.settle(h, 503), "ignored");
  assert.strictEqual(api.settle(h, 200, GOOD), "ignored");
  assert.deepStrictEqual(view(api.summary()).ready.map((i) => i.message), ["Your resume is ready to review."]);
});

test("a settled refusal is final: a later success does not reopen it", () => {
  const { api, view } = load();
  api.setOwner("42");
  const h = api.start("general-build");
  api.settle(h, 400);
  assert.strictEqual(api.settle(h, 200, GOOD), "ignored", "the refusal stands");
  assert.strictEqual(view(api.summary()).ready.length, 0);
});

test("an uncertain answer is replaced only by a confirmed success; a refusal or a weaker answer never replaces it", () => {
  const { api, view } = load();
  api.setOwner("42");
  const h = api.start("general-build");
  api.settle(h, 503);
  assert.strictEqual(api.settle(h, 400), "ignored", "a refusal does not replace an uncertain answer");
  assert.strictEqual(api.settle(h, 202, GOOD), "ignored", "202 does not replace it");
  assert.strictEqual(api.settle(h, 200, { resume_data: {} }), "ignored", "an unconfirmed 200 does not replace it");
  assert.strictEqual(view(api.summary()).needsAttention.length, 1);
  assert.strictEqual(api.settle(h, 200, GOOD), "settled", "the confirmed success replaces it");
  assert.deepStrictEqual(view(api.summary()).ready.map((i) => i.message), ["Your resume is ready to review."]);
  assert.strictEqual(view(api.summary()).needsAttention.length, 0);
});

test("two accounts never see each other: each summary holds only its own records", () => {
  const { api, view } = load();
  api.setOwner("42");
  const a = api.start("general-build");
  api.settle(a, 200, GOOD);
  api.setOwner("43");
  assert.deepStrictEqual(view(api.summary()), { active: [], needsAttention: [], ready: [] }, "the second account starts blank");
  const b = api.start("general-build");
  assert.strictEqual(api.settle(a, 400), "discarded", "the first account's handle cannot touch the second account");
  assert.strictEqual(api.settle(b, 503), "settled");
  const s = view(api.summary());
  assert.strictEqual(s.needsAttention.length, 1);
  assert.strictEqual(s.ready.length, 0);
});

test("summary items carry only a fixed label, a state and a fixed message: no account id, handle id, binding or payload", () => {
  const { api, view } = load();
  api.setOwner("42");
  const h = api.start("general-build");
  api.settle(h, 200, GOOD);
  api.start("general-build");
  const s = view(api.summary());
  const all = [...s.active, ...s.needsAttention, ...s.ready];
  assert.ok(all.length > 0);
  for (const item of all) assert.deepStrictEqual(Object.keys(item).sort(), ["label", "message", "state"]);
  const text = JSON.stringify(s);
  assert.ok(!text.includes("42") && !text.includes("Synthetic Person") && !text.includes("\"r1\"") && !text.includes("resume_version_id"), text);
});

test("summary returns copies: changing one cannot change the registry", () => {
  const { api, view } = load();
  api.setOwner("42");
  api.start("general-build");
  const s = api.summary();
  s.active[0].message = "changed";
  s.active.push({ label: "x", state: "active", message: "x" });
  assert.deepStrictEqual(view(api.summary()).active.map((i) => i.message), ["We’re working on your resume."]);
});

test("a summary without a verified account is empty", () => {
  const { api, view } = load();
  assert.deepStrictEqual(view(api.summary()), { active: [], needsAttention: [], ready: [] });
});
