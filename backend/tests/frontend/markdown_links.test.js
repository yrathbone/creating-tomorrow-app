// N-01 / N-02 fix: the first-party markdown renderer must not create a link that runs script or breaks out of its attribute.
// Only http, https and mailto links and ordinary relative links are kept; anything else is shown as plain text.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
function loadMarkdown() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(FRONTEND, "markdown.js"), "utf8") + "\nthis.render = renderMarkdown;", sandbox);
  return sandbox.render;
}
const hrefs = (html) => [...html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/gi)].map((m) => m[1]);

test("script-capable and unknown schemes never become links (case, spacing and control characters do not help)", () => {
  const render = loadMarkdown();
  for (const url of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "java&#x0A;script:alert(1)", "data:text/html,<b>x</b>", "vbscript:msgbox(1)", "file:///etc/passwd", "//evil.example/x"]) {
    const html = render(`[click](${url})`);
    assert.deepStrictEqual(hrefs(html), [], `${url} produced a link: ${html}`);
    assert.ok(html.includes("click"), "the label is still shown as text");
  }
});

test("a link cannot break out of its href attribute or add attributes", () => {
  const render = loadMarkdown();
  for (const url of [`https://a.example" onmouseover="alert(1)`, `https://a.example' onmouseover='alert(1)`, `https://a.example"><img src=x onerror=alert(1)>`, `https://a.example"onmouseover="alert(1)`]) {
    const html = render(`[x](${url})`);
    assert.ok(!/ onmouseover=|"\s*onmouseover=|<img\b/i.test(html), html);
    for (const h of hrefs(html)) assert.ok(!/["'<>]/.test(h), `unsafe character inside href: ${h}`);
  }
});

test("ordinary links keep working and external ones keep rel=noopener", () => {
  const render = loadMarkdown();
  const html = render("See [Render](https://dashboard.render.com), [mail](mailto:help@example.org), [guide](learn.html), [up](../index.html#top) and [root](/about.html).");
  assert.deepStrictEqual(hrefs(html), ["https://dashboard.render.com", "mailto:help@example.org", "learn.html", "../index.html#top", "/about.html"]);
  assert.ok(/rel="noopener"/.test(html));
});

test("control: the old behaviour would fail these tests (the fix is what makes them pass)", () => {
  // a re-implementation of the old pattern, to show the assertions above can fail
  const old = (t) => t.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  assert.ok(hrefs(old("[click](javascript:alert(1))")).length === 1, "old code produced a javascript: link");
  assert.ok(/ onmouseover=/.test(old(`[x](https://a.example" onmouseover="alert(1))`)), "old code let attributes in");
});
