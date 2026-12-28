// Environment-specific Cognito selection in auth.js (#597). The environment is chosen by the exact page origin only, and an unresolved
// environment fails closed: no user pool, no SDK key read or changed, no Cognito call, no network call.
// Synthetic values only. The environments A and B below are not real, and the SDK is a local stand-in that reads storage the way the SDK does,
// keyed by the pool's own app client, so a session from one environment can only be found by the same environment.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const AUTH = path.join(__dirname, "..", "..", "..", "frontend", "career", "js", "auth.js");
const SOURCE = fs.readFileSync(AUTH, "utf8");
const TABLE_RE = /const COGNITO_ENVIRONMENTS = \[[\s\S]*?\n\];/;

const PROD_ORIGIN = "https://creatingtomorrow.net";
const PROD_WWW_ORIGIN = "https://www.creatingtomorrow.net";
// The production values the page already used before this change. Changing them is a production change and must fail this test.
const PROD = { name: "production", region: "us-east-2", userPoolId: "us-east-2_uLhNvjpep", appClientId: "5rfhr0o7799aa41a5odrt9i9hd" };

const ENV_A = { name: "synthetic-a", origins: ["https://env-a.synthetic.test"], region: "us-east-2", userPoolId: "us-east-2_SYNTHA01", appClientId: "syntha0000000000000000000a" };
const ENV_B = { name: "synthetic-b", origins: ["https://env-b.synthetic.test"], region: "us-east-2", userPoolId: "us-east-2_SYNTHB02", appClientId: "synthb0000000000000000000b" };
const UNKNOWN_ORIGIN = "https://staging-like.synthetic.test";

class MemoryStorage {
  constructor(seed = {}) { this.map = new Map(Object.entries(seed)); }
  get length() { return this.map.size; }
  key(i) { const keys = [...this.map.keys()]; return i < keys.length ? keys[i] : null; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
  clear() { this.map.clear(); }
  snapshot() { return Object.fromEntries(this.map); }
}

function fakeToken(sub) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none" })}.${b64({ sub })}.synthetic`;
}

function sessionFromToken(token) {
  return {
    isValid: () => true,
    getAccessToken: () => ({ getJwtToken: () => token }),
    getIdToken: () => ({ getJwtToken: () => token }),
    getRefreshToken: () => ({ getToken: () => "synthetic-refresh" }),
  };
}

// Keys the SDK writes for one account in one app client.
function sdkKeys(clientId, username, sub) {
  const p = `CognitoIdentityServiceProvider.${clientId}.`;
  return {
    [`${p}${username}.accessToken`]: fakeToken(sub),
    [`${p}${username}.idToken`]: fakeToken(sub),
    [`${p}${username}.refreshToken`]: "synthetic-refresh",
    [`${p}LastAuthUser`]: username,
  };
}

function newCalls() {
  return { pools: [], users: [], getSession: [], refresh: [], signOut: [], deleteUser: [], authenticate: [], signUp: [], forgot: [], confirm: [], confirmReg: [], resend: [], fetch: [] };
}

// A stand-in for amazon-cognito-identity-js. Current user and session reads go through the storage under the pool's own client ID.
function makeSdk(calls) {
  const prefixOf = (clientId) => `CognitoIdentityServiceProvider.${clientId}.`;
  class CognitoUserPool {
    constructor(cfg) { calls.pools.push(cfg); this.cfg = cfg; }
    getCurrentUser() {
      const last = this.cfg.Storage.getItem(prefixOf(this.cfg.ClientId) + "LastAuthUser");
      return last ? new CognitoUser({ Username: last, Pool: this, Storage: this.cfg.Storage }) : null;
    }
    signUp(email, password, attrs, _validation, cb) { calls.signUp.push(email); cb(null, { user: { username: email } }); }
  }
  class CognitoUser {
    constructor(opts) { this.opts = opts; calls.users.push(opts.Username); }
    getUsername() { return this.opts.Username; }
    tokenKey() { return prefixOf(this.opts.Pool.cfg.ClientId) + this.opts.Username + ".accessToken"; }
    getSession(cb) {
      calls.getSession.push(this.opts.Username);
      const token = this.opts.Storage.getItem(this.tokenKey());
      if (!token) return cb(new Error("No current user."), null);
      cb(null, sessionFromToken(token));
    }
    refreshSession(_rt, cb) { calls.refresh.push(this.opts.Username); cb(new Error("refresh not expected in these tests"), null); }
    signOut(cb) { calls.signOut.push(this.opts.Username); cb(); }
    deleteUser(cb) { calls.deleteUser.push(this.opts.Username); cb(null); }
    authenticateUser(_details, cbs) {
      calls.authenticate.push(this.opts.Username);
      cbs.onSuccess(sessionFromToken(fakeToken("sub-signed-in")));
    }
    forgotPassword(cbs) { calls.forgot.push(this.opts.Username); cbs.onSuccess(); }
    confirmPassword(_code, _pw, cbs) { calls.confirm.push(this.opts.Username); cbs.onSuccess(); }
    confirmRegistration(_code, _force, cb) { calls.confirmReg.push(this.opts.Username); cb(null, "SUCCESS"); }
    resendConfirmationCode(cb) { calls.resend.push(this.opts.Username); cb(null, {}); }
  }
  class CognitoUserAttribute { constructor(o) { this.o = o; } }
  class AuthenticationDetails { constructor(o) { this.o = o; } }
  return { CognitoUserPool, CognitoUser, CognitoUserAttribute, AuthenticationDetails };
}

