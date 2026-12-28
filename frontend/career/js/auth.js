/*
Cognito sign-up/sign-in calls (amazon-cognito-identity-js, loaded via CDN
script tag in login.html - no build step, per Decision 3).
Promise-wrapped versions of the SDK's callback-based API.

Session storage (Phase 1B): the SDK caches its tokens (access, ID, refresh)
in whatever Storage the pool is given. We hand it sessionStorage, so a sign-in
lasts for this browser tab only: reloads and page-to-page navigation in the
same tab keep it, closing the tab ends it, and nothing is written to
localStorage. (sessionStorage is per tab - a new tab starts signed out.)
getCurrentUser()+getSession() restore it and refresh expired tokens through
the SDK; there is no custom token logic here. The ACCESS token authorizes calls
to the backend (Decision 12); the ID token is unused.
Sign Out clears the SDK's keys; an access token already issued can still be
accepted by the backend until it expires (the backend does not check revocation).
*/
// Environment-specific Cognito selection. Only nonsecret public metadata lives here: region, user pool ID and app client ID.
// The environment is chosen by the exact page origin and by nothing else. No URL, query, hash, storage value or other input can select
// or override it. An origin with no entry, or an entry that is not fully resolved, selects nothing: then no user pool is created, no SDK
// key in this tab is read or changed, and no Cognito call is made. There is no fallback from one environment to another.
// The backend checks each token's issuer and app client against its own environment settings; this table only chooses the pool.
const COGNITO_ENVIRONMENTS = [
  // Canonical member sign-in is https://creatingtomorrow.net only. The www host redirects to it, and the default Render host is kept for
  // technical use only, so neither is listed here and neither selects a pool.
  {
    name: "production",
    origins: ["https://creatingtomorrow.net"],
    region: "us-east-2",
    userPoolId: "us-east-2_uLhNvjpep",
    appClientId: "5rfhr0o7799aa41a5odrt9i9hd",
  },
  // Staging: the exact staging origin with its dedicated pool and app client. These are nonsecret public identifiers from the
  // founder-supplied staging configuration (#601), recorded for review. They are not a runtime check. Staging never falls back to production.
  {
    name: "staging",
    origins: ["https://creating-tomorrow-staging.onrender.com"],
    region: "us-east-2",
    userPoolId: "us-east-2_9zyCcOMQZ",
    appClientId: "1octu0a5eb59cisvorsotf8hqu",
  },
];

// An environment is used only when all three values are present, are strings and are well formed, the pool is in the region the
// environment declares, its suffix after "<region>_" is a non-empty alphanumeric run, and no other entry uses the same pool or the same
// app client ID. A value that is not a string (or an origin list that is not an array) fails closed; it never throws. Nothing here fills
// in or repairs a value.
function isUsableCognitoEnvironment(env) {
  if (!env || typeof env.region !== "string" || typeof env.userPoolId !== "string" || typeof env.appClientId !== "string") return false;
  if (!env.region || !env.userPoolId || !env.appClientId) return false;
  if (!/^[a-z]{2}-[a-z]+-\d$/.test(env.region)) return false;
  const poolPrefix = env.region + "_";
  if (env.userPoolId.indexOf(poolPrefix) !== 0) return false;
  if (!/^[A-Za-z0-9]+$/.test(env.userPoolId.slice(poolPrefix.length))) return false; // empty, or any separator or stray character, is refused
  if (!/^[A-Za-z0-9]{10,64}$/.test(env.appClientId)) return false;
  if (COGNITO_ENVIRONMENTS.filter((other) => other && other.userPoolId === env.userPoolId).length !== 1) return false;
  return COGNITO_ENVIRONMENTS.filter((other) => other && other.appClientId === env.appClientId).length === 1;
}

