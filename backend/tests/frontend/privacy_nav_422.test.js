// Assignment #422 (first of three): the shared privacy navigation is the same on every public page. Each page has one
// privacy mark that points at the one note target, and the note links to privacy.html. Static checks only; the privacy
// policy page itself is not changed by this assignment.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (name) => fs.readFileSync(path.join(FRONTEND, name), "utf8");

const PAGES = [
  "index.html", "tool.html", "elevate.html", "scratch.html", "improve.html", "prepare.html", "spotlight.html", "learn.html",
  "videos.html", "article.html", "about.html", "contact.html", "privacy.html", "terms.html", "accessibility.html", "not-found.html",
];
const MARK = '<a class="privacy-mark" href="#privacy-note">* Privacy: see the note at the bottom of this page</a>';
const NOTE = '<p class="h5-footer-privacy-link" id="privacy-note"><a href="privacy.html">Privacy</a></p>';

test("the 16 public pages each carry the shared privacy mark exactly once", () => {
  for (const page of PAGES) {
    const html = read(page);
    const marks = html.split('class="privacy-mark').length - 1;
    assert.strictEqual(marks, 1, `${page} has ${marks} privacy marks`);
    assert.match(html, /<a class="privacy-mark[^"]*" href="#privacy-note">\* Privacy: see the note at the bottom of this page<\/a>/, `${page} uses the shared wording and target`);
  }
});

test("the note target and the privacy.html link appear once per page; the note is the footer one", () => {
  for (const page of PAGES) {
    const html = read(page);
    const targets = html.split('id="privacy-note"').length - 1;
    assert.strictEqual(targets, 1, `${page} has ${targets} note targets`);
    const prefix = page === "not-found.html" ? "/" : "";
    assert.ok(html.includes(NOTE.replace('href="privacy.html"', `href="${prefix}privacy.html"`)), `${page} has the shared footer note`);
  }
});

test("index no longer carries a second, differently worded Privacy link", () => {
  const index = read("index.html");
  assert.ok(!index.includes('<a href="#privacy-note">Privacy</a>'), "the old in-body Privacy link is gone");
  assert.ok(index.includes('<p class="h7-privacy">' + MARK + "</p>"), "the shared mark replaces it in the same place");
});

test("the privacy policy page itself is unchanged by this assignment", () => {
  const privacy = read("privacy.html");
  assert.ok(privacy.includes('<h1>Privacy</h1>'));
  assert.ok(privacy.includes(NOTE.replace('href="privacy.html"', 'href="privacy.html"')));
});

test("article.html shows one mark above its five article sections, so it is visible whichever article is open", () => {
  const html = read("article.html");
  const markAt = html.indexOf('class="privacy-mark');
  assert.ok(markAt > html.indexOf('<div id="main" tabindex="-1">'), "the mark is inside the article wrapper");
  assert.ok(markAt < html.indexOf('<main id="generic-article-main">'), "the mark comes before the first article section");
});
