// "Delete my data and account" (Your Data card). One careful path:
//   1. open the panel (nothing is deleted by opening it); a backup download is offered right there;
//   2. the person must type the word DELETE, which is the only thing that enables the final button;
//   3. our server erases every saved record (POST /api/career/account/delete) in one transaction;
//   4. only then does the browser ask Cognito to remove the sign-in account itself, and the person is
//      signed out and shown a plain confirmation (no dashboard, no data).
// If step 3 fails, nothing was deleted and the panel says so. If step 4 fails, the data is already gone, and
// the confirmation says exactly that and how to finish by email. Relies on authedFetch() and currentPageOwner() from login.js and
// deleteCurrentCognitoUser()/clearCognitoKeysForUser() from auth.js. Keys are removed only for the account this page belongs to (#518).

const DELETE_ACCOUNT_WORD = "DELETE";
const DELETE_CONTACT_EMAIL = "yovanarathbone@creatingtomorrow.net";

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

// The request never got an answer (connection lost): we cannot know whether it finished, so we do not claim either. A sign-in prompt is not proof:
// an ordinary expired session shows the same prompt (#518). Only the saved data itself shows the result.
function deleteUnknownMessage() {
  return "We couldn’t confirm whether the deletion finished, so your data may or may not have been deleted. Reload this page and check your Career Profile. A sign-in prompt alone does not mean the deletion finished. If you still see saved data, try again, or email " + DELETE_CONTACT_EMAIL + " and we’ll check for you.";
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
  cancelBtn.addEventListener("click", () => { if (!working) close(); });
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
      });
    } catch (err) {
      return stop(deleteUnknownMessage());
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return stop(deleteFailureMessage(body && body.detail));
    }

    // Our side is erased. Now remove the sign-in account itself, but only the account this page belongs to (#510).
    let accountRemoved = true;
    let otherAccount = false;
    try {
      await deleteCurrentCognitoUser(owner.sub);
    } catch (err) {
      accountRemoved = false;
      otherAccount = !!err && err.code === "ACCOUNT_CHANGED";
    }
    // Owner-bound cleanup (#518): only the deleted account's own keys are removed, and never when another account is active in this tab.
    // The removal callback can arrive late, after a different sign-in has started here, so nothing is cleared by a name we did not capture.
    if (!otherAccount) {
      try { clearCognitoKeysForUser(owner.username); } catch (err) { /* nothing left to clear */ }
    }
    if (typeof lockPageWithoutReload === "function") lockPageWithoutReload(); // nothing more is sent from this page after deletion
    if (typeof currentAccessToken !== "undefined") currentAccessToken = null;

    el("step-profile").hidden = true;
    const signout = el("nav-signout");
    if (signout) signout.hidden = true;
    el("deleted-message").textContent = otherAccount ? deletedOtherAccountMessage() : deletedMessage(accountRemoved);
    el("step-deleted").hidden = false;
    window.scrollTo(0, 0);
  });
}

wireDeleteAccount();
