// Draft D layout: My job search, then My career details (professional experience, with Showcase), then Your tools
// (the things we provide: Discover your fit, Refine my LinkedIn, Job matches).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), "utf8");
const html = read("career", "login.html");
const loginJs = read("career", "login.js");
const nextStepJs = read("career", "js", "nextStep.js");

test("the page order is My career profile (with Showcase), My job search, Your tools (with Build My Resume below), then the workspace cards and feedback", () => {
  const profile = html.indexOf("<h2>My Career Profile</h2>");
  const showcase = html.indexOf('id="showcase-card"');
  const search = html.indexOf("<h2>My Job Search</h2>");
  const tools = html.indexOf('id="tools-card"');
  const job = html.indexOf('class="card span-2 job-card"');
  const general = html.indexOf('id="general-resume-card"');
  const opp = html.indexOf('class="card span-2 opportunities-card"');
  const feedback = html.indexOf('id="your-data-card"');
  assert.ok(profile > 0 && profile < showcase && showcase < search && search < job && job < tools && tools < general && general < opp && opp < feedback);
});

test("Your tools holds five tiles in order: Build My Resume, Discover Your Fit, Interview Prep, Refine My LinkedIn, Job Matches; the next step sits under My job search", () => {
  const tools = html.indexOf('id="tools-card"');
  const block = html.slice(tools, html.indexOf('class="card span-2 opportunities-card"'));
  assert.match(html.slice(html.indexOf("<h2>My Job Search</h2>"), tools), /<section class="next-step" id="next-step"/);
  assert.ok(!block.includes('id="next-step"'), "the next step is no longer inside Your tools");
  assert.strictEqual((block.match(/class="tool-links tool-tile-item/g) || []).length, 5);
  assert.match(block, /<div class="tool-links tool-tile-item stat-card stat-resumes tool-build"><span class="stat-number">Build My Resume<\/span><button type="button" id="build-resume-open-btn" class="btn-crimson" data-tool-target="general-resume-start-btn">Open<\/button><\/div>/);
  const order = ["Build My Resume", "Discover Your Fit", "Interview Prep", "Refine My LinkedIn", "Job Matches"].map((name) => block.indexOf(`<span class="stat-number">${name}</span>`));
  assert.ok(order.every((at) => at > 0) && order.every((at, i) => i === 0 || at > order[i - 1]), "the five tiles sit in the order asked for");
  assert.strictEqual((block.match(/Coming next/g) || []).length, 1);
  assert.match(block, /<a class="btn-secondary" href="\.\.\/spotlight\.html">Open<\/a>/);
  assert.match(block, /<div class="tool-links tool-tile-item stat-card stat-prep"><span class="stat-number">Interview Prep<\/span><a class="btn-secondary" href="\.\.\/prepare\.html">Open<\/a><\/div>/);
  assert.match(block, /data-tool-target="job-target-add-btn"/);
});

test("the upload button and its next step share the name Manage Your Experience, and Showcase's button is gold", () => {
  assert.match(html, /id="upload-resume-btn" class="btn-gold">Manage Your Experience</);
  assert.match(nextStepJs, /button: "Manage Your Experience", targets: \["#upload-resume-btn"\]/);
  assert.match(html, /id="general-resume-start-btn" class="btn-gold"/);
  assert.match(nextStepJs, /targets: \["#general-resume-start-btn"\]/);
  assert.ok(!html.includes('id="general-resume-hero-btn"'), "the hero no longer has a general resume button");
});

test("Showcase Experience sits in My career profile as its own view; Build My Resume is opened from its tile; Download moves to Your Data", () => {
  const details = html.slice(html.indexOf("<h2>My Career Profile</h2>"), html.indexOf('id="tools-card"'));
  assert.match(details, /<button type="button" id="showcase-open-btn" class="btn-gold">Showcase Experience<\/button>/);
  assert.ok(!details.includes('id="export-menu-btn"'), "no download in My career details");
  const data = html.slice(html.indexOf('id="your-data-card"'));
  assert.ok(data.includes('id="export-menu-btn"'), "the download is in Your Data");
  assert.match(loginJs, /document\.getElementById\("tools-card"\)\.addEventListener\("click", \(e\) => \{/);
  assert.ok(!loginJs.includes('getElementById("showcase-open-btn").addEventListener("click", () => {\n  document.getElementById("general-resume-card")'), "Showcase no longer opens the builder");
});
