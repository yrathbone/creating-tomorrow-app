// "Your next step": one card at the top of the dashboard that names the single most useful thing to do
// right now, instead of every tile competing for attention. Read-only: it calls no API. It looks at data the
// dashboard has already loaded (roles, skills, scans, resumes, applications) and walks a short ladder; the
// first rung that applies wins. Clicking the button just triggers the control that already does the job
// (the same button or tile the person could have clicked themselves), so no new flow exists here.
// Refreshes whenever the tiles refresh (updateDashboardSummary, from login.js) and stays hidden until
// showProfileStep() has finished loading everything, so it never gives advice from half-loaded data.

const STALE_APPLICATION_DAYS = 14;

// The saved job comparison the Discover Your Fit card can reopen (the same rule as restoreCurrentJobTarget in jobMatch.js), or null.
function savedComparison(f) {
  const latest = (f.scans || []).find((s) => s.scan_type === "job_comparison" && !(s.result_data && s.result_data.skipped));
  return latest && latest.result_data && latest.result_data.match_report ? latest : null;
}

// A second button for the two application steps: reopen the saved comparison (it presses the card's own Continue comparison button).
function continueButton(f) {
  const latest = savedComparison(f);
  return latest ? { button: "Continue comparison", targets: ["#job-resume-last-btn"], jobTitle: latest.job_title || "" } : null;
}

// Pure: facts -> { key, title, text, button, targets | href, secondary? } or null (say nothing rather than guess).
//   f.roles / f.education / f.skills   counts
//   f.hasHeader                        a saved name or contact line
//   f.scans                            allScanHistory entries ({ id, scan_type, job_title })
//   f.resumes                          allResumeVersions entries ({ scan_history_id, downloaded_at })
//   f.applications                     allApplications entries ({ status, applied_on }) or null if unavailable
//   f.today                            Date.now() (injectable for tests)
function pickNextStep(f) {
  if (!f || !f.ready) return null;
  const tile = (key) => ['.stat-card[data-panel="' + key + '"]'];

  if (!f.roles) {
    return { key: "add-role", title: "Add your most recent role",
      text: "Upload your resume, or add a role by hand.",
      button: "Manage Your Experience", targets: ["#upload-resume-btn"] };
  }
  if (!f.skills) {
    return { key: "add-skills", title: "Add your skills",
      text: "Add the keywords employers look for, or run a skill scan.",
      button: "Add my skills", targets: tile("skills") };
  }
  if (!f.hasHeader) {
    return { key: "add-header", title: "Add your name and contact line",
      text: "Saved once, filled in on every resume.",
      button: "Add them now", targets: ["#edit-profile-btn"] };
  }
  if (!f.education) {
    return { key: "add-education", title: "Add your education",
      text: "Schools, degrees and training, even if unfinished.",
      button: "Add my education", targets: tile("education") };
  }

  const resumes = f.resumes || [];
  const scans = (f.scans || []).filter((s) => s.scan_type === "job_comparison" && !(s.result_data && s.result_data.skipped));
  const tailored = resumes.filter((r) => r.scan_history_id);
  if (!resumes.length) {
    return { key: "first-resume", title: "Build your first resume",
      text: "Your profile is ready. Turn it into a polished resume.",
      button: "Build a general resume", targets: ["#general-resume-start-btn"] };
  }
  if (!scans.length) {
    return { key: "compare-job", title: "Compare a job you’re interested in",
      text: "Paste a posting to see how your experience lines up.",
      button: "Add a Job", targets: ["#job-target-add-btn"] };
  }
  // a job stays on the line until its tailored resume has been downloaded; a server that does not report downloads yet counts a built resume as done
  const finished = new Set(tailored.filter((r) => !("downloaded_at" in r) || r.downloaded_at).map((r) => r.scan_history_id));
  const unfinished = scans.find((s) => !finished.has(s.id));
  if (unfinished) {
    return { key: "finish-resume", title: unfinished.job_title ? "Finish your resume for " + unfinished.job_title : "Finish your tailored resume",
      button: "Continue Your Application", targets: ["#job-resume-last-btn"], hideTitle: true };
  }

  const apps = f.applications;
  if (apps) {
    const today = f.today || Date.now();
    const days = (a) => {
      const then = new Date((a.applied_on || "") + "T00:00:00");
      return isNaN(then) ? null : Math.floor((today - then.getTime()) / 86400000);
    };
    const interviews = apps.filter((a) => a.status === "interview");
    if (interviews.length) {
      return { key: "prepare-interview", title: interviews.length === 1 ? "You have an interview: get ready" : "You have " + interviews.length + " interviews: get ready",
        text: "Practice questions built from your own experience.",
        button: "Prepare for it", href: "../prepare.html" };
    }
    const waiting = apps.filter((a) => a.status === "applied" && days(a) !== null && days(a) >= STALE_APPLICATION_DAYS);
    if (waiting.length) {
      return { key: "check-applications", title: waiting.length === 1 ? "Check on an application" : "Check on " + waiting.length + " applications",
        text: "It’s been " + STALE_APPLICATION_DAYS + "+ days. Update the status or follow up.",
        button: "Open my applications", targets: tile("applications") };
    }
    if (!apps.length) {
      return { key: "track-application", title: "Track Your Applications",
        text: "",
        button: "Open my applications", targets: tile("applications") };
    }
  }

  return { key: "keep-going", title: "Compare another job",
    text: "Each comparison shows more experience to add.",
    button: "Add a Job", targets: ["#job-target-add-btn"] };
}

