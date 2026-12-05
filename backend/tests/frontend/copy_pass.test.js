// Copy rules for the strings the browser code shows (release-readiness copy pass, 5 Dec 2026). site_copy.test.js checks the
// HTML pages; this checks the JavaScript that writes messages into them. Rules are in docs/COPY-DECISIONS.md.
// Static checks only. Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (p) => fs.readFileSync(path.join(FRONTEND, p), "utf8");
const scripts = () => [
  ...fs.readdirSync(FRONTEND).filter((f) => f.endsWith(".js")),
  ...fs.readdirSync(path.join(FRONTEND, "career", "js")).filter((f) => f.endsWith(".js")).map((f) => "career/js/" + f),
  "career/login.js",
];
// The quoted strings on lines that are not comments.
function strings(src) {
  const out = [];
  for (const line of src.split(/\r?\n/)) {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
    for (const m of line.matchAll(/(["`])((?:\\.|(?!\1)[^\\])*)\1/g)) out.push(m[2]);
  }
  return out;
}

test("resume is written with no accents in every message the scripts show", () => {
  for (const f of scripts()) {
    const bad = strings(read(f)).filter((s) => /résumé/i.test(s));
    assert.deepStrictEqual(bad, [], f);
  }
});

test("sentences the scripts show use curly apostrophes", () => {
  for (const f of scripts()) {
    // A sentence: has a space and ends with a full stop, question mark or exclamation mark.
    const bad = strings(read(f)).filter((s) => / /.test(s) && /[.?!]$/.test(s) && /[A-Za-z]'[a-z]/.test(s));
    assert.deepStrictEqual(bad, [], f);
  }
});

test("a dash between two clauses is an em dash, not a spaced hyphen", () => {
  for (const f of ["spotlight.js"]) {
    const bad = strings(read(f)).filter((s) => /[a-z] - [a-z]/.test(s));
    assert.deepStrictEqual(bad, [], f);
  }
});

test("the sign-in error fallback says sign in, never login", () => {
  assert.ok(!/Login failed/.test(read("career/login.js")));
});

test("lists of three or more use the Oxford comma in the places fixed on 5 Dec 2026", () => {
  const login = read("career/login.html");
  for (const phrase of ["(.docx, .pdf, or .txt)", "no response, interview, rejection, or offer", "does not fetch, scrape, or endorse them", "certifications, skills, and languages"]) {
    assert.ok(login.includes(phrase), phrase);
  }
  assert.ok(read("spotlight.html").includes("(.docx, .pdf, or .txt, 5 MB max)"));
  assert.ok(read("spotlight.html").includes("roles, schools, certifications, and skills"));
  assert.ok(read("accessibility.html").includes("real headings, links, and buttons"));
  assert.ok(read("learn.html").includes("resumes, ATS, LinkedIn, and interviews"));
  assert.ok(read("career/js/skillsVisual.js").includes("to edit, move, or delete a skill"));
  for (const page of ["index", "tool", "elevate", "spotlight", "prepare", "scratch", "career/login"]) {
    assert.ok(!/\.pdf or \.txt/.test(read(page + ".html")), page + ": .pdf or .txt");
  }
});
