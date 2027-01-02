// FastAPI's own validation errors (422s) put an ARRAY of {loc, msg, type}
// objects in `detail`, not a string - passing that straight into
// `new Error(...)` stringified it as "[object Object]" everywhere in this
// feature. This normalizes any shape (string, validation-error array,
// single object, or nothing) into an actual readable message.
// A validation entry becomes a plain sentence about the field ("Description is too long. Please keep it under 20,000 characters."),
// never the server's own wording ("body.description: String should have at most 20000 characters").
function friendlyValidationMessage(d) {
  const loc = Array.isArray(d.loc) ? d.loc.filter((part) => part !== "body" && typeof part === "string") : [];
  const raw = (loc[loc.length - 1] || "").replace(/_/g, " ");
  const label = raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : "This field";
  const ctx = d.ctx || {};
  if (d.type === "string_too_long" && ctx.max_length) return `${label} is too long. Please keep it under ${Number(ctx.max_length).toLocaleString("en-US")} characters.`;
  if (d.type === "string_too_short" && ctx.min_length) return `${label} is too short. Please write at least ${ctx.min_length} characters.`;
  if (d.type === "missing") return `${label} is required.`;
  return `${label}: please check what you entered.`;
}

function formatErrorDetail(detail, fallback) {
  if (!detail) return fallback;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail.map((d) => (d && d.msg) ? friendlyValidationMessage(d) : JSON.stringify(d)).join(" ");
  }
  if (typeof detail === "object") return detail.msg || JSON.stringify(detail);
  return String(detail);
}

const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");
const loginBtn = document.getElementById("login-btn");

const consentBtn = document.getElementById("consent-btn");
const consentError = document.getElementById("consent-error");

const experienceForm = document.getElementById("experience-form");
const expError = document.getElementById("exp-error");
const expSubmitBtn = document.getElementById("exp-submit-btn");

const educationForm = document.getElementById("education-form");
const eduError = document.getElementById("edu-error");
const eduSubmitBtn = document.getElementById("edu-submit-btn");

const certificationForm = document.getElementById("certification-form");
const certError = document.getElementById("cert-error");
const certSubmitBtn = document.getElementById("cert-submit-btn");

const skillForm = document.getElementById("skill-form");
const skillError = document.getElementById("skill-error");
const skillSubmitBtn = document.getElementById("skill-submit-btn");

// The access token for the current request, in memory only. The session itself
// lives in the Cognito SDK's tab-scoped sessionStorage (see js/auth.js); before
// each call we ask the SDK for the current session, which refreshes expired
// tokens for us. Phase 1B replaced "a refresh means signing in again".
let currentAccessToken = null;
let sessionEnding = false;
const AUTH_NOTICE_KEY = "ct.auth-notice";

const SESSION_ENDED_MESSAGE = "Your session has ended. Please sign in again.";
const SIGN_IN_REFUSED_MESSAGE = "We couldn’t sign you in. Please try again.";

// (#568) Tab-scoped reauthentication requirement. It is set before a page closes because the sign-in changed, and it stays in this tab's
// sessionStorage until a deliberate sign-in is verified (finishSignIn). A reload, a repeated refresh or a back/forward restore does not clear it,
// so no later load of this page restores whichever account the tab holds. A requirement that cannot be read counts as set (fail closed).
const REAUTH_REQUIRED_KEY = "ct.reauth-required";

// Records the requirement. Returns false if the browser refuses to store it (or will not return it).
function rememberReauthRequired() {
  try {
    window.sessionStorage.setItem(REAUTH_REQUIRED_KEY, "1");
    return window.sessionStorage.getItem(REAUTH_REQUIRED_KEY) === "1";
  } catch (e) {
    return false;
  }
}

// True while the requirement is set. If the browser cannot answer, the requirement is treated as set.
function reauthRequired() {
  try {
    return window.sessionStorage.getItem(REAUTH_REQUIRED_KEY) !== null;
  } catch (e) {
    return true;
  }
}

// Lifts the requirement. Called only after a deliberate sign-in has been verified. If the browser refuses, the requirement stays in force.
function clearReauthRequired() {
  try {
    window.sessionStorage.removeItem(REAUTH_REQUIRED_KEY);
  } catch (e) {
    /* the requirement stays in force */
  }
}

// A failure that says nothing about the session itself (offline, throttled, Cognito
// hiccup): keep whatever is stored and let the person try again.
function isTransientAuthError(err) {
  const code = err && err.code;
  return code === "NetworkError" || code === "TooManyRequestsException" || code === "InternalErrorException" || code === "LimitExceededException";
}

// The session can't be restored or refreshed: drop the local session, forget the
// in-memory token, and reload so every in-memory piece of the dashboard is gone
// and the signed-out login page is shown (with a short note).
// (#517) keepStoredSignIn is used when this page closes because the sign-in changed: the tab's stored sign-in then belongs to the account that signed
// in last, so it is left exactly as it is.
function endSessionAndShowLogin(message, { keepStoredSignIn = false } = {}) {
  if (sessionEnding) return;
  sessionEnding = true;
  announcePageLocked();
  if (!keepStoredSignIn) clearCognitoSessionKeys();
  currentAccessToken = null;
  try { window.sessionStorage.setItem(AUTH_NOTICE_KEY, message || SESSION_ENDED_MESSAGE); } catch (e) { /* no notice */ }
  window.location.reload();
}

// Account binding (#509, from the #458 P1; #510, from the #509 audit). This page belongs to ONE verified account: the account of the first valid
// session it holds. Every protected request, refresh, retry, late response and body read is checked against that account. A different account, a
// logout, a session that ends, or a token whose account cannot be read locks the page (fail closed): nothing more is sent, and nothing from the old
// account is shown. The check reads the `sub` claim of the access token the SDK returned, only to compare accounts. The server still checks the token itself.
let pageOwnerSub = null;
// The sign-in name (SDK username) of that same first verified session (#518, #520). Owner-bound cleanup removes only this name's keys, so it never
// depends on whichever account the tab holds later.
let pageOwnerUsername = null;
// One irreversible lock per page (#510). accountLocked is set by an account change, an unreadable identity or a deleted account. sessionEnding (an
// explicit sign-out, or a session that cannot be restored or refreshed) is the other exit. Once either is set, nothing more is sent, and no response,
// retry or body is handed back, even if the sign-in service later reports the same account again. Only a reload leaves this state.
let accountLocked = false;
// (#567) A page that was closed because the sign-in changed reloads to the sign-in form with that notice. It does not restore whichever account the
// tab holds (the stored sign-in is kept, #517). Nothing is sent or shown from it until the person signs in again on this page (finishSignIn).
let awaitingSignIn = false;
const ACCOUNT_CHANGED_MESSAGE = "For your privacy, this page was closed because the sign-in changed. Please sign in again.";
// (#513) After a 401 only a read is sent again. A save or delete is never replayed automatically, so the person is told nothing changed and can send it again.
const NOT_CHANGED_AFTER_SIGN_IN_MESSAGE = "Your sign-in had expired, so nothing was changed. Please try again.";
function isReplayableRead(options) {
  const method = String((options && options.method) || "GET").toUpperCase();
  return method === "GET" || method === "HEAD";
}

function pageIsLocked() {
  return accountLocked || sessionEnding;
}
// (#571) Tells the voice controls on this page (resumeReview.js) that the page is locked, so listening stops at once. The event carries no data.
// (#609) The same moment forgets this page's tracked requests (requestStatus.js) and hides their panel, so a late answer cannot be settled
// into the Requests panel after a lock, a sign-out or an account change. Every lock and sign-out path calls this function.
function announcePageLocked() {
  try { window.dispatchEvent(new Event("ct:page-locked")); } catch (e) { /* no listener on this page */ }
  try { if (window.CTRequestStatus) window.CTRequestStatus.clear(); } catch (e) { /* the registry is optional */ }
  try { if (window.CTRequestsPanel) window.CTRequestsPanel.render(); } catch (e) { /* the panel is optional */ }
}
// (#516) The session layer in auth.js refuses to start or land an SDK session call once the page is locked.
setSessionCurrencyCheck(() => !pageIsLocked());

// The account this page belongs to, or null before its first verified session or once the page is locked. The job and suggestion scripts ask this.
function currentPageOwnerSub() {
  return pageIsLocked() ? null : pageOwnerSub;
}