// Loads auth.js exactly as the page does, with a chosen origin and optionally a synthetic environment table.
function load({ origin, table, storage = new MemoryStorage(), localStore = new MemoryStorage(), href, search = "", calls = newCalls() }) {
  let src = SOURCE;
  if (table !== undefined) {
    assert.equal(SOURCE.match(new RegExp(TABLE_RE.source, "g")).length, 1, "exactly one environment table in auth.js");
    src = src.replace(TABLE_RE, () => "const COGNITO_ENVIRONMENTS = " + JSON.stringify(table, null, 2) + ";");
  }
  const sandbox = {
    window: {
      location: { origin, href: href || `${origin}/career/login.html`, search, hash: "" },
      sessionStorage: storage,
      localStorage: localStore,
    },
    AmazonCognitoIdentity: makeSdk(calls),
    fetch: (...args) => { calls.fetch.push(args); return Promise.reject(new Error("no network in tests")); },
    atob, console, setTimeout, clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: "auth.js" });
  return { sandbox, storage, localStore, calls };
}

const selected = (ctx) => vm.runInContext("COGNITO_ENVIRONMENT ? COGNITO_ENVIRONMENT.name : null", ctx.sandbox);
const run = (ctx, expr) => vm.runInContext(expr, ctx.sandbox);

// ---- The production entry is unchanged ----

test("the canonical production origin selects the existing pool and app client, and nothing else changes for it", async () => {
  for (const origin of [PROD_ORIGIN]) {
    const ctx = load({ origin });
    assert.equal(selected(ctx), PROD.name, `${origin} selects production`);
    assert.equal(run(ctx, "COGNITO_USER_POOL_ID"), PROD.userPoolId);
    assert.equal(run(ctx, "COGNITO_APP_CLIENT_ID"), PROD.appClientId);
    assert.equal(ctx.calls.pools.length, 1, "one pool is created");
    assert.equal(ctx.calls.pools[0].UserPoolId, PROD.userPoolId);
    assert.equal(ctx.calls.pools[0].ClientId, PROD.appClientId);
    assert.strictEqual(ctx.calls.pools[0].Storage, ctx.storage, "tokens stay in this tab's session storage");
    assert.equal(run(ctx, "hasStoredSessionKeys()"), false, "nothing to restore on a fresh tab");
  }
});

test("production sign-in still reaches the production pool through the SDK", async () => {
  const ctx = load({ origin: PROD_ORIGIN });
  const result = await run(ctx, 'signIn("person@synthetic.test", "synthetic-pw")');
  assert.equal(typeof result.accessToken, "string");
  assert.deepEqual(ctx.calls.authenticate, ["person@synthetic.test"]);
});

test("the production values appear exactly once in source, in the environment table", () => {
  assert.equal(SOURCE.split(PROD.userPoolId).length - 1, 1);
  assert.equal(SOURCE.split(PROD.appClientId).length - 1, 1);
});

// ---- Unresolved environments fail closed ----

