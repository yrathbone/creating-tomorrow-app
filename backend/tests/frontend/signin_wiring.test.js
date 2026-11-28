// The page script binds to rows by id at load time. If one of those ids is missing from the page, the script throws
// and the sign-in controls that load after it never get their handlers. Keep every bound id on the page.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), "utf8");
const html = read("career", "login.html");
const loginJs = read("career", "login.js");

test("every tile row login.js binds to exists on the page", () => {
  const loop = loginJs.match(/for \(const rowId of \[([^\]]+)\]\)/);
  assert.ok(loop, "the tile row loop is there");
  const ids = loop[1].match(/"([^"]+)"/g).map((s) => s.slice(1, -1));
  assert.ok(ids.length >= 2);
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), `${id} is on the page`);
});
