// (#720) The general resume shows what the truth checks changed or held, with the same renderer the job-targeted resume uses, and the text is
// cleared with the result it belongs to. Runs the real generalResume.js and its result scripts, plus the real showTruthNotice from
// jobMatch.js, in a bare VM with stand-in elements. Synthetic data only. It is NOT a browser test and does not prove layout.
// Run:  node --test backend/tests/frontend/general_truth_notice_720.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");
const HTML = read("login.html");
const PARTS = ["message", "held-message", "restored-message", "held", "provenance-message", "provenance"];
const ITEM = { text: "Operations Director — Example Archive", change: "left out", why: "this job is not in your saved profile" };
const NOTICE = { count: 0, message: "", held: [], held_message: "", restored_message: "",
  provenance: { count: 1, message: "Synthetic summary of what changed.", items: [ITEM] } };

// The source of one top-level function: from its declaration to the first closing brace at column 0.
function topLevelFunction(source, name) {
  const start = source.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " is defined");
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

function element(id) {
  const handlers = {};
  const node = {
    id, hidden: false, disabled: false, value: "", children: [], scrollIntoView() {}, focus() {},
    addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    fire(type) { return Promise.all((handlers[type] || []).map((fn) => fn({}))); },
    appendChild(child) { node.children.push(child); },
  };
  let text = "";
  Object.defineProperty(node, "textContent", { get: () => text, set: (value) => { text = String(value); node.children = []; } });
  return node;
}

function page(answer) {
  const ids = ["general-resume-empty", "general-resume-form", "general-resume-loading", "general-resume-done", "general-resume-card",
    "general-resume-hero-btn-2", "general-resume-start-btn", "general-resume-cancel-btn", "general-resume-build-btn", "general-resume-error",
    "general-resume-download-btn", "general-resume-template", "general-resume-again-btn", "general-download-msg", "general-resume-status",
    "general-resume-heading", "general-truth-notice", ...PARTS.map((p) => "general-truth-" + p)];
  const els = Object.fromEntries(ids.map((id) => [id, element(id)]));
  els["general-truth-notice"].hidden = true;
  const data = new Map();
  const listeners = {};
  const sandbox = {
    document: { getElementById: (id) => els[id] || null, createElement: () => element(""), body: { appendChild() {} } },
    sessionStorage: { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) },
    profileBasics: { display_name: "Synthetic Person", contact_line: "synthetic@example.invalid", links: [] },
    headerContactText: (basics) => basics.contact_line,
    confirmHeaderDetails: () => true,
    startProcessingState() {}, stopProcessingState() {}, loadResumeVersions() {}, alert() {},
    formatErrorDetail: (detail, fallback) => fallback,
    authedFetch: async () => ({ ok: true, status: 200, json: async () => answer }),
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
  };
  sandbox.window = sandbox;
  sandbox.currentPageOwnerSub = () => "sub-a";
  vm.createContext(sandbox);
  vm.runInContext([read("js", "generalResumeResult.js"), read("js", "requestStatus.js"), read("js", "resumeDownload.js"),
    topLevelFunction(read("js", "jobMatch.js"), "showTruthNotice"), read("js", "generalResume.js")].join("\n;\n"), sandbox);
  sandbox.CTRequestStatus.setOwner("42");
  const build = () => els["general-resume-build-btn"].fire("click");
  return { els, build, lock: () => (listeners["ct:page-locked"] || []).forEach((fn) => fn({})) };
}

const ready = (notice) => ({ resume_data: { name: "Synthetic Person", contact: "c", headline: "", summary: "", skills: [], experience: [], education: [] }, resume_version_id: 9,
  ...(notice ? { truth_notice: notice } : {}) });

test("the general result has one hidden notice block with the parts the renderer fills", () => {
  const done = HTML.indexOf('id="general-resume-done"');
  const block = HTML.indexOf('id="general-truth-notice"');
  assert.ok(done > 0 && block > done && block < HTML.indexOf('id="general-resume-download-btn"'), "inside the ready result, above the download");
  assert.match(HTML, /<div id="general-truth-notice" class="hint" role="status" hidden>/);
  for (const id of ["notice", ...PARTS]) assert.strictEqual(HTML.split(`id="general-truth-${id}"`).length - 1, 1, id);
});

test("a ready general resume shows what was changed, and Build again clears it", async () => {
  const p = page(ready(NOTICE));
  await p.build();
  assert.strictEqual(p.els["general-resume-done"].hidden, false);
  assert.strictEqual(p.els["general-truth-notice"].hidden, false);
  assert.strictEqual(p.els["general-truth-provenance-message"].textContent, NOTICE.provenance.message);
  assert.deepStrictEqual(p.els["general-truth-provenance"].children.map((li) => li.textContent),
    [`“${ITEM.text}”: ${ITEM.change} (${ITEM.why})`]);
  await p.els["general-resume-again-btn"].fire("click");
  assert.strictEqual(p.els["general-truth-notice"].hidden, true);
  assert.strictEqual(p.els["general-truth-provenance"].children.length, 0);
});

test("a lock removes the notice with the result", async () => {
  const p = page(ready(NOTICE));
  await p.build();
  assert.strictEqual(p.els["general-truth-notice"].hidden, false, "shown before the lock");
  p.lock();
  assert.strictEqual(p.els["general-truth-notice"].hidden, true);
  assert.strictEqual(p.els["general-truth-provenance-message"].textContent, "");
  assert.strictEqual(p.els["general-truth-provenance"].children.length, 0);
});

test("a general resume with nothing to report shows no notice", async () => {
  const p = page(ready(null));
  await p.build();
  assert.strictEqual(p.els["general-resume-done"].hidden, false);
  assert.strictEqual(p.els["general-truth-notice"].hidden, true);
});
