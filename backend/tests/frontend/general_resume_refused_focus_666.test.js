// General resume build: a refused, uncertain or unsent answer must not take keyboard focus from a member who is editing another field (#666, N16).
// The same waiting rule as the ready path (#631) decides it: focus returns to Build only while the member is still waiting on the build (focus on the
// loading card, the build form or Build itself, or dropped to the page). The message is always shown. Runs the real generalResumeResult.js,
// requestStatus.js, resumeDownload.js and generalResume.js in a VM with stand-in elements. Synthetic data only; not a browser test.
// Run:  node --test backend/tests/frontend/general_resume_refused_focus_666.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");
const BUILD = "general-resume-build-btn";
const LOADING = "general-resume-loading";
const ERROR = "general-resume-error";
const FORM = "general-resume-form";
const OTHER = "other-field";
const UNCERTAIN_COPY = "We couldn\u2019t confirm whether your changes were saved.";

const IDS = ["general-resume-empty", "general-resume-form", "general-resume-loading", "general-resume-done", "general-resume-card",
  "general-resume-hero-btn-2", "general-resume-start-btn", "general-resume-cancel-btn", "general-resume-build-btn",
  "general-resume-error", "general-resume-download-btn", "general-resume-template", "general-resume-again-btn", "general-download-msg",
  "general-resume-status", "general-resume-heading"];

const response = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => ({}) });
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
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
  els[OTHER] = { id: OTHER, hidden: false, value: "Synthetic words typed by the member", textContent: "", focus() { focused.push(OTHER); }, contains(node) { return node === this; }, addEventListener() {} };
  // The build form holds its own controls and its error line, as in login.html. The other field is not inside it.
  els[FORM].contains = (node) => [FORM, BUILD, "general-resume-cancel-btn", ERROR].some((id) => node === els[id]);
  els["general-resume-template"].value = "classic";
  els[ERROR].hidden = true;
  els["general-download-msg"].hidden = true;
  const store = new Map();
  const tabStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const world = {
    els, focused, builds: [], active: null,
    profile: { display_name: "Synthetic Person", contact_line: "Springfield, IL", links: [] },
    nextBuild: () => response(200, { resume_data: {}, resume_version_id: 1 }),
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

// Starts one build, lets the member move to `where` while it runs, then settles it with `answer` (a response, or a rejection).
async function buildWhileMemberIs(where, answer) {
  const w = makeWorld();
  const gate = deferred();
  w.nextBuild = () => gate.promise;
  const building = w.click(BUILD);
  w.active = where === "page" ? null : w.els[where];
  const mark = w.focused.length;
  if (answer.kind === "reject") gate.reject(answer.error);
  else gate.resolve(answer.response);
  await building;
  return { w, focusedSince: w.focused.slice(mark) };
}

const refusal = { kind: "answer", response: response(403, { detail: "Synthetic refusal for this test." }) };
const lostReply = { kind: "reject", error: new Error("Synthetic lost reply") };
const notSent = { kind: "reject", error: Object.assign(new Error("Synthetic message: nothing was sent."), { notSent: true }) };

test("N16: a refused build while the member types in another field shows the message and takes no focus", async () => {
  const { w, focusedSince } = await buildWhileMemberIs(OTHER, refusal);
  assert.strictEqual(w.els[ERROR].hidden, false, "the refusal is shown");
  assert.strictEqual(w.text(ERROR), "Synthetic refusal for this test.", "the server's own detail is the message");
  assert.strictEqual(w.els[FORM].hidden, false, "the build form is shown again, so the member can try again");
  assert.deepStrictEqual(focusedSince, [], "no focus is moved, least of all to Build");
  assert.strictEqual(w.active, w.els[OTHER], "the member is still in the other field");
  assert.strictEqual(w.els[OTHER].value, "Synthetic words typed by the member", "the other field keeps its text");
});

test("N16: an uncertain build (reply lost) while the member types in another field shows the uncertainty copy and takes no focus", async () => {
  const { w, focusedSince } = await buildWhileMemberIs(OTHER, lostReply);
  assert.strictEqual(w.els[ERROR].hidden, false, "the uncertainty is shown");
  assert.strictEqual(w.text(ERROR), UNCERTAIN_COPY, "the approved uncertainty copy, never a success or a plain failure");
  assert.deepStrictEqual(focusedSince, [], "no focus is moved");
  assert.strictEqual(w.active, w.els[OTHER], "the member is still in the other field");
});

test("N16: a request that never left the page, while the member types in another field, shows the app's message and takes no focus", async () => {
  const { w, focusedSince } = await buildWhileMemberIs(OTHER, notSent);
  assert.strictEqual(w.text(ERROR), "Synthetic message: nothing was sent.", "the app's own message is shown");
  assert.deepStrictEqual(focusedSince, [], "no focus is moved");
});

test("control: a refused build while the member is still waiting on the loading card returns focus to Build", async () => {
  const { w, focusedSince } = await buildWhileMemberIs(LOADING, refusal);
  assert.strictEqual(w.text(ERROR), "Synthetic refusal for this test.");
  assert.deepStrictEqual(focusedSince, [BUILD], "the member was waiting, so focus goes back to Build");
});

test("control: an uncertain build after focus dropped to the page returns focus to Build", async () => {
  const { w, focusedSince } = await buildWhileMemberIs("page", lostReply);
  assert.strictEqual(w.text(ERROR), UNCERTAIN_COPY);
  assert.deepStrictEqual(focusedSince, [BUILD], "focus that has dropped to the page counts as waiting");
});

test("control: a refused build with focus already on Build leaves focus on Build", async () => {
  const { focusedSince } = await buildWhileMemberIs(BUILD, refusal);
  assert.deepStrictEqual(focusedSince, [BUILD], "Build is where the member is waiting");
});
