// (#648) Interview question cards. Each visible question names its own answer field (detail) or its Yes / No / Not sure group (choice), so the
// computed accessible name is the question. Runs the real renderJobQuestionsBatch (jobMatch.js) and renderResumeQuestionsBatch (resumeReview.js)
// in a VM with stand-in elements, and checks IDs and attributes only. Computed accessible names, keyboard behavior and focus are checked in a
// real browser outside this suite. Synthetic data only.
// Run:  node --test backend/tests/frontend/interview_question_names_648.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const read = (...p) => fs.readFileSync(path.join(CAREER, ...p), "utf8");

// The source of one function, from its declaration up to the given end marker. The file itself is not run.
function functionSource(file, name, endMarker) {
  const text = read(...file);
  const start = text.indexOf("function " + name + "(");
  const end = text.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `${name} not found in ${file.join("/")}`);
  return text.slice(start, end);
}
const JOB_RENDER = functionSource(["js", "jobMatch.js"], "renderJobQuestionsBatch", "\nfunction collectJobAnswers(");
const RESUME_RENDER = functionSource(["js", "resumeReview.js"], "renderResumeQuestionsBatch", "\n// Speak-your-answer controllers");

// A stand-in element: records attributes, children and properties. innerHTML is kept as the string the page assigned.
function element(tag) {
  return {
    tagName: tag, id: "", className: "", rows: 0, placeholder: "", textContent: "", innerHTML: "", hidden: false,
    attrs: {}, dataset: {}, children: [],
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    appendChild(child) { this.children.push(child); return child; },
  };
}

// Renders one batch with the real function and returns the container and its cards.
function render(source, fnName, containerId, questions) {
  const containers = { [containerId]: element("div") };
  const sandbox = {
    document: { createElement: element, getElementById: (id) => containers[id] || null },
    escapeHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;"),
    attachVoiceAnswer: () => {}, // the voice control is gated off by default; not part of these checks
    disposeResumeVoiceInput: () => {},
    // (#506) The Listen control is off by default, and its status request is not part of these checks. The counter is the page's
    // module-level variable, which this extract does not include. Stubbing them keeps the render as the default-off page does.
    addResumeSpeechControls: () => {},
    resumeSpeechBatch: 0,
    jobVoiceCards: { disposeAll() {} },
    __questions: questions,
    Array, Object, String, console,
  };
  vm.createContext(sandbox);
  vm.runInContext(source + "\n" + fnName + "(__questions);", sandbox);
  return containers[containerId];
}

const JOB = [
  { id: "job_led_team", type: "choice", category: "leadership", question: "Have you led a team of at least five people?" },
  { id: "job_conflict", type: "detail", category: "teamwork", question: "Describe a time you resolved a disagreement on a team." },
  { id: "job_budget", type: "choice", category: "finance", question: "Have you managed a budget of at least $50,000?" },
  { id: "job_result", type: "detail", category: "impact", question: "What measurable result did you deliver in your last role?" },
];
const RESUME = [
  { id: "res_mentor", type: "choice", category: "leadership", question: "Have you mentored a colleague who was promoted?" },
  { id: "res_process", type: "detail", category: "process", question: "Describe a process you improved and what changed." },
];

// Checks every card of one batch: the question text is the visible paragraph, every answer field or group points at that paragraph's ID,
// IDs are unique, and each choice group keeps its three radios under the question ID.
function assertBatch(container, questions) {
  assert.strictEqual(container.children.length, questions.length, "one card per question");
  const ids = [];
  questions.forEach((q, i) => {
    const card = container.children[i];
    const p = card.children[0];
    assert.strictEqual(p.textContent, q.question, "the visible question text");
    assert.ok(p.id, "the question paragraph has an ID");
    ids.push(p.id);
    if (q.type === "detail") {
      const textarea = card.children[1].children[0];
      assert.strictEqual(textarea.attrs["aria-labelledby"], p.id, `detail field for ${q.id} is named by its question`);
    } else {
      const group = card.children[1];
      assert.strictEqual(group.attrs.role, "radiogroup", `choice ${q.id} is a radiogroup`);
      assert.strictEqual(group.attrs["aria-labelledby"], p.id, `choice ${q.id} is named by its question`);
      // (#653) The group name comes from the render and the position, never from the server ID (the same rule as #651 on the skill scan).
      const groupName = /name="([^"]+)" value="yes" \/>/.exec(group.innerHTML);
      assert.ok(groupName && /^(job|resume)-answer-\d+-\d+$/.test(groupName[1]), `choice ${q.id}: Yes radio is named by the render and position`);
      assert.ok(group.innerHTML.includes(`name="${groupName[1]}" value="no" />`), "No radio shares the Yes radio's group");
      assert.ok(group.innerHTML.includes(`name="${groupName[1]}" value="skip" checked />`), "Not sure / skip stays the default");
      assert.ok(!group.innerHTML.includes(`name="${q.id}"`), "no radio is named by the server ID");
    }
  });
  assert.strictEqual(new Set(ids).size, ids.length, "question paragraph IDs are unique within the batch");
}

test("job detail fields and Yes / No / Not sure groups are named by their visible question", () => {
  const container = render(JOB_RENDER, "renderJobQuestionsBatch", "job-questions-list", JOB);
  assertBatch(container, JOB);
});

test("resume detail fields and Yes / No / Not sure groups are named by their visible question", () => {
  const container = render(RESUME_RENDER, "renderResumeQuestionsBatch", "resume-questions-list", RESUME);
  assertBatch(container, RESUME);
});

test("the job and resume question IDs do not collide when both tools render", () => {
  const job = render(JOB_RENDER, "renderJobQuestionsBatch", "job-questions-list", JOB);
  const resume = render(RESUME_RENDER, "renderResumeQuestionsBatch", "resume-questions-list", RESUME);
  const all = [...job.children, ...resume.children].map((card) => card.children[0].id);
  assert.ok(all.every(Boolean), "every question paragraph has an ID");
  assert.strictEqual(new Set(all).size, all.length, "paragraph IDs are unique across both tools");
});
