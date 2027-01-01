// Past job/skill scans and past resumes built through the Career Profile - a log, not an
// editable entity, so these cards are Delete-only (no renderDetailCard edit-in-place).
// Shown as visual card grids: each scan is a card with a fit-coloured top edge, each resume
// a small "document" card that says what it was tailored to. Relies on authedFetch()/
// formatErrorDetail()/escapeHtml() from login.js/resumeReview.js, both loaded before this file.

// Populated by loadScanHistory() - exposed as a shared global (same
// pattern as allExperiences/allSkills in login.js) so jobMatch.js can find
// the most recent job_comparison entry to restore "Current Job Target" on
// page load, without a second fetch.
let allScanHistory = [];
let allResumeVersions = [];
let scansLoaded = false;
let resumesLoaded = false;

// "all" | "job_comparison" | "skill_scan" | "skipped": remembered for this tab only.
let scanFilter = "all";

// The resume layouts the server knows (see TEMPLATES in backend/resume_builder.py).
const RESUME_LAYOUTS = [
  ["classic", "Classic: centered, shaded headings"],
  ["modern", "Modern: clean, left-aligned"],
  ["traditional", "Traditional: serif, conservative"],
];

// After a list is rebuilt (a card deleted, a filter chosen) the button that was pressed no longer exists, so keyboard focus would fall
// to the page body. Put it on the panel's heading instead (Phase 02 batch 2.6B).
function focusHistoryHeading(id) {
  const heading = document.getElementById(id);
  if (heading && typeof heading.focus === "function") heading.focus({ preventScroll: true });
}

// ---- pure helpers (unit-tested) -------------------------------------------------------

// How a scan should look: a tone (colour), the big badge text and a short type label.
// Job comparisons take their tone from the fit letter, else from the match level.
// A job the person chose to skip after seeing how it compared (kept, flagged inside the saved comparison, and can be brought back).
function isSkipped(entry) {
  return !!(entry && entry.scan_type === "job_comparison" && entry.result_data && entry.result_data.skipped);
}

function scanCardInfo(entry) {
  if (!entry || entry.scan_type !== "job_comparison") {
    return { kind: "skill_scan", tone: "skill", badge: "Skills", typeLabel: "Skill scan", title: "Skill Scan" };
  }
  const data = entry.result_data || {};
  const fit = data.job_fit;
  const level = String((data.match_report || {}).match_level || "").toLowerCase();
  let tone = "neutral";
  let badge = "";
  if (fit && fit.letter) {
    badge = "Fit " + fit.letter;
    tone = { a: "strong", b: "good", c: "fair", d: "low" }[String(fit.letter).toLowerCase()] || "neutral";
  } else if (level) {
    badge = level.charAt(0).toUpperCase() + level.slice(1);
    tone = { high: "strong", strong: "strong", good: "good", average: "fair", moderate: "fair", fair: "fair", low: "low", weak: "low" }[level] || "neutral";
  }
  return { kind: "job_comparison", tone, badge, typeLabel: isSkipped(entry) ? "Skipped job" : "Job comparison", title: entry.job_title || "Job Comparison" };
}

function filterScans(entries, filter) {
  const list = Array.isArray(entries) ? entries : [];
  if (filter === "skipped") return list.filter(isSkipped);
  const active = list.filter((e) => !isSkipped(e)); // skipped jobs live only under their own chip
  return filter === "job_comparison" || filter === "skill_scan" ? active.filter((e) => (e.scan_type === "job_comparison" ? "job_comparison" : "skill_scan") === filter) : active;
}

// A resume card's wording: tailored resumes name the job they were built for.
function resumeCardInfo(entry, scans) {
  const data = (entry && entry.resume_data) || {};
  const scan = entry && entry.scan_history_id ? (scans || []).find((s) => s.id === entry.scan_history_id) : null;
  const jobTitle = scan && scan.job_title ? scan.job_title : null;
  return {
    title: data.name || "Resume",
    role: jobTitle || "",
    headline: data.headline || "",
    kind: entry && entry.scan_history_id ? "tailored" : "general",
    subtitle: entry && entry.scan_history_id ? (jobTitle ? "Tailored to " + jobTitle : "Tailored to a job") : "General resume",
  };
}

// ---- scans ------------------------------------------------------------------------------

// The list comes in pages of SCAN_PAGE_SIZE, newest first. The server says how many scans there are in all (X-Total-Count),
// so the tile counts every scan and "Show older scans" appears only when there are more to fetch.
const SCAN_PAGE_SIZE = 50;
let scanHistoryTotal = 0;

