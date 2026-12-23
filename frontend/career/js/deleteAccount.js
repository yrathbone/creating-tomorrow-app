// "Delete my data and account" (Your Data card). One careful path:
//   1. open the panel (nothing is deleted by opening it); a backup download is offered right there;
//   2. the person must type the word DELETE, which is the only thing that enables the final button;
//   3. our server erases every saved record (POST /api/career/account/delete) in one transaction;
//   4. only then does the browser ask Cognito to remove the sign-in account itself, and the person is
//      signed out and shown a plain confirmation (no dashboard, no data).
// If step 3 fails, nothing was deleted and the panel says so. If step 4 fails, the data is already gone, and
// the confirmation says exactly that and how to finish by email. Relies on authedFetch() from login.js and
// deleteCurrentCognitoUser() from auth.js, which clears only the deleted account's keys (#512).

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

// The request never got an answer (connection lost): we cannot know whether it finished, so we do not claim either. A sign-in prompt after a reload
// proves nothing either way (an ordinary expired session shows the same prompt), so the message does not treat it as evidence (#512).
function deleteUnknownMessage() {
  return "We couldn’t confirm that the deletion finished, so we can’t say whether anything was deleted. Reload this page and check what is still saved. A sign-in prompt by itself does not show that your data was deleted. If your saved data is still there, you can try again.";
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
    // The account this page belongs to, captured before anything is sent (#510). Only this account's sign-in is removed afterwards.
    const ownerSub = typeof currentPageOwnerSub === "function" ? currentPageOwnerSub() : null;
    if (!ownerSub) {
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

    // Our side is erased. Now remove the sign-in account itself, but only the account this page belongs to (#510). deleteCurrentCognitoUser()
    // clears that account's local keys when Cognito answers, and leaves any other sign-in in this tab alone (#512).
    let accountRemoved = true;
    let otherAccount = false;
    try {
      await deleteCurrentCognitoUser(ownerSub);
    } catch (err) {
      accountRemoved = false;
      otherAccount = !!err && err.code === "ACCOUNT_CHANGED";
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