function selectCognitoEnvironment(origin) {
  const matches = COGNITO_ENVIRONMENTS.filter((env) => env && Array.isArray(env.origins) && env.origins.indexOf(origin) !== -1);
  if (matches.length !== 1 || !isUsableCognitoEnvironment(matches[0])) return null; // unknown, ambiguous or unresolved: fail closed
  return matches[0];
}

const COGNITO_ENVIRONMENT = selectCognitoEnvironment((window.location && window.location.origin) || "");
const COGNITO_USER_POOL_ID = COGNITO_ENVIRONMENT ? COGNITO_ENVIRONMENT.userPoolId : null;
const COGNITO_APP_CLIENT_ID = COGNITO_ENVIRONMENT ? COGNITO_ENVIRONMENT.appClientId : null;

// Every key the SDK writes for this app client starts with this prefix. With no environment selected it is a value no SDK key can have,
// so nothing in storage matches it.
const COGNITO_KEY_PREFIX = COGNITO_APP_CLIENT_ID
  ? "CognitoIdentityServiceProvider." + COGNITO_APP_CLIENT_ID + "."
  : "\u0000no-cognito-environment\u0000.";

// Every entry point that would use the pool refuses first with this error when no environment is selected. Nothing reaches the SDK.
function cognitoUnavailable() {
  return Object.assign(new Error("Sign-in is not available on this site."), { code: "COGNITO_UNAVAILABLE" });
}

// Earlier versions let the SDK use its default (localStorage). Remove only this
// app client's leftover keys there; nothing else in localStorage is touched and
// the old tokens are not migrated (people simply sign in again).
function removeLegacyLocalStorageSession() {
  try {
    const stale = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && key.indexOf(COGNITO_KEY_PREFIX) === 0) stale.push(key);
    }
    stale.forEach((key) => window.localStorage.removeItem(key));
  } catch (e) {
    // localStorage unavailable: nothing to clean.
  }
}

