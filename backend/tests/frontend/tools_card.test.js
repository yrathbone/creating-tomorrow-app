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

test("the page order is My career profile, My job search, Your tools, then the workspace cards and feedback", () => {
  const profile = html.indexOf("<h2>My career profile</h2>");
  const search = html.indexOf("<h2>My job search</h2>");
  const tools = html.indexOf('id="tools-card"');
  const job = html.indexOf('class="card span-2 job-card"');
  const general = html.indexOf('id="general-resume-card"');
  const opp = html.indexOf('class="card span-2 opportunities-card"');
  const feedback = html.indexOf('id="your-data-card"');
  assert.ok(profile > 0 && profile < general && general < search && search < tools && tools < job && job < opp && opp < feedback);
});

test("Your tools holds three tiles in order, and the Your next step band is gone", () => {
  const tools = html.indexOf('id="tools-card"');
  const job = html.indexOf('class="card span-2 job-card"');
  const block = html.slice(tools, job);
  assert.ok(!html.includes('id="next-step"'), "the Your next step band has been removed");
  assert.strictEqual((block.match(/class="tool-links tool-tile-item/g) || []).length, 3);
  const at = ["Discover your fit", "Refine my LinkedIn", "Job matches"].map((name) => block.indexOf(`<span class="stat-number">${name}</span>`));
  assert.ok(at.every((i) => i > 0), "each tile is in the block");
  assert.ok(at[0] < at[1] && at[1] < at[2], "the order is Discover your fit, Refine my LinkedIn, Job matches");
  assert.strictEqual((block.match(/Coming next/g) || []).length, 1);
  assert.match(block, /<a class="btn-secondary" href="\.\.\/spotlight\.html">Open<\/a>/);
  assert.match(block, /data-tool-target="job-target-add-btn"/);
});

test("the upload button is named Manage career profile, and Showcase's button is gold", () => {
  assert.match(html, /id="upload-resume-btn" class="btn-primary">Manage career profile</);
  assert.match(html, /id="general-resume-start-btn" class="btn-gold"/);
  assert.ok(!html.includes('id="general-resume-hero-btn"'), "the hero no longer has a general resume button");
});

test("Showcase your experience sits in My career details and opens the same builder; Download moves to Your Data", () => {
  const details = html.slice(html.indexOf("<h2>My career profile</h2>"), html.indexOf('id="tools-card"'));
  assert.match(details, /<button type="button" id="showcase-open-btn" class="btn-gold">Showcase your experience<\/button>/);
  assert.ok(!details.includes('id="export-menu-btn"'), "no download in My career details");
  const data = html.slice(html.indexOf('id="your-data-card"'));
  assert.ok(data.includes('id="export-menu-btn"'), "the download is in Your Data");
  assert.match(loginJs, /getElementById\("showcase-open-btn"\)\.addEventListener\("click", \(\) => \{\s*document\.getElementById\("general-resume-card"\)\.hidden = false;\s*document\.getElementById\("general-resume-start-btn"\)\.click\(\);/);
});
