// (#658 item 2) Explicit Save of a built resume. Only the Save button marks a resume as saved. A build, a download, an approval and an
// application never do. Static checks on the shipped script, so the rule is visible in the source. Not a browser test.
// Run:  node --test backend/tests/frontend/resume_save_658.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career", "js");
const HISTORY = fs.readFileSync(path.join(CAREER, "history.js"), "utf8");
const JOB = fs.readFileSync(path.join(CAREER, "jobMatch.js"), "utf8");
const GENERAL = fs.readFileSync(path.join(CAREER, "generalResume.js"), "utf8");
const RESUME = fs.readFileSync(path.join(CAREER, "resumeReview.js"), "utf8");

test("the Save request goes to the owner-bound save route, as a POST, and only from the saved-resume card", () => {
  const calls = HISTORY.match(/authedFetch\("\/api\/career\/resume-versions\/" \+ entry\.id \+ "\/save", \{ method: "POST" \}\)/g) || [];
  assert.strictEqual(calls.length, 1, "one Save request in history.js");
  for (const [name, text] of [["jobMatch.js", JOB], ["generalResume.js", GENERAL], ["resumeReview.js", RESUME]]) {
    assert.ok(!/\/resume-versions\/[^"]*\/save/.test(text), name + " never calls the Save route");
  }
});

test("the card says Saved only after a 200 with a saved time, and never before", () => {
  // (#660) The reply is handled by saveResumeVersion; what a card shows is drawn from the record by resumeSaveView.
  const start = HISTORY.indexOf("async function saveResumeVersion(entry) {");
  const end = HISTORY.indexOf("\n}\n", start);
  assert.ok(start > 0 && end > start, "the Save function is present");
  const block = HISTORY.slice(start, end);
  // (#662 item 5) The reply is read inside an `if (res.ok)` block, so a success with no readable time is shown as uncertain. The condition that
  // confirms a save is unchanged: a string saved time only.
  assert.match(block, /if \(body && typeof body\.saved_at === "string" && body\.saved_at\) savedAt = body\.saved_at;/);
  assert.match(block, /if \(savedAt\) \{\s*currentResumeVersion\(entry\)\.saved_at = savedAt;/, "only the confirmed reply sets the saved time");
  assert.match(HISTORY, /if \(currentResumeVersion\(entry\)\.saved_at\) return \{ label: "Saved", status: "Saved\.", off: true \};/,
    "the Saved. text is drawn only from a saved time");
  assert.strictEqual((HISTORY.match(/saved_at = /g) || []).length, 1, "only the confirmed reply sets the saved time on the record");
});

test("a build, a download, an approval or an application never sets the saved time", () => {
  for (const [name, text] of [["jobMatch.js", JOB], ["generalResume.js", GENERAL], ["history.js", HISTORY], ["resumeReview.js", RESUME]]) {
    const assigns = text.match(/saved_at\s*=[^=]/g) || [];
    const onlyHistory = name === "history.js" ? 1 : 0;
    assert.strictEqual(assigns.length, onlyHistory, name + " assigns saved_at only where the Save confirms");
  }
  assert.ok(!/downloaded_at[^\n]*saved_at|saved_at[^\n]*downloaded_at/.test(JOB), "the download confirmation does not touch saved_at");
});

test("the Save status and button are announced and keep focus during the request", () => {
  assert.match(HISTORY, /saveStatus\.setAttribute\("role", "status"\)/);
  assert.match(HISTORY, /live\.save\.setAttribute\("aria-disabled", "true"\)/, "aria-disabled, not disabled, while saving");
  assert.match(HISTORY, /resumeVersionSaves\.has\(entry\.id\)/, "one Save at a time per resume");
  assert.match(HISTORY, /resumeVersionSaves\.delete\(entry\.id\);\s*if \(savedAt\) \{/, "the in-flight mark is cleared before the reply is drawn (#660)");
});
