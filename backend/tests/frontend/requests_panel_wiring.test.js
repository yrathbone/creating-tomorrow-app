// Requests panel wiring (#609, A2 first flow): source checks on the real dashboard files. The owner comes from the existing /api/career/me path,
// the lock and sign-out paths forget the tracked requests, the general resume build is the one tracked operation and it starts right before
// its request, the panel uses only textContent and never moves focus, and the styles follow the no-bold rule. Offline and synthetic.
// Run:  node --test backend/tests/frontend/requests_panel_wiring.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (...p) => fs.readFileSync(path.join(ROOT, "frontend", "career", ...p), "utf8");
const loginHtml = read("login.html");
const loginJs = read("login.js");
const myUserIdJs = read("js", "myUserId.js");
const generalResumeJs = read("js", "generalResume.js");
const requestsPanelJs = read("js", "requestsPanel.js");
const requestStatusJs = read("js", "requestStatus.js");
const dashboardCss = read("dashboard-v8.css");

function count(source, needle) {
  return source.split(needle).length - 1;
}

test("the panel markup is hidden by default, collapsed, and labelled by its disclosure button", () => {
  assert.match(loginHtml, /<div class="card span-2 requests-card" id="requests-card" hidden>/);
  assert.match(loginHtml, /<button type="button" id="requests-toggle" class="requests-toggle" aria-expanded="false" aria-controls="requests-region">/);
  assert.match(loginHtml, /<div id="requests-region" class="requests-region" hidden>/);
  for (const id of ["requests-list-active", "requests-list-attention", "requests-list-ready", "requests-empty-active", "requests-empty-attention", "requests-empty-ready"]) {
    assert.strictEqual(count(loginHtml, `id="${id}"`), 1, "one element: " + id);
  }
  for (const h of ["requests-h-active", "requests-h-attention", "requests-h-ready"]) assert.strictEqual(count(loginHtml, `id="${h}"`), 1, h);
  assert.doesNotMatch(loginHtml.slice(loginHtml.indexOf('id="requests-card"'), loginHtml.indexOf('id="general-resume-card"')), /aria-live|role="alert"|role="status"/, "the panel has no live region of its own");
});

test("the registry and the panel load in order, before the scripts that use them, and after their markup", () => {
  const at = (src) => loginHtml.indexOf(src);
  assert.ok(at('<script src="js/requestStatus.js"></script>') > 0);
  assert.ok(at('<script src="js/requestStatus.js"></script>') < at('<script src="js/myUserId.js"></script>'), "the registry before the owner hook");
  assert.ok(at('<script src="js/requestStatus.js"></script>') < at('<script src="js/generalResume.js"></script>'), "the registry before the build");
  assert.ok(at('<script src="js/generalResume.js"></script>') < at('<script src="js/requestsPanel.js"></script>'), "the panel after the build's helpers are defined");
  assert.ok(loginHtml.indexOf('id="requests-card"') < loginHtml.indexOf("</main>"), "the panel sits inside the dashboard");
});

test("the verified owner comes from the existing /api/career/me path, and a failed check clears the tracked requests", () => {
  const start = myUserIdJs.indexOf("async function loadMyUserId()");
  const body = myUserIdJs.slice(start, myUserIdJs.indexOf("const myUserIdCodeBtn"));
  const meAt = body.indexOf('authedFetch("/api/career/me")');
  const setAt = body.indexOf("CTRequestStatus.setOwner(me.id)");
  assert.ok(meAt > 0 && setAt > meAt, "the owner is set only after /me answers");
  assert.ok(body.indexOf("const me = await res.json();") < setAt, "after the body is read");
  const catchAt = body.indexOf("} catch (err) {");
  assert.ok(body.indexOf("CTRequestStatus.clear()", catchAt) > catchAt, "a failed check clears the tracked requests");
  assert.strictEqual(count(myUserIdJs, "CTRequestStatus.setOwner("), 1);
});

