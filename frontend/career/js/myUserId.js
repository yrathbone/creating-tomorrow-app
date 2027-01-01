// My User ID: the card at the bottom of the dashboard. It shows the signed-in person's name (from the Career Profile), email and
// user ID, and can email a password code through the same Cognito flow as "Forgot password" on the sign-in page.
// Relies on authedFetch() and passwordResetMessage() from login.js, requestPasswordReset() from js/auth.js, and profileBasics
// from js/profileBasics.js. loadMyUserId() is called from showProfileStep() in login.js, after the profile basics load.

const myUserIdState = { email: null };

function myUserIdNameText() {
  const name = typeof profileBasics !== "undefined" && profileBasics ? (profileBasics.display_name || "").trim() : "";
  return name || "Not added yet. Add it under Edit Your Profile.";
}

// (#610) The latest /api/career/me check this page started. Only the latest check may write, so an older answer cannot overwrite a newer one.
let myUserIdTicket = 0;

async function loadMyUserId() {
  const nameEl = document.getElementById("my-user-id-name");
  const emailEl = document.getElementById("my-user-id-email");
  const numberEl = document.getElementById("my-user-id-number");
  const codeBtn = document.getElementById("my-user-id-code-btn");
  if (!nameEl || !emailEl || !numberEl || !codeBtn) return;
  nameEl.textContent = myUserIdNameText();
  // (#610) A check is current only while it is the newest one on this page and the page still belongs to the account it started for. A lock,
  // a sign-out, an account change or a newer check makes it stale: then it rebinds nothing, clears nothing and writes nothing to this card.
  const ticket = ++myUserIdTicket;
  const ownerAtStart = typeof currentPageOwnerSub === "function" ? currentPageOwnerSub() : null;
  const isCurrent = () => ticket === myUserIdTicket
    && !(typeof pageIsLocked === "function" && pageIsLocked())
    && (ownerAtStart === null || currentPageOwnerSub() === ownerAtStart);
  try {
    const res = await authedFetch("/api/career/me");
    if (!res.ok) throw new Error("my user id could not be loaded");
    const me = await res.json(); // the body is read after the response; the check below runs after that asynchronous step too
    if (!isCurrent()) return;
    myUserIdState.email = me.email || null;
    if (window.careerPrefsApi) window.careerPrefsApi.setOwner(me.id); // a different account in this tab starts blank
    // (#609) The verified id owns this page's tracked requests. A different or unverified id clears them; the same id keeps them.
    if (window.CTRequestStatus) window.CTRequestStatus.setOwner(me.id);
    if (window.CTRequestsPanel) window.CTRequestsPanel.render();
    emailEl.textContent = me.email || "Not available";
    numberEl.textContent = String(me.id);
    codeBtn.disabled = !me.email;
  } catch (err) {
    if (!isCurrent()) return; // (#610) a late failure never clears a newer account's records or writes this card
    myUserIdState.email = null;
    // (#609) Without a verified account nothing is tracked: the requests are cleared and their panel is hidden.
    if (window.CTRequestStatus) window.CTRequestStatus.clear();
    if (window.CTRequestsPanel) window.CTRequestsPanel.render();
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
