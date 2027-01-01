// Requests intent lifecycle (#610, A2 correction after #609; #611 result rule, uncertain-save block and download binding): the General resume
// card and the Requests panel apply one Ready rule (generalResumeResult.js); a build is never sent while another is in progress, while the
// account is not verified, or with the same details after an uncertain answer; a lock ends a build in progress and drops its result; a stale
// answer changes no card, status, data, focus, loading or error state; a download is delivered only for the result it started with; and a /me
// answer binds only while it is still current. Source and VM checks, offline. Behavior with stand-in page elements is in
// general_resume_block_download.test.js. The browser behavior (real login.js wrapper, synthetic accounts, real clicks) is checked separately.
// Run:  node --test backend/tests/frontend/requests_intent_lifecycle.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (...p) => fs.readFileSync(path.join(ROOT, "frontend", "career", ...p), "utf8");
const ruleSource = read("js", "generalResumeResult.js");
const registrySource = read("js", "requestStatus.js");
const generalSource = read("js", "generalResume.js");
const myUserIdSource = read("js", "myUserId.js");

function count(source, needle) {
  return source.split(needle).length - 1;
}

function loadRegistry() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(ruleSource, sandbox);
  vm.runInContext(registrySource, sandbox);
  return sandbox.CTRequestStatus;
}

// The card's own outcome function, taken from generalResume.js as written there. It calls the one shared rule, so the rule is loaded with it.
function loadCardRule() {
  const start = generalSource.indexOf("function generalBuildOutcome(");
  const end = generalSource.indexOf("function generalBuildPageOwner(");
  assert.ok(start > 0 && end > start, "the card's outcome function is present");
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(ruleSource, sandbox);
  vm.runInContext(generalSource.slice(start, end) + "\n;this.generalBuildOutcome = generalBuildOutcome;", sandbox);
  return sandbox.generalBuildOutcome;
}

// Synthetic fixtures with the generator's shape (backend/career/job_match.py). Names and numbers are fictional.
const RESUME = {
  name: "Synthetic Person", contact: "synthetic@example.invalid", headline: "Synthetic headline", summary: "Synthetic summary.",
  skills: ["Synthetic skill"], experience: [{ title: "Synthetic role", subtitle: "Synthetic Org, Springfield, IL", bullets: ["Synthetic result."] }],
  education: ["Synthetic degree"],
};
const SPARSE = { name: "Synthetic Person", contact: "synthetic@example.invalid", headline: "", summary: "", skills: [], experience: [], education: [] };
const GOOD = { resume_data: RESUME, resume_version_id: 9 };
const STATUSES = [null, 200, 201, 202, 204, 299, 300, 301, 302, 400, 401, 403, 404, 408, 409, 422, 429, 499, 500, 502, 503, 599];
const BODIES = [
  undefined, null, [], "text", 7,
  {}, { resume_data: {} }, { resume_data: null, resume_version_id: 9 },
  { resume_data: { name: "Synthetic" } }, // a name alone is not a resume
  { resume_data: { foo: 1, bar: [] }, resume_version_id: 9 }, // arbitrary keys
  { resume_data: { ...RESUME, name: "   " }, resume_version_id: 9 }, // a blank name
  { resume_data: { ...RESUME, experience: [{ title: "Synthetic role", subtitle: "Synthetic Org" }] }, resume_version_id: 9 }, // no bullets
  { resume_data: { ...RESUME, experience: ["plain text"] }, resume_version_id: 9 }, // text where an entry belongs
  { resume_data: { ...RESUME, skills: [1, 2] }, resume_version_id: 9 }, // non-text skill
  { resume_data: { ...RESUME, education: "Synthetic degree" }, resume_version_id: 9 }, // text where a list belongs
  { resume_data: { ...RESUME, headline: undefined }, resume_version_id: 9 }, // missing headline
  { resume_data: { ...RESUME, certifications: "text" }, resume_version_id: 9 }, // a mistyped optional field
  { resume_data: RESUME, resume_version_id: 0 },
  { resume_data: RESUME, resume_version_id: -3 },
  { resume_data: RESUME, resume_version_id: "9" },
  { resume_data: RESUME, resume_version_id: 9.5 },
  { resume_data: [], resume_version_id: 9 },
  { resume_data: { ...RESUME, certifications: ["Synthetic certification"] }, resume_version_id: 9 }, // a valid optional field
  { resume_data: SPARSE, resume_version_id: 9 }, // legitimately sparse
  { ...GOOD, detail: "an extra top-level field is allowed" },
  GOOD,
];