// The step, plus a Continue comparison button whenever a comparison is saved. The Discover Your Fit card no longer shows its own
// button, so the band is where Continue lives: it is offered on every step except "Finish your resume", whose main button already is Continue.
function chooseNextStep(f) {
  const step = pickNextStep(f);
  if (step && step.key !== "finish-resume" && !step.secondary) step.secondary = continueButton(f);
  return step;
}

// Gathers the facts from the dashboard's own globals (all declared by earlier scripts).
let nextStepReady = false;
function nextStepFacts() {
  const len = (v) => (typeof v !== "undefined" && v ? v.length : 0);
  return {
    ready: nextStepReady && typeof scansLoaded !== "undefined" && scansLoaded && typeof resumesLoaded !== "undefined" && resumesLoaded,
    roles: len(typeof allExperiences !== "undefined" ? allExperiences : undefined),
    education: len(typeof allEducation !== "undefined" ? allEducation : undefined),
    skills: len(typeof allSkills !== "undefined" ? allSkills : undefined),
    hasHeader: typeof profileBasics !== "undefined" && !!(profileBasics.display_name && profileBasics.contact_line),
    scans: typeof allScanHistory !== "undefined" ? allScanHistory : [],
    resumes: typeof allResumeVersions !== "undefined" ? allResumeVersions : [],
    applications: typeof applicationsUnavailable !== "undefined" && applicationsUnavailable ? null
      : (typeof allApplications !== "undefined" ? allApplications : null),
    today: Date.now(),
  };
}

// Clicks the first target that exists and is visible; for a tile also brings its opened list into view.
function runNextStep(step) {
  if (step.href) { window.location.href = step.href; return; }
  for (const selector of step.targets || []) {
    const el = document.querySelector(selector);
    if (!el || el.hidden) continue;
    // a tile toggles its list, so don't close one that is already open
    // the Discover card opens under the band, the way Showcase opens under its button: reveal it before the click so the comparison shows
    const card = el.closest ? el.closest(".job-card") : null;
    if (card) card.hidden = false;
    if (!(el.classList && el.classList.contains("active"))) el.click();
    const panelKey = el.dataset && el.dataset.panel;
    const panel = panelKey ? document.getElementById("panel-" + panelKey) : null;
    (panel && !panel.hidden ? panel : card || el).scrollIntoView({ behavior: "smooth", block: card ? "start" : "center" });
    return;
  }
}

let nextStepCurrent = null;
function renderNextStep() {
  if (typeof document === "undefined") return;
  const box = document.getElementById("next-step");
  if (!box) return;
  const step = chooseNextStep(nextStepFacts());
  nextStepCurrent = step;
  box.hidden = !step;
  if (!step) return;
  box.dataset.step = step.key;
  const titleEl = document.getElementById("next-step-title"); titleEl.textContent = step.title; titleEl.hidden = !!step.hideTitle; // the job name stays in the step (the region label); only the visible line goes
  const textEl = document.getElementById("next-step-text");
  textEl.textContent = step.text;
  textEl.hidden = !step.text; // a one-line step (title only) shows no empty sentence
  document.getElementById("next-step-btn").textContent = step.button + (step.href ? " →" : "");
  const second = document.getElementById("next-step-secondary-btn");
  if (second) {
    second.hidden = !step.secondary;
    if (step.secondary) {
      second.textContent = step.secondary.button;
      second.setAttribute("aria-label", step.secondary.jobTitle ? step.secondary.button + ": " + step.secondary.jobTitle : step.secondary.button);
      second.title = step.secondary.jobTitle;
    }
  }
}

function markNextStepReady() {
  nextStepReady = true;
  renderNextStep();
}

if (typeof updateDashboardSummary === "function") {
  const baseUpdateDashboardSummaryForNextStep = updateDashboardSummary;
  updateDashboardSummary = function () { baseUpdateDashboardSummaryForNextStep(); renderNextStep(); };
}
if (typeof document !== "undefined" && document.getElementById("next-step-btn")) {
  document.getElementById("next-step-btn").addEventListener("click", () => { if (nextStepCurrent) runNextStep(nextStepCurrent); });
}
if (typeof document !== "undefined" && document.getElementById("next-step-secondary-btn")) {
  document.getElementById("next-step-secondary-btn").addEventListener("click", () => { if (nextStepCurrent && nextStepCurrent.secondary) runNextStep(nextStepCurrent.secondary); });
}