// Job Scans lists job comparisons only. Skill scans from "Scan for missing skills" stay on the server, but are not listed or counted here.
async function fetchScanPage(offset) {
  const res = await authedFetch("/api/career/scan-history?scan_type=job_comparison&limit=" + SCAN_PAGE_SIZE + "&offset=" + offset);
  if (!res.ok) return { entries: [], total: null };
  const entries = await res.json();
  const total = Number(res.headers && res.headers.get ? res.headers.get("X-Total-Count") : NaN);
  return { entries: Array.isArray(entries) ? entries : [], total: Number.isFinite(total) ? total : null };
}

async function loadScanHistory() {
  const page = await fetchScanPage(0);
  allScanHistory = page.entries;
  scanHistoryTotal = page.total === null ? allScanHistory.length : page.total;
  scansLoaded = true;
  if (typeof updateDashboardSummary === "function") updateDashboardSummary();
  renderScanCards();
  if (resumesLoaded) renderResumeCards(); // resume cards name the job from the scan
}

async function loadOlderScans() {
  const page = await fetchScanPage(allScanHistory.length);
  allScanHistory = allScanHistory.concat(page.entries);
  if (page.total !== null) scanHistoryTotal = page.total;
  renderScanCards();
}

// A saved job comparison that kept its report (a skill scan never does).
function scanHasReport(entry) {
  return !!(entry && entry.scan_type === "job_comparison" && entry.result_data && entry.result_data.match_report);
}

// Downloads a saved comparison as Word: the same sections as the Right Fit recap, named like First_Last_Right_Fit_Recap.docx.
// A failure is written on the card itself (no pop-up), next to the button that was pressed.
async function downloadSavedScanReport(entry, button) {
  const card = button && typeof button.closest === "function" ? button.closest(".vcard") : null;
  const showError = (text) => {
    if (!card) return;
    let line = card.querySelector(".scan-download-error");
    if (!line) {
      line = document.createElement("p");
      line.className = "error scan-download-error";
      line.setAttribute("role", "alert");
      card.appendChild(line);
    }
    line.textContent = text;
  };
  try {
    const res = await authedFetch("/api/career/scan-history/" + entry.id + "/report");
    if (!res.ok) {
      showError("Couldn’t prepare that report. Please try again.");
      return;
    }
    const name = (profileBasics && profileBasics.display_name) || "Candidate";
    saveResumeBlob(await res.blob(), [resumeFileNamePart(name), "Right_Fit_Recap"].filter(Boolean).join("_") + ".docx");
  } catch (err) {
    showError("Couldn’t prepare that report. Please try again.");
  }
}

// Opens a saved job comparison in the Discover Your Fit card, with its full report and the buttons to continue from it.
function openSavedScanReport(entry) {
  openJobTarget(entry);
  const card = document.getElementById("job-card");
  if (card) {
    card.hidden = false;
    // (#659) A saved comparison opened from history hides the dashboard Continue button, like every other way the card opens.
    if (typeof syncDashboardContinue === "function") syncDashboardContinue(null);
    card.scrollIntoView({ block: "start" });
  }
  const heading = document.getElementById("job-card-heading");
  if (heading && typeof heading.focus === "function") heading.focus({ preventScroll: true });
}

function renderScanFilter() {
  const bar = document.getElementById("scan-filter");
  if (!bar) return;
  const jobs = filterScans(allScanHistory, "job_comparison").length;
  const skills = filterScans(allScanHistory, "skill_scan").length;
  const skipped = filterScans(allScanHistory, "skipped").length;
  bar.hidden = [jobs, skills, skipped].filter((n) => n > 0).length < 2; // nothing to filter between
  bar.textContent = "";
  const options = [["all", "All", filterScans(allScanHistory, "all").length], ["job_comparison", "Job comparisons", jobs], ["skill_scan", "Skill scans", skills], ["skipped", "Skipped jobs", skipped]];
  for (const [value, label, count] of options) {
    if (value !== "all" && count === 0) continue;
    const chip = visualButton(label + " " + count, "vis-chip btn-secondary", () => {
      scanFilter = value;
      renderScanCards();
      const again = bar.querySelector('[data-filter="' + value + '"]'); // the chips were rebuilt: keep focus on the one just chosen
      if (again) again.focus({ preventScroll: true });
    });
    chip.dataset.filter = value;
    chip.setAttribute("aria-pressed", String(scanFilter === value));
    bar.appendChild(chip);
  }
}

