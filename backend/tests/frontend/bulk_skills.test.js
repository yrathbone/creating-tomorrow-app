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
  assert.match(source, /body: JSON\.stringify\(\{ name: tidyBulkName\(row\.name\), source_text: null, experience_id: null \}\)/);
  assert.doesNotMatch(source, /\/api\/career\/skills\/"|DELETE|method: "PUT"/, "bulk entry never changes or deletes an existing skill");
});

test("bulk save stops on a dead session and keeps the unsaved rows", () => {
  const source = read("js", "bulkSkills.js");
  assert.match(source, /if \(res\.status === 401\) \{[\s\S]*?break;/);
  assert.match(source, /catch \(err\) \{[\s\S]*?break;/);
  assert.match(source, /rows = rows\.filter\(\(r\) => !r\.saved\);/);
});

test("the bulk panel has visible labels and status text, and the stylesheet keeps 44px touch targets", () => {
  const css = read("dashboard-v8.css");
  assert.match(css, /body\.chrome-v6\.dashboard-v4 \.bulk-skill-row input \{ width: 100%; min-height: 44px;/);
  assert.match(css, /body\.chrome-v6\.dashboard-v4 \.bulk-skill-section > summary:focus-visible/);
  const source = read("js", "bulkSkills.js");
  assert.match(source, /labelText\.textContent = "Skill " \+ \(index \+ 1\) \+ " name";/);
  assert.match(source, /status\.id = "bulk-skill-status-" \+ row\.id;/);
});
