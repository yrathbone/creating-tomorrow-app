// Resume-header basics: the saved name, contact line and links from the Career Profile.
// The General Resume and tailored-resume inputs are prefilled from them, and the "Your resume header" form in the
// My Career card saves them. Relies on authedFetch() from login.js.

let profileBasics = { display_name: null, contact_line: null, contact_confirmed: false, contact_city: null, contact_phone: null, contact_email: null, links: null, headline: null, summary: null };

const PROFILE_LINK_KINDS = [
  ["linkedin", "LinkedIn"],
  ["github", "GitHub"],
  ["website", "Website"],
  ["other", "Other"],
];
const MAX_PROFILE_LINKS = 5;

// True once login.js has closed this page for an account or session change. A reply that arrives after that is never shown or kept.
function profilePageLocked() {
  return typeof pageIsLocked === "function" && pageIsLocked();
}

// Headline and summary typing and load order (#540). summaryEdited[key] is true from the first input event in that field until its text
// matches what is saved. A load fills only a field the person has not typed in, so a deliberate empty edit is kept as well. A script's own
// write sets the value without firing the input event, so it never counts as typing.
const summaryEdited = { headline: false, summary: false };
// loadSeq numbers each load. appliedLoadSeq is the newest load whose reply has been applied; an older reply that lands later is dropped.
// summaryActionsInFlight counts headline and summary saves or clears still running. summaryEpoch changes when one starts or finishes.
let loadSeq = 0;
let appliedLoadSeq = 0;
let summaryActionsInFlight = 0;
let summaryEpoch = 0;

// Resume-header typing and load order (#548). headerEdited[key] is true from the first input event in that field until its text
// matches what is saved. A load fills only a field the person has not typed in, so a deliberate blank edit is kept as well.
const headerEdited = { name: false, city: false, phone: false, email: false };
// linksEdited is true from the first change to the link rows (typing, a kind change, Add or Remove) until those rows are saved as shown.
let linksEdited = false;
// headerActionsInFlight counts header saves still running. headerEpoch changes when one starts or finishes. A load that began before that
// point does not apply the saved name, contact line or links, so an older reply never reverts a newer save.
let headerActionsInFlight = 0;
let headerEpoch = 0;

async function loadProfileBasics() {
  const seq = ++loadSeq;
  const epoch = summaryEpoch;
  const headerEpochAtStart = headerEpoch;
  let applySummary = false;
  let applyHeader = false;
  try {
    const res = await authedFetch("/api/career/profile");
    if (!res.ok) return; // e.g. the database upgrade is not applied yet: forms simply stay empty
    const data = await res.json();
    if (profilePageLocked()) return;
    if (seq < appliedLoadSeq) return; // a newer load has already been applied; this older reply must not replace it
    appliedLoadSeq = seq;
    // The headline and summary apply only when no save or clear is running and none has finished since this load began.
    applySummary = summaryActionsInFlight === 0 && epoch === summaryEpoch;
    // The name, contact line and links follow the same rule (#548).
    applyHeader = headerActionsInFlight === 0 && headerEpochAtStart === headerEpoch;
    profileBasics = {
      display_name: applyHeader ? (data.display_name || null) : profileBasics.display_name,
      contact_line: applyHeader ? (data.contact_line || null) : profileBasics.contact_line,
      contact_confirmed: applyHeader ? data.contact_confirmed === true : profileBasics.contact_confirmed,
      contact_city: applyHeader ? (data.contact_city || null) : profileBasics.contact_city,
      contact_phone: applyHeader ? (data.contact_phone || null) : profileBasics.contact_phone,
      contact_email: applyHeader ? (data.contact_email || null) : profileBasics.contact_email,
      links: applyHeader ? (Array.isArray(data.links) ? data.links : null) : profileBasics.links, // null: links need migration 0013
      headline: applySummary ? (data.headline || null) : profileBasics.headline,
      summary: applySummary ? (data.summary || null) : profileBasics.summary,
    };
  } catch (err) {
    // Prefill is a convenience: never block or break the dashboard over it. A page closed for another account shows nothing from it.
    if (profilePageLocked()) return;
  }
  renderProfileBasicsForm();
  if (applySummary) renderProfileSummaryForm();
  if (typeof renderProfileStatus === "function") renderProfileStatus();
}

