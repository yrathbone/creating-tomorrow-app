// Synthetic browser check for account binding on the career dashboard (#509, #458).
// Loads the REAL frontend/career/login.html in Chromium. The Cognito SDK at its CDN URL is replaced by a fake that keeps the
// signed-in user in sessionStorage the way the real SDK does; the API is answered by this script. Fictional members only.
// No network beyond the local route handler: every other request is aborted and recorded.
// Run from the repository root, with Playwright and Chromium available:  node scripts/local-acceptance/account-binding-browser-check.cjs
// Prints one JSON object per scenario and width. Synthetic only: not a release gate and not a real sign-in.
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { offlineGuard, printGuardReport } = require("./offline-guard.cjs");
const guard = offlineGuard(null); // route-mocked check: nothing is forwarded (#600)

const REPO = process.argv[2] || path.join(__dirname, "..", "..");
const FRONTEND = path.join(REPO, "frontend");
// #601: the fixture page uses the canonical production origin, which the shipped Cognito table selects. Every request is route-mocked here,
// so nothing reaches that host. The origin is not added to the table, and no other origin is trusted.
const APP = "https://creatingtomorrow.net";
const APP_HOST = new URL(APP).hostname;
const CLIENT = "5rfhr0o7799aa41a5odrt9i9hd";
const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const NOTICE = /For your privacy/;

const FAKE_SDK = `
(function () {
  var PREFIX = "CognitoIdentityServiceProvider.${CLIENT}.";
  var store = window.sessionStorage;
  function b64u(o) { return btoa(JSON.stringify(o)).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, ""); }
  function sessionFor(username) {
    var sub = store.getItem(PREFIX + username + ".sub");
    var seq = Number(store.getItem(PREFIX + username + ".seq") || "1");
    var token = b64u({ alg: "RS256" }) + "." + b64u({ sub: sub, token_use: "access", seq: seq }) + ".sig";
    return { isValid: function () { return true; },
      getAccessToken: function () { return { getJwtToken: function () { return token; } }; },
      getIdToken: function () { return { getJwtToken: function () { return token; } }; },
      getRefreshToken: function () { return { getToken: function () { return "refresh-" + username; } }; } };
  }
  function CognitoUser(o) { this.u = o.Username; }
  function AuthenticationDetails(o) { this.o = o; }
  // (#568) A synthetic sign-in: the one synthetic password signs the named member in, and anything else is refused. No network.
  CognitoUser.prototype.authenticateUser = function (details, cb) {
    // The sign-in field is type=email, so the username is an address; the member name is its local part.
    var u = details.o.Username.replace(/@example\.invalid$/, "");
    if (details.o.Password !== "correct-password") return cb.onFailure(Object.assign(new Error("Incorrect username or password."), { code: "NotAuthorizedException" }));
    // (#569) fake.keepCurrent = "1" models a delayed SDK switch: the sign-in returns the member's session, but the SDK still names the previous member.
    if (store.getItem("fake.keepCurrent") !== "1") store.setItem(PREFIX + "LastAuthUser", u);
    cb.onSuccess(sessionFor(u));
  };
  CognitoUser.prototype.getSession = function (cb) {
    if (!store.getItem(PREFIX + this.u + ".sub")) return cb(new Error("No current user"), null);
    cb(null, sessionFor(this.u));
  };
  CognitoUser.prototype.refreshSession = function (rt, cb) {
    // The refresh resolves to whichever member the scenario names (or the same member when none is named).
    var next = store.getItem("fake.refreshTo") || this.u;
    var seq = Number(store.getItem(PREFIX + next + ".seq") || "1");
    store.setItem(PREFIX + next + ".seq", String(seq + 1));
    store.setItem(PREFIX + "LastAuthUser", next);
    cb(null, sessionFor(next));
  };
  CognitoUser.prototype.signOut = function (cb) { cb && cb(); };
  // The SDK's own accessor for the sign-in name (#518): the page records it when it binds to an account.
  CognitoUser.prototype.getUsername = function () { return this.u; };
  function CognitoUserPool() {}
  CognitoUserPool.prototype.getCurrentUser = function () {
    var u = store.getItem(PREFIX + "LastAuthUser");
    return u ? new CognitoUser({ Username: u }) : null;
  };
  function CognitoUserAttribute(o) { this.o = o; }
  window.AmazonCognitoIdentity = { CognitoUserPool: CognitoUserPool, CognitoUser: CognitoUser, CognitoUserAttribute: CognitoUserAttribute, AuthenticationDetails: AuthenticationDetails };
})();
`;