// Same interface as Storage. Used only if sessionStorage is blocked, so the SDK
// can never fall back to its own default of localStorage.
function createMemoryStorage() {
  const data = {};
  return {
    get length() { return Object.keys(data).length; },
    key(i) { return Object.keys(data)[i] || null; },
    getItem(k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
    setItem(k, v) { data[k] = String(v); },
    removeItem(k) { delete data[k]; },
    clear() { Object.keys(data).forEach((k) => delete data[k]); },
  };
}

function pickSessionStorage() {
  try {
    const probe = "ct.storage-probe";
    window.sessionStorage.setItem(probe, "1");
    window.sessionStorage.removeItem(probe);
    return window.sessionStorage;
  } catch (e) {
    return createMemoryStorage();
  }
}

removeLegacyLocalStorageSession();
const cognitoSessionStorage = pickSessionStorage();

// No pool exists unless an environment is selected for this origin.
const userPool = COGNITO_ENVIRONMENT
  ? new AmazonCognitoIdentity.CognitoUserPool({
      UserPoolId: COGNITO_USER_POOL_ID,
      ClientId: COGNITO_APP_CLIENT_ID,
      Storage: cognitoSessionStorage,
    })
  : null;

// A CognitoUser only uses the pool's storage if it is told to: without the Storage
// option it falls back to the SDK default (localStorage). Every user object we
// create goes through here so tokens are only ever cached in session storage.
function newCognitoUser(email) {
  if (!userPool) throw cognitoUnavailable();
  return new AmazonCognitoIdentity.CognitoUser({ Username: email, Pool: userPool, Storage: cognitoSessionStorage });
}

// Local indicator only: are there SDK keys in this tab? It says nothing about
// whether the session is still valid - getValidSession() and the backend decide that.
// With no environment selected there are no keys for this page to use.
function hasStoredSessionKeys() {
  if (!userPool) return false;
  return !!cognitoSessionStorage.getItem(COGNITO_KEY_PREFIX + "LastAuthUser");
}

// Remove every SDK key for this app client from this tab's storage (the current
// user's, any other user's leftovers, device keys). Other keys are left alone.
function clearCognitoSessionKeys() {
  moveSessionEpoch(); // (#516) a session call that started before this clear must not write its tokens back
  const mine = [];
  for (let i = 0; i < cognitoSessionStorage.length; i++) {
    const key = cognitoSessionStorage.key(i);
    if (key && key.indexOf(COGNITO_KEY_PREFIX) === 0) mine.push(key);
  }
  mine.forEach((key) => cognitoSessionStorage.removeItem(key));
}

// (#516) Session epoch. Each deliberate change of this tab's sign-in (a sign-in, a sign-out, a deletion, a clear of the SDK keys) moves it on. An
// SDK session call that started in an earlier epoch is stale when Cognito answers: nothing it returns is written to this tab or handed back.
let sessionEpoch = 0;
function moveSessionEpoch() {
  sessionEpoch += 1;
}
// The account whose session this tab last verified for a request (#516). A forced refresh is only ever for that account.
let verifiedUsername = null;

// login.js sets this. It is false once the page is locked, so no session call starts from a locked page and none lands after the lock.
let sessionStillCurrent = () => true;
function setSessionCurrencyCheck(check) {
  sessionStillCurrent = check;
}

function staleSessionError() {
  return Object.assign(new Error("The sign-in changed while this request was running."), { code: "ACCOUNT_CHANGED" });
}

// (#516) The SDK writes tokens and the LastAuthUser pointer, and on a NotAuthorizedException it removes them, when Cognito answers. A session call
// therefore runs against a staged copy of this tab's storage: reads fall through to the tab, writes and removals stay in memory until
// commitStagedIfCurrent() applies them.
function createStagedStorage(base) {
  const ops = new Map(); // key -> value, or null for a removal
  const stagedKeys = () => {
    const names = [];
    for (let i = 0; i < base.length; i += 1) {
      const key = base.key(i);
      if (key) names.push(key);
    }
    ops.forEach((value, key) => { if (names.indexOf(key) < 0) names.push(key); });
    return names.filter((key) => !(ops.has(key) && ops.get(key) === null));
  };
  return {
    get length() { return stagedKeys().length; },
    key(i) { return stagedKeys()[i] || null; },
    getItem(key) { return ops.has(key) ? ops.get(key) : base.getItem(key); },
    setItem(key, value) { ops.set(key, String(value)); },
    removeItem(key) { ops.set(key, null); },
    clear() { stagedKeys().forEach((key) => ops.set(key, null)); },
    commit() {
      ops.forEach((value, key) => { if (value === null) base.removeItem(key); else base.setItem(key, value); });
      ops.clear();
    },
  };
}

// True while an SDK session call that started in `epoch` for `username` may still apply its answer: no sign-in, sign-out, clear or deletion has
// moved the epoch, the page is still open, and the tab's sign-in pointer names this account or none (#516, #517).
function callIsCurrent(epoch, username) {
  const pointer = cognitoSessionStorage.getItem(COGNITO_LAST_USER_KEY);
  return sessionEpoch === epoch && sessionStillCurrent() && (!pointer || pointer === username);
}

// Applies a staged session call to this tab only if it is still current (#516). A stale call writes nothing.
function commitStagedIfCurrent(staged, epoch, username) {
  if (!callIsCurrent(epoch, username)) return false;
  staged.commit();
  return true;
}

// Restores the saved session through the SDK. Resolves with a valid
// CognitoUserSession (the SDK refreshes expired tokens with the refresh token);
// rejects when there is no session or it can no longer be refreshed.
// (#517) A call in flight is shared only within one sign-in epoch: a caller after a newer sign-in never receives an older account's session.
let sessionInFlight = null;
let sessionInFlightEpoch = -1;
function getValidSession() {
  if (sessionInFlight && sessionInFlightEpoch === sessionEpoch) return sessionInFlight;
  const epoch = sessionEpoch;
  const promise = new Promise((resolve, reject) => {
    if (!userPool) return reject(cognitoUnavailable());
    const current = userPool.getCurrentUser();
    if (!current) return reject(new Error("No saved session."));
    if (!sessionStillCurrent()) return reject(staleSessionError());
    const username = current.getUsername();
    const staged = createStagedStorage(cognitoSessionStorage);
    const cognitoUser = new AmazonCognitoIdentity.CognitoUser({ Username: username, Pool: userPool, Storage: staged });
    cognitoUser.getSession((err, session) => {
      const applied = commitStagedIfCurrent(staged, epoch, username);
      if (!applied) return reject(staleSessionError());
      if (err || !session || !session.isValid()) return reject(err || new Error("Session is not valid."));
      verifiedUsername = username;
      resolve(session);
    });
  });
  sessionInFlight = promise;
  sessionInFlightEpoch = epoch;
  const clear = () => { if (sessionInFlight === promise) sessionInFlight = null; };
  promise.then(clear, clear);
  return promise;
}

// Asks the SDK for a brand-new access token with the stored refresh token. Used
// once when the backend rejects a token the browser still believed was valid.
// (#516) ownerSub is the account this page belongs to. The refresh is started only while the page is open, its tokens are written to the tab only
// if the call is still current and the answer is for that same account, and a late or foreign answer is dropped.
// (#517) Currency is checked after each SDK step, before the next provider call and before any write. A call that goes stale answers with
// staleSessionError and writes nothing, so a stale NotAuthorized is never reported, or acted on, as this account's own session ending.
function forceRefreshSession(ownerSub) {
  return new Promise((resolve, reject) => {
    if (!userPool) return reject(cognitoUnavailable());
    const current = userPool.getCurrentUser();
    if (!current) return reject(new Error("No saved session."));
    // Only the account this page verified may be refreshed. If another account now holds the tab's sign-in, nothing is sent for it.
    if (!sessionStillCurrent() || current.getUsername() !== verifiedUsername) return reject(staleSessionError());
    const username = current.getUsername();
    const epoch = sessionEpoch;
    const staged = createStagedStorage(cognitoSessionStorage);
    const cognitoUser = new AmazonCognitoIdentity.CognitoUser({ Username: username, Pool: userPool, Storage: staged });
    cognitoUser.getSession((err, session) => {
      // The session call may have refreshed the tokens on the way. If it is stale, no second refresh is started.
      if (!callIsCurrent(epoch, username)) return reject(staleSessionError());
      if (err || !session) {
        staged.commit(); // this account's own failure: the SDK's removal of its keys applies
        return reject(err || new Error("No saved session."));
      }
      cognitoUser.refreshSession(session.getRefreshToken(), (refreshErr, fresh) => {
        if (!callIsCurrent(epoch, username)) return reject(staleSessionError());
        if (refreshErr || !fresh) {
          staged.commit(); // a current NotAuthorized clears this account's keys, as the SDK intends
          return reject(refreshErr || new Error("Refresh failed."));
        }
        if (!ownerSub || tokenSubject(fresh.getAccessToken().getJwtToken()) !== ownerSub) return reject(staleSessionError());
        staged.commit();
        resolve(fresh);
      });
    });
  });
}

// (#520) A sign-out or deletion calls an SDK method that clears the signed-out name's keys when Cognito answers, possibly seconds later. In
// amazon-cognito-identity-js 6.3.20 that clear is unconditional for the name the call was made for: clearCachedUser() removes its idToken,
// accessToken, refreshToken, clockDrift and userData keys and the LastAuthUser pointer. A sign-in that starts during the wait, even under the same
// name, would lose its keys. So the call runs against a staged copy of this tab's storage, as the session calls do (#516). The staged copy is never
// committed: the page's own owner-bound clear (clearCognitoSessionKeysFor, or clearUnchangedAccountKeys) is the only thing that changes the tab.
function stagedSdkUser(username) {
  const staged = createStagedStorage(cognitoSessionStorage);
  const cognitoUser = new AmazonCognitoIdentity.CognitoUser({ Username: username, Pool: userPool, Storage: staged });
  return { cognitoUser };
}

// (#520) A newer sign-in began while this name's SDK call was pending. Its keys and pointer are kept. This name's own keys are removed only when they
// are still the ones that were there when the call began: a sign-in under this name writes a new access token, so an unchanged token means no
// newer sign-in for it. Nothing else in the tab is touched.
function clearUnchangedAccountKeys(username, tokenAtStart) {
  if (!username || !tokenAtStart) return;
  if (cognitoSessionStorage.getItem(COGNITO_KEY_PREFIX + username + ".accessToken") !== tokenAtStart) return;
  COGNITO_ACCOUNT_KEY_SUFFIXES.forEach((suffix) => cognitoSessionStorage.removeItem(COGNITO_KEY_PREFIX + username + "." + suffix));
}

// The sign-in name whose stored access token is exactly this token, or null when none or more than one matches. login.js records it with the
// page's account (#520), so owner-bound cleanup never depends on whichever account the tab holds later.
function accountNameForAccessToken(token) {
  if (!token) return null;
  const names = accountNamesInTab().filter((name) => cognitoSessionStorage.getItem(COGNITO_KEY_PREFIX + name + ".accessToken") === token);
  return names.length === 1 ? names[0] : null;
}

// Sign Out: the SDK's signOut(callback) asks Cognito to revoke this device's refresh token (if that fails, e.g. offline, we carry on), then clears
// the signed-out name's keys. Only that name's keys are cleared (#512). If no sign-in, sign-out, clear or deletion began during the wait, the full
// owner-bound clear runs (#520). If a newer sign-in began, only this name's unchanged keys go, and the newer sign-in is left alone.
function signOutCurrentUser() {
  if (!userPool) return Promise.resolve(); // no environment, so no sign-in can exist in this tab
  moveSessionEpoch(); // (#516) a session call still running when the person signs out stays stale
  const current = userPool.getCurrentUser();
  if (!current) return Promise.resolve();
  const username = current.getUsername();
  const generation = sessionEpoch;
  const tokenAtStart = cognitoSessionStorage.getItem(COGNITO_KEY_PREFIX + username + ".accessToken");
  const { cognitoUser } = stagedSdkUser(username);
  const finish = () => {
    if (sessionEpoch === generation) clearCognitoSessionKeysFor(username); // this name's keys and pointer, even if the SDK call has not answered
    else clearUnchangedAccountKeys(username, tokenAtStart);
  };
  const revoked = new Promise((resolve) => {
    const giveUp = setTimeout(resolve, 4000);
    cognitoUser.signOut(() => { clearTimeout(giveUp); resolve(); });
  });
  return revoked.then(finish, finish);
}

// The `sub` claim of an access token, or null if it cannot be read. login.js uses it to compare accounts; the server still checks the token.
function tokenSubject(token) {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const sub = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))).sub;
    return typeof sub === "string" && sub ? sub : null;
  } catch (e) {
    return null;
  }
}

