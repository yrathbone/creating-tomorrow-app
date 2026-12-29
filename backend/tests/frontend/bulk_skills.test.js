// "Add several skills at once" (Career Profile 2/6, #405): paste, split, duplicate checks and the page wiring.
// Pure helpers run in a bare VM (no DOM); the rest are static checks on the page and the save request. Synthetic names only.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Values made inside the VM have another realm's prototypes; compare them as plain JSON.
const plain = (v) => JSON.parse(JSON.stringify(v));

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");

function load() {
  const sandbox = { document: { getElementById: () => null }, allSkills: [] };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(read("js", "bulkSkills.js"), sandbox);
  return sandbox;
}

test("one skill per line: trims, collapses spaces, drops blank lines and keeps punctuation", () => {
  const { splitBulkLines } = load();
  assert.deepStrictEqual(
    plain(splitBulkLines("  Project   management \n\n C++  \r\n C#\r\nNode.js\n   \n Résumé writing ")),
    ["Project management", "C++", "C#", "Node.js", "Résumé writing"]
  );
  assert.deepStrictEqual(plain(splitBulkLines("Excel, Word")), ["Excel, Word"], "a comma does not split a line");
  assert.deepStrictEqual(plain(splitBulkLines("   \n  ")), []);
});

test("duplicate keys ignore case and spacing but never conflate punctuation or accents", () => {
  const { bulkKey } = load();
  assert.strictEqual(bulkKey("Project  Management"), bulkKey(" project management "));
  const distinct = ["C", "C++", "C#", "Node.js", "Node js", "Resume", "Résumé"].map(bulkKey);
  assert.strictEqual(new Set(distinct).size, distinct.length, "C, C++, C#, Node.js, Node js, Resume and Résumé are all different");
});

test("classification marks ready, already saved, repeated, empty and too-long rows", () => {
  const { classifyBulkRows } = load();
  const rows = classifyBulkRows(
    [
      { id: 1, name: "C++" },
      { id: 2, name: "c" },
      { id: 3, name: "  c++  " },
      { id: 4, name: "" },
      { id: 5, name: "Team leadership and change management tools" },
      { id: 6, name: "Mentoring" },
      { id: 7, name: "mentoring" },
      { id: 8, name: "x".repeat(301) },
    ],
    ["Mentoring"]
  );
  const status = Object.fromEntries(rows.map((r) => [r.id, r.status]));
  assert.deepStrictEqual(status, {
    1: "ready",
    2: "ready",
    3: "repeat",
    4: "empty",
    5: "too_long_words",
    6: "existing",
    7: "existing",
    8: "too_long_chars",
  });
});

test("an existing name matches only exactly, after case and spacing: C is not C++", () => {
  const { classifyBulkRows } = load();
  const rows = classifyBulkRows([{ id: 1, name: "C" }, { id: 2, name: "C++" }, { id: 3, name: "c#" }], ["C++"]);
  assert.deepStrictEqual(rows.map((r) => r.status), ["ready", "existing", "ready"]);
});

test("exactly 4 words and exactly 300 characters are allowed", () => {
  const { classifyBulkRows } = load();
  const rows = classifyBulkRows([{ id: 1, name: "One two three four" }, { id: 2, name: "a".repeat(300) }], []);
  assert.deepStrictEqual(rows.map((r) => r.status), ["ready", "ready"]);
});

test("a row that failed to save keeps its error and stays ready for a retry", () => {
  const { classifyBulkRows } = load();
  const [row] = classifyBulkRows([{ id: 1, name: "Budgeting", error: "Couldn’t save this skill." }], []);
  assert.strictEqual(row.status, "ready");
  assert.strictEqual(row.error, "Couldn’t save this skill.");
});

test("preparing a paste refuses empty input and more than 25 names instead of silently cutting the list", () => {
  const sandbox = load();
  const { prepareBulkRows } = sandbox;
  assert.strictEqual(vm.runInContext("BULK_MAX_ROWS", sandbox), 25);
  assert.ok(prepareBulkRows("   ").error);
  const twentySix = Array.from({ length: 26 }, (_, i) => "Skill " + i).join("\n");
  assert.match(prepareBulkRows(twentySix).error, /26 names/);
  const twentyFive = Array.from({ length: 25 }, (_, i) => "Skill " + i).join("\n");
  assert.strictEqual(prepareBulkRows(twentyFive).rows.length, 25);
});

