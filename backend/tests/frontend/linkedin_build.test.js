// Refine My LinkedIn (spotlight.html): the "Build my LinkedIn" tab drafts LinkedIn section wording from the signed-in person's saved
// Career Profile, or from that plus one resume for this request only. The page needs a signed-in session, so this pins the markup
// and the wiring in source.
// Run:  node --test backend/tests/frontend/*.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const html = fs.readFileSync(path.join(FRONTEND, "spotlight.html"), "utf8");
const js = fs.readFileSync(path.join(FRONTEND, "spotlight.js"), "utf8");
const buildPart = js.slice(js.indexOf("// --- Build my LinkedIn"), js.indexOf("// --- Compare with the signed-in"));

test("the page has a Review tab and a Build my LinkedIn tab, with the build section hidden until chosen", () => {
  assert.match(html, /<button type="button" id="tab-review" class="btn-primary" aria-pressed="true">Review my profile<\/button>/);
  assert.match(html, /<button type="button" id="tab-build" class="btn-secondary" aria-pressed="false">Build my LinkedIn<\/button>/);
  assert.match(html, /<section class="card" id="build-linkedin" hidden>/);
  assert.ok(html.indexOf('id="tab-build"') < html.indexOf('id="step-input"'), "the tabs sit above the review");
});

test("the build section offers the two sources: the Career Profile alone (the default), or with a resume", () => {
  assert.match(html, /<input type="radio" name="build-source" value="profile" checked \/>/);
  assert.match(html, /<input type="radio" name="build-source" value="resume" \/>/);
  assert.match(html, /<div id="build-resume-panel" hidden>[\s\S]*?id="build-resume-input" accept="\.docx,\.txt" data-pdf-input data-pdf-enabled-accept="\.docx,\.pdf,\.txt"/);
});

test("the build section signs in first, then shows the options and the build button", () => {
  assert.match(html, /<form id="build-signin-form">/);
  assert.match(html, /<div id="build-options" hidden>[\s\S]*?id="build-run-btn"/);
  assert.match(html, /<div id="build-results" hidden>/);
  for (const id of ["build-headlines", "build-about", "build-experience", "build-skills", "build-questions", "build-loading", "build-error"]) {
    assert.match(html, new RegExp(`id="${id}"`), `${id} exists`);
  }
});

test("the draft is requested from the new endpoint with the session checked at that click, and a resume is sent only when chosen", () => {
  assert.match(buildPart, /fetch\("\/api\/career\/linkedin-build", \{\s*method: "POST",\s*headers: \{ Authorization: "Bearer " \+ session\.token \},\s*body,/);
  assert.match(buildPart, /body\.append\("use_resume", useResume \? "true" : "false"\);/);
  assert.match(buildPart, /if \(useResume\) body\.append\("resume_file", file\);/);
  assert.ok(!/headers:\s*\{[^}]*Content-Type/.test(buildPart), "no JSON content type on the form upload");
});

test("no token is kept on the page, and nothing about the build is written to browser storage", () => {
  assert.ok(!/buildToken/.test(buildPart), "no page-level build token");
  assert.ok(!/localStorage|sessionStorage|document\.cookie/.test(buildPart), "no browser storage in the build tab");
  assert.ok(!/innerHTML|insertAdjacentHTML/.test(buildPart), "the draft is written as text, never as markup");
});

test("the review sections are put away while the build tab is open, and back as they were when the review tab returns", () => {
  assert.match(js, /const REVIEW_BLOCKS = \["step-input", "restore-status", "step-signin", "step-loading", "step-results", "profile-compare-block"\];/);
  assert.match(buildPart, /reviewBlockState\[id\] = el\.hidden;\s*el\.hidden = true;/);
  assert.match(buildPart, /el\.hidden = reviewBlockState\[id\];/);
});

test("copy buttons in the build section use the same copy function as the review", () => {
  assert.match(buildPart, /document\.getElementById\("build-linkedin"\)\.addEventListener\("click", \(e\) => \{\s*const btn = e\.target\.closest\("\.copy-btn"\);/);
  assert.match(buildPart, /copyToClipboard\(btn, target\.textContent, target\);/);
  assert.match(html, /data-copy-target="build-about"/);
});

test("the sign-in and the draft say what happens to the data, and nothing is posted to LinkedIn", () => {
  assert.match(html, /Nothing is posted to LinkedIn, and nothing is saved here/);
  assert.match(html, /The draft is not kept after it is made\./);
  assert.ok(!/linkedin\.com\/(oauth|login|share|post)/.test(buildPart), "the build tab never sends anything to LinkedIn");
});
