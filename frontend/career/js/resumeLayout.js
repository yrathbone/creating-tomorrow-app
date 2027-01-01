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

// The layout revision the server last reported (migration 0024, #580). Every save names the revision it is based on, so a save based on an
// older revision is refused and writes nothing. null until a load or a save has told the page the revision.
let preferredLayoutRevision = null;
const LAYOUT_SLOT = "resume-layout"; // the operation-key slot for layout saves (operationKeys.js)
const LAYOUT_CHANGED_CODE = "layout_changed";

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

// The revision a reply names: a whole number, zero or more, or null when it names none (#580).
function layoutRevisionValue(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// Keeps the newest revision the server has reported. Revisions only increase, so an older answer never lowers the one held, and an answer
// that arrives out of order (and is not applied for display) still tells the page which revision is current (#580).
function layoutAdoptRevision(revision) {
  if (revision === null) return;
  if (preferredLayoutRevision === null || revision > preferredLayoutRevision) preferredLayoutRevision = revision;
}

// A save whose reply names no layout confirms nothing either. The saved default, the menu's choice and the editor stay as they were (#562).
const LAYOUT_REPLY_NOT_CONFIRMED = "The reply from the server did not name a layout, so this layout is not confirmed as saved. Your saved default may or may not have changed. Check the menu, then press Make default to try again.";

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
  let loadedRevision = null;
  try {
    const res = await authedFetch("/api/career/resume-layout");
    if (res.ok) {
      const data = await res.json();
      // A reply that names no layout leaves the confirmed default as it is (#562).
      loaded = layoutReplyValue(data && data.layout);
      loadedRevision = layoutRevisionValue(data && data.revision);
    }
  } catch (err) {
    // A convenience only: stay on the current choice and never block the dashboard.
  }
  if (layoutPageLocked() || seq < layoutAppliedLoadSeq || epochAtStart !== layoutEpoch || layoutSavesInFlight > 0) return;
  layoutAppliedLoadSeq = seq;
  if (loaded !== null) {
    preferredResumeLayout = loaded;
    if (loadedRevision !== null) preferredLayoutRevision = loadedRevision;
  }
  applyPreferredLayout();
}

// Saves the confirmed choice. Resolves { ok: true, layout }, { ok: false, message }, { ok: false, unresolved: true, message }, or { ok: false, stale: true }
// when the page was closed for another account: a stale reply is not shown, kept, focused or reported. A save is sent once and is never replayed (#552).
// `menu` is the menu the choice came from: once it is saved, that menu follows the default again unless it was changed since the tap.
// `onLate`, when given, receives the answer to a save whose tap already reported "not confirmed yet" (#576).
// Saves are sent one at a time, in the order they were asked for (#574). A save waits for the one before it, for at most LAYOUT_WAIT_MS (#576).
// A save whose outcome is not known (a lost reply, a server error, or no answer in time) holds every later default save until a definite answer
// arrives for it. A timer or a read of the saved default never releases a held save (#576). A save that is refused (for example 409) does not hold.
const LAYOUT_WAIT_MS = 20000;
// Reloading is not a safe check or a safe retry (#577): it shows the saved default, but it cannot confirm the earlier change, and it clears this
// page's hold, so a change made after reloading could be replaced when the earlier change arrives late.
const LAYOUT_RELOAD_NOTE = "Reloading the page shows the saved default, but it cannot confirm this change, and it stops this page from waiting. A change made after reloading could be replaced if this one arrives late, so reloading does not make a new change safe.";
const LAYOUT_LOST_REPLY_MESSAGE = "We couldn’t confirm whether this default was saved, because the reply was lost. Later default changes wait for the server’s answer. " + LAYOUT_RELOAD_NOTE;
const LAYOUT_NO_ANSWER_MESSAGE = "The server has not confirmed this default yet, so it is not confirmed as saved. Later default changes wait for the server’s answer. " + LAYOUT_RELOAD_NOTE;
const LAYOUT_SERVER_ERROR_MESSAGE = "The server did not confirm this default, so it may or may not have been saved. Later default changes wait for the server’s answer. " + LAYOUT_RELOAD_NOTE;
const LAYOUT_HELD_MESSAGE = "An earlier default change is not confirmed yet, so this change was not sent, and your saved default is not changed by this attempt. Later default changes wait for the server’s answer. " + LAYOUT_RELOAD_NOTE;
let layoutWriteChain = Promise.resolve();
// True from the moment a default save is sent until the server gives a definite answer to it. While it is true, no other default save is sent (#576).
let layoutOutcomeUnknown = false;
const LAYOUT_NOT_CHECKED_MESSAGE = "We couldn’t check the saved layout, so nothing was changed. Try again in a moment.";
const LAYOUT_CHANGED_MESSAGE = "The resume layout was changed in another tab or on another device, so this choice was not saved. Your choice is still on the page. Check the saved layout before you choose again.";