const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".json": "application/json",
  ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".webp": "image/webp" };

function sub(token) {
  try { return JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8")); } catch (e) { return {}; }
}

// One browser context per scenario, so each starts with its own sessionStorage.
async function runScenario(browser, name, width, scenario) {
  const context = await guard.newContext(browser, { viewport: { width, height: 900 } });
  const log = { api: [], external: [], pageErrors: [] };
  const seed = {
    user: scenario.seedUser || "member-a",
    signedOut: !!scenario.signedOut,
    refreshTo: scenario.refreshTo || null,
  };
  await context.addInitScript((s) => {
    const P = "CognitoIdentityServiceProvider." + "5rfhr0o7799aa41a5odrt9i9hd" + ".";
    if (!sessionStorage.getItem("seeded") && !s.signedOut) {
      sessionStorage.setItem(P + "LastAuthUser", s.user);
      sessionStorage.setItem(P + "member-a.sub", "aaaaaaaa-0000-4000-8000-00000000000a");
      sessionStorage.setItem(P + "member-a.seq", "1");
      sessionStorage.setItem(P + "member-b.sub", "bbbbbbbb-0000-4000-8000-00000000000b");
      sessionStorage.setItem(P + "member-b.seq", "1");
      sessionStorage.setItem("seeded", "1");
    }
    if (s.refreshTo) sessionStorage.setItem("fake.refreshTo", s.refreshTo); else sessionStorage.removeItem("fake.refreshTo");
    sessionStorage.setItem("loads", String(Number(sessionStorage.getItem("loads") || "0") + 1));
  }, seed);

  let me401Left = scenario.me401 || 0;
  await context.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.hostname === APP_HOST) {
      if (url.pathname.startsWith("/api/")) {
        const token = (req.headers()["authorization"] || "").replace(/^Bearer /, "");
        const claims = token ? sub(token) : {};
        log.api.push({ path: url.pathname, method: req.method(), sub: claims.sub || null, seq: claims.seq || null });
        if (url.pathname === "/api/career/me") {
          if (me401Left > 0) { me401Left -= 1; return route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ detail: "expired" }) }); }
          if (!token) return route.fulfill({ status: 401, contentType: "application/json", body: "{}" });
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: 1, email: "member@example.invalid", consent_given: false }) });
        }
        return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: "not stubbed in this check" }) });
      }
      if (url.pathname === "/career/login.html") {
        // The fake SDK has no published hash, so the integrity check on this one tag is removed for the check only.
        let html = fs.readFileSync(path.join(FRONTEND, "career", "login.html"), "utf8");
        html = html.replace(/ integrity="sha384-[^"]+"/, "");
        return route.fulfill({ status: 200, contentType: "text/html", body: html });
      }
      const file = path.join(FRONTEND, decodeURIComponent(url.pathname).replace(/\/$/, "/index.html"));
      if (file.startsWith(FRONTEND) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || "application/octet-stream", body: fs.readFileSync(file) });
      }
      return route.fulfill({ status: 404, contentType: "text/plain", body: "not found" });
    }
    if (url.hostname === "cdn.jsdelivr.net" && url.pathname.includes("amazon-cognito-identity")) {
      return route.fulfill({ status: 200, contentType: "application/javascript", body: FAKE_SDK });
    }
    log.external.push(url.hostname + url.pathname);
    return route.abort();
  });

  const page = await context.newPage();
  page.on("pageerror", (e) => log.pageErrors.push(String(e && e.message || e)));
  await page.goto(APP + "/career/login.html");
  const loads = async () => Number(await page.evaluate(() => sessionStorage.getItem("loads")));
  const shown = async (sel) => page.evaluate((s) => { const el = document.querySelector(s); return !!el && !el.hidden && el.offsetParent !== null; }, sel);
  const text = async (sel) => page.evaluate((s) => { const el = document.querySelector(s); return el ? el.textContent : ""; }, sel);
  // Waits until the page reports a state (a reload or a restore takes a moment).
  async function until(fn, ms = 15000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { if (await fn()) return true; } catch (e) { /* page is reloading */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    return false;
  }

  const result = { name, width, checks: {} };
  if (scenario.kind === "signed-out-keyboard") {
    // A signed-out visit: the sign-in form is shown, and Tab from the top of the page reaches a field or button inside it.
    result.checks.signInFormShown = await until(() => shown("#step-login"));
    let reached = false;
    for (let i = 0; i < 12 && !reached; i += 1) {
      await page.keyboard.press("Tab");
      reached = await page.evaluate(() => { const a = document.activeElement; const box = document.getElementById("step-login"); return !!a && !!box && box.contains(a); });
    }
    result.checks.keyboardReachesSignIn = reached;
  } else if (scenario.kind === "switch-or-stay") {
    // The member is on the consent step, then the same tab's sign-in changes (or does not), then the page comes back from back/forward.
    await until(() => shown("#step-consent"));
    if (scenario.switchTo) {
      await page.evaluate((to) => { sessionStorage.setItem("CognitoIdentityServiceProvider.5rfhr0o7799aa41a5odrt9i9hd.LastAuthUser", to); }, scenario.switchTo);
    }
    await page.evaluate(() => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })));
    result.checks.reloadedToLogin = await until(async () => (await loads()) >= 2 && (await shown("#step-login")));
    result.checks.noticeShown = scenario.switchTo ? await until(async () => NOTICE.test(await text("#login-error"))) : null;
    // Whatever the outcome, the page is not left hidden: a restored copy is shown again once its account is verified, or the page reloads.
    result.checks.mainShownAfterRestore = await until(async () => !(await page.evaluate(() => document.getElementById("main-content").hidden)));
    result.checks.loads = await loads();
  } else if (scenario.kind === "repeated-reload") {
    // (#568) A cross-account refresh has shown the notice. The page is then reloaded twice, and taken back and forward: each load shows the sign-in
    // form with the notice, sends no request, and never reaches B. A wrong password keeps the requirement. Only a deliberate sign-in as A is verified,
    // and only after it does a reload restore A.
    result.checks.noticeShown = await until(async () => NOTICE.test(await text("#login-error")) && (await shown("#step-login")));
    // A sign-in form that is not on screen (the page restored another state) is recorded as a failed check, not thrown.
    const signInTolerant = async (pw) => { try { await page.fill("#login-email", "member-a@example.invalid", { timeout: 5000 }); await page.fill("#login-password", pw, { timeout: 5000 }); await page.click("#login-btn", { timeout: 5000 }); } catch (e) { /* checked below */ } };
    const apiBefore = log.api.length;
    for (let i = 1; i <= 2; i += 1) {
      const before = await loads();
      await page.reload();
      result.checks[`reload${i}ShowsSignIn`] = await until(async () => (await loads()) > before && (await shown("#step-login")) && NOTICE.test(await text("#login-error")));
      await new Promise((r) => setTimeout(r, 400));
      result.checks[`reload${i}SentNothing`] = log.api.length === apiBefore;
    }
    const loadsBeforeBack = await loads();
    await page.evaluate(() => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })));
    await new Promise((r) => setTimeout(r, 400));
    result.checks.backForwardStaysSignedOut = (await loads()) === loadsBeforeBack && (await shown("#step-login")) && log.api.length === apiBefore;
    await signInTolerant("wrong-password");
    result.checks.wrongPasswordRefused = await until(async () => (await text("#login-error")).indexOf("Incorrect") >= 0);
    await page.reload();
    result.checks.reloadAfterFailedSignInShowsSignIn = await until(async () => (await shown("#step-login")) && NOTICE.test(await text("#login-error")));
    await new Promise((r) => setTimeout(r, 400));
    result.checks.failedSignInSentNothing = log.api.length === apiBefore;
    await signInTolerant("correct-password");
    result.checks.signInAsAShowsConsent = await until(() => shown("#step-consent"));
    result.checks.signInSentOnlyAsA = log.api.length > apiBefore && log.api.slice(apiBefore).every((c) => c.sub === A);
    await page.reload();
    result.checks.reloadAfterSignInRestoresA = await until(() => shown("#step-consent"));
    await new Promise((r) => setTimeout(r, 400));
    result.checks.noNoticeAfterSignIn = !NOTICE.test(await text("#login-error"));
    result.checks.neverSentToB = !log.api.some((c) => c.sub === B);
  } else if (scenario.kind === "delayed-switch") {
    // (#569) A cross-account refresh has shown the notice, so the requirement is set. The SDK then still names A (a delayed switch) while the person
    // signs in as B. That verification must not be sent as A, nor as B: the attempt is refused with nothing sent, and the page stays signed out. A reload
    // shows the same form, still sending nothing. Then the SDK names B, and a deliberate sign-in as B is verified as B.
    result.checks.noticeShown = await until(async () => NOTICE.test(await text("#login-error")) && (await shown("#step-login")));
    await page.evaluate(() => {
      sessionStorage.setItem("fake.keepCurrent", "1");
      sessionStorage.setItem("CognitoIdentityServiceProvider.5rfhr0o7799aa41a5odrt9i9hd.LastAuthUser", "member-a");
    });
    const apiBefore = log.api.length;
    const signInAs = async (email, pw) => { try { await page.fill("#login-email", email, { timeout: 5000 }); await page.fill("#login-password", pw, { timeout: 5000 }); await page.click("#login-btn", { timeout: 5000 }); } catch (e) { /* checked below */ } };
    await signInAs("member-b@example.invalid", "correct-password");
    await new Promise((r) => setTimeout(r, 800));
    result.checks.refusedWithNothingSent = log.api.length === apiBefore;
    result.checks.stillSignedOut = await shown("#step-login") && !(await shown("#step-consent"));
    const loadsBeforeReload = await loads();
    await page.reload();
    result.checks.reloadShowsSignIn = await until(async () => (await loads()) > loadsBeforeReload && (await shown("#step-login")) && NOTICE.test(await text("#login-error")));
    await new Promise((r) => setTimeout(r, 400));
    result.checks.reloadSentNothing = log.api.length === apiBefore;
    await page.evaluate(() => sessionStorage.setItem("fake.keepCurrent", "0"));
    await signInAs("member-b@example.invalid", "correct-password");
    result.checks.signInAsBShowsConsent = await until(() => shown("#step-consent"));
    result.checks.signInSentOnlyAsB = log.api.length > apiBefore && log.api.slice(apiBefore).every((c) => c.sub === B);
  } else {
    // Restored session: the first call to /api/career/me decides the outcome.
    if (scenario.expectNotice) {
      result.checks.noticeShown = await until(async () => NOTICE.test(await text("#login-error")) && (await shown("#step-login")));
    } else {
      result.checks.consentShown = await until(() => shown("#step-consent"));
    }
    result.checks.loads = await loads();
  }
  await new Promise((r) => setTimeout(r, 400));
  result.checks.loads = await loads();
  result.checks.noHorizontalScroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  result.api = log.api.filter((c) => c.path === "/api/career/me").map((c) => ({ sub: c.sub === A ? "A" : c.sub === B ? "B" : c.sub, seq: c.seq }));
  result.sentToB = log.api.some((c) => c.sub === B);
  result.external = log.external;
  result.pageErrors = log.pageErrors;
  await context.close();
  return result;
}