// "Did you apply?" on a job comparison that is not in the tracker yet. Pressing it opens a short form: job title, company and date applied,
// filled from the scan so only a correction is usually needed. Saving adds the job to the application tracker, linked to this comparison
// and to the resume built from it. The button closes the form again.
let applyScanOpen = null;

function canOfferApply(entry) {
  return !!entry && entry.scan_type === "job_comparison" && !isSkipped(entry) && !applicationForScan(allApplications, entry.id);
}

// The application a job comparison was added to, if any.
function trackedApplicationFor(entry) {
  return entry && entry.scan_type === "job_comparison" ? applicationForScan(allApplications, entry.id) : null;
}

// A job already in the tracker shows this greyed-out button where Did you apply? would be, so every job card has the same buttons.
function inTrackerButton() {
  const button = visualButton("In your tracker", "btn-secondary", () => {});
  button.disabled = true;
  return button;
}

// The part under a scan card: the next interview for a job already in the tracker, or the apply form while it is open.
function buildScanExtras(entry) {
  const tracked = trackedApplicationFor(entry);
  if (tracked) {
    const next = nextInterview(tracked.interviews);
    if (!next) return [];
    const line = document.createElement("p");
    line.className = "hint scan-tracked";
    line.textContent = "Next interview: " + formatInterviewWhen(next.scheduled_on, next.scheduled_time);
    return [line];
  }
  return canOfferApply(entry) && applyScanOpen === entry.id ? [buildApplyForm(entry)] : [];
}

// The newest saved resume built from this scan, or null. Throws when the server cannot answer, so the form can say so.
async function resumeForScan(scanHistoryId) {
  const res = await authedFetch("/api/career/resume-versions?limit=1&scan_history_id=" + scanHistoryId);
  if (!res.ok) throw new Error("Couldn’t save that right now. Please try again.");
  const entries = await res.json();
  return Array.isArray(entries) && entries.length > 0 ? entries[0] : null;
}

function buildApplyForm(entry) {
  const label = entry.job_title || "";
  const at = label.lastIndexOf(" at ");
  const form = document.createElement("form");
  form.className = "application-interview-form scan-apply-form";
  const titleField = interviewField("Job title", "text", "apply-title", at > 0 ? label.slice(0, at) : label);
  const companyField = interviewField("Company", "text", "apply-company", at > 0 ? label.slice(at + 4) : "");
  const dateField = interviewField("Date applied", "date", "apply-date", todayIso());
  titleField.querySelector("input").required = true;
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "btn-secondary";
  submit.textContent = "Add to my tracker";
  const error = interviewFormError();
  form.append(titleField, companyField, dateField, submit, error);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    error.hidden = true;
    const title = titleField.querySelector("input").value.trim();
    if (!title) {
      error.textContent = "Please enter the job title.";
      error.hidden = false;
      return;
    }
    submit.disabled = true;
    try {
      // The resume built from this comparison, when there is one, is linked to the application too. Asked of the server:
      // the saved-resume list is paged, so this resume may not be on the page that is showing.
      const resume = await resumeForScan(entry.id);
      await addApplication({
        job_title: title,
        company: companyField.querySelector("input").value.trim() || null,
        applied_on: dateField.querySelector("input").value || null,
        scan_history_id: entry.id,
        resume_version_id: resume ? resume.id : null,
      });
      applyScanOpen = null;
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      submit.disabled = false;
    }
  });
  return form;
}