// Settles to { answered: true, value } when `promise` settles within `ms`, or { answered: false } when the time runs out first. The timer releases
// nothing by itself: a caller that gets { answered: false } reports "not confirmed" and holds what follows.
function layoutAnswerWithin(promise, ms) {
  return new Promise((resolve) => {
    const handle = typeof setTimeout === "function" ? setTimeout(() => resolve({ answered: false }), ms) : null;
    const done = (value) => {
      if (handle !== null && typeof clearTimeout === "function") clearTimeout(handle);
      resolve(value);
    };
    promise.then((value) => done({ answered: true, value }), () => done({ answered: false }));
  });
}

async function savePreferredLayout(layout, menu, onLate) {
  const wanted = normalizeResumeLayout(layout);
  if (layoutPageLocked()) return { ok: false, stale: true };
  // Counted from the tap, so a load that lands while this save waits its turn is still dropped (#574). With no save pending, nothing waits: the
  // request is sent at once, as before.
  const idle = layoutSavesInFlight === 0;
  layoutSavesInFlight += 1;
  layoutEpoch += 1;
  const previous = layoutWriteChain;
  let endTurn = () => {};
  layoutWriteChain = new Promise((resolve) => { endTurn = resolve; });
  try {
    if (!idle) {
      // An earlier save is still pending. The wait is bounded: past it, this save is not sent, and the page says so (#576).
      const earlier = await layoutAnswerWithin(previous, LAYOUT_WAIT_MS);
      if (layoutPageLocked()) return { ok: false, stale: true };
      if (!earlier.answered) return { ok: false, unresolved: true, message: LAYOUT_HELD_MESSAGE };
    }
    if (layoutPageLocked()) return { ok: false, stale: true };
    // Nothing is sent while an earlier save's outcome is not known: its late reply could land after this save and overwrite it (#576).
    if (layoutOutcomeUnknown) return { ok: false, unresolved: true, message: LAYOUT_HELD_MESSAGE };
    return await sendPreferredLayoutSaveWithinBound(wanted, menu, onLate);
  } finally {
    layoutSavesInFlight -= 1;
    layoutEpoch += 1;
    endTurn();
  }
}

// Sends one save and waits for its answer for at most LAYOUT_WAIT_MS. Past that, this tap reports "not confirmed yet". The save stays unresolved
// (layoutOutcomeUnknown stays true): its answer, if one ever comes, is still applied and is reported to `onLate`, and only that answer releases
// the saves held behind it (#576).
async function sendPreferredLayoutSaveWithinBound(wanted, menu, onLate) {
  const request = sendPreferredLayoutSave(wanted, menu);
  const answer = await layoutAnswerWithin(request, LAYOUT_WAIT_MS);
  if (answer.answered) return answer.value;
  request.then((late) => {
    if (late && !late.stale && typeof onLate === "function" && !layoutPageLocked()) onLate(late);
  }, () => {});
  return { ok: false, unresolved: true, message: LAYOUT_NO_ANSWER_MESSAGE };
}

// Whether a server answer leaves the outcome of a save unknown (#576, #577). Any 5xx and a 408 may come after the save was committed. A 503 is
// not an exception: the server's schema_upgrade_guard refuses before any write, but nothing in the answer proves that, because a proxy or an
// unrecognized body can send the same status. Only a 4xx other than 408 is a refusal, and a refusal saved nothing, so the next save is not held.
function layoutAnswerIsUncertain(status) {
  return status === 408 || status >= 500;
}

// The current layout and revision from the server, or null when they cannot be read (#580). Sends nothing else.
async function fetchLayoutState() {
  try {
    const res = await authedFetch("/api/career/resume-layout");
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) || {};
    const layout = layoutReplyValue(data.layout);
    const revision = layoutRevisionValue(data.revision);
    return layout === null || revision === null ? null : { layout, revision };
  } catch (err) {
    return null;
  }
}

// A refusal that names the server's current layout and revision (layout_changed) is the truth now: adopt it. Nothing is written by this.
function adoptServerLayout(body, seq) {
  const revision = layoutRevisionValue(body && body.revision);
  if (revision !== null) preferredLayoutRevision = revision;
  const layout = layoutReplyValue(body && body.layout);
  if (layout === null || seq < layoutAppliedSaveSeq) return;
  layoutAppliedSaveSeq = seq;
  preferredResumeLayout = layout;
  applyPreferredLayout();
}

