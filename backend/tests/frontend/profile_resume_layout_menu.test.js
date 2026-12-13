// The signed-in Preferred Resume Layout menu (#382): short choices, a visible description kept in step with the menu,
// accessible association without a second announcement, and Cancel dropping an unsaved choice.
// Runs the real resumeLayout.js in a VM with a small fake DOM and a stub authedFetch.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");
const HTML = read("login.html");

// The Preferred Resume Layout block only (the menu, its description and the preview that follows).
const BLOCK = (() => {
  const start = HTML.indexOf('<div class="mc-identity-section mc-identity-layout">');
  const end = HTML.indexOf('<div class="mc-identity-actions">', start);
  assert.ok(start > 0 && end > start, "Preferred Resume Layout block found");
  return HTML.slice(start, end);
})();

const DESCRIPTIONS = {
  classic: "Centered layout with shaded section headings.",
  modern: "Clean, left-aligned layout with navy accents.",
  traditional: "Conservative layout with a serif font.",
};

function fakeElement(id) {
  const attrs = {};
  const calls = [];
  const handlers = {};
  return {
    id,
    value: "",
    textContent: "",
    hidden: false,
    attrs,
    calls,
    focusCount: 0,
    setAttribute(k, v) { calls.push(["setAttribute", k]); attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    addEventListener(type, fn) { handlers[type] = fn; },
    dispatch(type) { if (handlers[type]) handlers[type](); },
    focus() { this.focusCount++; },
  };
}

function world(fetchImpl) {
  const menu = fakeElement("profile-resume-layout");
  const desc = fakeElement("profile-resume-layout-desc");
  const byId = { "profile-resume-layout": menu, "profile-resume-layout-desc": desc };
  const document = {
    activeElement: null,
    getElementById: (id) => byId[id] || null,
    querySelectorAll: (sel) => (sel === "select[data-resume-layout]" ? [menu] : []),
  };
  const calls = [];
  const sandbox = {
    document,
    authedFetch: async (url, opts) => { calls.push({ url, opts }); return fetchImpl(url, opts); },
  };
  vm.createContext(sandbox);
  vm.runInContext(read("js", "resumeLayout.js"), sandbox);
  return { sandbox, menu, desc, calls };
}

const reply = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test("the menu offers the three short choices with the stable values", () => {
  const options = [...BLOCK.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)].map((m) => [m[1], m[2]]);
  assert.deepStrictEqual(options, [["classic", "Classic"], ["modern", "Modern"], ["traditional", "Traditional"]]);
});

test("the menu points at its visible description, and the description sits outside the label", () => {
  assert.match(BLOCK, /<select id="profile-resume-layout" data-resume-layout aria-describedby="profile-resume-layout-desc">/);
  const desc = BLOCK.match(/<p class="hint layout-desc" id="profile-resume-layout-desc">([^<]+)<\/p>/);
  assert.ok(desc, "visible description paragraph");
  assert.strictEqual(desc[1], DESCRIPTIONS.classic, "the page starts with the Classic description");
  const labelEnd = BLOCK.indexOf("</label>");
  assert.ok(labelEnd > BLOCK.indexOf("<select") && labelEnd < BLOCK.indexOf('id="profile-resume-layout-desc"'), "description is after the label closes, so it is not part of the menu's name");
});

test("the description is not a live region or alert, so a change is not announced twice", () => {
  const tag = BLOCK.match(/<p [^>]*id="profile-resume-layout-desc"[^>]*>/)[0];
  assert.doesNotMatch(tag, /aria-live|role=/);
  assert.doesNotMatch(BLOCK, /aria-live/);
});

test("the three descriptions in the script match the approved wording", () => {
  const { sandbox } = world(reply(200, {}));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(vm.runInContext("RESUME_LAYOUT_DESCRIPTIONS", sandbox))), DESCRIPTIONS);
});

// GET returns the saved layout "traditional"; PUT echoes back the layout it was sent.
const echoingServer = async (url, opts) => ({
  ok: true,
  status: 200,
  json: async () => (opts && opts.method === "PUT" ? JSON.parse(opts.body) : { layout: "traditional" }),
});

test("the description follows the menu on load, on change, after a saved choice, and after Cancel", async () => {
  const w = world(echoingServer);

  await w.sandbox.loadResumeLayoutPreference();
  assert.strictEqual(w.menu.value, "traditional");
  assert.strictEqual(w.desc.textContent, DESCRIPTIONS.traditional, "initial load");

  w.menu.value = "modern";
  w.menu.dispatch("change");
  assert.strictEqual(w.desc.textContent, DESCRIPTIONS.modern, "change");

  // a save returns the stored value; the description reflects what was saved
  const saved = await w.sandbox.savePreferredLayout("classic");
  assert.strictEqual(saved.ok, true);
  assert.strictEqual(w.desc.textContent, DESCRIPTIONS.classic, "saved value restored");

  w.menu.value = "traditional";
  w.menu.dispatch("change");
  assert.strictEqual(w.desc.textContent, DESCRIPTIONS.traditional);
  w.sandbox.discardUnsavedLayoutChoice();
  assert.strictEqual(w.menu.value, "classic", "Cancel shows the saved layout again");
  assert.strictEqual(w.desc.textContent, DESCRIPTIONS.classic, "reset");
});

test("nothing in these flows moves keyboard focus or sets a live-region attribute on the description", async () => {
  const w = world(reply(200, { layout: "modern" }));
  w.menu.focusCount = 0;
  await w.sandbox.loadResumeLayoutPreference();
  w.menu.value = "traditional";
  w.menu.dispatch("change");
  w.sandbox.discardUnsavedLayoutChoice();
  assert.strictEqual(w.menu.focusCount, 0, "the menu keeps the focus it had");
  assert.strictEqual(w.desc.focusCount, 0);
  assert.ok(!w.desc.calls.some(([, k]) => k === "aria-live" || k === "role"), "no live region or role is set on the description");
});

test("opening the profile form (which Cancel closes) drops an unsaved layout choice", () => {
  const src = read("js", "dashboardVisuals.js");
  const open = src.indexOf("function setProfileEditorOpen(open)");
  assert.ok(open > -1);
  const body = src.slice(open, src.indexOf("\n}\n", open));
  assert.match(body, /renderProfileBasicsForm\(\);[\s\S]*discardUnsavedLayoutChoice\(\)/);
});

test("the layout description has a spacing rule in the signed-in dashboard styles", () => {
  assert.match(read("dashboard-v8.css"), /#profile-basics-form \.layout-desc \{/);
});
