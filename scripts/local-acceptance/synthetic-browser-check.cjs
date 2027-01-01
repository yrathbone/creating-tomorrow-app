// Synthetic signed-in browser check for the local acceptance harness (review only, #508).
//
// For each width (320, 390, 768, 1280) it runs, in fresh browser contexts:
//  - a signed-out visit: the sign-in page loads the approved Cognito SDK from the harness and the SDK global resolves,
//    and the dashboard stays hidden;
//  - a signed-in visit for synthetic member A and for synthetic member B: the SDK global resolves, the dashboard appears,
//    the page shows that member's own profile count (A: 1 role, B: 0 roles), there is no horizontal scrolling, and no page
//    or console error occurs. API answers must be 200, except the one known 404 for member B (the harness allows the
//    opportunities feature for member A only).
// Every request must go to the harness origin. Nothing else is contacted, and no paid service is called.
//
// Prerequisites: the harness is running (see README.md in this folder), the 'playwright' package, and a Chromium it can launch.
// Optional environment: CT_BASE (default http://127.0.0.1:8765; must be a loopback address), CT_CHROMIUM (Chromium executable).
// Output: one JSON line per check and a summary line. Exit status 0 only when every check passes.
'use strict';

const { chromium } = require('playwright');
const { offlineGuard, printGuardReport } = require("./offline-guard.cjs");

const BASE = process.env.CT_BASE || 'http://127.0.0.1:8765';
const ORIGIN = new URL(BASE);
const guard = offlineGuard(BASE); // every browser request is allowed only to ORIGIN (#600)
const WIDTHS = [320, 390, 768, 1280];
const EXPECTED_ROLES = { a: '1', b: '0' };
const ALLOWED_NON_200 = { b: new Set(['404 /api/career/opportunities']) };
// The browser reports that same gated 404 as a console error. Only this exact message from this exact URL is excepted.
const KNOWN_GATED_404_PATH = { b: '/api/career/opportunities' };

const results = [];
const failures = [];

function record(name, ok, detail) {
  const row = { check: name, ok: Boolean(ok) };
  if (detail !== undefined) row.detail = detail;
  results.push(row);
  if (!ok) failures.push(name);
  console.log(JSON.stringify(row));
}

function watch(page, sink) {
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol === 'data:' || u.protocol === 'blob:') return;
    sink.hosts.add(u.host);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') sink.consoleErrors.push({ text: msg.text(), url: (msg.location() || {}).url || '' });
  });
  page.on('pageerror', (e) => sink.pageErrors.push(e.message));
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/')) sink.apiStatuses.add(`${r.status()} ${u.pathname}`);
  });
}

function newSink() {
  return { hosts: new Set(), consoleErrors: [], pageErrors: [], apiStatuses: new Set() };
}

async function signedOutVisit(browser, width) {
  const label = `signed-out @${width}px`;
  const ctx = await guard.newContext(browser, { viewport: { width, height: 900 } });
  const page = await ctx.newPage();
  const sink = newSink();
  watch(page, sink);
  try {
    await page.goto(`${BASE}/career/login.html`);
    await page.waitForFunction(() => typeof window.AmazonCognitoIdentity !== 'undefined', null, { timeout: 20000 });
    const sdkType = await page.evaluate(() => typeof window.AmazonCognitoIdentity);
    record(`${label}: SDK global resolves from the harness copy`, sdkType === 'object', { sdkType });
    const hidden = await page.evaluate(() => document.getElementById('step-profile')?.hidden);
    record(`${label}: dashboard stays hidden`, hidden === true, { hidden });
    const external = [...sink.hosts].filter((h) => h !== ORIGIN.host);
    record(`${label}: every request stays on the harness origin`, external.length === 0, { hosts: [...sink.hosts] });
    record(`${label}: no page or console error`, sink.pageErrors.length === 0 && sink.consoleErrors.length === 0,
      { pageErrors: sink.pageErrors, consoleErrors: sink.consoleErrors.slice(0, 5) });
  } catch (e) {
    record(`${label}: completed without error`, false, { error: String(e.message).slice(0, 200) });
  } finally {
    await ctx.close();
  }
}