// Fills the headline and summary fields from what is saved. Called after a load (no `shown`) and after a headline and summary save or
// clear (`shown` is what the fields held when that action began). A field the person has typed in keeps their text, so a reply that
// arrives late never replaces typing. Returns true when such text is still showing unsaved.
function renderProfileSummaryForm(shown) {
  if (typeof document === "undefined") return false;
  const headline = document.getElementById("profile-headline");
  const summary = document.getElementById("profile-summary");
  const keptHeadline = fillSummaryField(headline, "headline", profileBasics.headline || "", shown && shown.headline);
  const keptSummary = fillSummaryField(summary, "summary", profileBasics.summary || "", shown && shown.summary);
  return keptHeadline || keptSummary;
}

// `shown` undefined (a load): the field takes the saved value unless the person has typed in it. Otherwise a field that no longer holds
// `shown` keeps the person's text. A kept field is left untouched (so the caret stays put). Returns true only when that kept text differs
// from what is saved.
function fillSummaryField(input, key, saved, shown) {
  if (!input) return false;
  const keep = shown !== undefined ? input.value !== shown : summaryEdited[key];
  if (keep) {
    summaryEdited[key] = input.value !== saved;
    return input.value !== saved;
  }
  if (input.value !== saved) input.value = saved;
  summaryEdited[key] = false;
  return false;
}

// The one plain-text line a resume header prints: the contact line, then each saved link without its https://
// (a link already written in the contact line is not repeated). The same rule as header_contact in backend/career/routes.py.
function headerContactText(basics) {
  const base = ((basics && basics.contact_line) || "").trim();
  const parts = base ? [base] : [];
  for (const link of (basics && basics.links) || []) {
    const shown = (link.url || "").replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "");
    if (shown && !base.toLowerCase().includes(shown.toLowerCase())) parts.push(shown);
  }
  return parts.join(" | ") || null;
}

// The contact line is saved as one string ("City | Phone | Email"); the form shows it as three inputs. Anything after the
// second bar stays with the email, so a longer line comes back unchanged.
function splitContactLine(text) {
  const parts = String(text || "").split("|").map((p) => p.trim());
  return { city: parts[0] || "", phone: parts[1] || "", email: parts.slice(2).join(" | ") };
}

function joinContactLine(city, phone, email) {
  return [city, phone, email].map((p) => (p || "").trim()).filter(Boolean).join(" | ") || null;
}

// The three boxes of the resume-header form (#667, corrected in #668). A confirmed structured identity (migration 0028) fills each box from its own
// saved value. A line saved before that migration is never split into boxes: the separator may occur inside a value and any part may be missing,
// so its parts cannot show which one is the city, the phone or the email, even when there are exactly three. The boxes stay empty and the saved
// line is shown exactly as it is until the member enters the boxes and saves them.
function contactFormParts(basics) {
  if (basics && basics.contact_confirmed === true) {
    return { city: basics.contact_city || "", phone: basics.contact_phone || "", email: basics.contact_email || "", legacy: false, line: null };
  }
  const line = String((basics && basics.contact_line) || "").trim();
  if (!line) return { city: "", phone: "", email: "", legacy: false, line: null };
  return { city: "", phone: "", email: "", legacy: true, line };
}

// The note under the boxes while the saved contact line is a legacy line (#667, #668). Suggested wording for review. The note never changes what is saved.
const CONTACT_NOTE_LEGACY = "This contact line was saved as one line, so we can’t tell which part is the city, the phone, or the email. Enter each one in its own box, then press Save.";
const CONTACT_NOTE_KEPT = " Until you save these boxes, your resume header keeps the line as it is.";
// Asked before a save replaces a saved legacy contact line (#669). Suggested wording for Data to reconcile; the save shows nothing else.
const CONTACT_REPLACE_QUESTION = "Saving these boxes replaces your saved contact line. Any information you leave out will be removed. Continue?";
const CONTACT_REMOVE_QUESTION = "This will remove your saved contact line. Continue?";
const CONTACT_REPLACE_CANCELLED = "Not saved. Your saved contact line is unchanged. What you typed is still in the boxes.";

function renderContactNote(parts) {
  if (typeof document === "undefined") return;
  const note = document.getElementById("profile-contact-note");
  if (!note) return;
  note.hidden = !parts.legacy;
  note.textContent = !parts.legacy ? "" : CONTACT_NOTE_LEGACY + CONTACT_NOTE_KEPT + " Saved line: “" + parts.line + "”.";
}

// The contact fields a reply carries (#667). The boxes are taken only when the server confirms them; otherwise the saved line stands alone.
function contactReplyFields(data) {
  const confirmed = data.contact_confirmed === true;
  return {
    contact_confirmed: confirmed,
    contact_city: confirmed ? (data.contact_city || null) : null,
    contact_phone: confirmed ? (data.contact_phone || null) : null,
    contact_email: confirmed ? (data.contact_email || null) : null,
  };
}

