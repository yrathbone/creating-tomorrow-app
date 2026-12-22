// LinkedIn output copy (#408, #400 item 6): the headings and button wording of the signed-in Build my LinkedIn draft, pinned in
// source. The existing linkedin_build.test.js covers the tabs, sign-in and privacy text; this file covers what the draft is
// called and how its actions read. The AI's wording is not tested here; see docs/LINKEDIN-OUTPUT-EVAL.md.
// Run:  node --test backend/tests/frontend/*.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const spotlightHtml = fs.readFileSync(path.join(FRONTEND, "spotlight.html"), "utf8");
const spotlightJs = fs.readFileSync(path.join(FRONTEND, "spotlight.js"), "utf8");

function buildSection() {
  const start = spotlightHtml.indexOf('id="build-results"');
  assert.ok(start > 0, "build results exist");
  return spotlightHtml.slice(start, spotlightHtml.indexOf("</section>", start));
}

test("the draft has the five sections in the order LinkedIn readers expect, with plain headings", () => {
  const headings = [...buildSection().matchAll(/<h3>([^<]+)<\/h3>/g)].map((m) => m[1]);
  assert.deepStrictEqual(headings, ["Headline", "About", "Experience", "Skills to add", "Questions to answer first"]);
});

test("the Skills heading says the skills are to add to LinkedIn, not that the member has them", () => {
  assert.match(buildSection(), /<h3>Skills to add<\/h3>/);
  assert.doesNotMatch(buildSection(), /<h3>[^<]*(Your skills|Skills you have|Skills you['’]ve got)[^<]*<\/h3>/i);
});

test("each copy button names what it copies, in sentence case, with no exclamation marks", () => {
  const copyButtons = [...buildSection().matchAll(/<button[^>]*class="[^"]*copy-btn[^"]*"[^>]*>([^<]+)<\/button>/g)].map((m) => m[1].trim());
  assert.ok(copyButtons.length >= 2, "the draft has copy buttons");
  for (const label of copyButtons) {
    assert.match(label, /^Copy( [A-Za-z]+)+$/, `"${label}" starts with Copy and names the text it copies`);
  }
  assert.ok(copyButtons.includes("Copy About"), "the About text has its own Copy About button");
  assert.ok(copyButtons.includes("Copy skills"), "the skills list has its own Copy button");
  assert.doesNotMatch(buildSection(), /!/, "no exclamation marks in the draft copy");
});

test("the build copy never says Login or Log in, and uses Sign in for the verb", () => {
  const build = spotlightHtml.slice(spotlightHtml.indexOf('id="build-linkedin"'), spotlightHtml.indexOf('id="build-results"'));
  assert.doesNotMatch(build, /\bLog ?in\b/);
  assert.match(build, /Sign in/);
});

test("the build script reads the server's fields by name and shows the questions it is given", () => {
  for (const field of ["headline_options", "about", "experience", "skills", "questions"]) {
    assert.match(spotlightJs, new RegExp(`\\b${field}\\b`), `build script uses ${field}`);
  }
});
