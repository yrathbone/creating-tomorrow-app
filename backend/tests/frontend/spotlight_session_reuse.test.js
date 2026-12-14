// Refine My LinkedIn (spotlight.html): the Build and Compare sections reuse a valid session already in this browser tab (the
// sign-in library's tab-scoped session, career/js/auth.js), so the person does not type their password again. The page
// needs a signed-in session for these sections, so this pins the markup and the wiring in source.
// Run:  node --test backend/tests/frontend/*.test.js
// Behavior (sign-in reuse, expiry, account switch, history restore, double click) is checked in a real browser with fictional
// fixtures; that run is recorded in the pull request, not here.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const html = fs.readFileSync(path.join(FRONTEND, "spotlight.html"), "utf8");
const js = fs.readFileSync(path.join(FRONTEND, "spotlight.js"), "utf8");
// The same source with line comments removed, for checks about what the code does (comments may name things it does not do).
const code = js.replace(/^\s*\/\/.*$/gm, "");

// Returns the source of one named function (up to the next top-level function or section comment).
function fnBody(name) {
  const start = js.indexOf(`function ${name}(`) >= 0 ? js.indexOf(`function ${name}(`) : js.indexOf(`async function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = js.indexOf("\nfunction ", start + 10);
  const nextAsync = js.indexOf("\nasync function ", start + 10);
  const nextSection = js.indexOf("\n// --- ", start + 10);
  const ends = [next, nextAsync, nextSection].filter((i) => i > 0);
  return js.slice(start, ends.length ? Math.min(...ends) : js.length);
}

test("Compare has an explicit action for a valid session, and the sign-in form stays as the fallback", () => {
  assert.match(html, /<button type="button" id="compare-run-btn" class="btn-green" hidden>Compare with my Career Profile<\/button>/);
  assert.match(html, /<form id="compare-signin-form">/);
  assert.match(js, /document\.getElementById\("compare-run-btn"\)\.addEventListener\("click", compareWithSessionInTab\);/);
});

test("opening Build or checking a session makes no profile, AI, or other network call", () => {
  assert.ok(!/fetch\(/.test(fnBody("refreshBuildControls")), "refreshBuildControls does not fetch");
  assert.ok(!/fetch\(/.test(fnBody("refreshCompareControls")), "refreshCompareControls does not fetch");
  assert.ok(!/fetch\(/.test(fnBody("currentSpotlightSession")), "currentSpotlightSession does not fetch");
  assert.ok(!/fetch\(/.test(fnBody("setBuildSignedIn")) && !/fetch\(/.test(fnBody("setCompareSignedIn")));
});

test("the comparison runs only on an explicit click or a sign-in submit, never from the check that shows the controls", () => {
  const callSites = js.match(/await runCompare\(/g) || [];
  assert.strictEqual(callSites.length, 2, "two call sites: the Compare action and the sign-in form submit");
  assert.ok(/async function compareWithSessionInTab\(\) \{[\s\S]*?await runCompare\(session\.token, session\.sub\);/.test(js));
  assert.ok(!/refreshCompareControls[\s\S]{0,200}runCompare/.test(js.slice(js.indexOf("async function refreshCompareControls"))), "the check never calls runCompare");
});

test("the session is re-checked at the moment of each action, and the token is taken from that check", () => {
  assert.match(fnBody("compareWithSessionInTab"), /const session = await currentSpotlightSession\(\);/);
  assert.match(js, /document\.getElementById\("build-run-btn"\)\.addEventListener\("click", async \(\) => \{[\s\S]*?const session = await currentSpotlightSession\(\);[\s\S]*?Authorization: "Bearer " \+ session\.token/);
  assert.ok(!/buildToken/.test(js), "no page-level build token is kept");
  assert.match(fnBody("sessionForAddition"), /const session = await currentSpotlightSession\(\);/);
});

test("no password, token, or account detail is written to browser storage, cookies, or the URL", () => {
  assert.ok(!/localStorage|sessionStorage|document\.cookie|\.setItem\(|history\.(push|replace)State|location\.hash|location\.search/.test(code), "spotlight.js writes nothing to storage or the URL");
  assert.ok(!/compareToken/.test(js), "no shared compare token is kept any more");
  assert.ok(!/forceRefreshSession|refreshSession/.test(js), "no automatic token refresh or retry in this page");
});

test("no write is retried automatically: a 401 on an action ends the session in the UI and is not sent again", () => {
  const runCmp = fnBody("runCompare");
  assert.equal((runCmp.match(/await fetch\(/g) || []).length, 1, "runCompare sends one request");
  assert.match(runCmp, /if \(res\.status === 401\) throw sessionError\("SESSION_ENDED", SESSION_ENDED_MESSAGE\);/);
  for (const id of ["roles-add-btn", "add-btn"]) {
    assert.ok(js.includes(`document.getElementById("compare-${id}").addEventListener("click"`), id);
  }
  assert.ok(!/for \(let attempt|retry|retries/i.test(js), "no retry loop");
});

test("late responses from before the page cleared its private output are dropped, not shown", () => {
  assert.match(fnBody("runCompare"), /const epoch = privateEpoch;[\s\S]*?if \(epoch !== privateEpoch\) return;[\s\S]*?compareAccount = sub;/);
  assert.match(js, /epoch = privateEpoch;[\s\S]*?const res = await fetch\("\/api\/career\/linkedin-build"/);
  assert.match(js, /if \(epoch !== privateEpoch\) return; \/\/ the page cleared its private output while this was waiting: drop the reply/);
});

test("a different account clears the previous account's output, and additions must come from the account that was compared", () => {
  assert.match(fnBody("noteAccount"), /if \(knownAccount !== null && knownAccount !== sub\) resetForAccountChange\(\);/);
  assert.ok(!/activeAccount/.test(js), "the old activeAccount name is gone");
  assert.match(fnBody("sessionForAddition"), /if \(session\.sub !== compareAccount\) throw sessionError\("ACCOUNT_CHANGED", ACCOUNT_CHANGED_MESSAGE\);/);
  const clear = fnBody("clearPrivateOutput");
  for (const id of ["compare-password", "build-password", "build-resume-input", "build-results"]) {
    assert.ok(clear.includes(id), `clearPrivateOutput handles ${id}`);
  }
  assert.match(clear, /privateEpoch \+= 1;/);
});

test("history restore clears the review and private output, then checks the session again", () => {
  assert.match(js, /window\.addEventListener\("pageshow", \(e\) => \{\s*clearReviewPage\(\);\s*if \(!e\.persisted\) return;\s*refreshBuildControls\(\);\s*refreshCompareControls\(\);\s*\}\);/);
  assert.match(js, /window\.addEventListener\("pagehide", \(e\) => \{\s*if \(e\.persisted\) clearReviewPage\(\);\s*\}\);/);
});

test("the review stays anonymous: finishing a review only checks the session and never requires one", () => {
  const handler = js.slice(js.indexOf('reviewBtn.addEventListener("click"'), js.indexOf("// --- Rendering results"));
  assert.match(handler, /stepResults\.hidden = false;\s*refreshCompareControls\(\);/);
  assert.ok(!/getValidSession|signIn\(/.test(handler), "the review request does not touch the session");
});

test("the invitation first-sign-in case is not treated as a session", () => {
  assert.match(js, /if \(result\.newPasswordRequired\) throw sessionError\("NEW_PASSWORD", "Couldn’t sign in or compare\. Please try again\."\);/);
  assert.match(js, /if \(result\.newPasswordRequired\) throw sessionError\("NEW_PASSWORD", "Couldn’t sign in\. Please try again\."\);/);
});
