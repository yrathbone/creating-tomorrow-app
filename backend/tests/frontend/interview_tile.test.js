// My job search: the Interviews count tile. It counts every interview round across the tracked applications (0 when none), and
// it opens Application Tracking, where the rounds are listed. The page needs a signed-in session, so this pins the wiring in source.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career");
const loginJs = fs.readFileSync(path.join(FRONTEND, "login.js"), "utf8");
const css = fs.readFileSync(path.join(FRONTEND, "dashboard-v8.css"), "utf8");

test("the Interviews count adds up only the rounds still to come, across all applications", () => {
  assert.match(loginJs, /const interviewCount = typeof allApplications !== "undefined" && typeof upcomingInterviews === "function"\s*\?\s*allApplications\.reduce\(\(n, a\) => n \+ upcomingInterviews\(a\.interviews\)\.length, 0\)/);
  assert.ok(!/n \+ \(a\.interviews \|\| \[\]\)\.length/.test(loginJs), "the tile no longer counts rounds already past");
});

test("the Interviews tile shows 0 when there are none, and reads Interview for one", () => {
  assert.match(loginJs, /label: interviewCount === 1 \? "Interview" : "Interviews"/);
});

test("the Interviews tile opens the Application Tracking panel, and highlights it when that panel is open", () => {
  assert.match(loginJs, /const panel = s\.panel \|\| s\.key;/);
  assert.match(loginJs, /activeSnapshotPanel === panel \? " active" : ""\);\s*card\.dataset\.panel = panel;/);
});

test("the Interviews tile has its own calendar icon and the same white card as the other tiles", () => {
  assert.match(css, /\.stat-interviews \{ --tile-icon: url\("data:image\/svg\+xml,/);
  assert.match(css, /\.stat-row \.stat-interviews \{ --edge: var\(--c6-blue\); background: var\(--v4-card\); \}/);
});
