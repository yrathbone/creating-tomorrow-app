// General resume completion and focus (#631, N16). A general build that finishes while the member is typing in another field shows its result and
// announces it (the live region), but does not move keyboard focus to the result heading. A member who is still waiting on the build (focus on
// the loading card, the build form, or nowhere) is moved to the result as before. Runs the real generalResumeResult.js, requestStatus.js,
// resumeDownload.js and generalResume.js in a VM with stand-in elements. Synthetic data only; not a browser test.
// Run:  node --test backend/tests/frontend/general_resume_focus_631.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");
const BUILD = "general-resume-build-btn";
const HEADING = "general-resume-heading";
const READY_TEXT = "Your resume is ready to review.";

const IDS = ["general-resume-empty", "general-resume-form", "general-resume-loading", "general-resume-done", "general-resume-card",
  "general-resume-hero-btn-2", "general-resume-start-btn", "general-resume-cancel-btn", "general-resume-build-btn",
  "general-resume-error", "general-resume-download-btn", "general-resume-template", "general-resume-again-btn", "general-download-msg",
  "general-resume-status", "general-resume-heading"];

const RESUME = {
  name: "Synthetic Person", contact: "synthetic@example.invalid", headline: "Synthetic headline", summary: "Synthetic summary.",
  skills: ["Synthetic skill"], experience: [{ title: "Synthetic role", subtitle: "Synthetic Org, Springfield, IL", bullets: ["Synthetic result."] }],
  education: ["Synthetic degree"],
};
const response = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => ({}) });
const READY = () => response(200, { resume_data: RESUME, resume_version_id: 9 });
function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

function makeWorld() {
  const focused = [];
  const els = {};
  for (const id of IDS) {
    const handlers = {};
    els[id] = {
      id, hidden: false, disabled: false, value: "", textContent: "", scrollIntoView() {},
      focus() { focused.push(id); },
      contains(node) { return node === this; },
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      fire(type, event = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(event))); },
    };
  }
  // A field elsewhere on the page, where the member can be typing while the build runs.
  els["other-field"] = { id: "other-field", hidden: false, value: "", textContent: "", focus() { focused.push("other-field"); }, contains(node) { return node === this; }, addEventListener() {} };
  els["general-resume-template"].value = "classic";
  els["general-resume-error"].hidden = true;
  els["general-download-msg"].hidden = true;
  const store = new Map();
  const tabStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const world = {
    els, focused, builds: [], active: null,
    profile: { display_name: "María José Peña-Núñez", contact_line: "Naperville, IL", links: [] },
    nextBuild: READY,
    click: (id) => els[id].fire("click"),
    text: (id) => els[id].textContent,
  };
  const sandbox = {
    document: {
      getElementById: (id) => els[id] || null,
      get activeElement() { return world.active; },
      createElement: () => ({ click() {}, remove() {} }),
      body: { appendChild() {} },
    },
    URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
    alert() {},
    profileBasics: world.profile,
    headerContactText: (basics) => basics.contact_line,
    confirmHeaderDetails: () => true,
    startProcessingState() {}, stopProcessingState() {},
    formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    loadResumeVersions() {},
    authedFetch: async (url) => {
      if (/build-general-resume/.test(url)) {
        world.builds.push(url);
        return world.nextBuild();
      }
      throw new Error("unexpected request in this test: " + url);
    },
    sessionStorage: tabStorage,
    addEventListener: () => {},
  };
  sandbox.window = sandbox;
  sandbox.currentPageOwnerSub = () => "sub-a";
  vm.createContext(sandbox);
  vm.runInContext([read("js", "generalResumeResult.js"), read("js", "requestStatus.js"), read("js", "resumeDownload.js"), read("js", "generalResume.js")].join("\n;\n"), sandbox);
  sandbox.CTRequestStatus.setOwner("42");
  return world;
}

test("N16: a build that finishes while the member is typing elsewhere shows and announces the result, and keeps focus where it is", async () => {
  const w = makeWorld();
  const gate = deferred();
  w.nextBuild = () => gate.promise;
  const building = w.click(BUILD);
  w.active = w.els["other-field"]; // the member moves on and types in another field while the build runs
  const mark = w.focused.length;
  gate.resolve(READY());
  await building;
  assert.strictEqual(w.els["general-resume-done"].hidden, false, "the result is shown");
  assert.strictEqual(w.text("general-resume-status"), READY_TEXT, "the result is announced");
  assert.ok(!w.focused.slice(mark).includes(HEADING), "focus is not moved to the result heading");
  assert.strictEqual(w.focused.slice(mark).length, 0, "no focus is moved at all");
});

test("control: a member still waiting on the build (focus on the loading card) is moved to the result, as before", async () => {
  const w = makeWorld();
  const gate = deferred();
  w.nextBuild = () => gate.promise;
  const building = w.click(BUILD);
  w.active = w.els["general-resume-loading"];
  gate.resolve(READY());
  await building;
  assert.strictEqual(w.els["general-resume-done"].hidden, false);
  assert.ok(w.focused.includes(HEADING), "focus moves to the result heading");
});

test("control: focus that has dropped to the page (no active element) is moved to the result", async () => {
  const w = makeWorld();
  const gate = deferred();
  w.nextBuild = () => gate.promise;
  const building = w.click(BUILD);
  w.active = null;
  gate.resolve(READY());
  await building;
  assert.ok(w.focused.includes(HEADING));
});
