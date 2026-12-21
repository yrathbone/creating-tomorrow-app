// My Career Profile: Roles, Education and Certifications each have an Add form at the top of their panel, the same way
// Languages does. Each form posts to the same endpoint as the editor's manual form and reloads its own list.
// The page needs a signed-in session, so this pins the markup and wiring in source.
// Run:  node --test backend/tests/frontend/*.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career");
const html = fs.readFileSync(path.join(FRONTEND, "login.html"), "utf8");
const loginJs = fs.readFileSync(path.join(FRONTEND, "login.js"), "utf8");
const css = fs.readFileSync(path.join(FRONTEND, "dashboard-v4.css"), "utf8");

function panel(id) {
  const start = html.indexOf(`id="${id}"`);
  assert.ok(start > 0, `${id} exists`);
  return html.slice(start, html.indexOf("</section>", start));
}

test("Roles, Education and Certifications each open with an Add form, above their list", () => {
  const roles = panel("panel-roles");
  assert.match(roles, /<form id="role-add-form" class="inline-add-form">/);
  assert.match(roles, /<button type="submit" id="role-add-submit">Add role<\/button>/);
  assert.match(roles, /<div id="role-add-error" class="error" role="alert" hidden><\/div>/);
  assert.ok(roles.indexOf('id="role-add-form"') < roles.indexOf('id="experience-detail-list"'), "the form sits above the list");

  const education = panel("panel-education");
  assert.match(education, /<form id="education-add-form" class="inline-add-form">/);
  assert.match(education, /<button type="submit" id="education-add-submit">Add education<\/button>/);
  assert.match(education, /<div id="education-add-error" class="error" role="alert" hidden><\/div>/);
  assert.ok(education.indexOf('id="education-add-form"') < education.indexOf('id="education-detail-list"'), "the form sits above the list");

  const certifications = panel("panel-certifications");
  assert.match(certifications, /<form id="certification-add-form" class="inline-add-form">/);
  assert.match(certifications, /<button type="submit" id="certification-add-submit">Add certification<\/button>/);
  assert.match(certifications, /<div id="certification-add-error" class="error" role="alert" hidden><\/div>/);
  assert.ok(certifications.indexOf('id="certification-add-form"') < certifications.indexOf('id="certification-detail-list"'), "the form sits above the list");
});

test("the editor's manual forms stay where they were, so the Enter Manually mode still works", () => {
  assert.match(html, /<form id="experience-form">/);
  assert.match(html, /<form id="education-form">/);
  assert.match(html, /<form id="certification-form">/);
});

test("each inline form posts to its own endpoint and reloads its own list", () => {
  assert.match(loginJs, /function wireInlineAdd\(formId, submitId, errorId, endpoint, fallbackMessage, buildPayload, reload\)/);
  assert.match(loginJs, /authedFetch\(endpoint, \{\s*method: "POST"/);
  assert.match(loginJs, /wireInlineAdd\("role-add-form", "role-add-submit", "role-add-error", "\/api\/career\/experiences", "Couldn’t add that role\.", \(\) => \(\{[\s\S]*?\}\), loadExperiences\);/);
  assert.match(loginJs, /wireInlineAdd\("education-add-form", "education-add-submit", "education-add-error", "\/api\/career\/education", "Couldn’t add that education entry\.", \(\) => \(\{[\s\S]*?\}\), loadEducation\);/);
  assert.match(loginJs, /wireInlineAdd\("certification-add-form", "certification-add-submit", "certification-add-error", "\/api\/career\/certifications", "Couldn’t add that certification\.", \(\) => \(\{[\s\S]*?\}\), loadCertifications\);/);
});

test("the inline forms take the same fields as the editor's manual forms", () => {
  assert.match(loginJs, /title: inlineFieldValue\("role-add-title"\),\s*organization: inlineFieldValue\("role-add-organization"\),\s*location: inlineFieldValue\("role-add-location"\),\s*start_date: inlineFieldValue\("role-add-start"\),\s*end_date: inlineFieldValue\("role-add-end"\),\s*description: inlineFieldValue\("role-add-description"\)/);
  assert.match(loginJs, /institution: inlineFieldValue\("education-add-institution"\),\s*degree: inlineFieldValue\("education-add-degree"\),\s*field_of_study: inlineFieldValue\("education-add-field"\),\s*graduation_date: inlineFieldValue\("education-add-graduation"\)/);
  assert.match(loginJs, /name: inlineFieldValue\("certification-add-name"\),\s*issuer: inlineFieldValue\("certification-add-issuer"\),\s*date: inlineFieldValue\("certification-add-date"\)/);
});

test("the inline forms get the same bottom spacing as the Languages form", () => {
  assert.match(css, /body\.dashboard-v4 \.inline-add-form \{ margin-bottom: 0\.9rem; \}/);
});
