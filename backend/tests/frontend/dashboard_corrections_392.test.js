// Issue #392: (1) a successful profile-basics save shows the saved name on My User ID without a request, and failed
// saves never show the unsaved value; (2) the signed-in dashboard tab has a generic title, and the sign-in title comes
// back on sign-out and on every auth transition. Runs the real frontend files in a VM with stubs - no browser needed.
// Run:  node --test backend/tests/frontend/*.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career");
const loginJs = fs.readFileSync(path.join(FRONTEND, "login.js"), "utf8");
const profileBasicsJs = fs.readFileSync(path.join(FRONTEND, "js", "profileBasics.js"), "utf8");
const myUserIdJs = fs.readFileSync(path.join(FRONTEND, "js", "myUserId.js"), "utf8");

function element(id) {
  return { id, textContent: "", value: "", hidden: false };
}

// A bare VM with only the My User ID name element, plus profileBasics state and a stub fetch that records calls.
function loadMyUserId(displayName) {
  const elements = { "my-user-id-name": element("my-user-id-name") };
  const calls = [];
  const sandbox = {
    document: { getElementById: (id) => elements[id] || null },
    profileBasics: { display_name: displayName, contact_line: null, links: null },
    authedFetch: async (url) => { calls.push(url); throw new Error("no network expected"); },
  };
  vm.createContext(sandbox);
  vm.runInContext(myUserIdJs, sandbox);
  return { sandbox, elements, calls };
}

test("renderMyUserIdName shows the saved name as plain text, with no request", () => {
  const { sandbox, elements, calls } = loadMyUserId("Ada Lovelace");
  sandbox.renderMyUserIdName();
  assert.strictEqual(elements["my-user-id-name"].textContent, "Ada Lovelace");
  assert.deepStrictEqual(calls, []);
});

test("a name saved as markup is shown as text, not parsed", () => {
  const { sandbox, elements } = loadMyUserId("<img src=x onerror=alert(1)>");
  sandbox.renderMyUserIdName();
  assert.strictEqual(elements["my-user-id-name"].textContent, "<img src=x onerror=alert(1)>");
});

test("a cleared name shows the add-your-name prompt", () => {
  const { sandbox, elements } = loadMyUserId(null);
  sandbox.renderMyUserIdName();
  assert.strictEqual(elements["my-user-id-name"].textContent, "Not added yet. Add it under Edit Your Profile.");
});

test("the save handler refreshes My User ID only inside the success branch", () => {
  const success = profileBasicsJs.match(/if \(result\.ok\) \{([\s\S]*?)\n    \}\n  \}\);/);
  assert.ok(success, "found the success branch of the save handler");
  assert.match(success[1], /renderMyUserIdName\(\)/);
  // a failed save returns before the saved values are copied, and never reaches the refresh
  const failurePath = profileBasicsJs.slice(profileBasicsJs.indexOf("if (!res.ok) {"), profileBasicsJs.indexOf("const data = await res.json();\n    profileBasics"));
  assert.ok(!/renderMyUserIdName/.test(failurePath), "the failure path does not refresh the name");
  assert.match(profileBasicsJs, /if \(!res\.ok\) \{\s*const data = await res\.json\(\)\.catch\(\(\) => \(\{\}\)\);\s*return \{ ok: false/);
});

test("the save handler refreshes the name from the saved profile without a second request", () => {
  // The success branch of saveProfileBasics copies the server's saved values into profileBasics before the refresh.
  assert.match(profileBasicsJs, /profileBasics = \{\s*display_name: data\.display_name \|\| null,/);
  assert.ok(!/renderMyUserIdName[^;]*authedFetch/.test(profileBasicsJs));
  assert.match(myUserIdJs, /function renderMyUserIdName\(\) \{[\s\S]*?nameEl\.textContent = myUserIdNameText\(\);/);
});

test("the signed-in dashboard gets a generic title, and the sign-in title is kept and restored", () => {
  assert.match(loginJs, /const SIGNED_OUT_DOCUMENT_TITLE = document\.title;/);
  assert.match(loginJs, /const SIGNED_IN_DOCUMENT_TITLE = "Career Profile — Creating Tomorrow";/);
  assert.match(loginJs, /document\.title = signedIn \? SIGNED_IN_DOCUMENT_TITLE : SIGNED_OUT_DOCUMENT_TITLE;/);
  // the title is a fixed string literal, so it can never carry profile values (name, email)
  assert.ok(!/document\.title\s*=\s*(profileBasics|me\.|data\.)/.test(loginJs));
});

test("every auth transition sets the title: dashboard on, sign-in form, consent and sign-out off", () => {
  const body = (name) => {
    const start = loginJs.indexOf(`function ${name}(`) >= 0 ? loginJs.indexOf(`function ${name}(`) : loginJs.indexOf(`async function ${name}(`);
    const nextFn = loginJs.indexOf("\nfunction ", start + 10);
    const nextAsync = loginJs.indexOf("\nasync function ", start + 10);
    const ends = [nextFn, nextAsync].filter((i) => i > 0);
    return loginJs.slice(start, ends.length ? Math.min(...ends) : undefined);
  };
  assert.match(body("showProfileStep"), /setDocumentTitleForAuthState\(true\);/);
  assert.match(body("showConsentStep"), /setDocumentTitleForAuthState\(false\);/);
  assert.match(body("showLoginForm"), /setDocumentTitleForAuthState\(false\);/);
  assert.match(loginJs, /finally \{\s*currentAccessToken = null;\s*setDocumentTitleForAuthState\(false\);\s*window\.location\.replace\("login\.html"\);/);
});

test("the sign-in page title itself is unchanged", () => {
  const html = fs.readFileSync(path.join(FRONTEND, "login.html"), "utf8");
  assert.match(html, /<title>Sign In — Creating Tomorrow<\/title>/);
});
