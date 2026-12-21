// Pasted job posting on the signed-in Discover Your Fit tool (#443 item 3, #440): an over-long paste is stopped in the
// browser before the request is sent, the pasted text is kept, and the message says what to do next. The 15,000 limit
// mirrors MAX_JOB_DESCRIPTION_CHARS in backend/career/routes.py, counted in characters as Python len() counts them.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const CAREER_JS = path.join(__dirname, "..", "..", "..", "frontend", "career", "js");
const jobMatchJs = fs.readFileSync(path.join(CAREER_JS, "jobMatch.js"), "utf8");
const routesPy = fs.readFileSync(path.join(__dirname, "..", "..", "career", "routes.py"), "utf8");

const serverLimit = Number(routesPy.match(/^MAX_JOB_DESCRIPTION_CHARS\s*=\s*(\d+)/m)[1]);

test("the signed-in compare uses the same 15,000 character limit as the server", () => {
  assert.strictEqual(serverLimit, 15000);
  assert.match(jobMatchJs, /const JOB_DESCRIPTION_MAX_CHARS = 15000;/);
});

test("the signed-in compare stops an over-long paste before the request, and keeps the text", () => {
  const submit = jobMatchJs.indexOf('document.getElementById("job-compare-form").addEventListener("submit"');
  const fetchAt = jobMatchJs.indexOf('authedFetch("/api/career/job-compare"', submit);
  const guard = jobMatchJs.indexOf("const descriptionLength = [...jobDescription].length;", submit);
  assert.ok(submit > 0 && guard > submit && fetchAt > guard, "the length guard runs before the compare request is sent");
  const block = jobMatchJs.slice(guard, fetchAt);
  assert.match(block, /if \(descriptionLength > JOB_DESCRIPTION_MAX_CHARS\)/);
  assert.match(block, /errorEl\.hidden = false;/);
  assert.match(block, /focusJob\(document\.getElementById\("job-description-input"\)\);\s*return;/);
  assert.ok(!/job-description-input"\)\.value\s*=/.test(block), "the pasted text is never cleared");
});

test("the message names the limit and the next step, in plain words", () => {
  const block = jobMatchJs.slice(jobMatchJs.indexOf("const descriptionLength = [...jobDescription].length;"));
  assert.match(block, /Please paste just the posting text, then compare again\./);
  assert.ok(!/\bexception\b|\berror\b|\bAPI\b|\/api\//i.test(block.slice(0, 600)), "no internal wording in the member message");
});

test("the count is characters, not UTF-16 units, so emoji and accents count the same way as the server", () => {
  const count = (s) => [...s].length;
  assert.strictEqual(count("a".repeat(15000)), 15000);
  assert.ok(!(count("a".repeat(15001)) <= serverLimit));
  const emoji = "\u{1F600}".repeat(7501); // 15,002 UTF-16 units, 7,501 characters: accepted by the server
  assert.strictEqual(emoji.length, 15002);
  assert.ok(count(emoji) <= serverLimit);
  assert.match(jobMatchJs, /const descriptionLength = \[\.\.\.jobDescription\]\.length;/);
});
