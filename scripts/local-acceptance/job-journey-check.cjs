// Synthetic job-journey check for the local acceptance harness (review only, #522).
//
// Runs the three fictional postings in fixtures/job-postings/ through the real browser UI as fictional member C (military
// transferable skills; see journey_harness.py). The viewport is CT_WIDTH (default 390 px). For each posting: a comparison, the
// "Explore these with me" interview (typed answers only), the facts review (an edit then Remove on the same answer, counting Job Fit
// recomputation requests), a tailored résumé built from the confirmed facts, the .docx download (its text is checked for the
// member's own evidence and for invented employers, titles or tools), and an application entry in the tracker. A keyboard-only pass
// covers the second posting. Then: a reload (the résumés and tracker entries are still there), a stale-response check (an older Job
// Fit reply must not replace a newer grade), a rate-limit check (the AI limit answers with a plain 429), and account isolation (members
// A and B see none of member C's data). Every AI answer is a fixed mock; the application code and its checks are the real ones.
//
// Prerequisites: the journey harness is running (scripts/local-acceptance/journey_harness.py), the 'playwright' package, and a
// Chromium it can launch. Optional: CT_BASE (default http://127.0.0.1:8765, must be loopback), CT_WIDTH (default 390), CT_CHROMIUM,
// CT_OUT (a scratch folder for the downloaded files and the result log; default: a new folder under the system temp directory).
// Output: one JSON line per check and a summary line. Exit status 0 only when every check passes.
'use strict';

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { offlineGuard, printGuardReport } = require("./offline-guard.cjs");

const BASE = process.env.CT_BASE || 'http://127.0.0.1:8765';
const ORIGIN = new URL(BASE);
const guard = offlineGuard(BASE); // every browser request is allowed only to ORIGIN (#600)
const OUT = process.env.CT_OUT || fs.mkdtempSync(path.join(require('os').tmpdir(), 'ct-journey-'));
const FIXTURES = path.join(__dirname, 'fixtures', 'job-postings');
const WIDTH = Number(process.env.CT_WIDTH || 390);
const MEMBER_C_NAME = 'Synthetic Member C';
const MEMBER_C_CONTACT = 'Anytown, ST | 555-0100 | member.c@example.invalid';
// The harness has no opportunities feature for members other than A: its 404 is expected and is the only console error excepted.
const GATED_PATHS = ['/api/career/opportunities'];

const results = [];
const failures = [];
const seenHosts = new Set();

function record(name, ok, detail) {
  const row = { check: name, ok: Boolean(ok) };
  if (detail !== undefined) row.detail = detail;
  results.push(row);
  if (!ok) failures.push(name);
  console.log(JSON.stringify(row));
}

const ANSWERS = {
  '01': [
    'No. I have not used scheduling software. Our unit kept requests on paper and in a shared written log.',
    'I routed each request by its subject: supply questions went to supply, and personnel questions went to the admin section.',
    'I wrote down the date, the item, who asked and what was done, and I checked the log at the end of each shift.',
  ],
  '02': [
    'No. I did not handle cash. I counted and balanced equipment at each weekly inventory.',
    'I walked each new clerk through the receiving and issue steps, then had them count one shelf while I watched.',
    'Yes. When a clerk was absent, I took over their count and wrote down any differences for the next day.',
  ],
  '03': [
    'No ticketing software. I kept a written log of every issue and return by hand.',
    'I wrote each entry with the date, the item and the next step, so the next clerk did not need to ask again.',
    'I stayed on the line, listened to the whole problem, and routed it to the right section.',
  ],
};

const POSTINGS = [
  { id: '01', file: '01-front-desk-coordinator.txt', expectLevel: 'Average', title: 'Front Desk Coordinator', company: 'Example Clinic', evidence: 'routed them to the right section' },
  { id: '02', file: '02-retail-shift-lead.txt', expectLevel: 'Average', title: 'Shift Lead, Sales Floor', company: 'Sample Hardware Co.', evidence: 'Trained six new clerks' },
  { id: '03', file: '03-customer-support-associate.txt', expectLevel: 'Low', title: 'Customer Support Associate', company: 'Demo Logistics LLC', evidence: 'routed them to the right section' },
];

