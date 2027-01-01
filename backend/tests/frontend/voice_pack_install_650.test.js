// (#650) Speech language-pack install options. installPack asks the browser to install the pack for on-device recognition only:
// processLocally: true is passed with langs, the same pair the availability check already sends. Runs the real
// frontend/career/js/voiceAnswer.js in a bare VM with a MOCKED recognition API. No pack download, no microphone, no audio,
// no network, no provider call. Synthetic data only.
// Run:  node --test backend/tests/frontend/voice_pack_install_650.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..", "..");
const source = fs.readFileSync(path.join(ROOT, "frontend", "career", "js", "voiceAnswer.js"), "utf8");
// Code only: full-line comments are removed so the rule is checked against what runs, not against prose.
const codeOnly = source.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
// Objects made inside the VM have another prototype, so compare them as plain JSON.
const plain = (v) => JSON.parse(JSON.stringify(v));

function load() {
  const sandbox = { setTimeout: () => 1, clearTimeout: () => {} };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return sandbox.VoiceAnswer;
}

// A mocked recognition API. Every options object passed to available() or install() is recorded.
// opts.installResult shapes a resolved install; opts.installError makes install() reject.
function mockSR(opts = {}) {
  const calls = { available: [], install: [] };
  const SR = function () {};
  SR.available = async (o) => { calls.available.push(o); return "downloadable"; };
  SR.install = (o) => {
    calls.install.push(o);
    if (opts.installError) return Promise.reject(new Error(opts.installError));
    return Promise.resolve(opts.installResult === undefined ? true : opts.installResult);
  };
  SR.calls = calls;
  return SR;
}

test("the default English pack install is local-only: langs plus processLocally true, nothing else", async () => {
  const VA = load();
  const SR = mockSR();
  assert.strictEqual(await VA.installPack(SR), true);
  assert.strictEqual(SR.calls.install.length, 1, "exactly one install request");
  assert.deepStrictEqual(plain(SR.calls.install[0]), { langs: ["en-US"], processLocally: true });
});

test("a supplied language install is local-only for that language", async () => {
  const VA = load();
  const SR = mockSR();
  assert.strictEqual(await VA.installPack(SR, "fr-FR"), true);
  assert.deepStrictEqual(plain(SR.calls.install[0]), { langs: ["fr-FR"], processLocally: true });
});

test("the install options match the availability check's options for the same language", async () => {
  const VA = load();
  const SR = mockSR();
  await VA.checkOnDevice(SR, "fr-FR");
  await VA.installPack(SR, "fr-FR");
  assert.strictEqual(SR.calls.available.length, 1);
  assert.strictEqual(SR.calls.install.length, 1);
  assert.deepStrictEqual(plain(SR.calls.install[0]), plain(SR.calls.available[0]));
});

test("processLocally is exactly true, not a truthy stand-in, and no other option is added", async () => {
  const VA = load();
  const SR = mockSR();
  await VA.installPack(SR, "en-US");
  const options = SR.calls.install[0];
  assert.strictEqual(options.processLocally, true);
  assert.deepStrictEqual(Object.keys(options).sort(), ["langs", "processLocally"]);
});

test("a refused install resolves false and still asks only for the local pack", async () => {
  const VA = load();
  const SR = mockSR({ installResult: false });
  assert.strictEqual(await VA.installPack(SR, "en-US"), false);
  assert.deepStrictEqual(plain(SR.calls.install[0]), { langs: ["en-US"], processLocally: true });
});

test("a rejected install (for example a denied or unsupported request) resolves false and never throws", async () => {
  const VA = load();
  const SR = mockSR({ installError: "NotAllowedError" });
  assert.strictEqual(await VA.installPack(SR, "en-US"), false);
  assert.deepStrictEqual(plain(SR.calls.install[0]), { langs: ["en-US"], processLocally: true });
});

test("with no install API the pack install resolves false and makes no request", async () => {
  const VA = load();
  assert.strictEqual(await VA.installPack(null, "en-US"), false);
  assert.strictEqual(await VA.installPack({}, "en-US"), false);
});

test("the install request is made in exactly one place: installPack, which the controller calls only after a click", () => {
  const requests = codeOnly.match(/\.install\s*\(/g) || [];
  assert.strictEqual(requests.length, 1, "one SR.install call in the file");
  assert.match(codeOnly, /function installPack\(SR, lang\)\s*\{[\s\S]*?SR\.install\(\{ langs: \[lang \|\| DEFAULT_LANG\], processLocally: true \}\)/);
});