// Fills an input only when it is empty, so anything the person already typed is kept.
function prefillResumeHeader(nameInput, contactInput) {
  if (nameInput && !nameInput.value.trim() && profileBasics.display_name) nameInput.value = profileBasics.display_name;
  const contactText = headerContactText(profileBasics);
  if (contactInput && !contactInput.value.trim() && contactText) contactInput.value = contactText;
}

// Fills one resume-header input from what is saved (#548). With `shown` undefined (a load or a re-render) the input takes the saved value
// unless the person has typed in it. With `shown`, the text the save sent, it takes the saved value only while it still holds that text,
// so newer typing is kept. A kept field is left untouched (the caret stays put). Returns true when kept text still differs from what is saved.
function fillHeaderInput(input, key, saved, shown) {
  if (!input) return false;
  const keep = shown !== undefined ? input.value !== shown : headerEdited[key];
  if (keep) {
    headerEdited[key] = input.value !== saved;
    return input.value !== saved;
  }
  if (input.value !== saved) input.value = saved;
  headerEdited[key] = false;
  return false;
}

// Shows the saved values in the My Career card's own form and never replaces what the person has typed (#548). While a header save is
// running the form holds still: the save's reply settles it in the submit handler. Returns true when typed text is still unsaved.
function fillProfileBasicsForm(shown) {
  if (typeof document === "undefined") return false;
  if (shown === undefined && headerActionsInFlight > 0) return false;
  const shownOf = (key) => (shown === undefined ? undefined : shown[key]);
  const parts = contactFormParts(profileBasics);
  renderContactNote(parts);
  const name = fillHeaderInput(document.getElementById("profile-display-name"), "name", profileBasics.display_name || "", shownOf("name"));
  const city = fillHeaderInput(document.getElementById("profile-city"), "city", parts.city, shownOf("city"));
  const phone = fillHeaderInput(document.getElementById("profile-phone"), "phone", parts.phone, shownOf("phone"));
  const email = fillHeaderInput(document.getElementById("profile-email"), "email", parts.email, shownOf("email"));
  // The links follow the saved list until the person changes a row. A list the server did not send (null) is not read as empty.
  const field = document.getElementById("profile-links-field");
  if (field && !linksEdited) field.hidden = profileBasics.links === null;
  if (!linksEdited && profileBasics.links !== null) renderLinkRows(profileBasics.links);
  return name || city || phone || email;
}

// True when a resume-header input holds text other than its saved value. Typing made after a save's reply is still unsaved (#550).
function headerTextUnsaved() {
  if (typeof document === "undefined") return false;
  const parts = contactFormParts(profileBasics);
  const saved = {
    "profile-display-name": profileBasics.display_name || "",
    "profile-city": parts.city,
    "profile-phone": parts.phone,
    "profile-email": parts.email,
  };
  return Object.keys(saved).some((id) => {
    const input = document.getElementById(id);
    return !!input && input.value !== saved[id];
  });
}

// Shows the saved values in the My Career card's own form. Called after a load, after the editor opens, and after a save.
function renderProfileBasicsForm() {
  fillProfileBasicsForm();
}

function renderLinkRows(links) {
  const list = document.getElementById("profile-links-list");
  if (!list) return;
  parkLinkControls();
  list.textContent = "";
  for (const link of links) addLinkRow(link);
  updateAddLinkButton();
}

// One row per link: a kind, a name (only for Other), the address, and Remove.
function addLinkRow(link) {
  const list = document.getElementById("profile-links-list");
  if (!list) return null;
  const row = document.createElement("div");
  row.className = "field profile-link-row";

  const kind = document.createElement("select");
  kind.className = "profile-link-kind";
  kind.setAttribute("aria-label", "Kind of link");
  for (const [value, text] of PROFILE_LINK_KINDS) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    kind.appendChild(option);
  }
  kind.value = (link && link.kind) || "linkedin";

  const label = document.createElement("input");
  label.type = "text";
  label.className = "profile-link-label";
  label.maxLength = 40;
  label.placeholder = "Name, for example Portfolio";
  label.setAttribute("aria-label", "Name of the link");
  label.value = (link && link.label) || "";

  const url = document.createElement("input");
  url.type = "text";
  url.className = "profile-link-url";
  url.maxLength = 300;
  url.placeholder = "Paste the full address";
  url.setAttribute("aria-label", "Link address");
  url.value = (link && link.url) || "";

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "btn-danger profile-link-remove";
  remove.textContent = "Remove";
  remove.addEventListener("click", () => {
    markLinksEdited();
    parkLinkControls();
    row.remove();
    updateAddLinkButton();
  });

  const showName = () => { label.hidden = kind.value !== "other"; };
  kind.addEventListener("change", showName);
  showName();

  // Remove shares a line with Add a link (which moves to the first link). Each sits in one half of that line.
  const actions = document.createElement("div");
  actions.className = "profile-link-actions";
  actions.append(remove);

  row.append(kind, label, url, actions);
  list.appendChild(row);
  updateAddLinkButton();
  return row;
}