function postingText(file) {
  return fs.readFileSync(path.join(FIXTURES, file), 'utf8');
}

function watch(page, sink) {
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol === 'data:' || u.protocol === 'blob:') return;
    seenHosts.add(u.host);
    if (u.pathname === '/api/career/job-fit' && r.method() === 'POST') sink.fitRequests += 1;
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') sink.consoleErrors.push({ text: msg.text(), url: (msg.location() || {}).url || '' });
  });
  page.on('pageerror', (e) => sink.pageErrors.push(e.message));
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/') && r.status() >= 500) sink.serverErrors.push(`${r.status()} ${u.pathname}`);
    if (u.pathname.startsWith('/api/career/job-')) sink.lastStatus[u.pathname] = r.status();
  });
}

function newSink() {
  return { fitRequests: 0, consoleErrors: [], pageErrors: [], serverErrors: [], lastStatus: {} };
}

async function shown(page, selector, timeout = 60000) {
  await page.waitForFunction((s) => {
    const e = document.querySelector(s);
    return Boolean(e) && !e.hidden && e.offsetParent !== null;
  }, selector, { timeout });
}

async function layout(page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const overflow = document.documentElement.scrollWidth - vw;
    const clipped = [...document.querySelectorAll('button, a, input, textarea, select')]
      .filter((e) => e.offsetParent !== null && !e.closest('[hidden]'))
      .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > vw + 1 || r.left < -1); })
      .map((e) => (e.id || e.textContent || e.tagName).trim().slice(0, 40));
    return { overflowPx: overflow, clipped: clipped.slice(0, 8) };
  });
}

async function checkLayout(page, label) {
  const l = await layout(page);
  record(`${label}: no horizontal scrolling at ${WIDTH}px and no clipped control`, l.overflowPx <= 1 && l.clipped.length === 0, l);
}

async function checkErrors(sink, label) {
  const unexplained = sink.consoleErrors.filter((e) => !(e.text.includes('status of 404') && GATED_PATHS.some((p) => e.url.endsWith(p))));
  record(`${label}: no page error, server error or unexplained console error`,
    sink.pageErrors.length === 0 && sink.serverErrors.length === 0 && unexplained.length === 0,
    { pageErrors: sink.pageErrors.slice(0, 3), serverErrors: sink.serverErrors.slice(0, 3), consoleErrors: unexplained.slice(0, 3) });
}

async function signIn(page, member) {
  await page.goto(`${BASE}/__harness/signin?member=${member}`);
  await page.waitForURL('**/career/login.html', { timeout: 20000 });
  await page.waitForFunction(() => {
    const s = document.getElementById('step-profile');
    return Boolean(s) && !s.hidden;
  }, null, { timeout: 30000 });
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
}


async function openCard(page) {
  // The Discover card stays hidden until its dashboard tile is used (login.js: data-tool-target). That tile presses "+ Add a job",
  // so the comparison form may already be open afterwards. Waits for the card; the caller then opens the form if it is not open.
  if (await page.locator('#job-card').evaluate((el) => el.hidden)) {
    await page.click('#tools-card [data-tool-target="job-target-add-btn"]');
  }
  await shown(page, '#job-card');
}

// Moves focus with real Tab presses (so :focus-visible applies, as it does for a keyboard user) and reports whether a focus
// indicator is drawn on the element that received focus.
async function tabTo(page, selector, max = 150) {
  await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    const hit = await page.evaluate((sel) => Boolean(document.activeElement && document.activeElement.matches(sel)), selector);
    if (hit) {
      const drawn = await page.evaluate(() => {
        const cs = getComputedStyle(document.activeElement);
        return (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none';
      });
      return { reached: true, focusIndicator: drawn };
    }
  }
  return { reached: false, focusIndicator: false };
}

async function openForm(page, keyboard) {
  if (await page.locator('#job-input-state').evaluate((el) => el.hidden)) {
    await shown(page, '#job-target-add-btn');
    if (keyboard) {
      const t = await tabTo(page, '#job-target-add-btn');
      record('keyboard: "+ Add a job" is reached by Tab and shows a focus indicator', t.reached && t.focusIndicator, t);
      await page.keyboard.press('Enter');
    } else {
      await page.click('#job-target-add-btn');
    }
  }
  await shown(page, '#job-input-state');
}