// The account this page belongs to and the sign-in name its keys are stored under (#518), or null under the same conditions.
function currentPageOwner() {
  if (pageIsLocked() || !pageOwnerSub) return null;
  return { sub: pageOwnerSub, username: pageOwnerUsername };
}

// Fail closed: this page's account is not the one signed in here now, or a session call for it went stale. The page locks and reloads to the
// sign-in form. (#517) The tab's stored sign-in is NOT cleared: it belongs to the account that signed in last, and clearing it would remove that
// newer sign-in. Nothing here is sent or shown from the old account.
function failClosedOnAccountChange() {
  accountLocked = true;
  announcePageLocked();
  currentAccessToken = null;
  // (#568) The requirement is stored before the reload, and the stored sign-in is kept only if it was. If the browser refuses to store it, the tab's
  // stored sign-in is cleared instead, so the reloaded page cannot restore the other account. The person then signs in again.
  const stored = rememberReauthRequired();
  endSessionAndShowLogin(ACCOUNT_CHANGED_MESSAGE, { keepStoredSignIn: stored });
}

// (#517) A token whose account cannot be read at all cannot be attributed to either account, so this tab's sign-in is cleared as before. Clearing
// also prevents a reload loop: a restored sign-in that cannot be read would otherwise fail closed again on every load.
function failClosedUnreadableAccount() {
  accountLocked = true;
  announcePageLocked();
  currentAccessToken = null;
  endSessionAndShowLogin(ACCOUNT_CHANGED_MESSAGE);
}

// Used after the sign-in account has been deleted (deleteAccount.js), or when this tab holds another account at that moment: nothing more is sent
// from this page. No reload, so the confirmation stays on screen.
function lockPageWithoutReload() {
  accountLocked = true;
  announcePageLocked();
  currentAccessToken = null;
}

// Confirms that the session still belongs to this page's account. Run after every response, so a result that arrives after a switch, a logout or an
// account change is never handed back to the page. A transient sign-in service error is reported as such, not as a change.
async function confirmPageOwner() {
  if (pageIsLocked()) throw new Error(ACCOUNT_CHANGED_MESSAGE);
  let subject = null;
  try {
    subject = tokenSubject((await getValidSession()).getAccessToken().getJwtToken());
  } catch (err) {
    if (pageIsLocked()) throw new Error(ACCOUNT_CHANGED_MESSAGE);
    // (#517) A stale session call means the sign-in changed: the page closes and the newer sign-in is left alone.
    if (err && err.code === "ACCOUNT_CHANGED") { failClosedOnAccountChange(); throw new Error(ACCOUNT_CHANGED_MESSAGE); }
    if (isTransientAuthError(err)) throw new Error("Couldn’t reach the sign-in service. Please try again.");
  }
  // A lock that happened while the check was running wins over whatever the sign-in service answered.
  if (pageIsLocked()) throw new Error(ACCOUNT_CHANGED_MESSAGE);
  if (!subject) {
    failClosedUnreadableAccount();
    throw new Error(ACCOUNT_CHANGED_MESSAGE);
  }
  if (subject !== pageOwnerSub) {
    failClosedOnAccountChange();
    throw new Error(ACCOUNT_CHANGED_MESSAGE);
  }
}

// A response body is handed back only if the page is still bound to its account when it is read (reading the body can take time). The sign-in
// service is checked again after the read too: an account switch during the read is a switch, not a lock, so the lock check alone does not see it (#512).
function guardResponseBody(res) {
  ["json", "text", "blob", "arrayBuffer"].forEach((name) => {
    const read = res[name];
    if (typeof read !== "function") return;
    res[name] = async (...args) => {
      if (pageIsLocked()) throw new Error(ACCOUNT_CHANGED_MESSAGE);
      const value = await read.apply(res, args);
      if (pageIsLocked()) throw new Error(ACCOUNT_CHANGED_MESSAGE);
      await confirmPageOwner(); // fails closed on a different account; a same-account token refresh passes
      return value;
    };
  });
  return res;
}

// (#520) An error raised before the request leaves the page. Nothing was sent, so nothing changed on the server.
function notSentError(message) {
  return Object.assign(new Error(message), { notSent: true });
}

async function authedFetch(path, options = {}) {
  // (#567) A page waiting for a new sign-in sends nothing: the tab's stored sign-in is not bound to this page by any caller.
  // (#567, #568) A page awaiting a deliberate sign-in sends nothing, except the one verification that finishSignIn makes for that sign-in.
  const mayRequest = () => !pageIsLocked() && (!awaitingSignIn || !!options.verifyingSignIn);
  if (!mayRequest()) throw notSentError(ACCOUNT_CHANGED_MESSAGE);
  // (#569) A verification names the account the person just signed in as (expectedSubject, read from the sign-in result itself). Without a non-empty
  // one, nothing is sent and nothing is bound.
  const verifying = !!options.verifyingSignIn;
  const expectedSubject = verifying ? options.expectedSubject : null;
  if (verifying && (typeof expectedSubject !== "string" || !expectedSubject)) throw notSentError(SIGN_IN_REFUSED_MESSAGE);
  const send = (token) => {
    // Checked again just before anything leaves the page: a lock during a token wait means nothing is sent.
    if (!mayRequest()) throw notSentError(ACCOUNT_CHANGED_MESSAGE);
    const headers = Object.assign({}, options.headers, { Authorization: "Bearer " + token });
    const init = Object.assign({}, options, { headers });
    delete init.lockPageOnSuccess; // a page option (#514), not a fetch option
    delete init.verifyingSignIn; // a page option (#568), not a fetch option
    delete init.expectedSubject; // a page option (#569), not a fetch option
    return fetch(path, init);
  };

  let token;
  try {
    token = (await getValidSession()).getAccessToken().getJwtToken();
  } catch (err) {
    if (pageIsLocked()) throw notSentError(ACCOUNT_CHANGED_MESSAGE);
    // (#516) A session call that went stale (the sign-in changed or ended while it ran) closes the page; nothing from it is sent.
    if (err && err.code === "ACCOUNT_CHANGED") { failClosedOnAccountChange(); throw notSentError(ACCOUNT_CHANGED_MESSAGE); }
    // (#568) A sign-in being verified that the SDK cannot supply a session for is refused: the stored sign-ins are left as they are.
    if (options.verifyingSignIn && !isTransientAuthError(err)) throw notSentError(SIGN_IN_REFUSED_MESSAGE);
    if (!isTransientAuthError(err)) endSessionAndShowLogin();
    throw notSentError(isTransientAuthError(err) ? "Couldn’t reach the sign-in service. Please try again." : SESSION_ENDED_MESSAGE);
  }
  if (pageIsLocked()) throw notSentError(ACCOUNT_CHANGED_MESSAGE);
  const subject = tokenSubject(token);
  // (#569) A verification is sent only for the account the person signed in as. Any other account, or one that cannot be read, is refused before
  // anything is sent or bound. Nothing is cleared here: the other account's sign-in and the reauthentication requirement stay as they are.
  if (verifying && subject !== expectedSubject) throw notSentError(ACCOUNT_CHANGED_MESSAGE);
  // Nothing is sent unless the token is for this page's account. A page with no account yet takes the account of this first token.
  if (!subject) {
    failClosedUnreadableAccount();
    throw notSentError(ACCOUNT_CHANGED_MESSAGE);
  }
  if (pageOwnerSub && subject !== pageOwnerSub) {
    failClosedOnAccountChange();
    throw notSentError(ACCOUNT_CHANGED_MESSAGE);
  }
  // the first verified account: its sign-in name is kept (#518, #520)
  if (!pageOwnerSub) pageOwnerUsername = typeof accountNameForAccessToken === "function" ? accountNameForAccessToken(token) : null;
  pageOwnerSub = subject;
  currentAccessToken = token;
  let res = await send(token);

  if (res.status === 401) {
    // The browser thought the token was valid but the server did not: ask the SDK for one fresh token, for the SAME account only. A read is then
    // sent once more. A save or delete is never sent again automatically (#513): the server refused it before its handler ran, so nothing
    // changed, and the person sends it again on purpose. If the refresh fails too, the session is over.
    // (#516) Nothing is refreshed from a page that is already locked. The refresh is bound to this page's account: a late answer for another
    // account, or one that lands after a lock or a sign-in change, is dropped rather than used or stored.
    if (pageIsLocked()) throw new Error(ACCOUNT_CHANGED_MESSAGE);
    let retryToken = null;
    try {
      retryToken = (await forceRefreshSession(subject)).getAccessToken().getJwtToken();
    } catch (err) {
      if (pageIsLocked()) throw new Error(ACCOUNT_CHANGED_MESSAGE);
      if (err && err.code === "ACCOUNT_CHANGED") { failClosedOnAccountChange(); throw new Error(ACCOUNT_CHANGED_MESSAGE); }
      if (isTransientAuthError(err)) throw new Error("Couldn’t reach the sign-in service. Please try again.");
    }
    if (pageIsLocked()) throw new Error(ACCOUNT_CHANGED_MESSAGE);
    if (!retryToken) {
      // (#568) A sign-in the backend refused is reported as such: the tab's stored sign-ins are left as they are, and the requirement stays.
      if (options.verifyingSignIn) throw new Error(SIGN_IN_REFUSED_MESSAGE);
      endSessionAndShowLogin();
      throw new Error(SESSION_ENDED_MESSAGE);
    }
    // A refreshed token for anyone else is never used: this request carries this account's data.
    if (tokenSubject(retryToken) !== subject) {
      failClosedOnAccountChange();
      throw new Error(ACCOUNT_CHANGED_MESSAGE);
    }
    currentAccessToken = retryToken;
    if (!isReplayableRead(options)) {
      if (pageIsLocked()) throw new Error(ACCOUNT_CHANGED_MESSAGE);
      throw new Error(NOT_CHANGED_AFTER_SIGN_IN_MESSAGE);
    }
    res = await send(retryToken);
    if (res.status === 401) {
      if (options.verifyingSignIn) throw new Error(SIGN_IN_REFUSED_MESSAGE); // (#568) see above: the stored sign-ins are kept
      endSessionAndShowLogin();
      throw new Error(SESSION_ENDED_MESSAGE);
    }
  }
  // (#514) The server has confirmed an account-data deletion (lockPageOnSuccess). The page locks in this same step, before any other request can be
  // sent or any body read, and the confirmation goes back at once, without waiting on the sign-in service. The caller reads only the status.
  if (options.lockPageOnSuccess && res.ok) {
    lockPageWithoutReload();
    return guardResponseBody(res);
  }
  // A late result: if the account changed or the session ended while this request was in flight, the result is not handed back.
  await confirmPageOwner();
  return guardResponseBody(res);
}