function renderScanCards() {
  const container = document.getElementById("scan-history-list");
  if (!container) return;
  container.textContent = "";
  if (scanFilter !== "all" && filterScans(allScanHistory, scanFilter).length === 0) scanFilter = "all";
  // only skipped jobs exist: show them rather than an empty list
  if (scanFilter === "all" && filterScans(allScanHistory, "all").length === 0 && filterScans(allScanHistory, "skipped").length > 0) scanFilter = "skipped";
  renderScanFilter();

  if (allScanHistory.length === 0) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "No job scans yet.";
    container.appendChild(p);
    return;
  }

  const grid = document.createElement("div");
  grid.className = "vis-grid";
  for (const entry of filterScans(allScanHistory, scanFilter)) {
    const skipped = isSkipped(entry);
    const info = scanCardInfo(entry);
    const fit = (entry.result_data || {}).job_fit;
    grid.appendChild(buildVisualCard({
      kind: info.kind,
      tone: info.tone,
      typeLabel: info.typeLabel,
      badge: info.badge,
      badgeTitle: fit && fit.title ? fit.title + (fit.band ? " (" + fit.band + ")" : "") : "",
      title: info.title,
      summary: entry.summary_text || "",
      footerText: shortDate(entry.created_at),
      extra: buildScanExtras(entry),
      actions: [].concat(
        // Only a saved comparison has a report to open or download; a skill scan has none.
        scanHasReport(entry)
          ? [visualButton("Open report", "btn-secondary", () => openSavedScanReport(entry)), visualButton("Download report", "btn-secondary", (event) => downloadSavedScanReport(entry, event.currentTarget))]
          : [],
        skipped ? [visualButton("Bring back", "btn-secondary", async () => {
          await authedFetch("/api/career/scan-history/" + entry.id + "/unskip", { method: "POST" });
          await loadScanHistory();
          if (typeof restoreCurrentJobTarget === "function") restoreCurrentJobTarget();
          focusHistoryHeading("panel-history-heading");
        })] : [],
        trackedApplicationFor(entry) ? [inTrackerButton()] : [],
        canOfferApply(entry) ? [visualButton(applyScanOpen === entry.id ? "Close" : "Did you apply?", "btn-secondary", () => {
          applyScanOpen = applyScanOpen === entry.id ? null : entry.id;
          renderScanCards();
        })] : [],
        [visualButton("Delete", "entry-remove-btn", async () => {
          await authedFetch("/api/career/scan-history/" + entry.id, { method: "DELETE" });
          await loadScanHistory();
          focusHistoryHeading("panel-history-heading");
        })]
      ),
    }));
  }
  container.appendChild(grid);
  if (allScanHistory.length < scanHistoryTotal) {
    const older = document.createElement("button");
    older.type = "button";
    older.className = "btn-secondary scan-load-more";
    older.textContent = "Show older scans (" + (scanHistoryTotal - allScanHistory.length) + " more)";
    older.addEventListener("click", async () => {
      older.disabled = true;
      await loadOlderScans();
    });
    container.appendChild(older);
  }
}

// ---- resumes ----------------------------------------------------------------------------

// The saved resumes come in pages of RESUME_PAGE_SIZE, newest first. The server says how many there are in all (X-Total-Count),
// so the tile counts every resume and the pager can reach every page.
const RESUME_PAGE_SIZE = 20;
let resumeVersionTotal = 0;
let resumeOffset = 0;
// The offset whose request failed most recently, or null. A failed request is not an empty page: the rows, count and pager on
// screen stay as they were, and the list offers "Try again" for the page that failed (#335 review).
let resumeLoadFailedOffset = null;

// { ok: true, entries, total } for a successful response (even an empty page); { ok: false } for any failure: an HTTP error,
// a network error, or a body that is not a list.
async function fetchResumePage(offset) {
  let res;
  try {
    res = await authedFetch("/api/career/resume-versions?limit=" + RESUME_PAGE_SIZE + "&offset=" + offset);
  } catch (err) {
    return { ok: false };
  }
  if (!res || !res.ok) return { ok: false };
  let entries;
  try {
    entries = await res.json();
  } catch (err) {
    return { ok: false };
  }
  if (!Array.isArray(entries)) return { ok: false };
  const total = Number(res.headers && res.headers.get ? res.headers.get("X-Total-Count") : NaN);
  return { ok: true, entries, total: Number.isFinite(total) ? total : null };
}

async function loadResumeVersions(offset = 0) {
  let page = await fetchResumePage(offset);
  if (!page.ok) {
    // keep the rows, count and pager already on screen; the error and "Try again" are drawn above them
    resumeLoadFailedOffset = offset;
    renderResumeCards();
    return;
  }
  // the last row of a page was removed (or the page no longer exists): step back until a page has rows
  while (page.entries.length === 0 && offset > 0) {
    offset = Math.max(0, offset - RESUME_PAGE_SIZE);
    page = await fetchResumePage(offset);
    if (!page.ok) {
      resumeLoadFailedOffset = offset;
      renderResumeCards();
      return;
    }
  }
  resumeLoadFailedOffset = null;
  resumeOffset = offset;
  allResumeVersions = page.entries;
  resumeVersionTotal = page.total === null ? allResumeVersions.length : page.total;
  resumesLoaded = true;
  if (typeof updateDashboardSummary === "function") updateDashboardSummary();
  renderResumeCards();
}

// Moves the list to another page, then puts focus on the panel heading: the pager button that was pressed may now be disabled.
async function goToResumePage(offset) {
  await loadResumeVersions(offset);
  focusHistoryHeading("panel-resumes-heading");
}

