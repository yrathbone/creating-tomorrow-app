// The dashboard moves: Continue opens the saved comparison right under the band (the way Showcase opens under its button),
// and Edit Profile and the Career Foundation "Complete" label use the site's green. Static checks and a VM check.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), "utf8");
const nextStepJs = read("career", "js", "nextStep.js");
const html = read("career", "login.html");
const css = read("career", "dashboard-v8.css");

test("Continue reveals the saved comparison's card, presses its button, and brings the card into view", () => {
  const clicked = [];
  const scrolled = [];
  const card = { hidden: true, scrollIntoView: () => scrolled.push("card") };
  const button = {
    hidden: false,
    dataset: {},
    classList: { contains: () => false },
    click: () => clicked.push("button"),
    closest: (selector) => (selector === ".job-card" ? card : null),
  };
  const sandbox = {
    document: { querySelector: (s) => (s === "#job-resume-last-btn" ? button : null), getElementById: () => null },
    window: { location: {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(nextStepJs, sandbox);
  sandbox.runNextStep({ targets: ["#job-resume-last-btn"] });
  assert.strictEqual(card.hidden, false, "the card is shown before the click");
  assert.deepStrictEqual(clicked, ["button"], "then the saved comparison's own button is pressed");
  assert.deepStrictEqual(scrolled, ["card"], "and the card is brought into view");
});

test("the Discover card is under the job-search band, not in Your tools, so Continue can open it there", () => {
  const band = html.indexOf('id="next-step"');
  const card = html.indexOf('id="job-card"');
  const panels = html.indexOf('id="activity-panels"');
  assert.ok(band > 0 && band < card && card < panels, "the card sits between the band and the panels");
  assert.match(css, /body\.chrome-v6\.dashboard-v4 \.activity-card > \.job-card\[hidden\] \{ display: none; \}/);
});

test("Edit Your Profile is blue with white text, and the Career Foundation label turns green once complete", () => {
  assert.match(html, /id="edit-profile-btn" class="btn-primary cp-edit"/);
  assert.match(css, /--v4-green: #1f7a3f;/);
  assert.match(css, /body\.chrome-v6\.dashboard-v4 #edit-profile-btn \{ background: var\(--c6-blue\); border-color: var\(--c6-blue\); color: var\(--v4-on-blue\);/);
  assert.match(css, /body\.chrome-v6\.dashboard-v4 \.cp-edit \{ grid-column: 1; grid-row: 1; justify-self: start; \}/);
  assert.match(css, /width: 206px; box-sizing: border-box; white-space: nowrap;/);
  assert.match(css, /body\.chrome-v6\.dashboard-v4 \.mc-progress\.complete \.mc-progress-sub \{ color: var\(--v4-green\); \}/);
  const added = css.slice(css.indexOf("Edit Profile is green"));
  assert.ok(!/#[0-9a-fA-F]{3,6}\b/.test(added), "the new rules use tokens, not hex");
});