async function sendPreferredLayoutSave(wanted, menu) {
  if (layoutPageLocked()) return { ok: false, stale: true };
  const seq = ++layoutSaveSeq;
  // From the send until a definite answer, this save's outcome is not known, so later default saves are held (#576).
  layoutOutcomeUnknown = true;
  try {
    // The save names the revision it is based on (migration 0024). With none known, it is read first; if that fails, nothing is sent.
    let expected = preferredLayoutRevision;
    if (expected === null) {
      const current = await fetchLayoutState();
      if (layoutPageLocked()) return { ok: false, stale: true };
      if (current === null) {
        layoutOutcomeUnknown = false; // nothing was sent
        return { ok: false, message: LAYOUT_NOT_CHECKED_MESSAGE };
      }
      expected = current.revision;
    }
    // The key is kept for this same choice until the server gives a definite answer, so a lost reply is resolved by a replay, not a second save (#580).
    const payload = { layout: wanted, expected_revision: expected };
    // Each attempt settles its own key (CTOperationKeys.run): a definite answer releases it, an uncertain one keeps it (#582).
    const res = await CTOperationKeys.run(LAYOUT_SLOT, payload, null, (headers) => authedFetch("/api/career/resume-layout", {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(payload),
    }));
    if (layoutPageLocked()) return { ok: false, stale: true };
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (layoutPageLocked()) return { ok: false, stale: true };
      // A server error or timeout may come after the save was committed, so its outcome stays unknown and the saved default is read back (#576).
      if (layoutAnswerIsUncertain(res.status)) {
        readBackLayoutAfterLostReply(seq).catch(() => {});
        return { ok: false, unresolved: true, message: LAYOUT_SERVER_ERROR_MESSAGE };
      }
      layoutOutcomeUnknown = false; // a refusal: the server answered and saved nothing
      if (body && body.code === LAYOUT_CHANGED_CODE) {
        adoptServerLayout(body, seq);
        return { ok: false, message: LAYOUT_CHANGED_MESSAGE };
      }
      return { ok: false, message: typeof body.detail === "string" ? body.detail : "Couldn’t save that right now." };
    }
    layoutOutcomeUnknown = false; // the server answered, so the outcome is known
    const data = await res.json().catch(() => null); // a reply that is not JSON names no layout either (#562)
    if (layoutPageLocked()) return { ok: false, stale: true };
    // Only a layout the reply names confirms anything. A reply that names none (for example {}) is not read as Classic: the saved default,
    // the menu's choice and the editor stay as they were, and nothing is sent again (#562).
    const named = layoutReplyValue(data && data.layout);
    if (named === null) return { ok: false, unconfirmed: true, message: LAYOUT_REPLY_NOT_CONFIRMED };
    // A replayed answer names the revision of the first save, which may be older than the current one, so the next save reads it again.
    if (data && data.replayed) preferredLayoutRevision = null;
    else layoutAdoptRevision(layoutRevisionValue(data && data.revision));
    // An older save whose reply arrives after a newer save was applied does not replace the newer choice.
    if (seq < layoutAppliedSaveSeq) return { ok: true, layout: preferredResumeLayout };
    layoutAppliedSaveSeq = seq;
    preferredResumeLayout = named;
    if (menu && menu.value === wanted) layoutChosenMenus.delete(menu);
    applyPreferredLayout();
    return { ok: true, layout: preferredResumeLayout };
  } catch (err) {
    if (layoutPageLocked()) return { ok: false, stale: true };
    // A request that never left the page saved nothing, so nothing is read back and nothing is held (#574).
    if (err && err.notSent) {
      layoutOutcomeUnknown = false;
      return { ok: false, message: (err && err.message) || "Couldn’t save that right now." };
    }
    // The reply was lost, so the save may have been committed. The saved default is read back in the background (#574). Its outcome is not
    // known, so later default saves are held until the server answers. The read does not release them (#576).
    readBackLayoutAfterLostReply(seq).catch(() => {});
    return { ok: false, unresolved: true, message: LAYOUT_LOST_REPLY_MESSAGE };
  }
}

// Reads the saved default back after a save whose reply was lost (#574). It sends nothing else. It applies the value only when no save is pending
// or started, and no newer save has been applied: a newer save's own reply is the answer then.
async function readBackLayoutAfterLostReply(seq) {
  let saved = null;
  let savedRevision = null;
  try {
    const res = await authedFetch("/api/career/resume-layout");
    if (res.ok) {
      const data = (await res.json().catch(() => null)) || {};
      saved = layoutReplyValue(data.layout);
      savedRevision = layoutRevisionValue(data.revision);
    }
  } catch (err) {
    saved = null; // not read: the menus and the default stay as they are
  }
  if (saved === null) return;
  layoutAdoptRevision(savedRevision);
  if (layoutPageLocked() || layoutSavesInFlight > 0 || seq < layoutAppliedSaveSeq) return;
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
      // Shows an answer: this tap's own, or (#576) a reply that lands after the tap said "not confirmed yet". A late answer moves no focus,
      // because the person may be on another control by then.
      const show = (result, late) => {
        // A locked page keeps this button off and shows, focuses and reports nothing (#552).
        if (result.stale) return;
        btn.disabled = false;
        if (!late && hadFocus && typeof btn.focus === "function") btn.focus({ preventScroll: true });
        if (msg) {
          // A reply overtaken by a newer default is not reported as saved for the layout asked for (#556).
          const unconfirmed = result.ok && result.layout !== wanted;
          msg.textContent = !result.ok ? result.message : unconfirmed ? layoutUnconfirmedMessage() : layoutSavedMessage(result.layout);
          msg.hidden = false;
        }
      };
      show(await savePreferredLayout(select.value, select, (late) => show(late, true)), false);
    });
  });
}