// The keys amazon-cognito-identity-js writes for ONE account (its tokens, clock drift and device keys). They are matched by exact name, so an
// account whose name merely begins with another's is never mistaken for it (#512).
// The "userData" key holds the account's attributes (#520), so it is removed with the rest.
const COGNITO_ACCOUNT_KEY_SUFFIXES = ["idToken", "accessToken", "refreshToken", "clockDrift", "userData", "deviceKey", "randomPasswordKey", "deviceGroupKey"];
const COGNITO_LAST_USER_KEY = COGNITO_KEY_PREFIX + "LastAuthUser";

// Removes ONE account's keys from this tab: its own tokens and device keys, and the LastAuthUser pointer only while it names that account.
// Every other sign-in in the tab is left exactly as it was (#512).
function clearCognitoSessionKeysFor(username) {
  moveSessionEpoch(); // (#516)
  if (!username) return;
  COGNITO_ACCOUNT_KEY_SUFFIXES.forEach((suffix) => cognitoSessionStorage.removeItem(COGNITO_KEY_PREFIX + username + "." + suffix));
  if (cognitoSessionStorage.getItem(COGNITO_LAST_USER_KEY) === username) cognitoSessionStorage.removeItem(COGNITO_LAST_USER_KEY);
}

// The account names that still hold an access token in this tab (the SDK keeps one per signed-in account).
function accountNamesInTab() {
  const suffix = ".accessToken";
  const names = [];
  for (let i = 0; i < cognitoSessionStorage.length; i++) {
    const key = cognitoSessionStorage.key(i);
    if (key && key.indexOf(COGNITO_KEY_PREFIX) === 0 && key.length > COGNITO_KEY_PREFIX.length + suffix.length && key.slice(-suffix.length) === suffix) {
      names.push(key.slice(COGNITO_KEY_PREFIX.length, -suffix.length));
    }
  }
  return names;
}

