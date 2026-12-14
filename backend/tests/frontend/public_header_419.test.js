// Assignment #419 (from the #416 public-site QA): plain member-facing AI errors, Spotlight heading contrast, a skip link on every
// audited public page, Spotlight's signed-out back link, and the Videos privacy link wording. Synthetic inputs only.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (name) => fs.readFileSync(path.join(FRONTEND, name), "utf8");

// The 16 public pages audited in #416 (Beginning is scratch.html; the 404 page is not-found.html).
const AUDITED_PAGES = [
  "index.html", "tool.html", "elevate.html", "scratch.html", "improve.html", "prepare.html", "spotlight.html", "learn.html",
  "videos.html", "article.html", "about.html", "contact.html", "privacy.html", "terms.html", "accessibility.html", "not-found.html",
];

// ---- 1. Provider, configuration and server failures never show raw text (Elevate and Prepare) ----
const errors = require(path.join(FRONTEND, "member-errors.js"));
const GENERIC = "We couldn’t finish this step just now. Please try again in a few minutes.";

test("the server's internal configuration text from a 400 or 502 becomes the plain sentence", () => {
  // Exact text the live backend returns when no key is set (backend/elevate.py, backend/prepare.py), and the 502 fallback that carries it.
  assert.strictEqual(errors.messageFor(400, "ANTHROPIC_API_KEY is not set on the server."), GENERIC);
  assert.strictEqual(errors.messageFor(502, "ANTHROPIC_API_KEY is not set on the server."), GENERIC);
});

test("every 5xx answer except the AI service's own 503 sentences is replaced, whatever its text", () => {
  assert.strictEqual(errors.messageFor(500, "Traceback (most recent call last): ValueError"), GENERIC);
  assert.strictEqual(errors.messageFor(502, "Connection reset by peer"), GENERIC);
  assert.strictEqual(errors.messageFor(502, "Could not reach the service"), GENERIC);
});

test("internal words in a 4xx detail are also replaced", () => {
  assert.strictEqual(errors.messageFor(400, "Exception in parser: None"), GENERIC);
  assert.strictEqual(errors.messageFor(400, "Request to /api/prepare failed"), GENERIC);
  assert.strictEqual(errors.messageFor(400, "Upstream returned HTTP 401"), GENERIC);
});

test("the AI service's own busy and unavailable sentences (503) still show", () => {
  const busy = "Our AI helper is busy right now. Please wait a minute and try again. Your work is still here.";
  assert.strictEqual(errors.messageFor(503, busy), busy);
});

test("actionable input errors are preserved exactly", () => {
  const unsupported = "That file type isn’t supported yet. Please upload PNG, JPG, or WEBP screenshots.";
  assert.strictEqual(errors.messageFor(400, "Unsupported file type: .exe (expected .docx, .pdf, or .txt)"), "Unsupported file type: .exe (expected .docx, .pdf, or .txt)");
  assert.strictEqual(errors.messageFor(400, unsupported), unsupported);
  assert.strictEqual(errors.messageFor(413, "File too large (5 MB max)."), "File too large (5 MB max).");
  assert.strictEqual(errors.messageFor(400, "Please paste the job description."), "Please paste the job description.");
  // #422: the rate-limit sentence is the one the server writes (abuse_guard.py), and only that one is shown.
  const rate = "You’ve used the free tools a lot in a short time. Please wait a few minutes and try again.";
  assert.strictEqual(errors.messageFor(429, rate), rate);
  assert.strictEqual(errors.messageFor(429, "Too many requests. Please wait a few minutes and try again."), GENERIC);
});

test("empty, missing and structured (list) details fall back to the plain sentence, not 'Request failed (400)'", () => {
  assert.strictEqual(errors.messageFor(400, undefined), GENERIC);
  assert.strictEqual(errors.messageFor(400, ""), GENERIC);
  assert.strictEqual(errors.messageFor(400, null), GENERIC);
  assert.strictEqual(errors.messageFor(400, [{ msg: "Field required" }]), GENERIC);
});

test("elevate.js and prepare.js route every error through the helper, with no raw detail left", () => {
  for (const file of ["elevate.js", "prepare.js"]) {
    const src = read(file);
    assert.ok(!/err\.detail\s*\|\|/.test(src), `${file} still shows the raw server detail`);
    assert.ok(!/Request failed \(\$\{res\.status\}\)/.test(src), `${file} still shows 'Request failed'`);
    assert.ok(/CTMemberError\.memberError\(res\.status, err\.detail\)/.test(src), `${file} does not use the helper`); // #422: routed through memberError
  }
  assert.strictEqual((read("elevate.js").match(/CTMemberError\.memberError/g) || []).length, 4, "all four Elevate calls use the helper");
  for (const file of ["elevate.html", "prepare.html"]) {
    const html = read(file);
    assert.ok(html.indexOf('src="member-errors.js"') > 0 && html.indexOf('src="member-errors.js"') < html.indexOf(file === "elevate.html" ? 'src="elevate.js"' : 'src="prepare.js"'), `${file} loads the helper before its script`);
  }
});