// One posting from the comparison to the tracker. Returns the built résumé text for later checks.
async function runPosting(page, sink, posting, { keyboard = false } = {}) {
  const label = `posting ${posting.id}`;
  const text = postingText(posting.file);

  // 1. Compare
  await openCard(page);
  await openForm(page, keyboard);
  await page.fill('#job-description-input', text);
  if (keyboard) {
    const t = await tabTo(page, '#job-compare-btn');
    record(`${label}: keyboard reaches "Compare" and it shows a focus indicator`, t.reached && t.focusIndicator, t);
    await page.keyboard.press('Enter');
  } else {
    await page.click('#job-compare-btn');
  }
  await shown(page, '#job-match-state', 90000);
  const level = (await page.textContent('#job-match-level')).trim();
  record(`${label}: comparison shows the match level for this posting (${posting.expectLevel})`, level === posting.expectLevel, { level });
  const letter = (await page.textContent('#job-fit-letter')).trim();
  record(`${label}: Job Fit grade is shown with a letter`, letter.length === 1 && /[A-F]/.test(letter), { letter });
  const gapCount = await page.locator('#job-gaps-list li').count();
  record(`${label}: the comparison lists the gaps the posting asks for`, gapCount >= 1, { gapCount });
  await checkLayout(page, `${label} after compare`);

  // 2. Interview: typed answers only
  await page.click('#job-start-interview-btn');
  await shown(page, '#job-questions-state');
  const answerBoxes = page.locator('#job-questions-list textarea, #job-questions-list input[type=text]');
  const qCount = await answerBoxes.count();
  record(`${label}: the interview asks three questions`, qCount === 3, { qCount });
  for (let i = 0; i < qCount; i += 1) await answerBoxes.nth(i).fill(ANSWERS[posting.id][i]);
  if (keyboard) {
    const t = await tabTo(page, '#job-questions-submit-btn');
    record(`${label}: keyboard reaches "Continue" and it shows a focus indicator`, t.reached && t.focusIndicator, t);
    await page.keyboard.press('Enter');
  } else {
    await page.click('#job-questions-submit-btn');
  }
  await shown(page, '#job-build-form-state', 90000);

  // 3. Facts review: one edit, then one Remove (the recomputation count is the check)
  await shown(page, '#job-facts-review');
  const facts = page.locator('#job-facts-list textarea');
  const factCount = await facts.count();
  record(`${label}: the three answers come back as facts to confirm`, factCount === 3, { factCount });
  // The defect under test (#522): an edit, then Remove on the same answer. Exactly one recomputation must be sent.
  // Mouse: edit the first answer, then click its Remove. Keyboard: edit the second answer, Tab to its Remove, press Enter.
  const edited = keyboard ? 1 : 0;
  const before = sink.fitRequests;
  await facts.nth(edited).fill(ANSWERS[posting.id][edited] + ' I still think of this as a short, fictional example.');
  if (keyboard) {
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
  } else {
    await page.locator('#job-facts-list .entry-remove-btn').nth(edited).click();
  }
  await page.waitForTimeout(800);
  const delta = sink.fitRequests - before;
  record(`${label}: edit then Remove on the same answer sends exactly one Job Fit recomputation (${keyboard ? 'keyboard' : 'mouse'})`,
    delta === 1, { recomputationRequests: delta });
  const remaining = await page.locator('#job-facts-list textarea').count();
  record(`${label}: the removed answer is gone and the other two remain`, remaining === 2, { remaining });
  await checkLayout(page, `${label} facts review`);

  // 4. Build the résumé from the confirmed facts
  await page.fill('#job-build-name', MEMBER_C_NAME);
  await page.fill('#job-build-contact', MEMBER_C_CONTACT);
  if (keyboard) {
    const t = await tabTo(page, '#job-build-btn');
    record(`${label}: keyboard reaches "Build my resume" and it shows a focus indicator`, t.reached && t.focusIndicator, t);
    await page.keyboard.press('Enter');
  } else {
    await page.click('#job-build-btn');
  }
  await shown(page, '#job-build-done-state', 120000);
  record(`${label}: the tailored résumé is ready`, true);
  await checkLayout(page, `${label} résumé`);

  // 5. Download the .docx
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click('#job-download-btn')]);
  const file = path.join(OUT, `resume-${posting.id}-${Date.now()}.docx`);
  await download.saveAs(file);
  const bytes = fs.readFileSync(file);
  record(`${label}: the .docx download is a non-empty Word package`, bytes.length > 2000 && bytes.slice(0, 2).toString() === 'PK',
    { name: download.suggestedFilename(), bytes: bytes.length });
  const resumeText = docxText(file);
  record(`${label}: the résumé file names the member and shows the military role`,
    resumeText.includes(MEMBER_C_NAME) && resumeText.includes('Supply Clerk') && resumeText.includes('Fictional Field Support Battalion'),
    { hasName: resumeText.includes(MEMBER_C_NAME), hasRole: resumeText.includes('Supply Clerk') });
  const invented = ['Sample Company', 'Customer Service Lead', 'Zendesk', 'Salesforce', 'Example Clinic', 'Sample Hardware', 'Demo Logistics']
    .filter((w) => resumeText.includes(w));
  record(`${label}: the résumé file has no employer, title or tool that is not in the member's evidence`, invented.length === 0, { invented });
  record(`${label}: the résumé file uses the member's own evidence (inventory, and this posting's bullet from the record)`,
    resumeText.includes('400 line items') && resumeText.includes(posting.evidence), { evidence: posting.evidence });

  // 6. Tracker
  await page.click('#job-applied-btn');
  await shown(page, '#job-applied-form');
  await page.fill('#job-applied-title', posting.title);
  await page.fill('#job-applied-company', posting.company);
  await page.fill('#job-applied-date', '2026-12-10');
  await page.click('#job-applied-save-btn');
  await shown(page, '#job-applied-msg', 30000);
  const msg = (await page.textContent('#job-applied-msg')).trim();
  record(`${label}: the application is added to the tracker`, msg.length > 0, { msg: msg.slice(0, 120) });
  return true;
}

