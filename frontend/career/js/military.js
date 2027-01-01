// Military service on the Career Profile (#407 / #400 item 5b): optional, its own section, never shown as a paid role or as volunteer service.
// Same Add form and Edit/Delete card editor as Volunteer service. Relies on authedFetch(), formatErrorDetail(), renderDetailCard() and
// updateDashboardSummary() from login.js, and on parseTransferableLines() and transferableText() from js/volunteer.js.
// Backed by /api/career/military-services. A record reaches a LinkedIn draft only when its LinkedIn choice is "yes".

let allMilitaryServices = [];

const MILITARY_LINKEDIN_OPTIONS = [
  { value: "no", label: "No: keep it off the LinkedIn draft" },
  { value: "yes", label: "Yes: include it in the LinkedIn draft, labeled as military service" },
];

function militaryDates(entry) {
  return [entry.start_date, entry.end_date].filter(Boolean).join(" – ");
}

// What the API accepts: only these fields, never an id or owner. Blank optional text is sent as null. There is no rank field.
function militaryPayload(draft) {
  const orNull = (v) => (v || "").trim() || null;
  return {
    organization: (draft.organization || "").trim(),
    role: (draft.role || "").trim(),
    start_date: orNull(draft.start_date),
    end_date: orNull(draft.end_date),
    duties: orNull(draft.duties),
    achievements: orNull(draft.achievements),
    transferable_skills: parseTransferableLines(draft.skills_text),
    include_in_linkedin: draft.linkedin_choice === "yes",
  };
}

const MILITARY_FIELD_DEFS = {
  summary: (e) => e.role + ", " + e.organization,
  detail: (e) => {
    const parts = ["Military service (optional)"];
    const dates = militaryDates(e);
    if (dates) parts.push(dates);
    parts.push(e.include_in_linkedin ? "Included in the LinkedIn draft as military service." : "Not in the LinkedIn draft.");
    return parts.join("\n");
  },
  fields: [
    { key: "organization", label: "Branch or organization" },
    { key: "role", label: "Role or specialty" },
    { key: "start_date", label: "Start (optional)" },
    { key: "end_date", label: "End (optional)" },
    { key: "duties", label: "Duties (optional)", multiline: true },
    { key: "achievements", label: "Achievements (optional)", multiline: true },
    { key: "skills_text", label: "Transferable skills, one per line: Skill | words from your duties or achievements", multiline: true },
    {
      key: "linkedin_choice",
      label: "LinkedIn draft",
      type: "choice",
      options: MILITARY_LINKEDIN_OPTIONS,
      initial: (e) => (e.include_in_linkedin ? "yes" : "no"),
    },
  ],
};

// Adds the editor-only fields to a saved record, so renderDetailCard can show them.
function militaryForEditor(entry) {
  return Object.assign({}, entry, {
    skills_text: transferableText(entry.transferable_skills),
    linkedin_choice: entry.include_in_linkedin ? "yes" : "no",
  });
}

async function loadMilitaryServices() {
  const container = document.getElementById("military-detail-list");
  allMilitaryServices = [];
  let loadError = null;
  try {
    const res = await authedFetch("/api/career/military-services");
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) allMilitaryServices = data;
    } else {
      const body = await res.json().catch(() => ({}));
      loadError = formatErrorDetail(body.detail, "Military service couldn’t be loaded right now.");
    }
  } catch (err) {
    loadError = "Military service couldn’t be loaded right now.";
  }

  if (container) {
    container.textContent = "";
    if (loadError) {
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = loadError;
      container.appendChild(p);
    } else if (allMilitaryServices.length === 0) {
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = "No military service added yet.";
      container.appendChild(p);
    } else {
      for (const entry of allMilitaryServices) {
        renderDetailCard(container, militaryForEditor(entry), MILITARY_FIELD_DEFS, {
          onSave: async (entity, draft) => {
            const res = await authedFetch("/api/career/military-services/" + entity.id, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(militaryPayload(draft)),
            });
            if (!res.ok) {
              const body = await res.json().catch(() => ({}));
              throw new Error(formatErrorDetail(body.detail, "Couldn’t save that change."));
            }
            await loadMilitaryServices();
          },
          onDelete: async (entity) => {
            const res = await authedFetch("/api/career/military-services/" + entity.id, { method: "DELETE" });
            if (!res.ok) {
              const body = await res.json().catch(() => ({}));
              throw new Error(formatErrorDetail(body.detail, "Couldn’t delete that record."));
            }
            await loadMilitaryServices();
          },
        });
      }
    }
  }
  updateDashboardSummary();
}

if (typeof document !== "undefined" && document.getElementById("military-form")) {
  document.getElementById("military-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errorEl = document.getElementById("military-error");
    const btn = document.getElementById("military-submit-btn");
    errorEl.hidden = true;
    btn.disabled = true;
    try {
      const res = await authedFetch("/api/career/military-services", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(militaryPayload({
          organization: document.getElementById("military-organization").value,
          role: document.getElementById("military-role").value,
          start_date: document.getElementById("military-start").value,
          end_date: document.getElementById("military-end").value,
          duties: document.getElementById("military-duties").value,
          achievements: document.getElementById("military-achievements").value,
          skills_text: document.getElementById("military-skills").value,
          linkedin_choice: document.getElementById("military-linkedin").checked ? "yes" : "no",
        })),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(formatErrorDetail(body.detail, "Couldn’t add that military service."));
      }
      document.getElementById("military-form").reset();
      await loadMilitaryServices();
    } catch (err) {
      errorEl.textContent = (err && err.message) || "Couldn’t add that military service.";
      errorEl.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });
}
