// Showcase Experience: the career profile in one place. Five tiles (Roles, Education, Certifications, Skills, Languages) show
// what is saved; a tile opens its items below as read-only cards. Skills are grouped into sections the way a resume groups
// them. Loaded before login.js, which passes in the saved lists (allExperiences, allEducation, allCertifications, allSkills,
// allLanguages). Everything here is read-only: editing stays in Your career profile.

// The Showcase tiles, in order.
const SHOWCASE_SECTIONS = [
  { key: "roles", label: "Roles" },
  { key: "education", label: "Education" },
  { key: "certifications", label: "Certifications" },
  { key: "skills", label: "Skills" },
  { key: "languages", label: "Languages" },
];

// Skill sections, in resume order. A skill goes in the first section whose words appear in its name; anything else is
// "Other skills". This matches words in the name, so it is an approximation: a skill can land in a section it does not fit.
const SHOWCASE_SKILL_SECTIONS = [
  { key: "relationship", title: "Relationship management skills", words: ["relationship", "client", "customer", "stakeholder", "sales", "account", "negotiat", "partner", "presentation", "communicat", "influenc"] },
  { key: "leadership", title: "Leadership and delivery skills", words: ["leadership", "management", "mentor", "coach", "team", "onboarding", "training", "hiring", "people", "delivery"] },
  { key: "business", title: "Business and finance skills", words: ["treasury", "cash", "payment", "bank", "financ", "risk", "compliance", "pricing", "budget", "revenue", "business", "strategy", "process", "operations", "transformation", "product", "market"] },
  { key: "technical", title: "Technical skills", words: ["software", "python", "sql", "api", "cloud", "aws", "azure", "data", "analytics", "system", "integration", "architect", "technical", "platform", "coding", "javascript", "excel", "salesforce", "zendesk", "jira", "documentation", "troubleshoot", "digital", "automation", "scal", "security", "network", "database", "erp", "tms", "implementation", "tool"] },
];
const SHOWCASE_OTHER_SKILLS = { key: "other", title: "Other skills", words: [] };

// Pure helper (unit-tested): the section key for one skill name.
function showcaseSkillSectionFor(name) {
  const text = String(name || "").toLowerCase();
  const hit = SHOWCASE_SKILL_SECTIONS.find((section) => section.words.some((word) => text.includes(word)));
  return hit ? hit.key : SHOWCASE_OTHER_SKILLS.key;
}

// Pure helper (unit-tested): the skills in resume sections, [{ key, title, items }], in section order. Each section's names are
// sorted and de-duplicated (ignoring case). Sections with no skills are left out.
function groupShowcaseSkills(skills) {
  const sections = SHOWCASE_SKILL_SECTIONS.concat([SHOWCASE_OTHER_SKILLS]);
  const groups = sections.map((section) => ({ key: section.key, title: section.title, items: [], seen: new Set() }));
  const byKey = new Map(groups.map((group) => [group.key, group]));
  for (const skill of Array.isArray(skills) ? skills : []) {
    const name = String((skill && skill.name) || "").trim();
    if (!name) continue;
    const group = byKey.get(showcaseSkillSectionFor(name));
    const lower = name.toLowerCase();
    if (group.seen.has(lower)) continue;
    group.seen.add(lower);
    group.items.push(name);
  }
  return groups
    .map((group) => ({ key: group.key, title: group.title, items: group.items.sort((a, b) => a.localeCompare(b)) }))
    .filter((group) => group.items.length > 0);
}

// Pure helper (unit-tested): the five tiles with their counts, in order.
function showcaseTiles(data) {
  const lists = data || {};
  return SHOWCASE_SECTIONS.map((section) => {
    const list = Array.isArray(lists[section.key]) ? lists[section.key] : [];
    return { key: section.key, label: section.label, number: list.length };
  });
}

// Fills the detail area below the tiles for one section. Cards are read-only, the same cards the rest of the dashboard uses.
function renderShowcaseSection(container, key, data) {
  container.textContent = "";
  const lists = data || {};
  const list = Array.isArray(lists[key]) ? lists[key] : [];
  if (list.length === 0) {
    const none = document.createElement("p");
    none.className = "hint";
    none.textContent = "Nothing saved here yet. Add it in Your career profile.";
    container.appendChild(none);
    return;
  }
  if (key === "skills") {
    for (const group of groupShowcaseSkills(list)) {
      const section = document.createElement("details");
      section.className = "showcase-skill-group";
      const summary = document.createElement("summary");
      summary.textContent = group.title + " ";
      const count = document.createElement("span");
      count.className = "showcase-count";
      count.textContent = "(" + group.items.length + ")";
      summary.appendChild(count);
      section.appendChild(summary);
      const chips = document.createElement("ul");
      chips.className = "showcase-chips";
      for (const name of group.items) {
        const chip = document.createElement("li");
        chip.textContent = name;
        chips.appendChild(chip);
      }
      section.appendChild(chips);
      container.appendChild(section);
    }
    return;
  }
  const grid = document.createElement("div");
  grid.className = "vis-grid";
  for (const item of list) grid.appendChild(showcaseCard(key, item));
  container.appendChild(grid);
}

// One read-only card for a saved item in roles, education, certifications or languages.
function showcaseCard(key, item) {
  const data = item || {};
  if (key === "roles") {
    return buildVisualCard({ kind: "role", tone: "neutral", typeLabel: "Role", title: data.title || "Role", lines: [data.organization], footerText: [data.start_date, data.end_date].filter(Boolean).join(" – "), actions: [] });
  }
  if (key === "education") {
    return buildVisualCard({ kind: "education", tone: "neutral", typeLabel: "Education", title: data.institution || "Education", lines: [data.degree, data.field_of_study], footerText: data.graduation_date || "", actions: [] });
  }
  if (key === "certifications") {
    return buildVisualCard({ kind: "certification", tone: "neutral", typeLabel: "Certification", title: data.name || "Certification", lines: [data.issuer], footerText: data.date || "", actions: [] });
  }
  return buildVisualCard({ kind: "skill", tone: "neutral", typeLabel: "Language", title: data.name || "Language", lines: [data.proficiency], footerText: "", actions: [] });
}
