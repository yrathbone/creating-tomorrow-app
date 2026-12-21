// Saved-resume list paging (#334): 20 per page, an accessible pager, and every resume still reachable (apply form, dashboard count).
// The dashboard needs a signed-in session, so these pin the wiring against the source the page loads.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career");
const history = fs.readFileSync(path.join(FRONTEND, "js", "history.js"), "utf8");
const loginJs = fs.readFileSync(path.join(FRONTEND, "login.js"), "utf8");
const css = fs.readFileSync(path.join(FRONTEND, "dashboard-v4.css"), "utf8");

test("the saved-resume list asks for one page of 20 at a time and reads the total from the server", () => {
  assert.match(history, /const RESUME_PAGE_SIZE = 20;/);
  assert.match(history, /"\/api\/career\/resume-versions\?limit=" \+ RESUME_PAGE_SIZE \+ "&offset=" \+ offset/);
  assert.match(history, /res\.headers\.get\("X-Total-Count"\)/);
});

test("a page that is empty after a delete steps back to the page before it, so no page is blank", () => {
  assert.match(history, /while \(page\.entries\.length === 0 && offset > 0\) \{\s*offset = Math\.max\(0, offset - RESUME_PAGE_SIZE\);/);
});

test("a new resume starts on the first page; a delete stays on the page it was on", () => {
  assert.match(history, /async function loadResumeVersions\(offset = 0\) \{/);
  assert.match(history, /await loadResumeVersions\(resumeOffset\);/);
});

test("the pager is an accessible navigation landmark with Previous and Next buttons and a polite position line", () => {
  assert.match(history, /nav\.className = "resume-pager";/);
  assert.match(history, /nav\.setAttribute\("aria-label", "Saved resume pages"\);/);
  assert.match(history, /status\.setAttribute\("aria-live", "polite"\);/);
  assert.match(history, /visualButton\("Previous page", "btn-secondary"/);
  assert.match(history, /visualButton\("Next page", "btn-secondary"/);
  assert.match(history, /previous\.disabled = pageNumber === 0;/);
  assert.match(history, /next\.disabled = pageNumber >= pageCount - 1;/);
});

test("the position is spoken in words, not as a dash or symbol", () => {
  assert.match(history, /"Showing " \+ first \+ " to " \+ last \+ " of " \+ resumeVersionTotal \+ " resumes\. Page " \+ \(pageNumber \+ 1\) \+ " of " \+ pageCount \+ "\."/);
});

test("the pager shows only when there is more than one page, after the cards", () => {
  assert.match(history, /container\.appendChild\(grid\);\s*if \(resumeVersionTotal > RESUME_PAGE_SIZE\) container\.appendChild\(resumePager\(\)\);/);
});

test("moving pages puts focus on the panel heading, because the pressed button may now be disabled", () => {
  assert.match(history, /async function goToResumePage\(offset\) \{\s*await loadResumeVersions\(offset\);\s*focusHistoryHeading\("panel-resumes-heading"\);/);
});

test("the apply form asks the server for the scan's resume, so a resume on a later page still links", () => {
  assert.match(history, /authedFetch\("\/api\/career\/resume-versions\?limit=1&scan_history_id=" \+ scanHistoryId\)/);
  assert.match(history, /const resume = await resumeForScan\(entry\.id\);/);
  assert.ok(!history.includes("allResumeVersions) ? allResumeVersions : []).find((v) => v.scan_history_id"), "the apply form no longer searches only the loaded page");
});

test("a failed lookup stops the apply form with a message instead of saving without its resume link", () => {
  assert.match(history, /if \(!res\.ok\) throw new Error\("Couldn’t save that right now\. Please try again\."\);/);
});

test("the dashboard resume tile counts every saved resume, not only the loaded page", () => {
  assert.match(loginJs, /const resumes = typeof resumeVersionTotal !== "undefined" \? resumeVersionTotal :/);
});

test("the pager wraps on a phone and has its own styling on the dashboard", () => {
  assert.match(css, /body\.dashboard-v4 \.resume-pager \{ display: flex; flex-wrap: wrap;/);
});
