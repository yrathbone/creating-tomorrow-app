// The preferred resume layout (saved on the Career Profile, migration 0009): pick it once and every
// layout menu on the dashboard starts on it. A menu can still be changed for one download.
// Relies on authedFetch()/formatErrorDetail() from login.js. If the server's upgrade has not been
// applied yet, everything quietly stays on Classic and saving says so.

// preferredResumeLayout is the confirmed Career Profile choice. A menu the person changes is their own choice until a save of that menu
// makes it the default; a save or load that arrives later never replaces it (#552).
let preferredResumeLayout = "classic";
const layoutChosenMenus = new WeakSet();

// Ordering for this page's replies (#552). Each save and each load takes a number. A save reply is applied only if no newer save was
// applied before it; a load reply is dropped if a save began or finished after the load began. layoutEpoch moves when a save starts and when it ends.
let layoutSaveSeq = 0;
let layoutAppliedSaveSeq = 0;
let layoutSavesInFlight = 0;
let layoutLoadSeq = 0;
let layoutAppliedLoadSeq = 0;
let layoutEpoch = 0;

// True once login.js has closed this page for an account or session change. Nothing that lands after that is shown, kept, focused or rendered (#552).
function layoutPageLocked() {
  return typeof pageIsLocked === "function" && pageIsLocked();
}

const RESUME_LAYOUT_NAMES = { classic: "Classic", modern: "Modern", traditional: "Traditional" };

// Pure helpers (unit-tested)
function normalizeResumeLayout(value) {
  return Object.prototype.hasOwnProperty.call(RESUME_LAYOUT_NAMES, value) ? value : "classic";
}

function layoutSavedMessage(layout) {
  return "Saved. Your resumes will start on " + RESUME_LAYOUT_NAMES[normalizeResumeLayout(layout)] + " from now on.";
}

// A save whose reply arrives after a newer default was applied confirms nothing about the layout asked for, so it is never reported as saved (#556).
function layoutUnconfirmedMessage() {
  return "A newer default was saved first, so this save is not confirmed. Check the menu, then press Make default to save it.";
}

// The layout a reply names, or null when it names none of the three (#562). Only a named layout confirms anything: a reply without one is never read as Classic.
function layoutReplyValue(value) {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(RESUME_LAYOUT_NAMES, value) ? value : null;
}

// A save whose reply names no layout confirms nothing either. The saved default, the menu's choice and the editor stay as they were (#562).
const LAYOUT_REPLY_NOT_CONFIRMED = "The reply from the server did not name a layout, so this layout is not confirmed as saved. Your saved default is unchanged. Check the menu, then press Make default to try again.";

// Every menu marked data-resume-layout shows the saved choice, except a menu the person has changed: that choice stays (#552).
function applyPreferredLayout() {
  if (typeof document === "undefined" || layoutPageLocked()) return;
  document.querySelectorAll("select[data-resume-layout]").forEach((sel) => { if (!layoutChosenMenus.has(sel)) sel.value = preferredResumeLayout; });
  // The preview follows the Your Resume Header menu, which may hold a choice that is not saved yet.
  const header = document.getElementById("profile-resume-layout");
  setLayoutPreview(header ? header.value : preferredResumeLayout);
  if (typeof renderResumeCards === "function" && typeof resumesLoaded !== "undefined" && resumesLoaded) renderResumeCards();
}

// The preview box beside the Your Resume Header menu shows the page for the layout chosen there. The picture holds the three
// pages side by side, and the box shows one third: the CSS places it by data-layout.
// The same picture also fills the enlarged view, which opens when the small preview is clicked.
function setLayoutPreview(layout) {
  if (typeof document === "undefined") return;
  const value = normalizeResumeLayout(layout);
  const name = RESUME_LAYOUT_NAMES[value];
  const small = document.getElementById("profile-layout-preview");
  const large = document.getElementById("profile-layout-large");
  for (const box of [small, large]) {
    if (!box || typeof box.setAttribute !== "function") continue;
    box.setAttribute("data-layout", value);
  }
  if (small && typeof small.setAttribute === "function") small.setAttribute("aria-label", "Enlarge the " + name + " resume preview");
  if (large && typeof large.setAttribute === "function") large.setAttribute("aria-label", "Preview of the " + name + " resume");
}