test("the summary counts match the rows", () => {
  const { classifyBulkRows, countBulkRows } = load();
  const rows = classifyBulkRows([{ id: 1, name: "A" }, { id: 2, name: "A" }, { id: 3, name: "" }, { id: 4, name: "B" }], ["B"]);
  assert.deepStrictEqual(plain(countBulkRows(rows)), { ready: 1, existing: 1, repeat: 1, needsFix: 1 });
});

test("the page has a labelled paste box, a preview, and an explicit save, and loads the script after the skill tools", () => {
  const html = read("login.html");
  assert.match(html, /<details id="bulk-skill-section"/);
  assert.match(html, /<label class="field">\s*<span>Paste one skill per line<\/span>\s*<textarea id="bulk-skill-text"/);
  assert.match(html, /<button type="button" id="bulk-skill-save-btn">Save these skills<\/button>/);
  assert.match(html, /<button type="button" id="bulk-skill-start-over-btn"/);
  assert.match(html, /<script src="js\/skillTidy\.js"><\/script>\s*<script src="js\/bulkSkills\.js"><\/script>/);
  // The single-entry form is still there, unchanged in id and submit label.
  assert.match(html, /<form id="skill-form">/);
  assert.match(html, /<button type="submit" id="skill-submit-btn">Add skill<\/button>/);
});

