// Keyword review cards with a saved role (#412 P1 / #524 P2): the card's role picker must call the shared roleLabel() helper.
// A local DOM variable named roleLabel shadowed that helper, so a member with one saved role could not review keyword choices.
// Runs frontend/career/js (roleConfirmation.js, evidenceView.js, resumeDownload.js, jobMatch.js) in a bare VM with a small element stub
// that records children and handlers. Synthetic fictional data only; the AI and the network are replaced. This checks the page's DOM
// behavior; it is NOT a browser or screen-reader test.
// Run:  node --test backend/tests/frontend/keyword_role_card.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");

function descendants(root) {
  const out = [];
  const walk = (node) => node.children.forEach((child) => { out.push(child); walk(child); });
  walk(root);
  return out;
}

function matchesPart(el, part) {
  if (part.startsWith("#")) return el.id === part.slice(1);
  if (part.startsWith(".")) return String(el.className || "").split(/\s+/).includes(part.slice(1));
  return false;
}

// Supports the simple selectors this page uses: "#id", ".class", and descendant chains of them.
function query(root, selector) {
  let scope = [root];
  for (const part of selector.trim().split(/\s+/)) {
    const next = [];
    scope.forEach((s) => descendants(s).forEach((d) => { if (matchesPart(d, part) && !next.includes(d)) next.push(d); }));
    scope = next;
  }
  return scope;
}

function makeEl(id = "") {
  const handlers = {};
  return {
    id, children: [], className: "", value: "", hidden: false, disabled: false, dataset: {}, style: {}, innerHTML: "", _text: "",
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); },
    set textContent(v) { this.children = []; this._text = String(v); }, // as in a browser: replaces the children
    appendChild(child) { this.children.push(child); return child; },
    addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    dispatchEvent(ev) { (handlers[ev.type] || []).forEach((fn) => fn(ev)); return true; },
    fire(type, ev = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(ev))); },
    focus() {}, setAttribute() {}, getAttribute: () => null, scrollIntoView() {}, matches: () => false,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    querySelector(sel) { return query(this, sel)[0] || null; },
    querySelectorAll(sel) { return query(this, sel); },
  };
}

// Synthetic fictional roles. Only the fields the picker reads are present.
const ROLE_OK = { id: 2, title: "Operations Analyst", organization: "Fictional Harbor Co.", needs_confirmation: false };
const ROLE_FLAGGED = { id: 3, title: "", organization: "Fictional Ridge Supply", needs_confirmation: true };

