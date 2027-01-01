// Discover your fit: the Discover card is hidden until its tile opens it, has a Close button, and the tile's button opens it.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), "utf8");
const html = read("career", "login.html");
const loginJs = read("career", "login.js");
const css = read("career", "dashboard-v8.css");

test("the Discover card starts hidden, with a Close button, and sits right under the job search band", () => {
  assert.match(html, /<div class="card span-2 job-card" id="job-card" hidden>/);
  assert.match(html, /<button type="button" id="job-close-btn" class="btn-secondary job-close">Close<\/button>/);
  assert.ok(html.indexOf('id="job-card"') < html.indexOf('id="activity-panels"'), "the Discover card sits above the activity panels");
});

test("the Discover tile's button opens the card before pressing the real button, and Close hides it again", () => {
  assert.match(loginJs, /const card = target && \(target\.closest\("\.job-card"\) \|\| target\.closest\("\.resume-card"\)\);\s*if \(card\) \{ card\.hidden = false;/);
  // (#36) Close stops any dictation before it hides the card, so it is no longer a one-line handler. Pin the order instead.
  assert.match(loginJs, /getElementById\("job-close-btn"\)\.addEventListener\("click", \(\) => \{\s*(\/\/[^\n]*\n\s*)?if \(typeof cancelJobVoiceInput === "function"\) cancelJobVoiceInput\(\{ quiet: true \}\);\s*(if \(typeof retireJobComparison === "function"\) retireJobComparison\(\);[^\n]*\n\s*)?document\.getElementById\("job-card"\)\.hidden = true;\s*\}\)/);
  assert.match(html, /data-tool-target="job-target-add-btn">\+ Add a job<\/button>/);
  assert.match(css, /\.job-card\[hidden\] \{ display: none; \}/);
});