function updateAddLinkButton() {
  const btn = document.getElementById("profile-link-add-btn");
  if (btn) btn.disabled = document.querySelectorAll("#profile-links-list .profile-link-row").length >= MAX_PROFILE_LINKS;
  placeLinkControls();
}

// The controls under the links move out of the link rows while the rows are cleared or one is removed, so nothing is lost.
function parkLinkControls() {
  const list = document.getElementById("profile-links-list");
  if (!list) return;
  const hint = document.getElementById("profile-links-hint");
  const more = document.getElementById("profile-links-more");
  const add = document.getElementById("profile-link-add-btn");
  if (hint) list.before(hint);
  if (more && add) {
    list.after(more);
    more.after(add);
  }
}

// On the first link's lines: the "Shown Resume Header" note between the choice box and the address box, then More links,
// then Add a link beside Remove. With no links yet, the note sits under the Links heading and the buttons stay under the list.
function placeLinkControls() {
  const list = document.getElementById("profile-links-list");
  if (!list) return;
  const hint = document.getElementById("profile-links-hint");
  const more = document.getElementById("profile-links-more");
  const add = document.getElementById("profile-link-add-btn");
  const first = list.querySelector(".profile-link-row");
  if (!first) {
    if (hint) list.before(hint);
    return;
  }
  const actions = first.querySelector(".profile-link-actions");
  if (hint) first.querySelector(".profile-link-kind").after(hint);
  if (more && actions) actions.before(more);
  if (add && actions) actions.prepend(add);
}

// Any change to a link row is the person's edit, so a load no longer rebuilds the rows over it (#548).
function markLinksEdited() {
  linksEdited = true;
}

// Every row as the form holds it, including a row with no address yet (an intentional blank the person has not filled in).
function readAllLinkRows() {
  return Array.from(document.querySelectorAll("#profile-links-list .profile-link-row"))
    .map((row) => ({
      kind: row.querySelector(".profile-link-kind").value,
      label: row.querySelector(".profile-link-label").value,
      url: row.querySelector(".profile-link-url").value,
    }));
}

function linkRowsSnapshot() {
  return JSON.stringify(readAllLinkRows());
}

function hasBlankLinkRow() {
  return readAllLinkRows().some((link) => !link.url.trim());
}

// The links as the form holds them now, for the save. A row with no address is left out.
function readLinkRows() {
  return readAllLinkRows().filter((link) => link.url.trim());
}

// What a header save shows when its reply does not confirm it (#563). Nothing from the reply is applied, the typed text stays, and nothing is sent again.
const HEADER_SAVE_NOT_CONFIRMED = "We couldn’t confirm that your header was saved. What you typed is still here. Press Save to try again.";

// The links the server stores for a save that sends them (#564). This follows clean_profile_links in backend/career/routes.py: each row is
// trimmed, https:// is added when no http or https scheme is given, the kind is kept in lower case, a label is kept only for Other, a row
// with no address is dropped, and of rows with the same address the first is kept. The fixture in
// backend/tests/frontend/fixtures/profile_links_contract.json pins this function and the server to the same results.
function storedLinkList(links) {
  const out = [];
  for (const item of links || []) {
    const address = String((item && item.url) || "").trim();
    if (!address) continue;
    const kind = String((item && item.kind) || "").trim().toLowerCase();
    const url = /^https?:\/\//i.test(address) ? address : "https://" + address;
    if (out.some((existing) => existing.url === url)) continue;
    out.push({ kind, label: kind === "other" ? String((item && item.label) || "").trim() : null, url });
  }
  return out;
}

// True when a link row has the shape the server returns: a known kind, a web address with no spaces, and a label that is null or text (#564).
function isStoredLinkRow(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  if (!PROFILE_LINK_KINDS.some(([value]) => value === row.kind)) return false;
  if (typeof row.url !== "string" || !/^https?:\/\/\S+$/i.test(row.url)) return false;
  return row.label === null || typeof row.label === "string";
}

// True when the reply returns exactly the expected list: the same rows, in the same order, with the same kind, label and address (#564).
function sameStoredLinks(returned, expected) {
  if (!Array.isArray(returned) || returned.length !== expected.length) return false;
  return returned.every((row, i) => isStoredLinkRow(row) && row.kind === expected[i].kind && row.label === expected[i].label && row.url === expected[i].url);
}

