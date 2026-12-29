// "Delete my data and account" (Your Data card). One careful path:
//   1. open the panel (nothing is deleted by opening it); a backup download is offered right there;
//   2. the person must type the word DELETE, which is the only thing that enables the final button;
//   3. our server erases every saved record (POST /api/career/account/delete) in one transaction;
//   4. only then does the browser ask Cognito to remove the sign-in account itself, and the person is
//      signed out and shown a plain confirmation (no dashboard, no data).
// If step 3 fails, nothing was deleted and the panel says so. If step 4 fails, the data is already gone, and
// the confirmation says exactly that and how to finish by email. If the sign-in service does not answer within
// DELETE_SIGN_IN_TIMEOUT_MS, the page stops waiting and says the sign-in outcome is unknown (#513). Relies on authedFetch() from
// login.js and deleteCurrentCognitoUser() from auth.js. Only the page's own account and sign-in name are used, so only its keys are cleared (#512, #518).

const DELETE_ACCOUNT_WORD = "DELETE";
const DELETE_CONTACT_EMAIL = "yovanarathbone@creatingtomorrow.net";
// Bounded wait for the sign-in service (#513). Long enough for a slow but working answer; short enough that the person is never left on "Deleting...".
const DELETE_SIGN_IN_TIMEOUT_MS = 20000;

// Pure helpers (unit-tested)
function deleteConfirmationMatches(text) {
  return String(text == null ? "" : text).trim() === DELETE_ACCOUNT_WORD;
}

function deletedMessage(accountRemoved) {
  return accountRemoved
    ? "Your saved data and your sign-in account have been permanently deleted. If you ever want to use the Career Profile again, you’re welcome to create a new account."
    : "Your saved data has been permanently deleted and you have been signed out. We couldn’t remove your sign-in account automatically. Email " + DELETE_CONTACT_EMAIL + " and we’ll remove it for you.";
}

// The saved data is gone, but this tab holds a different sign-in, so the sign-in account of the deleted data was not removed and nothing else was touched.
function deletedOtherAccountMessage() {
  return "Your saved data has been permanently deleted. Your sign-in account was not removed, because a different sign-in was active on this page. Reload this page and sign in again, or email " + DELETE_CONTACT_EMAIL + " and we’ll remove the sign-in account for you.";
}

// The page could not say which account it belongs to, so it sent nothing.
function unverifiedAccountMessage() {
  return "For your privacy, we couldn’t confirm which account this page belongs to, so nothing was deleted. Reload this page, sign in again, and then try again.";
}

// The server answered "no": it rolls back as one transaction, so nothing was deleted.
function deleteFailureMessage(detail) {
  return (typeof detail === "string" && detail ? detail : "We couldn’t delete your data just now.") + " Nothing was deleted. Please try again in a moment.";
}

// The page refused the request before sending it (#520). Nothing was deleted.
function deleteNotSentMessage() {
  return "We couldn’t send your deletion request, so nothing was deleted. Reload this page and try again.";
}

// The request never got an answer (connection lost): we cannot know whether it finished, so we do not claim either. A sign-in prompt is not proof:
// an ordinary expired session shows the same prompt (#512, #518). Only the saved data itself shows the result.
function deleteUnknownMessage() {
  return "We couldn’t confirm whether the deletion finished, so your data may or may not have been deleted. Reload this page and check your Career Profile. A sign-in prompt alone does not mean the deletion finished. If you still see saved data, try again, or email " + DELETE_CONTACT_EMAIL + " and we’ll check for you.";
}

// The saved data is erased, but the sign-in service did not answer in time (#513). Whether the sign-in account was removed is unknown, so nothing is
// claimed, and a sign-in prompt is not treated as evidence either way.
function deleteSignInTimeoutMessage() {
  return "Your saved data has been permanently deleted. We couldn’t confirm whether your sign-in account was removed, because the sign-in service did not answer in time. A sign-in prompt does not show either way. Email " + DELETE_CONTACT_EMAIL + " and we’ll confirm it for you.";
}

// Stops waiting after ms (#513). The timer is cleared as soon as the sign-in service answers. A late answer does not change what this page reported.
function withDeleteTimeout(pending, ms) {
  let timer = null;
  const bound = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("The sign-in service did not answer in time."), { code: "TIMEOUT" })), ms);
  });
  return Promise.race([pending, bound]).finally(() => clearTimeout(timer));
}

