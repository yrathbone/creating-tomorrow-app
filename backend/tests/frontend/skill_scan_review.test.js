// Skill-scan review (#546): removing one fact must not change another fact's edits. The skill name, the "How it was used" text, and the
// role choice of every other fact stay as the member left them, through every re-render. Defaults are set only for a fact that has none yet.
// A role that is no longer on the Career Profile is not shown as chosen and is not sent, and the page says so. Removal keeps keyboard focus in
// the list. Runs the real frontend/career/js/skillScan.js in a bare VM with a small DOM stub. A select keeps a value only if an option with that
// value exists, as a browser does. Synthetic names only.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const source = fs.readFileSync(path.join(CAREER, "js", "skillScan.js"), "utf8");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const lost = () => new TypeError("Failed to fetch");
const notSent = (message = "Couldn’t reach the sign-in service. Please try again.") => Object.assign(new Error(message), { notSent: true });
const refused = (status, detail) => ({ ok: false, status, json: async () => (detail === undefined ? {} : { detail }) });
const ok = () => ({ ok: true, status: 200, json: async () => ({ skills: [] }) });

// A stub DOM node. A disabled one ignores clicks; focus() is logged so a test can see where focus went.
function node(tag, focusLog) {
  const n = {
    tag, children: [], listeners: {}, attrs: {}, className: "", textContent: "", tabIndex: undefined,
    hidden: false, disabled: false,
    addEventListener(type, fn) { this.listeners[type] = fn; },
    appendChild(child) { this.children.push(child); return child; },
    setAttribute(key, value) { this.attrs[key] = String(value); },
    focus() { focusLog.push(this); },
    click() { if (this.disabled) return undefined; return this.listeners.click ? this.listeners.click() : undefined; },
  };
  let inner = "";
  Object.defineProperty(n, "innerHTML", {
    enumerable: true,
    get() { return inner; },
    set(value) { inner = value; if (value === "") this.children = []; },
  });
  let value = "";
  Object.defineProperty(n, "value", {
    enumerable: true,
    get() { return value; },
    set(next) {
      if (tag === "select") {
        value = this.children.some((o) => o.tag === "option" && o.value === String(next)) ? String(next) : "";
      } else {
        value = next;
      }
    },
  });
  return n;
}

function findAll(root, predicate, out = []) {
  if (predicate(root)) out.push(root);
  root.children.forEach((child) => findAll(child, predicate, out));
  return out;
}

