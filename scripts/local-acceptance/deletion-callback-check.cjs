// Held deletion callback in the real dashboard (#512). Review only, synthetic members only, no real Cognito.
//
// Runs against the LOCAL acceptance harness (backend/tests/harness/local_signed_in.py, loopback only), which serves the real
// login.html, the real amazon-cognito-identity-js 6.3.20 copy and the real API. Member A signs in, opens "Delete my data and
// account" with the keyboard, types DELETE and presses the final button. The server call is answered locally (synthetic). The
// sign-in service's DeleteUser request is HELD in the browser: it is never sent anywhere. While it is held, member B signs in
// in the same tab (B's real harness session keys are written, as the SDK would write them). Then DeleteUser is answered as a
// success for A. Expected: B's keys and sign-in pointer are kept, A's keys are removed, the page reports A's account deleted,
// and after a reload the tab shows B's own dashboard again.
//
// Usage (harness running, Playwright and Chromium available):
//   CT_BASE=http://127.0.0.1:8765 node scripts/local-acceptance/deletion-callback-check.cjs
// Optional: CT_OUT (screenshot folder, default: none), CT_CHROMIUM (Chromium executable).
// Output: one JSON line per width and a summary line. Exit status 0 only when every check passes.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { offlineGuard, printGuardReport } = require("./offline-guard.cjs");

const BASE = process.env.CT_BASE || 'http://127.0.0.1:8765';
const ORIGIN = new URL(BASE);
const guard = offlineGuard(BASE); // every browser request is allowed only to ORIGIN (#600)
if (!['127.0.0.1', 'localhost'].includes(ORIGIN.hostname)) throw new Error('CT_BASE must be a loopback address');
const OUT = process.env.CT_OUT || '';
const WIDTHS = process.env.CT_WIDTHS ? process.env.CT_WIDTHS.split(',').map(Number) : [320, 390, 768, 1280];
const A = 'synthetic-member-a';
const B = 'synthetic-member-b';
const KEY_ROOT = 'CognitoIdentityServiceProvider.';

const results = [];
const failures = [];
function record(width, name, ok, detail) {
  const row = { width, check: name, ok: Boolean(ok) };
  if (detail !== undefined) row.detail = detail;
  results.push(row);
  if (!ok) failures.push(width + ' ' + name);
  console.log(JSON.stringify(row));
}

function sessionKeysOf(page) {
  return page.evaluate((root) => {
    const out = {};
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i);
      if (k && k.indexOf(root) === 0) out[k] = sessionStorage.getItem(k);
    }
    return out;
  }, KEY_ROOT);
}

async function readMemberKeys(browser, member) {
  const ctx = await guard.newContext(browser);
  const page = await ctx.newPage();
  await page.goto(BASE + '/__harness/signin?member=' + member);
  await page.waitForURL(/\/career\/login\.html/, { timeout: 20000 });
  const keys = await sessionKeysOf(page);
  await ctx.close();
  return keys;
}

