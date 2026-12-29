// Positive and negative controls for offline-guard.cjs (#600). Synthetic and offline.
//
// Usage: node scripts/local-acceptance/offline-guard-check.cjs
// Every target is a stub on 127.0.0.1 that counts hits, or a name under .invalid (reserved, never resolved). No external host is
// contacted. The script exits 1 if any control does not behave as expected. Each case records what it observed.
const http = require("node:http");
const { chromium } = require("playwright");
const { offlineGuard } = require("./offline-guard.cjs");

function stub(makeHandler) {
  const hits = { http: 0, upgrade: 0 };
  const server = http.createServer((req, res) => {
    hits.http += 1;
    makeHandler(req, res);
  });
  server.on("upgrade", (req, socket) => {
    hits.upgrade += 1;
    socket.destroy();
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({ server, hits, port, origin: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

(async () => {
  const results = [];
  const record = (name, expected, observed, pass) => results.push({ name, expected, observed, pass: !!pass });
  // A refusal is either an error from the route layer, or a 403 from the network allowlist.
  const isRefused = (outcome) => /^refused:/.test(outcome) || outcome === "status 403";

  // The "other" stub is never the allowed origin. Its hits are the evidence of whether anything reached it.
  const other = await stub((req, res) => { res.writeHead(200, { "Content-Type": "text/plain" }); res.end("other"); });
  const allowed = await stub((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/ok") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end("<!doctype html><p id=t>ok</p>");
    }
    if (url.pathname === "/redirect") {
      res.writeHead(302, { Location: `${other.origin}/landed` });
      return res.end();
    }
    if (url.pathname === "/fetch") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(`<!doctype html><script>
        window.__done = false;
        fetch(${JSON.stringify(other.origin + "/x")}).then((r) => { window.__result = "status:" + r.status; }, (e) => { window.__result = "blocked:" + e.name; })
          .finally(() => { window.__done = true; });
      </script>`);
    }
    if (url.pathname === "/ws") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(`<!doctype html><script>
        window.__ws = {};
        function probe(key, url) {
          return new Promise((resolve) => {
            let opened = false;
            let ws;
            try { ws = new WebSocket(url); } catch (e) { resolve("threw:" + e.name); return; }
            ws.onopen = () => { opened = true; ws.close(); resolve("opened"); };
            ws.onerror = () => resolve(opened ? "opened" : "error");
            ws.onclose = () => resolve(opened ? "opened" : "closed");
            setTimeout(() => resolve(opened ? "opened" : "timeout"), 4000);
          }).then((v) => { window.__ws[key] = v; });
        }
        window.__wsDone = Promise.all([probe("other", ${JSON.stringify("ws://127.0.0.1:" + other.port + "/")}),
                                       probe("same", ${JSON.stringify("ws://127.0.0.1:" + allowed.port + "/")})]);
      </script>`);
    }
    if (url.pathname === "/sw.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      return res.end("self.addEventListener('install', () => {});");
    }
    res.writeHead(404);
    res.end();
  });

  const guard = offlineGuard(allowed.origin);
  await guard.start();
  const browser = await chromium.launch(guard.launchOptions({ headless: true }));
  try {
    const ctx = await guard.newContext(browser, { viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();

    // P1 positive control: the allowed origin loads, and the other stub is not contacted.
    {
      const page = await ctx.newPage(); // a fresh page per case, so no case inherits another case's navigation
      const before = other.hits.http;
      const resp = await page.goto(`${allowed.origin}/ok`);
      const text = await page.textContent("#t");
      record("P1 allowed origin loads", "status 200 and text ok", `status ${resp.status()} text ${text}`, resp.status() === 200 && text === "ok");
      record("P1 allowed origin does not reach the other stub", "other hits unchanged", `other hits ${other.hits.http - before}`, other.hits.http === before);
    }

    // N1 navigation to another loopback port: refused, and the stub sees nothing.
    {
      const page = await ctx.newPage(); // a fresh page per case, so no case inherits another case's navigation
      const before = other.hits.http;
      let outcome;
      try { const resp = await page.goto(`${other.origin}/`, { timeout: 8000 }); outcome = resp ? `status ${resp.status()}` : "no response"; } catch (e) { outcome = "refused: " + e.name; }
      record("N1 navigation to another port is refused", "refused, or a 403 from the allowlist", outcome, isRefused(outcome) && other.hits.http === before);
    }

    // N2 redirect from the allowed origin to another port: refused at the redirect, and the stub sees nothing.
    {
      const page = await ctx.newPage(); // a fresh page per case, so no case inherits another case's navigation
      const before = other.hits.http;
      let outcome;
      try { const resp = await page.goto(`${allowed.origin}/redirect`, { timeout: 8000 }); outcome = resp ? `status ${resp.status()}` : "no response"; } catch (e) { outcome = "refused: " + e.name; }
      record("N2 redirect to another port is refused", "refused, or a 403 from the allowlist", outcome, isRefused(outcome) && other.hits.http === before);
    }

    // N3 fetch from an allowed page to another port: rejected, and the stub sees nothing.
    {
      const page = await ctx.newPage(); // a fresh page per case, so no case inherits another case's navigation
      const before = other.hits.http;
      await page.goto(`${allowed.origin}/fetch`);
      await page.waitForFunction(() => window.__done === true, null, { timeout: 8000 });
      const result = await page.evaluate(() => window.__result);
      record("N3 page fetch to another port is refused", "blocked:TypeError, or status 403", result, (/^blocked:/.test(result) || result === "status:403") && other.hits.http === before);
    }

    // N4 a host name that never resolves: refused, and no connection is made to any stub.
    {
      const page = await ctx.newPage(); // a fresh page per case, so no case inherits another case's navigation
      let outcome;
      try {
        await page.goto(`${allowed.origin}/ok`);
        outcome = await page.evaluate(async () => {
          try { await fetch("http://example.invalid/"); return "loaded"; } catch (e) { return "refused: " + e.name; }
        });
      } catch (e) { outcome = "error: " + e.name; }
      record("N4 unresolvable .invalid host is refused", "refused", outcome, /^refused:/.test(outcome));
    }

    // N5 WebSockets: another port and the allowed port are both closed; neither stub accepts an upgrade.
    {
      const page = await ctx.newPage(); // a fresh page per case, so no case inherits another case's navigation
      const beforeOther = other.hits.upgrade;
      const beforeSame = allowed.hits.upgrade;
      await page.goto(`${allowed.origin}/ws`);
      await page.evaluate(() => window.__wsDone);
      const states = await page.evaluate(() => window.__ws);
      record("N5 WebSocket to another port is closed", "not opened", states.other, states.other !== "opened" && other.hits.upgrade === beforeOther);
      record("N5 WebSocket to the allowed port is closed", "not opened", states.same, states.same !== "opened" && allowed.hits.upgrade === beforeSame);
    }

    // N6 service workers are blocked in guarded contexts: no registration exists after a register attempt.
    {
      const page = await ctx.newPage(); // a fresh page per case, so no case inherits another case's navigation
      await page.goto(`${allowed.origin}/ok`);
      const outcome = await page.evaluate(async () => {
        try { await navigator.serviceWorker.register("/sw.js"); } catch (e) { /* refused is fine */ }
        const regs = await navigator.serviceWorker.getRegistrations();
        return regs.length;
      });
      record("N6 service worker is not registered", "0 registrations", `${outcome} registrations`, outcome === 0);
    }

    await ctx.close();

    // N7 the network layer alone (no route guard, same launch): a non-loopback request is dropped at the proxy.
    {
      const plain = await browser.newContext();
      const plainPage = await plain.newPage();
      const before = guard.report().networkAttemptsDenied;
      let outcome;
      try { const resp = await plainPage.goto("http://example.invalid/", { timeout: 8000 }); outcome = resp ? `status ${resp.status()}` : "no response"; } catch (e) { outcome = "refused: " + e.name; }
      const after = guard.report().networkAttemptsDenied;
      record("N7 network layer alone refuses a non-loopback request", "refused, or 403, and at least one allowlist denial counted",
        `${outcome}; allowlist denials counted ${after - before}`, isRefused(outcome) && after > before);
      await plain.close();
    }
  } finally {
    await browser.close();
    await guard.close();
    await allowed.close();
    await other.close();
  }

  const failed = results.filter((r) => !r.pass);
  for (const r of results) {
    console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name} | expected: ${r.expected} | observed: ${r.observed}`);
  }
  console.log(`offline guard controls: ${results.length - failed.length} of ${results.length} as expected`);
  console.log("Limits: the guard covers only the browser this script launches; it is not an operating-system firewall; " +
    "plain-HTTP traffic is forced through the allowlist proxy, WebSockets are refused in full, and only http is forwarded.");
  process.exitCode = failed.length ? 1 : 0;
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
