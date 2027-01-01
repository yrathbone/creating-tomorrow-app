// Guide V1: a deterministic navigation assistant, not a chatbot. No LLM, no
// free text, no backend calls - just a flat lookup from a situation to a
// recommended tool. Kept as its own small data table (GUIDE_OPTIONS) so a
// future version could swap this lookup for a real routing call without
// touching how the modal renders or behaves.
const GUIDE_OPTIONS = [
  {
    id: "create",
    label: "I need to create a resume",
    toolName: "Beginning",
    toolHref: "scratch.html",
    explanation: "Since you don’t have a resume yet, Beginning walks you through building one from scratch, step by step, using your real experience.",
  },
  {
    id: "improve",
    label: "I want to improve the resume I already have",
    toolName: "Refine",
    toolHref: "tool.html?mode=refine",
    explanation: "Since you already have a resume and want it to read more polished and professional, Refine strengthens your language and formatting using only what’s already true.",
  },
  {
    id: "hidden-experience",
    label: "My resume doesn’t show everything I can do",
    toolName: "Elevate",
    toolHref: "elevate.html",
    explanation: "Since you already have a resume but feel it doesn’t fully represent your experience, Elevate can help uncover what may be missing.",
  },
  {
    id: "specific-job",
    label: "I found a job I want",
    toolName: "Right Fit",
    toolHref: "tool.html?mode=analyze",
    explanation: "Since you have a specific job in mind, Right Fit compares your resume to that posting and gives you an honest sense of how well you match.",
  },
  {
    id: "linkedin-profile",
    label: "I want to review my LinkedIn profile",
    toolName: "Spotlight",
    toolHref: "spotlight.html",
    explanation: "Since it’s your LinkedIn profile you want a second look at, Spotlight reviews your headline, About section, experience, and skills using screenshots, pasted text, or a PDF you share.",
    // Shown while PDF intake is paused (pdf-intake.js sets data-pdf-intake="on" only when the server allows PDF).
    pausedExplanation: "Since it’s your LinkedIn profile you want a second look at, Spotlight reviews your headline, About section, experience, and skills using screenshots or pasted text.",
  },
  {
    id: "interview-prep",
    label: "I have an interview coming up",
    toolName: "Prepare",
    toolHref: "prepare.html",
    explanation: "Since you have an interview lined up, Prepare looks at the job description (and your resume, if you share it) to help you anticipate likely questions and prepare thoughtful ones of your own to ask.",
  },
];

const guideModal = document.getElementById("guide-modal");
const guideStepOptions = document.getElementById("guide-step-options");
const guideStepRecommendation = document.getElementById("guide-step-recommendation");
const guideOptionsList = document.getElementById("guide-options-list");
const guideRecommendationHeading = document.getElementById("guide-recommendation-heading");
const guideRecommendationText = document.getElementById("guide-recommendation-text");
const guideStartBtn = document.getElementById("guide-start-btn");

function renderGuideOptions() {
  guideOptionsList.innerHTML = "";
  GUIDE_OPTIONS.forEach((option) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mode-btn guide-option-btn";
    btn.textContent = option.label;
    btn.addEventListener("click", () => showGuideRecommendation(option));
    guideOptionsList.appendChild(btn);
  });
}

function showGuideRecommendation(option) {
  guideRecommendationHeading.textContent = `Here’s where I’d start: ${option.toolName}.`;
  const pdfIntakeOn = document.documentElement.getAttribute("data-pdf-intake") === "on";
  guideRecommendationText.textContent = option.pausedExplanation && !pdfIntakeOn ? option.pausedExplanation : option.explanation;
  guideStartBtn.textContent = `Start ${option.toolName}`;
  guideStartBtn.href = option.toolHref;

  guideStepOptions.hidden = true;
  guideStepRecommendation.hidden = false;
  guideStartBtn.focus();
}

let guideOpener = null;

function openGuide() {
  guideOpener = document.activeElement;
  renderGuideOptions();
  guideStepOptions.hidden = false;
  guideStepRecommendation.hidden = true;
  guideModal.hidden = false;
  const first = guideOptionsList.querySelector("button");
  if (first) first.focus();
}

function closeGuide() {
  guideModal.hidden = true;
  if (guideOpener && guideOpener.focus) guideOpener.focus();
}

// Any "Guide Me" / "Talk to Guide" button can carry data-guide-open (the redesigned homepage uses
// these); the original id-based entry points below still work if a page has them.
document.querySelectorAll("[data-guide-open]").forEach((el) => {
  el.addEventListener("click", (e) => {
    e.preventDefault();
    openGuide();
  });
});

const guideOpenBtn = document.getElementById("guide-open-btn");
if (guideOpenBtn) guideOpenBtn.addEventListener("click", openGuide);

// The mascot image and headline are also click/keyboard entry points into
// Guide (not the whole teaser section) - both use role="button" +
// tabindex="0" since an <img> and <h2> aren't natively focusable/
// activatable, so Enter/Space need to be wired up explicitly here.
function activateOnEnterOrSpace(e, handler) {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    handler();
  }
}

[document.getElementById("guide-character-slot"), document.getElementById("guide-headline-open")].forEach((el) => {
  if (!el) return; // the redesigned homepage has no mascot/headline teaser
  el.addEventListener("click", openGuide);
  el.addEventListener("keydown", (e) => activateOnEnterOrSpace(e, openGuide));
});

document.getElementById("guide-close-btn").addEventListener("click", closeGuide);
document.getElementById("guide-back-btn").addEventListener("click", () => {
  guideStepRecommendation.hidden = true;
  guideStepOptions.hidden = false;
  const first = guideOptionsList.querySelector("button");
  if (first) first.focus();
});

guideModal.addEventListener("click", (e) => {
  if (e.target === guideModal) closeGuide();
});

document.addEventListener("keydown", (e) => {
  if (guideModal.hidden) return;
  if (e.key === "Escape") closeGuide();
  if (e.key === "Tab") {
    // keep keyboard focus inside the popup while it is open
    const items = [...guideModal.querySelectorAll("a[href], button")].filter((el) => !el.closest("[hidden]"));
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
});