async function runWidth(browser, width, memberBKeys) {
  const ctx = await guard.newContext(browser, { viewport: { width, height: 900 }, deviceScaleFactor: 2 });
  const hosts = new Set();
  const cognitoCalls = [];
  const held = [];
  const meAuth = [];
  const serverDeletes = [];
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.hostname === ORIGIN.hostname && url.port === ORIGIN.port) {
      if (url.pathname === '/api/career/account/delete' && req.method() === 'POST') {
        // The server's own deletion is covered by the backend tests. Here it is answered locally so the synthetic data stays in place.
        serverDeletes.push(req.method());
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ deleted: true }) });
      }
      if (url.pathname === '/api/career/me') meAuth.push((req.headers().authorization || '').replace(/^Bearer /, ''));
      return route.continue();
    }
    if (url.hostname.startsWith('cognito-idp.')) {
      // The sign-in service: never contacted. DeleteUser is held until the check releases it, the others are refused.
      const target = req.headers()['x-amz-target'] || '';
      cognitoCalls.push(target);
      if (target.indexOf('DeleteUser') !== -1) { held.push(route); return undefined; }
      return route.abort();
    }
    hosts.add(url.hostname);
    return route.abort();
  });

  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String((e && e.message) || e)));
  await page.goto(BASE + '/__harness/signin?member=a');
  await page.waitForFunction(() => { const el = document.getElementById('step-profile'); return !!el && !el.hidden; }, null, { timeout: 30000 });
  record(width, 'member A dashboard shows', true);
  const noScroll = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  record(width, 'no horizontal scrolling on the dashboard', noScroll);
  if (OUT) await page.screenshot({ path: path.join(OUT, 'deletion-a-dashboard-' + width + '.png') });

  // Keyboard: the panel opens from the keyboard, and focus goes to the box for DELETE.
  await page.focus('#delete-account-start-btn');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.getElementById('delete-account-panel').hidden, null, { timeout: 5000 });
  const focusedBox = await page.evaluate(() => document.activeElement && document.activeElement.id);
  record(width, 'keyboard: Enter opens the panel and focus moves to the DELETE box', focusedBox === 'delete-confirm-input', { focused: focusedBox });
  const disabledBefore = await page.evaluate(() => document.getElementById('delete-confirm-btn').disabled);
  record(width, 'the final button stays disabled until DELETE is typed', disabledBefore === true);
  await page.fill('#delete-confirm-input', 'DELETE');
  const enabledAfter = await page.evaluate(() => !document.getElementById('delete-confirm-btn').disabled);
  record(width, 'typing DELETE enables the final button', enabledAfter);
  if (OUT) await page.screenshot({ path: path.join(OUT, 'deletion-a-panel-' + width + '.png') });

  // The final press. The server answers (locally); the sign-in service's DeleteUser for A is then held.
  await page.click('#delete-confirm-btn');
  const started = Date.now();
  while (held.length === 0 && Date.now() - started < 20000) await new Promise((r) => setTimeout(r, 100));
  record(width, 'DeleteUser for A is pending (held, not sent)', held.length === 1, { held: held.length, serverDeletes: serverDeletes.length });
  const shownWhileHeld = await page.evaluate(() => !document.getElementById('step-deleted').hidden);
  record(width, 'nothing is reported as deleted while DeleteUser is pending', shownWhileHeld === false);
  // (#515) After the server confirmed the erasure and while DeleteUser is still pending: the old dashboard and its sign-out link are out of sight,
  // a progress line is shown, and keyboard focus is on that line, not on a control that no longer exists.
  const concealedWhileHeld = await page.evaluate(() => {
    const profile = document.getElementById('step-profile');
    const signout = document.getElementById('nav-signout');
    const progress = document.getElementById('step-deleting');
    return {
      profileDisplay: getComputedStyle(profile).display,
      signoutDisplay: signout ? getComputedStyle(signout).display : 'absent',
      progressDisplay: progress ? getComputedStyle(progress).display : 'absent',
      progressText: progress ? progress.textContent.trim() : '',
      focusedId: document.activeElement && document.activeElement.id,
    };
  });
  record(width, '#515: the old dashboard is out of sight while DeleteUser is pending', concealedWhileHeld.profileDisplay === 'none', { display: concealedWhileHeld.profileDisplay });
  record(width, '#515: the sign-out link of the old session is out of sight while DeleteUser is pending', concealedWhileHeld.signoutDisplay === 'none' || concealedWhileHeld.signoutDisplay === 'absent', { display: concealedWhileHeld.signoutDisplay });
  record(width, '#515: a progress line reuses the existing "Deleting..." wording', concealedWhileHeld.progressDisplay !== 'none' && concealedWhileHeld.progressText === 'Deleting...', { display: concealedWhileHeld.progressDisplay, text: concealedWhileHeld.progressText });
  record(width, '#515: keyboard focus is on the progress line while DeleteUser is pending', concealedWhileHeld.focusedId === 'step-deleting', { focused: concealedWhileHeld.focusedId });
  if (OUT) await page.screenshot({ path: path.join(OUT, 'deletion-a-concealed-' + width + '.png') });
  if (OUT) await page.screenshot({ path: path.join(OUT, 'deletion-a-pending-' + width + '.png') });

  // While the callback is held, member B signs in in this tab (B's session keys, written as the SDK writes them).
  await page.evaluate((keys) => { Object.keys(keys).forEach((k) => sessionStorage.setItem(k, keys[k])); }, memberBKeys);

  // The callback now answers: A's account was deleted.
  const answer = held.splice(0)[0];
  await answer.fulfill({ status: 200, contentType: 'application/x-amz-json-1.1', body: '{}' });
  try {
    await page.waitForFunction(() => !document.getElementById('step-deleted').hidden, null, { timeout: 20000 });
  } catch (e) {
    const state = await page.evaluate(() => ({
      stepDeletedHidden: document.getElementById('step-deleted').hidden,
      deleteError: document.getElementById('delete-error').textContent,
      deletedMessage: document.getElementById('deleted-message').textContent,
      confirmText: document.getElementById('delete-confirm-btn').textContent,
      keys: Object.keys(sessionStorage).filter((k) => k.indexOf('CognitoIdentityServiceProvider.') === 0),
    }));
    record(width, 'the deletion answer was applied and the confirmation shown', false, { state, pageErrors: pageErrors.slice(0, 3) });
    await ctx.close();
    return;
  }
  const after = await page.evaluate((root) => {
    const keys = Object.keys(sessionStorage).filter((k) => k.indexOf(root) === 0);
    const aKeys = keys.filter((k) => k.indexOf('.synthetic-member-a.') !== -1);
    const bKeys = keys.filter((k) => k.indexOf('.synthetic-member-b.') !== -1);
    const pointerKey = keys.find((k) => k.slice(-'.LastAuthUser'.length) === '.LastAuthUser');
    return {
      lastAuthUser: pointerKey ? sessionStorage.getItem(pointerKey) : null,
      aKeyCount: aKeys.length,
      bAccessToken: keys.some((k) => k.slice(-'.synthetic-member-b.accessToken'.length) === '.synthetic-member-b.accessToken' && !!sessionStorage.getItem(k)),
      bKeyCount: bKeys.length,
      message: document.getElementById('deleted-message').textContent,
    };
  }, KEY_ROOT);
  record(width, 'A\'s own keys are removed', after.aKeyCount === 0, { aKeyCount: after.aKeyCount });
  record(width, 'B\'s access token is still in this tab', after.bAccessToken === true, { bKeyCount: after.bKeyCount });
  record(width, 'the tab still points at B\'s sign-in', after.lastAuthUser === B, { lastAuthUser: after.lastAuthUser });
  record(width, 'the page reports A\'s sign-in account deleted (and no more)', /sign-in account have been permanently deleted/.test(after.message), { message: after.message.slice(0, 120) });
  const profileHidden = await page.evaluate(() => document.getElementById('step-profile').hidden);
  record(width, 'the dashboard is hidden on the confirmation', profileHidden === true);
  // (#515) The progress line gives way to the final confirmation, and focus moves to it.
  const finalFocus = await page.evaluate(() => ({
    focusedId: document.activeElement && document.activeElement.id,
    progressDisplay: document.getElementById('step-deleting') ? getComputedStyle(document.getElementById('step-deleting')).display : 'absent',
  }));
  record(width, '#515: after the answer, the progress line is gone and focus is on the final confirmation', finalFocus.focusedId === 'step-deleted' && finalFocus.progressDisplay === 'none', finalFocus);
  if (OUT) await page.screenshot({ path: path.join(OUT, 'deletion-confirmed-' + width + '.png') });

  // Nothing more leaves this page as A: the page's own request function refuses, and no request reaches the server.
  const meBefore = meAuth.length;
  const refusal = await page.evaluate(() => (typeof authedFetch === 'function' ? authedFetch('/api/career/me').then(() => 'sent', (e) => String((e && e.message) || e)) : 'no authedFetch'));
  record(width, 'after the deletion the page refuses further requests and sends none', /closed because the sign-in changed/.test(refusal) && meAuth.length === meBefore, { refusal: String(refusal).slice(0, 100) });

  // Reload: this tab's B sign-in restores B's own dashboard (B's data only).
  const reqsBeforeReload = meAuth.length;
  await page.reload();
  await page.waitForFunction(() => { const el = document.getElementById('step-profile'); const login = document.getElementById('step-login'); return (!!el && !el.hidden) || (!!login && !login.hidden); }, null, { timeout: 30000 });
  const restoredToB = await page.evaluate(() => !document.getElementById('step-profile').hidden);
  const sentAfterReload = meAuth.slice(reqsBeforeReload);
  const subOf = (t) => { try { return JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString('utf8')).sub; } catch (e) { return null; } };
  record(width, 'after a reload the tab shows B\'s own dashboard', restoredToB && sentAfterReload.length > 0 && sentAfterReload.every((t) => subOf(t) === B), { requests: sentAfterReload.length, subs: sentAfterReload.map(subOf) });

  record(width, 'no request left the harness origin (Cognito DeleteUser was held, never sent)', hosts.size === 0 && cognitoCalls.every((t) => t.indexOf('DeleteUser') !== -1 || t === ''), { hosts: [...hosts], cognito: cognitoCalls });
  record(width, 'no page errors', pageErrors.length === 0, pageErrors.slice(0, 3));

  await ctx.close();
}

(async () => {
  await guard.start();
  const browser = await chromium.launch(guard.launchOptions({ executablePath: process.env.CT_CHROMIUM || undefined, args: ['--no-sandbox'] }));
  try {
    if (OUT) fs.mkdirSync(OUT, { recursive: true });
    const bKeys = await readMemberKeys(browser, 'b');
    record(0, 'member B session keys read from the harness', Object.keys(bKeys).some((k) => k.indexOf('.synthetic-member-b.accessToken') !== -1), { keys: Object.keys(bKeys).length });
    for (const width of WIDTHS) {
      try {
        await runWidth(browser, width, bKeys);
      } catch (e) {
        record(width, 'check run completed', false, String((e && e.message) || e).slice(0, 300));
      }
    }
  } finally {
    await browser.close();
  }
  if (!printGuardReport(guard, "offline guard")) failures.push("offline guard: a request left the allowed origin, a WebSocket was attempted, or a network attempt was denied");
  await guard.close();
  console.log(JSON.stringify({ summary: { base: ORIGIN.origin, widths: WIDTHS, checks: results.length, failed: failures.length, failures } }));
  process.exit(failures.length === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
