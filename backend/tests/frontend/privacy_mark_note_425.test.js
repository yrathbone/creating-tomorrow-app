// Assignment #471 (PR #425): the shared public privacy mark reads "Privacy Note", is red, and shows a visible focus ring.
// It keeps the #privacy-note target and appears once per page. Static checks only; no browser is involved here.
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

test("each public page carries one Privacy Note mark that points at the note target", () => {
  for (const page of PAGES) {
    const html = read(page);
    assert.strictEqual(html.split('class="privacy-mark').length - 1, 1, `${page} has one privacy mark`);
    assert.match(html, /<a class="privacy-mark[^"]*" href="#privacy-note">Privacy Note<\/a>/, `${page} uses the approved two-word mark`);
    assert.strictEqual(html.split('id="privacy-note"').length - 1, 1, `${page} has one note target`);
  }
});

test("the old three-part mark wording is gone from the public pages", () => {
  for (const page of PAGES) {
    assert.ok(!read(page).includes("see the note at the bottom of this page"), `${page} no longer uses the old wording`);
  }
});

test("the mark is red with a visible keyboard focus ring", () => {
  const css = read("privacy-note.css");
  const base = css.match(/\.privacy-mark \{([^}]*)\}/);
  assert.ok(base, "base .privacy-mark rule present");
  assert.match(base[1], /color:\s*#b3261e;/i, "the mark uses the --error red");
  const focus = css.match(/\.privacy-mark:focus-visible \{([^}]*)\}/);
  assert.ok(focus, "a :focus-visible rule exists for the mark");
  assert.match(focus[1], /outline:\s*3px solid #b3261e;/, "the focus ring is a visible 3px outline");
});