// True when the reply stores the three boxes as they were sent (#667): confirmed, and each box holds its sent text, or null when it was empty.
function contactBoxesConfirmed(data, contact) {
  if (data.contact_confirmed !== true) return false;
  const same = (key, sent) => (data[key] || null) === ((sent || "").trim() || null);
  return same("contact_city", contact.city) && same("contact_phone", contact.phone) && same("contact_email", contact.email);
}

// True only when the reply confirms the save that was sent (#563, #564, #667): a JSON object that stores the name and contact line as sent (null when
// the person cleared one). When the boxes were sent, the reply must confirm them too. When links were sent, the reply must return exactly the list
// the server stores for them. When no links were sent, a reply may omit them or return null, and the saved links then stay as they are; a list it
// does return must be well formed to be applied.
function profileSaveConfirmed(data, displayName, contactLine, links, contact) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  if (!("display_name" in data) || !("contact_line" in data)) return false;
  if (data.display_name !== displayName || data.contact_line !== contactLine) return false;
  if (contact && !contactBoxesConfirmed(data, contact)) return false;
  if (Array.isArray(links)) return sameStoredLinks(data.links, storedLinkList(links));
  return data.links === undefined || data.links === null || (Array.isArray(data.links) && data.links.every(isStoredLinkRow));
}

