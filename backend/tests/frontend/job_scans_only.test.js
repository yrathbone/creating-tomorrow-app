// My job search: the Job Scans list shows job comparisons only. Skill scans from "Scan for missing skills" are kept on the
// server but are not listed, and the Job Scans tile does not count them. The page needs a signed-in session, so this pins the
// request in source.
// Run:  node --test backend/tests/frontend/*.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career");
const history = fs.readFileSync(path.join(FRONTEND, "js", "history.js"), "utf8");

test("the Job Scans list asks the server for job comparisons only, page by page", () => {
  assert.match(history, /authedFetch\("\/api\/career\/scan-history\?scan_type=job_comparison&limit=" \+ SCAN_PAGE_SIZE \+ "&offset=" \+ offset\)/);
});

test("the empty Job Scans message names job scans only", () => {
  assert.match(history, /p\.textContent = "No job scans yet\.";/);
  assert.ok(!history.includes("No job or skill scans yet."), "the old wording is gone");
});
