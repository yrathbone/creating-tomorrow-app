// Draft A layout: My career profile first, then Your tools (the next step and the workspace cards), then My career details,
// then the job tracking and career matches placeholders. Refine my LinkedIn sits in the Your tools header.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), "utf8");
const html = read("career", "login.html");
const loginJs = read("career", "login.js");
const nextStepJs = read("career", "js", "nextStep.js");

test("Your tools sits under My career profile and above the workspace cards, and holds the next step", () => {
  const progress = html.indexOf("<h2>My career profile</h2>");
  const tools = html.indexOf('id="tools-card"');
  const job = html.indexOf('class="card span-2 job-card"');
  assert.ok(progress > 0 && progress < tools && tools < job, "order: My career profile, Your tools, then the workspace cards");
  assert.match(html.slice(tools, job), /<section class="next-step" id="next-step"/);
});

test("the Your tools header links to Refine my LinkedIn, and the old tile rows are gone", () => {
  assert.match(html, /<a class="btn-secondary tools-linkedin" href="\.\.\/spotlight\.html">Refine my LinkedIn<\/a>/);
  assert.ok(!html.includes('id="tools-stat-row"') && !html.includes('id="tools-panels"'), "no tiles or copied link panels");
  assert.ok(!loginJs.includes("stat-linkedin"), "login.js does not add a LinkedIn tile");
});

test("the upload button and its next step share the name Manage career profile, and Showcase's button is gold", () => {
  assert.match(html, /id="upload-resume-btn" class="btn-primary">Manage career profile</);
  assert.match(nextStepJs, /button: "Manage career profile", targets: \["#upload-resume-btn"\]/);
  assert.match(html, /id="general-resume-start-btn" class="btn-gold"/);
  assert.match(nextStepJs, /targets: \["#general-resume-start-btn"\]/);
  assert.ok(!html.includes('id="general-resume-hero-btn"'), "the hero no longer has a general resume button");
});

test("My career details sits between My career profile and Your tools, and the placeholders follow the workspace cards", () => {
  const progress = html.indexOf("<h2>My career profile</h2>");
  const details = html.indexOf("<h2>My career details</h2>");
  const tools = html.indexOf('id="tools-card"');
  const general = html.indexOf('id="general-resume-card"');
  const jobs = html.indexOf('id="job-tracking-card"');
  const matches = html.indexOf('id="career-matches-card"');
  const feedback = html.indexOf('id="feedback-card"');
  assert.ok(progress < details && details < tools && tools < general && general < jobs && jobs < matches && matches < feedback);
  assert.match(html, /Coming next: your applications board/);
  assert.match(html, /Coming next: roles that fit your profile/);
});