// Populated by loadExperiences/loadEducation/loadCertifications - the one
// source of truth both the full detail lists and the dashboard summary
// widgets (stat counts, recently confirmed, role preview) render from, so
// there's exactly one fetch per entity type, not one per view.
let allExperiences = [];
let allEducation = [];
let allCertifications = [];
let allSkills = [];

// Generic editable/deletable detail card - view mode shows a summary line
// plus Edit/Delete; Edit swaps in text fields with Save/Cancel. Used for
// Experience, Education, and Certification detail lists so there's one
// implementation of "edit in place, save via PUT" rather than three.
function renderDetailCard(container, entity, fieldDefs, { onSave, onDelete }) {
  const card = document.createElement("div");
  card.className = "entry-summary-card";

  function renderView() {
    if (fieldDefs.card && typeof buildVisualCard === "function") {
      // The shared dashboard card (same look as scans, resumes and applications).
      const c = fieldDefs.card;
      container.classList.add("vis-grid");
      buildVisualCard({
        kind: c.kind,
        tone: c.tone,
        typeLabel: c.typeLabel,
        badge: c.badge ? c.badge(entity) : "",
        title: c.title(entity),
        lines: c.lines ? c.lines(entity) : [],
        summary: c.summary ? c.summary(entity) : "",
        footerText: c.footer ? c.footer(entity) : "",
        actions: [
          visualButton("Edit", "btn-secondary vcard-btn", renderEdit),
          visualButton("Delete", "entry-remove-btn", () => onDelete(entity)),
        ],
      }, card);
      return;
    }
    card.innerHTML = "";
    const header = document.createElement("div");
    header.className = "entry-summary-header";
    const summary = document.createElement("strong");
    summary.textContent = fieldDefs.summary(entity);
    const actions = document.createElement("span");
    actions.className = "list-row-actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "entry-remove-btn";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", renderEdit);
    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "entry-remove-btn";
    deleteBtn.textContent = "Delete";
    deleteBtn.addEventListener("click", () => onDelete(entity));
    actions.appendChild(editBtn);
    actions.appendChild(deleteBtn);
    header.appendChild(summary);
    header.appendChild(actions);
    card.appendChild(header);

    const detailText = fieldDefs.detail ? fieldDefs.detail(entity) : "";
    if (detailText) {
      const p = document.createElement("p");
      p.className = "hint";
      p.style.whiteSpace = "pre-line";
      p.textContent = detailText;
      card.appendChild(p);
    }
  }

  function renderEdit() {
    card.innerHTML = "";
    if (fieldDefs.card) card.classList.add("vcard-editing");
    const draft = Object.assign({}, entity);
    for (const f of fieldDefs.fields) {
      if (f.type === "choice") {
        if (draft[f.key] === undefined && f.initial) draft[f.key] = f.initial(entity);
        const options = typeof f.options === "function" ? f.options() : f.options;
        card.appendChild(makeSelectField(f.label, draft[f.key] || "", options, (v) => { draft[f.key] = v; }));
        continue;
      }
      if (f.type === "select") {
        const options = typeof f.options === "function" ? f.options() : f.options;
        const current = draft[f.key] == null ? "" : String(draft[f.key]);
        card.appendChild(makeSelectField(f.label, current, options, (v) => { draft[f.key] = v ? Number(v) : null; }));
        continue;
      }
      const makeField = f.multiline ? makeTextareaField : makeTextField;
      card.appendChild(makeField(f.label, draft[f.key], (v) => { draft[f.key] = v; }));
    }

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.textContent = "Save";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn-secondary";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", renderView);

    const saveError = document.createElement("div");
    saveError.className = "error";
    saveError.hidden = true;

    saveBtn.addEventListener("click", async () => {
      saveError.hidden = true;
      saveBtn.disabled = true;
      try {
        await onSave(entity, draft);
      } catch (err) {
        saveError.textContent = (err && err.message) || "Couldn’t save that change.";
        saveError.hidden = false;
        saveBtn.disabled = false;
        return;
      }
      saveBtn.disabled = false;
    });

    card.appendChild(saveBtn);
    card.appendChild(cancelBtn);
    card.appendChild(saveError);
  }

  renderView();
  container.appendChild(card);
}

// makeTextField is defined in resumeReview.js (loaded before this file) and
// reused here for the same "label + input, onInput updates a draft object"
// pattern used by the resume-review edit cards.

function experienceLabel(exp) {
  const dates = [exp.start_date, exp.end_date].filter(Boolean).join(" – ");
  return roleTitleText(exp) + " — " + roleOrganizationText(exp) + (dates ? " (" + dates + ")" : "");
}

function educationLabel(entry) {
  const parts = [entry.degree, entry.field_of_study].filter(Boolean).join(", ");
  return entry.institution + (parts ? " — " + parts : "") + (entry.graduation_date ? " (" + entry.graduation_date + ")" : "");
}

function certificationLabel(entry) {
  return entry.name + (entry.issuer ? " — " + entry.issuer : "") + (entry.date ? " (" + entry.date + ")" : "");
}

function skillLabel(entry) {
  if (entry.experience_id) {
    const exp = allExperiences.find((e) => e.id === entry.experience_id);
    if (exp) return entry.name + " (" + roleLabel(exp) + ")";
  }
  return entry.name;
}

const EXPERIENCE_FIELD_DEFS = {
  card: {
    kind: "role",
    tone: "good",
    typeLabel: "Role",
    title: (e) => roleTitleText(e),
    lines: (e) => [[roleOrganizationText(e), e.location].filter(Boolean).join(" · ")],
    summary: (e) => roleCardSummary(e),
    badge: (e) => (roleNeedsConfirmation(e) ? "Needs confirmation" : (/^(present|current)$/i.test((e.end_date || "").trim()) ? "Current" : "")),
    footer: (e) => [e.start_date, e.end_date].filter(Boolean).join(" – "),
  },
  summary: experienceLabel,
  detail: (exp) => exp.description || "",
  fields: [
    { key: "title", label: "Title" },
    { key: "organization", label: "Organization" },
    { key: "location", label: "Location" },
    { key: "start_date", label: "Start date" },
    { key: "end_date", label: "End date" },
    { key: "description", label: "Description", multiline: true },
    { key: "confirmation_status", label: "Status", type: "choice", options: roleStatusOptions, initial: roleStatusValue },
  ],
};