test("an origin with no entry selects nothing, builds no pool and touches nothing", async () => {
  const seeded = sdkKeys(PROD.appClientId, "person@synthetic.test", "sub-prod");
  const storage = new MemoryStorage(seeded);
  const ctx = load({ origin: UNKNOWN_ORIGIN, storage });
  assert.equal(selected(ctx), null);
  assert.equal(ctx.calls.pools.length, 0, "no user pool is created");
  assert.equal(run(ctx, "hasStoredSessionKeys()"), false);
  assert.deepEqual(storage.snapshot(), seeded, "production-looking keys in this tab are left exactly as they were");
});

test("every entry point refuses before it reaches the SDK, and the tab is unchanged", async () => {
  const seeded = { ...sdkKeys(PROD.appClientId, "person@synthetic.test", "sub-prod"), unrelated: "keep" };
  const storage = new MemoryStorage(seeded);
  const ctx = load({ origin: UNKNOWN_ORIGIN, storage });
  const expectRefusal = async (expr) => {
    await assert.rejects(() => run(ctx, expr), (err) => err.code === "COGNITO_UNAVAILABLE", expr);
  };
  await expectRefusal('signIn("a@synthetic.test", "pw")');
  await expectRefusal('signUp("a@synthetic.test", "pw")');
  await expectRefusal('confirmRegistration("a@synthetic.test", "123456")');
  await expectRefusal('resendConfirmationCode("a@synthetic.test")');
  await expectRefusal('requestPasswordReset("a@synthetic.test")');
  await expectRefusal('confirmPasswordReset("a@synthetic.test", "123456", "pw")');
  await expectRefusal("getValidSession()");
  await expectRefusal('forceRefreshSession("sub-prod")');
  await expectRefusal('deleteCurrentCognitoUser("sub-prod", "person@synthetic.test")');
  await run(ctx, "signOutCurrentUser()"); // nothing signed in here, so it resolves without touching anything
  run(ctx, "clearCognitoSessionKeys()");
  assert.equal(run(ctx, "hasStoredSessionKeys()"), false);
  for (const name of ["users", "getSession", "refresh", "signOut", "deleteUser", "authenticate", "signUp", "forgot", "confirm", "confirmReg", "resend", "fetch"]) {
    assert.equal(ctx.calls[name].length, 0, `no ${name} call under an unresolved environment`);
  }
  assert.deepEqual(storage.snapshot(), seeded, "the tab's storage is unchanged");
});

test("the origin is matched exactly: look-alike, scheme, port and null origins select nothing", () => {
  const table = [ENV_A];
  assert.equal(selected(load({ origin: "https://env-a.synthetic.test", table })), ENV_A.name, "control: the exact origin selects");
  for (const origin of [
    "http://env-a.synthetic.test",
    "https://env-a.synthetic.test.evil.example",
    "https://env-a.synthetic.test:8443",
    "https://env-a.synthetic.test/",
    "https://sub.env-a.synthetic.test",
    "null",
    "",
  ]) {
    assert.equal(selected(load({ origin, table })), null, `${JSON.stringify(origin)} selects nothing`);
  }
});

test("an entry that is not fully resolved, or whose pool is in another region, is never used", () => {
  const origin = ENV_A.origins[0];
  const variants = [
    { ...ENV_A, appClientId: "" },
    { ...ENV_A, userPoolId: "" },
    { ...ENV_A, region: "" },
    { ...ENV_A, userPoolId: "us-west-2_SYNTHA01" },
  ];
  for (const env of variants) {
    assert.equal(selected(load({ origin, table: [env] })), null, JSON.stringify(env));
  }
});

test("no query, hash, storage value or other input chooses or overrides the environment", () => {
  const seededLocal = new MemoryStorage({ "ct.cognito.env": "synthetic-a", [`CognitoIdentityServiceProvider.${ENV_A.appClientId}.LastAuthUser`]: "a@synthetic.test" });
  const unknown = load({
    origin: UNKNOWN_ORIGIN,
    href: `${UNKNOWN_ORIGIN}/career/login.html?env=synthetic-a&userPoolId=${ENV_A.userPoolId}&appClientId=${ENV_A.appClientId}#synthetic-a`,
    search: `?env=synthetic-a&userPoolId=${ENV_A.userPoolId}&appClientId=${ENV_A.appClientId}`,
    localStore: seededLocal,
    table: [ENV_A],
  });
  assert.equal(selected(unknown), null, "a URL that names another environment does not select it");
  assert.equal(unknown.calls.pools.length, 0);

  const prod = load({ origin: PROD_ORIGIN, search: `?userPoolId=${ENV_A.userPoolId}&appClientId=${ENV_A.appClientId}`, localStore: seededLocal });
  assert.equal(run(prod, "COGNITO_USER_POOL_ID"), PROD.userPoolId, "the origin still decides: production keeps production values");
  assert.equal(run(prod, "COGNITO_APP_CLIENT_ID"), PROD.appClientId);
});