// Saves through PUT /api/career/profile (owner comes from the sign-in, never from this request).
// links is omitted when it is null (the links are not offered yet). Resolves {ok: true}; {ok: false, message} for a definite failure;
// {ok: false, unconfirmed: true, message} when the reply does not confirm the save (#563); or {ok: false, stale: true} for a page that has left.
async function saveProfileBasics(displayName, contactLine, links, contact) {
  const display_name = (displayName || "").trim() || null;
  const contact_line = (contactLine || "").trim() || null;
  const body = { display_name, contact_line };
  // The three boxes are sent only when this save writes them (#667). A save without them keeps the saved line as it is.
  if (contact) {
    body.contact_city = (contact.city || "").trim();
    body.contact_phone = (contact.phone || "").trim();
    body.contact_email = (contact.email || "").trim();
  }
  const linksSent = Array.isArray(links);
  if (linksSent) body.links = links;
  try {
    const res = await authedFetch("/api/career/profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    // A reply for an account the page has left is not shown, kept or reported as this one's result (#548).
    if (!res.ok) {
      if (profilePageLocked()) return { ok: false, stale: true };
      const data = await res.json().catch(() => ({}));
      return { ok: false, message: data && typeof data.detail === "string" ? data.detail : "Couldn’t save that right now." };
    }
    // A reply that is not JSON, or that does not confirm this save, is uncertain (#563): nothing from it is applied or shown as saved.
    const data = await res.json().catch(() => null);
    if (profilePageLocked()) return { ok: false, stale: true };
    if (!profileSaveConfirmed(data, display_name, contact_line, links, contact)) return { ok: false, unconfirmed: true, message: HEADER_SAVE_NOT_CONFIRMED };
    // spread first: the headline and summary are saved on their own route and are kept as they are here
    profileBasics = {
      ...profileBasics,
      display_name: data.display_name,
      contact_line: data.contact_line,
      links: Array.isArray(data.links) ? data.links : profileBasics.links,
      ...contactReplyFields(data),
    };
    return { ok: true };
  } catch (err) {
    if (profilePageLocked()) return { ok: false, stale: true };
    // The request may have reached the server, so its outcome is not known here (#563).
    return { ok: false, unconfirmed: true, message: HEADER_SAVE_NOT_CONFIRMED };
  }
}

// Typing in a header input marks it as the person's, so a load or a re-render never replaces it (#548). Any change in a link row counts too.
const NEWER_HEADER_TEXT_NOT_SAVED = " Your newer text is still in the box and is not saved yet.";

// The header save sends its layout with the name and contact details (#558). The layout is confirmed only when the server's reply names the
// layout that was asked for. A reply overtaken by a newer default says so, and the editor stays open. Nothing is sent again automatically.
const HEADER_LAYOUT_NOT_CONFIRMED = "Layout: not confirmed. A newer default was saved first, so the layout you chose here is not saved. Check Preferred Resume Layout, then press Save to send it again.";
// A reply that names no layout confirms nothing either (#562). The default, the menu's choice and the editor stay as they were.
const HEADER_LAYOUT_REPLY_NOT_CONFIRMED = "Layout: not confirmed. The reply from the server did not name a layout, so the layout you chose here is not confirmed as saved. Check Preferred Resume Layout, then press Save to send it again.";
const NEWER_LAYOUT_NOT_SAVED = " Your newer layout choice is still in Preferred Resume Layout and is not saved yet.";

// True when the layout menu holds a choice that is neither the saved default nor a layout this save asked for (#558). `requested` is that layout,
// or null when the save asked for no layout change. A menu that shows a layout the save never asked for is unsaved even when it is the layout
// the save began with (#561).
function layoutMenuHoldsUnsavedChoice(menuValue, requested) {
  const shown = normalizeResumeLayout(menuValue);
  if (requested !== null && shown === normalizeResumeLayout(requested)) return false;
  return shown !== normalizeResumeLayout(preferredResumeLayout);
}

// True when the person has typed in or cleared a box since the form last showed the saved values, or a box holds text (#548, #667, #669).
// The save writes the boxes on this rule, and the question before a replacement uses the same rule.
function contactBoxesTyped(city, phone, email) {
  return [city, phone, email].some((v) => (v || "").trim()) || headerEdited.city || headerEdited.phone || headerEdited.email;
}

// The question to ask before a save replaces a saved legacy contact line (#669), or null when it replaces none. A confirmed line, a page with no saved
// line, and a save that writes no box (a name, link or layout save) ask nothing. The saved line stays as it is in those cases.
function legacyContactReplacementQuestion(city, phone, email) {
  if (!contactFormParts(profileBasics).legacy || !contactBoxesTyped(city, phone, email)) return null;
  return [city, phone, email].some((v) => (v || "").trim()) ? CONTACT_REPLACE_QUESTION : CONTACT_REMOVE_QUESTION;
}

// The confirmation is the browser's own dialog, as the other destructive actions on this page use. It fails closed: when no dialog is available,
// the replacement is not sent (#669).
function confirmContactReplacement(question) {
  return typeof window !== "undefined" && typeof window.confirm === "function" && !!window.confirm(question);
}

if (typeof document !== "undefined" && document.getElementById("profile-basics-form")) {
  const nameInput = document.getElementById("profile-display-name");
  const cityInput = document.getElementById("profile-city");
  const phoneInput = document.getElementById("profile-phone");
  const emailInput = document.getElementById("profile-email");
  nameInput.addEventListener("input", () => { headerEdited.name = true; });
  cityInput.addEventListener("input", () => { headerEdited.city = true; });
  phoneInput.addEventListener("input", () => { headerEdited.phone = true; });
  emailInput.addEventListener("input", () => { headerEdited.email = true; });
  const linksList = document.getElementById("profile-links-list");
  if (linksList) {
    linksList.addEventListener("input", markLinksEdited);
    linksList.addEventListener("change", markLinksEdited);
  }
  document.getElementById("profile-basics-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("profile-basics-save-btn");
    const msg = document.getElementById("profile-basics-msg");
    // A save already running, or a page locked for another account, sends nothing more: a repeated tap never replays the save (#550).
    if (btn.disabled) return;
    // A save that would replace a saved legacy contact line asks first (#669). Cancel or dismissal sends nothing and changes nothing: the saved line
    // stays as it is, the typed boxes stay, and focus returns to the control the person used (the box, or Save).
    const replaceQuestion = legacyContactReplacementQuestion(cityInput.value, phoneInput.value, emailInput.value);
    if (replaceQuestion && !confirmContactReplacement(replaceQuestion)) {
      const used = document.activeElement && document.activeElement.tagName !== "BODY" ? document.activeElement : btn;
      const layoutMenu = document.getElementById("profile-resume-layout");
      msg.textContent = CONTACT_REPLACE_CANCELLED + (layoutMenu && layoutMenuHoldsUnsavedChoice(layoutMenu.value, null) ? NEWER_LAYOUT_NOT_SAVED : "");
      msg.className = "hint";
      msg.hidden = false;
      used.focus();
      return;
    }
    btn.disabled = true;
    msg.hidden = true;
    const linksField = document.getElementById("profile-links-field");
    // What the form holds as the save begins. Text typed after this point is newer than the reply and is kept when the reply lands.
    const sent = { name: nameInput.value, city: cityInput.value, phone: phoneInput.value, email: emailInput.value };
    // The layout as the save begins. A layout chosen during the save is newer than this save and is not made the default by it (#552).
    const layoutSelect = document.getElementById("profile-resume-layout");
    const layoutSent = layoutSelect ? layoutSelect.value : null;
    // Whether this Save asks for a layout change, read before any await (#560). A default another action saves while the header request is
    // pending does not make a header-only Save a layout write: the untouched menu follows that default instead.
    const layoutRequested = !!layoutSelect && typeof savePreferredLayout === "function" && layoutSent !== preferredResumeLayout;
    const sendsLinks = !!linksField && !linksField.hidden;
    const linksSent = sendsLinks ? linkRowsSnapshot() : null;
    // The three boxes (#667, #668) are written when the saved identity is confirmed, or when the person has typed in or cleared a box. A legacy
    // line is never split into boxes, so a save that changes only the name, the links or the layout sends the line as it is and writes no box.
    // An empty contact stays empty. A save that sends no boxes keeps the older request shape.
    const legacyParts = contactFormParts(profileBasics);
    const boxesTyped = contactBoxesTyped(sent.city, sent.phone, sent.email);
    const writesBoxes = profileBasics.contact_confirmed === true || boxesTyped;
    const contactSent = writesBoxes ? { city: sent.city, phone: sent.phone, email: sent.email } : null;
    const contactLine = writesBoxes ? joinContactLine(sent.city, sent.phone, sent.email) : legacyParts.line;
    headerActionsInFlight += 1;
    headerEpoch += 1;
    let result;
    try {
      result = await saveProfileBasics(sent.name, contactLine, sendsLinks ? readLinkRows() : null, contactSent);
    } finally {
      headerActionsInFlight -= 1;
      headerEpoch += 1;
    }
    // A reply for an account the page has left: nothing from it is shown, kept, or followed by the layout save. The page stays locked,
    // so Save stays off: a locked page is never reactivated (#550).
    if (result.stale || profilePageLocked()) return;
    // The links as the form holds them when the reply lands (#564). Text typed or links changed during the save are newer than the save.
    const linksAtReply = sendsLinks ? linkRowsSnapshot() : null;
    let linksShown = null;
    if (result.ok) {
      // Links changed during the save keep the newer text. Links saved exactly as shown let the rows follow the saved list again.
      if (sendsLinks && linksAtReply === linksSent && !hasBlankLinkRow()) linksEdited = false;
      fillProfileBasicsForm(sent);
      // The rows as this save left them. A link the server stores differently, for example with https:// added, is redrawn here; that is not newer text (#564).
      linksShown = sendsLinks ? linkRowsSnapshot() : null;
    }
    // the preferred resume layout rides along with the header form
    let layoutNote = "";
    if (result.ok && layoutRequested) {
      const layoutResult = await savePreferredLayout(layoutSent, layoutSelect);
      // The page may have been locked during the layout save: its reply is not shown, kept or reported (#550, #552).
      if (profilePageLocked() || layoutResult.stale) return;
      // A reply that names no layout is not confirmed, and the editor stays open (#562). A failed save reports its own message.
      if (layoutResult.unconfirmed) layoutNote = " " + HEADER_LAYOUT_REPLY_NOT_CONFIRMED;
      else if (!layoutResult.ok) layoutNote = " Layout: " + layoutResult.message;
      // A reply that names another layout was overtaken by a newer default. It confirms nothing about the layout asked for (#558).
      else if (normalizeResumeLayout(layoutResult.layout) !== normalizeResumeLayout(layoutSent)) layoutNote = " " + HEADER_LAYOUT_NOT_CONFIRMED;
    }
    // Read after every await, so text typed or links changed during the layout save are still reported as unsaved (#550).
    const newerText = result.ok && (headerTextUnsaved() || (sendsLinks && (linksAtReply !== linksSent || linkRowsSnapshot() !== linksShown)));
    // A layout chosen in the menu during the save, and not yet saved, is reported too; the editor stays open over it (#558).
    const newerLayout = result.ok && !!layoutSelect && layoutMenuHoldsUnsavedChoice(layoutSelect.value, layoutRequested ? layoutSent : null);
    btn.disabled = false;
    msg.textContent = (result.ok ? "Saved." : result.message) + layoutNote + (newerText ? NEWER_HEADER_TEXT_NOT_SAVED : "") + (newerLayout ? NEWER_LAYOUT_NOT_SAVED : "");
    msg.className = result.ok ? "hint mc-saved" : "hint error";
    msg.hidden = false;
    if (result.ok) {
      renderProfileBasicsForm();
      if (typeof renderProfileStatus === "function") renderProfileStatus(); // the strip shows the saved links and contact
      // The editor closes only when nothing typed or chosen is unsaved and the layout was saved as asked, so none is hidden behind it (#550, #558).
      if (!newerText && !newerLayout && !layoutNote && typeof setProfileEditorOpen === "function") setProfileEditorOpen(false); // the strip above shows the saved values
    }
  });
}