const EDUCATION_FIELD_DEFS = {
  card: {
    kind: "education",
    tone: "skill",
    typeLabel: "Education",
    title: (e) => e.institution,
    lines: (e) => [[e.degree, e.field_of_study].filter(Boolean).join(", ")],
    footer: (e) => (e.graduation_date ? "Graduated " + e.graduation_date : ""),
  },
  summary: educationLabel,
  fields: [
    { key: "institution", label: "Institution" },
    { key: "degree", label: "Degree" },
    { key: "field_of_study", label: "Field of study" },
    { key: "graduation_date", label: "Graduation date" },
  ],
};

const CERTIFICATION_FIELD_DEFS = {
  card: {
    kind: "certification",
    tone: "strong",
    typeLabel: "Certification",
    title: (e) => e.name,
    lines: (e) => [e.issuer],
    footer: (e) => e.date || "",
  },
  summary: certificationLabel,
  fields: [
    { key: "name", label: "Certification name" },
    { key: "issuer", label: "Issuer" },
    { key: "date", label: "Date" },
  ],
};

const SKILL_FIELD_DEFS = {
  card: {
    kind: "skill",
    tone: "fair",
    typeLabel: "Skill",
    title: (s) => s.name,
    lines: (s) => {
      const exp = s.experience_id ? allExperiences.find((e) => e.id === s.experience_id) : null;
      return [exp ? roleLabel(exp) : "Not tied to one role"];
    },
    summary: (s) => s.source_text || "",
    footer: (s) => (s.created_at ? "Added " + shortDate(s.created_at) : ""),
  },
  summary: skillLabel,
  detail: (s) => s.source_text || "",
  fields: [
    { key: "name", label: "Skill (a short keyword)" },
    { key: "source_text", label: "How it was used (reference only, never printed on the resume)", multiline: true },
    {
      key: "experience_id",
      label: "Which role does this belong to?",
      type: "select",
      options: () => [
        { value: "", label: "Not tied to one specific role" },
        ...allExperiences.map((e) => ({ value: String(e.id), label: roleLabel(e) })),
      ],
    },
  ],
};

// Sorts by actual role date (start_date), not by when the row was added
// to the profile - "created_at order" and "career chronology" are
// different things, and the detail view should reflect the latter.
let experienceSortDirection = "newest";

function parseDateForSort(s) {
  if (!s) return 0;
  const str = s.trim().toLowerCase();
  if (str === "present" || str === "current") return 999912;
  const match = str.match(/(\d{1,2})\D+(\d{2,4})/);
  if (match) {
    let month = parseInt(match[1], 10);
    let year = parseInt(match[2], 10);
    if (year < 100) year += year < 50 ? 2000 : 1900;
    return year * 100 + month;
  }
  const yearOnly = str.match(/(\d{4})/);
  if (yearOnly) return parseInt(yearOnly[1], 10) * 100;
  return 0;
}

function sortedExperiences() {
  const sorted = allExperiences.slice().sort((a, b) => parseDateForSort(a.start_date) - parseDateForSort(b.start_date));
  if (experienceSortDirection === "newest") sorted.reverse();
  return sorted;
}

function renderExperienceDetailList() {
  const container = document.getElementById("experience-detail-list");
  container.textContent = "";
  if (allExperiences.length === 0) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "No roles added yet.";
    container.appendChild(p);
    return;
  }
  for (const exp of sortedExperiences()) {
    renderDetailCard(container, exp, EXPERIENCE_FIELD_DEFS, {
      onSave: async (entity, draft) => {
        const { confirmation_status: statusValue, ...fields } = draft;
        const res = await authedFetch("/api/career/experiences/" + entity.id, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...fields, ...roleStatusFields(statusValue) }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(formatErrorDetail(body.detail, "Couldn’t save that change."));
        }
        await loadExperiences();
      },
      onDelete: async (entity) => {
        await authedFetch("/api/career/experiences/" + entity.id, { method: "DELETE" });
        await loadExperiences();
      },
    });
  }
}

document.getElementById("sort-newest-btn").addEventListener("click", () => {
  experienceSortDirection = "newest";
  renderExperienceDetailList();
});
document.getElementById("sort-oldest-btn").addEventListener("click", () => {
  experienceSortDirection = "oldest";
  renderExperienceDetailList();
});

function populateSkillExperienceSelect() {
  const select = document.getElementById("skill-experience-id");
  if (!select) return;
  const previousValue = select.value;
  select.textContent = "";
  const noneOption = document.createElement("option");
  noneOption.value = "";
  noneOption.textContent = "Not tied to one specific role";
  select.appendChild(noneOption);
  for (const exp of allExperiences) {
    const option = document.createElement("option");
    option.value = String(exp.id);
    option.textContent = roleLabel(exp);
    select.appendChild(option);
  }
  select.value = previousValue;
}

async function loadExperiences() {
  const res = await authedFetch("/api/career/experiences");
  allExperiences = await res.json();
  if (!Array.isArray(allExperiences)) allExperiences = [];

  renderExperienceDetailList();
  populateSkillExperienceSelect();
  updateDashboardSummary();
}

async function loadEducation() {
  const res = await authedFetch("/api/career/education");
  allEducation = await res.json();
  if (!Array.isArray(allEducation)) allEducation = [];

  const container = document.getElementById("education-detail-list");
  container.textContent = "";
  if (allEducation.length === 0) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "No education added yet.";
    container.appendChild(p);
  } else {
    for (const entry of allEducation) {
      renderDetailCard(container, entry, EDUCATION_FIELD_DEFS, {
        onSave: async (entity, draft) => {
          const res = await authedFetch("/api/career/education/" + entity.id, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(draft),
          });
          if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(formatErrorDetail(body.detail, "Couldn’t save that change."));
          }
          await loadEducation();
        },
        onDelete: async (entity) => {
          await authedFetch("/api/career/education/" + entity.id, { method: "DELETE" });
          await loadEducation();
        },
      });
    }
  }
  updateDashboardSummary();
}

async function loadCertifications() {
  const res = await authedFetch("/api/career/certifications");
  allCertifications = await res.json();
  if (!Array.isArray(allCertifications)) allCertifications = [];

  const container = document.getElementById("certification-detail-list");
  container.textContent = "";
  if (allCertifications.length === 0) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "No certifications added yet.";
    container.appendChild(p);
  } else {
    for (const entry of allCertifications) {
      renderDetailCard(container, entry, CERTIFICATION_FIELD_DEFS, {
        onSave: async (entity, draft) => {
          const res = await authedFetch("/api/career/certifications/" + entity.id, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(draft),
          });
          if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(formatErrorDetail(body.detail, "Couldn’t save that change."));
          }
          await loadCertifications();
        },
        onDelete: async (entity) => {
          await authedFetch("/api/career/certifications/" + entity.id, { method: "DELETE" });
          await loadCertifications();
        },
      });
    }
  }
  updateDashboardSummary();
}

// Returns true only when the server answered with the saved list (#574). A failed or malformed reply leaves the list on screen and in allSkills
// as they were, so a caller never reads a failed refresh as "no skills saved".
async function loadSkills() {
  const res = await authedFetch("/api/career/skills");
  const list = res.ok ? await res.json().catch(() => null) : null;
  if (!Array.isArray(list)) return false;
  allSkills = list;

  const container = document.getElementById("skill-detail-list");
  container.textContent = "";
  if (allSkills.length === 0) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "No skills added yet.";
    container.appendChild(p);
  } else if (typeof skillView !== "undefined" && skillView === "groups" && typeof renderSkillGroups === "function") {
    renderSkillGroups(container);
  } else {
    for (const entry of allSkills) {
      renderDetailCard(container, entry, SKILL_FIELD_DEFS, {
        onSave: async (entity, draft) => {
          const res = await authedFetch("/api/career/skills/" + entity.id, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(draft),
          });
          if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(formatErrorDetail(body.detail, "Couldn’t save that change."));
          }
          await loadSkills();
        },
        onDelete: async (entity) => {
          await authedFetch("/api/career/skills/" + entity.id, { method: "DELETE" });
          await loadSkills();
        },
      });
    }
  }
  if (typeof syncSkillViewToggle === "function") syncSkillViewToggle();
  updateDashboardSummary();
  return true;
}

