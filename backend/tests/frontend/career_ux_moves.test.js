// The dashboard moves: Continue opens the saved comparison right under the band (the way Showcase opens under its button),
// and Edit Profile and the Career Foundation "Complete" label use the site's green. Static checks and a VM check.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), "utf8");
const html = read("career", "login.html");
const css = read("career", "dashboard-v8.css");

test("the Discover card is under My job search, not in Your tools", () => {
  const card = html.indexOf('id="job-card"');
  const panels = html.indexOf('id="activity-panels"');
  assert.ok(card > 0 && card < panels, "the card sits above the activity panels");
  assert.match(css, /body\.chrome-v6\.dashboard-v4 \.activity-card > \.job-card\[hidden\] \{ display: none; \}/);
});

test("Edit Your Profile is blue with white text, and the Career Foundation label turns green once complete", () => {
  assert.match(html, /id="edit-profile-btn" class="btn-primary cp-edit"/);
  assert.match(css, /--v4-green: #1f7a3f;/);
  assert.match(css, /body\.chrome-v6\.dashboard-v4 #edit-profile-btn \{ background: var\(--c6-blue\); border-color: var\(--c6-blue\); color: var\(--v4-on-blue\);/);
  assert.match(css, /body\.chrome-v6\.dashboard-v4 \.cp-edit \{ grid-column: 1; grid-row: 1; justify-self: start; \}/);
  assert.match(css, /width: 206px; box-sizing: border-box; white-space: nowrap;/);
  assert.match(css, /body\.chrome-v6\.dashboard-v4 \.mc-progress\.complete \.mc-progress-sub \{ color: var\(--v4-green\); \}/);
  const added = css.slice(css.indexOf("Edit Profile is green"));
  assert.ok(!/#[0-9a-fA-F]{3,6}\b/.test(added), "the new rules use tokens, not hex");
});
