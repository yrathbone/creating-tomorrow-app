// Volunteer service on the Career Profile (#409, #400 item 5a): the panel markup, its wiring, and the pure helpers in
// js/volunteer.js (the skill-line parser and the save payload). The page needs a signed-in session, so the markup and wiring
// are pinned in source, and the helpers are loaded in an empty sandbox (no document) and called directly.
// Run:  node --test backend/tests/frontend/*.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career");
const html = fs.readFileSync(path.join(FRONTEND, "login.html"), "utf8");
const loginJs = fs.readFileSync(path.join(FRONTEND, "login.js"), "utf8");
const volunteerJs = fs.readFileSync(path.join(FRONTEND, "js", "volunteer.js"), "utf8");

function panel(id) {
  const start = html.indexOf(`id="${id}"`);
  assert.ok(start > 0, `${id} exists`);
  return html.slice(start, html.indexOf("</section>", start));
}

// Objects made inside the sandbox have another realm's prototypes, so compare plain JSON copies.
const plain = (v) => JSON.parse(JSON.stringify(v));

// Load the helpers the way the browser does, but with no document: the page-wiring block is skipped.
function sandbox() {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(volunteerJs + "\n;this.api = { parseTransferableLines, transferableText, volunteerPayload, VOLUNTEER_FIELD_DEFS };", ctx);
  return ctx.api;
}

test("the Volunteer service panel is its own section, separate from the paid roles", () => {
  const section = panel("panel-volunteer");
  assert.match(section, /<h3>Volunteer service<\/h3>/);
  assert.match(section, /Unpaid work, listed separately from your paid roles\. It is never counted as employment\./);
  assert.ok(!html.slice(html.indexOf('id="panel-roles"'), html.indexOf("</section>", html.indexOf('id="panel-roles"'))).includes("volunteer"), "roles panel is untouched");
});

test("the Add form has labelled fields, the LinkedIn opt-in, and an alert region, above its list", () => {
  const section = panel("panel-volunteer");
  assert.match(section, /<form id="volunteer-form" class="inline-add-form">/);
  for (const id of ["volunteer-organization", "volunteer-role", "volunteer-start", "volunteer-end", "volunteer-duties", "volunteer-achievements", "volunteer-skills"]) {
    assert.ok(section.includes(`id="${id}"`), `${id} exists`);
  }
  assert.match(section, /<input type="checkbox" id="volunteer-linkedin" \/>/);
  assert.match(section, /Include in my LinkedIn draft, clearly labelled as volunteer service/);
  assert.match(section, /<button type="submit" id="volunteer-submit-btn">Add volunteer service<\/button>/);
  assert.match(section, /<div id="volunteer-error" class="error" role="alert" hidden><\/div>/);
  assert.ok(section.indexOf('id="volunteer-form"') < section.indexOf('id="volunteer-detail-list"'), "the form sits above the list");
});

test("the page loads volunteer.js and the profile stats row has a Volunteer tile that opens its panel", () => {
  assert.ok(html.indexOf('src="js/volunteer.js"') > html.indexOf('src="js/languages.js"'), "script loads after languages.js");
  assert.match(loginJs, /\{ key: "volunteer", number: typeof allVolunteerServices !== "undefined" \? allVolunteerServices\.length : 0/);
  assert.match(loginJs, /if \(typeof loadVolunteerServices === "function"\) await loadVolunteerServices\(\);/);
});

test("the skill lines parse into name and evidence, and a bar inside the evidence is kept", () => {
  const { parseTransferableLines } = sandbox();
  assert.deepStrictEqual(
    plain(parseTransferableLines("Training others | Trained four new volunteers\n\n  Logistics  \nTeam | Led A | B\n")),
    [
      { skill: "Training others", evidence: "Trained four new volunteers" },
      { skill: "Logistics", evidence: "" },
      { skill: "Team", evidence: "Led A | B" },
    ],
  );
  assert.deepStrictEqual(plain(parseTransferableLines("")), []);
  assert.deepStrictEqual(plain(parseTransferableLines(undefined)), []);
});

test("the save payload sends only the record fields, trims them, and sends null for blank optional text", () => {
  const { volunteerPayload } = sandbox();
  const payload = volunteerPayload({
    organization: "  Riverside Food Pantry ",
    role: "Shift volunteer",
    start_date: " 03/22 ",
    end_date: "   ",
    duties: "Sorted food.",
    achievements: "",
    skills_text: "Training others | Trained four new volunteers",
    linkedin_choice: "yes",
    id: 99,
    created_at: "x",
  });
  assert.deepStrictEqual(Object.keys(plain(payload)).sort(), [
    "achievements", "duties", "end_date", "include_in_linkedin", "organization", "role", "start_date", "transferable_skills",
  ]);
  assert.deepStrictEqual(plain(payload), {
    organization: "Riverside Food Pantry",
    role: "Shift volunteer",
    start_date: "03/22",
    end_date: null,
    duties: "Sorted food.",
    achievements: null,
    transferable_skills: [{ skill: "Training others", evidence: "Trained four new volunteers" }],
    include_in_linkedin: true,
  });
});

test("the LinkedIn choice is on only for an explicit yes", () => {
  const { volunteerPayload } = sandbox();
  for (const choice of ["no", "", undefined, "true"]) {
    assert.strictEqual(volunteerPayload({ organization: "O", role: "R", linkedin_choice: choice }).include_in_linkedin, false, String(choice));
  }
});

test("the card shows the record as unpaid volunteer service, with its LinkedIn status", () => {
  const { VOLUNTEER_FIELD_DEFS } = sandbox();
  const entry = { role: "Shift volunteer", organization: "Riverside Food Pantry", start_date: "03/22", end_date: "09/23", include_in_linkedin: true };
  assert.strictEqual(VOLUNTEER_FIELD_DEFS.summary(entry), "Shift volunteer, volunteer with Riverside Food Pantry");
  assert.strictEqual(
    VOLUNTEER_FIELD_DEFS.detail(entry),
    "Volunteer service (unpaid)\n03/22 – 09/23\nIncluded in the LinkedIn draft as volunteer service.",
  );
  assert.match(VOLUNTEER_FIELD_DEFS.detail({ ...entry, include_in_linkedin: false }), /Not in the LinkedIn draft\./);
});