// Career Snapshot tiles: one panel open at a time inside the snapshot card.
let activeSnapshotPanel = null;

// Smooth scrolling only for people who have not asked their device to reduce motion.
function scrollMotion() {
  return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

function openSnapshotPanel(key, toggle) {
  activeSnapshotPanel = toggle && activeSnapshotPanel === key ? null : key;
  document.querySelectorAll(".snapshot-panel").forEach((p) => { p.hidden = p.id !== "panel-" + activeSnapshotPanel; });
  // Each tile says whether its list is open, so a screen reader announces "expanded" or "collapsed".
  document.querySelectorAll(".stat-row [data-panel]").forEach((b) => {
    const open = b.dataset.panel === activeSnapshotPanel;
    b.classList.toggle("active", open);
    b.setAttribute("aria-expanded", open ? "true" : "false");
  });
  if (activeSnapshotPanel) {
    // On a phone the opened list starts at the top of the screen, so the tapped tile's list is easy to find.
    const onPhone = window.matchMedia && window.matchMedia("(max-width: 640px)").matches;
    document.getElementById("panel-" + activeSnapshotPanel).scrollIntoView({ behavior: scrollMotion(), block: onPhone ? "start" : "nearest" });
  }
}


document.getElementById("general-close-btn").addEventListener("click", () => { document.getElementById("general-resume-card").hidden = true; });

// Close the Discover card again, back to the tile.
document.getElementById("job-close-btn").addEventListener("click", () => {
  // (#36) Listening stops before the card is hidden, so a pending availability check cannot start on a closed card.
  if (typeof cancelJobVoiceInput === "function") cancelJobVoiceInput({ quiet: true });
  if (typeof retireJobComparison === "function") retireJobComparison(); // (#631, N11) a comparison still out is not shown after the card is closed
  document.getElementById("job-card").hidden = true;
});
// (#657) The dashboard's Continue button comes back once the card is closed. This listener runs after the one above, so the card is already hidden.
document.getElementById("job-close-btn").addEventListener("click", () => {
  if (typeof restoreCurrentJobTarget === "function") restoreCurrentJobTarget();
});

// Your tools: each link presses the existing control for that tool, so the tool runs its own flow.
document.getElementById("tools-card").addEventListener("click", (e) => {
  // A link whose control is not on screen (no saved comparison yet) is hidden.
  document.querySelectorAll("#tools-card [data-tool-target]").forEach((l) => {
    const t = document.getElementById(l.dataset.toolTarget);
    l.closest(".tool-links").hidden = !t || t.hidden;
  });
  const openBtn = e.target.closest("[data-open-panel]");
  if (openBtn) { openSnapshotPanel(openBtn.dataset.openPanel, false); return; }
  const link = e.target.closest("[data-tool-target]");
  if (!link) return;
  const target = document.getElementById(link.dataset.toolTarget);
  // The Discover card and the Build My Resume card stay hidden until their tile opens them.
  // (#659) Opening the Discover card hides the dashboard Continue button; the card's Close button brings it back.
  const card = target && (target.closest(".job-card") || target.closest(".resume-card"));
  if (card) { card.hidden = false; if (target.closest(".job-card") && typeof syncDashboardContinue === "function") syncDashboardContinue(null);
    card.scrollIntoView({ behavior: scrollMotion(), block: "start" }); }
  if (target && !target.hidden) target.click();
});

// Both tile rows (Your Career Profile and Your Activity) open their panels the same way.
for (const rowId of ["career-stat-row", "activity-stat-row"]) {
  document.getElementById(rowId).addEventListener("click", (e) => {
    const tile = e.target.closest("[data-panel]");
    if (tile) openSnapshotPanel(tile.dataset.panel, true);
  });
}

function updateDashboardSummary() {
  const statRow = document.getElementById("career-stat-row");
  const activityRow = document.getElementById("activity-stat-row");
  if (statRow && activityRow) {
    statRow.textContent = "";
    activityRow.textContent = "";
    // Every saved scan counts, not just the page of them that is loaded (history.js pages the list).
    const scans = typeof scanHistoryTotal !== "undefined" ? scanHistoryTotal : typeof allScanHistory !== "undefined" ? allScanHistory.length : 0;
    // Every saved resume counts, not just the page of them that is loaded (history.js pages the list).
    const resumes = typeof resumeVersionTotal !== "undefined" ? resumeVersionTotal : typeof allResumeVersions !== "undefined" ? allResumeVersions.length : 0;
    const applied = typeof allApplications !== "undefined" ? allApplications.length : 0;
    // Every interview round held across all applications (each application carries its interviews from the server).
    // Only the rounds still to come: a round already past is on record under Previous interviews, not counted here.
    const interviewCount = typeof allApplications !== "undefined" && typeof upcomingInterviews === "function"
      ? allApplications.reduce((n, a) => n + upcomingInterviews(a.interviews).length, 0)
      : 0;
    // Each tile opens its own list right under its row (key -> #panel-<key>). The Interviews tile opens the Upcoming interviews box.
    const profileStats = [
      { key: "roles", number: allExperiences.length, label: allExperiences.length === 1 ? "Role" : "Roles" },
      { key: "education", number: allEducation.length, label: "Education" },
      { key: "certifications", number: allCertifications.length, label: allCertifications.length === 1 ? "Certification" : "Certifications" },
      { key: "skills", number: allSkills.length, label: allSkills.length === 1 ? "Skill" : "Skills" },
      { key: "languages", number: typeof allLanguages !== "undefined" ? allLanguages.length : 0, label: typeof allLanguages !== "undefined" && allLanguages.length === 1 ? "Language" : "Languages" },
      { key: "volunteer", number: typeof allVolunteerServices !== "undefined" ? allVolunteerServices.length : 0, label: typeof allVolunteerServices !== "undefined" && allVolunteerServices.length === 1 ? "Volunteer service" : "Volunteer services" },
      { key: "military", number: typeof allMilitaryServices !== "undefined" ? allMilitaryServices.length : 0, label: typeof allMilitaryServices !== "undefined" && allMilitaryServices.length === 1 ? "Military service" : "Military services" },
    ];
    const activityStats = [
      { key: "history", number: scans, label: scans === 1 ? "Job Scan" : "Job Scans" },
      { key: "resumes", number: resumes, label: resumes === 1 ? "Resume Built" : "Resumes Built" },
      { key: "applications", number: applied, label: "Application Tracking" },
      { key: "interviews", number: interviewCount, label: interviewCount === 1 ? "Interview" : "Interviews" },
    ];
    const addTiles = (row, stats) => {
      for (const s of stats) {
        const card = document.createElement("button");
        const panel = s.panel || s.key;
        card.type = "button";
        card.className = "stat-card stat-" + s.key + (activeSnapshotPanel === panel ? " active" : "");
        card.dataset.panel = panel;
        card.setAttribute("aria-controls", "panel-" + panel);
        card.setAttribute("aria-expanded", activeSnapshotPanel === panel ? "true" : "false");
        const num = document.createElement("span");
        num.className = "stat-number";
        num.textContent = String(s.number);
        const lbl = document.createElement("span");
        lbl.className = "stat-label";
        lbl.textContent = s.label;
        card.appendChild(num);
        card.appendChild(lbl);
        row.appendChild(card);
      }
    };
    addTiles(statRow, profileStats);
    addTiles(activityRow, activityStats);
  }

  // Recently confirmed lives in the Skills tile and lists the newest skills.
  const recentList = document.getElementById("recently-confirmed-list");
  if (recentList) {
    recentList.textContent = "";
    const newest = allSkills
      .filter((skill) => skill.created_at)
      .sort((x, y) => new Date(y.created_at) - new Date(x.created_at))
      .slice(0, 5);
    if (newest.length === 0) {
      const li = document.createElement("li");
      li.className = "hint";
      li.textContent = "No skills yet. Add one below or run a skill scan.";
      recentList.appendChild(li);
    } else {
      for (const skill of newest) {
        const li = document.createElement("li");
        li.textContent = skill.name;
        recentList.appendChild(li);
      }
    }
  }
}

// Hands a finished file to the browser's Downloads.
function saveBlobAs(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// Both profile downloads: ask the server for the signed-in person's own copy, then save it.
async function downloadProfileCopy(path, makeBlob, filename, button) {
  const errorEl = document.getElementById("export-profile-error");
  errorEl.hidden = true;
  if (button) button.disabled = true;
  try {
    const res = await authedFetch(path);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorDetail(err.detail, `Request failed (${res.status})`));
    }
    saveBlobAs(await makeBlob(res), filename);
  } catch (err) {
    errorEl.textContent = err.message || "Something went wrong downloading your profile.";
    errorEl.hidden = false;
  } finally {
    if (button) button.disabled = false;
  }
}

