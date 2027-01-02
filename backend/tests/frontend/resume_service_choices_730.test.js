// (#730) Both build forms offer "Include my saved military service" and "Include my saved volunteer service", ticked to start with, and the
// build request carries the member's choice. A finished build whose only content is a service section is still a finished build.
// Runs the real scripts in a bare VM with stand-in elements. Synthetic data only. It is NOT a browser test and does not prove layout.
// Run:  node --test backend/tests/frontend/resume_service_choices_730.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");
const HTML = read("login.html");

for (const [form, button] of [["general", "general-resume-build-btn"], ["job", "job-build-btn"]]) {
  test(`the ${form} build form offers both choices, ticked, above its Build button`, () => {
    const at = HTML.indexOf(`id="${button}"`);
    for (const [kind, words] of [["military", "Include my saved military service"], ["volunteer", "Include my saved volunteer service"]]) {
      const label = `<label class="field checkbox-field"><input type="checkbox" id="${form}-include-${kind}" checked /> <span>${words}</span></label>`;
      const found = HTML.indexOf(label);
      assert.ok(found > 0 && found < at && at - found < 2500, `${form} ${kind}`);
    }
  });
}

function element(id) {
  const handlers = {};
  const node = {
    id, hidden: false, disabled: false, value: "", checked: true, textContent: "", innerHTML: "", className: "", dataset: {}, style: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    scrollIntoView() {}, focus() {}, appendChild() {}, append() {}, setAttribute() {}, getAttribute: () => null, querySelector: () => null,
    querySelectorAll: () => [], remove() {}, matches: () => false, contains: () => false,
    addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    fire(type) { return Promise.all((handlers[type] || []).map((fn) => fn({}))); },
  };
  return node;
}

// Loads the real scripts for one form and returns the request bodies its Build button sends.
function world(form) {
  const els = {};
  const getEl = (id) => (els[id] = els[id] || element(id));
  const sent = [];
  const store = new Map();
  const sandbox = {
    window: { confirm: () => true, addEventListener() {} },
    document: { getElementById: getEl, createElement: () => element(""), createTextNode: () => element(""), querySelector: () => null,
      querySelectorAll: () => [], body: { appendChild() {} } },
    sessionStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    profileBasics: { display_name: "Synthetic Person", contact_line: "synthetic@example.invalid" },
    headerContactText: (basics) => basics.contact_line,
    confirmHeaderDetails: () => true,
    prefillResumeHeader() {}, startProcessingState() {}, stopProcessingState() {}, carryLayoutChoice() {}, loadResumeVersions: async () => {},
    loadSkills: async () => {}, loadScanHistory: async () => {}, loadOpportunities: async () => {}, revealCareerProfileSections() {},
    updateDashboardSummary() {}, alert() {}, escapeHtml: (t) => String(t), todayIso: () => "2027-01-02", addApplication: async () => {},
    allScanHistory: [], allResumeVersions: [],
    formatErrorDetail: (detail, fallback) => fallback,
    currentPageOwnerSub: () => "sub-a",
    authedFetch: (url, init) => { sent.push({ url, body: init && init.body ? JSON.parse(init.body) : null }); return new Promise(() => {}); },
    URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
    Event: function Event() {},
  };
  if (form === "general") sandbox.window = Object.assign(sandbox, { addEventListener() {} });
  vm.createContext(sandbox);
  if (form === "general") {
    vm.runInContext([read("js", "generalResumeResult.js"), read("js", "resumeDownload.js"), read("js", "generalResume.js")].join("\n;\n"), sandbox);
  } else {
    require("./operation_keys_support").load(sandbox);
    vm.runInContext(read("js", "resumeDownload.js") + "\n" + read("js", "evidenceView.js") + "\n" + read("js", "jobMatch.js")
      + "\nthis.__jobState = jobState; this.__isFinishedBuild = isFinishedBuild;", sandbox);
    sandbox.__jobState.jobDescription = "Fictional posting: front desk coordinator.";
    getEl("job-build-name").value = "Synthetic Person";
    getEl("job-build-contact").value = "synthetic@example.invalid";
  }
  const button = form === "general" ? "general-resume-build-btn" : "job-build-btn";
  const build = async () => { getEl(button).fire("click"); for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };
  return { getEl, sent, build, sandbox };
}

for (const form of ["general", "job"]) {
  test(`the ${form} build sends both choices as the member left them`, async () => {
    const p = world(form);
    await p.build();
    assert.deepStrictEqual([p.sent[0].body.include_military, p.sent[0].body.include_volunteer], [true, true]);

    const q = world(form);
    q.getEl(`${form}-include-volunteer`).checked = false;
    await q.build();
    assert.deepStrictEqual([q.sent[0].body.include_military, q.sent[0].body.include_volunteer], [true, false]);
  });
}

test("a saved job-targeted build whose only content is a service section is finished", () => {
  const { sandbox } = world("job");
  const entry = { title: "Supply Specialist", subtitle: "Example Army — 2016", bullets: [] };
  const build = (sections) => ({ resume_version_id: 4, resume_data: { name: "Synthetic Person", experience: [], ...sections } });
  assert.strictEqual(sandbox.__isFinishedBuild(build({ service_sections: [{ heading: "MILITARY SERVICE", entries: [entry] }] })), true);
  assert.strictEqual(sandbox.__isFinishedBuild(build({ service_sections: [] })), false);
  assert.strictEqual(sandbox.__isFinishedBuild(build({})), false);
});
