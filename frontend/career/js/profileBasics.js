// Resume-header basics: the saved name, contact line and links from the Career Profile.
// The General Resume and tailored-resume inputs are prefilled from them, and the "Your resume header" form in the
// My Career card saves them. Relies on authedFetch() from login.js.

let profileBasics = { display_name: null, contact_line: null, links: null };

const PROFILE_LINK_KINDS = [
  ["linkedin", "LinkedIn"],
  ["github", "GitHub"],
  ["website", "Website"],
  ["other", "Other"],
];
const MAX_PROFILE_LINKS = 5;

async function loadProfileBasics() {
  try {
    const res = await authedFetch("/api/career/profile");
    if (!res.ok) return; // e.g. the database upgrade is not applied yet: forms simply stay empty
    const data = await res.json();
    profileBasics = {
      display_name: data.display_name || null,
      contact_line: data.contact_line || null,
      links: Array.isArray(data.links) ? data.links : null, // null: links need migration 0013
    };
  } catch (err) {
    // Prefill is a convenience: never block or break the dashboard over it.
  }
  renderProfileBasicsForm();
  if (typeof renderProfileStatus === "function") renderProfileStatus();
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

// Fills an input only when it is empty, so anything the person already typed is kept.
function prefillResumeHeader(nameInput, contactInput) {
  if (nameInput && !nameInput.value.trim() && profileBasics.display_name) nameInput.value = profileBasics.display_name;
  const contactText = headerContactText(profileBasics);
  if (contactInput && !contactInput.value.trim() && contactText) contactInput.value = contactText;
}

// Shows the saved values in the My Career card's own form.
function renderProfileBasicsForm() {
  if (typeof document === "undefined") return;
  const name = document.getElementById("profile-display-name");
  if (name) name.value = profileBasics.display_name || "";
  const parts = splitContactLine(profileBasics.contact_line);
  const city = document.getElementById("profile-city");
  const phone = document.getElementById("profile-phone");
  const email = document.getElementById("profile-email");
  if (city) city.value = parts.city;
  if (phone) phone.value = parts.phone;
  if (email) email.value = parts.email;
  const field = document.getElementById("profile-links-field");
  if (field) field.hidden = profileBasics.links === null;
  renderLinkRows(profileBasics.links || []);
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

// The links as the form holds them now. A row with no address is left out.
function readLinkRows() {
  return Array.from(document.querySelectorAll("#profile-links-list .profile-link-row"))
    .map((row) => ({
      kind: row.querySelector(".profile-link-kind").value,
      label: row.querySelector(".profile-link-label").value,
      url: row.querySelector(".profile-link-url").value,
    }))
    .filter((link) => link.url.trim());
}

// Saves through PUT /api/career/profile (owner comes from the sign-in, never from this request).
// links is omitted when it is null (the links are not offered yet). Resolves {ok: true} or {ok: false, message}.
async function saveProfileBasics(displayName, contactLine, links) {
  const display_name = (displayName || "").trim() || null;
  const contact_line = (contactLine || "").trim() || null;
  const body = { display_name, contact_line };
  if (Array.isArray(links)) body.links = links;
  try {
    const res = await authedFetch("/api/career/profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return { ok: false, message: typeof data.detail === "string" ? data.detail : "Couldn’t save that right now." };
    }
    const data = await res.json();
    profileBasics = {
      display_name: data.display_name || null,
      contact_line: data.contact_line || null,
      links: Array.isArray(data.links) ? data.links : profileBasics.links,
    };
    return { ok: true };
  } catch (err) {
    return { ok: false, message: (err && err.message) || "Couldn’t save that right now." };
  }
}

if (typeof document !== "undefined" && document.getElementById("profile-basics-form")) {
  document.getElementById("profile-basics-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("profile-basics-save-btn");
    const msg = document.getElementById("profile-basics-msg");
    btn.disabled = true;
    msg.hidden = true;
    const linksField = document.getElementById("profile-links-field");
    const result = await saveProfileBasics(
      document.getElementById("profile-display-name").value,
      joinContactLine(
        document.getElementById("profile-city").value,
        document.getElementById("profile-phone").value,
        document.getElementById("profile-email").value
      ),
      linksField && !linksField.hidden ? readLinkRows() : null
    );
    // the preferred resume layout rides along with the header form
    const layoutSelect = document.getElementById("profile-resume-layout");
    let layoutNote = "";
    if (result.ok && layoutSelect && typeof savePreferredLayout === "function" && layoutSelect.value !== preferredResumeLayout) {
      const layoutResult = await savePreferredLayout(layoutSelect.value);
      if (!layoutResult.ok) layoutNote = " Layout: " + layoutResult.message;
    }
    btn.disabled = false;
    msg.textContent = (result.ok ? "Saved." : result.message) + layoutNote;
    msg.className = result.ok ? "hint mc-saved" : "hint error";
    msg.hidden = false;
    if (result.ok) {
      renderProfileBasicsForm();
      if (typeof renderProfileStatus === "function") renderProfileStatus(); // the strip shows the saved links and contact
      if (typeof renderMyUserIdName === "function") renderMyUserIdName(); // My User ID shows the saved name, even if the layout save failed
      if (typeof setProfileEditorOpen === "function") setProfileEditorOpen(false); // the strip above shows the saved values
    }
  });
}

if (typeof document !== "undefined" && document.getElementById("profile-link-add-btn")) {
  document.getElementById("profile-link-add-btn").addEventListener("click", () => {
    const row = addLinkRow(null);
    if (row) row.querySelector(".profile-link-url").focus();
  });
}