function docxText(file) {
  const { execFileSync } = require('child_process');
  const xml = execFileSync('unzip', ['-p', file, 'word/document.xml'], { maxBuffer: 5 * 1024 * 1024 }).toString('utf8');
  return xml.replace(/<w:tab\/>/g, ' ').replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

// The app limits AI requests per signed-in account to 10 a minute and 60 an hour (backend/abuse_guard.py, RATE_LIMIT_USER).
// The journey waits out the minute between postings and before the stale-response check, so it measures the flow, not the limit.
// The limit itself is checked separately at the end.
async function waitForRateWindow(label) {
  const seconds = 65;
  await new Promise((r) => setTimeout(r, seconds * 1000));
  record(`${label}: waited ${seconds}s so the per-account AI window (10 a minute) is clear`, true);
}

async function startOver(page) {
  await page.click('#job-start-over-btn');
  await shown(page, '#job-target-add-btn', 30000);
}

async function staleResponseCheck(page, sink) {
  // The facts review has no "start over" control, so the race tested here is the one a member can make: an older Job Fit reply
  // arrives after a newer edit has been committed and shown. The older reply must not replace the newer grade.
  const label = 'stale response';
  await openCard(page);
  await openForm(page, false);
  await page.fill('#job-description-input', postingText('03-customer-support-associate.txt'));
  await page.click('#job-compare-btn');
  await shown(page, '#job-match-state', 90000);
  await page.click('#job-start-interview-btn');
  await shown(page, '#job-questions-state');
  const boxes = page.locator('#job-questions-list textarea, #job-questions-list input[type=text]');
  for (let i = 0; i < 3; i += 1) await boxes.nth(i).fill(ANSWERS['03'][i]);
  await page.click('#job-questions-submit-btn');
  await shown(page, '#job-build-form-state', 90000);
  await shown(page, '#job-facts-review');

  // The first recomputation is held by the test; later ones go to the server.
  const held = [];
  let count = 0;
  await page.route('**/api/career/job-fit', (route) => {
    count += 1;
    if (count === 1) held.push(route); else route.continue();
  });
  const facts = page.locator('#job-facts-list textarea');
  await facts.nth(0).fill(ANSWERS['03'][0] + ' A fictional detail added after the first reply.');
  await facts.nth(0).blur(); // commit of edit 1: recomputation 1 (held)
  for (let i = 0; i < 50 && held.length === 0; i += 1) await page.waitForTimeout(100);
  record(`${label}: the first recomputation is held by the test`, held.length === 1, { held: held.length });
  await facts.nth(1).fill(ANSWERS['03'][1] + ' A second fictional detail, committed after the first.');
  await facts.nth(1).blur(); // commit of edit 2: recomputation 2 (to the server)
  await page.waitForFunction(() => {
    const block = document.getElementById('job-fit-block');
    return Boolean(block) && !block.hidden && document.getElementById('job-fit-letter').textContent.trim().length === 1;
  }, null, { timeout: 30000 });
  const shownLetter = (await page.textContent('#job-fit-letter')).trim();
  const shownTitle = (await page.textContent('#job-fit-title')).trim();
  // The older reply now arrives, with a grade that must never appear.
  if (held[0]) {
    await held[0].fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ job_fit: { letter: 'A', band: 'Strong', title: 'Stale fixture title that must never show', verdict: 'stale', open_gaps: [] } }) });
  }
  await page.waitForTimeout(800);
  const titleNow = (await page.textContent('#job-fit-title')).trim();
  const letterNow = (await page.textContent('#job-fit-letter')).trim();
  record(`${label}: an older reply does not replace the newer grade shown after a later edit`,
    titleNow === shownTitle && letterNow === shownLetter && !titleNow.includes('Stale fixture'), { shownLetter, letterNow, titleNow: titleNow.slice(0, 60) });
  const body = await page.evaluate(() => document.body.innerText);
  record(`${label}: the stale wording is not anywhere on the page`, !body.includes('Stale fixture title'), {});
  await page.unroute('**/api/career/job-fit');
}