function wireDeleteAccount() {
  if (typeof document === "undefined") return;
  const el = (id) => document.getElementById(id);
  const startBtn = el("delete-account-start-btn");
  if (!startBtn) return;
  const panel = el("delete-account-panel");
  const input = el("delete-confirm-input");
  const confirmBtn = el("delete-confirm-btn");
  const cancelBtn = el("delete-cancel-btn");
  const errorEl = el("delete-error");
  let working = false;

  const showError = (text) => { errorEl.textContent = text; errorEl.hidden = !text; };
  const sync = () => { confirmBtn.disabled = working || !deleteConfirmationMatches(input.value); };
  // (#515) Runs the moment the server confirms the erasure, before the sign-in service is asked. The old dashboard, its open dialogs and the sign-out
  // link go out of sight at once, so none of it stays on screen during the bounded wait. Focus moves to the progress line, which reuses the existing
  // "Deleting..." wording and holds no member data, so a keyboard or screen-reader user is not left on a control that no longer exists.
  const concealDashboardAndShowProgress = () => {
    const profile = el("step-profile");
    if (profile) {
      profile.querySelectorAll("dialog[open]").forEach((dialog) => { if (typeof dialog.close === "function") dialog.close(); });
      profile.hidden = true;
    }
    const signout = el("nav-signout");
    if (signout) signout.hidden = true;
    const progress = el("step-deleting");
    if (progress) { progress.hidden = false; progress.focus(); }
    window.scrollTo(0, 0);
  };
  const close = () => {
    panel.hidden = true;
    startBtn.setAttribute("aria-expanded", "false");
    input.value = "";
    showError("");
    sync();
  };

  startBtn.addEventListener("click", () => {
    const open = panel.hidden;
    if (!open) return close();
    panel.hidden = false;
    startBtn.setAttribute("aria-expanded", "true");
    input.focus();
  });
  // (#648) After Keep my account (or Cancel), keyboard focus returns to the control that opened the panel, but only when that control is still on
  // the page and usable, the dashboard is shown, and the page is not locked. Otherwise focus stays where it is, rather than moving to a control that is gone.
  const openerIsUsable = () => startBtn.isConnected !== false && !startBtn.hidden && !startBtn.disabled
    && !(typeof pageIsLocked === "function" && pageIsLocked())
    && !(el("step-profile") && el("step-profile").hidden);
  cancelBtn.addEventListener("click", () => {
    if (working) return;
    close();
    if (openerIsUsable()) startBtn.focus();
  });
  input.addEventListener("input", sync);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); }); // Enter never deletes

  // The two copy buttons here just press the dashboard's own download buttons (readable Word copy, data backup).
  el("delete-readable-btn").addEventListener("click", () => { const b = el("export-readable-btn"); if (b) b.click(); });
  el("delete-backup-btn").addEventListener("click", () => { const b = el("export-profile-btn"); if (b) b.click(); });

  confirmBtn.addEventListener("click", async () => {
    if (working || !deleteConfirmationMatches(input.value)) return;
    // The account this page belongs to and its sign-in name, captured before anything is sent (#510, #518). Only this account's keys and sign-in are removed afterwards.
    const owner = typeof currentPageOwner === "function" ? currentPageOwner() : null;
    if (!owner || !owner.sub || !owner.username) {
      showError(unverifiedAccountMessage());
      return;
    }
    working = true;
    cancelBtn.disabled = true;
    confirmBtn.textContent = "Deleting...";
    sync();
    showError("");
    const stop = (message) => {
      working = false;
      cancelBtn.disabled = false;
      confirmBtn.textContent = "Permanently delete everything";
      showError(message);
      sync();
    };
    let res;
    try {
      res = await authedFetch("/api/career/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: DELETE_ACCOUNT_WORD }),
        lockPageOnSuccess: true, // (#514) the page locks in the same step the server confirms the erasure
      });
    } catch (err) {
      // Nothing was sent when the page refused the request before it left (#520): nothing was deleted. A failure after sending is unknown.
      return stop(err && err.notSent ? deleteNotSentMessage() : deleteUnknownMessage());
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return stop(deleteFailureMessage(body && body.detail));
    }

    // (#514) Our side is erased: lock the page now, before the sign-in service is asked. Nothing more is sent, read or rendered for this account from
    // here on, even while Cognito's answer is pending or times out. (#515) The old dashboard is concealed in the same step.
    if (typeof lockPageWithoutReload === "function") lockPageWithoutReload();
    if (typeof currentAccessToken !== "undefined") currentAccessToken = null;
    concealDashboardAndShowProgress();

    // Now remove the sign-in account itself, but only the account this page belongs to (#510). deleteCurrentCognitoUser() clears that account's
    // local keys when Cognito answers, and leaves any other sign-in in this tab alone (#512).
    let accountRemoved = true;
    let otherAccount = false;
    let signInUnknown = false;
    try {
      await withDeleteTimeout(deleteCurrentCognitoUser(owner.sub, owner.username), DELETE_SIGN_IN_TIMEOUT_MS);
    } catch (err) {
      accountRemoved = false;
      otherAccount = !!err && err.code === "ACCOUNT_CHANGED";
      signInUnknown = !!err && err.code === "TIMEOUT";
    }

    el("step-profile").hidden = true;
    const signout = el("nav-signout");
    if (signout) signout.hidden = true;
    el("deleted-message").textContent = otherAccount ? deletedOtherAccountMessage()
      : signInUnknown ? deleteSignInTimeoutMessage()
      : deletedMessage(accountRemoved);
    el("step-deleting").hidden = true;
    const done = el("step-deleted");
    done.hidden = false;
    done.focus(); // (#515) the progress line is hidden, so focus moves to the final confirmation
    window.scrollTo(0, 0);
  });
}

wireDeleteAccount();
