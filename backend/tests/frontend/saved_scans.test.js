// Saved job scans: a comparison opens its full report from the list, and the list pages through every saved scan.
// The dashboard needs a signed-in session, so these pin the wiring against the source the page loads.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career");
const history = fs.readFileSync(path.join(FRONTEND, "js", "history.js"), "utf8");
const loginJs = fs.readFileSync(path.join(FRONTEND, "login.js"), "utf8");

test("only a saved job comparison with a report gets Open report and Download report buttons", () => {
  assert.match(history, /function scanHasReport\(entry\) \{\s*return !!\(entry && entry\.scan_type === "job_comparison" && entry\.result_data && entry\.result_data\.match_report\);/);
  assert.match(history, /scanHasReport\(entry\)\s*\?\s*\[visualButton\("Open report", "btn-secondary", \(\) => openSavedScanReport\(entry\)\), visualButton\("Download report", "btn-secondary", \(event\) => downloadSavedScanReport\(entry, event\.currentTarget\)\)\]/);
  assert.ok(!history.includes("window.alert"), "history.js shows no pop-ups (the resume workflow rule)");
});

test("Download report fetches the saved report's Word file and saves it under the person's name", () => {
  assert.match(history, /async function downloadSavedScanReport\(entry, button\) \{[\s\S]*?try \{\s*const res = await authedFetch\("\/api\/career\/scan-history\/" \+ entry\.id \+ "\/report"\);/);
  assert.match(history, /saveResumeBlob\(await res\.blob\(\), \[resumeFileNamePart\(name\), "Right_Fit_Recap"\]\.filter\(Boolean\)\.join\("_"\) \+ "\.docx"\)/);
});

test("Open report reopens the saved comparison in the Discover Your Fit card and shows that card", () => {
  assert.match(history, /function openSavedScanReport\(entry\) \{\s*openJobTarget\(entry\);\s*const card = document\.getElementById\("job-card"\);\s*if \(card\) \{\s*card\.hidden = false;/);
});

test("the scan list asks for one page at a time, newest first, and reads the total from the server", () => {
  assert.match(history, /const SCAN_PAGE_SIZE = 50;/);
  assert.match(history, /"\/api\/career\/scan-history\?scan_type=job_comparison&limit=" \+ SCAN_PAGE_SIZE \+ "&offset=" \+ offset/);
  assert.match(history, /res\.headers\.get\("X-Total-Count"\)/);
});

test("Show older scans appears only while saved scans remain unshown, and loads the next page", () => {
  assert.match(history, /if \(allScanHistory\.length < scanHistoryTotal\) \{/);
  assert.match(history, /"Show older scans \(" \+ \(scanHistoryTotal - allScanHistory\.length\) \+ " more\)"/);
  assert.match(history, /async function loadOlderScans\(\) \{\s*const page = await fetchScanPage\(allScanHistory\.length\);\s*allScanHistory = allScanHistory\.concat\(page\.entries\);/);
});

test("the Job Scans tile counts every saved scan, not only the page loaded", () => {
  assert.match(loginJs, /const scans = typeof scanHistoryTotal !== "undefined" \? scanHistoryTotal : /);
});