// The AI limit for a signed-in account: 10 comparisons in a minute. Eleven in a row must end in a 429 with the friendly message
// and a Retry-After header, and the answer must not expose an internal error. The probe uses the fictional posting only.
async function rateLimitCheck(page) {
  await waitForRateWindow('before the rate-limit check');
  const text = postingText('01-front-desk-coordinator.txt');
  const answers = await page.evaluate(async (jobText) => {
    const out = [];
    for (let i = 0; i < 11; i += 1) {
      const res = await authedFetch('/api/career/job-compare', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ job_description: jobText }),
      });
      const body = await res.text();
      out.push({ status: res.status, retryAfter: res.headers.get('Retry-After'), body: body.slice(0, 300) });
    }
    return out;
  }, text);
  const statuses = answers.map((a) => a.status);
  record('rate limit: the first ten comparisons in a minute are answered', statuses.slice(0, 10).every((x) => x === 200), { statuses });
  const last = answers[10];
  record('rate limit: the eleventh is refused with 429 and a Retry-After header', last.status === 429 && Boolean(last.retryAfter), { status: last.status, retryAfter: last.retryAfter });
  record('rate limit: the refusal uses the plain message and shows no internal detail',
    last.body.includes('free tools a lot in a short time') && !/Traceback|Exception|sqlalchemy|\.py/i.test(last.body), { body: last.body.slice(0, 160) });
}

async function accountIsolation(browser) {
  const ctx = await guard.newContext(browser, { viewport: { width: WIDTH, height: 844 } });
  const page = await ctx.newPage();
  const sink = newSink();
  watch(page, sink);
  for (const member of ['a', 'b']) {
    await signIn(page, member);
    const text = await page.evaluate(() => document.body.innerText);
    const leaked = ['Front Desk Coordinator', 'Shift Lead, Sales Floor', 'Customer Support Associate', 'Example Clinic', 'Sample Hardware', 'Demo Logistics',
      'Supply Clerk', 'Fictional Field Support', MEMBER_C_NAME].filter((s) => text.includes(s));
    record(`account isolation: member ${member.toUpperCase()} sees no data from member C`, leaked.length === 0, { leaked });
    const roles = (text.match(/My Career Profile\s+(\d+)\s+Roles?\b/) || [])[1];
    record(`account isolation: member ${member.toUpperCase()}'s own profile is shown (${member === 'a' ? '1' : '0'} roles)`,
      roles === (member === 'a' ? '1' : '0'), { roles });
    const signOut = page.getByRole('button', { name: 'Sign Out' }).or(page.getByRole('link', { name: 'Sign Out' })).first();
    if (await signOut.count()) {
      await signOut.click().catch(() => {});
      await page.waitForTimeout(800);
    }
  }
  await checkErrors(sink, 'account isolation');
  await ctx.close();
}

