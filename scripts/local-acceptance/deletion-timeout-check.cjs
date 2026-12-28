// Bounded sign-in wait in the real dashboard (#513). Review only, synthetic member A only, no real Cognito.
//
// Runs against the LOCAL acceptance harness (backend/tests/harness/local_signed_in.py, loopback only), which serves the real login.html,
// the real amazon-cognito-identity-js 6.3.20 copy and the real API. Member A signs in, opens "Delete my data and account" with the keyboard,
// types DELETE and presses the final button. The server's own deletion is answered locally (synthetic). The sign-in service's DeleteUser is
// HELD and never answered, and nothing is sent to any other host.
// Expected: after the bounded wait (about 20 seconds) the page stops waiting by itself and reports the outcome as UNKNOWN for the sign-in
// account. It does not say the sign-in account was removed, does not say the person is signed out, sends nothing more, and does not stay
// on "Deleting...". The saved-data deletion (which the server did answer) is still reported.
//
// Usage (harness running, Playwright and Chromium available):
//   CT_BASE=http://127.0.0.1:8765 node scripts/local-acceptance/deletion-timeout-check.cjs
// Optional: CT_OUT (screenshot folder, default: none), CT_CHROMIUM (Chromium executable), CT_WIDTHS (comma list).
// Output: one JSON line per check and a summary line. Exit status 0 only when every check passes.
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

const results = [];
const failures = [];
function record(width, name, ok, detail) {
  const row = { width, check: name, ok: Boolean(ok) };
  if (detail !== undefined) row.detail = detail;
  results.push(row);
  if (!ok) failures.push(width + ' ' + name);
  console.log(JSON.stringify(row));
}

async function runWidth(browser, width) {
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
      // The sign-in service is never contacted. DeleteUser is held and never answered; other calls are refused.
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

  await page.focus('#delete-account-start-btn');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.getElementById('delete-account-panel').hidden, null, { timeout: 5000 });
  await page.fill('#delete-confirm-input', 'DELETE');

  const pressedAt = Date.now();
  await page.click('#delete-confirm-btn');
  const started = Date.now();
  while (held.length === 0 && Date.now() - started < 20000) await new Promise((r) => setTimeout(r, 100));
  record(width, 'DeleteUser for A is pending (held, never answered)', held.length === 1, { held: held.length, serverDeletes: serverDeletes.length });

  // The page must move on by itself: nothing answers the held call, and nothing reloads the page.
  let shown = true;
  try {
    await page.waitForFunction(() => !document.getElementById('step-deleted').hidden, null, { timeout: 40000 });
  } catch (e) {
    shown = false;
  }
  const seconds = Math.round((Date.now() - pressedAt) / 1000);
  record(width, 'the page stops waiting by itself and shows the outcome (no answer from the sign-in service)', shown, { seconds });
  record(width, 'the bounded wait is between 15 and 30 seconds', shown && seconds >= 15 && seconds <= 30, { seconds });
  if (!shown) {
    await ctx.close();
    return;
  }

  const msg = await page.evaluate(() => document.getElementById('deleted-message').textContent);
  record(width, 'the saved-data deletion is still reported', /Your saved data has been permanently deleted\./.test(msg), { message: msg.slice(0, 120) });
  record(width, 'the sign-in outcome is reported as unknown, with the reason', /couldn’t confirm whether your sign-in account was removed/.test(msg) && /did not answer in time/.test(msg));
  record(width, 'a sign-in prompt is not presented as proof either way', /does not show either way/.test(msg));
  record(width, 'no claim that the sign-in account was removed', !/sign-in account have been permanently deleted/.test(msg));
  record(width, 'no claim that the person is signed out', !/signed out/.test(msg));
  // Visible text only: the Deleting... label lives on a button inside the hidden dashboard panel, so it is not what the person sees.
  const visibleText = await page.evaluate(() => document.body.innerText);
  record(width, 'the visible page is not left on Deleting...', visibleText.indexOf('Deleting...') === -1);
  const profileHidden = await page.evaluate(() => document.getElementById('step-profile').hidden);
  record(width, 'the dashboard is hidden on the outcome', profileHidden === true);
  const scroll = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    let widest = null;
    document.querySelectorAll('body *').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (!widest || r.right > widest.right)) {
        widest = { right: Math.round(r.right), tag: el.tagName.toLowerCase(), id: el.id || null, cls: (el.className && String(el.className).slice(0, 60)) || null };
      }
    });
    const p = document.getElementById('deleted-message');
    const card = document.getElementById('step-deleted');
    // Text that spills out of its box does not change the box, so the paragraph and card are measured as well.
    const text = { messageScrollWidth: p.scrollWidth, messageClientWidth: p.clientWidth, cardScrollWidth: card.scrollWidth, cardClientWidth: card.clientWidth };
    return { scrollWidth: document.documentElement.scrollWidth, clientWidth: vw, widest, text };
  });
  record(width, 'no horizontal scrolling on the outcome', scroll.scrollWidth <= scroll.clientWidth, scroll);
  if (OUT) await page.screenshot({ path: path.join(OUT, 'deletion-timeout-unknown-' + width + '.png') });

  // Nothing more leaves this page as A: the page's own request function refuses, and no request reaches the server.
  const meBefore = meAuth.length;
  const refusal = await page.evaluate(() => (typeof authedFetch === 'function' ? authedFetch('/api/career/me').then(() => 'sent', (e) => String((e && e.message) || e)) : 'no authedFetch'));
  record(width, 'after the outcome the page refuses further requests and sends none', /closed because the sign-in changed/.test(refusal) && meAuth.length === meBefore, { refusal: String(refusal).slice(0, 100) });
  record(width, 'no request left the harness origin (DeleteUser was held, never answered)', hosts.size === 0 && cognitoCalls.every((t) => t.indexOf('DeleteUser') !== -1 || t === ''), { hosts: [...hosts], cognito: cognitoCalls });
  record(width, 'no page errors', pageErrors.length === 0, pageErrors.slice(0, 3));

  // Release the held call so the browser has nothing pending when the check ends. It is aborted, never sent.
  held.splice(0).forEach((r) => r.abort());
  await ctx.close();
}

(async () => {
  await guard.start();
  const browser = await chromium.launch(guard.launchOptions({ executablePath: process.env.CT_CHROMIUM || undefined, args: ['--no-sandbox'] }));
  try {
    if (OUT) fs.mkdirSync(OUT, { recursive: true });
    for (const width of WIDTHS) {
      try {
        await runWidth(browser, width);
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
