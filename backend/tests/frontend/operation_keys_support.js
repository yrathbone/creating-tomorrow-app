// Loads the operation-key helper (frontend/career/js/operationKeys.js) into a VM sandbox, the way login.html loads it before
// resumeLayout.js (#580). A browser has crypto; a bare VM sandbox does not, so the sandbox gets Node's WebCrypto. Not a test file.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const nodeCrypto = require("node:crypto");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "..", "..", "frontend", "career", "js", "operationKeys.js"), "utf8");

function load(sandbox) {
  if (!sandbox.crypto) sandbox.crypto = nodeCrypto.webcrypto;
  vm.runInContext(SOURCE, sandbox);
  return sandbox;
}

module.exports = { load, SOURCE };
