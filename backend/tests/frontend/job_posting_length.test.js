// Pasted job posting length (#440): the Prepare page and the home tool count the posting the same way
// the server does (characters, as Python len() counts them), and an over-long paste is stopped before
// any request is sent. The 15,000 limit mirrors MAX_JOB_DESCRIPTION_CHARS in backend/main.py.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const prepareJs = fs.readFileSync(path.join(FRONTEND, "prepare.js"), "utf8");
const appJs = fs.readFileSync(path.join(FRONTEND, "app.js"), "utf8");
const mainPy = fs.readFileSync(path.join(__dirname, "..", "..", "main.py"), "utf8");

const serverLimit = Number(mainPy.match(/^MAX_JOB_DESCRIPTION_CHARS\s*=\s*(\d+)/m)[1]);

test("the Prepare page and the home tool use the same 15,000 limit as the server", () => {
  assert.strictEqual(serverLimit, 15000);
  assert.match(prepareJs, /const MAX_JOB_DESCRIPTION_CHARS = 15000;/);
  assert.match(appJs, /const MAX_JOB_POSTING_CHARS = 15000;/);
});

test("the Prepare page stops an over-long paste before the request is built, and keeps the text", () => {
  const guard = prepareJs.indexOf("const descriptionLength = [...jobDescription].length;");
  const build = prepareJs.indexOf("const formData = new FormData();");
  assert.ok(guard > 0 && build > guard, "the length guard runs before the form data is built");
  const block = prepareJs.slice(guard, build);
  assert.match(block, /if \(descriptionLength > MAX_JOB_DESCRIPTION_CHARS\)/);
  assert.match(block, /showError\(\s*prepareError,/);
  assert.match(block, /jobDescriptionInput\.focus\(\);\s*return;/);
  assert.ok(!/jobDescriptionInput\.value\s*=/.test(block), "the pasted text is never cleared");
});

test("the home tool counts characters the way the server does, not UTF-16 units", () => {
  assert.match(appJs, /const postingLength = \[\.\.\.jobPosting\]\.length;/);
  assert.match(appJs, /config\.needsJobPosting && postingLength > MAX_JOB_POSTING_CHARS/);
  assert.ok(!/jobPosting\.length > MAX_JOB_POSTING_CHARS/.test(appJs));
});

test("the counting rule gives the same answer as Python len() at the boundaries and for multibyte text", () => {
  const count = (s) => [...s].length; // the rule used in both pages
  assert.strictEqual(count("a".repeat(14999)), 14999);
  assert.strictEqual(count("a".repeat(15000)), 15000);
  assert.strictEqual(count("a".repeat(15001)), 15001);
  // 15,000 emoji are 30,000 UTF-16 units but 15,000 characters: the server accepts them, so the page must too.
  const emoji = "\u{1F600}".repeat(15000);
  assert.strictEqual(emoji.length, 30000);
  assert.strictEqual(count(emoji), 15000);
  assert.ok(!(count(emoji) > serverLimit));
  // accented text: one character each, however many bytes it takes in UTF-8
  assert.strictEqual(count("ñ".repeat(15000)), 15000);
  assert.strictEqual(Buffer.byteLength("ñ".repeat(15000), "utf8"), 30000);
});

test("both job-posting forms show the length error to assistive tech and return focus to the posting", () => {
  const toolHtml = fs.readFileSync(path.join(FRONTEND, "tool.html"), "utf8");
  const prepareHtml = fs.readFileSync(path.join(FRONTEND, "prepare.html"), "utf8");
  assert.match(toolHtml, /<div id="analyze-error" class="error" role="alert" hidden><\/div>/);
  assert.match(prepareHtml, /<div id="prepare-error" class="error" role="alert" hidden><\/div>/);
  const guard = appJs.slice(appJs.indexOf("const postingLength = [...jobPosting].length;"), appJs.indexOf("const postingLength = [...jobPosting].length;") + 400);
  assert.match(guard, /jobPostingInput\.focus\(\);\s*return;/);
});
