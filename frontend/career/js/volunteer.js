// Volunteer service on the Career Profile: unpaid work, kept in its own section and never shown as a paid role.
// Same Add form and Edit/Delete card editor as Languages. Relies on authedFetch(), formatErrorDetail(),
// renderDetailCard() and updateDashboardSummary() from login.js, and the field helpers from resumeReview.js.
// Backed by /api/career/volunteer-services. A record reaches a LinkedIn draft only when its LinkedIn choice is "yes".

let allVolunteerServices = [];

const VOLUNTEER_LINKEDIN_OPTIONS = [
  { value: "no", label: "No: keep it off the LinkedIn draft" },
  { value: "yes", label: "Yes: include it in the LinkedIn draft, labelled as volunteer service" },
];

function volunteerDates(entry) {
  return [entry.start_date, entry.end_date].filter(Boolean).join(" – ");
}

// One line per skill: "Skill name | the words from your duties or achievements that show it".
// Pure: safe to call with no document. A line without a bar keeps the skill name and an empty evidence, which the server refuses.
function parseTransferableLines(text) {
  const out = [];
  for (const raw of String(text || "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const bar = line.indexOf("|");
    if (bar === -1) {
      out.push({ skill: line, evidence: "" });
    } else {
      out.push({ skill: line.slice(0, bar).trim(), evidence: line.slice(bar + 1).trim() });
    }
  }
  return out;
}

function transferableText(skills) {
  return (skills || []).map((s) => (s.skill || "") + " | " + (s.evidence || "")).join("\n");
}

// What the API accepts: only these fields, never an id or owner. Blank optional text is sent as null.
function volunteerPayload(draft) {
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

const VOLUNTEER_FIELD_DEFS = {
  summary: (e) => e.role + ", volunteer with " + e.organization,
  detail: (e) => {
    const parts = ["Volunteer service (unpaid)"];
    const dates = volunteerDates(e);
    if (dates) parts.push(dates);
    parts.push(e.include_in_linkedin ? "Included in the LinkedIn draft as volunteer service." : "Not in the LinkedIn draft.");
    return parts.join("\n");
  },
  fields: [
    { key: "organization", label: "Organization" },
    { key: "role", label: "Your role" },
    { key: "start_date", label: "Start (optional)" },
    { key: "end_date", label: "End (optional)" },
    { key: "duties", label: "Duties (optional)", multiline: true },
    { key: "achievements", label: "Achievements (optional)", multiline: true },
    { key: "skills_text", label: "Transferable skills, one per line: Skill | words from your duties or achievements", multiline: true },
    {
      key: "linkedin_choice",
      label: "LinkedIn draft",
      type: "choice",
      options: VOLUNTEER_LINKEDIN_OPTIONS,
      initial: (e) => (e.include_in_linkedin ? "yes" : "no"),
    },
  ],
};

// Adds the editor-only fields to a saved record, so renderDetailCard can show them.
function volunteerForEditor(entry) {
  return Object.assign({}, entry, {
    skills_text: transferableText(entry.transferable_skills),
    linkedin_choice: entry.include_in_linkedin ? "yes" : "no",
  });
}

async function loadVolunteerServices() {
  const container = document.getElementById("volunteer-detail-list");
  allVolunteerServices = [];
  let loadError = null;
  try {
    const res = await authedFetch("/api/career/volunteer-services");
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) allVolunteerServices = data;
    } else {
      const body = await res.json().catch(() => ({}));
      loadError = formatErrorDetail(body.detail, "Volunteer service couldn’t be loaded right now.");
    }
  } catch (err) {
    loadError = "Volunteer service couldn’t be loaded right now.";
  }

  if (container) {
    container.textContent = "";
    if (loadError) {
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = loadError;
      container.appendChild(p);
    } else if (allVolunteerServices.length === 0) {
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = "No volunteer service added yet.";
      container.appendChild(p);
    } else {
      for (const entry of allVolunteerServices) {
        renderDetailCard(container, volunteerForEditor(entry), VOLUNTEER_FIELD_DEFS, {
          onSave: async (entity, draft) => {
            const res = await authedFetch("/api/career/volunteer-services/" + entity.id, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(volunteerPayload(draft)),
            });
            if (!res.ok) {
              const body = await res.json().catch(() => ({}));
              throw new Error(formatErrorDetail(body.detail, "Couldn’t save that change."));
            }
            await loadVolunteerServices();
          },
          onDelete: async (entity) => {
            const res = await authedFetch("/api/career/volunteer-services/" + entity.id, { method: "DELETE" });
            if (!res.ok) {
              const body = await res.json().catch(() => ({}));
              throw new Error(formatErrorDetail(body.detail, "Couldn’t delete that record."));
            }
            await loadVolunteerServices();
          },
        });
      }
    }
  }
  updateDashboardSummary();
}

if (typeof document !== "undefined" && document.getElementById("volunteer-form")) {
  document.getElementById("volunteer-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errorEl = document.getElementById("volunteer-error");
    const btn = document.getElementById("volunteer-submit-btn");
    errorEl.hidden = true;
    btn.disabled = true;
    try {
      const res = await authedFetch("/api/career/volunteer-services", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(volunteerPayload({
          organization: document.getElementById("volunteer-organization").value,
          role: document.getElementById("volunteer-role").value,
          start_date: document.getElementById("volunteer-start").value,
          end_date: document.getElementById("volunteer-end").value,
          duties: document.getElementById("volunteer-duties").value,
          achievements: document.getElementById("volunteer-achievements").value,
          skills_text: document.getElementById("volunteer-skills").value,
          linkedin_choice: document.getElementById("volunteer-linkedin").checked ? "yes" : "no",
        })),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(formatErrorDetail(body.detail, "Couldn’t add that volunteer service."));
      }
      document.getElementById("volunteer-form").reset();
      await loadVolunteerServices();
    } catch (err) {
      errorEl.textContent = (err && err.message) || "Couldn’t add that volunteer service.";
      errorEl.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });
}
