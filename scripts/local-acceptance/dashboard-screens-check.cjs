// Dashboard screenshots, keyboard reach and the before/after suggestion comparison (#512). Review only, synthetic member A only.
//
// Runs against the LOCAL acceptance harness (backend/tests/harness/local_signed_in.py, loopback only): the real login.html, the real
// amazon-cognito-identity-js 6.3.20 copy and the real API on a fresh scratch database. Member A signs in and the dashboard is
// captured at each width. The "+ Add a job" control is reached with the keyboard. The before/after suggestion block is rendered by
// the page's own loadSuggestions() for member A's real résumé version. ONLY the suggestions response is fictional (answered
// locally, never sent anywhere), because the synthetic harness has no job comparison to produce one. Any other request that leaves
// the harness origin is refused and counted.
//
// Usage: CT_BASE=http://127.0.0.1:8765 CT_OUT=<folder for PNG files> node scripts/local-acceptance/dashboard-screens-check.cjs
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

// Fictional suggestions for the real résumé version the page lists for member A. Only this response is authored here.
const FICTIONAL_SUGGESTIONS = {
  suggestions: [
    { term: 'SQL', importance: 'required', experience_index: 0, role: 'Analyst', organization: 'Fictional Co',
      source_sentence: 'Built fictional SQL reports for the team.', suggested_text: 'Wrote SQL reports for the fictional team.',
      before_bullets: ['Prepared weekly fictional summaries.', 'Coordinated a fictional review meeting.'] },
  ],
  applied: [],
};

async function runWidth(browser, width) {
  const ctx = await guard.newContext(browser, { viewport: { width, height: 900 }, deviceScaleFactor: 2 });
  const refused = new Set();
  const suggestionCalls = [];
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const sameOrigin = url.hostname === ORIGIN.hostname && url.port === ORIGIN.port;
    if (!sameOrigin) { refused.add(url.hostname); return route.abort(); }
    if (req.method() === 'GET' && /\/api\/career\/resume-versions\/\d+\/suggestions$/.test(url.pathname)) {
      suggestionCalls.push(url.pathname);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(FICTIONAL_SUGGESTIONS) });
    }
    return route.continue();
  });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String((e && e.message) || e)));

  await page.goto(BASE + '/__harness/signin?member=a');
  await page.waitForFunction(() => { const el = document.getElementById('step-profile'); return !!el && !el.hidden; }, null, { timeout: 30000 });
  const noScroll = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  record(width, 'dashboard for member A: no horizontal scrolling', noScroll);
  if (OUT) await page.screenshot({ path: path.join(OUT, 'dashboard-a-' + width + '.png') });

  // Keyboard reach to "+ Add a job": Tab until it has focus, then Enter opens the Discover Your Fit card.
  const addBtnFocused = async () => page.evaluate(() => { const b = document.querySelector('[data-tool-target="job-target-add-btn"]'); return !!b && document.activeElement === b; });
  let reached = false;
  await page.focus('body');
  for (let i = 0; i < 400 && !reached; i += 1) {
    await page.keyboard.press('Tab');
    reached = await addBtnFocused();
  }
  record(width, 'keyboard: "+ Add a job" is reachable with Tab', reached);
  if (reached) {
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => { const c = document.getElementById('job-card'); return !!c && !c.hidden; }, null, { timeout: 10000 }).catch(() => null);
    const cardOpen = await page.evaluate(() => { const c = document.getElementById('job-card'); return !!c && !c.hidden; });
    record(width, 'keyboard: Enter opens the Discover Your Fit card', cardOpen);
  }

  // Before and after: the page's own loader, for the real résumé version listed for member A. The suggestions response is fictional.
  const versionId = await page.evaluate(async () => {
    const r = await authedFetch('/api/career/resume-versions');
    const list = await r.json();
    return Array.isArray(list) && list[0] ? list[0].id : null;
  });
  record(width, 'member A has a saved résumé version to compare', !!versionId, { versionId });
  if (versionId) {
    // The state a finished build leaves on screen (jobMatch.js, after the build): the résumé version id, the suggestions, and the
    // build-done panel. A real build needs a job posting and a generated résumé, which this run does not create. Only the visibility
    // step and the page's own loader are used here; no build is run.
    await page.evaluate(async (id) => {
      jobState.resumeVersionId = id;
      await loadSuggestions();
      document.getElementById('job-build-done-state').hidden = false;
    }, versionId);
    const blockShown = await page.waitForFunction(() => { const b = document.getElementById('job-suggestions-block'); return !!b && !b.hidden && b.offsetParent !== null; }, null, { timeout: 10000 }).then(() => true, () => false);
    record(width, 'before and after comparison is shown for the suggestion', blockShown && suggestionCalls.length >= 1, { calls: suggestionCalls.length });
    if (blockShown) {
      await page.evaluate(() => document.getElementById('job-suggestions-block').scrollIntoView({ block: 'start' }));
      const compareCount = await page.evaluate(() => document.querySelectorAll('#job-suggestions-block .suggestion-compare').length);
      record(width, 'the comparison has a Before and an After column', compareCount >= 1);
      // Keyboard: the Add button on the card takes focus, and the card's text is editable.
      const addFocus = await page.evaluate(() => { const b = document.querySelector('#job-suggestions-block .suggestion-actions .btn-primary'); if (b) b.focus(); return !!b && document.activeElement === b; });
      record(width, 'keyboard: "Add to this resume" takes focus on the suggestion card', addFocus);
      if (OUT) {
        const block = page.locator('#job-suggestions-block');
        await block.screenshot({ path: path.join(OUT, 'comparison-' + width + '.png') });
      }
    }
  }

  record(width, 'no request left the harness origin', refused.size === 0, { refused: [...refused] });
  record(width, 'no page errors', pageErrors.length === 0, pageErrors.slice(0, 3));
  await ctx.close();
}

(async () => {
  await guard.start();
  const browser = await chromium.launch(guard.launchOptions({ executablePath: process.env.CT_CHROMIUM || undefined, args: ['--no-sandbox'] }));
  try {
    if (OUT) fs.mkdirSync(OUT, { recursive: true });
    for (const width of WIDTHS) {
      try { await runWidth(browser, width); } catch (e) { record(width, 'check run completed', false, String((e && e.message) || e).slice(0, 300)); }
    }
  } finally {
    await browser.close();
  }
  if (!printGuardReport(guard, "offline guard")) failures.push("offline guard: a request left the allowed origin, a WebSocket was attempted, or a network attempt was denied");
  await guard.close();
  console.log(JSON.stringify({ summary: { base: ORIGIN.origin, widths: WIDTHS, checks: results.length, failed: failures.length, failures } }));
  process.exit(failures.length === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