// ---- A and B are kept apart ----

test("same-environment acceptance: environment A restores and refreshes only its own session", async () => {
  const storage = new MemoryStorage(sdkKeys(ENV_A.appClientId, "a@synthetic.test", "sub-a"));
  const ctx = load({ origin: ENV_A.origins[0], storage, table: [ENV_A, ENV_B] });
  assert.equal(selected(ctx), ENV_A.name);
  assert.equal(run(ctx, "hasStoredSessionKeys()"), true);
  const session = await run(ctx, "getValidSession()");
  assert.equal(session.getAccessToken().getJwtToken(), fakeToken("sub-a"));
  assert.equal(ctx.calls.pools[0].ClientId, ENV_A.appClientId);
  assert.equal(ctx.calls.pools[0].UserPoolId, ENV_A.userPoolId);
  assert.deepEqual(ctx.calls.getSession, ["a@synthetic.test"]);
});

test("issuer and client rejection: environment B's session is invisible to environment A, even under the same account name", async () => {
  const storage = new MemoryStorage({ ...sdkKeys(ENV_B.appClientId, "shared@synthetic.test", "sub-b") });
  const underA = load({ origin: ENV_A.origins[0], storage, table: [ENV_A, ENV_B] });
  assert.equal(run(underA, "hasStoredSessionKeys()"), false, "A does not see B's pointer");
  await assert.rejects(() => run(underA, "getValidSession()"), /No saved session\./);
  assert.equal(underA.calls.getSession.length, 0, "no session call is sent for B's account");
  assert.equal(underA.calls.refresh.length, 0);
  assert.equal(run(underA, "accountNamesInTab().length"), 0);

  const underB = load({ origin: ENV_B.origins[0], storage, table: [ENV_A, ENV_B] });
  assert.equal(run(underB, "hasStoredSessionKeys()"), true, "control: B sees its own session");
  const session = await run(underB, "getValidSession()");
  assert.equal(session.getAccessToken().getJwtToken(), fakeToken("sub-b"));
  assert.equal(underB.calls.pools[0].ClientId, ENV_B.appClientId);
});

test("session storage separation: signing out or clearing in environment A leaves environment B's keys exactly as they were", async () => {
  const bKeys = sdkKeys(ENV_B.appClientId, "b@synthetic.test", "sub-b");
  const aKeys = sdkKeys(ENV_A.appClientId, "a@synthetic.test", "sub-a");
  const storage = new MemoryStorage({ ...bKeys, ...aKeys });
  const ctx = load({ origin: ENV_A.origins[0], storage, table: [ENV_A, ENV_B] });
  await run(ctx, "signOutCurrentUser()");
  for (const [k, v] of Object.entries(aKeys)) assert.equal(storage.getItem(k), null, `A key removed on sign-out: ${k.split(".").pop()}`);
  for (const [k, v] of Object.entries(bKeys)) assert.equal(storage.getItem(k), v, `B key kept on sign-out: ${k.split(".").pop()}`);

  const again = new MemoryStorage({ ...bKeys, ...sdkKeys(ENV_A.appClientId, "a@synthetic.test", "sub-a") });
  const ctx2 = load({ origin: ENV_A.origins[0], storage: again, table: [ENV_A, ENV_B] });
  run(ctx2, "clearCognitoSessionKeys()");
  assert.deepEqual(again.snapshot(), bKeys, "a clear removes only environment A's keys");
});

test("no account is rehydrated across environments, even when the other environment is the only one with a session", async () => {
  const storage = new MemoryStorage(sdkKeys(ENV_B.appClientId, "b@synthetic.test", "sub-b"));
  const ctx = load({ origin: UNKNOWN_ORIGIN, storage, table: [ENV_A, ENV_B] });
  assert.equal(selected(ctx), null);
  assert.equal(run(ctx, "hasStoredSessionKeys()"), false);
  await assert.rejects(() => run(ctx, "getValidSession()"), (err) => err.code === "COGNITO_UNAVAILABLE");
  assert.equal(ctx.calls.getSession.length, 0);
  assert.equal(ctx.calls.users.length, 0, "no SDK user object is created for the other environment's account");
});