// Tries the page that failed again, then puts focus on the panel heading (the Try again button may be gone).
async function retryResumeLoad() {
  const offset = resumeLoadFailedOffset === null ? resumeOffset : resumeLoadFailedOffset;
  await loadResumeVersions(offset);
  focusHistoryHeading("panel-resumes-heading");
}

// Previous and Next, with the position in words, so the page is readable with a screen reader and usable by keyboard.
function resumePager() {
  const pageNumber = Math.floor(resumeOffset / RESUME_PAGE_SIZE);
  const pageCount = Math.max(1, Math.ceil(resumeVersionTotal / RESUME_PAGE_SIZE));
  const first = resumeOffset + 1;
  const last = resumeOffset + allResumeVersions.length;
  const nav = document.createElement("nav");
  nav.className = "resume-pager";
  nav.setAttribute("aria-label", "Saved resume pages");
  const status = document.createElement("p");
  status.className = "hint resume-pager-status";
  status.setAttribute("aria-live", "polite");
  status.textContent = "Showing " + first + " to " + last + " of " + resumeVersionTotal + " resumes. Page " + (pageNumber + 1) + " of " + pageCount + ".";
  const previous = visualButton("Previous page", "btn-secondary", () => goToResumePage(Math.max(0, resumeOffset - RESUME_PAGE_SIZE)));
  previous.disabled = pageNumber === 0;
  const next = visualButton("Next page", "btn-secondary", () => goToResumePage(resumeOffset + RESUME_PAGE_SIZE));
  next.disabled = pageNumber >= pageCount - 1;
  nav.append(previous, status, next);
  return nav;
}

// (#618) Moves on when the page locks. A history download started before a lock makes no handoff, shows no message, and writes no confirmation.
let resumeDownloadGen = 0;
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("ct:page-locked", () => { resumeDownloadGen += 1; });
}

async function downloadResumeVersion(entry, name, template, role) {
  const messageEl = document.getElementById("resume-download-status");
  clearResumeDownloadMessage(messageEl);
  // (#617) The confirmation is bound to the account that asked for this file, as the job page's download is (#614).
  const owner = currentPageAccount();
  // (#618) No request is sent without a verified account. The message is the one the job page uses for a download.
  if (owner === null) {
    showResumeDownloadMessage(messageEl, JOB_DOWNLOAD_SIGN_IN_MESSAGE);
    return;
  }
  // (#618) The download keeps the account, the lock generation, and the exact version it was asked for. Each await is checked against them.
  const gen = resumeDownloadGen;
  const requestedId = entry.id;
  const stillCurrent = () => gen === resumeDownloadGen && owner === currentPageAccount();
  try {
    const dlRes = await authedFetch("/api/career/resume-versions/" + requestedId + "/download?template=" + encodeURIComponent(template || "classic"));
    if (!stillCurrent()) return; // (#618) the account or the lock changed while the file was being prepared: no handoff and no message
    if (!dlRes.ok) {
      const err = await dlRes.json().catch(() => ({}));
      if (!stillCurrent()) return; // (#618) an old error is not shown on another account's page or after a lock
      throw new Error(formatErrorDetail(err.detail, `Request failed (${dlRes.status})`));
    }
    const blob = await dlRes.blob();
    if (!stillCurrent()) return; // (#618) no handoff of the file after the account or the lock changed
    saveResumeBlob(blob, resumeFileName(name, role));
    markResumeDownloaded(requestedId, owner, null, stillCurrent); // (#617) null: the history page shows no job result, so no job generation applies
  } catch (err) {
    if (!stillCurrent()) return; // (#618) a late failure for another account, or from before a lock, is not shown
    showResumeDownloadMessage(messageEl, resumeDownloadErrorText(err));
  }
}

// A refused resume delete is written on that resume's card (no pop-up), and the card stays on screen.
function showResumeCardError(card, text) {
  if (!card) return;
  let line = card.querySelector(".resume-delete-error");
  if (!line) {
    line = document.createElement("p");
    line.className = "error resume-delete-error";
    line.setAttribute("role", "alert");
    card.appendChild(line);
  }
  line.textContent = text;
}

// ---- card identity across rebuilds (#554) ----
// A card is the logical resume, keyed by its id, not the DOM elements it was drawn with. Every rebuild draws each card afresh, so a reply or a
// choice that names a card must find that card's controls as they are now, and must never act on a control that has been removed.

