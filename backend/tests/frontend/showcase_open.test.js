// Showcase your experience: the card is hidden until its button in My career profile opens it, and has a Close button.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), "utf8");
const html = read("career", "login.html");
const loginJs = read("career", "login.js");
const css = read("career", "dashboard-v8.css");

test("the Showcase card starts hidden, with a Close button", () => {
  assert.match(html, /<div class="card span-2 resume-card" id="general-resume-card" hidden>/);
  assert.match(html, /<button type="button" id="general-close-btn" class="btn-secondary general-close">Close<\/button>/);
  assert.match(html, /<h2 id="general-resume-heading" tabindex="-1">Showcase Your Experience<\/h2>/);
});

test("the Close button hides the Showcase card, and its css keeps it hidden until opened", () => {
  assert.match(loginJs, /getElementById\("general-close-btn"\)\.addEventListener\("click", \(\) => \{ document\.getElementById\("general-resume-card"\)\.hidden = true; \}\)/);
  assert.match(css, /\.resume-card\[hidden\] \{ display: none; \}/);
});
