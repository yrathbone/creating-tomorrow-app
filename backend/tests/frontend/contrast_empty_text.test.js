// U-03 (part): empty-state text on the dashboard must reach 4.5:1 against white (WCAG 1.4.3). Found by the axe baseline (E1): #cp-name / #cp-contact were 3.79:1.
// The gold brand tokens (eyebrow 4.44:1, footer wordmark 2.22:1) are a founder brand decision and are NOT changed here.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const css = fs.readFileSync(path.join(__dirname, "..", "..", "..", "frontend", "career", "dashboard-v4.css"), "utf8");

function luminance(hex) {
  const c = hex.replace("#", "").match(/../g).map((h) => parseInt(h, 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

test("the contrast helper agrees with axe's published figure for the old colour (3.79:1)", () => {
  assert.ok(Math.abs(ratio("#7a8399", "#ffffff") - 3.79) < 0.02);
});

test("the dashboard empty-state text colour has at least 4.5:1 against white", () => {
  const m = css.match(/\.cp-id-text \.is-empty\s*\{[^}]*color:\s*(#[0-9a-fA-F]{6})/);
  assert.ok(m, "rule found");
  assert.ok(ratio(m[1], "#ffffff") >= 4.5, `${m[1]} is ${ratio(m[1], "#ffffff").toFixed(2)}:1`);
});