// ---- Staging pathway (#599): the origin is recorded, the values are never guessed, and staging selects nothing until they are reviewed ----

const STAGING_ORIGIN = "https://creating-tomorrow-staging.onrender.com";
// #601: the reviewed staging values, as recorded in auth.js. Public, nonsecret identifiers.
const STAGING_REVIEWED = { name: "staging", region: "us-east-2", userPoolId: "us-east-2_9zyCcOMQZ", appClientId: "1octu0a5eb59cisvorsotf8hqu" };
const PROD_ENTRY = { name: "production", origins: [PROD_ORIGIN], region: PROD.region, userPoolId: PROD.userPoolId, appClientId: PROD.appClientId };
// Synthetic staging values for the pathway test only. They are not the staging environment's values.
const STAGING_SYNTH = { name: "staging", origins: [STAGING_ORIGIN], region: "us-east-2", userPoolId: "us-east-2_SYNTHSTG1", appClientId: "syntstg00000000000000000a" };

test("#601 the shipped staging entry selects only the exact staging origin, with its own pool and client", async () => {
  const ctx = load({ origin: STAGING_ORIGIN });
  assert.equal(selected(ctx), "staging");
  assert.equal(run(ctx, "COGNITO_USER_POOL_ID"), STAGING_REVIEWED.userPoolId);
  assert.equal(run(ctx, "COGNITO_APP_CLIENT_ID"), STAGING_REVIEWED.appClientId);
  assert.equal(ctx.calls.pools.length, 1, "one staging pool is created");
  assert.equal(ctx.calls.pools[0].UserPoolId, STAGING_REVIEWED.userPoolId);
  assert.equal(ctx.calls.pools[0].ClientId, STAGING_REVIEWED.appClientId);
  assert.notEqual(ctx.calls.pools[0].UserPoolId, PROD.userPoolId, "never the production pool");
  assert.notEqual(ctx.calls.pools[0].ClientId, PROD.appClientId, "never the production app client");
  assert.equal(run(ctx, "hasStoredSessionKeys()"), false, "nothing to restore on a fresh tab");
});

test("#601 the shipped table records the reviewed staging values, the canonical production origin only, and each value once in source", () => {
  const table = vm.runInNewContext(SOURCE.match(TABLE_RE)[0] + "\nCOGNITO_ENVIRONMENTS;", {});
  const staging = table.find((env) => env.name === "staging");
  assert.ok(staging, "a staging entry is recorded");
  assert.deepEqual(staging.origins, [STAGING_ORIGIN]);
  assert.equal(staging.region, STAGING_REVIEWED.region);
  assert.equal(staging.userPoolId, STAGING_REVIEWED.userPoolId);
  assert.equal(staging.appClientId, STAGING_REVIEWED.appClientId);
  const prod = table.find((env) => env.name === "production");
  assert.deepEqual(prod.origins, [PROD_ORIGIN], "production lists only the canonical origin");
  assert.equal(table.filter((env) => env.userPoolId).length, 2, "one production pool and one staging pool");
  assert.equal(SOURCE.split(STAGING_REVIEWED.userPoolId).length - 1, 1, "staging pool appears once in source");
  assert.equal(SOURCE.split(STAGING_REVIEWED.appClientId).length - 1, 1, "staging client appears once in source");
});

test("when reviewed staging values are present and well formed, staging selects its own pool and production is unchanged", () => {
  const table = [PROD_ENTRY, STAGING_SYNTH];
  const stg = load({ origin: STAGING_ORIGIN, table });
  assert.equal(selected(stg), "staging");
  assert.equal(stg.calls.pools[0].UserPoolId, STAGING_SYNTH.userPoolId);
  assert.equal(stg.calls.pools[0].ClientId, STAGING_SYNTH.appClientId);
  const prod = load({ origin: PROD_ORIGIN, table });
  assert.equal(selected(prod), PROD.name);
  assert.equal(prod.calls.pools[0].UserPoolId, PROD.userPoolId);
});