if (typeof document !== "undefined") {
  const headerMenu = document.getElementById("profile-resume-layout");
  if (headerMenu && typeof headerMenu.addEventListener === "function") headerMenu.addEventListener("change", () => setLayoutPreview(headerMenu.value));
  const small = document.getElementById("profile-layout-preview");
  const dialog = document.getElementById("profile-layout-dialog");
  const close = document.getElementById("profile-layout-close");
  if (small && dialog && typeof dialog.showModal === "function" && typeof small.addEventListener === "function") {
    small.addEventListener("click", () => dialog.showModal());
  }
  if (close && dialog && typeof dialog.close === "function" && typeof close.addEventListener === "function") {
    close.addEventListener("click", () => dialog.close());
  }
}

// A menu the person changes is marked as their own choice. Saving that menu as the default clears the mark (see savePreferredLayout).
if (typeof document !== "undefined") {
  document.querySelectorAll("select[data-resume-layout]").forEach((sel) => {
    if (typeof sel.addEventListener === "function") sel.addEventListener("change", () => layoutChosenMenus.add(sel));
  });
}

// Loads the confirmed choice. Sends nothing from a locked page, and applies nothing from a reply that arrives after the page locked, after a newer
// load was applied, or after a save began or finished (the save's answer is newer than this one) (#552).
async function loadResumeLayoutPreference() {
  if (layoutPageLocked()) return;
  const seq = ++layoutLoadSeq;
  const epochAtStart = layoutEpoch;
  let loaded = null;
  try {
    const res = await authedFetch("/api/career/resume-layout");
    if (res.ok) {
      const data = await res.json();
      // A reply that names no layout leaves the confirmed default as it is (#562).
      loaded = layoutReplyValue(data && data.layout);
    }
  } catch (err) {
    // A convenience only: stay on the current choice and never block the dashboard.
  }
  if (layoutPageLocked() || seq < layoutAppliedLoadSeq || epochAtStart !== layoutEpoch || layoutSavesInFlight > 0) return;
  layoutAppliedLoadSeq = seq;
  if (loaded !== null) preferredResumeLayout = loaded;
  applyPreferredLayout();
}

// Saves the confirmed choice. Resolves { ok: true, layout }, { ok: false, message }, or { ok: false, stale: true } when the page was closed for
// another account: a stale reply is not shown, kept, focused or reported. A save is sent once and is never replayed (#552).
// `menu` is the menu the choice came from: once it is saved, that menu follows the default again unless it was changed since the tap.
// Saves are sent one at a time, in the order they were asked for (#574). Each waits for the save before it to finish, so the server commits them
// in the order their replies are applied, whichever menu or the profile editor asked. A save that fails never blocks the next one.
let layoutWriteChain = Promise.resolve();

async function savePreferredLayout(layout, menu) {
  const wanted = normalizeResumeLayout(layout);
  if (layoutPageLocked()) return { ok: false, stale: true };
  // Counted from the tap, so a load that lands while this save waits its turn is still dropped (#574). With no save pending, the request is
  // sent at once, as before; otherwise it waits for the chain.
  const idle = layoutSavesInFlight === 0;
  layoutSavesInFlight += 1;
  layoutEpoch += 1;
  const run = idle ? sendPreferredLayoutSave(wanted, menu) : layoutWriteChain.then(() => sendPreferredLayoutSave(wanted, menu));
  layoutWriteChain = run.catch(() => {});
  try {
    return await run;
  } finally {
    layoutSavesInFlight -= 1;
    layoutEpoch += 1;
  }
}

