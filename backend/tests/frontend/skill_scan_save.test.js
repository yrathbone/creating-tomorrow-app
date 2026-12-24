// Skill-scan save (#542): one operation id per review, honest outcome messages, no automatic retry, and no change to the page from a late
// answer for a review that is no longer on screen. Runs the real frontend/career/js/skillScan.js in a bare VM with stub elements and
// replies the test resolves or rejects by hand. A disabled stub button ignores clicks, as a browser does. Synthetic names only.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const source = fs.readFileSync(path.join(CAREER, "js", "skillScan.js"), "utf8");
const html = fs.readFileSync(path.join(CAREER, "login.html"), "utf8");

// A stub element. A disabled one ignores clicks, as a browser does.
function element(id) {
  return {
    id, value: "", disabled: false, hidden: false, textContent: "", innerHTML: "", className: "", listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
    click() { return this.disabled ? undefined : this.listeners.click(); },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const ok = () => ({ ok: true, status: 200, json: async () => ({ skills: [] }) });
const refused = (status, detail) => ({ ok: false, status, json: async () => (detail === undefined ? {} : { detail }) });

function load() {
  const els = new Map();
  const el = (id) => {
    if (!els.has(id)) els.set(id, element(id));
    return els.get(id);
  };
  const fetches = [];
  const replies = [];
  const stats = { loads: 0, uuids: 0 };
  const sandbox = {
    document: { getElementById: el, createElement: () => element("created") },
    authedFetch: (url, opts) => {
      const reply = deferred();
      fetches.push({ url, opts, body: JSON.parse(opts.body) });
      replies.push(reply);
      return reply.promise;
    },
    formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    escapeHtml: (s) => String(s),
    startProcessingState: () => {},
    stopProcessingState: () => {},
    allExperiences: [],
    loadSkills: async () => { stats.loads += 1; },
    loadScanHistory: () => {},
    alert: () => {},
    crypto: { randomUUID: () => "00000000-0000-4000-8000-" + String(++stats.uuids).padStart(12, "0") },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  const state = vm.runInContext("skillScanState", sandbox);
  return { sandbox, el, fetches, replies, stats, state, saveBtn: el("skill-scan-save-btn"), errorEl: el("skill-scan-save-error"), cancelBtn: el("skill-scan-cancel-btn") };
}

const fact = (name) => ({ name, category: name, bullet_text: "Used it at work", experienceId: null });

// A new review: the list the server returned for one round. The page replaces the array for each round, so its identity marks the review.
function newReview(t, facts) {
  t.state.analysisSummary = "Found in my work.";
  t.state.categories = ["Mentoring"];
  t.state.discoveredFacts = facts;
}

const OPERATION_ID = /^[A-Za-z0-9-]{8,64}$/;

test("a repeat of the same save after a lost reply sends the same operation id", async () => {
  const t = load();
  newReview(t, [fact("Mentoring")]);
  const first = t.saveBtn.click();
  t.replies[0].reject(new TypeError("Failed to fetch"));
  await first;
  const second = t.saveBtn.click();
  t.replies[1].resolve(ok());
  await second;
  assert.strictEqual(t.fetches.length, 2);
  assert.match(t.fetches[0].body.operation_id, OPERATION_ID);
  assert.strictEqual(t.fetches[1].body.operation_id, t.fetches[0].body.operation_id, "a repeat of the same review is the same save");
  assert.deepStrictEqual(t.fetches[0].body.confirmed_facts, [{ name: "Mentoring", source_text: "Used it at work", experience_id: null }]);
});

test("a new review gets a new operation id, so a separate intent is never mistaken for a repeat", async () => {
  const t = load();
  newReview(t, [fact("Mentoring")]);
  const first = t.saveBtn.click();
  t.replies[0].reject(new TypeError("Failed to fetch"));
  await first;
  newReview(t, [fact("Mentoring")]);
  const second = t.saveBtn.click();
  t.replies[1].resolve(ok());
  await second;
  assert.notStrictEqual(t.fetches[1].body.operation_id, t.fetches[0].body.operation_id);
});

test("a lost reply is reported as unclear: not saved, not failed, with the list kept and a safe way to check", async () => {
  const t = load();
  newReview(t, [fact("Mentoring")]);
  const pending = t.saveBtn.click();
  t.replies[0].reject(new TypeError("Failed to fetch"));
  await pending;
  const text = t.errorEl.textContent;
  assert.strictEqual(t.errorEl.hidden, false);
  assert.match(text, /We couldn’t confirm whether these skills were saved/);
  assert.match(text, /Select Save again to check/);
  assert.match(text, /won’t add the same skills twice/);
  assert.doesNotMatch(text, /Nothing was saved|failed|Couldn’t save|saved\.$/, "never labelled as saved or failed");
  assert.strictEqual(t.state.discoveredFacts.length, 1, "the list is kept for the explicit retry");
  assert.strictEqual(t.saveBtn.disabled, false, "Save stays available for the explicit retry");
  assert.strictEqual(t.cancelBtn.disabled, true, "leaving the review is blocked until the outcome is known");
});

test("a server error (500) is unclear in the same way, not reported as a refusal", async () => {
  const t = load();
  newReview(t, [fact("Mentoring")]);
  const pending = t.saveBtn.click();
  t.replies[0].resolve(refused(500));
  await pending;
  assert.match(t.errorEl.textContent, /We couldn’t confirm whether these skills were saved/);
  assert.doesNotMatch(t.errorEl.textContent, /Nothing was saved/);
  assert.strictEqual(t.cancelBtn.disabled, true);
});

test("a refusal before anything was written says so, and the next save is a new intent", async () => {
  const t = load();
  newReview(t, [fact("Mentoring")]);
  const first = t.saveBtn.click();
  t.replies[0].resolve(refused(400, "That role no longer exists."));
  await first;
  assert.strictEqual(t.errorEl.textContent, "That role no longer exists. Nothing was saved.");
  assert.strictEqual(t.cancelBtn.disabled, false, "a known outcome lets the person leave the review");
  const second = t.saveBtn.click();
  t.replies[1].resolve(ok());
  await second;
  assert.notStrictEqual(t.fetches[1].body.operation_id, t.fetches[0].body.operation_id);
});

test("a 409 for a reused operation id says an earlier save may be on record, and tells the person to reload and check", async () => {
  const t = load();
  newReview(t, [fact("Mentoring")]);
  const pending = t.saveBtn.click();
  t.replies[0].resolve(refused(409, "That save was already sent with different details."));
  await pending;
  assert.match(t.errorEl.textContent, /may already have been saved/);
  assert.match(t.errorEl.textContent, /Reload this page and check your Skills list/);
  assert.doesNotMatch(t.errorEl.textContent, /Nothing was saved/);
  assert.strictEqual(t.cancelBtn.disabled, true);
});

test("a repeated tap while the save is in flight sends one request", async () => {
  const t = load();
  newReview(t, [fact("Mentoring")]);
  const first = t.saveBtn.click();
  t.saveBtn.click();
  t.replies[0].resolve(ok());
  await first;
  assert.strictEqual(t.fetches.length, 1);
});

test("a confirmed save clears the review, refreshes the lists, and leaves no error", async () => {
  const t = load();
  newReview(t, [fact("Mentoring")]);
  t.el("skill-scan-start").hidden = true;
  t.el("skill-scan-review").hidden = false;
  const pending = t.saveBtn.click();
  t.replies[0].resolve(ok());
  await pending;
  assert.strictEqual(t.el("skill-scan-start").hidden, false);
  assert.strictEqual(t.el("skill-scan-review").hidden, true);
  assert.strictEqual(t.stats.loads, 1);
  assert.strictEqual(t.errorEl.hidden, true);
  assert.strictEqual(t.cancelBtn.disabled, false);
});

test("a late answer for a review that is no longer on screen does not change the page", async () => {
  const t = load();
  newReview(t, [fact("Mentoring")]);
  const pending = t.saveBtn.click();
  // A different review is now on screen, with its own questions showing.
  newReview(t, [fact("Budgeting")]);
  t.el("skill-scan-start").hidden = true;
  t.el("skill-scan-questions").hidden = false;
  t.replies[0].resolve(ok());
  await pending;
  assert.strictEqual(t.el("skill-scan-start").hidden, true, "the start panel is not shown over the current scan");
  assert.strictEqual(t.el("skill-scan-questions").hidden, false, "the current scan's questions stay as they are");
  assert.strictEqual(t.stats.loads, 1, "the lists are still refreshed, because the save did happen");
});

test("a late unclear answer for a replaced review does not write into the current one", async () => {
  const t = load();
  newReview(t, [fact("Mentoring")]);
  const pending = t.saveBtn.click();
  newReview(t, [fact("Budgeting")]);
  t.replies[0].reject(new TypeError("Failed to fetch"));
  await pending;
  assert.strictEqual(t.errorEl.hidden, true, "the message belongs to the review that was saved, which is no longer shown");
});

test("the save handler sends its operation id, never retries by itself, and writes messages as text", () => {
  const handler = source.slice(source.indexOf('getElementById("skill-scan-save-btn").addEventListener'), source.indexOf('getElementById("skill-scan-cancel-btn").addEventListener'));
  assert.match(handler, /operation_id: save\.operationId/);
  assert.doesNotMatch(handler, /setTimeout|setInterval/, "no automatic replay");
  assert.doesNotMatch(handler, /innerHTML/);
});

test("the save error is announced to assistive technology", () => {
  assert.match(html, /<div id="skill-scan-save-error" class="error" role="alert" hidden><\/div>/);
});