// The SDK's deleteUser() clears LastAuthUser whichever account it names. If another account still holds its tokens in this tab, the pointer is put
// back for that account, so its sign-in is not lost. Only when exactly one other account is there; nothing is guessed (#512).
function keepOtherSignInPointer(deletedUsername) {
  const others = accountNamesInTab().filter((name) => name !== deletedUsername);
  const pointer = cognitoSessionStorage.getItem(COGNITO_LAST_USER_KEY);
  if (others.length === 1 && (!pointer || pointer === deletedUsername)) {
    cognitoSessionStorage.setItem(COGNITO_LAST_USER_KEY, others[0]);
  }
}

// Permanently removes the signed-in person's own sign-in account from Cognito (the SDK's deleteUser, which needs their valid session). Only called
// after their saved data has been erased on our side. It removes ONLY the account whose data was erased: ownerSub and ownerUsername are captured by
// the page before anything was sent (#510, #518). If this tab holds any other account, or another sign-in name, nothing is deleted and the call fails
// with code ACCOUNT_CHANGED, and nothing in storage is cleared. Otherwise this account's keys are removed when Cognito answers (or when the session
// has already gone), and any other sign-in in the tab keeps its keys and its pointer (#512). A sign-in that begins while Cognito's answer is pending
// keeps everything it wrote (#520).
function deleteCurrentCognitoUser(ownerSub, ownerUsername) {
  if (!userPool) return Promise.reject(cognitoUnavailable());
  moveSessionEpoch(); // (#516)
  return new Promise((resolve, reject) => {
    const current = userPool.getCurrentUser();
    if (!current) return reject(new Error("No saved session."));
    const username = current.getUsername();
    const generation = sessionEpoch;
    const tokenAtStart = cognitoSessionStorage.getItem(COGNITO_KEY_PREFIX + username + ".accessToken");
    const { cognitoUser } = stagedSdkUser(username);
    // Keys and pointer change only if no sign-in began since this call started (#520). Otherwise only this name's unchanged keys go.
    const settle = (remove) => {
      if (sessionEpoch === generation) remove();
      else clearUnchangedAccountKeys(username, tokenAtStart);
    };
    cognitoUser.getSession((err, session) => {
      // Who this tab's account is: from the live session, or from the stored token if the session has gone (its payload can still be read).
      const token = session ? session.getAccessToken().getJwtToken() : cognitoSessionStorage.getItem(COGNITO_KEY_PREFIX + username + ".accessToken");
      const subject = tokenSubject(token);
      if (!subject) return reject(err || new Error("No saved session."));
      if (!ownerSub || subject !== ownerSub || !ownerUsername || username !== ownerUsername) {
        return reject(Object.assign(new Error("A different account is signed in here."), { code: "ACCOUNT_CHANGED" }));
      }
      if (err || !session) {
        // This page's own account, whose session has gone: signed out here.
        settle(() => clearCognitoSessionKeysFor(username));
        return reject(err || new Error("No saved session."));
      }
      cognitoUser.deleteUser((deleteErr) => {
        // The answer is for the account this page deleted.
        settle(() => {
          clearCognitoSessionKeysFor(username);
          keepOtherSignInPointer(username);
        });
        return deleteErr ? reject(deleteErr) : resolve();
      });
    });
  });
}

