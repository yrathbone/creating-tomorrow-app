// My Career Preferences: optional choices the signed-in person makes about the next job. Client-side only.
// State lives in this page's memory. It is never saved, logged, sent to a provider, or put in a URL, and it is
// cleared on sign-out, account change, or when the page is restored from history.
//
// Top-level code below is pure (no DOM access at load) so it can be tested with Node (see
// backend/tests/frontend/career_preferences.test.js). The card is wired up only when its markup exists.
//
// Fit rules (cpEvaluate): a posting fact decides a row only when the posting states it. Anything not stated is
// "unknown", never "meets". Remote never implies no travel. A travel percentage does not establish overnight trips.

const CP_LEVEL_LABELS = { must: "Must have", preferred: "Preferred", none: "No preference" };

const CP_PRIORITIES = [
  { id: "flexibility", label: "Flexibility" },
  { id: "stability", label: "Stability" },
  { id: "growth", label: "Growth" },
  { id: "time_at_home", label: "Time at home" },
];

const CP_WORK_ITEMS = [
  { id: "people", label: "Working with people" },
  { id: "computer", label: "Desk or computer work" },
  { id: "hands", label: "Hands-on or physical work" },
  { id: "selling", label: "Selling or sales targets" },
  { id: "driving", label: "Driving" },
];

// Acceptable upper bound for each attribute, in order.
const CP_TRAVEL_BANDS = ["little", "occasional", "regular", "frequent"];
const CP_TRAVEL_OPTIONS = [
  { id: "little", label: "Little or no travel" },
  { id: "occasional", label: "Occasional travel is fine" },
  { id: "regular", label: "Regular travel is fine" },
  { id: "frequent", label: "Frequent travel is fine" },
];
const CP_OVERNIGHT_BANDS = ["none", "occasional", "regular"];
const CP_OVERNIGHT_OPTIONS = [
  { id: "none", label: "No overnight trips" },
  { id: "occasional", label: "Occasional overnight trips are fine" },
  { id: "regular", label: "Regular overnight trips are fine" },
];
const CP_LOCATION_OPTIONS = [
  { id: "remote", label: "Remote" },
  { id: "hybrid", label: "Hybrid" },
  { id: "onsite", label: "On-site" },
  { id: "remote_or_hybrid", label: "Remote or hybrid" },
];
const CP_LOCATION_ACCEPTS = {
  remote: ["remote"],
  hybrid: ["hybrid"],
  onsite: ["onsite"],
  remote_or_hybrid: ["remote", "hybrid"],
};
const CP_SCHEDULE_OPTIONS = [
  { id: "weekdays", label: "Regular weekday hours" },
  { id: "flexible", label: "Flexible hours" },
  { id: "evenings_weekends", label: "Evenings or weekends are fine" },
];
const CP_SCHEDULE_ACCEPTS = {
  weekdays: ["weekdays"],
  flexible: ["weekdays", "flexible"],
  evenings_weekends: ["weekdays", "flexible", "evenings_weekends"],
};

// The choice model. Every field starts unset; "none" level or no value means no preference.
function cpEmptyPrefs() {
  return {
    priorities: [],
    work: {},
    travel: { value: null, level: "none" },
    overnight: { value: null, level: "none" },
    location: { value: null, level: "none" },
    schedule: { value: null, level: "none" },
  };
}

function cpIsActive(choice) {
  return !!choice && !!choice.value && (choice.level === "must" || choice.level === "preferred");
}

// True when the person has chosen anything the job comparison can use. Unset (or priorities alone) keeps results unchanged.
function cpHasChoices(prefs) {
  if (!prefs) return false;
  if (Object.values(prefs.work).some((w) => w && w.direction && w.direction !== "none" && (w.level === "must" || w.level === "preferred"))) return true;
  return ["travel", "overnight", "location", "schedule"].some((k) => cpIsActive(prefs[k]));
}

function cpBandIndex(bands, value) {
  return bands.indexOf(value);
}

