// My User ID: the card at the bottom of the dashboard. It shows the signed-in person's name (from the Career Profile), email and
// user ID, and can email a password code through the same Cognito flow as "Forgot password" on the sign-in page.
// Relies on authedFetch() and passwordResetMessage() from login.js, requestPasswordReset() from js/auth.js, and profileBasics
// from js/profileBasics.js. loadMyUserId() is called from showProfileStep() in login.js, after the profile basics load.

const myUserIdState = { email: null };

function myUserIdNameText() {
  const name = typeof profileBasics !== "undefined" && profileBasics ? (profileBasics.display_name || "").trim() : "";
  return name || "Not added yet. Add it under Edit Your Profile.";
}

// Shows the saved name. Called after a successful profile save, so it uses the saved value already in profileBasics
// and makes no request. textContent only: the name is never parsed as HTML.
function renderMyUserIdName() {
  const nameEl = document.getElementById("my-user-id-name");
  if (nameEl) nameEl.textContent = myUserIdNameText();
}

async function loadMyUserId() {
  const emailEl = document.getElementById("my-user-id-email");
  const numberEl = document.getElementById("my-user-id-number");
  const codeBtn = document.getElementById("my-user-id-code-btn");
  if (!document.getElementById("my-user-id-name") || !emailEl || !numberEl || !codeBtn) return;
  renderMyUserIdName();
  try {
    const res = await authedFetch("/api/career/me");
    if (!res.ok) throw new Error("my user id could not be loaded");
    const me = await res.json();
    myUserIdState.email = me.email || null;
    emailEl.textContent = me.email || "Not available";
    numberEl.textContent = String(me.id);
    codeBtn.disabled = !me.email;
  } catch (err) {
    myUserIdState.email = null;
    emailEl.textContent = "Couldn’t load that right now.";
    numberEl.textContent = "Couldn’t load that right now.";
    codeBtn.disabled = true;
  }
}

const myUserIdCodeBtn = document.getElementById("my-user-id-code-btn");
const myUserIdCodeMsg = document.getElementById("my-user-id-code-msg");
const myUserIdCodeError = document.getElementById("my-user-id-code-error");
if (myUserIdCodeBtn) {
  myUserIdCodeBtn.addEventListener("click", async () => {
    if (!myUserIdState.email) return;
    myUserIdCodeError.hidden = true;
    myUserIdCodeMsg.hidden = true;
    myUserIdCodeBtn.disabled = true;
    try {
      await requestPasswordReset(myUserIdState.email);
      myUserIdCodeMsg.textContent = "We’ve emailed a code to " + myUserIdState.email + ". Use it on the sign-in page, under Forgot password, to choose a new password.";
      myUserIdCodeMsg.hidden = false;
    } catch (err) {
      myUserIdCodeError.textContent = passwordResetMessage(err);
      myUserIdCodeError.hidden = false;
    } finally {
      myUserIdCodeBtn.disabled = false;
    }
  });
}
