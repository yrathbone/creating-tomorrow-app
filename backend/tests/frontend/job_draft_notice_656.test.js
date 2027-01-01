// (#656) Automatically kept draft notice on the targeted-job build. The approved copy ("We’ve kept a draft automatically. You can return to it
// in your resume history.") is shown only after a confirmed build, which is the one that returns a version identity and passes isFinishedBuild.
// It is passive text inside the done state (no live region), so it does not repeat the ready announcement. Static contract checks on the
// shipped markup and script. Synthetic data only.
// Run:  node --test backend/tests/frontend/job_draft_notice_656.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const HTML = fs.readFileSync(path.join(CAREER, "login.html"), "utf8");
const SCRIPT = fs.readFileSync(path.join(CAREER, "js", "jobMatch.js"), "utf8");
const APPROVED_COPY = "We\u2019ve kept a draft automatically. You can return to it in your resume history.";

test("the approved notice is in the targeted-job done state, as passive text", () => {
  const start = HTML.indexOf('id="job-build-done-state"');
  const end = HTML.indexOf('id="job-opportunity-approval"', start);
  assert.ok(start > 0 && end > start, "done-state block found");
  const block = HTML.slice(start, end);
  const m = block.match(/<p\b[^>]*id="job-draft-notice"[^>]*>([^<]*)<\/p>/);
  assert.ok(m, "the notice paragraph is inside the done state, before the approval block");
  assert.strictEqual(m[1], APPROVED_COPY, "exact approved wording");
  assert.match(m[0], /\bhidden\b/, "hidden until a build is confirmed");
  assert.doesNotMatch(m[0], /role="(status|alert)"|aria-live/, "not a live region: no second announcement");
  assert.strictEqual((HTML.match(/id="job-draft-notice"/g) || []).length, 1, "one notice element");
});

test("the notice is wired once, and only on the confirmed-success path of the targeted build", () => {
  assert.strictEqual((SCRIPT.match(/const jobDraftNotice = document\.getElementById\("job-draft-notice"\);/g) || []).length, 1);
  const assignments = [...SCRIPT.matchAll(/jobDraftNotice\.hidden\s*=\s*false;/g)].map((x) => x.index);
  assert.strictEqual(assignments.length, 1, "shown from exactly one place");
  const guard = SCRIPT.indexOf("if (res.status !== 200 || !isFinishedBuild(data)) throw uncertainOutcome(JOB_BUILD_UNCERTAIN);");
  assert.ok(guard > 0, "the build success guard is present");
  assert.ok(assignments[0] > guard, "the notice is shown after the confirmed-success guard");
  const doneShown = SCRIPT.indexOf("jobBuildDoneState.hidden = false;", guard);
  assert.ok(doneShown > guard && assignments[0] > doneShown && assignments[0] - doneShown < 400, "shown with the done state, in the same block");
});

test("nothing else in the frontend claims a kept draft, so no wording outruns the confirmed build", () => {
  const files = ["generalResume.js", "generalResumeResult.js", "history.js", "requestStatus.js"].map((f) => path.join(CAREER, "js", f));
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8");
    assert.doesNotMatch(text, /kept a draft automatically/, path.basename(f));
  }
});