function world({ experiences = [] } = {}) {
  const registry = {};
  const posts = [];
  const document = {
    getElementById(id) { return (registry[id] = registry[id] || makeEl(id)); },
    createElement() { return makeEl(); },
    createTextNode(text) { const node = makeEl(); node._text = String(text); return node; },
    querySelector(sel) { return docQuery(sel)[0] || null; },
    querySelectorAll(sel) { return docQuery(sel); },
    body: makeEl("body"),
  };
  // A document-level selector starts from the element with that id, so "#job-keywords-list .question-card" works.
  function docQuery(sel) {
    const first = sel.trim().split(/\s+/)[0];
    const start = registry[first.slice(1)];
    return start ? query({ children: [start] }, sel) : [];
  }
  const sandbox = {
    document,
    Event: function Event(type) { this.type = type; },
    allExperiences: experiences,
    allSkills: [],
    // Page helpers that login.js and the other career scripts provide; stubbed here so the build form can open after a save.
    prefillResumeHeader() {}, startProcessingState() {}, stopProcessingState() {}, carryLayoutChoice() {}, revealCareerProfileSections() {},
    escapeHtml: (t) => String(t), todayIso: () => "2026-12-23", allScanHistory: [], loadScanHistory: async () => {}, loadResumeVersions: async () => {},
    formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    loadSkills: async () => {},
    // A signed-in page (#625): the keyword saves are bound to the verified account, so a page with none sends nothing.
    currentPageOwnerSub: () => "synthetic-owner",
    authedFetch: async (url, init) => {
      if (/\/api\/career\/skills$/.test(url) && init && init.method === "POST") {
        posts.push(JSON.parse(init.body));
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return { ok: false, status: 500, json: async () => ({ detail: "unexpected request in this test" }) };
    },
    window: {},
    console,
  };
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(
    read("js", "roleConfirmation.js") + "\n" + read("js", "evidenceView.js") + "\n" + read("js", "resumeDownload.js") + "\n" + read("js", "jobMatch.js"),
    sandbox,
  );
  const run = (code) => vm.runInContext(code, sandbox);
  const cards = () => document.querySelectorAll("#job-keywords-list .question-card");
  return { document, posts, run, cards, registry };
}

// Synthetic keyword-check terms: none is backed by the profile, so each one gets a card in the "Not evidenced yet" group.
const TERMS = [
  { term: "SQL", importance: "required", support: "none" },
  { term: "Excel", importance: "mentioned", support: "none" },
  { term: "Inventory systems", importance: "mentioned", support: "none" },
];
const EMPTY_COVERED = "keywordCovered = { exact: [], related: [], alternatives: [], count: 0 };";

test("keyword cards render with one saved role and show that role through the shared roleLabel helper", () => {
  const w = world({ experiences: [ROLE_OK] });
  // Before the fix this throws "roleLabel is not a function" (the local DOM variable shadows the helper).
  assert.doesNotThrow(() => w.run(`keywordTerms = ${JSON.stringify(TERMS)}; ${EMPTY_COVERED} renderKeywordCards(0);`));
  const cards = w.cards();
  assert.strictEqual(cards.length, TERMS.length, "every term gets a card");
  const roleSelect = cards[0].querySelector(".keyword-role");
  const labels = roleSelect.children.map((o) => o.textContent);
  assert.deepStrictEqual(labels, ["Not tied to one role", "Operations Analyst — Fictional Harbor Co."]);
  assert.strictEqual(roleSelect.children[1].value, "2", "option value is the saved role id");
});

test("the role picker shows the same confirmation wording as the rest of the page for a flagged role", () => {
  const w = world({ experiences: [ROLE_FLAGGED] });
  assert.doesNotThrow(() => w.run(`keywordTerms = ${JSON.stringify(TERMS)}; ${EMPTY_COVERED} renderKeywordCards(0);`));
  const roleSelect = w.cards()[0].querySelector(".keyword-role");
  assert.strictEqual(roleSelect.children[1].textContent,
    "Title still needed — Fictional Ridge Supply (needs confirmation)");
});

test("with no saved role the picker offers only 'Not tied to one role' (control)", () => {
  const w = world({ experiences: [] });
  assert.doesNotThrow(() => w.run(`keywordTerms = ${JSON.stringify(TERMS)}; ${EMPTY_COVERED} renderKeywordCards(0);`));
  const roleSelect = w.cards()[0].querySelector(".keyword-role");
  assert.deepStrictEqual(roleSelect.children.map((o) => o.textContent), ["Not tied to one role"]);
});

test("the role field stays hidden until a member chooses Yes, and its visible label names the role question", () => {
  const w = world({ experiences: [ROLE_OK] });
  w.run(`keywordTerms = ${JSON.stringify(TERMS)}; ${EMPTY_COVERED} renderKeywordCards(0);`);
  const card = w.cards()[0];
  const action = card.querySelector(".keyword-action");
  const roleField = card.querySelector(".keyword-role-field");
  assert.strictEqual(action.value, "skip", "every card starts on Skip");
  assert.strictEqual(roleField.hidden, true, "role field hidden while the choice is Skip");
  assert.match(roleField.innerHTML, /Which role did this come from\? \(optional\)/);
  action.value = "skill";
  action.dispatchEvent({ type: "change" });
  assert.strictEqual(roleField.hidden, false, "role field shown after choosing Yes, save to Skills");
});

test("saving keyword choices sends one request per explicit Yes, to the chosen role or to none, and never for Skip", async () => {
  const w = world({ experiences: [ROLE_OK] });
  w.run(`keywordTerms = ${JSON.stringify(TERMS)}; ${EMPTY_COVERED} renderKeywordCards(0);`);
  const [sql, excel, inventory] = w.cards();
  // SQL: Yes, saved to the saved role. Excel: Yes, not tied to a role. Inventory systems: left on Skip.
  sql.querySelector(".keyword-action").value = "skill";
  sql.querySelector(".keyword-role").value = "2";
  sql.querySelector(".keyword-sentence").value = "Built a nightly report";
  excel.querySelector(".keyword-action").value = "skill";
  excel.querySelector(".keyword-role").value = "";
  await w.document.getElementById("job-keywords-apply-btn").fire("click");
  assert.deepStrictEqual(w.posts, [
    { name: "SQL", source_text: "Built a nightly report", experience_id: 2 },
    { name: "Excel", source_text: null, experience_id: null },
  ]);
  assert.strictEqual(inventory.querySelector(".keyword-action").value, "skip");
  assert.strictEqual(w.document.getElementById("job-keywords-error").hidden, true, "no error shown on a successful save");
});

test("a card left on Skip sends nothing even when a role is set (explicit confirmation required)", async () => {
  const w = world({ experiences: [ROLE_OK] });
  w.run(`keywordTerms = ${JSON.stringify(TERMS)}; ${EMPTY_COVERED} renderKeywordCards(0);`);
  const [sql] = w.cards();
  sql.querySelector(".keyword-role").value = "2"; // a role picked while still on Skip
  await w.document.getElementById("job-keywords-apply-btn").fire("click");
  assert.deepStrictEqual(w.posts, [], "Skip is never saved");
});