test("every lock, fail-closed and sign-out path forgets the tracked requests through announcePageLocked", () => {
  const fn = loginJs.slice(loginJs.indexOf("function announcePageLocked()"), loginJs.indexOf("function announcePageLocked()") + 500);
  assert.match(fn, /CTRequestStatus\.clear\(\)/);
  assert.match(fn, /CTRequestsPanel\.render\(\)/);
  const callers = ["function endSessionAndShowLogin(", "function failClosedOnAccountChange(", "function failClosedUnreadableAccount(", "function lockPageWithoutReload(", 'getElementById("nav-signout").addEventListener'];
  for (const c of callers) {
    const at = loginJs.indexOf(c);
    assert.ok(at > 0, "present: " + c);
    const next = loginJs.indexOf("\n}", at);
    const bodyText = loginJs.slice(at, next > at ? next : at + 1200);
    const usesLock = /announcePageLocked\(\)/.test(bodyText) || /endSessionAndShowLogin\(/.test(bodyText) || /lockPageWithoutReload\(\)/.test(bodyText) || /signOutCurrentUser/.test(bodyText);
    assert.ok(usesLock, "the path reaches the single lock hook: " + c);
  }
});

test("the general resume build is the only tracked operation: it starts once, immediately before its request, and settles from its answer", () => {
  assert.strictEqual(count(generalResumeJs, 'registry.start("general-build")'), 1, "started in one place only");
  assert.strictEqual(count(generalResumeJs, 'authedFetch("/api/career/build-general-resume"'), 1, "one request");
  const trackAt = generalResumeJs.indexOf("const begun = beginGeneralBuild();");
  const reqAt = generalResumeJs.indexOf('authedFetch("/api/career/build-general-resume"');
  assert.ok(trackAt > 0 && trackAt < reqAt, "the start comes before the request");
  assert.ok(generalResumeJs.indexOf("if (!isCurrentGeneralBuild(intent)) {") > reqAt, "a stale answer is checked after the request");
  assert.strictEqual(count(generalResumeJs, "settleGeneralBuild(intent, status, body)"), 3, "the definition, the stale path and the current path");
  assert.strictEqual(count(generalResumeJs, "if (!isCurrentGeneralBuild(intent)) {"), 1, "one check decides whether an answer may change the page");
  assert.strictEqual(count(generalResumeJs, "/api/career/build-general-resume"), 1, "no retry of the request");
  assert.doesNotMatch(generalResumeJs, /\bretry\b/i);
});

test("(#610) a registry failure or a duplicate refuses the build: nothing is sent untracked, and settling touches only the build's own record", () => {
  const begin = generalResumeJs.slice(generalResumeJs.indexOf("function beginGeneralBuild()"), generalResumeJs.indexOf("function settleGeneralBuild("));
  assert.match(begin, /registry\.hasActive\("general-build"\)/, "a duplicate is refused before anything starts");
  assert.match(begin, /try \{[\s\S]*registry\.start\("general-build"\)[\s\S]*\} catch \(err\)[\s\S]*return \{ refused: "registry" \}/);
  assert.match(begin, /if \(owner === null\) return \{ refused: "unverified" \};/, "an unverified account sends nothing");
  const settle = generalResumeJs.slice(generalResumeJs.indexOf("function settleGeneralBuild("), generalResumeJs.indexOf("function settleFailedGeneralBuild("));
  assert.match(settle, /try \{[\s\S]*CTRequestStatus\.settle\(intent\.tracked[\s\S]*\} catch \(err\)/);
  assert.match(settle, /renderRequestsPanel\(\)/);
});

test("the panel is built with textContent only: no HTML sinks, no focus moves, no live region, no storage, no network", () => {
  assert.doesNotMatch(requestsPanelJs, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  assert.doesNotMatch(requestsPanelJs, /\.focus\(|aria-live|role=|localStorage|sessionStorage|fetch\(/);
  assert.match(requestsPanelJs, /textContent/);
  assert.match(requestsPanelJs, /if \(!g\.CTRequestStatus \|\| g\.CTRequestStatus\.currentOwner\(\) === null\) return false;/, "no owner, no panel");
  assert.match(requestsPanelJs, /typeof g\.pageIsLocked === "function" && g\.pageIsLocked\(\)/, "a locked page shows no panel");
});

test("the panel reads only the registry summary, and the registry alone decides what a state means", () => {
  assert.match(requestsPanelJs, /g\.CTRequestStatus\.summary\(\)/);
  assert.doesNotMatch(requestsPanelJs, /CTRequestStatus\.settle|CTRequestStatus\.start/);
  assert.match(requestStatusJs, /uncertain: "We couldn’t confirm whether your changes were saved\."/);
});

test("the styles follow the dashboard rules: existing tokens, a 44px disclosure target, and no bold", () => {
  const rules = dashboardCss.slice(dashboardCss.indexOf(".requests-card"));
  assert.match(rules, /\.requests-toggle \{[^}]*min-height: 44px/);
  assert.match(rules, /\.requests-toggle:focus-visible \{ outline: 3px solid var\(--v4-blue\)/);
  assert.doesNotMatch(rules.slice(0, rules.indexOf("\n\n") > 0 ? rules.indexOf("\n\n") : rules.length), /font-weight:\s*[5-9]00/);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,6}\b/, "no new colors: the tokens only");
});

test("the uncertain wording never promises a check control, and no retry or check button exists in the panel", () => {
  assert.doesNotMatch(loginHtml, /requests-[a-z-]*(check|retry)/i);
  assert.doesNotMatch(requestsPanelJs, /Check status|Retry|Check Status/i);
});
