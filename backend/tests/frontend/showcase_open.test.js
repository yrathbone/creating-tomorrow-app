// Showcase Experience: the card stays hidden until its button in My career profile opens it, and has a Close button.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), "utf8");
const html = read("career", "login.html");
const loginJs = read("career", "login.js");
const css = read("career", "dashboard-v8.css");

test("the Showcase card starts hidden, with a heading, the tiles, the detail area and a Close button", () => {
  assert.match(html, /<div class="card span-2 resume-card showcase-card" id="showcase-card" hidden>/);
  assert.match(html, /<button type="button" id="showcase-close-btn" class="btn-secondary general-close">Close<\/button>/);
  assert.match(html, /<h2 id="showcase-heading" tabindex="-1">Showcase Experience<\/h2>/);
  assert.match(html, /<div class="showcase-tiles" id="showcase-tiles"/);
  assert.match(html, /<div class="showcase-detail" id="showcase-detail"/);
});

test("the Showcase button shows the tiles and opens the card; Close hides it again, and its css keeps it hidden until opened", () => {
  assert.match(loginJs, /getElementById\("showcase-open-btn"\)\.addEventListener\("click", \(\) => \{\s*renderShowcaseView\(\);\s*const card = document\.getElementById\("showcase-card"\);\s*card\.hidden = false;/);
  assert.match(loginJs, /getElementById\("showcase-close-btn"\)\.addEventListener\("click", \(\) => \{ document\.getElementById\("showcase-card"\)\.hidden = true; \}\)/);
  assert.match(css, /\.resume-card\[hidden\] \{ display: none; \}/);
});