test("the card and the registry apply one Ready rule to every status and body", () => {
  const card = loadCardRule();
  const registry = loadRegistry();
  for (const status of STATUSES) {
    for (const body of BODIES) {
      assert.strictEqual(card(status, body), registry.outcomeOf("general-build", status, body), `status=${status} body=${JSON.stringify(body)}`);
    }
  }
  assert.strictEqual(card(200, GOOD), "ready", "the positive control is Ready");
  assert.strictEqual(card(200, { resume_data: SPARSE, resume_version_id: 9 }), "ready", "a legitimately sparse result is Ready");
  assert.notStrictEqual(card(202, GOOD), "ready", "HTTP 202 is never Ready");
  assert.notStrictEqual(card(200, { resume_data: GOOD.resume_data }), "ready", "a 200 without a saved version id is never Ready");
  assert.notStrictEqual(card(200, { resume_data: {}, resume_version_id: 9 }), "ready", "an empty object is never Ready");
  assert.notStrictEqual(card(200, { resume_data: { foo: 1 }, resume_version_id: 9 }), "ready", "an arbitrary object is never Ready");
  assert.notStrictEqual(card("200", GOOD), "ready", "a status that is text is never Ready");
  assert.notStrictEqual(card(200.5, GOOD), "ready", "a status that is not an integer is never Ready");
  assert.strictEqual(card(400, { detail: "x" }), "rejected");
  assert.strictEqual(card(408, {}), "uncertain");
  assert.strictEqual(card(429, {}), "uncertain");
  assert.strictEqual(card(503, {}), "uncertain");
  assert.strictEqual(card(null, undefined), "uncertain");
});

