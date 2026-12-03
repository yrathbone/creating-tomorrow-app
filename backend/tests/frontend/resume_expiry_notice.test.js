// One-time notice when a member's interview draft has expired (PR #75 review, Data's 2 Dec recommendation). Static checks only.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (p) => fs.readFileSync(path.join(FRONTEND, p), "utf8");

const COPY = "Your previous interview draft expired 30 days after your last saved change. You can start a new interview by uploading your resume.";

test("the notice has a live-region element inside the upload step, empty until a draft has expired", () => {
  const html = read("career/login.html");
  const upload = html.indexOf('id="resume-upload-state"');
  const notice = html.indexOf('id="resume-expired-notice"');
  assert.ok(upload > 0 && notice > upload, "notice sits inside the upload step");
  assert.ok(html.includes('<p id="resume-expired-notice" class="hint" role="status"></p>'), "empty live region in the page");
});

test("the script shows the approved copy only when the server says a draft expired, and clears it on every check", () => {
  const js = read("career/js/resumeReview.js");
  assert.ok(js.includes(`const EXPIRED_DRAFT_NOTICE = "${COPY}";`), "copy matches the proposal exactly");
  const fn = js.slice(js.indexOf("async function checkForResumeDraft()"), js.indexOf("function loadDraftIntoState"));
  assert.ok(fn.includes('resumeExpiredNotice.textContent = "";'), "cleared at the start of each check");
  assert.ok(fn.includes("if (currentDraft && currentDraft.expired) {"), "only the expired answer triggers the notice");
  assert.ok(fn.includes("resumeExpiredNotice.textContent = EXPIRED_DRAFT_NOTICE;"));
  // a plain null (no draft, or already shown) still opens the upload step without the notice
  assert.ok(fn.includes("resumeUploadState.hidden = false;"));
});

test("the script acknowledges the notice after showing it, and ignores a failed acknowledgement (the notice repeats on the next load)", () => {
  const js = read("career/js/resumeReview.js");
  const fn = js.slice(js.indexOf("async function checkForResumeDraft()"), js.indexOf("function loadDraftIntoState"));
  const shown = fn.indexOf("resumeExpiredNotice.textContent = EXPIRED_DRAFT_NOTICE;");
  const ackCall = 'authedFetch("/api/career/resume-draft/expiry-ack", { method: "POST" })';
  const ack = fn.indexOf(ackCall);
  assert.ok(shown > 0 && ack > shown, "the acknowledgement comes after the notice is set");
  assert.ok(fn.slice(ack).startsWith(ackCall + ".catch(() => {});"), "a failed acknowledgement is not surfaced");
});