function signUp(email, password) {
  if (!userPool) return Promise.reject(cognitoUnavailable());
  const attributeList = [
    new AmazonCognitoIdentity.CognitoUserAttribute({ Name: "email", Value: email }),
  ];
  return new Promise((resolve, reject) => {
    userPool.signUp(email, password, attributeList, null, (err, result) => {
      if (err) return reject(err);
      resolve(result);
    });
  });
}

function confirmRegistration(email, code) {
  if (!userPool) return Promise.reject(cognitoUnavailable());
  const cognitoUser = newCognitoUser(email);
  return new Promise((resolve, reject) => {
    cognitoUser.confirmRegistration(code, true, (err, result) => {
      if (err) return reject(err);
      resolve(result);
    });
  });
}

function resendConfirmationCode(email) {
  if (!userPool) return Promise.reject(cognitoUnavailable());
  const cognitoUser = newCognitoUser(email);
  return new Promise((resolve, reject) => {
    cognitoUser.resendConfirmationCode((err, result) => {
      if (err) return reject(err);
      resolve(result);
    });
  });
}

function signIn(email, password) {
  if (!userPool) return Promise.reject(cognitoUnavailable());
  moveSessionEpoch(); // (#516) a session call from the previous sign-in is stale from here on
  const authDetails = new AmazonCognitoIdentity.AuthenticationDetails({
    Username: email,
    Password: password,
  });
  const cognitoUser = newCognitoUser(email);

  return new Promise((resolve, reject) => {
    cognitoUser.authenticateUser(authDetails, {
      onSuccess: (session) => {
        resolve({
          accessToken: session.getAccessToken().getJwtToken(),
          idToken: session.getIdToken().getJwtToken(),
        });
      },
      onFailure: (err) => reject(err),
      // An invited person's first sign-in uses the temporary password from their invitation email.
      // Cognito then requires them to choose their own: hand the page a function that finishes the sign-in.
      newPasswordRequired: () => {
        resolve({
          newPasswordRequired: true,
          completeNewPassword: (newPassword) => new Promise((done, fail) => {
            cognitoUser.completeNewPasswordChallenge(newPassword, {}, {
              onSuccess: (session) => done({
                accessToken: session.getAccessToken().getJwtToken(),
                idToken: session.getIdToken().getJwtToken(),
              }),
              onFailure: (err) => fail(err),
            });
          }),
        });
      },
    });
  });
}

// "Forgot password": Cognito emails a code to the person's verified address (nothing is sent
// from our server). The page then sends the code back with the new password. The SDK reports
// "code sent" through inputVerificationCode and only calls onSuccess after the reset is done.
function requestPasswordReset(email) {
  if (!userPool) return Promise.reject(cognitoUnavailable());
  const cognitoUser = newCognitoUser(email);
  return new Promise((resolve, reject) => {
    cognitoUser.forgotPassword({
      onSuccess: () => resolve(),
      onFailure: (err) => reject(err),
      inputVerificationCode: () => resolve(),
    });
  });
}

function confirmPasswordReset(email, code, newPassword) {
  if (!userPool) return Promise.reject(cognitoUnavailable());
  const cognitoUser = newCognitoUser(email);
  return new Promise((resolve, reject) => {
    cognitoUser.confirmPassword(code, newPassword, {
      onSuccess: () => resolve(),
      onFailure: (err) => reject(err),
    });
  });
}