// Posting facts are read by cpPostingFacts(text) or passed in directly. Each field is null when the posting does not say.
function cpEvaluate(prefs, facts) {
  const rows = [];
  const f = facts || {};
  const levelWord = (level) => (level === "must" ? "your must-have" : "your preference");

  // Travel frequency
  if (cpIsActive(prefs.travel)) {
    const want = prefs.travel.value;
    const got = f.travel || null;
    let status = "unknown";
    let detail = "The posting does not say how often this job travels.";
    if (got) {
      const ok = cpBandIndex(CP_TRAVEL_BANDS, got) <= cpBandIndex(CP_TRAVEL_BANDS, want);
      status = ok ? "meets" : "conflict";
      detail = (ok ? "Fits " : "Conflicts with ") + levelWord(prefs.travel.level) + ": the posting describes " + got + " travel." +
        (f.travel_percent != null ? " The posting gives " + f.travel_percent + "% travel; that is not the same as nights away." : "");
    }
    rows.push({ key: "travel", label: "Travel frequency", level: prefs.travel.level, status, detail,
      ask: "How often does this role travel, and for how long?" });
  }

  // Overnight trips (separate from general travel; a percentage never decides it)
  if (cpIsActive(prefs.overnight)) {
    const want = prefs.overnight.value;
    const got = f.overnight || null;
    let status = "unknown";
    let detail = "The posting does not say whether this job requires overnight trips.";
    if (got === "mixed") {
      detail = "The posting both says there is no overnight travel and mentions required overnight trips. Confirm before deciding.";
    } else if (got === "mentioned") {
      if (want === "none") {
        status = "conflict";
        detail = "Conflicts with " + levelWord(prefs.overnight.level) + ": the posting mentions overnight travel, but not how often.";
      } else {
        detail = "The posting mentions overnight travel, but not how often. Confirm before deciding.";
      }
    } else if (got === "not_required") {
      // "Not required" fits any tolerance for overnight trips. It cannot confirm a no-overnights preference, because optional trips are not ruled out.
      if (want === "none") {
        detail = "The posting says overnight trips are not required, but does not say whether any are optional.";
      } else {
        status = "meets";
        detail = "Fits " + levelWord(prefs.overnight.level) + ": the posting says overnight trips are not required.";
      }
    } else if (got) {
      const ok = cpBandIndex(CP_OVERNIGHT_BANDS, got) <= cpBandIndex(CP_OVERNIGHT_BANDS, want);
      status = ok ? "meets" : "conflict";
      detail = (ok ? "Fits " : "Conflicts with ") + levelWord(prefs.overnight.level) + ": the posting describes " + got + " overnight trips.";
    }
    rows.push({ key: "overnight", label: "Overnight trips", level: prefs.overnight.level, status, detail,
      ask: "Does this role require overnight trips, and how many nights a month or year?" });
  }

  // Location
  if (cpIsActive(prefs.location)) {
    const accepts = CP_LOCATION_ACCEPTS[prefs.location.value] || [];
    const got = f.location || null;
    let status = "unknown";
    let detail = "The posting does not say whether this job is remote, hybrid, or on-site.";
    if (got) {
      const ok = accepts.indexOf(got) !== -1;
      status = ok ? "meets" : "conflict";
      detail = (ok ? "Fits " : "Conflicts with ") + levelWord(prefs.location.level) + ": the posting says " + got + ".";
    }
    rows.push({ key: "location", label: "Where the work happens", level: prefs.location.level, status, detail,
      ask: "Is this role remote, hybrid, or on-site, and how many days a week are on-site?" });
  }

  // Schedule
  if (cpIsActive(prefs.schedule)) {
    const accepts = CP_SCHEDULE_ACCEPTS[prefs.schedule.value] || [];
    const got = f.schedule || null;
    let status = "unknown";
    let detail = "The posting does not say what hours this job keeps.";
    if (got) {
      const ok = accepts.indexOf(got) !== -1;
      status = ok ? "meets" : "conflict";
      detail = (ok ? "Fits " : "Conflicts with ") + levelWord(prefs.schedule.level) + ": the posting describes " + got.replace("_", " ") + " hours.";
    }
    rows.push({ key: "schedule", label: "Schedule", level: prefs.schedule.level, status, detail,
      ask: "What hours does this role keep, and are there evenings, weekends, or rotating shifts?" });
  }

  // Work to keep or move away from
  for (const item of CP_WORK_ITEMS) {
    const w = prefs.work[item.id];
    if (!w || (w.direction !== "keep" && w.direction !== "away") || (w.level !== "must" && w.level !== "preferred")) continue;
    const present = f.work ? f.work[item.id] : null;
    let status = "unknown";
    let detail = "The posting does not say whether this work is part of the job.";
    if (present === true || present === false) {
      const ok = w.direction === "keep" ? present : !present;
      status = ok ? "meets" : "conflict";
      const verb = w.direction === "keep" ? "keep doing" : "move away from";
      detail = (ok ? "Fits " : "Conflicts with ") + levelWord(w.level) + " to " + verb + " this work: the posting " +
        (present ? "describes it." : "does not describe it.");
    }
    rows.push({ key: "work-" + item.id, label: item.label + " (" + (w.direction === "keep" ? "keep" : "move away from") + ")",
      level: w.level, status, detail, ask: "Would this role mostly involve " + item.label.toLowerCase() + "?" });
  }

  const order = { conflict: 0, unknown: 1, meets: 2 };
  rows.sort((a, b) => order[a.status] - order[b.status]);
  const summary = {
    conflicts: rows.filter((r) => r.status === "conflict").length,
    unknown: rows.filter((r) => r.status === "unknown").length,
    meets: rows.filter((r) => r.status === "meets").length,
  };
  return { rows, summary };
}