test("one shared rule: the registry and the card both call it, and it loads before both on the page", () => {
  const login = read("login.html");
  assert.ok(login.indexOf('src="js/generalResumeResult.js"') > 0, "the rule is loaded on the page");
  assert.ok(login.indexOf('src="js/generalResumeResult.js"') < login.indexOf('src="js/requestStatus.js"'), "the rule loads before the registry");
  assert.ok(login.indexOf('src="js/generalResumeResult.js"') < login.indexOf('src="js/generalResume.js"'), "the rule loads before the card");
  assert.match(registrySource, /g\.CTGeneralResumeResult/, "the registry uses the shared rule");
  assert.match(generalSource, /typeof CTGeneralResumeResult !== "undefined" \? CTGeneralResumeResult : null;[\s\S]*rule\.outcomeOf\(status, body\)/, "the card uses the shared rule");
  assert.doesNotMatch(generalSource, /function generalBuildAnswerIsObject\(value\) \{[\s\S]*resume_version_id/, "the card keeps no second copy of the Ready test");
  assert.doesNotMatch(registrySource, /resume_version_id/, "the registry keeps no second copy of the Ready test");
});

test("hasActive, stateOf and refuseUnsent: one build in progress per account, a copy is never current, a known refusal is final", () => {
  const api = loadRegistry();
  api.setOwner(42);
  const h = api.start("general-build");
  assert.ok(h);
  assert.strictEqual(api.hasActive("general-build"), true);
  assert.strictEqual(api.stateOf(h), "active");
  assert.strictEqual(api.refuseUnsent(h), "settled");
  assert.strictEqual(api.stateOf(h), "rejected");
  assert.strictEqual(api.hasActive("general-build"), false);
  assert.strictEqual(api.refuseUnsent(h), "ignored", "a settled record is not changed again");
  assert.strictEqual(api.stateOf({ ...h }), null, "a copy of a handle is not current");
  api.clear();
  assert.strictEqual(api.stateOf(h), null, "a cleared handle is not current");
  assert.strictEqual(api.hasActive("general-build"), false);
});

test("the copy: four approved messages, unaccented resume (the copy guard), no retry, no server text in the registry", () => {
  const messages = registrySource.slice(registrySource.indexOf("const MESSAGES = Object.freeze({"), registrySource.indexOf("const CANONICAL_ID"));
  for (const text of ["We’re working on your resume.", "Your resume is ready to review.", "We couldn’t create your resume.", "We couldn’t confirm whether your changes were saved."]) {
    assert.ok(messages.includes(text), "approved message present: " + text);
  }
  assert.doesNotMatch(registrySource + generalSource + ruleSource, /résumé/, "no accented resume in member-facing copy");
  assert.doesNotMatch(generalSource, /\bretry\b/i);
  assert.strictEqual(count(generalSource, "We couldn’t confirm whether your changes were saved."), 1, "the uncertainty copy is written once, as a constant");
});

test("a build is refused before anything is sent when one is in progress, when the account is unverified, or when the registry refuses", () => {
  const begin = generalSource.slice(generalSource.indexOf("function beginGeneralBuild()"), generalSource.indexOf("function settleGeneralBuild("));
  const inProgressAt = begin.indexOf('if (generalBuildIntent !== null) return { refused: "in-progress" };');
  const unverifiedAt = begin.indexOf('if (owner === null) return { refused: "unverified" };');
  const dupAt = begin.indexOf('registry.hasActive("general-build")');
  const startAt = begin.indexOf('registry.start("general-build")');
  assert.ok(inProgressAt >= 0 && unverifiedAt > inProgressAt && dupAt > unverifiedAt && startAt > dupAt, "the checks run before the start, in this order");
  assert.match(begin, /return \{ refused: "registry" \};/, "a registry that throws or refuses sends nothing");
  assert.strictEqual(count(generalSource, 'registry.start("general-build")'), 1, "one start, in one place");
});

test("a lock ends the build in progress and discards the result, and a stale answer is checked before anything on the page changes", () => {
  assert.match(generalSource, /window\.addEventListener\("ct:page-locked", \(\) => \{\s*discardGeneralResult\(\);\s*if \(generalBuildIntent !== null\) \{\s*(?:generalBuildLiveOps\.delete\(generalBuildIntent\.op\);[^\n]*\s*)?generalBuildIntent = null;\s*stopProcessingState\(generalResumeLoading\);/);
  assert.match(generalSource, /function isCurrentGeneralBuild\(intent\) \{\s*return generalBuildIntent === intent && generalBuildPageOwner\(\) === intent\.owner;\s*\}/);
  const handler = generalSource.slice(generalSource.indexOf('document.getElementById("general-resume-build-btn").addEventListener'));
  const staleAt = handler.indexOf("if (!isCurrentGeneralBuild(intent)) {");
  assert.ok(staleAt > 0, "the stale check is in the Build handler");
  assert.strictEqual(count(generalSource, "if (!isCurrentGeneralBuild(intent)) {"), 1);
  // The loading state is the build's own, shown when it starts. What must not happen is any change made when an answer arrives, before the check.
  const answerAt = handler.indexOf("thrown = err;");
  assert.ok(answerAt > 0 && answerAt < staleAt, "the answer is read before the stale check");
  assert.doesNotMatch(handler.slice(answerAt, staleAt), /generalResumeState\.resumeData|stopProcessingState|hideAllGeneralResumeStates|errorEl\.textContent|focusGeneralResume|announceGeneralResume|discardGeneralResult/, "nothing on the page changes when an answer arrives, before the stale check");
});

test("Ready is shown only for the shared Ready, and the resume data is set only then", () => {
  const handler = generalSource.slice(generalSource.indexOf('document.getElementById("general-resume-build-btn").addEventListener'));
  const readyAt = handler.indexOf('if (outcome === "ready") {');
  const dataAt = handler.indexOf("generalResumeState.resumeData = body.resume_data;");
  const doneAt = handler.indexOf("generalResumeDone.hidden = false;");
  assert.ok(readyAt > 0 && dataAt > readyAt && doneAt > readyAt, "the data and the Done state come after the Ready check");
  assert.strictEqual(count(generalSource, "generalResumeDone.hidden = false;"), 1, "the Done state is shown in one place");
  const failureAt = handler.indexOf("let failure = GENERAL_UNCERTAIN_MESSAGE;");
  assert.ok(failureAt > readyAt, "the failure copy comes after the Ready check");
  assert.match(handler.slice(failureAt), /discardGeneralResult\(\);\s*hideAllGeneralResumeStates\(\);/, "a failure discards any result before it shows the form again");
});

test("(#611) an uncertain answer blocks the same details, the block is checked before anything is sent, and the answer is recorded before the stale check", () => {
  const handler = generalSource.slice(generalSource.indexOf('document.getElementById("general-resume-build-btn").addEventListener'));
  const blockAt = handler.indexOf("if (ownerNow !== null && generalBuildIsUncertain(ownerNow, fingerprint)) {");
  const confirmAt = handler.indexOf("if (!confirmHeaderDetails(name, contact)) return;");
  const beginAt = handler.indexOf("const begun = beginGeneralBuild();");
  const sendAt = handler.indexOf('authedFetch("/api/career/build-general-resume"');
  assert.ok(blockAt > 0 && confirmAt > blockAt && beginAt > confirmAt && sendAt > beginAt, "the block runs before the confirmation, the start and the send");
  assert.match(handler.slice(blockAt, confirmAt), /errorEl\.textContent = GENERAL_UNCERTAIN_MESSAGE;[\s\S]*return;/, "a blocked build shows the uncertainty copy and returns");
  const recordAt = handler.indexOf("recordGeneralBuildEvidence(intent,");
  const staleAt = handler.indexOf("if (!isCurrentGeneralBuild(intent)) {");
  assert.ok(recordAt > 0 && recordAt < staleAt, "the evidence is recorded whether or not the build is still this page's");
  assert.match(generalSource, /function recordGeneralBuildEvidence\(intent, outcome\) \{\s*generalBuildLiveOps\.delete\(intent\.op\);\s*if \(outcome !== "uncertain"\) releaseGeneralBuild\(intent\.owner, intent\.op\);\s*\}/, "(#612) only a definite answer removes the record");
  assert.match(generalSource, /window\.addEventListener\("ct:page-locked", \(\) => \{\s*discardGeneralResult\(\);\s*if \(generalBuildIntent !== null\) \{\s*generalBuildLiveOps\.delete\(generalBuildIntent\.op\);/, "(#613) a lock ends the live mark of the build in progress");
  assert.match(generalSource, /function generalBuildAttemptIsLive\(op\) \{\s*return generalBuildLiveOps\.has\(op\) && generalBuildIntent !== null && generalBuildIntent\.op === op && isCurrentGeneralBuild\(generalBuildIntent\);/, "(#613) an attempt is live only while it is the build in progress on this page");
  assert.match(generalSource, /const claimed = claimGeneralBuild\(intent\.owner, fingerprint, intent\.op\);/, "(#612) the record is written before the request is sent");
  assert.ok(handler.indexOf("const claimed = claimGeneralBuild(") < handler.indexOf('authedFetch("/api/career/build-general-resume"'), "(#612) claimed before the send");
  assert.match(generalSource, /store\.setItem\(GENERAL_BUILD_PENDING_KEY, text\)[\s\S]*store\.getItem\(GENERAL_BUILD_PENDING_KEY\) === text/, "(#612) the record is read back before it counts");
  assert.doesNotMatch(generalSource, /slice\(-25\)|\.shift\(\)/, "(#612) no unresolved record is dropped to make room");
  assert.doesNotMatch(generalSource, /localStorage/, "nothing is kept beyond the tab");
  const blockCode = generalSource.slice(generalSource.indexOf("const GENERAL_BUILD_PENDING_KEY"), generalSource.indexOf("function generalBuildDetailsNow()"));
  assert.doesNotMatch(blockCode, /setItem\([^)]*(name|contact|resume)/, "the stored record holds no resume data and no name or contact");
});

test("(#611) a download is bound to its result, page, account, template and file name, and writes nothing once stale", () => {
  const download = generalSource.slice(generalSource.indexOf('document.getElementById("general-resume-download-btn").addEventListener'), generalSource.indexOf('document.getElementById("general-resume-again-btn")'));
  const boundAt = download.indexOf("const download = {");
  const isCurrentAt = download.indexOf("const isCurrent = () =>");
  const sendAt = download.indexOf('authedFetch("/api/generate"');
  assert.ok(boundAt > 0 && isCurrentAt > boundAt && sendAt > isCurrentAt, "the download is bound before it is sent");
  for (const field of ["owner: generalBuildPageOwner()", "revision: generalResultRevision", "result,", "template:", "fileName: resumeFileName(result.name"]) {
    assert.ok(download.includes(field), "bound field: " + field);
  }
  const deliverAt = download.indexOf("saveResumeBlob(blob, download.fileName);");
  assert.ok(deliverAt > 0 && download.slice(0, deliverAt).includes("if (!isCurrent()) return;"), "the file is delivered only after the stale check");
  const catchAt = download.indexOf("} catch (err) {");
  assert.ok(catchAt > 0 && download.slice(catchAt, download.indexOf("} finally {")).includes("if (!isCurrent()) return;"), "a stale failure writes no message");
  assert.match(download, /finally \{\s*if \(isCurrent\(\)\) button\.disabled = false;\s*\}/, "a stale download never re-enables or disables the button");
  assert.doesNotMatch(download, /generalResumeState\.resumeData\.name|generalResumeState\.resumeData, ats_mode/, "the download reads only its own bound result");
});

test("(#611) a lock, Build again and a new result each discard the result and move the download's revision on", () => {
  assert.strictEqual(count(generalSource, "function discardGeneralResult() {"), 1);
  const discard = generalSource.slice(generalSource.indexOf("function discardGeneralResult() {"), generalSource.indexOf("// The approved uncertainty copy"));
  assert.match(discard, /generalResultRevision \+= 1;/);
  assert.match(discard, /generalResumeState\.resumeData = null;/);
  assert.match(discard, /button\.disabled = false;/, "the download button is free again for the new result");
  const again = generalSource.slice(generalSource.indexOf('document.getElementById("general-resume-again-btn")'));
  assert.ok(again.indexOf("discardGeneralResult();") > 0 && again.indexOf("discardGeneralResult();") < again.indexOf("hideAllGeneralResumeStates();"), "Build again discards first");
  const readyAt = generalSource.indexOf('if (outcome === "ready") {');
  assert.ok(generalSource.indexOf("discardGeneralResult();", readyAt) < generalSource.indexOf("generalResumeState.resumeData = body.resume_data;", readyAt), "a new result discards the old one first");
  const startAt = generalSource.indexOf("intent.fingerprint = fingerprint;");
  assert.ok(generalSource.indexOf("discardGeneralResult();", startAt) > startAt && generalSource.indexOf("discardGeneralResult();", startAt) < generalSource.indexOf("hideAllGeneralResumeStates();", startAt), "a new build discards the old result when it starts");
});

test("/me: a check binds only while it is the newest and the page still belongs to its account, for success and for failure", () => {
  assert.match(myUserIdSource, /let myUserIdTicket = 0;/);
  assert.match(myUserIdSource, /const ticket = \+\+myUserIdTicket;/);
  assert.match(myUserIdSource, /ticket === myUserIdTicket/);
  assert.match(myUserIdSource, /currentPageOwnerSub\(\) === ownerAtStart/);
  const readAt = myUserIdSource.indexOf("const me = await res.json();");
  const successGuardAt = myUserIdSource.indexOf("if (!isCurrent()) return;");
  const rebindAt = myUserIdSource.indexOf("CTRequestStatus.setOwner(me.id)");
  assert.ok(readAt > 0 && successGuardAt > readAt && rebindAt > successGuardAt, "the guard runs after the body is read and before any owner write");
  const catchAt = myUserIdSource.indexOf("} catch (err) {");
  const failureGuardAt = myUserIdSource.indexOf("if (!isCurrent()) return; // (#610)", catchAt);
  const clearAt = myUserIdSource.indexOf("CTRequestStatus.clear()", catchAt);
  assert.ok(catchAt > 0 && failureGuardAt > catchAt && clearAt > failureGuardAt, "a late failure is checked before it clears anything");
});

test("the lock and the account change still reach the single lock hook, unchanged by this correction", () => {
  const login = read("login.js");
  assert.match(login, /function announcePageLocked\(\) \{[\s\S]*dispatchEvent\(new Event\("ct:page-locked"\)\)[\s\S]*CTRequestStatus\.clear\(\)/);
  assert.match(login, /function lockPageWithoutReload\(\) \{\s*accountLocked = true;\s*announcePageLocked\(\);/);
});
