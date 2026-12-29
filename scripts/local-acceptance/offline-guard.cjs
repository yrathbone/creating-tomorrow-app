// Offline browser guard for the local acceptance checks (#600). Enforced, not observed.
//
// Three layers. Each one works without the others:
// 1. Network allowlist: the browser sends all of its plain-HTTP traffic through a forward proxy on 127.0.0.1 that this module starts.
//    The proxy forwards a request only when its target is exactly the one allowed origin. Every other request, including a redirect
//    to another port on loopback, gets 403 and is counted. CONNECT and WebSocket upgrades are refused. Loopback is not bypassed.
// 2. Route: every guarded context aborts each request whose origin is not the allowed origin, and closes every WebSocket, before the
//    request leaves the browser. Routes do not see every redirect in Chromium, which is why layer 1 exists.
// 3. Page capability: service workers are blocked in guarded contexts.
// Every refusal is recorded by origin only: no path, no query, no member data.
//
// Limits: this covers only the browser that this module launches. It is not an operating-system firewall. It does not cover the
// Python harness, other processes, or browsers started outside this module. Only plain HTTP to the allowed origin is forwarded, so
// the allowed base must be an http loopback address. WebSockets are refused in full, so a page feature that needs one will not work
// in these checks. The harness serves the approved SDK and the mocked AI and Cognito answers locally, so the allowed origin is
// the only origin these checks need.
const http = require("node:http");

// baseUrl null: a check whose pages are answered entirely by its own route handler. Then nothing is forwarded at all.
function offlineGuard(baseUrl) {
  const allowed = baseUrl === null ? null : new URL(baseUrl);
  if (allowed && (allowed.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(allowed.hostname))) {
    throw new Error(`offline guard: the base must be an http loopback address; got ${allowed.origin}`);
  }
  const allowedOrigin = allowed ? allowed.origin : null;
  const BACKGROUND_FLAGS = ["--disable-background-networking", "--disable-component-update", "--disable-sync", "--no-first-run", "--disable-domain-reliability"];
  const state = { refusedOrigins: [], webSocketsClosed: 0, networkAttemptsDenied: 0, forwarded: 0 };
  let proxy = null;

  function remember(origin) {
    if (!state.refusedOrigins.includes(origin)) state.refusedOrigins.push(origin);
  }

  function deny(origin, res) {
    state.networkAttemptsDenied += 1;
    remember(origin);
    if (res) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Refused by the offline acceptance guard (#600).");
    }
  }

  async function start() {
    proxy = http.createServer((req, res) => {
      let target = null;
      try {
        target = new URL(req.url);
      } catch (e) {
        target = null;
      }
      if (!allowed || !target || target.protocol !== "http:" || target.host !== allowed.host) {
        deny(target ? target.origin : "unparsed", res);
        return;
      }
      const headers = { ...req.headers, host: allowed.host };
      delete headers["proxy-connection"];
      delete headers["proxy-authorization"];
      const upstream = http.request({
        host: allowed.hostname,
        port: allowed.port || 80,
        method: req.method,
        path: target.pathname + target.search,
        headers,
      }, (up) => {
        state.forwarded += 1;
        res.writeHead(up.statusCode || 502, up.headers);
        up.pipe(res);
      });
      upstream.on("error", () => {
        if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        res.end();
      });
      req.pipe(upstream);
    });
    proxy.on("connect", (req, socket) => {
      deny(`CONNECT ${req.url}`, null);
      socket.destroy();
    });
    proxy.on("upgrade", (req, socket) => {
      deny(`upgrade ${req.url}`, null);
      socket.destroy();
    });
    proxy.unref();
    await new Promise((resolve, reject) => {
      proxy.once("error", reject);
      proxy.listen(0, "127.0.0.1", resolve);
    });
    return proxy;
  }

  // Options for chromium.launch(). Every connection goes through the allowlist proxy: no bypass list.
  function launchOptions(options = {}) {
    if (!proxy) throw new Error("offline guard: start() must complete before the browser is launched");
    const args = [...(options.args || []), ...BACKGROUND_FLAGS.filter((f) => !(options.args || []).includes(f))];
    return { ...options, args, proxy: { server: `http://127.0.0.1:${proxy.address().port}` } };
  }

  // A context in which only the allowed origin is reachable, service workers are blocked and WebSockets are closed.
  async function newContext(browser, options = {}) {
    const context = await browser.newContext({ ...options, serviceWorkers: "block" });
    await context.routeWebSocket(/.*/, (ws) => {
      state.webSocketsClosed += 1;
      ws.close({ code: 1008, reason: "offline acceptance" });
    });
    await context.route("**/*", (route) => {
      let origin = "unparsed";
      try {
        origin = new URL(route.request().url()).origin;
      } catch (e) {
        origin = "unparsed";
      }
      if (allowedOrigin !== null && origin === allowedOrigin) return route.continue();
      remember(origin);
      return route.abort("blockedbyclient");
    });
    return context;
  }

  function report() {
    return {
      allowedOrigin,
      refusedOrigins: [...state.refusedOrigins],
      webSocketsClosed: state.webSocketsClosed,
      networkAttemptsDenied: state.networkAttemptsDenied,
      forwardedToAllowedOrigin: state.forwarded,
      clean: state.refusedOrigins.length === 0 && state.webSocketsClosed === 0 && state.networkAttemptsDenied === 0,
    };
  }

  async function close() {
    if (!proxy) return;
    const server = proxy;
    proxy = null;
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return { start, launchOptions, newContext, report, close };
}

// Prints one guard line and returns true only when nothing left the allowed origin and no WebSocket was attempted.
function printGuardReport(guard, label = "offline guard") {
  const r = guard.report();
  console.log(`${label}: allowed origin ${r.allowedOrigin}; refused origins ${JSON.stringify(r.refusedOrigins)}; ` +
    `WebSockets closed ${r.webSocketsClosed}; requests denied at the network allowlist ${r.networkAttemptsDenied}; ` +
    `forwarded to the allowed origin ${r.forwardedToAllowedOrigin}`);
  return r.clean;
}

module.exports = { offlineGuard, printGuardReport };