// Saves the headline and summary through PUT /api/career/profile/summary (owner comes from the sign-in). A blank field keeps
// what is saved on the server; only body.clear removes both. On failure the typed text is left exactly as it is.
// Resolves {ok: true} or {ok: false, message}.
async function sendProfileSummary(body) {
  const failed = "We couldn’t save that right now. What you typed is still here.";
  try {
    const res = await authedFetch("/api/career/profile/summary", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    // A reply for an account or session the page has left is not shown, kept or reported as this one's result.
    if (!res.ok) {
      if (profilePageLocked()) return { ok: false, stale: true };
      const data = await res.json().catch(() => ({}));
      return { ok: false, message: typeof data.detail === "string" ? data.detail : failed };
    }
    const data = await res.json();
    if (profilePageLocked()) return { ok: false, stale: true };
    profileBasics = { ...profileBasics, headline: data.headline || null, summary: data.summary || null };
    return { ok: true };
  } catch (err) {
    if (profilePageLocked()) return { ok: false, stale: true };
    return { ok: false, message: failed };
  }
}

if (typeof document !== "undefined" && document.getElementById("profile-summary-form")) {
  const summaryForm = document.getElementById("profile-summary-form");
  const headlineInput = document.getElementById("profile-headline");
  const summaryInput = document.getElementById("profile-summary");
  const saveBtn = document.getElementById("profile-summary-save-btn");
  const clearBtn = document.getElementById("profile-summary-clear-btn");
  const msg = document.getElementById("profile-summary-msg");

  function showSummaryMessage(text, ok) {
    msg.textContent = text;
    msg.className = ok ? "hint mc-saved" : "hint error";
    msg.hidden = false;
  }

  async function runSummaryAction(action, button, busyText, doneText, confirmFirst) {
    if (confirmFirst && !window.confirm(confirmFirst)) return;
    // What the fields hold as the action begins. Text typed after this point is newer than the reply and is kept when the reply lands.
    const shown = { headline: headlineInput.value, summary: summaryInput.value };
    summaryActionsInFlight += 1;
    summaryEpoch += 1;
    saveBtn.disabled = true;
    clearBtn.disabled = true;
    button.textContent = busyText;
    msg.hidden = true;
    let result;
    try {
      result = await action();
    } finally {
      summaryActionsInFlight -= 1;
      summaryEpoch += 1;
    }
    saveBtn.disabled = false;
    clearBtn.disabled = false;
    button.textContent = doneText.label;
    if (result.stale) return; // the page has moved to another account or session: nothing from this reply is shown
    if (result.ok) {
      const kept = renderProfileSummaryForm(shown);
      if (typeof renderProfileStatus === "function") renderProfileStatus();
      showSummaryMessage(kept ? doneText.savedWithNewerText : doneText.saved, true);
    } else {
      showSummaryMessage(result.message, false);
    }
  }

  // Typing marks the field as the person's, so a load never replaces it (#540).
  headlineInput.addEventListener("input", () => { summaryEdited.headline = true; });
  summaryInput.addEventListener("input", () => { summaryEdited.summary = true; });
  const SAVE_LABEL = "Save headline and summary";
  const CLEAR_LABEL = "Clear headline and summary";
  const NEWER_TEXT_NOT_SAVED = " Your newer text is still in the box and is not saved yet.";
  saveBtn.addEventListener("click", () =>
    runSummaryAction(
      () => sendProfileSummary({ headline: headlineInput.value, summary: summaryInput.value }),
      saveBtn, "Saving…", { label: SAVE_LABEL, saved: "Saved.", savedWithNewerText: "Saved." + NEWER_TEXT_NOT_SAVED }
    )
  );
  clearBtn.addEventListener("click", () =>
    runSummaryAction(
      () => sendProfileSummary({ clear: true }),
      clearBtn, "Clearing…", { label: CLEAR_LABEL, saved: "Removed.", savedWithNewerText: "Removed." + NEWER_TEXT_NOT_SAVED },
      "Remove your saved headline and summary? This cannot be undone."
    )
  );
  // Enter in the one-line headline saves the headline and summary, not the header form above it.
  headlineInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      saveBtn.click();
    }
  });
  summaryForm.addEventListener("submit", (e) => e.preventDefault());
}

if (typeof document !== "undefined" && document.getElementById("profile-link-add-btn")) {
  document.getElementById("profile-link-add-btn").addEventListener("click", () => {
    markLinksEdited();
    const row = addLinkRow(null);
    if (row) row.querySelector(".profile-link-url").focus();
  });
}