// A negated mention ("no remote work", "not a remote role", "remote work is not available", "no weekend work") says what
// the posting does NOT offer, so it is removed before the term is read. "not only" is a positive idiom and is kept.
// A negated list ("no evenings or weekends", "no remote or hybrid") is removed as a whole: the tail after the first term counts too.
// The "term ... not" form allows only short linking words in between ("remote work is not available"). It never crosses a
// conjunction or another positive word, so "Remote and not on-site" keeps "Remote" and drops only "not on-site".
const CP_NEG_LOCATION = /\b(?:no|not|without|never|nor)\b(?!\s+only\b)(?:\s+[\w’'-]+){0,2}?\s+(?:remote|hybrid|on[- ]?site|in[- ]office)\b(?:(?:,?\s+(?:or|and|nor)|,)\s+(?:remote|hybrid|on[- ]?site|in[- ]office)\b)*|\b(?:remote|hybrid|on[- ]?site|in[- ]office)\b(?:(?:,?\s+(?:or|and|nor)|,)\s+(?:remote|hybrid|on[- ]?site|in[- ]office)\b)*(?:\s+(?:work|working|roles?|positions?|options?|shifts?|is|are|was|be|will)\b)*\s+(?:not|never|unavailable|isn[’']t|aren[’']t)\b/gi;
const CP_NEG_SCHEDULE = /\b(?:no|not|without|never|nor)\b(?!\s+only\b)(?:\s+[\w’'-]+){0,2}?\s+(?:weekends?|evenings?|rotating\s+shifts?|shift\s+work)\b(?:(?:,?\s+(?:or|and|nor)|,)\s+(?:weekends?|evenings?|rotating\s+shifts?|shift\s+work)\b)*|\b(?:weekends?|evenings?|rotating\s+shifts?|shift\s+work)\b(?:(?:,?\s+(?:or|and|nor)|,)\s+(?:weekends?|evenings?|rotating\s+shifts?|shift\s+work)\b)*(?:\s+(?:work|working|shifts?|hours?|is|are|was|be|will)\b)*,?\s+(?:not|never|unavailable|isn[’']t|aren[’']t)\b/gi;

// A location word counts only as a work arrangement: "Fully remote", "Remote role", "On-site in our office", or a word
// that ends a clause or leads a list ("Remote and not on-site"). "Remote monitoring" or "on-site equipment" names a task.
const CP_LOCATION_WORD = /\b(?:fully|entirely|primarily|mostly|is|are|be|100%)\s+(remote|hybrid|on[- ]?site|in[- ]office)\b|\b(remote|hybrid|on[- ]?site|in[- ]office)\b(?=\s+(?:role|roles|position|positions|job|jobs|work|working|option|options|arrangement|arrangements|team|teams|employees?|setting|settings|workplace|environment|basis|based|first|opportunity|opportunities|schedule|model|in|at|office|location|is|are|only|available|or|and|but|nor)\b|\s*[,.;:!?)]|\s*$|[- ]first\b)/gi;

// Hedged travel figures ("up to 25% travel", "may be optional") are not firm requirements.
const CP_HEDGE = /\b(?:up to|may|might|could|optional|not required|as needed|if needed|possible)\b/i;

// The sentence or clause that holds position i of text.
function cpSentenceAround(text, i) {
  const before = Math.max(text.lastIndexOf(".", i), text.lastIndexOf(";", i), text.lastIndexOf("\n", i));
  let end = text.length;
  for (const ch of [".", ";", "\n"]) {
    const j = text.indexOf(ch, i);
    if (j !== -1 && j < end) end = j;
  }
  return text.slice(before + 1, end);
}

// Conservative reading of posting text. Only explicit words count; anything ambiguous stays null (unknown).
function cpPostingFacts(text) {
  const t = String(text || "");
  const facts = { travel: null, travel_percent: null, overnight: null, location: null, schedule: null, work: {} };
  // Sales work counts only when the posting says so. "No quota" is an explicit no; quota or revenue targets are an
  // explicit yes. When the posting says both ("No quota, but responsible for revenue targets"), it is ambiguous: unknown.
  const quotaNo = /\b(?:no|without(?: a| any)?)\s+(?:(?:sales|revenue)\s+)?(?:quotas?|targets?)\b(?:\s*(?:,|or|and|nor)\s*(?:(?:sales|revenue)\s+)?(?:quotas?|targets?)\b)*/i;
  const quotaYes = /\bquotas?\b|\brevenue (?:ownership|targets?|responsibility)\b|\bsales targets?\b/i;
  const hasQuotaNo = quotaNo.test(t);
  const hasQuotaYes = quotaYes.test(t.replace(new RegExp(quotaNo.source, "gi"), " "));
  if (hasQuotaNo && hasQuotaYes) facts.work.selling = null;
  else if (hasQuotaNo) facts.work.selling = false;
  else if (hasQuotaYes) facts.work.selling = true;
  const locationText = t.replace(CP_NEG_LOCATION, " ");
  const kinds = new Set();
  for (const m of locationText.matchAll(CP_LOCATION_WORD)) {
    const word = (m[1] || m[2]).toLowerCase().replace(/[\s-]/g, "");
    kinds.add(word === "onsite" || word === "inoffice" ? "onsite" : word);
  }
  if (kinds.size === 1) facts.location = [...kinds][0];

  const pct = t.match(/(\d{1,3})\s?%\s+(?:of\s+(?:the\s+|your\s+)?(?:time\s+)?)?travel/i) ||
    t.match(/travel\b[^.\n]{0,30}?(\d{1,3})\s?%/i);
  if (pct) {
    const n = parseInt(pct[1], 10);
    // A figure above 100% is not a travel share, and a hedged figure is not a firm requirement.
    if (n <= 100 && !CP_HEDGE.test(cpSentenceAround(t, pct.index))) {
      facts.travel_percent = n;
      facts.travel = n === 0 ? "little" : n <= 20 ? "occasional" : n <= 50 ? "regular" : "frequent";
    }
  }
  // Negated overnight statements ("no overnight travel", "overnight travel is not required") are removed before a
  // positive mention is looked for, so "not required" is never read as a required trip. Both kinds together are mixed.
  const nightNone = /\bno overnights?\b|\bnot required to stay overnight\b/i;
  const nightNotRequired = /\bovernight (?:travel|trips?|stays?)\b[^.\n;]{0,25}?\bnot required\b/i;
  const nightRest = t.replace(new RegExp(nightNone.source, "gi"), " ").replace(new RegExp(nightNotRequired.source, "gi"), " ");
  const nightMention = /\bovernight (?:travel|trips?|stays?)\b/i.test(nightRest);
  const hasNightNone = nightNone.test(t);
  const hasNightNotRequired = nightNotRequired.test(t);
  if (nightMention && (hasNightNone || hasNightNotRequired)) facts.overnight = "mixed";
  else if (nightMention) facts.overnight = "mentioned";
  else if (hasNightNone) facts.overnight = "none";
  else if (hasNightNotRequired) facts.overnight = "not_required";

  const scheduleText = t.replace(CP_NEG_SCHEDULE, " ");
  if (/\bevenings?\b|\bweekends?\b|\bshift work\b|\brotating shifts?\b/i.test(scheduleText)) facts.schedule = "evenings_weekends";
  else if (/\bflexible (?:hours|schedule)\b/i.test(scheduleText)) facts.schedule = "flexible";
  else if (/\b(?:monday|mon)\s*(?:to|-|through|–)\s*friday\b/i.test(scheduleText)) facts.schedule = "weekdays";
  return facts;
}

// The comparison block in the job match (DOM, called only from the job match). Shows nothing unless the person chose
// at least one comparable preference. Kept apart from the skills evidence and from Job Fit.
function cpRenderJobComparison(postingText) {
  const block = document.getElementById("career-fit-block");
  if (!block || !window.careerPrefsApi) return;
  const list = document.getElementById("career-fit-list");
  const conflicts = document.getElementById("career-fit-conflicts");
  list.textContent = "";
  conflicts.hidden = true;
  block.hidden = true;
  if (!window.careerPrefsApi.hasChoices()) return;
  const result = cpEvaluate(window.careerPrefsApi.get(), cpPostingFacts(postingText));
  if (!result.rows.length) return;
  block.hidden = false;
  if (result.summary.conflicts) {
    conflicts.textContent = result.summary.conflicts + (result.summary.conflicts === 1 ? " item conflicts" : " items conflict") +
      " with your choices. Review " + (result.summary.conflicts === 1 ? "it" : "them") + " before you decide. This does not rule the job out.";
    conflicts.hidden = false;
  }
  const word = { conflict: "Conflicts", meets: "Fits", unknown: "Not stated" };
  for (const row of result.rows) {
    const li = document.createElement("li");
    li.className = "cp-fit-row cp-fit-" + row.status;
    const head = document.createElement("strong");
    head.textContent = word[row.status] + ": " + row.label + " (" + CP_LEVEL_LABELS[row.level].toLowerCase() + ")";
    li.appendChild(head);
    const detail = document.createElement("p");
    detail.textContent = row.detail;
    li.appendChild(detail);
    if (row.status === "unknown") {
      const ask = document.createElement("p");
      ask.className = "hint";
      ask.textContent = "Ask the employer: " + row.ask;
      li.appendChild(ask);
    }
    list.appendChild(li);
  }
}

// The card (DOM). Only runs in a browser where the card markup exists.
if (typeof document !== "undefined" && document.getElementById && document.getElementById("career-prefs-card")) {
  let cpPrefs = cpEmptyPrefs();
  let cpOwnerId = null;

  const cpEl = {
    card: document.getElementById("career-prefs-card"),
    heading: document.getElementById("career-prefs-heading"),
    summary: document.getElementById("career-prefs-summary"),
    form: document.getElementById("career-prefs-form"),
    editBtn: document.getElementById("career-prefs-edit-btn"),
    clearBtn: document.getElementById("career-prefs-clear-btn"),
    status: document.getElementById("career-prefs-status"),
  };

  function cpSetStatus(text) {
    cpEl.status.textContent = text;
    cpEl.status.hidden = !text;
  }

  function cpDescribeChoice(choice, options) {
    if (!cpIsActive(choice)) return null;
    const opt = options.find((o) => o.id === choice.value);
    return (opt ? opt.label : choice.value) + " (" + CP_LEVEL_LABELS[choice.level].toLowerCase() + ")";
  }

  function cpRenderSummary() {
    cpEl.summary.textContent = "";
    const lines = [];
    if (cpPrefs.priorities.length) {
      lines.push(["Make possible for me", cpPrefs.priorities.map((id) => CP_PRIORITIES.find((p) => p.id === id).label).join(", ")]);
    }
    for (const item of CP_WORK_ITEMS) {
      const w = cpPrefs.work[item.id];
      if (w && (w.direction === "keep" || w.direction === "away") && (w.level === "must" || w.level === "preferred")) {
        lines.push([item.label, (w.direction === "keep" ? "Keep" : "Move away from") + " (" + CP_LEVEL_LABELS[w.level].toLowerCase() + ")"]);
      }
    }
    const travel = cpDescribeChoice(cpPrefs.travel, CP_TRAVEL_OPTIONS);
    if (travel) lines.push(["Travel", travel]);
    const overnight = cpDescribeChoice(cpPrefs.overnight, CP_OVERNIGHT_OPTIONS);
    if (overnight) lines.push(["Overnight trips", overnight]);
    const loc = cpDescribeChoice(cpPrefs.location, CP_LOCATION_OPTIONS);
    if (loc) lines.push(["Remote, hybrid, or on-site", loc]);
    const sched = cpDescribeChoice(cpPrefs.schedule, CP_SCHEDULE_OPTIONS);
    if (sched) lines.push(["Schedule", sched]);

    if (!lines.length) {
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = "Nothing chosen yet. You can skip every question. Your job results don’t change either way.";
      cpEl.summary.appendChild(p);
      return;
    }
    const dl = document.createElement("dl");
    dl.className = "cp-summary-list";
    for (const [term, value] of lines) {
      const dt = document.createElement("dt");
      dt.textContent = term;
      const dd = document.createElement("dd");
      dd.textContent = value;
      dl.appendChild(dt);
      dl.appendChild(dd);
    }
    cpEl.summary.appendChild(dl);
  }

  function cpLevelSelect(id, current, disabled, rowName) {
    const sel = document.createElement("select");
    sel.id = id;
    sel.setAttribute("aria-label", rowName + ": how important");
    sel.disabled = disabled;
    for (const level of ["must", "preferred", "none"]) {
      const opt = document.createElement("option");
      opt.value = level;
      opt.textContent = CP_LEVEL_LABELS[level];
      if (current === level) opt.selected = true;
      sel.appendChild(opt);
    }
    return sel;
  }

  function cpAttributeRow(key, title, options, choice) {
    const wrap = document.createElement("div");
    wrap.className = "cpref-row";
    const label = document.createElement("label");
    label.className = "field";
    const span = document.createElement("span");
    span.textContent = title;
    const sel = document.createElement("select");
    sel.id = "cp-" + key + "-value";
    const none = document.createElement("option");
    none.value = "";
    none.textContent = "No preference";
    sel.appendChild(none);
    for (const o of options) {
      const opt = document.createElement("option");
      opt.value = o.id;
      opt.textContent = o.label;
      sel.appendChild(opt);
    }
    sel.value = choice.value || "";
    label.appendChild(span);
    label.appendChild(sel);
    const levelLabel = document.createElement("label");
    levelLabel.className = "field cpref-level";
    const levelSpan = document.createElement("span");
    levelSpan.textContent = "How important";
    levelLabel.appendChild(levelSpan);
    const levelSel = cpLevelSelect("cp-" + key + "-level", choice.level, !choice.value, title);
    levelLabel.appendChild(levelSel);
    sel.addEventListener("change", () => { levelSel.disabled = !sel.value; });
    wrap.appendChild(label);
    wrap.appendChild(levelLabel);
    return wrap;
  }

  function cpBuildForm() {
    cpEl.form.textContent = "";

    const priorityFs = document.createElement("fieldset");
    priorityFs.className = "cp-group";
    const pl = document.createElement("legend");
    pl.textContent = "What would you like your next job to make possible for you?";
    priorityFs.appendChild(pl);
    const pHint = document.createElement("p");
    pHint.className = "hint";
    pHint.textContent = "Optional. Choose any that apply, or skip this question.";
    priorityFs.appendChild(pHint);
    for (const p of CP_PRIORITIES) {
      const lab = document.createElement("label");
      lab.className = "cp-check";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.name = "cp-priority";
      cb.value = p.id;
      cb.checked = cpPrefs.priorities.indexOf(p.id) !== -1;
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(" " + p.label));
      priorityFs.appendChild(lab);
    }
    cpEl.form.appendChild(priorityFs);

    const workFs = document.createElement("fieldset");
    workFs.className = "cp-group";
    const wl = document.createElement("legend");
    wl.textContent = "Work to keep or move away from";
    workFs.appendChild(wl);
    for (const item of CP_WORK_ITEMS) {
      const w = cpPrefs.work[item.id] || { direction: "none", level: "none" };
      const row = document.createElement("div");
      row.className = "cpref-row";
      const lab = document.createElement("label");
      lab.className = "field";
      const s = document.createElement("span");
      s.textContent = item.label;
      const dir = document.createElement("select");
      dir.id = "cp-work-" + item.id + "-direction";
      dir.setAttribute("aria-label", item.label + ": keep, move away from, or no preference");
      for (const [v, t] of [["none", "No preference"], ["keep", "Keep doing this"], ["away", "Move away from this"]]) {
        const opt = document.createElement("option");
        opt.value = v;
        opt.textContent = t;
        if (w.direction === v) opt.selected = true;
        dir.appendChild(opt);
      }
      lab.appendChild(s);
      lab.appendChild(dir);
      const levelLab = document.createElement("label");
      levelLab.className = "field cpref-level";
      const ls = document.createElement("span");
      ls.textContent = "How important";
      levelLab.appendChild(ls);
      const levelSel = cpLevelSelect("cp-work-" + item.id + "-level", w.level, w.direction === "none", item.label);
      levelLab.appendChild(levelSel);
      dir.addEventListener("change", () => { levelSel.disabled = dir.value === "none"; });
      row.appendChild(lab);
      row.appendChild(levelLab);
      workFs.appendChild(row);
    }
    cpEl.form.appendChild(workFs);

    const otherFs = document.createElement("fieldset");
    otherFs.className = "cp-group";
    const ol = document.createElement("legend");
    ol.textContent = "Travel, location, and schedule";
    otherFs.appendChild(ol);
    otherFs.appendChild(cpAttributeRow("travel", "Travel frequency", CP_TRAVEL_OPTIONS, cpPrefs.travel));
    otherFs.appendChild(cpAttributeRow("overnight", "Overnight trips (separate from other travel)", CP_OVERNIGHT_OPTIONS, cpPrefs.overnight));
    otherFs.appendChild(cpAttributeRow("location", "Remote, hybrid, or on-site", CP_LOCATION_OPTIONS, cpPrefs.location));
    otherFs.appendChild(cpAttributeRow("schedule", "Schedule", CP_SCHEDULE_OPTIONS, cpPrefs.schedule));
    cpEl.form.appendChild(otherFs);

    const note = document.createElement("p");
    note.className = "hint";
    note.textContent = "These choices are temporary. They stay on this page only, and are cleared when you sign out, switch accounts, or leave this page.";
    cpEl.form.appendChild(note);

    const actions = document.createElement("div");
    actions.className = "cp-actions";
    const save = document.createElement("button");
    save.type = "submit";
    save.className = "btn-primary";
    save.textContent = "Save my choices";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "btn-secondary";
    cancel.id = "career-prefs-cancel-btn";
    cancel.textContent = "Cancel";
    actions.appendChild(save);
    actions.appendChild(cancel);
    cpEl.form.appendChild(actions);
  }

  function cpReadForm() {
    const next = cpEmptyPrefs();
    next.priorities = Array.from(cpEl.form.querySelectorAll('input[name="cp-priority"]:checked')).map((cb) => cb.value);
    for (const item of CP_WORK_ITEMS) {
      const dir = document.getElementById("cp-work-" + item.id + "-direction");
      const lvl = document.getElementById("cp-work-" + item.id + "-level");
      if (dir && dir.value !== "none") next.work[item.id] = { direction: dir.value, level: lvl.value };
    }
    for (const key of ["travel", "overnight", "location", "schedule"]) {
      const val = document.getElementById("cp-" + key + "-value");
      const lvl = document.getElementById("cp-" + key + "-level");
      if (val && val.value) next[key] = { value: val.value, level: lvl.value };
    }
    return next;
  }

  function cpSetEditing(open) {
    cpEl.form.hidden = !open;
    cpEl.summary.hidden = open;
    cpEl.editBtn.setAttribute("aria-expanded", open ? "true" : "false");
    cpEl.editBtn.textContent = open ? "Close" : "Edit";
    cpEl.clearBtn.hidden = open;
  }

  function cpOpenEditor() {
    cpBuildForm();
    cpSetStatus("");
    cpSetEditing(true);
    const first = cpEl.form.querySelector("select, input");
    if (first) first.focus();
  }

  function cpCloseEditor(focusTarget) {
    cpSetEditing(false);
    cpRenderSummary();
    if (focusTarget) focusTarget.focus();
  }

  // Clears every choice. Called on sign-out, account change, and history restore.
  function cpReset() {
    cpPrefs = cpEmptyPrefs();
    cpEl.form.textContent = "";
    cpSetEditing(false);
    cpRenderSummary();
    cpSetStatus("");
    if (typeof window !== "undefined" && window.dispatchEvent) window.dispatchEvent(new Event("career-prefs-changed"));
  }

  // Binds choices to one account. A different account in this tab starts from a blank slate.
  function cpSetOwner(userId) {
    const id = userId == null ? null : String(userId);
    if (cpOwnerId !== null && id !== cpOwnerId) cpReset();
    cpOwnerId = id;
  }

  cpEl.editBtn.addEventListener("click", () => {
    if (cpEl.form.hidden) cpOpenEditor();
    else cpCloseEditor(cpEl.editBtn);
  });

  cpEl.form.addEventListener("submit", (e) => {
    e.preventDefault();
    cpPrefs = cpReadForm();
    cpEl.form.textContent = "";
    cpCloseEditor(cpEl.heading);
    cpSetStatus(cpHasChoices(cpPrefs) ? "Saved for this visit only. Your job results now show a Career Preferences comparison." : "Nothing chosen. Your job results don’t change.");
    window.dispatchEvent(new Event("career-prefs-changed"));
  });

  cpEl.form.addEventListener("click", (e) => {
    if (e.target && e.target.id === "career-prefs-cancel-btn") {
      cpEl.form.textContent = "";
      cpCloseEditor(cpEl.editBtn);
    }
  });

  cpEl.clearBtn.addEventListener("click", () => {
    cpReset();
    cpSetStatus("Cleared. Nothing is saved.");
    cpEl.heading.focus();
  });

  // Restored from history: the page may still hold a previous visit's choices in memory.
  window.addEventListener("pageshow", (e) => { if (e.persisted) cpReset(); });

  cpRenderSummary();

  // Saving or clearing choices after a posting was checked refreshes that posting's separate comparison.
  // Only for a posting with a match report. The comparison never changes the skills match.
  window.addEventListener("career-prefs-changed", () => {
    if (typeof jobState !== "undefined" && jobState.matchReport && jobState.jobDescription && typeof cpRenderJobComparison === "function") {
      cpRenderJobComparison(jobState.jobDescription);
    }
  });

  // Exposed for the job comparison and the account loader.
  window.careerPrefsApi = {
    get: () => cpPrefs,
    hasChoices: () => cpHasChoices(cpPrefs),
    reset: cpReset,
    setOwner: cpSetOwner,
  };
}
