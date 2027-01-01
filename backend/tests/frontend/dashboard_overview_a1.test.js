// Issue 605 (A1): the dashboard skip link, the overview navigation and the layout hooks. Source checks plus a run of the
// overview script against a small fake DOM. Synthetic and offline: no network, no member data.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), "utf8");
const html = read("career", "login.html");
const css = read("career", "dashboard-v8.css");
const skipCss = read("career", "skip-link.css");
const overviewJs = read("career", "js", "dashboardOverview.js");

const ID_ATTR = /\sid="([^"]+)"/g;
const countId = (source, id) => [...source.matchAll(ID_ATTR)].filter((m) => m[1] === id).length;
const overviewBlock = () => html.slice(html.indexOf('<nav class="dash-overview"'), html.indexOf('<section class="card" id="career-profile-editor"'));

test("the skip link is the first element in the body and moves focus to main", () => {
  assert.match(html, /<body class="[^"]*">\s*<a class="skip-link" href="#main-content">Skip to main content<\/a>/);
  assert.strictEqual(countId(html, "main-content"), 1, "one main target");
  assert.match(html, /<main id="main-content" tabindex="-1">/);
});

test("every overview link points at exactly one section, and the overview names each dashboard area", () => {
  const nav = overviewBlock();
  const targets = [...nav.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  assert.ok(targets.length >= 4, "the overview lists the dashboard areas");
  for (const t of targets) assert.strictEqual(countId(html, t), 1, "one target for #" + t);
  for (const label of ["Career Profile", "Career Tools", "My Opportunities", "My Job Search", "Your Data", "Learn"]) {
    assert.ok(nav.includes(label), "overview names " + label);
  }
  assert.match(nav, /aria-labelledby="dashboard-overview-heading"/);
  assert.strictEqual(countId(html, "dashboard-overview-heading"), 1);
});

test("the My Opportunities link starts hidden with its card, so the feature gate is unchanged", () => {
  assert.match(html, /<li id="dashboard-overview-opportunities" hidden>/);
  assert.match(html, /<div class="card span-2 opportunities-card" id="opportunities-card" tabindex="-1" hidden>/);
});

test("the overview script shows the My Opportunities link only while its card is shown", () => {
  const els = {
    "opportunities-card": { hidden: true },
    "dashboard-overview-opportunities": { hidden: false },
  };
  let onMutation = null;
  const sandbox = {
    document: { getElementById: (id) => els[id] || null },
    MutationObserver: function (cb) { onMutation = cb; this.observe = () => {}; },
  };
  vm.runInNewContext(overviewJs, sandbox);
  assert.strictEqual(els["dashboard-overview-opportunities"].hidden, true, "hidden while the card is hidden");
  els["opportunities-card"].hidden = false;
  onMutation();
  assert.strictEqual(els["dashboard-overview-opportunities"].hidden, false, "shown with the card");
  els["opportunities-card"].hidden = true;
  onMutation();
  assert.strictEqual(els["dashboard-overview-opportunities"].hidden, true, "hidden again when the card is switched off");
});

test("the overview script does nothing and throws nothing when its elements are missing", () => {
  const sandbox = { document: { getElementById: () => null } };
  assert.doesNotThrow(() => vm.runInNewContext(overviewJs, sandbox));
});

test("the overview shows no counts, percentages or invented progress", () => {
  const text = overviewBlock().replace(/<[^>]+>/g, " ");
  assert.ok(text.length > 100, "found the overview text");
  assert.ok(!/\d/.test(text), "no digits in the overview");
  assert.ok(!/%/.test(text), "no percentages");
});

test("the skip link is styled on every login.html state and uses the shared tokens", () => {
  assert.match(html, /<link rel="stylesheet" href="skip-link.css" \/>/);
  assert.match(skipCss, /body\.chrome-v6 \.skip-link \{/);
  assert.match(skipCss, /body\.chrome-v6 \.skip-link:focus \{/);
  assert.match(skipCss, /background: var\(--c6-blue\);/);
  assert.match(skipCss, /outline: 3px solid var\(--c6-gold\);/);
  assert.ok(!/font-family/.test(skipCss), "no font-family override");
});

test("the overview styles are scoped to the dashboard, use tokens only, keep 44px targets and reflow at two breakpoints", () => {
  const block = css.slice(css.indexOf("A1 (issue 605): dashboard overview"));
  assert.ok(block.length > 500, "found the block");
  assert.ok(!/#[0-9a-fA-F]{3,6}\b/.test(block), "no hex colours");
  for (const line of block.split(/\r?\n/).filter((l) => /\{/.test(l) && !l.startsWith("@media") && !l.startsWith("/*"))) {
    assert.ok(line.trim().startsWith("body.chrome-v6.dashboard-v4"), line);
  }
  assert.match(block, /\.dash-overview-link \{[\s\S]*?min-height: 44px;/);
  assert.match(block, /@media \(min-width: 40rem\)/);
  assert.match(block, /@media \(min-width: 64rem\)/);
  assert.match(block, /:focus-visible \{ outline: 3px solid var\(--v4-blue\)/);
});

test("the existing dashboard ids that handlers and tests rely on are still present exactly once", () => {
  const keep = [
    "step-profile", "dashboard-top", "upload-resume-btn", "career-profile-status", "profile-basics-form",
    "snapshot-panels", "tools-card", "job-target-add-btn", "general-resume-card", "opportunities-card",
    "activity-panels", "panel-history", "panel-resumes", "panel-applications", "your-data-card",
    "career-prefs-card", "my-user-id-card", "nav-signout", "delete-account-panel",
  ];
  for (const id of keep) assert.strictEqual(countId(html, id), 1, "id " + id);
});
