// Saved-resume list (#335 review, P2): a failed page request must not look like an empty page.
// Runs the real loader in frontend/career/js/history.js inside a bare VM. authedFetch is a synthetic stub that returns scripted
// responses (no network, no member data). Rendering is replaced by a recorder, so these tests check the list state the page keeps:
// rows, total, offset, and whether a failure is pending. Markup for the error message is checked in the source-level test below.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const historySrc = fs.readFileSync(path.join(CAREER, "js", "history.js"), "utf8");
const cssSrc = fs.readFileSync(path.join(CAREER, "dashboard-v4.css"), "utf8");

function rows(from, count) {
  return Array.from({ length: count }, (_, i) => ({ id: from + i + 1, created_at: "2026-12-01T00:00:00Z" }));
}

// script: a function (offset) -> { status, body, total } or "throw" for a network failure. Anything not scripted is an empty page.
function world(script) {
  const log = { requests: [], renders: [], dashboardUpdates: 0 };
  const ctx = {
    console,
    document: { getElementById: () => null },
    updateDashboardSummary: () => { log.dashboardUpdates += 1; },
    authedFetch: async (url) => {
      const offset = Number(new URL(url, "https://x.invalid").searchParams.get("offset"));
      log.requests.push(offset);
      const answer = script(offset);
      if (answer === "throw") throw new TypeError("network down");
      const status = answer.status || 200;
      return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (name) => (name === "X-Total-Count" && answer.total !== undefined ? String(answer.total) : null) },
        json: async () => {
          if (answer.badJson) throw new SyntaxError("not json");
          return answer.body;
        },
      };
    },
  };
  vm.createContext(ctx);
  vm.runInContext(historySrc, ctx);
  // replace rendering with a recorder that captures the state at the moment of each render
  vm.runInContext(
    "renderResumeCards = function () { __log.renders.push({ failed: resumeLoadFailedOffset, rows: allResumeVersions.length, total: resumeVersionTotal, offset: resumeOffset }); };",
    Object.assign(ctx, { __log: log }),
  );
  // copied into this realm, so deepStrictEqual compares plain values
  const state = () => JSON.parse(JSON.stringify(vm.runInContext("({ rows: allResumeVersions.length, total: resumeVersionTotal, offset: resumeOffset, failed: resumeLoadFailedOffset })", ctx)));
  const run = (code) => vm.runInContext(code, ctx);
  return { log, state, run };
}

test("a successful first page sets the rows, the server total and clears any failure", () => {
  const w = world((offset) => (offset === 0 ? { body: rows(0, 20), total: 45 } : { body: [], total: 45 }));
  return w.run("loadResumeVersions(0)").then(() => {
    assert.deepStrictEqual(w.state(), { rows: 20, total: 45, offset: 0, failed: null });
    assert.strictEqual(w.log.dashboardUpdates, 1);
  });
});

test("a successful page change replaces the rows and moves the offset", async () => {
  const w = world((offset) => (offset === 0 ? { body: rows(0, 20), total: 45 } : { body: rows(20, 20), total: 45 }));
  await w.run("loadResumeVersions(0)");
  await w.run("loadResumeVersions(20)");
  assert.deepStrictEqual(w.state(), { rows: 20, total: 45, offset: 20, failed: null });
  assert.strictEqual(w.log.renders.at(-1).rows, 20);
});

test("a server error on the next page keeps the rows, total and offset on screen and marks the page as failed", async () => {
  const w = world((offset) => (offset === 0 ? { body: rows(0, 20), total: 45 } : { status: 503, body: { detail: "busy" } }));
  await w.run("loadResumeVersions(0)");
  await w.run("loadResumeVersions(20)");
  assert.deepStrictEqual(w.state(), { rows: 20, total: 45, offset: 0, failed: 20 });
  assert.strictEqual(w.log.dashboardUpdates, 1, "the dashboard count is not reset by a failed request");
});

test("a network error on the next page is handled the same way as a server error", async () => {
  const w = world((offset) => (offset === 0 ? { body: rows(0, 20), total: 45 } : "throw"));
  await w.run("loadResumeVersions(0)");
  await w.run("loadResumeVersions(20)");
  assert.deepStrictEqual(w.state(), { rows: 20, total: 45, offset: 0, failed: 20 });
});

