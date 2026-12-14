// Roles that need confirmation (Career Profile 3/6, #406): display text, status mapping, and the wiring on the page.
// Pure helpers run in a bare VM (no DOM). Static checks cover the page and the card editor. Synthetic roles only.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const plain = (v) => JSON.parse(JSON.stringify(v));
const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");

function load() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(read("js", "roleConfirmation.js"), sandbox);
  // Top-level const values are not copied onto the sandbox; read the reason list from inside the context.
  sandbox.ROLE_CONFIRMATION_REASONS = vm.runInContext("ROLE_CONFIRMATION_REASONS", sandbox);
  return sandbox;
}

const DRAFT = { title: "", organization: "", needs_confirmation: true, confirmation_reason: "incomplete", description: "Synthetic bullet." };
const CONFIRMED = { title: "Program Coordinator", organization: "Example Nonprofit", needs_confirmation: false, confirmation_reason: null, description: "" };

test("a blank title or organization shows a plain prompt, never null or an empty string", () => {
  const { roleTitleText, roleOrganizationText, roleLabel } = load();
  assert.strictEqual(roleTitleText(DRAFT), "Title still needed");
  assert.strictEqual(roleOrganizationText({ title: "  ", organization: null }), "Organization still needed");
  assert.strictEqual(roleTitleText(CONFIRMED), "Program Coordinator");
  assert.strictEqual(roleLabel(DRAFT), "Title still needed — Organization still needed (needs confirmation)");
  assert.strictEqual(roleLabel(CONFIRMED), "Program Coordinator — Example Nonprofit");
});

test("the card notice comes first for a flagged role and leaves the member's own text unchanged", () => {
  const { roleCardSummary } = load();
  assert.strictEqual(roleCardSummary(CONFIRMED), "");
  assert.strictEqual(roleCardSummary({ ...DRAFT, description: "" }).startsWith("Not used in resume"), true);
  assert.strictEqual(roleCardSummary(DRAFT).endsWith("\nSynthetic bullet."), true);
  assert.strictEqual(roleCardSummary({ ...CONFIRMED, description: "Keep\nthis line." }), "Keep\nthis line.");
});

test("the edit status maps to the two stored fields, and back", () => {
  const { roleStatusOptions, roleStatusValue, roleStatusFields } = load();
  const options = plain(roleStatusOptions());
  assert.strictEqual(options[0].value, "", "confirmed is the first choice");
  assert.deepStrictEqual(options.slice(1).map((o) => o.value), ["incomplete", "disputed", "dates_uncertain"]);
  assert.deepStrictEqual(options.slice(1).map((o) => o.label), [
    "Needs confirmation: details still missing",
    "Needs confirmation: not sure this is right yet",
    "Needs confirmation: dates not certain",
  ], "labels keep the capital I’m out of the middle of a sentence");
  assert.strictEqual(roleStatusValue(DRAFT), "incomplete");
  assert.strictEqual(roleStatusValue(CONFIRMED), "");
  assert.deepStrictEqual(plain(roleStatusFields("")), { needs_confirmation: false, confirmation_reason: null });
  assert.deepStrictEqual(plain(roleStatusFields("disputed")), { needs_confirmation: true, confirmation_reason: "disputed" });
});

test("the add form sends a reason only when the box is checked", () => {
  const { roleStatusFromForm } = load();
  assert.deepStrictEqual(plain(roleStatusFromForm(false, "disputed")), { needs_confirmation: false, confirmation_reason: null });
  assert.deepStrictEqual(plain(roleStatusFromForm(true, "dates_uncertain")), { needs_confirmation: true, confirmation_reason: "dates_uncertain" });
  // Checked with no reason: sent as null so the server refuses with its plain message.
  assert.deepStrictEqual(plain(roleStatusFromForm(true, "")), { needs_confirmation: true, confirmation_reason: null });
});

test("reasons on the page match the server's list", () => {
  const { ROLE_CONFIRMATION_REASONS } = load();
  const html = read("login.html");
  for (const r of ROLE_CONFIRMATION_REASONS) {
    assert.ok(html.includes(`<option value="${r.value}">`), `add form lists ${r.value}`);
  }
  const routes = fs.readFileSync(path.join(__dirname, "..", "..", "career", "routes.py"), "utf8");
  assert.ok(routes.includes('Literal["incomplete", "disputed", "dates_uncertain"]'));
});

test("the page loads the helper before login.js and the add form lets a role be saved as needing confirmation", () => {
  const html = read("login.html");
  assert.ok(html.indexOf('js/roleConfirmation.js') > 0 && html.indexOf('js/roleConfirmation.js') < html.indexOf('src="login.js"'));
  assert.ok(html.includes('id="role-add-needs-confirmation"'));
  assert.ok(html.includes('id="role-add-reason"'));
  // Title and organization are no longer HTML-required: a draft may leave them blank. The server still refuses an unflagged blank.
  assert.ok(!/id="role-add-(title|organization)"[^>]*\srequired/.test(html));
});

test("phone-width guard: the role editor and the add form keep their selects inside the box", () => {
  const css = read("dashboard-v4.css");
  assert.ok(css.includes("body.dashboard-v4 .vcard.vcard-editing select,"), "edit card select rule");
  assert.ok(css.includes("body.dashboard-v4 #role-add-form select { width: 100%; min-width: 0;"), "add form select rule");
});

test("no role title or organization is concatenated raw on the page, so a blank never shows as null", () => {
  const login = read("login.js");
  const jobMatch = read("js", "jobMatch.js");
  const skillScan = read("js", "skillScan.js");
  for (const src of [login, jobMatch, skillScan]) {
    assert.ok(!/\b(exp|e)\.title \+ " — " \+ (exp|e)\.organization/.test(src), "raw title — organization concatenation");
  }
});

test("the card editor saves the status through the helper, not as a raw field", () => {
  const login = read("login.js");
  assert.ok(login.includes("roleStatusFields(statusValue)"));
  assert.ok(login.includes('type: "choice"'));
  const rc = read("js", "roleConfirmation.js");
  assert.ok(!/résumé|Log in|Login/.test(rc), "American English, no accent, no Login wording");
});
