// Regression guard for the phone-width Preferred Resume Layout block on the signed-in profile form (#378).
// Static CSS checks only: the narrow rules must sit inside the max-width: 800px block, and the desktop rules must stay.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const CSS = fs.readFileSync(path.join(__dirname, "..", "..", "..", "frontend", "career", "dashboard-v8.css"), "utf8");

// Returns the text of every top-level @media block whose query matches `query`, by brace matching.
function mediaBlocks(css, query) {
  const out = [];
  const head = "@media " + query + " {";
  let i = css.indexOf(head);
  while (i !== -1) {
    let depth = 0, j = i + head.length - 1;
    for (; j < css.length; j++) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") { depth--; if (depth === 0) break; }
    }
    out.push(css.slice(i + head.length, j));
    i = css.indexOf(head, j);
  }
  return out;
}

const narrow = mediaBlocks(CSS, "(max-width: 800px)").join("\n");
const SEL = "body.chrome-v6.dashboard-v4 #profile-basics-form";

test("at phone widths the preferred layout column has no negative offset, so it cannot run past the panel edge", () => {
  assert.ok(narrow.includes(SEL + " .mc-identity-layout { margin-left: 0"), "narrow block must reset .mc-identity-layout margin-left to 0");
  // The desktop offset is still there for wide screens (desktop is preserved).
  assert.match(CSS, /#profile-basics-form \.mc-identity-layout \{ grid-column: 3;[^}]*margin-left: -4\.7rem; \}/);
});

test("at phone widths the preferred layout select fills its column instead of the fixed 250px desktop width", () => {
  assert.ok(narrow.includes(SEL + " #profile-resume-layout { width: 100%; max-width: 100%; min-width: 0; }"), "narrow block must set the select to width 100%");
  // The fixed desktop width is unchanged outside the phone block.
  assert.match(CSS, /#profile-basics-form #profile-resume-layout \{ width: 250px;/);
});

test("the phone-width fix does not change the links column or the action row that already sit in the narrow block", () => {
  assert.ok(narrow.includes(SEL + " .mc-identity-links { margin-left: 0; }"));
  assert.ok(narrow.includes(SEL + " .mc-identity-actions { grid-column: 1; }"));
});