document.getElementById("export-readable-btn").addEventListener("click", (e) =>
  downloadProfileCopy("/api/career/export/readable", (res) => res.blob(), "My_Career_Profile_" + new Date().toISOString().slice(0, 10) + ".docx", e.currentTarget));

document.getElementById("export-profile-btn").addEventListener("click", (e) =>
  downloadProfileCopy(
    "/api/career/export",
    async (res) => new Blob([JSON.stringify(await res.json(), null, 2)], { type: "application/json" }),
    "career_profile_export_data_" + new Date().toISOString().slice(0, 10) + ".json",
    e.currentTarget,
  ));

function showConsentStep() {
  document.getElementById("step-login").hidden = true;
  document.getElementById("step-consent").hidden = false;
  document.getElementById("session-check").hidden = true;
  document.getElementById("nav-signout").hidden = false;
}

// The one-time welcome for a new member. It shows only on the dashboard visit that follows this account's first consent, which the server
// reports once (first_consent). Nothing is stored for it, so a reload, a later sign-in, another tab or another device does not show it again.
// These words were reviewed; change them only with a new review.
const NEW_MEMBER_WELCOME = "Thank you for joining Creating Tomorrow. We’re glad you’re here. Start with one small step, whenever you’re ready.";
let newMemberWelcomeTimer = null;

function showNewMemberWelcome() {
  const welcome = document.getElementById("new-member-welcome");
  // Filled just after the dashboard appears: a screen reader has to meet the empty status region first, then it reads the words once.
  newMemberWelcomeTimer = setTimeout(() => { welcome.textContent = NEW_MEMBER_WELCOME; }, 200);
}

// Leaving the page removes it, so a copy brought back by Back or Forward does not show it a second time.
window.addEventListener("pagehide", () => {
  clearTimeout(newMemberWelcomeTimer);
  const welcome = document.getElementById("new-member-welcome");
  if (welcome) welcome.textContent = "";
});

async function showProfileStep() {
  document.body.classList.add("dashboard-v4");
  document.getElementById("step-login").hidden = true;
  document.getElementById("session-check").hidden = true;
  document.getElementById("nav-signout").hidden = false;
  document.getElementById("step-consent").hidden = true;
  document.getElementById("step-profile").hidden = false;
  document.getElementById("page-header").hidden = true;
  document.getElementById("main-content").classList.add("dashboard-main");
  await loadExperiences();
  await loadEducation();
  await loadCertifications();
  await loadSkills();
  if (typeof loadResumeLayoutPreference === "function") await loadResumeLayoutPreference();
  await loadScanHistory();
  await loadResumeVersions();
  if (typeof loadApplications === "function") await loadApplications();
  if (typeof loadOpportunities === "function") await loadOpportunities();
  if (typeof restoreCurrentJobTarget === "function") restoreCurrentJobTarget();
  if (typeof loadLanguages === "function") await loadLanguages();
  if (typeof loadVolunteerServices === "function") await loadVolunteerServices();
  if (typeof loadMilitaryServices === "function") await loadMilitaryServices();
  if (typeof loadProfileBasics === "function") await loadProfileBasics();
  if (typeof loadMyUserId === "function") await loadMyUserId();
}

function revealCareerProfileSections(scrollToId) {
  if (scrollToId === "career-profile-editor") {
    const editor = document.getElementById("career-profile-editor");
    editor.hidden = false;
    editor.scrollIntoView({ behavior: scrollMotion(), block: "start" });
    return;
  }
  // Everything else lives in the Career Snapshot tiles now.
  openSnapshotPanel(scrollToId === "skill-detail-list" ? "skills" : "roles", false);
}

// One upload flow serves a resume and a LinkedIn export (the form shows the LinkedIn tip every time), so there is one hero button for it.
function openImportFlow() {
  revealCareerProfileSections("career-profile-editor");
  document.getElementById("mode-resume-btn").click();
}

// Manage Your Experience opens the editor right under the hero. Pressed again, it closes the editor.
function careerEditorIsOpen() {
  return !document.getElementById("career-profile-editor").hidden;
}

// Closes the editor. Cancel also clears what was typed but not yet added; Save keeps it (see the Save button below).
function closeCareerEditor(clearUnsaved) {
  document.getElementById("career-profile-editor").hidden = true;
  document.getElementById("upload-resume-btn").setAttribute("aria-expanded", "false");
  if (!clearUnsaved) return;
  for (const id of ["experience-form", "education-form", "certification-form", "skill-form", "resume-upload-form"]) {
    const form = document.getElementById(id);
    if (form) form.reset();
  }
}

document.getElementById("upload-resume-btn").addEventListener("click", () => {
  if (careerEditorIsOpen()) {
    closeCareerEditor(false);
    return;
  }
  document.getElementById("upload-resume-btn").setAttribute("aria-expanded", "true");
  openImportFlow();
});

document.getElementById("editor-cancel-btn").addEventListener("click", () => closeCareerEditor(true));

// Save submits the manual form that has something typed in it (a role, an education entry, a certification or a skill),
// and keeps the editor open to show the result. With nothing typed, it closes the editor and keeps what is typed.
document.getElementById("editor-save-btn").addEventListener("click", () => {
  const manual = !document.getElementById("manual-entry-section").hidden;
  const filled = ["experience-form", "education-form", "certification-form", "skill-form"]
    .map((id) => document.getElementById(id))
    .find((form) => form && Array.from(form.querySelectorAll("input, textarea")).some((el) => el.value.trim()));
  if (manual && filled) {
    filled.requestSubmit();
    return;
  }
  closeCareerEditor(false);
});

document.getElementById("mode-manual-btn").addEventListener("click", () => {
  document.getElementById("manual-entry-section").hidden = false;
  document.getElementById("resume-entry-section").hidden = true;
});

document.getElementById("mode-resume-btn").addEventListener("click", async () => {
  document.getElementById("manual-entry-section").hidden = true;
  document.getElementById("resume-entry-section").hidden = false;
  await checkForResumeDraft();
});

// Sign Out: the SDK's own sign-out plus removal of every SDK key in this tab, then a
// reload so the dashboard's in-memory state is gone and the login form shows.
document.getElementById("nav-signout").addEventListener("click", async (e) => {
  e.preventDefault();
  if (sessionEnding) return;
  sessionEnding = true;
  announcePageLocked();
  e.currentTarget.setAttribute("aria-disabled", "true");
  try {
    await signOutCurrentUser();
  } finally {
    currentAccessToken = null;
    window.location.replace("login.html");
  }
});

function showLoginForm(message) {
  if (window.careerPrefsApi) window.careerPrefsApi.reset(); // My Career Preferences: never carried into a signed-out page
  document.body.classList.remove("dashboard-v4");
  document.getElementById("session-check").hidden = true;
  document.getElementById("nav-signout").hidden = true;
  document.getElementById("page-header").hidden = false;
  document.getElementById("step-login").hidden = false;
  if (message) {
    loginError.textContent = message;
    loginError.hidden = false;
  }
}

// On load: if this tab holds a saved Cognito session, restore it through the SDK and
// go straight to the dashboard; otherwise show the normal login form. The SDK and the
// backend decide whether the session is valid - the stored keys are only a hint.
async function restoreSession() {
  let notice = null;
  try {
    notice = window.sessionStorage.getItem(AUTH_NOTICE_KEY);
    window.sessionStorage.removeItem(AUTH_NOTICE_KEY);
  } catch (e) { /* no notice */ }

  // (#567, #568) The sign-in changed on an earlier page, and this tab has not yet had a deliberate, verified sign-in since. Show the sign-in form and do
  // not restore the tab's stored sign-in here: restoring it would bind this page to the other account. The stored keys are left exactly as they are.
  // The requirement outlives the notice, so a later reload shows the same form (with the notice while a sign-in is still held in the tab).
  if (notice === ACCOUNT_CHANGED_MESSAGE || reauthRequired()) {
    awaitingSignIn = true;
    showLoginForm(notice === ACCOUNT_CHANGED_MESSAGE || hasStoredSessionKeys() ? ACCOUNT_CHANGED_MESSAGE : notice);
    return;
  }

  if (!hasStoredSessionKeys()) {
    showLoginForm(notice);
    return;
  }
  try {
    const res = await authedFetch("/api/career/me");
    if (!res.ok) throw new Error("Couldn’t load your account. Please try again.");
    const me = await res.json();
    if (me.consent_given) {
      await showProfileStep();
    } else {
      showConsentStep();
    }
  } catch (err) {
    if (sessionEnding) return; // the page is being reloaded to the signed-out state
    showLoginForm((err && err.message) || "Couldn’t restore your session. Please sign in.");
  }
}

