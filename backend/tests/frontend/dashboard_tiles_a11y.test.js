// The dashboard tiles open and close a list under their row. A screen reader needs to hear which list a tile
// controls and whether it is open (WCAG 4.1.2). Scrolling to the opened list is instant for people who ask their
// device to reduce motion. Browser checks (synthetic, Chromium) are in the ops repo; these are static guards.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), "utf8");
const loginJs = read("career", "login.js");
const html = read("career", "login.html");

test("each tile names the list it controls and starts collapsed unless its list is open", () => {
  assert.match(loginJs, /card\.setAttribute\("aria-controls", "panel-" \+ panel\);/);
  assert.match(loginJs, /card\.setAttribute\("aria-expanded", activeSnapshotPanel === panel \? "true" : "false"\);/);
});

test("opening or closing a list updates every tile's expanded state", () => {
  const fn = loginJs.slice(loginJs.indexOf("function openSnapshotPanel"), loginJs.indexOf("function openSnapshotPanel") + 900);
  assert.match(fn, /b\.setAttribute\("aria-expanded", open \? "true" : "false"\);/);
});

test("every tile key has a list with the id it points to", () => {
  const keys = [...loginJs.matchAll(/\{ key: "([a-z]+)", number:/g)].map((m) => m[1]);
  assert.ok(keys.length >= 9, "found the tile keys");
  for (const k of keys) assert.match(html, new RegExp(`id="panel-${k}"`), `panel-${k} exists`);
});

test("no dashboard scroll is forced smooth when the device asks to reduce motion", () => {
  for (const [name, src] of [["login.js", loginJs], ["generalResume.js", read("career", "js", "generalResume.js")]]) {
    assert.ok(!/behavior: "smooth"/.test(src), `${name} has no unconditional smooth scroll`);
    assert.match(src, /prefers-reduced-motion: reduce/, `${name} checks the reduced-motion setting`);
  }
});