async function sendPreferredLayoutSave(wanted, menu) {
  if (layoutPageLocked()) return { ok: false, stale: true };
  const seq = ++layoutSaveSeq;
  try {
    const res = await authedFetch("/api/career/resume-layout", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ layout: wanted }),
    });
    if (layoutPageLocked()) return { ok: false, stale: true };
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (layoutPageLocked()) return { ok: false, stale: true };
      return { ok: false, message: typeof body.detail === "string" ? body.detail : "Couldn’t save that right now." };
    }
    const data = await res.json().catch(() => null); // a reply that is not JSON names no layout either (#562)
    if (layoutPageLocked()) return { ok: false, stale: true };
    // Only a layout the reply names confirms anything. A reply that names none (for example {}) is not read as Classic: the saved default,
    // the menu's choice and the editor stay as they were, and nothing is sent again (#562).
    const named = layoutReplyValue(data && data.layout);
    if (named === null) return { ok: false, unconfirmed: true, message: LAYOUT_REPLY_NOT_CONFIRMED };
    // An older save whose reply arrives after a newer save was applied does not replace the newer choice.
    if (seq < layoutAppliedSaveSeq) return { ok: true, layout: preferredResumeLayout };
    layoutAppliedSaveSeq = seq;
    preferredResumeLayout = named;
    if (menu && menu.value === wanted) layoutChosenMenus.delete(menu);
    applyPreferredLayout();
    return { ok: true, layout: preferredResumeLayout };
  } catch (err) {
    if (layoutPageLocked()) return { ok: false, stale: true };
    // A request that never left the page saved nothing, so nothing is read back (#574).
    if (err && err.notSent) return { ok: false, message: (err && err.message) || "Couldn’t save that right now." };
    // The reply was lost, so the save may have been committed. The saved default is read back in the background (#574); this tap keeps its message.
    readBackLayoutAfterLostReply(seq).catch(() => {});
    return { ok: false, message: (err && err.message) || "Couldn’t save that right now." };
  }
}

// Reads the saved default back after a save whose reply was lost (#574). It sends nothing else. It applies the value only when no save is pending
// or started, and no newer save has been applied: a newer save's own reply is the answer then.
async function readBackLayoutAfterLostReply(seq) {
  let saved = null;
  try {
    const res = await authedFetch("/api/career/resume-layout");
    if (res.ok) saved = layoutReplyValue(((await res.json().catch(() => null)) || {}).layout);
  } catch (err) {
    saved = null; // not read: the menus and the default stay as they are
  }
  if (saved === null || layoutPageLocked() || layoutSavesInFlight > 0 || seq < layoutAppliedSaveSeq) return;
  layoutAppliedSaveSeq = seq;
  preferredResumeLayout = saved;
  applyPreferredLayout();
}

// The layout chosen on a build screen is the one the download screen starts on.
function carryLayoutChoice(fromId, toId) {
  if (typeof document === "undefined") return;
  const from = document.getElementById(fromId);
  const to = document.getElementById(toId);
  if (from && to) to.value = from.value;
}

// "Make this my default" buttons next to the download menus.
if (typeof document !== "undefined") {
  document.querySelectorAll("[data-layout-default]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const select = document.getElementById(btn.dataset.layoutDefault);
      const msg = document.getElementById(btn.dataset.layoutMsg);
      // A repeated tap while this save runs, or a tap on a locked page, sends nothing (#552).
      if (!select || btn.disabled || layoutPageLocked()) return;
      const hadFocus = document.activeElement === btn; // a button that is disabled while saving loses keyboard focus; give it back afterwards
      btn.disabled = true;
      const wanted = normalizeResumeLayout(select.value); // the layout this tap asked for, read before the save starts
      const result = await savePreferredLayout(select.value, select);
      // A locked page keeps this button off and shows, focuses and reports nothing (#552).
      if (result.stale) return;
      btn.disabled = false;
      if (hadFocus && typeof btn.focus === "function") btn.focus({ preventScroll: true });
      if (msg) {
        // A reply overtaken by a newer default is not reported as saved for the layout asked for (#556).
        const unconfirmed = result.ok && result.layout !== wanted;
        msg.textContent = !result.ok ? result.message : unconfirmed ? layoutUnconfirmedMessage() : layoutSavedMessage(result.layout);
        msg.hidden = false;
      }
    });
  });
}