// While a saved session is being checked, keep the login form from flashing.
if (hasStoredSessionKeys()) {
  document.body.classList.add("dashboard-v4");
  document.getElementById("step-login").hidden = true;
  document.getElementById("page-header").hidden = true;
  document.getElementById("session-check").hidden = false;
}
if (document.readyState === "loading") {
  // The other dashboard scripts load after this one; wait for all of them.
  document.addEventListener("DOMContentLoaded", restoreSession);
} else {
  restoreSession();
}

// Back/forward can bring back an in-memory copy of the dashboard from before Sign Out, or from before a different account signed in here.
// Nothing from that copy is shown until its account is verified again (#510): the page is hidden first, shown again only if the same account is
// still signed in, and reloaded (through the normal check) if that could not be confirmed because of a transient error.
window.addEventListener("pageshow", (e) => {
  if (!e.persisted) return;
  if (!hasStoredSessionKeys()) {
    window.location.reload();
    return;
  }
  if (awaitingSignIn) return; // (#567) the sign-in form is what this copy shows; nothing is bound until a new sign-in
  // (#568) A copy from before the requirement was set still shows the other account's page. It reloads to the sign-in form instead of being checked.
  if (reauthRequired()) {
    window.location.reload();
    return;
  }
  setRestoredCopyHidden(true);
  confirmPageOwner().then(
    () => setRestoredCopyHidden(false),
    () => { if (!pageIsLocked()) window.location.reload(); },
  );
});

function setRestoredCopyHidden(hidden) {
  const main = document.getElementById("main-content");
  if (main) main.hidden = hidden;
}

// Everything that happens once there is a valid access token (a normal sign-in, or the first sign-in of an invited person).
async function finishSignIn(accessToken) {
  document.getElementById("step-newpassword").hidden = true;

  // (#569) The account this sign-in is for, read from the sign-in result itself and never from the SDK's current session. Nothing is sent without it:
  // a sign-in with no readable account is refused, and nothing is stored, bound or cleared.
  const expectedSubject = tokenSubject(accessToken);
  if (!expectedSubject) throw new Error(SIGN_IN_REFUSED_MESSAGE);
  // (#568) The backend verifies the sign-in before anything is cleared. This one check is the only request an awaiting page sends. A refused, failed or
  // stale check keeps the requirement and the sign-in form in place: the page is not bound and nothing is restored.
  const res = await authedFetch("/api/career/me", { verifyingSignIn: true, expectedSubject });
  if (!res.ok) throw new Error(SIGN_IN_REFUSED_MESSAGE);
  const me = await res.json();
  // Only a check that is still current clears the requirement: a lock, or a verified account other than the one that just signed in, verifies nothing.
  if (pageIsLocked() || !pageOwnerSub || tokenSubject(accessToken) !== pageOwnerSub) throw new Error(ACCOUNT_CHANGED_MESSAGE);
  awaitingSignIn = false; // (#567) a deliberate, verified sign-in on this page: it may now bind to the account that just signed in
  clearReauthRequired(); // (#568) the only thing that lifts the tab's reauthentication requirement

  if (me.consent_given) {
    await showProfileStep();
  } else {
    showConsentStep();
  }
}

// Set when an invited person signs in with their temporary password: finishes the sign-in once they choose their own.
let completeNewPassword = null;

// Pure (unit-tested): what to tell the person about the two password boxes, or "" if they are fine.
function newPasswordProblem(password, again) {
  if (!password || password.length < 12) return "Your password needs at least 12 characters.";
  if (password !== again) return "The two passwords don’t match.";
  return "";
}

// Pure (unit-tested): turns the sign-in service's reset errors into plain words. Never says whether an email has an account.
function passwordResetMessage(err) {
  const code = err && err.code;
  if (code === "CodeMismatchException") return "That code isn’t right. Check the email and try again.";
  if (code === "ExpiredCodeException") return "That code has expired. Choose \"Send a new code\" and use the newest email.";
  if (code === "LimitExceededException" || code === "TooManyRequestsException") return "Too many tries. Please wait a few minutes and try again.";
  if (code === "InvalidPasswordException") return (err && err.message) || "That password isn’t strong enough. Try a longer one.";
  if (code === "InvalidParameterException" || code === "NotAuthorizedException") {
    return "We can’t reset this password online. If you were invited and haven’t signed in yet, your invitation may have expired. Email us and we’ll send you a new one.";
  }
  return (err && err.message) || "Something went wrong. Please try again.";
}

// Pure (unit-tested): what to tell the person when sign-in fails. An expired invitation gets a plain next step;
// anything else keeps the service text.
function signInProblem(err) {
  const code = err && err.code;
  const message = (err && err.message) || "";
  if (code === "NotAuthorizedException" && /expired/i.test(message)) {
    return "Your invitation’s temporary password has expired. Email us and we’ll send you a new invitation.";
  }
  return message || "We couldn’t sign you in. Please try again.";
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.hidden = true;
  const email = document.getElementById("login-email").value.trim();
  const password = document.getElementById("login-password").value;

  loginBtn.disabled = true;
  try {
    const result = await signIn(email, password);
    if (result.newPasswordRequired) {
      // First sign-in of an invited person: ask for their own password before anything else.
      completeNewPassword = result.completeNewPassword;
      document.getElementById("step-login").hidden = true;
      document.getElementById("step-newpassword").hidden = false;
      document.getElementById("newpassword-input").focus();
      return;
    }
    await finishSignIn(result.accessToken);
  } catch (err) {
    loginError.textContent = signInProblem(err);
    loginError.hidden = false;
  } finally {
    loginBtn.disabled = false;
  }
});

document.getElementById("newpassword-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errorEl = document.getElementById("newpassword-error");
  const btn = document.getElementById("newpassword-btn");
  errorEl.hidden = true;
  const problem = newPasswordProblem(document.getElementById("newpassword-input").value, document.getElementById("newpassword-confirm").value);
  if (problem) {
    errorEl.textContent = problem;
    errorEl.hidden = false;
    return;
  }
  if (!completeNewPassword) {
    // The page was reloaded part-way: start the sign-in again.
    document.getElementById("step-newpassword").hidden = true;
    document.getElementById("step-login").hidden = false;
    return;
  }
  btn.disabled = true;
  try {
    const { accessToken } = await completeNewPassword(document.getElementById("newpassword-input").value);
    completeNewPassword = null;
    document.getElementById("newpassword-form").reset();
    await finishSignIn(accessToken);
  } catch (err) {
    errorEl.textContent = (err && err.message) || "We couldn’t save that password. Please try again.";
    errorEl.hidden = false;
  } finally {
    btn.disabled = false;
  }
});

consentBtn.addEventListener("click", async () => {
  consentError.hidden = true;
  consentBtn.disabled = true;
  try {
    const res = await authedFetch("/api/career/consent", { method: "POST" });
    if (!res.ok) {
      const body = await res.json();
      throw new Error(formatErrorDetail(body.detail, "Couldn’t save consent."));
    }
    // Consent is saved. If its answer cannot be read, the dashboard still opens, without the welcome; an account change still stops here.
    const saved = await res.json().catch((err) => { if (pageIsLocked()) throw err; return null; });
    if (saved && saved.first_consent === true) showNewMemberWelcome(); // filled a moment after the dashboard opened below is on screen
    await showProfileStep();
  } catch (err) {
    consentError.textContent = (err && err.message) || "Couldn’t save consent.";
    consentError.hidden = false;
  } finally {
    consentBtn.disabled = false;
  }
});

experienceForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  expError.hidden = true;
  expSubmitBtn.disabled = true;

  const payload = {
    title: document.getElementById("exp-title").value.trim(),
    organization: document.getElementById("exp-organization").value.trim(),
    location: document.getElementById("exp-location").value.trim(),
    start_date: document.getElementById("exp-start").value.trim(),
    end_date: document.getElementById("exp-end").value.trim(),
    description: document.getElementById("exp-description").value.trim(),
  };

  try {
    const res = await authedFetch("/api/career/experiences", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const body = await res.json();
      throw new Error(formatErrorDetail(body.detail, "Couldn’t add that role."));
    }
    experienceForm.reset();
    await loadExperiences();
  } catch (err) {
    expError.textContent = (err && err.message) || "Couldn’t add that role.";
    expError.hidden = false;
  } finally {
    expSubmitBtn.disabled = false;
  }
});

educationForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  eduError.hidden = true;
  eduSubmitBtn.disabled = true;

  const payload = {
    institution: document.getElementById("edu-institution").value.trim(),
    degree: document.getElementById("edu-degree").value.trim(),
    field_of_study: document.getElementById("edu-field").value.trim(),
    graduation_date: document.getElementById("edu-graduation").value.trim(),
  };

  try {
    const res = await authedFetch("/api/career/education", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const body = await res.json();
      throw new Error(formatErrorDetail(body.detail, "Couldn’t add that education entry."));
    }
    educationForm.reset();
    await loadEducation();
  } catch (err) {
    eduError.textContent = (err && err.message) || "Couldn’t add that education entry.";
    eduError.hidden = false;
  } finally {
    eduSubmitBtn.disabled = false;
  }
});

certificationForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  certError.hidden = true;
  certSubmitBtn.disabled = true;

  const payload = {
    name: document.getElementById("cert-name").value.trim(),
    issuer: document.getElementById("cert-issuer").value.trim(),
    date: document.getElementById("cert-date").value.trim(),
  };

  try {
    const res = await authedFetch("/api/career/certifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const body = await res.json();
      throw new Error(formatErrorDetail(body.detail, "Couldn’t add that certification."));
    }
    certificationForm.reset();
    await loadCertifications();
  } catch (err) {
    certError.textContent = (err && err.message) || "Couldn’t add that certification.";
    certError.hidden = false;
  } finally {
    certSubmitBtn.disabled = false;
  }
});

// The Add forms at the top of the Roles, Education and Certifications panels, the same way the Languages panel has one.
// Each posts the same payload as the matching manual form in the editor, then reloads its own list.
function wireInlineAdd(formId, submitId, errorId, endpoint, fallbackMessage, buildPayload, reload) {
  const form = document.getElementById(formId);
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errorEl = document.getElementById(errorId);
    const btn = document.getElementById(submitId);
    errorEl.hidden = true;
    btn.disabled = true;
    try {
      const res = await authedFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildPayload()),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(formatErrorDetail(body.detail, fallbackMessage));
      }
      form.reset();
      await reload();
    } catch (err) {
      errorEl.textContent = (err && err.message) || fallbackMessage;
      errorEl.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });
}

function inlineFieldValue(id) {
  return document.getElementById(id).value.trim();
}

wireInlineAdd("role-add-form", "role-add-submit", "role-add-error", "/api/career/experiences", "Couldn’t add that role.", () => ({
  title: inlineFieldValue("role-add-title"),
  organization: inlineFieldValue("role-add-organization"),
  location: inlineFieldValue("role-add-location"),
  start_date: inlineFieldValue("role-add-start"),
  end_date: inlineFieldValue("role-add-end"),
  description: inlineFieldValue("role-add-description"),
  ...roleStatusFromForm(document.getElementById("role-add-needs-confirmation").checked, inlineFieldValue("role-add-reason")),
}), loadExperiences);

wireInlineAdd("education-add-form", "education-add-submit", "education-add-error", "/api/career/education", "Couldn’t add that education entry.", () => ({
  institution: inlineFieldValue("education-add-institution"),
  degree: inlineFieldValue("education-add-degree"),
  field_of_study: inlineFieldValue("education-add-field"),
  graduation_date: inlineFieldValue("education-add-graduation"),
}), loadEducation);

wireInlineAdd("certification-add-form", "certification-add-submit", "certification-add-error", "/api/career/certifications", "Couldn’t add that certification.", () => ({
  name: inlineFieldValue("certification-add-name"),
  issuer: inlineFieldValue("certification-add-issuer"),
  date: inlineFieldValue("certification-add-date"),
}), loadCertifications);

skillForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  skillError.hidden = true;
  skillSubmitBtn.disabled = true;

  const experienceIdRaw = document.getElementById("skill-experience-id").value;
  const payload = {
    name: document.getElementById("skill-name").value.trim(),
    source_text: document.getElementById("skill-source-text").value.trim() || null,
    experience_id: experienceIdRaw ? Number(experienceIdRaw) : null,
  };

  try {
    const res = await CTOperationKeys.run("skill-add", payload, null, (headers) => authedFetch("/api/career/skills", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(payload),
    }));
    if (!res.ok) {
      const body = await res.json();
      throw new Error(formatErrorDetail(body.detail, "Couldn’t add that skill."));
    }
    skillForm.reset();
    await loadSkills();
  } catch (err) {
    skillError.textContent = (err && err.message) || "Couldn’t add that skill.";
    skillError.hidden = false;
  } finally {
    skillSubmitBtn.disabled = false;
  }
});

// ---- Forgot password (Cognito emails a code; the browser sends it back with the new password) ----
let resetEmail = "";
const forgotCard = document.getElementById("step-forgot");
const forgotError = document.getElementById("forgot-error");
const forgotRequestForm = document.getElementById("forgot-request-form");
const forgotConfirmForm = document.getElementById("forgot-confirm-form");

function showForgotCard() {
  document.getElementById("step-login").hidden = true;
  document.getElementById("login-notice").hidden = true;
  forgotError.hidden = true;
  forgotRequestForm.hidden = false;
  forgotConfirmForm.hidden = true;
  forgotCard.hidden = false;
  const typed = document.getElementById("login-email").value.trim();
  const box = document.getElementById("forgot-email");
  if (typed && !box.value) box.value = typed;
  box.focus();
}

function backToLogin(notice) {
  forgotCard.hidden = true;
  document.getElementById("step-login").hidden = false;
  const noticeEl = document.getElementById("login-notice");
  noticeEl.textContent = notice || "";
  noticeEl.hidden = !notice;
  loginError.hidden = true;
  if (notice) document.getElementById("login-password").focus();
}

// Asks for a code. A person we cannot find looks exactly like one we can, so this never reveals who has an account.
async function sendResetCode() {
  try {
    await requestPasswordReset(resetEmail);
  } catch (err) {
    if (!err || err.code !== "UserNotFoundException") throw err;
  }
}

document.getElementById("forgot-open-btn").addEventListener("click", showForgotCard);
document.getElementById("forgot-back-btn").addEventListener("click", () => backToLogin(""));

forgotRequestForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  forgotError.hidden = true;
  const btn = document.getElementById("forgot-request-btn");
  resetEmail = document.getElementById("forgot-email").value.trim();
  if (!resetEmail) return;
  btn.disabled = true;
  try {
    await sendResetCode();
    forgotRequestForm.hidden = true;
    forgotConfirmForm.hidden = false;
    document.getElementById("forgot-code").focus();
  } catch (err) {
    forgotError.textContent = passwordResetMessage(err);
    forgotError.hidden = false;
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("forgot-resend-btn").addEventListener("click", async () => {
  forgotError.hidden = true;
  const sent = document.getElementById("forgot-sent-message");
  try {
    await sendResetCode();
    sent.textContent = "We sent a new code. Use the newest email; older codes stop working.";
  } catch (err) {
    forgotError.textContent = passwordResetMessage(err);
    forgotError.hidden = false;
  }
});

forgotConfirmForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  forgotError.hidden = true;
  const btn = document.getElementById("forgot-confirm-btn");
  const password = document.getElementById("forgot-new-password").value;
  const problem = newPasswordProblem(password, document.getElementById("forgot-new-password-confirm").value);
  if (problem) {
    forgotError.textContent = problem;
    forgotError.hidden = false;
    return;
  }
  btn.disabled = true;
  try {
    await confirmPasswordReset(resetEmail, document.getElementById("forgot-code").value.trim(), password);
    forgotConfirmForm.reset();
    document.getElementById("login-email").value = resetEmail;
    document.getElementById("login-password").value = "";
    backToLogin("Your password has been changed. Sign in with your new password.");
  } catch (err) {
    forgotError.textContent = passwordResetMessage(err);
    forgotError.hidden = false;
  } finally {
    btn.disabled = false;
  }
});
