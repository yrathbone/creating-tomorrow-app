// Showcase Experience: a short view of the career profile (roles, education, certifications, skills, languages) that stays hidden
// until its button in My career profile opens it, and has a Close button.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), "utf8");
const html = read("career", "login.html");
const loginJs = read("career", "login.js");
const css = read("career", "dashboard-v8.css");

test("the Showcase card starts hidden, with five sections and a Close button", () => {
  assert.match(html, /<div class="card span-2 resume-card showcase-card" id="showcase-card" hidden>/);
  assert.match(html, /<button type="button" id="showcase-close-btn" class="btn-secondary general-close">Close<\/button>/);
  assert.match(html, /<h2 id="showcase-heading" tabindex="-1">Showcase Experience<\/h2>/);
  for (const [id, title] of [["showcase-roles", "Roles"], ["showcase-education", "Education"], ["showcase-certifications", "Certifications"], ["showcase-skills", "Skills"], ["showcase-languages", "Languages"]]) {
    assert.match(html, new RegExp(`<h3 id="${id}-title">${title}</h3><ul class="showcase-list" id="${id}"></ul>`), title);
  }
});

test("the Showcase button fills the five lists from the saved profile and opens the card; Close hides it again", () => {
  assert.match(loginJs, /function renderShowcaseView\(\) \{/);
  assert.match(loginJs, /fill\("showcase-roles", names\(allExperiences, \(e\) => e\.title\)\);/);
  assert.match(loginJs, /fill\("showcase-education", names\(allEducation, \(e\) => e\.institution\)\);/);
  assert.match(loginJs, /fill\("showcase-certifications", names\(allCertifications, \(c\) => c\.name\)\);/);
  assert.match(loginJs, /fill\("showcase-skills", names\(allSkills, \(s\) => s\.name\)\);/);
  assert.match(loginJs, /getElementById\("showcase-open-btn"\)\.addEventListener\("click", \(\) => \{\s*renderShowcaseView\(\);\s*const card = document\.getElementById\("showcase-card"\);\s*card\.hidden = false;/);
  assert.match(loginJs, /getElementById\("showcase-close-btn"\)\.addEventListener\("click", \(\) => \{ document\.getElementById\("showcase-card"\)\.hidden = true; \}\)/);
  assert.match(css, /\.resume-card\[hidden\] \{ display: none; \}/);
});