// The layout a card's menu holds when the person has changed it and not yet saved it as the default. A rebuild of the cards keeps it (#552).
// `rev` orders the person's choices, so a reply can tell that a newer choice on the same card has overtaken it (#554).
const resumeCardLayoutChoices = new Map();
let resumeChoiceSeq = 0;
// The Make default save in flight for each card, keyed by resume id. It keeps that card's button off until the reply, through every rebuild (#554).
const resumeCardSaves = new Map();
// (#658 item 2) One explicit Save at a time per resume. Only that Save marks a resume as saved.
const resumeVersionSaves = new Set();
// (#660) The outcome of the last explicit Save that did not save, per resume id. A card drawn again shows it until the next attempt.
const resumeVersionSaveNotes = new Map();
// The live layout menu and Make default button of each card on the page, refilled by every rebuild. A reply works through these, not through the controls it was tapped on (#554).
const resumeCardControls = new Map();

// Every control a resume card holds that can take keyboard focus. A rebuild removes the focused one, so it is put back afterwards (#554, #556).
const RESUME_CARD_PARTS = ["layout", "makeDefault", "download", "remove", "save"];

// The card control that has keyboard focus, as { id, part }, or null. Any control of a card counts, not only its menu and Make default (#556).
function focusedCardControl() {
  const active = document.activeElement;
  if (!active) return null;
  for (const [id, live] of resumeCardControls) {
    for (const part of RESUME_CARD_PARTS) {
      if (live[part] === active) return { id, part };
    }
  }
  return null;
}

// True when keyboard focus has fallen to the page body, or to a control that is gone or switched off, so nobody is on it (#554).
function focusIsLost() {
  const active = document.activeElement;
  return !active || active === document.body || active.isConnected === false || active.disabled === true;
}

// (#660) The explicit Save of one resume, keyed by its id. A card drawn again while the request runs shows it as saving (resumeSaveView),
// and the reply is written to the card that is on the page when it arrives, not to the card the button was pressed on.
function currentResumeVersion(entry) {
  return allResumeVersions.find((v) => v.id === entry.id) || entry;
}

// What one card's explicit Save shows, read from the page's own record, so a card drawn again shows what the last reply left.
function resumeSaveView(entry) {
  if (resumeVersionSaves.has(entry.id)) return { label: "Save this resume", status: "Saving…", off: true };
  if (currentResumeVersion(entry).saved_at) return { label: "Saved", status: "Saved.", off: true };
  return { label: "Save this resume", status: resumeVersionSaveNotes.get(entry.id) || "Draft. Not saved yet.", off: false };
}

function applyResumeSaveView(entry, live) {
  const view = resumeSaveView(entry);
  live.save.textContent = view.label;
  live.saveStatus.textContent = view.status;
  if (view.off) live.save.setAttribute("aria-disabled", "true");
  else live.save.removeAttribute("aria-disabled");
}

function paintResumeSave(entry) {
  const live = resumeCardControls.get(entry.id);
  if (live) applyResumeSaveView(entry, live);
}

// (#662 item 5) The outcome of an explicit Save is uncertain: the reply was lost or unreadable, or the server failed, and it may have saved the resume.
// Only a definite refusal, or a confirmed time, says what happened. This is never shown as "Nothing changed" when the outcome is uncertain.
const RESUME_SAVE_UNCONFIRMED_MESSAGE = "We couldn’t confirm whether your resume was saved. Check your saved resumes before trying again.";

async function saveResumeVersion(entry) {
  if (resumeVersionSaves.has(entry.id) || currentResumeVersion(entry).saved_at) return;
  resumeVersionSaves.add(entry.id);
  resumeVersionSaveNotes.delete(entry.id);
  paintResumeSave(entry);
  let savedAt = null;
  let message = null;
  try {
    const res = await authedFetch("/api/career/resume-versions/" + entry.id + "/save", { method: "POST" });
    if (res.ok) {
      // A success with no readable time is not a confirmed save: it is shown as uncertain and never retried automatically.
      const body = await res.json().catch(() => null);
      if (body && typeof body.saved_at === "string" && body.saved_at) savedAt = body.saved_at;
      else message = RESUME_SAVE_UNCONFIRMED_MESSAGE;
    } else if (res.status >= 500) {
      // The server failed, and it may have stored the resume before it failed.
      message = RESUME_SAVE_UNCONFIRMED_MESSAGE;
    } else {
      // A definite refusal from the server: nothing was saved.
      const body = await res.json().catch(() => ({}));
      message = formatErrorDetail(body.detail, "We couldn’t save this resume. Nothing changed. Try again.");
    }
  } catch (err) {
    // No reply: the request may have reached the server and been saved. The outcome is not known.
    message = RESUME_SAVE_UNCONFIRMED_MESSAGE;
  }
  resumeVersionSaves.delete(entry.id);
  if (savedAt) {
    currentResumeVersion(entry).saved_at = savedAt;
    resumeVersionSaveNotes.delete(entry.id);
  } else {
    resumeVersionSaveNotes.set(entry.id, message);
  }
  // A locked page shows, focuses and reports nothing from this reply (#552). The record above is kept either way.
  if (typeof layoutPageLocked === "function" && layoutPageLocked()) return;
  paintResumeSave(entry);
  if (!focusIsLost()) return;
  const live = resumeCardControls.get(entry.id);
  if (live) live.save.focus({ preventScroll: true }); // the card was drawn again while the request ran: focus goes to its Save button
  else focusHistoryHeading("panel-resumes-heading"); // the card has gone (paged away or removed)
}