test("a staging entry that reuses the production pool is refused for both origins", () => {
  const table = [PROD_ENTRY, { ...STAGING_SYNTH, userPoolId: PROD.userPoolId }];
  assert.equal(selected(load({ origin: STAGING_ORIGIN, table })), null);
  assert.equal(selected(load({ origin: PROD_ORIGIN, table })), null, "a shared pool fails closed for every entry that uses it");
});

test("malformed staging values are refused: wrong region, a pool outside its region, and a client ID with an unexpected shape", () => {
  const cases = [
    { ...STAGING_SYNTH, region: "eu-west-1" },
    { ...STAGING_SYNTH, region: "us-east-2 " },
    { ...STAGING_SYNTH, userPoolId: "us-west-2_SYNTHSTG1" },
    { ...STAGING_SYNTH, userPoolId: "us-east-2_SYNTH STG" },
    { ...STAGING_SYNTH, appClientId: "short" },
    { ...STAGING_SYNTH, appClientId: "bad client id!!" },
  ];
  for (const bad of cases) {
    const ctx = load({ origin: STAGING_ORIGIN, table: [PROD_ENTRY, bad] });
    assert.equal(selected(ctx), null, `refused: ${JSON.stringify(bad)}`);
    assert.equal(ctx.calls.pools.length, 0, "no pool is created for a refused entry");
  }
});

test("an origin listed under two entries is ambiguous and selects nothing", () => {
  const ambiguous = { name: "second", origins: [PROD_ORIGIN], region: "us-east-2", userPoolId: "us-east-2_SYNTHX03", appClientId: "synthx000000000000000000x" };
  const ctx = load({ origin: PROD_ORIGIN, table: [PROD_ENTRY, ambiguous] });
  assert.equal(selected(ctx), null);
  assert.equal(ctx.calls.pools.length, 0);
});

test("staging look-alikes select nothing, even when the reviewed staging values are present", () => {
  const table = [PROD_ENTRY, STAGING_SYNTH];
  for (const origin of [STAGING_ORIGIN + ".evil.test", "http://creating-tomorrow-staging.onrender.com", STAGING_ORIGIN + ":443", "https://creating-tomorrow-staging.onrender.com.synthetic.test"]) {
    assert.equal(selected(load({ origin, table })), null, `${origin} selects nothing`);
  }
});

// ---- #601: the shipped table, through auth.js, for the canonical production origin, www, the Render host and staging ----

const RENDER_PROD_ORIGIN = "https://creating-tomorrow.onrender.com";

test("#601 the canonical production origin is the only member sign-in origin: www and the default Render host select nothing", async () => {
  for (const origin of [PROD_WWW_ORIGIN, RENDER_PROD_ORIGIN]) {
    const ctx = load({ origin });
    assert.equal(selected(ctx), null, `${origin} selects nothing`);
    assert.equal(ctx.calls.pools.length, 0, `${origin} creates no pool`);
    assert.equal(ctx.calls.fetch.length, 0, `${origin} makes no network call`);
    await assert.rejects(async () => run(ctx, 'signIn("person@synthetic.test", "synthetic-pw")'), (err) => err.code === "COGNITO_UNAVAILABLE");
    assert.equal(ctx.calls.authenticate.length, 0, `${origin}: no sign-in reaches the SDK`);
  }
});

test("#601 the shipped table: look-alike, port, scheme, trailing-dot and local origins of both environments select nothing", () => {
  const variants = [
    "https://creatingtomorrow.net.evil.example", "https://creatingtomorrow.net:8443", "http://creatingtomorrow.net",
    "https://creatingtomorrow.net.", "https://creatingtomorrow.netx", "https://www.creatingtomorrow.net.evil.example",
    "https://staging.creatingtomorrow.net", "https://creating-tomorrow-staging.onrender.com.evil.example",
    "https://creating-tomorrow-staging.onrender.com:8443", "http://creating-tomorrow-staging.onrender.com",
    "https://localhost:3000", "http://127.0.0.1:8080",
  ];
  for (const origin of variants) {
    const ctx = load({ origin });
    assert.equal(selected(ctx), null, `${origin} selects nothing`);
    assert.equal(ctx.calls.pools.length, 0, `${origin} creates no pool`);
  }
});

