// Assignment #482 (PR #425): career/login.html shows exactly one privacy mark in each state, with the approved
// two-word wording and one valid target. Signed out, the mark is in #page-header. After sign-in, login.js
// hides #page-header and reveals #step-profile, so only the mark in #step-profile is shown.
// Static checks only; the rendered check is a separate synthetic browser run (see the PR body).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (name) => fs.readFileSync(path.join(CAREER, name), "utf8");
const html = read("login.html");
const js = read("login.js");

const MARK = /<a class="privacy-mark" href="#privacy-note">([^<]*)<\/a>/g;

test("login.html has one privacy mark in the signed-out header and one in the signed-in profile", () => {
  assert.strictEqual(html.split('class="privacy-mark').length - 1, 2, "two marks in the source: one per state");
  const headerStart = html.indexOf('id="page-header"');
  const headerEnd = html.indexOf("</header>", headerStart);
  const profileStart = html.indexOf('id="step-profile"');
  assert.ok(headerStart > 0 && headerEnd > headerStart, "the signed-out page header is present");
  assert.ok(profileStart > 0, "the signed-in profile section is present");
  const marks = [...html.matchAll(MARK)].map((m) => ({ text: m[1], index: m.index }));
  assert.strictEqual(marks.length, 2, "both marks use the shared markup and point at #privacy-note");
  assert.strictEqual(marks.filter((m) => m.index > headerStart && m.index < headerEnd).length, 1, "one mark sits in #page-header");
  assert.strictEqual(marks.filter((m) => m.index > profileStart).length, 1, "one mark sits in #step-profile");
});

test("every privacy mark on login.html uses the approved two-word wording", () => {
  assert.doesNotMatch(html, /class="privacy-mark" href="#privacy-note">Privacy<\/a>/, "no one-word Privacy mark remains");
  for (const m of html.matchAll(MARK)) {
    assert.strictEqual(m[1], "Privacy Note", "the mark reads Privacy Note");
  }
});

test("login.html has exactly one #privacy-note target", () => {
  assert.strictEqual(html.split('id="privacy-note"').length - 1, 1, "one note target on the page");
});

test("login.js hides the header when the profile is shown, so the two marks never render together", () => {
  const start = js.indexOf("async function showProfileStep()");
  const end = js.indexOf("\n}\n", start);
  assert.ok(start > 0 && end > start, "showProfileStep is present");
  const body = js.slice(start, end);
  assert.match(body, /getElementById\("step-profile"\)\.hidden = false;/, "the profile is revealed");
  assert.match(body, /getElementById\("page-header"\)\.hidden = true;/, "the header is hidden in the signed-in state");
});
