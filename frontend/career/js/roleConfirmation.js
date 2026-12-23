// Roles that need confirmation (Career Profile 3/6, #406 for #400 item 4). Pure helpers: no DOM, no network, no storage.
// A role can be saved with its title or organization still blank. The page never fills those in. It shows a plain prompt
// instead, and that prompt is display text only: nothing here writes a value for the member.
// Loaded before login.js. Reasons match backend/career/routes.py (CONFIRMATION_REASONS in ExperienceIn).

const ROLE_CONFIRMATION_REASONS = [
  { value: "incomplete", label: "Some details are still missing", statusLabel: "Needs confirmation: details still missing" },
  { value: "disputed", label: "I’m not sure this is right yet", statusLabel: "Needs confirmation: not sure this is right yet" },
  { value: "dates_uncertain", label: "The dates are not certain", statusLabel: "Needs confirmation: dates not certain" },
];

const ROLE_CONFIRMATION_NOTICE = "Not used in resume, download, LinkedIn, or AI output until you confirm it.";

function roleTitleText(role) {
  const title = String((role && role.title) || "").trim();
  return title || "Title still needed";
}

function roleOrganizationText(role) {
  const organization = String((role && role.organization) || "").trim();
  return organization || "Organization still needed";
}

function roleNeedsConfirmation(role) {
  return Boolean(role && role.needs_confirmation);
}

// "Title — Organization", with a plain flag for a role that still needs confirmation. Used in pickers and lists.
function roleLabel(role) {
  const base = roleTitleText(role) + " — " + roleOrganizationText(role);
  return roleNeedsConfirmation(role) ? base + " (needs confirmation)" : base;
}

// The card text: a notice first for a flagged role, then the member's own description, unchanged.
function roleCardSummary(role) {
  const description = (role && role.description) || "";
  if (!roleNeedsConfirmation(role)) return description;
  return description ? ROLE_CONFIRMATION_NOTICE + "\n" + description : ROLE_CONFIRMATION_NOTICE;
}

// Options for the edit form's status field. "" means confirmed.
function roleStatusOptions() {
  return [{ value: "", label: "Confirmed" }].concat(
    ROLE_CONFIRMATION_REASONS.map((r) => ({ value: r.value, label: r.statusLabel }))
  );
}

// The status value a saved role starts from in the edit form.
function roleStatusValue(role) {
  return roleNeedsConfirmation(role) && role.confirmation_reason ? role.confirmation_reason : "";
}

// Turns the edit form's status choice into the two fields the server stores.
function roleStatusFields(statusValue) {
  if (!statusValue) return { needs_confirmation: false, confirmation_reason: null };
  return { needs_confirmation: true, confirmation_reason: statusValue };
}

// The add form's checkbox and reason. A reason chosen while the box is unchecked is ignored.
function roleStatusFromForm(checked, reasonValue) {
  if (!checked) return { needs_confirmation: false, confirmation_reason: null };
  return { needs_confirmation: true, confirmation_reason: reasonValue || null };
}