test("#601 the shipped table: production keys in this tab are never read as a staging session and survive a staging sign-in and sign-out", async () => {
  const prodKeys = sdkKeys(PROD.appClientId, "prod@synthetic.test", "sub-prod");
  const storage = new MemoryStorage({ ...prodKeys });
  const ctx = load({ origin: STAGING_ORIGIN, storage });
  assert.equal(run(ctx, "hasStoredSessionKeys()"), false, "production keys are not a staging session");
  await run(ctx, 'signIn("staging@synthetic.test", "synthetic-pw")');
  assert.deepEqual(ctx.calls.authenticate, ["staging@synthetic.test"]);
  run(ctx, "signOutCurrentUser()");
  for (const [k, v] of Object.entries(prodKeys)) assert.equal(storage.getItem(k), v, `production key unchanged: ${k.split(".").pop()}`);
});

// ---- #600: duplicate client IDs, the pool suffix, and values of the wrong type fail closed ----
// Synthetic values only, as above. Each refused case also checks that no pool is created.

test("#600: two configured entries that share an app client ID are both refused, even when their pools differ", () => {
  const sharesClient = { ...STAGING_SYNTH, appClientId: PROD.appClientId };
  const table = [PROD_ENTRY, sharesClient];
  for (const origin of [PROD_ORIGIN, STAGING_ORIGIN]) {
    const ctx = load({ origin, table });
    assert.equal(selected(ctx), null, `${origin} selects nothing while a client ID is shared`);
    assert.equal(ctx.calls.pools.length, 0, "no pool is created for a shared client ID");
  }
});

test("#600 positive control: distinct pools and distinct client IDs are both selected", () => {
  const table = [PROD_ENTRY, STAGING_SYNTH];
  assert.equal(selected(load({ origin: PROD_ORIGIN, table })), PROD.name);
  assert.equal(selected(load({ origin: STAGING_ORIGIN, table })), STAGING_SYNTH.name);
});

test("#600: an unresolved staging entry with null values does not block production, and selects nothing itself", () => {
  const unresolved = { name: "staging", origins: [STAGING_ORIGIN], region: null, userPoolId: null, appClientId: null };
  assert.equal(selected(load({ origin: PROD_ORIGIN, table: [PROD_ENTRY, unresolved] })), PROD.name);
  const ctx = load({ origin: STAGING_ORIGIN, table: [PROD_ENTRY, unresolved] });
  assert.equal(selected(ctx), null);
  assert.equal(ctx.calls.pools.length, 0);
});

test("#600: a pool suffix that is empty, or has a separator or a stray character, is refused", () => {
  const suffixes = ["us-east-2_", "us-east-2__SYNTHSTG1", "us-east-2_SYNTH-STG", "us-east-2_SYNTH_STG", "us-east-2_SYNTH.STG",
    "us-east-2_SYNTH STG", "us-east-2_SYNTHSTG1/", "us-east-2_SYNTHSTG1 "];
  for (const userPoolId of suffixes) {
    const ctx = load({ origin: STAGING_ORIGIN, table: [PROD_ENTRY, { ...STAGING_SYNTH, userPoolId }] });
    assert.equal(selected(ctx), null, `refused pool ${JSON.stringify(userPoolId)}`);
    assert.equal(ctx.calls.pools.length, 0, `no pool for ${JSON.stringify(userPoolId)}`);
  }
  assert.equal(selected(load({ origin: STAGING_ORIGIN, table: [PROD_ENTRY, STAGING_SYNTH] })), "staging", "a well-formed suffix is accepted");
});

test("#600: values of the wrong type, and an origin list that is not an array, fail closed without throwing", () => {
  const cases = [
    { ...STAGING_SYNTH, userPoolId: 12345 },
    { ...STAGING_SYNTH, appClientId: ["syntstg00000000000000000a"] },
    { ...STAGING_SYNTH, region: { id: "us-east-2" } },
    { ...STAGING_SYNTH, origins: STAGING_ORIGIN },
    { ...STAGING_SYNTH, origins: undefined },
    null,
  ];
  for (const bad of cases) {
    let ctx;
    assert.doesNotThrow(() => { ctx = load({ origin: STAGING_ORIGIN, table: [PROD_ENTRY, bad] }); }, `loads without throwing: ${JSON.stringify(bad)}`);
    assert.equal(selected(ctx), null, `refused: ${JSON.stringify(bad)}`);
    assert.equal(ctx.calls.pools.length, 0, "no pool is created");
    assert.equal(selected(load({ origin: PROD_ORIGIN, table: [PROD_ENTRY, bad] })), PROD.name, "production still loads beside the refused entry");
  }
});
