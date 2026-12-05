// Image weight on the public pages (stabilization review, 5 Dec 2026). The homepage downloaded about 3.8 MB on a phone,
// mostly two 1.1 MB PNG drawings shown at card size. This keeps any image a page uses under a size limit and keeps the
// below-the-fold guide images lazy, so the weight does not creep back. Static checks only. Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (p) => fs.readFileSync(path.join(FRONTEND, p), "utf8");
const PAGES = ["index.html", "tool.html", "learn.html", "article.html"];
const LIMIT_KB = 300;

test("every image these pages use is under the size limit", () => {
  for (const page of PAGES) {
    for (const m of read(page).matchAll(/<img[^>]+src="([^"]+)"/g)) {
      const file = path.join(FRONTEND, m[1]);
      assert.ok(fs.existsSync(file), `${page}: ${m[1]} exists`);
      const kb = fs.statSync(file).size / 1024;
      assert.ok(kb <= LIMIT_KB, `${page}: ${m[1]} is ${Math.round(kb)} KB (limit ${LIMIT_KB} KB)`);
    }
  }
});

test("the homepage guide images, below the tool cards, load lazily; the hero does not", () => {
  const html = read("index.html");
  const guides = [...html.matchAll(/<img src="img\/home\/(guide-[\w-]+\.webp)" alt="" loading="lazy"/g)].map((m) => m[1]);
  assert.strictEqual(guides.length, 4);
  assert.ok(!/<img[^>]+hero-graduate[^>]+loading="lazy"/.test(html), "the first image a visitor sees is not lazy");
});

test("the article heroes are lazy, so the three hidden articles do not download theirs", () => {
  const heroes = [...read("article.html").matchAll(/<figure class="ats-hero"><img [^>]+>/g)].map((m) => m[0]);
  assert.strictEqual(heroes.length, 4);
  for (const h of heroes) assert.match(h, /loading="lazy"/);
});

test("the article that is shown loads its hero right away", () => {
  const html = read("article.html");
  assert.match(html, /richMain\.hidden = false;[\s\S]{0,300}querySelector\("\.ats-hero img"\)[\s\S]{0,80}hero\.loading = "eager"/);
});

test("width and height keep each drawing's shape, so the layout does not move", () => {
  for (const page of PAGES) {
    for (const m of read(page).matchAll(/<img[^>]+src="img\/home\/(career-tool-(?:improve|match)-3d|guide-(?:resume|interview)-photo)\.webp"[^>]*>/g)) {
      const w = +m[0].match(/width="(\d+)"/)[1], h = +m[0].match(/height="(\d+)"/)[1];
      const ratio = m[1].includes("3d") ? 2048 / 768 : 2;
      assert.ok(Math.abs(w / h - ratio) < 0.01, `${page}: ${m[1]} ${w}x${h}`);
    }
  }
});