async function signedInVisit(browser, member, width) {
  const label = `member ${member.toUpperCase()} @${width}px`;
  const ctx = await guard.newContext(browser, { viewport: { width, height: 900 } });
  const page = await ctx.newPage();
  const sink = newSink();
  watch(page, sink);
  try {
    await page.goto(`${BASE}/__harness/signin?member=${member}`);
    await page.waitForURL('**/career/login.html', { timeout: 20000 });
    await page.waitForFunction(() => typeof window.AmazonCognitoIdentity !== 'undefined', null, { timeout: 20000 });
    const sdkType = await page.evaluate(() => typeof window.AmazonCognitoIdentity);
    record(`${label}: SDK global resolves from the harness copy`, sdkType === 'object', { sdkType });
    const shown = await page.waitForFunction(() => {
      const s = document.getElementById('step-profile');
      return Boolean(s) && !s.hidden;
    }, null, { timeout: 25000 }).then(() => true, () => false);
    record(`${label}: signed-in dashboard is shown`, shown);
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(1000);
    const text = await page.evaluate(() => document.body.innerText);
    const roles = (text.match(/My Career Profile\s+(\d+)\s+Roles?\b/) || [])[1];
    record(`${label}: shows this member's own profile (${EXPECTED_ROLES[member]} roles)`, roles === EXPECTED_ROLES[member], { roles });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    record(`${label}: no horizontal scrolling`, overflow <= 1, { overflowPx: overflow });
    const external = [...sink.hosts].filter((h) => h !== ORIGIN.host);
    record(`${label}: every request stays on the harness origin`, external.length === 0, { hosts: [...sink.hosts] });
    const gated = KNOWN_GATED_404_PATH[member];
    const unexplained = sink.consoleErrors.filter((e) => !(gated && e.text.includes('status of 404') && e.url.endsWith(gated)));
    record(`${label}: no page or console error (only the known gated 404 is excepted)`,
      sink.pageErrors.length === 0 && unexplained.length === 0,
      { pageErrors: sink.pageErrors, consoleErrors: unexplained.slice(0, 5) });
    const allowed = ALLOWED_NON_200[member] || new Set();
    const unexpected = [...sink.apiStatuses].filter((s) => !s.startsWith('200 ') && !allowed.has(s));
    record(`${label}: API answers are 200 (only the known gated 404 is excepted)`, unexpected.length === 0, { unexpected });
  } catch (e) {
    record(`${label}: completed without error`, false, { error: String(e.message).slice(0, 200) });
  } finally {
    await ctx.close();
  }
}

(async () => {
  if (!['127.0.0.1', 'localhost'].includes(ORIGIN.hostname)) {
    throw new Error(`CT_BASE must be a loopback address; got ${ORIGIN.hostname}`);
  }
  const launchOptions = { headless: true };
  if (process.env.CT_CHROMIUM) launchOptions.executablePath = process.env.CT_CHROMIUM;
  await guard.start();
  const browser = await chromium.launch(guard.launchOptions(launchOptions));
  try {
    for (const width of WIDTHS) {
      await signedOutVisit(browser, width);
      await signedInVisit(browser, 'a', width);
      await signedInVisit(browser, 'b', width);
    }
  } finally {
    await browser.close();
  }
  if (!printGuardReport(guard, "offline guard")) failures.push("offline guard: a request left the allowed origin, a WebSocket was attempted, or a network attempt was denied");
  await guard.close();
  console.log(JSON.stringify({ summary: { base: ORIGIN.origin, widths: WIDTHS, checks: results.length, failed: failures.length } }));
  process.exitCode = failures.length ? 1 : 0;
})().catch((e) => {
  console.error(JSON.stringify({ fatal: String(e.message).slice(0, 300) }));
  process.exitCode = 1;
});