(async () => {
  if (!['127.0.0.1', 'localhost'].includes(ORIGIN.hostname)) throw new Error(`CT_BASE must be a loopback address; got ${ORIGIN.hostname}`);
  const launchOptions = { headless: true };
  if (process.env.CT_CHROMIUM) launchOptions.executablePath = process.env.CT_CHROMIUM;
  await guard.start();
  const browser = await chromium.launch(guard.launchOptions(launchOptions));
  const ctx = await guard.newContext(browser, { viewport: { width: WIDTH, height: 844 } });
  const page = await ctx.newPage();
  const sink = newSink();
  watch(page, sink);
  try {
    await signIn(page, 'c');
    record('member C (fictional military transferable skills) is signed in and the dashboard is shown', true);
    await checkLayout(page, 'dashboard');

    for (const posting of POSTINGS) {
      await runPosting(page, sink, posting, { keyboard: posting.id === '02' });
      await startOver(page);
      await waitForRateWindow(`after posting ${posting.id}`);
    }
    await checkErrors(sink, 'the three-posting journey');

    // Reopen: reload and confirm the saved résumés and tracker entries are still there.
    await page.reload();
    await page.waitForFunction(() => { const s = document.getElementById('step-profile'); return Boolean(s) && !s.hidden; }, null, { timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    const reopened = await page.evaluate(() => document.body.innerText);
    const built = (reopened.match(/Resume Built\s*(\d+)|(\d+)\s*Resumes? Built/) || []).slice(1).find(Boolean);
    record('reopen: the dashboard still shows the résumés built for member C (three, plus the seeded one)', Number(built) >= 4, { built });
    const tracked = (reopened.match(/Application Tracking\s*(\d+)|(\d+)\s*Application Tracking/) || []).slice(1).find(Boolean);
    record('reopen: the application tracker still shows the three applications', Number(tracked) >= 3, { tracked });
    await checkLayout(page, 'reopened dashboard');

    await page.reload();
    await waitForRateWindow('before the stale-response check');
    try {
      await staleResponseCheck(page, sink);
    } catch (e) {
      const diag = await page.evaluate(() => ({
        compareError: (document.getElementById('job-compare-error') || {}).textContent || '',
        questionsError: (document.getElementById('job-questions-error') || {}).textContent || '',
        loading: !document.getElementById('job-loading-state').hidden,
        status: (document.getElementById('job-status') || {}).textContent || '',
      })).catch(() => ({}));
      record('stale response: the check ran to completion', false, { error: String(e.message).slice(0, 160), ...diag, lastStatus: sink.lastStatus });
    }
    await checkErrors(sink, 'stale response');
    await rateLimitCheck(page); // its own checks cover the deliberate 429 (the error scan has already run)
  } catch (e) {
    record('journey completed without an unexpected error', false, { error: String(e.message).slice(0, 300) });
  } finally {
    await ctx.close();
  }

  try {
    await accountIsolation(browser);
  } catch (e) {
    record('account isolation completed without an unexpected error', false, { error: String(e.message).slice(0, 300) });
  }
  await browser.close();

  const guardClean = printGuardReport(guard, "offline guard");
  await guard.close();
  record("offline guard: no request left the allowed origin, no WebSocket was attempted, no network attempt was denied", guardClean, guard.report());
  const external = [...seenHosts].filter((h) => h !== ORIGIN.host);
  record('every request stayed on the harness origin', external.length === 0, { hosts: [...seenHosts] });
  fs.writeFileSync(path.join(OUT, 'journey-results.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify({ summary: { base: ORIGIN.origin, width: WIDTH, checks: results.length, failed: failures.length, outDir: OUT } }));
  process.exitCode = failures.length ? 1 : 0;
})().catch((e) => {
  console.error(JSON.stringify({ fatal: String(e.message).slice(0, 300) }));
  process.exitCode = 1;
});
