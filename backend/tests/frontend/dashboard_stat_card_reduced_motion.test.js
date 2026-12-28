// (#597, F2) The snapshot stat card keeps its border transition for people who have not asked for reduced motion, and turns it off for
// people who have. Static check of the stylesheet; no browser run is claimed by this test.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const CSS = fs.readFileSync(path.join(__dirname, "..", "..", "..", "frontend", "career", "dashboard-v4.css"), "utf8");
const SEL = "body.dashboard-v4 .dashboard-grid > .snapshot-card .stat-row .stat-card";

test("the base stat-card rule keeps its transition for the default (no-preference) case", () => {
  assert.ok(CSS.includes(SEL + " { box-shadow: none; transition: border-color 0.15s ease; }"));
});

test("a reduced-motion rule turns the stat-card transition off, after the base rule", () => {
  const base = CSS.indexOf(SEL + " { box-shadow: none; transition: border-color 0.15s ease; }");
  const reduce = CSS.indexOf("@media (prefers-reduced-motion: reduce) {\n  " + SEL + " { transition: none; }\n}");
  assert.ok(base >= 0 && reduce > base, "the override exists and follows the base rule");
});
