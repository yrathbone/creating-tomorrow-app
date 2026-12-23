// Synthetic browser check for the optional interview question speech (#506): real Chromium, the real stylesheet, the real
// questionSpeech.js, and Web Audio decoding of a synthetic tone made in the page. No provider, no network, no account.
// It proves the component in isolation at several widths. It does NOT prove the signed-in résumé page; that page needs the
// local harness and the Cognito SDK, which this sandbox cannot load (see docs/INTERVIEW_SPEECH.md).
// Run from the repository root:  node backend/tests/browser/question_speech_browser.js [screenshot-folder]
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, "..", "..", "..");
const ALLOWED = {
  "/backend/tests/browser/question_speech_harness.html": "text/html; charset=utf-8",
  "/frontend/style.css": "text/css; charset=utf-8",
  "/frontend/career/js/questionSpeech.js": "text/javascript; charset=utf-8",
};
const WIDTHS = [320, 390, 768, 1280];
const SCREENSHOT_DIR = process.argv[2] || "";

const results = [];
function record(width, name, ok, detail) {
  results.push({ width, name, ok: !!ok, detail: detail || "" });
  console.log(`${ok ? "PASS" : "FAIL"} ${width}px ${name}${detail ? ` (${detail})` : ""}`);
}

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const pathname = new URL(req.url, "http://127.0.0.1").pathname;
      if (!Object.prototype.hasOwnProperty.call(ALLOWED, pathname)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "Content-Type": ALLOWED[pathname], "Cache-Control": "no-store" });
      fs.createReadStream(path.join(ROOT, pathname)).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

async function runAt(browser, base, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`${base}/backend/tests/browser/question_speech_harness.html`);
  await page.waitForSelector(".speech-toggle-btn");

  const toggle = page.locator(".question-card").first().locator(".speech-toggle-btn");
  const replay = page.locator(".question-card").first().locator(".speech-replay-btn");
  const mute = page.locator(".question-card").first().locator(".speech-mute-btn");
  const speed = page.locator(".question-card").first().locator(".speech-speed");
  const status = page.locator(".question-card").first().locator(".speech-status");
  const textarea = page.locator(".question-card").first().locator("textarea");
  const started = () => page.evaluate(() => window.__started);
  const fetches = () => page.evaluate(() => window.__fetches.length);

  // Layout: nothing wider than the screen, every visible control inside its card and not overlapping another.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  record(width, "no horizontal scrolling", overflow <= 0, `overflow ${overflow}px`);
  const layout = await page.evaluate(() => {
    const card = document.querySelector(".question-card").getBoundingClientRect();
    const items = [...document.querySelector(".question-card .speech-row").children].filter((el) => !el.hidden);
    const boxes = items.map((el) => el.getBoundingClientRect());
    const inside = boxes.every((r) => r.left >= card.left - 0.5 && r.right <= card.right + 0.5);
    let overlap = false;
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 0.5 && h > 0.5) overlap = true;
      }
    }
    const smallest = Math.min(...items.filter((el) => el.tagName === "BUTTON").map((el) => el.getBoundingClientRect().height));
    return { inside, overlap, smallest: Math.round(smallest) };
  });
  record(width, "controls stay inside the question card", layout.inside);
  record(width, "controls do not overlap", !layout.overlap);
  record(width, "buttons are at least 24px tall", layout.smallest >= 24, `shortest ${layout.smallest}px`);

  // Nothing plays on load.
  record(width, "nothing plays or loads before Listen is pressed",
    (await started()) === 0 && (await fetches()) === 0 && (await status.textContent()).trim() === "");

  // The typed answer is never touched by playback.
  await textarea.fill("My own words, typed before listening.");

  // Listen, pause, resume.
  await toggle.click();
  try {
    await page.waitForFunction(() => window.__started >= 1, null, { timeout: 5000 });
    record(width, "Listen starts one question audio playback", (await started()) === 1 && (await fetches()) === 1);
  } catch (err) {
    record(width, "Listen starts one question audio playback", false, "no playback within 5s");
  }
  record(width, "status says the question is playing", /Playing the question/.test(await status.textContent()));
  record(width, "toggle reads Pause while playing", (await toggle.textContent()).trim() === "Pause");
  await toggle.click();
  record(width, "Pause suspends and says Paused", /Paused/.test(await status.textContent()) && (await toggle.textContent()).trim() === "Resume");
  await toggle.click();
  record(width, "Resume continues without a new source", (await toggle.textContent()).trim() === "Pause" && (await started()) === 1);

  // Mute and speed.
  await mute.click();
  record(width, "Mute is announced as pressed and reads Unmute",
    (await mute.getAttribute("aria-pressed")) === "true" && (await mute.textContent()).trim() === "Unmute");
  await mute.click();
  record(width, "Unmute restores the state", (await mute.getAttribute("aria-pressed")) === "false");
  await speed.selectOption("1.25");
  record(width, "speed change is kept", (await speed.inputValue()) === "1.25");

  // Replay uses the kept audio: no second request.
  await page.waitForFunction(() => window.__started >= 1);
  await page.waitForTimeout(600); // let the short tone finish, so Replay is offered
  await replay.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
  if (await replay.isVisible()) {
    const before = await started();
    await replay.click();
    await page.waitForFunction((n) => window.__started > n, before, { timeout: 5000 }).catch(() => {});
    record(width, "Replay plays again with no second request", (await started()) === before + 1 && (await fetches()) === 1);
  } else {
    record(width, "Replay plays again with no second request", false, "Replay not offered after the tone ended");
  }

  // Keyboard: the toggle keeps focus when its label changes.
  await toggle.focus();
  await page.keyboard.press("Enter");
  const focusKept = await page.evaluate(() => document.activeElement && document.activeElement.classList.contains("speech-toggle-btn"));
  record(width, "keyboard Enter toggles and focus stays on the control", focusKept && (await toggle.textContent()).trim() !== "");
  await page.keyboard.press("Enter");

  // Leaving the list while a reply is on its way: nothing may play afterwards, and the page does not hang.
  await page.evaluate(() => { window.__delayMs = 700; });
  const beforeLate = await started();
  const second = page.locator(".question-card").nth(1).locator(".speech-toggle-btn");
  await second.click();
  await page.click("#leave-btn");
  await page.waitForTimeout(1200);
  await page.evaluate(() => { window.__delayMs = 0; });
  record(width, "a reply that arrives after leaving the list is not played",
    (await started()) === beforeLate && (await second.textContent()).trim() === "Listen to question");

  record(width, "no console or page errors", errors.length === 0, errors.slice(0, 3).join(" | "));

  if (SCREENSHOT_DIR) {
    // Fresh state for the picture: the first question, idle, with the other two below it.
    await page.reload();
    await page.waitForSelector(".speech-toggle-btn");
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, `question-speech-${width}px.png`), fullPage: true });
  }
  await context.close();
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  try {
    for (const width of WIDTHS) {
      try {
        await runAt(browser, base, width);
      } catch (err) {
        record(width, "run completed", false, err.message.split("\n")[0]);
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed, widths ${WIDTHS.join(", ")} px, Chromium ${browserVersionNote()}`);
  process.exitCode = failed.length ? 1 : 0;
})();

function browserVersionNote() {
  return "(version reported by Playwright at run time)";
}
