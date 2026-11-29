// The profile work: the links in the resume header (the same rule as the server), the editor's Save, Cancel and toggle,
// the two mode buttons, the progress status on its own line, and the matching styles. Static checks and a VM check.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), "utf8");
const html = read("career", "login.html");
const css = read("career", "dashboard-v8.css");
const loginJs = read("career", "login.js");
const profileJs = read("career", "js", "profileBasics.js");

function loadProfileBasics() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(profileJs, sandbox);
  return sandbox;
}

test("the resume header line is the contact line with each link shown without its https://, once", () => {
  const s = loadProfileBasics();
  const text = (basics) => vm.runInContext("headerContactText(" + JSON.stringify(basics) + ")", s);
  assert.strictEqual(
    text({ contact_line: "London | ada@example.com", links: [{ url: "https://linkedin.com/in/ada" }, { url: "https://github.com/ada/" }] }),
    "London | ada@example.com | linkedin.com/in/ada | github.com/ada",
  );
  assert.strictEqual(text({ contact_line: "London | linkedin.com/in/ada", links: [{ url: "https://linkedin.com/in/ada" }] }), "London | linkedin.com/in/ada");
  assert.strictEqual(text({ contact_line: null, links: [{ url: "https://github.com/ada" }] }), "github.com/ada");
  assert.strictEqual(text({ contact_line: null, links: [] }), null);
});

test("the header form offers links with a kind, a name only for Other, an address, and Remove, up to five", () => {
  assert.match(html, /<div id="profile-links-list"><\/div>|<div id="profile-links-list"><\/div>/);
  assert.match(html, /<button type="button" id="profile-link-add-btn" class="btn-green">Add a link<\/button>/);
  assert.match(profileJs, /const MAX_PROFILE_LINKS = 5;/);
  assert.match(profileJs, /\["other", "Other"\]/);
  assert.match(profileJs, /label\.hidden = kind\.value !== "other"/);
  assert.match(profileJs, /filter\(\(link\) => link\.url\.trim\(\)\)/);
});

test("the strip shows the whole contact line and the links as small links, and the progress sits in the strip row beside the name", () => {
  assert.match(html, /<span class="cp-links" id="cp-links" hidden><\/span>/);
  assert.match(css, /body\.chrome-v6\.dashboard-v4 #cp-contact \{ white-space: normal; overflow: visible;/);
  const row = html.indexOf('class="cp-row"');
  const name = html.indexOf('id="cp-name"');
  const progress = html.indexOf('id="career-progress"');
  const form = html.indexOf('id="profile-basics-form"');
  assert.ok(row > 0 && name > row && progress > name && form > progress, "the progress block sits in the strip row, after the name, and before the header form");
  assert.match(css, /body\.chrome-v6\.dashboard-v4 \.cp-status \.mc-progress \{ grid-column: 3; grid-row: 1;/);
  assert.match(read("career", "js", "dashboardVisuals.js"), /document\.getElementById\("cp-links"\)/);
});

test("Save and Cancel sit in the editor's top header, and both have the same size as the resume header's", () => {
  assert.match(html, /<div class="editor-head">\s*<h2>Add to My Career Profile<\/h2>\s*<div class="editor-head-actions">\s*<button type="button" id="editor-save-btn" class="btn-primary">Save<\/button>\s*<button type="button" id="editor-cancel-btn" class="btn-secondary">Cancel<\/button>/);
  assert.match(css, /body\.chrome-v6\.dashboard-v4 \.mc-identity-actions button,\s*body\.chrome-v6\.dashboard-v4 \.editor-head-actions button \{ min-width: 8\.5rem; min-height: 46px;/);
});

test("Enter Manually and Upload My Resume are two colours, with the capitals", () => {
  assert.match(html, /<button type="button" id="mode-manual-btn" class="btn-gold">Enter Manually<\/button>/);
  assert.match(html, /<button type="button" id="mode-resume-btn" class="btn-secondary">Upload My Resume<\/button>/);
  assert.match(html, /<h3 id="resume-upload-heading">Upload Your Resume<\/h3>/);
});

test("Manage Your Experience closes the editor when it is pressed again, and Cancel and Save are wired", () => {
  assert.match(loginJs, /function closeCareerEditor\(clearUnsaved\)/);
  assert.match(loginJs, /document\.getElementById\("upload-resume-btn"\)\.addEventListener\("click", \(\) => \{\s*if \(careerEditorIsOpen\(\)\) \{/);
  assert.match(loginJs, /document\.getElementById\("editor-cancel-btn"\)\.addEventListener\("click", \(\) => closeCareerEditor\(true\)\);/);
  assert.match(loginJs, /filled\.requestSubmit\(\);/);
  assert.match(loginJs, /\["experience-form", "education-form", "certification-form", "skill-form", "resume-upload-form"\]/);
});

test("the new styles use tokens only: no hex, no font family", () => {
  const added = css.slice(css.indexOf("The editor: its top header"));
  assert.ok(added.length > 500, "found the block");
  assert.ok(!/#[0-9a-fA-F]{3,6}\b/.test(added), "no hex colours");
  assert.ok(!/font-family/.test(added), "no font family");
});
