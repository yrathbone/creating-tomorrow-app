// My User ID: a card at the bottom of the dashboard, after Your Data. It shows the signed-in person's name, email and user ID,
// and can email a password code through the same Cognito flow as Forgot password on the sign-in page. The page needs a
// signed-in session, so this pins the markup and wiring in source.
// Run:  node --test backend/tests/frontend/*.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career");
const html = fs.readFileSync(path.join(FRONTEND, "login.html"), "utf8");
const loginJs = fs.readFileSync(path.join(FRONTEND, "login.js"), "utf8");
const myUserIdJs = fs.readFileSync(path.join(FRONTEND, "js", "myUserId.js"), "utf8");

test("My User ID is a card at the bottom of the dashboard, after Your Data", () => {
  assert.match(html, /<div class="card span-2 data-card" id="my-user-id-card">/);
  assert.match(html, /<h2>My User ID<\/h2>/);
  assert.ok(html.indexOf('id="your-data-card"') < html.indexOf('id="my-user-id-card"'), "the card sits after Your Data");
});

test("the card shows the name, email and user ID, and has the password code button", () => {
  assert.match(html, /<span id="my-user-id-name">/);
  assert.match(html, /<span id="my-user-id-email">/);
  assert.match(html, /<span id="my-user-id-number">/);
  assert.match(html, /<button type="button" id="my-user-id-code-btn" class="btn-secondary" disabled>Email me a password code<\/button>/);
  assert.match(html, /<script src="js\/myUserId\.js"><\/script>/);
  assert.ok(html.indexOf('js/profileBasics.js') < html.indexOf('js/myUserId.js'), "myUserId.js loads after profileBasics.js");
});

test("the dashboard loads My User ID after the profile basics", () => {
  assert.match(loginJs, /if \(typeof loadProfileBasics === "function"\) await loadProfileBasics\(\);\s*if \(typeof loadMyUserId === "function"\) await loadMyUserId\(\);/);
});

test("the name comes from the Career Profile, the email and user ID from /api/career/me", () => {
  assert.match(myUserIdJs, /profileBasics\.display_name/);
  assert.match(myUserIdJs, /authedFetch\("\/api\/career\/me"\)/);
  assert.match(myUserIdJs, /emailEl\.textContent = me\.email \|\| "Not available";/);
  assert.match(myUserIdJs, /numberEl\.textContent = String\(me\.id\);/);
});

test("the password code uses the same Cognito request as Forgot password, and says where to enter the code", () => {
  assert.match(myUserIdJs, /await requestPasswordReset\(myUserIdState\.email\);/);
  assert.match(myUserIdJs, /passwordResetMessage\(err\)/);
  assert.match(myUserIdJs, /Use it on the sign-in page, under Forgot password, to choose a new password\./);
  assert.ok(!/fetch\(|authedFetch\(["']\/api\/career\/(password|reset)/.test(myUserIdJs), "no server route for the code: Cognito sends it");
});
