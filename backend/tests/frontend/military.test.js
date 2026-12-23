// Military service on the Career Profile (#407 / #400 item 5b): the panel markup, its wiring, and the pure helpers in
// js/military.js (the save payload and the card text). The page needs a signed-in session, so the markup and wiring are pinned in
// source, and the helpers are loaded in an empty sandbox (no document) together with js/volunteer.js, which supplies the shared
// skill-line parser. Run:  node --test backend/tests/frontend/*.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career");
const html = fs.readFileSync(path.join(FRONTEND, "login.html"), "utf8");
const loginJs = fs.readFileSync(path.join(FRONTEND, "login.js"), "utf8");
const militaryJs = fs.readFileSync(path.join(FRONTEND, "js", "military.js"), "utf8");
const volunteerJs = fs.readFileSync(path.join(FRONTEND, "js", "volunteer.js"), "utf8");

function panel(id) {
  const start = html.indexOf(`id="${id}"`);
  assert.ok(start > 0, `${id} exists`);
  return html.slice(start, html.indexOf("</section>", start));
}

// Objects made inside the sandbox have another realm's prototypes, so compare plain JSON copies.
const plain = (v) => JSON.parse(JSON.stringify(v));

function sandbox() {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(volunteerJs + "\n" + militaryJs + "\n;this.api = { militaryPayload, militaryDates, MILITARY_FIELD_DEFS, MILITARY_LINKEDIN_OPTIONS };", ctx);
  return ctx.api;
}

test("the Military service panel is its own optional section, separate from paid roles and volunteer service", () => {
  const section = panel("panel-military");
  assert.match(section, /<h3>Military service<\/h3>/);
  assert.match(section, /Optional\. Service you choose to describe, kept apart from your paid roles and your volunteer service\./);
  assert.match(section, /Leave out service numbers, unit locations, operational details and anything classified\./);
  const roles = html.slice(html.indexOf('id="panel-roles"'), html.indexOf("</section>", html.indexOf('id="panel-roles"')));
  assert.ok(!roles.includes("military"), "roles panel is untouched");
  const volunteer = panel("panel-volunteer");
  assert.ok(!volunteer.includes("military"), "volunteer panel is untouched");
});

test("the Add form has labeled fields, no rank field, the LinkedIn opt-in, and an alert region above its list", () => {
  const section = panel("panel-military");
  assert.match(section, /<form id="military-form" class="inline-add-form">/);
  for (const id of ["military-organization", "military-role", "military-start", "military-end", "military-duties", "military-achievements", "military-skills"]) {
    assert.ok(section.includes(`id="${id}"`), `${id} exists`);
  }
  assert.match(section, /<input type="checkbox" id="military-linkedin" \/>/);
  assert.match(section, /Include in my LinkedIn draft, clearly labeled as military service/);
  assert.match(section, /<button type="submit" id="military-submit-btn">Add military service<\/button>/);
  assert.match(section, /<div id="military-error" class="error" role="alert" hidden><\/div>/);
  assert.ok(section.indexOf('id="military-form"') < section.indexOf('id="military-detail-list"'), "the form sits above the list");
  assert.doesNotMatch(section, /\brank\b/i, "there is no rank field");
  assert.doesNotMatch(section, /<span>[^<]*service (number|id)/i, "no service-number field (the hint may say to leave one out)");
});

test("the page loads military.js after volunteer.js, the stats row has a Military tile that opens its panel, and it loads with the profile", () => {
  assert.ok(html.indexOf('src="js/military.js"') > html.indexOf('src="js/volunteer.js"'), "military.js loads after volunteer.js");
  assert.match(loginJs, /\{ key: "military", number: typeof allMilitaryServices !== "undefined" \? allMilitaryServices\.length : 0/);
  assert.match(loginJs, /if \(typeof loadMilitaryServices === "function"\) await loadMilitaryServices\(\);/);
});

test("the save payload sends only the record fields, trims them, and never sends a rank", () => {
  const { militaryPayload } = sandbox();
  const payload = militaryPayload({
    organization: "  Example Signal Company ",
    role: "Communications specialist",
    start_date: " 06/15 ",
    end_date: "   ",
    duties: "Maintained radio equipment.",
    achievements: "",
    skills_text: "Equipment maintenance | Maintained radio equipment",
    linkedin_choice: "yes",
    rank: "Sergeant",
    id: 99,
    created_at: "x",
  });
  assert.deepStrictEqual(Object.keys(plain(payload)).sort(), [
    "achievements", "duties", "end_date", "include_in_linkedin", "organization", "role", "start_date", "transferable_skills",
  ]);
  assert.deepStrictEqual(plain(payload), {
    organization: "Example Signal Company",
    role: "Communications specialist",
    start_date: "06/15",
    end_date: null,
    duties: "Maintained radio equipment.",
    achievements: null,
    transferable_skills: [{ skill: "Equipment maintenance", evidence: "Maintained radio equipment" }],
    include_in_linkedin: true,
  });
});

test("the LinkedIn choice is on only for an explicit yes", () => {
  const { militaryPayload } = sandbox();
  for (const choice of ["no", "", undefined, "true"]) {
    assert.strictEqual(militaryPayload({ organization: "O", role: "R", linkedin_choice: choice }).include_in_linkedin, false, String(choice));
  }
});

test("the card shows the record as optional military service, with its LinkedIn status, and never as a job", () => {
  const { MILITARY_FIELD_DEFS, militaryDates } = sandbox();
  const entry = { role: "Communications specialist", organization: "Example Signal Company", start_date: "06/15", end_date: "06/19", include_in_linkedin: true };
  assert.strictEqual(MILITARY_FIELD_DEFS.summary(entry), "Communications specialist, Example Signal Company");
  assert.strictEqual(
    MILITARY_FIELD_DEFS.detail(entry),
    "Military service (optional)\n06/15 – 06/19\nIncluded in the LinkedIn draft as military service.",
  );
  assert.match(MILITARY_FIELD_DEFS.detail({ ...entry, include_in_linkedin: false }), /Not in the LinkedIn draft\./);
  assert.strictEqual(militaryDates({ start_date: null, end_date: "06/19" }), "06/19");
  const labels = MILITARY_FIELD_DEFS.fields.map((f) => f.label).join("\n");
  assert.doesNotMatch(labels, /rank/i);
});

test("the editor offers the same LinkedIn choice as the Add form, with labels that name military service", () => {
  const { MILITARY_LINKEDIN_OPTIONS } = sandbox();
  assert.deepStrictEqual(plain(MILITARY_LINKEDIN_OPTIONS.map((o) => o.value)), ["no", "yes"]);
  assert.match(MILITARY_LINKEDIN_OPTIONS[1].label, /labeled as military service/);
});
