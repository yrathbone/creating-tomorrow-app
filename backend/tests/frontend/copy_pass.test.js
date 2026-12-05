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
// Every quoted string (double, single or backtick, including backtick strings over several lines), with comments removed.
function strings(src) {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\"'`])\/\/.*$/gm, "$1");
  return [...code.matchAll(/(["'`])((?:\\.|(?!\1)[^\\])*?)\1/g)].map((m) => m[2]).filter((s) => s.includes(" ") || s.includes("\n"));
}

// Strings put on screen directly: text, labels and placeholders, including one-word strings that strings() skips.
// Request URLs such as fetch("/api/x") are not display text, so they stay outside these checks.
function displayStrings(src) {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\"'`])\/\/.*$/gm, "$1");
  const q = "([\"'`])((?:\\\\.|(?!\\1)[^\\\\])*?)\\1";
  const prop = new RegExp(String.raw`\.(?:textContent|innerText|innerHTML|placeholder|title)\s*\+?=\s*` + q, "g");
  const attr = new RegExp(String.raw`setAttribute\(\s*["'](?:aria-label|title|placeholder)["']\s*,\s*` + q, "g");
  return [...code.matchAll(prop), ...code.matchAll(attr)].map((m) => m[2]);
}

test("the display reader keeps one-word screen text and leaves request URLs out", () => {
  const src = "el.textContent = 'résumé';\nb.innerText = \"Don't\";\nfetch('/api/x');\nb.setAttribute('aria-label', '/api/y');\nconst u = '/api/z';";
  assert.deepStrictEqual(displayStrings(src), ["résumé", "Don't", "/api/y"]);
});

test("one-word screen text follows the same rules as sentences", () => {
  for (const f of scripts()) {
    const bad = displayStrings(read(f)).filter((s) => /résumé/i.test(s) || /[A-Za-z]'[a-z]/.test(s) || /\/api\//.test(s));
    assert.deepStrictEqual(bad, [], f);
  }
});

test("the string reader sees single quotes, backticks over two lines, and skips comments", () => {
  const got = strings("// a 'commented résumé' here\nconst a = 'one two';\nconst b = `three\nfour five`;\n/* 'gone too' */");
  assert.deepStrictEqual(got, ["one two", "three\nfour five"]);
});

test("resume is written with no accents in every message the scripts show", () => {
  for (const f of scripts()) {
    const bad = strings(read(f)).filter((s) => /résumé/i.test(s));
    assert.deepStrictEqual(bad, [], f);
  }
});

test("text the scripts show uses curly apostrophes, in sentences and fragments alike", () => {
  for (const f of scripts()) {
    const bad = strings(read(f)).filter((s) => / /.test(s) && /[A-Za-z]'[a-z]/.test(s));
    assert.deepStrictEqual(bad, [], f);
  }
});

test("no API path is shown in text the scripts show", () => {
  for (const f of scripts()) {
    const bad = strings(read(f)).filter((s) => / /.test(s) && /\/api\//.test(s));
    assert.deepStrictEqual(bad, [], f);
  }
});

test("the skills board tip does not rely on hover alone", () => {
  const tip = strings(read("career/js/skillsVisual.js")).find((s) => s.startsWith("Hover over a skill"));
  assert.ok(tip && /keyboard or touch screen/.test(tip) && /switch to List/.test(tip), tip);
});

test("the application tracker hint does not list statuses that can drift", () => {
  assert.ok(read("career/login.html").includes("Update each application’s status as you hear back."));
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
  for (const phrase of ["(.docx, .pdf, or .txt)", "does not fetch, scrape, or endorse them", "certifications, skills, and languages"]) {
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