function renderResumeCards() {
  const container = document.getElementById("resume-version-list");
  if (!container) return;
  const focused = focusedCardControl();
  resumeCardControls.clear();
  container.textContent = "";

  const failed = resumeLoadFailedOffset !== null;
  if (failed) {
    const alert = document.createElement("div");
    alert.className = "resume-load-error";
    alert.setAttribute("role", "alert");
    const message = document.createElement("p");
    message.className = "hint";
    message.textContent = "We couldn’t load this page of resumes. Your list is unchanged. Please try again.";
    alert.append(message, visualButton("Try again", "btn-secondary", retryResumeLoad));
    container.appendChild(alert);
  }

  if (allResumeVersions.length === 0) {
    // while a load has failed, the list is not known to be empty, so do not say so
    if (!failed) {
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = "No resumes built yet.";
      container.appendChild(p);
    }
    return;
  }

  const grid = document.createElement("div");
  grid.className = "vis-grid";
  for (const entry of allResumeVersions) {
    const info = resumeCardInfo(entry, allScanHistory);
    const layout = document.createElement("select");
    layout.className = "vcard-select";
    layout.name = "resume-layout";
    layout.setAttribute("aria-label", "Layout for " + info.title);
    for (const [value, label] of RESUME_LAYOUTS) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = label;
      layout.appendChild(opt);
    }
    if (typeof preferredResumeLayout !== "undefined") layout.value = preferredResumeLayout;
    const kept = resumeCardLayoutChoices.get(entry.id);
    if (kept) layout.value = kept.layout; // a choice not yet saved survives a rebuild (#552)
    const makeDefault = visualButton("Make default", "btn-secondary vcard-btn", async () => {
      // One save per card at a time. A repeated tap, or a tap on a card drawn again while its save runs, sends nothing (#554).
      if (resumeCardSaves.has(entry.id) || makeDefault.disabled) return;
      const chosen = layout.value;
      const current = resumeCardLayoutChoices.get(entry.id);
      const token = { rev: current ? current.rev : 0, layout: normalizeResumeLayout(chosen) }; // which choice on this card this save is for, and the layout it asks for
      resumeCardSaves.set(entry.id, token);
      syncDefault();
      let result;
      try {
        result = typeof savePreferredLayout === "function" ? await savePreferredLayout(chosen) : { ok: false, message: "Couldn’t save that right now." };
      } catch (err) {
        result = { ok: false, message: (err && err.message) || "Couldn’t save that right now." };
      }
      if (resumeCardSaves.get(entry.id) === token) resumeCardSaves.delete(entry.id);
      // A locked page shows, focuses and reports nothing from this reply, and its button stays off (#552).
      if (result.stale) return;
      // A reply that a newer default overtook confirms nothing about the layout this card asked for: it is not reported as saved,
      // and the card keeps its choice on the menu, so the menu and the default never disagree silently (#556).
      const unconfirmed = result.ok && result.layout !== token.layout;
      // A newer choice on this card, made since the tap, is neither replaced nor erased by this reply (#554).
      const latest = resumeCardLayoutChoices.get(entry.id);
      const superseded = (latest ? latest.rev : 0) !== token.rev;
      const overtaken = superseded && latest && latest.layout !== result.layout;
      if (result.ok && !overtaken && !unconfirmed) resumeCardLayoutChoices.delete(entry.id); // saved as the default: the card follows the default again
      // the card's live controls: this card may have been drawn again while the save ran (#554)
      const live = resumeCardControls.get(entry.id);
      if (live) live.sync();
      const status = document.getElementById("resume-layout-status");
      if (status) {
        status.textContent = !result.ok ? result.message : unconfirmed ? layoutUnconfirmedMessage() : layoutSavedMessage(result.layout);
        status.hidden = false;
      }
      // Focus moves only when it would otherwise be lost, and never for a reply that a newer choice on this card has overtaken (#554).
      if (superseded || !focusIsLost()) return;
      if (result.ok && !unconfirmed) {
        focusHistoryHeading("panel-resumes-heading"); // saving rebuilds every resume card, so this button and menu no longer exist
      } else if (live) {
        // a failed or unconfirmed save stays on this card: its Make default button if that can take focus again, else its menu (#556)
        const target = unconfirmed && !live.makeDefault.disabled ? live.makeDefault : live.layout;
        target.focus({ preventScroll: true });
      } else {
        focusHistoryHeading("panel-resumes-heading"); // the card has gone (paged away or removed), so the panel heading takes focus (#556)
      }
    });
    // the button says so when the menu already shows the saved default; while this card's save runs it reads Saving... and stays off (#554)
    const syncDefault = () => {
      if (resumeCardSaves.has(entry.id)) {
        makeDefault.textContent = "Saving...";
        makeDefault.disabled = true;
        return;
      }
      const isDefault = typeof preferredResumeLayout !== "undefined" && layout.value === preferredResumeLayout;
      makeDefault.textContent = isDefault ? "✓ Your default" : "Make default";
      makeDefault.disabled = isDefault;
    };
    layout.addEventListener("change", () => {
      resumeCardLayoutChoices.set(entry.id, { layout: layout.value, rev: ++resumeChoiceSeq });
      syncDefault();
    });
    // Download again and Delete are held here too, so keyboard focus on either one survives a rebuild (#556).
    const download = visualButton("Download again", "btn-secondary vcard-btn", () => downloadResumeVersion(entry, (entry.resume_data || {}).name, layout.value, info.role));
    const remove = visualButton("Delete", "entry-remove-btn", async (event) => {
      const card = event.currentTarget.closest(".vcard");
      const refuse = (text) => showResumeCardError(card, text);
      try {
        const res = await authedFetch("/api/career/resume-versions/" + entry.id, { method: "DELETE" });
        if (!res.ok) {
          // the server refused (for example an approved or recorded resume): keep the card and say why, on the card itself
          const body = await res.json().catch(() => ({}));
          refuse(formatErrorDetail(body.detail, "Couldn’t delete that resume. Please try again."));
          return;
        }
      } catch (err) {
        refuse("Couldn’t delete that resume. Please try again.");
        return;
      }
      await loadResumeVersions(resumeOffset); // stay on this page; loadResumeVersions steps back if it is now empty
      focusHistoryHeading("panel-resumes-heading");
    });
    // (#658 item 2, #660) The explicit Save. Only this button marks a resume as saved: a build, a download or an application never does.
    // The text says "Saved." only after the server answers 200 with a saved time. While the request runs the button is aria-disabled, not
    // disabled, so keyboard focus stays on it. What the card shows is read from the page's record (resumeSaveView), so a card drawn again
    // while a Save runs shows it as saving, and the reply lands on the card that is on the page when it arrives.
    const saveStatus = document.createElement("p");
    saveStatus.className = "hint";
    saveStatus.setAttribute("role", "status");
    const saveButton = visualButton("Save this resume", "btn-secondary vcard-btn", () => saveResumeVersion(entry));
    resumeCardControls.set(entry.id, { layout, makeDefault, download, remove, save: saveButton, saveStatus, sync: syncDefault });
    applyResumeSaveView(entry, resumeCardControls.get(entry.id));
    syncDefault();
    grid.appendChild(buildVisualCard({
      kind: "resume",
      tone: info.kind === "tailored" ? "fair" : "good",
      typeLabel: info.kind === "tailored" ? "Tailored resume" : "General resume",
      title: info.title + (info.headline ? " — " + info.headline : ""),
      lines: [info.subtitle],
      extra: [layout, saveStatus],
      footerText: "Built " + shortDate(entry.created_at),
      actions: [download, saveButton, makeDefault, remove],
    }));
  }
  container.appendChild(grid);
  if (resumeVersionTotal > RESUME_PAGE_SIZE) container.appendChild(resumePager());
  // keyboard focus goes back to the same card's control, if that control is drawn again and can take focus (#554, #556). A locked page takes no focus.
  const locked = typeof layoutPageLocked === "function" && layoutPageLocked();
  const again = focused && !locked ? resumeCardControls.get(focused.id) : null;
  if (again && again[focused.part] && !again[focused.part].disabled) again[focused.part].focus({ preventScroll: true });
}