// ---- 2. Skip link and focus target on every audited public page ----
test("every audited public page has a skip link first in the body that targets a single focusable #main", () => {
  for (const page of AUDITED_PAGES) {
    const html = read(page);
    const bodyStart = html.indexOf("<body");
    const bodyTag = html.slice(bodyStart, html.indexOf(">", bodyStart) + 1);
    const afterBody = html.slice(html.indexOf(">", bodyStart) + 1);
    assert.ok(/^\s*<a class="skip-link" href="#main">Skip to main content<\/a>/.test(afterBody), `${page}: skip link is not the first child of ${bodyTag}`);
    assert.strictEqual((html.match(/id="main"/g) || []).length, 1, `${page}: exactly one id="main" target`);
    assert.ok(/<(main|div) id="main" tabindex="-1"/.test(html), `${page}: the target is not a focusable main element`);
  }
});

test("the skip link is styled in the shared stylesheet, hidden until focus, and every audited page loads that stylesheet", () => {
  const css = read("chrome-v6.css");
  assert.ok(/\.skip-link\s*\{[^}]*position:\s*absolute;[^}]*top:\s*-100px/.test(css), "skip link is off screen by default");
  assert.ok(/\.skip-link:focus[^{]*\{[^}]*top:\s*12px/.test(css), "skip link comes on screen at focus");
  for (const page of AUDITED_PAGES) {
    assert.ok(/href="\/?chrome-v6\.css"/.test(read(page)), `${page} loads chrome-v6.css`);
  }
});

test("article.html wraps its five article mains so the skip target exists whichever article is shown", () => {
  const html = read("article.html");
  assert.strictEqual((html.match(/<main /g) || []).length, 5);
  const wrapOpen = html.indexOf('<div id="main" tabindex="-1">');
  assert.ok(wrapOpen > 0 && wrapOpen < html.indexOf('<main id="generic-article-main">'), "wrapper opens before the first article");
  assert.ok(html.lastIndexOf("</main>") < html.lastIndexOf("</div>"), "wrapper closes after the last article");
});

// ---- 3. Spotlight heading contrast ----
test("the Spotlight heading gold is scoped to the white page and uses the public pages' own text gold, which passes for this large heading", () => {
  const css = read("chrome-v6.css");
  assert.ok(/body\.chrome-v6:not\(\.dashboard-v4\)\.spotlight-page \.page-header h1 \.gold-text \{ color: var\(--gold-text\); \}/.test(css), "Spotlight heading gold rule present and scoped");
  const token = read("pages-v4.css").match(/--gold-text:\s*(#[0-9a-fA-F]{6});/);
  assert.ok(token, "the public pages define --gold-text");
  const lum = (hex) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = 1.05 / (lum(token[1]) + 0.05);
  // The h1 is 36px or more (large text): WCAG 1.4.3 needs 3:1.
  assert.ok(ratio >= 3, `contrast of ${token[1]} on white is ${ratio.toFixed(2)}`);
  assert.ok(ratio < 4.5, "documented: this gold is not enough for normal text, so it stays on the heading only");
  assert.ok(!/\.gold-text\s*\{[^}]*#a66b00/.test(read("style.css")), "the shared gold-text class keeps its navy-page gold");
});

// ---- 4. Spotlight back link: signed-out text describes the sign-in destination; signed-in wording is preserved ----
test("Spotlight's back link says sign-in by default and the dashboard wording only when auth-nav sees a session hint", () => {
  const html = read("spotlight.html");
  const link = html.match(/<p class="back-link"><a href="([^"]+)">(.*?)<\/a><\/p>/);
  assert.ok(link, "back link present");
  assert.strictEqual(link[1], "career/login.html", "destination is unchanged");
  assert.ok(link[2].includes('class="back-link-out">&larr; Sign in to My Career Dashboard<'), "signed-out text names the sign-in destination");
  assert.ok(link[2].includes('class="back-link-in">&larr; Back to My Career Dashboard<'), "signed-in text keeps the dashboard wording");
  assert.ok(!/Back to My Career Dashboard<\/a>/.test(html), "no sign-in-state label is visible to a signed-out visitor by default");
  const authNav = read("auth-nav.js");
  assert.ok(/\.back-link-out \{ display: none; \} body\.chrome-v6:not\(\.dashboard-v4\) \.back-link-in \{ display: inline; \}/.test(authNav), "auth-nav switches to the dashboard wording with the session hint, using the same selector the default rule uses");
  assert.ok(/body\.chrome-v6:not\(\.dashboard-v4\) \.back-link-in \{ display: none; \}/.test(read("chrome-v6.css")), "the dashboard wording is hidden by default");
});

// ---- 5. Videos privacy access matches the other public pages ----
test("the Videos privacy link uses the same wording and note target as the other pages that show it", () => {
  const videos = read("videos.html");
  const link = videos.match(/<a class="privacy-mark privacy-under-hero" href="#privacy-note">([^<]*)<\/a>/);
  assert.ok(link, "Videos privacy link present");
  assert.strictEqual(link[1], "* Privacy: see the note at the bottom of this page");
  const about = read("about.html").match(/<a class="privacy-mark" href="#privacy-note">([^<]*)<\/a>/);
  assert.strictEqual(about[1], link[1], "same wording as About");
  assert.ok(/id="privacy-note"/.test(videos), "the note target exists on Videos");
});