function load() {
  const els = new Map();
  const focusLog = [];
  const byId = (id) => {
    if (!els.has(id)) els.set(id, node("div", focusLog));
    return els.get(id);
  };
  const fetches = [];
  const replies = [];
  const alerts = [];
  const stats = { loads: 0, uuids: 0 };
  const sandbox = {
    document: { getElementById: byId, createElement: (tag) => node(tag, focusLog) },
    authedFetch: (url, opts) => {
      const reply = deferred();
      fetches.push({ url, opts, body: JSON.parse(opts.body) });
      replies.push(reply);
      return reply.promise;
    },
    formatErrorDetail: (detail, fallback) => (typeof detail === "string" && detail ? detail : fallback),
    escapeHtml: (s) => String(s),
    startProcessingState: () => {},
    stopProcessingState: () => {},
    roleLabel: (exp) => exp.title,
    allExperiences: [{ id: 11, title: "Program coordinator" }, { id: 12, title: "Data analyst" }],
    loadSkills: async () => { stats.loads += 1; },
    loadScanHistory: () => {},
    alert: (message) => { alerts.push(message); },
    crypto: { randomUUID: () => "00000000-0000-4000-8000-" + String(++stats.uuids).padStart(12, "0") },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return {
    sandbox, el: byId, fetches, replies, stats, alerts, focusLog,
    state: vm.runInContext("skillScanState", sandbox),
    saveBtn: byId("skill-scan-save-btn"),
    errorEl: byId("skill-scan-save-error"),
    cancelBtn: byId("skill-scan-cancel-btn"),
  };
}

// A fact as the server returns it: no name and no role yet.
const fact = (category, bullet = "Used it at work") => ({ category, bullet_text: bullet });

function render(t, facts) {
  t.state.discoveredFacts = facts;
  vm.runInContext("renderSkillScanReview()", t.sandbox);
}
const card = (t, i) => t.el("skill-scan-facts-list").children[i];
const nameInput = (t, i) => findAll(card(t, i), (n) => n.tag === "input")[0];
const evidence = (t, i) => findAll(card(t, i), (n) => n.tag === "textarea")[0];
const roleSelect = (t, i) => findAll(card(t, i), (n) => n.tag === "select")[0];
const removeButton = (t, i) => findAll(card(t, i), (n) => n.className === "entry-remove-btn")[0];
const roleNotice = (t, i) => findAll(card(t, i), (n) => n.attrs.role === "status")[0];
function typeName(t, i, text) { nameInput(t, i).value = text; nameInput(t, i).listeners.input(); }
function typeEvidence(t, i, text) { evidence(t, i).value = text; evidence(t, i).listeners.input(); }
function chooseRole(t, i, id) { roleSelect(t, i).value = id; roleSelect(t, i).listeners.change(); }
function remove(t, i) { removeButton(t, i).click(); }

test("editing a skill name and role, then removing another fact, keeps both edits", () => {
  const t = load();
  render(t, [fact("Mentoring"), fact("Budgeting")]);
  typeName(t, 0, "Coaching teams");
  typeEvidence(t, 0, "Led weekly sessions");
  chooseRole(t, 0, "11");
  remove(t, 1);
  assert.strictEqual(t.state.discoveredFacts.length, 1);
  assert.strictEqual(nameInput(t, 0).value, "Coaching teams", "the edited name survives the re-render");
  assert.strictEqual(evidence(t, 0).value, "Led weekly sessions", "the edited evidence survives the re-render");
  assert.strictEqual(roleSelect(t, 0).value, "11", "the role the member chose is still shown");
  assert.strictEqual(t.state.discoveredFacts[0].name, "Coaching teams");
  assert.strictEqual(t.state.discoveredFacts[0].experienceId, 11);
});

test("removing the first fact keeps the edits of the fact that moves up into its place", () => {
  const t = load();
  render(t, [fact("Mentoring"), fact("Budgeting")]);
  typeName(t, 1, "Budget forecasting");
  chooseRole(t, 1, "12");
  remove(t, 0);
  assert.strictEqual(t.state.discoveredFacts.length, 1);
  assert.strictEqual(nameInput(t, 0).value, "Budget forecasting");
  assert.strictEqual(roleSelect(t, 0).value, "12");
});

test("a deliberately blank name, blank evidence, and an explicit no-role choice are kept, not reset to defaults", () => {
  const t = load();
  render(t, [fact("Mentoring"), fact("Budgeting")]);
  typeName(t, 0, "");
  typeEvidence(t, 0, "");
  chooseRole(t, 0, "11");
  chooseRole(t, 0, "");
  remove(t, 1);
  assert.strictEqual(nameInput(t, 0).value, "", "a blank name is not replaced with the category");
  assert.strictEqual(evidence(t, 0).value, "", "blank evidence is not replaced");
  assert.strictEqual(roleSelect(t, 0).value, "", "the explicit no-role choice is shown");
  assert.strictEqual(t.state.discoveredFacts[0].experienceId, null, "and stays null");
});

test("repeated removals keep the remaining facts' edits", () => {
  const t = load();
  render(t, [fact("Mentoring"), fact("Budgeting"), fact("Scheduling")]);
  typeName(t, 0, "Coaching");
  chooseRole(t, 0, "11");
  typeName(t, 2, "Calendar planning");
  chooseRole(t, 2, "12");
  remove(t, 1);
  assert.strictEqual(t.state.discoveredFacts.length, 2);
  remove(t, 0);
  assert.strictEqual(t.state.discoveredFacts.length, 1);
  assert.strictEqual(nameInput(t, 0).value, "Calendar planning");
  assert.strictEqual(roleSelect(t, 0).value, "12");
  assert.strictEqual(t.state.discoveredFacts[0].experienceId, 12);
});

test("a plain re-render keeps every edit; defaults apply only to a fact with none yet", () => {
  const t = load();
  render(t, [fact("Mentoring")]);
  assert.strictEqual(nameInput(t, 0).value, "Mentoring", "a new fact starts with its category as the skill name");
  assert.strictEqual(roleSelect(t, 0).value, "", "and with no specific role");
  assert.strictEqual(t.state.discoveredFacts[0].experienceId, null);
  typeName(t, 0, "Coaching");
  chooseRole(t, 0, "12");
  vm.runInContext("renderSkillScanReview()", t.sandbox);
  assert.strictEqual(nameInput(t, 0).value, "Coaching");
  assert.strictEqual(roleSelect(t, 0).value, "12");
  assert.strictEqual(t.state.discoveredFacts[0].experienceId, 12);
});

test("a saved role that is not in the list right now is kept as the member chose it, labelled, and never swapped for another role", () => {
  const t = load();
  render(t, [{ category: "Mentoring", bullet_text: "Used it", name: "Mentoring", experienceId: 99 }]);
  assert.strictEqual(t.state.discoveredFacts[0].experienceId, 99, "the member's choice is kept");
  assert.strictEqual(roleSelect(t, 0).value, "99", "it is shown as the chosen role, not replaced by another");
  const savedOption = findAll(roleSelect(t, 0), (n) => n.tag === "option" && n.value === "99")[0];
  assert.match(savedOption.textContent, /isn’t listed right now/, "the option says what it is");
  const notice = roleNotice(t, 0);
  assert.ok(notice, "a visible, announced notice is shown in the card");
  assert.match(notice.textContent, /isn’t listed right now/);
  assert.match(notice.textContent, /Not tied to one specific role/, "the member can choose a role or none");
});

test("the notice stays on every re-render until the member chooses a role or none, and then goes away", () => {
  const t = load();
  render(t, [{ category: "Mentoring", bullet_text: "Used it", name: "Mentoring", experienceId: 99 }]);
  vm.runInContext("renderSkillScanReview()", t.sandbox);
  assert.ok(roleNotice(t, 0), "still shown after a plain re-render");
  chooseRole(t, 0, "12");
  vm.runInContext("renderSkillScanReview()", t.sandbox);
  assert.strictEqual(roleNotice(t, 0), undefined, "no notice once a listed role is chosen");
  assert.strictEqual(roleSelect(t, 0).value, "12");
  assert.strictEqual(findAll(roleSelect(t, 0), (n) => n.tag === "option" && n.value === "99").length, 0, "the saved option is gone");
});

test("choosing a listed role hides the notice at once, and choosing the saved role again shows it again", () => {
  const t = load();
  render(t, [{ category: "Mentoring", bullet_text: "Used it", name: "Mentoring", experienceId: 99 }]);
  assert.strictEqual(roleNotice(t, 0).hidden, false, "shown at first");
  chooseRole(t, 0, "11");
  assert.strictEqual(roleNotice(t, 0).hidden, true, "hidden as soon as a listed role is chosen, without a re-render");
  chooseRole(t, 0, "99");
  assert.strictEqual(roleNotice(t, 0).hidden, false, "shown again when the saved role is chosen again");
  chooseRole(t, 0, "");
  assert.strictEqual(roleNotice(t, 0).hidden, true, "hidden for an explicit no-role choice");
});

test("a saved role that is not in the list is sent as chosen, so the server's owner check decides", async () => {
  const t = load();
  render(t, [{ category: "Mentoring", bullet_text: "Used it", name: "Mentoring", experienceId: 99 }]);
  const pending = t.saveBtn.click();
  t.replies[0].resolve(ok());
  await pending;
  assert.deepStrictEqual(t.fetches[0].body.confirmed_facts, [{ name: "Mentoring", source_text: "Used it", experience_id: 99 }]);
});

test("a visible role choice is not replaced by the unavailable-role notice", () => {
  const t = load();
  render(t, [fact("Mentoring")]);
  chooseRole(t, 0, "11");
  vm.runInContext("renderSkillScanReview()", t.sandbox);
  assert.strictEqual(roleSelect(t, 0).value, "11");
  assert.strictEqual(roleNotice(t, 0), undefined, "no notice for a role that is still on the profile");
});

test("keyboard focus stays in the list after a removal, on the Remove button of the fact now in that place", () => {
  const t = load();
  render(t, [fact("Mentoring"), fact("Budgeting"), fact("Scheduling")]);
  remove(t, 0);
  const last = t.focusLog[t.focusLog.length - 1];
  assert.ok(last, "focus is moved, not lost to the page body");
  assert.strictEqual(last.className, "entry-remove-btn");
  assert.strictEqual(last, removeButton(t, 0), "the Remove button of the fact that moved into the first place");
});

test("after removing the last fact in the list, focus moves to the empty-state message", () => {
  const t = load();
  render(t, [fact("Mentoring"), fact("Budgeting")]);
  remove(t, 1);
  remove(t, 0);
  const list = t.el("skill-scan-facts-list");
  assert.strictEqual(list.children.length, 1);
  assert.strictEqual(list.children[0].textContent, "Nothing new was confirmed this time.");
  assert.strictEqual(t.focusLog[t.focusLog.length - 1], list.children[0]);
});

test("removal is refused while a save is unconfirmed, and the facts and their edits are unchanged", async () => {
  const t = load();
  render(t, [fact("Mentoring"), fact("Budgeting")]);
  typeName(t, 0, "Coaching teams");
  const first = t.saveBtn.click();
  t.replies[0].reject(lost());
  await first;
  assert.strictEqual(removeButton(t, 1).disabled, true, "the Remove button is locked");
  removeButton(t, 1).listeners.click(); // as if the locked button were pressed anyway
  assert.strictEqual(t.state.discoveredFacts.length, 2, "nothing is removed");
  assert.strictEqual(nameInput(t, 0).value, "Coaching teams");
});

test("the unconfirmed save keeps its content and operation id, even when the review is re-rendered", async () => {
  const t = load();
  render(t, [fact("Mentoring"), fact("Budgeting")]);
  typeName(t, 0, "Coaching teams");
  chooseRole(t, 0, "11");
  const first = t.saveBtn.click();
  t.replies[0].reject(lost());
  await first;
  const sent = JSON.stringify(t.fetches[0].body);
  vm.runInContext("renderSkillScanReview()", t.sandbox);
  const second = t.saveBtn.click();
  t.replies[1].resolve(ok());
  await second;
  assert.strictEqual(t.fetches[1].body.operation_id, t.fetches[0].body.operation_id, "the same save");
  assert.strictEqual(JSON.stringify(t.fetches[1].body), sent, "the content is the same as the first attempt");
  assert.deepStrictEqual(t.fetches[1].body.confirmed_facts, [
    { name: "Coaching teams", source_text: "Used it at work", experience_id: 11 },
    { name: "Budgeting", source_text: "Used it at work", experience_id: null },
  ]);
});

test("a refused retry after a lost reply still locks removal and keeps the facts", async () => {
  const t = load();
  render(t, [fact("Mentoring"), fact("Budgeting")]);
  const first = t.saveBtn.click();
  t.replies[0].reject(lost());
  await first;
  const second = t.saveBtn.click();
  t.replies[1].resolve(refused(401));
  await second;
  assert.strictEqual(removeButton(t, 0).disabled, true);
  removeButton(t, 0).listeners.click();
  assert.strictEqual(t.state.discoveredFacts.length, 2);
});

test("the chosen role is sent as owner-scoped experience_id; no role is sent as null", async () => {
  const t = load();
  render(t, [fact("Mentoring"), fact("Budgeting")]);
  chooseRole(t, 0, "12");
  const pending = t.saveBtn.click();
  t.replies[0].resolve(ok());
  await pending;
  assert.deepStrictEqual(t.fetches[0].body.confirmed_facts, [
    { name: "Mentoring", source_text: "Used it at work", experience_id: 12 },
    { name: "Budgeting", source_text: "Used it at work", experience_id: null },
  ]);
});

test("the save still sends each fact's own role choice, and never looks up or defaults a role", () => {
  assert.match(source, /experience_id: f\.experienceId \|\| null/, "the save payload reads each fact's role choice");
  assert.doesNotMatch(source, /experience_id:[^\n]*allExperiences/, "the save never looks up or defaults a role");
});