test("a 200 response whose body is not a list counts as a failure, not as an empty page", async () => {
  const w = world((offset) => (offset === 0 ? { body: rows(0, 20), total: 45 } : { body: { oops: true }, total: 0 }));
  await w.run("loadResumeVersions(0)");
  await w.run("loadResumeVersions(20)");
  assert.deepStrictEqual(w.state(), { rows: 20, total: 45, offset: 0, failed: 20 });
});

test("an unreadable body on a 200 response counts as a failure", async () => {
  const w = world((offset) => (offset === 0 ? { body: rows(0, 20), total: 45 } : { badJson: true, total: 45 }));
  await w.run("loadResumeVersions(0)");
  await w.run("loadResumeVersions(20)");
  assert.deepStrictEqual(w.state(), { rows: 20, total: 45, offset: 0, failed: 20 });
});

test("a failed first load shows nothing as loaded and does not claim the list is empty", async () => {
  const w = world(() => ({ status: 503, body: {} }));
  await w.run("loadResumeVersions(0)");
  assert.deepStrictEqual(w.state(), { rows: 0, total: 0, offset: 0, failed: 0 });
  assert.strictEqual(w.log.dashboardUpdates, 0, "the dashboard tile is not set to zero by a failure");
  assert.strictEqual(w.log.renders.at(-1).failed, 0, "the render knows a load failed, so it can offer Try again");
});

test("a successful empty first page is a real empty list, not a failure", async () => {
  const w = world(() => ({ body: [], total: 0 }));
  await w.run("loadResumeVersions(0)");
  assert.deepStrictEqual(w.state(), { rows: 0, total: 0, offset: 0, failed: null });
  assert.strictEqual(w.log.dashboardUpdates, 1);
});

test("a delete that empties the last page steps back to the page before, and a failed step-back is a failure", async () => {
  // page at offset 40 is empty after a delete; page 20 is fine
  const ok = world((offset) => (offset === 40 ? { body: [], total: 40 } : { body: rows(20, 20), total: 40 }));
  await ok.run("loadResumeVersions(40)");
  assert.deepStrictEqual(ok.state(), { rows: 20, total: 40, offset: 20, failed: null });

  // same delete, but the step-back request fails: keep what was on screen and offer Try again for offset 20
  const bad = world((offset) => (offset === 0 ? { body: rows(0, 20), total: 40 } : offset === 40 ? { body: [], total: 40 } : { status: 500, body: {} }));
  await bad.run("loadResumeVersions(0)");
  await bad.run("loadResumeVersions(40)");
  assert.deepStrictEqual(bad.state(), { rows: 20, total: 40, offset: 0, failed: 20 });
});

test("Try again reloads the page that failed; a success clears the failure and updates the list", async () => {
  let attempts = 0;
  const w = world((offset) => {
    if (offset === 0) return { body: rows(0, 20), total: 45 };
    attempts += 1;
    return attempts === 1 ? { status: 503, body: {} } : { body: rows(20, 20), total: 45 };
  });
  await w.run("loadResumeVersions(0)");
  await w.run("loadResumeVersions(20)");
  assert.strictEqual(w.state().failed, 20);
  await w.run("retryResumeLoad()");
  assert.deepStrictEqual(w.state(), { rows: 20, total: 45, offset: 20, failed: null });
});

test("Try again that fails again keeps the failure and the rows on screen", async () => {
  const w = world((offset) => (offset === 0 ? { body: rows(0, 20), total: 45 } : { status: 503, body: {} }));
  await w.run("loadResumeVersions(0)");
  await w.run("loadResumeVersions(20)");
  await w.run("retryResumeLoad()");
  assert.deepStrictEqual(w.state(), { rows: 20, total: 45, offset: 0, failed: 20 });
});

test("the failure message is an alert with a Try again button, and the empty-list hint is not drawn while it shows", () => {
  const history = historySrc;
  assert.match(history, /alert\.setAttribute\("role", "alert"\);/);
  assert.match(history, /visualButton\("Try again", "btn-secondary", retryResumeLoad\)/);
  assert.match(history, /if \(!failed\) \{\s*const p = document\.createElement\("p"\);\s*p\.className = "hint";\s*p\.textContent = "No resumes built yet\.";/);
});

test("the failure message wraps on a phone", () => {
  assert.match(cssSrc, /body\.dashboard-v4 \.resume-load-error \{ display: flex; flex-wrap: wrap;/);
});
