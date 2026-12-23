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
const COGNITO_USER_POOL_ID = "us-east-2_uLhNvjpep";
const COGNITO_APP_CLIENT_ID = "5rfhr0o7799aa41a5odrt9i9hd";

// Every key the SDK writes for this app client starts with this prefix.
const COGNITO_KEY_PREFIX = "CognitoIdentityServiceProvider." + COGNITO_APP_CLIENT_ID + ".";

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

const userPool = new AmazonCognitoIdentity.CognitoUserPool({
  UserPoolId: COGNITO_USER_POOL_ID,
  ClientId: COGNITO_APP_CLIENT_ID,
  Storage: cognitoSessionStorage,
});

// A CognitoUser only uses the pool's storage if it is told to: without the Storage
// option it falls back to the SDK default (localStorage). Every user object we
// create goes through here so tokens are only ever cached in session storage.
function newCognitoUser(email) {
  return new AmazonCognitoIdentity.CognitoUser({ Username: email, Pool: userPool, Storage: cognitoSessionStorage });
}

// Local indicator only: are there SDK keys in this tab? It says nothing about
// whether the session is still valid - getValidSession() and the backend decide that.
function hasStoredSessionKeys() {
  return !!cognitoSessionStorage.getItem(COGNITO_KEY_PREFIX + "LastAuthUser");
}

// Remove every SDK key for this app client from this tab's storage (the current
// user's, any other user's leftovers, device keys). Other keys are left alone.
function clearCognitoSessionKeys() {
  const mine = [];
  for (let i = 0; i < cognitoSessionStorage.length; i++) {
    const key = cognitoSessionStorage.key(i);
    if (key && key.indexOf(COGNITO_KEY_PREFIX) === 0) mine.push(key);
  }
  mine.forEach((key) => cognitoSessionStorage.removeItem(key));
}

// Restores the saved session through the SDK. Resolves with a valid
// CognitoUserSession (the SDK refreshes expired tokens with the refresh token);
// rejects when there is no session or it can no longer be refreshed.
let sessionInFlight = null;
function getValidSession() {
  if (sessionInFlight) return sessionInFlight;
  sessionInFlight = new Promise((resolve, reject) => {
    const cognitoUser = userPool.getCurrentUser();
    if (!cognitoUser) return reject(new Error("No saved session."));
    cognitoUser.getSession((err, session) => {
      if (err || !session || !session.isValid()) return reject(err || new Error("Session is not valid."));
      resolve(session);
    });
  });
  const clear = () => { sessionInFlight = null; };
  sessionInFlight.then(clear, clear);
  return sessionInFlight;
}

// Asks the SDK for a brand-new access token with the stored refresh token. Used
// once when the backend rejects a token the browser still believed was valid.
function forceRefreshSession() {
  return new Promise((resolve, reject) => {
    const cognitoUser = userPool.getCurrentUser();
    if (!cognitoUser) return reject(new Error("No saved session."));
    cognitoUser.getSession((err, session) => {
      if (err || !session) return reject(err || new Error("No saved session."));
      cognitoUser.refreshSession(session.getRefreshToken(), (refreshErr, fresh) => {
        if (refreshErr || !fresh) return reject(refreshErr || new Error("Refresh failed."));
        resolve(fresh);
      });
    });
  });
}

// The sign-in name the SDK keeps this tab's current user under (LastAuthUser), or null when no user is signed in here.
function currentSdkUsername() {
  const cognitoUser = userPool.getCurrentUser();
  return cognitoUser ? cognitoUser.getUsername() : null;
}

// Remove ONE user's SDK keys (#518): CognitoIdentityServiceProvider.<clientId>.<username>.<name>, and LastAuthUser only when it names that user.
// The <name> part (idToken, accessToken, refreshToken, clockDrift, userData, device keys) never contains a dot, so a user whose sign-in name
// extends this one (for example "a@example.test" and "a@example.test.au") is not matched. Every other user's keys stay, including any sign-in
// that started in this tab after the caller captured the username.
function clearCognitoKeysForUser(username) {
  if (!username) return;
  const prefix = COGNITO_KEY_PREFIX + username + ".";
  const mine = [];
  for (let i = 0; i < cognitoSessionStorage.length; i++) {
    const key = cognitoSessionStorage.key(i);
    if (key && key.indexOf(prefix) === 0 && key.slice(prefix.length).indexOf(".") === -1) mine.push(key);
  }
  mine.forEach((key) => cognitoSessionStorage.removeItem(key));
  const lastAuthKey = COGNITO_KEY_PREFIX + "LastAuthUser";
  if (cognitoSessionStorage.getItem(lastAuthKey) === username) cognitoSessionStorage.removeItem(lastAuthKey);
}

// Sign Out: the SDK's signOut(callback) clears this user's keys and asks Cognito to
// revoke this device's refresh token (if that fails, e.g. offline, we carry on).
// Then only THAT user's keys are removed (#518). The revoke can take seconds, and a sign-in that starts during the wait keeps its keys.
function signOutCurrentUser() {
  const cognitoUser = userPool.getCurrentUser();
  const username = cognitoUser ? cognitoUser.getUsername() : null;
  const revoked = new Promise((resolve) => {
    if (!cognitoUser) return resolve();
    const giveUp = setTimeout(resolve, 4000);
    cognitoUser.signOut(() => { clearTimeout(giveUp); resolve(); });
  });
  return revoked.then(() => clearCognitoKeysForUser(username), () => clearCognitoKeysForUser(username));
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

// Permanently removes the signed-in person's own sign-in account from Cognito (the SDK's deleteUser, which needs their valid session). Only called
// after their saved data has been erased on our side. It removes ONLY the account whose data was erased (ownerSub, captured by the page before anything
// was sent, #510): the account is read from the SDK session in the same step as the delete. If this tab holds any other account, or none can be read,
// nothing is deleted and the call fails with code ACCOUNT_CHANGED.
function deleteCurrentCognitoUser(ownerSub) {
  return new Promise((resolve, reject) => {
    const cognitoUser = userPool.getCurrentUser();
    if (!cognitoUser) return reject(new Error("No saved session."));
    cognitoUser.getSession((err, session) => {
      if (err || !session) return reject(err || new Error("No saved session."));
      const subject = tokenSubject(session.getAccessToken().getJwtToken());
      if (!ownerSub || subject !== ownerSub) {
        return reject(Object.assign(new Error("A different account is signed in here."), { code: "ACCOUNT_CHANGED" }));
      }
      cognitoUser.deleteUser((deleteErr) => (deleteErr ? reject(deleteErr) : resolve()));
    });
  });
}

function signUp(email, password) {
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
  const cognitoUser = newCognitoUser(email);
  return new Promise((resolve, reject) => {
    cognitoUser.confirmRegistration(code, true, (err, result) => {
      if (err) return reject(err);
      resolve(result);
    });
  });
}

function resendConfirmationCode(email) {
  const cognitoUser = newCognitoUser(email);
  return new Promise((resolve, reject) => {
    cognitoUser.resendConfirmationCode((err, result) => {
      if (err) return reject(err);
      resolve(result);
    });
  });
}

function signIn(email, password) {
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
  const cognitoUser = newCognitoUser(email);
  return new Promise((resolve, reject) => {
    cognitoUser.confirmPassword(code, newPassword, {
      onSuccess: () => resolve(),
      onFailure: (err) => reject(err),
    });
  });
}
