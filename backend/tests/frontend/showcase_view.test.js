// Showcase Experience: five clickable tiles (Roles, Education, Certifications, Skills, Languages) in one place; a tile opens its
// items below as read-only cards, and skills open into resume sections. The pure helpers run in a bare VM (the real showcase.js).
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career");
const showcaseJs = fs.readFileSync(path.join(FRONTEND, "js", "showcase.js"), "utf8");
const loginJs = fs.readFileSync(path.join(FRONTEND, "login.js"), "utf8");
const loginHtml = fs.readFileSync(path.join(FRONTEND, "login.html"), "utf8");
const css = fs.readFileSync(path.join(FRONTEND, "dashboard-v8.css"), "utf8");

function load() {
  const sandbox = { document: { getElementById: () => null }, buildVisualCard: () => ({}) };
  vm.createContext(sandbox);
  vm.runInContext(showcaseJs, sandbox);
  // Results come back from the VM's own realm; copy them out so deepStrictEqual compares plain values.
  const plain = (value) => JSON.parse(JSON.stringify(value));
  return {
    sectionFor: (name) => vm.runInContext(`showcaseSkillSectionFor(${JSON.stringify(name)})`, sandbox),
    groups: (skills) => plain(vm.runInContext(`groupShowcaseSkills(${JSON.stringify(skills)})`, sandbox)),
    tiles: (data) => plain(vm.runInContext(`showcaseTiles(${JSON.stringify(data)})`, sandbox)),
  };
}

test("each skill lands in the resume section its name points to", () => {
  const sb = load();
  assert.strictEqual(sb.sectionFor("Technical Documentation"), "technical");
  assert.strictEqual(sb.sectionFor("Enterprise Software Implementations"), "technical");
  assert.strictEqual(sb.sectionFor("Pre-Sales Conversations"), "relationship");
  assert.strictEqual(sb.sectionFor("Client Integrations"), "relationship");
  assert.strictEqual(sb.sectionFor("Project Management"), "leadership");
  assert.strictEqual(sb.sectionFor("Training"), "leadership");
  assert.strictEqual(sb.sectionFor("Business Analysis"), "business");
  assert.strictEqual(sb.sectionFor("Digital Transformation"), "business");
  assert.strictEqual(sb.sectionFor("Spanish"), "other");
});

test("skills are grouped in resume order, de-duplicated, sorted, and empty sections are left out", () => {
  const sb = load();
  const groups = sb.groups([
    { name: "Training" },
    { name: "security" },
    { name: "Security" },
    { name: "Pre-Sales Conversations" },
    { name: "Spanish" },
    { name: "  " },
    { name: "Business Analysis" },
  ]);
  assert.deepStrictEqual(groups.map((g) => g.key), ["relationship", "leadership", "business", "technical", "other"]);
  const technical = groups.find((g) => g.key === "technical");
  assert.deepStrictEqual(technical.items, ["security"], "the first spelling wins and a repeat is dropped");
  assert.strictEqual(groups.find((g) => g.key === "relationship").title, "Relationship management skills");
  assert.ok(!groups.some((g) => g.items.length === 0), "no empty section is shown");
});

test("the five tiles come in order, each with the count of what is saved", () => {
  const sb = load();
  const tiles = sb.tiles({ roles: [{}, {}], education: [{}], certifications: [], skills: [{}, {}, {}], languages: [{}] });
  assert.deepStrictEqual(tiles, [
    { key: "roles", label: "Roles", number: 2 },
    { key: "education", label: "Education", number: 1 },
    { key: "certifications", label: "Certifications", number: 0 },
    { key: "skills", label: "Skills", number: 3 },
    { key: "languages", label: "Languages", number: 1 },
  ]);
  assert.deepStrictEqual(sb.tiles({}).map((t) => t.number), [0, 0, 0, 0, 0], "a missing list counts as none");
});

test("the Showcase view sits in My career profile: the tiles and the detail area are in the page, and showcase.js loads before login.js", () => {
  assert.match(loginHtml, /<div class="showcase-tiles" id="showcase-tiles" role="group" aria-label="Showcase sections"><\/div>/);
  assert.match(loginHtml, /<div class="showcase-detail" id="showcase-detail" aria-live="polite"><\/div>/);
  const order = (name) => loginHtml.indexOf(`<script src="${name}">`);
  assert.ok(order("js/visualCards.js") < order("js/showcase.js") && order("js/showcase.js") < order("login.js"), "showcase.js loads after the card helpers and before login.js");
});

test("a tile opens its items in the detail area, the tiles show which one is open, and skills open into sections", () => {
  assert.match(loginJs, /document\.getElementById\("showcase-tiles"\)\.addEventListener\("click", \(e\) => \{\s*const tile = e\.target\.closest\("\[data-showcase\]"\);/);
  assert.match(loginJs, /button\.setAttribute\("aria-pressed", String\(button === tile\)\);/);
  assert.match(loginJs, /renderShowcaseSection\(document\.getElementById\("showcase-detail"\), tile\.dataset\.showcase, showcaseData\(\)\);/);
  assert.match(showcaseJs, /if \(key === "skills"\) \{\s*for \(const group of groupShowcaseSkills\(list\)\) \{/);
});

test("the Showcase tiles and sections are styled in the dashboard stylesheet, with no new colour values", () => {
  assert.match(css, /#showcase-card \.showcase-tiles \{ display: grid;/);
  assert.match(css, /#showcase-card \.showcase-skill-group summary \{ cursor: pointer;/);
  assert.match(css, /#showcase-card \.showcase-chips li \{/);
  const block = css.slice(css.indexOf("Showcase Experience: five clickable tiles"));
  assert.ok(!/#[0-9a-fA-F]{3,6}\b/.test(block), "the new Showcase rules use tokens, not hex");
});