test("bulk skills never builds markup from strings and saves each row through the existing skills endpoint", () => {
  const source = read("js", "bulkSkills.js");
  assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML|outerHTML/, "member text is written with textContent only");
  assert.match(source, /authedFetch\("\/api\/career\/skills", \{/);
  assert.match(source, /const payload = \{ name: tidyBulkName\(row\.name\), source_text: null, experience_id: null \}/);
  assert.match(source, /body: JSON\.stringify\(payload\)/);
  assert.match(source, /CTOperationKeys\.run\(slot, payload, null, \(headers\) => authedFetch\("\/api\/career\/skills"/, "each row carries its own save key, settled per attempt (#580, #582)");
  assert.doesNotMatch(source, /\/api\/career\/skills\/"|DELETE|method: "PUT"/, "bulk entry never changes or deletes an existing skill");
});

test("bulk save stops on a dead session and keeps the unsaved rows", () => {
  const source = read("js", "bulkSkills.js");
  assert.match(source, /if \(res\.status === 401\) \{[\s\S]*?break;/);
  assert.match(source, /catch \(err\) \{[\s\S]*?break;/);
  assert.match(source, /rows = rows\.filter\(\(r\) => !savedIds\.has\(r\.id\)\);/, "saved rows are matched by id, so a rebuilt row object is still recognised");
  assert.match(source, /\} finally \{\s*busy = false;\s*startOverBtn\.disabled = false;\s*\}/, "the list unlocks whatever happens during the batch");
});

test("the bulk panel has visible labels and status text, and the stylesheet keeps 44px touch targets", () => {
  const css = read("dashboard-v8.css");
  assert.match(css, /body\.chrome-v6\.dashboard-v4 \.bulk-skill-row input \{ width: 100%; min-height: 44px;/);
  assert.match(css, /body\.chrome-v6\.dashboard-v4 \.bulk-skill-section > summary:focus-visible/);
  const source = read("js", "bulkSkills.js");
  assert.match(source, /labelText\.textContent = "Skill " \+ \(index \+ 1\) \+ " name";/);
  assert.match(source, /status\.id = "bulk-skill-status-" \+ row\.id;/);
});

// ---- #532: a pending batch save freezes the rows it is sending ----
// A minimal DOM stand-in (no new dependency). It models only what the page wiring uses, and it ignores a click on a
// disabled control the way a browser does. Each test gets its own page, its own in-flight requests and its own timers.
function wiredPage() {
  const byId = {};
  const make = (tag) => {
    const listeners = {};
    const children = [];
    const attrs = {};
    const classes = new Set();
    let text = "";
    let id = "";
    const el = {
      tagName: tag.toUpperCase(), className: "", dataset: {}, htmlFor: "", type: "", value: "", maxLength: 0,
      autocomplete: "", hidden: false, disabled: false, readOnly: false, focusCount: 0, listeners, children, attrs,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, on) => { const f = on === undefined ? !classes.has(c) : Boolean(on); if (f) classes.add(c); else classes.delete(c); return f; },
        contains: (c) => classes.has(c),
      },
      appendChild: (child) => { children.push(child); return child; },
      setAttribute: (k, v) => { attrs[k] = String(v); },
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
      focus: () => { el.focusCount += 1; },
    };
    Object.defineProperty(el, "textContent", {
      get: () => text,
      set: (v) => { text = String(v); if (text === "") children.length = 0; },
    });
    Object.defineProperty(el, "id", {
      get: () => id,
      set: (v) => { id = String(v); byId[id] = el; },
    });
    return el;
  };
  ["bulk-skill-section", "bulk-skill-paste-area", "bulk-skill-text", "bulk-skill-paste-msg", "bulk-skill-check-btn",
    "bulk-skill-preview", "bulk-skill-preview-heading", "bulk-skill-summary", "bulk-skill-rows", "bulk-skill-save-btn",
    "bulk-skill-start-over-btn", "bulk-skill-result"].forEach((elId) => { make("div").id = elId; });
  byId["bulk-skill-preview"].hidden = true;
  byId["bulk-skill-result"].hidden = true;
  const requests = [];
  const sandbox = {
    document: { getElementById: (elId) => byId[elId] || null, createElement: make },
    allSkills: [],
    formatErrorDetail: (detail, fallback) => detail || fallback,
    loadSkills: async () => {},
    authedFetch: (path, options) => new Promise((resolve, reject) => {
      requests.push({ path, body: JSON.parse(options.body), resolve, reject });
    }),
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(read("js", "bulkSkills.js"), sandbox);
  return { byId, requests };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

// Dispatches an event the way a browser does: a disabled control fires no click. Pass ignoreDisabled to simulate a stale or forced event.
function fire(el, type, { ignoreDisabled = false } = {}) {
  if (el.disabled && !ignoreDisabled) return Promise.resolve();
  return Promise.all((el.listeners[type] || []).map((fn) => fn({ preventDefault() {} })));
}

function firstDescendant(root, pred) {
  for (const child of root.children) {
    if (pred(child)) return child;
    const found = firstDescendant(child, pred);
    if (found) return found;
  }
  return null;
}

function rowControls(byId) {
  return byId["bulk-skill-rows"].children.map((li) => ({
    input: firstDescendant(li, (el) => el.tagName === "INPUT"),
    remove: firstDescendant(li, (el) => el.className.split(" ").includes("bulk-skill-remove")),
    status: firstDescendant(li, (el) => el.className.split(" ").includes("bulk-skill-status")),
  }));
}

async function pasteAndCheck(byId, text) {
  byId["bulk-skill-text"].value = text;
  await fire(byId["bulk-skill-check-btn"], "click");
}

// Waits until the save loop has sent request `index`, then answers it.
async function answer(requests, index, res) {
  await settle();
  assert.ok(requests[index], "request " + index + " should have been sent");
  requests[index].resolve(res);
  await settle();
}

const SAVED = { ok: true, status: 201 };

test("#532: a later row cannot be removed while its batch save is pending, and the batch sends exactly the rows on screen", async () => {
  const { byId, requests } = wiredPage();
  await pasteAndCheck(byId, "SQL\nExcel\nWriting");
  const save = fire(byId["bulk-skill-save-btn"], "click");
  await settle();
  assert.deepStrictEqual(requests.map((r) => r.body.name), ["SQL"], "the first request is in flight");
  assert.strictEqual(byId["bulk-skill-rows"].getAttribute("aria-busy"), "true", "the list reports it is busy");

  const [, excel] = rowControls(byId);
  assert.strictEqual(excel.remove.disabled, true, "Remove on a later row is disabled during the save");
  await fire(excel.remove, "click");
  assert.strictEqual(rowControls(byId).length, 3, "the attempted removal changed nothing on screen");

  await answer(requests, 0, SAVED);
  await answer(requests, 1, SAVED);
  await answer(requests, 2, SAVED);
  await save;
  assert.deepStrictEqual(requests.map((r) => r.body.name), ["SQL", "Excel", "Writing"], "no request is sent for a removed row");
  assert.strictEqual(byId["bulk-skill-result"].textContent, "Saved 3 skills.");
  assert.strictEqual(rowControls(byId).length, 0, "nothing is left to save");
  assert.strictEqual(byId["bulk-skill-rows"].getAttribute("aria-busy"), "false");
});

test("#532: a later row cannot be edited during its batch save, even by a forced input event", async () => {
  const { byId, requests } = wiredPage();
  await pasteAndCheck(byId, "SQL\nExcel");
  const save = fire(byId["bulk-skill-save-btn"], "click");
  await settle();
  const [, excel] = rowControls(byId);
  assert.strictEqual(excel.input.readOnly, true, "the row input is read-only during the save");

  excel.input.value = "Excel 365";
  await fire(excel.input, "input", { ignoreDisabled: true });
  await answer(requests, 0, SAVED);
  await answer(requests, 1, SAVED);
  await save;

  assert.deepStrictEqual(requests.map((r) => r.body.name), ["SQL", "Excel"], "the edit was not sent and did not change the batch");
  assert.strictEqual(rowControls(byId).length, 0, "both saved rows leave the list; no stale ready row remains");
  assert.strictEqual(byId["bulk-skill-result"].textContent, "Saved 2 skills.");
});

test("#532: a second save or a Start over press during the batch sends nothing extra", async () => {
  const { byId, requests } = wiredPage();
  await pasteAndCheck(byId, "SQL\nExcel");
  const save = fire(byId["bulk-skill-save-btn"], "click");
  await settle();
  await fire(byId["bulk-skill-save-btn"], "click", { ignoreDisabled: true });
  await fire(byId["bulk-skill-start-over-btn"], "click", { ignoreDisabled: true });
  assert.strictEqual(requests.length, 1, "only the first row is in flight");
  assert.strictEqual(byId["bulk-skill-preview"].hidden, false, "Start over did not reset the list");
  await answer(requests, 0, SAVED);
  await answer(requests, 1, SAVED);
  await save;
  assert.deepStrictEqual(requests.map((r) => r.body.name), ["SQL", "Excel"]);
});

test("#532: a partial failure keeps the failed row with its message, unlocks the list, and a retry sends only that row", async () => {
  const { byId, requests } = wiredPage();
  await pasteAndCheck(byId, "SQL\nExcel\nWriting");
  const save = fire(byId["bulk-skill-save-btn"], "click");
  await answer(requests, 0, SAVED);
  // (#576) A 500 may come after the row was committed, so it is held rather than refused; see bulk_skills_held.test.js. This test keeps a
  // definite refusal (422), which the server answers before any save happens.
  await answer(requests, 1, { ok: false, status: 422, json: async () => ({ detail: "Synthetic server error." }) });
  await answer(requests, 2, SAVED);
  await save;

  assert.deepStrictEqual(requests.map((r) => r.body.name), ["SQL", "Excel", "Writing"]);
  const controls = rowControls(byId);
  assert.strictEqual(controls.length, 1, "only the failed row is left");
  assert.match(controls[0].status.textContent, /Synthetic server error\./);
  assert.strictEqual(controls[0].input.readOnly, false, "the row input unlocks after a partial failure");
  assert.strictEqual(controls[0].remove.disabled, false, "Remove unlocks after a partial failure");
  assert.strictEqual(byId["bulk-skill-save-btn"].disabled, false, "Save unlocks for a retry");
  assert.strictEqual(byId["bulk-skill-start-over-btn"].disabled, false, "Start over unlocks");

  const retry = fire(byId["bulk-skill-save-btn"], "click");
  await answer(requests, 3, SAVED);
  await retry;
  assert.deepStrictEqual(requests.slice(3).map((r) => r.body.name), ["Excel"], "the retry sends only the row that failed");
  assert.strictEqual(byId["bulk-skill-result"].textContent, "Saved 1 skill.");
});

test("#532: a sign-in that ends or a dropped network stops the batch, keeps every unsaved row, and unlocks the list", async () => {
  const cases = [
    { name: "network drop", settleWith: (req) => req.reject(new Error("Couldn’t reach the sign-in service. Please try again.")) },
    { name: "sign-in ended", settleWith: (req) => req.reject(new Error("Your sign-in had expired, so nothing was changed. Please try again.")) },
    { name: "401 response", settleWith: (req) => req.resolve({ ok: false, status: 401, json: async () => ({}) }) },
  ];
  for (const c of cases) {
    const { byId, requests } = wiredPage();
    await pasteAndCheck(byId, "SQL\nExcel\nWriting");
    const save = fire(byId["bulk-skill-save-btn"], "click");
    await settle();
    c.settleWith(requests[0]);
    await save;

    assert.strictEqual(requests.length, 1, c.name + ": nothing else is sent after the stop");
    const controls = rowControls(byId);
    assert.strictEqual(controls.length, 3, c.name + ": every unsaved row stays in the list");
    assert.ok(controls.every((x) => x.input.readOnly === false && x.remove.disabled === false), c.name + ": rows unlock");
    assert.strictEqual(byId["bulk-skill-save-btn"].disabled, false, c.name + ": Save unlocks");
    assert.strictEqual(byId["bulk-skill-start-over-btn"].disabled, false, c.name + ": Start over unlocks");
    assert.match(byId["bulk-skill-result"].textContent, /sign-in|reach|expired/i, c.name + ": the person is told why it stopped");
  }
});