(async () => {
  await guard.start();
  const browser = await chromium.launch(guard.launchOptions());
  const out = [];
  const scenarios = [
    { name: "P1 cross-account refresh fails closed", seedUser: "member-a", refreshTo: "member-b", me401: 1, expectNotice: true },
    { name: "same-account refresh recovers (control)", seedUser: "member-a", refreshTo: null, me401: 1 },
    { name: "back/forward after a switch of account reloads", kind: "switch-or-stay", seedUser: "member-a", switchTo: "member-b" },
    { name: "back/forward with the same account stays (control)", kind: "switch-or-stay", seedUser: "member-a", switchTo: null },
    { name: "signed-out: sign-in form shown and reachable by keyboard", kind: "signed-out-keyboard", signedOut: true },
    { name: "#568 repeated reloads after a switch stay signed out; a wrong password keeps it; a deliberate sign-in as A restores A", kind: "repeated-reload", seedUser: "member-a", refreshTo: "member-b", me401: 1 },
    { name: "#569 deliberate sign-in as B while the SDK still holds A: nothing sent, still signed out; a verified sign-in as B then restores B", kind: "delayed-switch", seedUser: "member-a", refreshTo: "member-b", me401: 1 },
  ];
  for (const width of [320, 390, 768, 1280]) {
    for (const s of scenarios) {
      out.push(await runScenario(browser, s.name, width, s));
    }
  }
  await browser.close();
  if (!printGuardReport(guard, "offline guard")) process.exitCode = 1;
  await guard.close();
  await browser.close();
  console.log(JSON.stringify(out, null, 2));
})().catch((e) => { console.error(e); process.exit(1); });
