// My Career Preferences: the fit rules (pure, run without a browser) and static checks on the card, the job
// comparison block, and the privacy rules (in-memory only, no storage, no network, no logging).
// Synthetic examples only. Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career");
const src = fs.readFileSync(path.join(FRONTEND, "js", "careerPreferences.js"), "utf8");
const html = fs.readFileSync(path.join(FRONTEND, "login.html"), "utf8");
const loginJs = fs.readFileSync(path.join(FRONTEND, "login.js"), "utf8");
const myUserIdJs = fs.readFileSync(path.join(FRONTEND, "js", "myUserId.js"), "utf8");
const jobMatchJs = fs.readFileSync(path.join(FRONTEND, "js", "jobMatch.js"), "utf8");
const css = fs.readFileSync(path.join(FRONTEND, "dashboard-v8.css"), "utf8");

// Load the module with no DOM, the way a bare Node check sees it, and return its pure functions.
const sandbox = {};
vm.runInNewContext(src + "\n;globalThis.api = { cpEmptyPrefs, cpEvaluate, cpPostingFacts, cpHasChoices };", sandbox);
const { cpEmptyPrefs, cpEvaluate, cpPostingFacts, cpHasChoices } = sandbox.api;

function prefs(changes) {
  const p = cpEmptyPrefs();
  for (const [k, v] of Object.entries(changes)) p[k] = v;
  return p;
}
const row = (result, key) => result.rows.find((r) => r.key === key);

test("the module loads with no DOM and exposes its rules", () => {
  assert.strictEqual(typeof cpEvaluate, "function");
  assert.strictEqual(typeof cpPostingFacts, "function");
  assert.strictEqual(typeof cpHasChoices, "function");
});

test("unset preferences change nothing: no choices, no rows", () => {
  const empty = cpEmptyPrefs();
  assert.strictEqual(cpHasChoices(empty), false);
  assert.strictEqual(cpEvaluate(empty, cpPostingFacts("Remote. Overnight travel required. Quota.")).rows.length, 0);
});

test("priorities alone are not a comparison and do not change results", () => {
  const p = cpEmptyPrefs();
  p.priorities = ["stability", "time_at_home"];
  assert.strictEqual(cpHasChoices(p), false);
  assert.strictEqual(cpEvaluate(p, cpPostingFacts("Overnight travel required.")).rows.length, 0);
});

test("strong skills but required overnight travel: the overnight row conflicts with a must-have of no overnights", () => {
  const p = prefs({ overnight: { value: "none", level: "must" } });
  const facts = cpPostingFacts("Program Manager. Overnight travel required up to 3 nights a month.");
  // The skills evidence is not an input here: fit is never offset by skills.
  const result = cpEvaluate(p, facts);
  assert.strictEqual(facts.overnight, "mentioned");
  const r = row(result, "overnight");
  assert.strictEqual(r.status, "conflict");
  assert.strictEqual(r.level, "must");
  assert.match(r.detail, /Conflicts with your must-have/);
  assert.strictEqual(result.rows[0].status, "conflict", "conflicts are listed first");
  assert.strictEqual(result.summary.conflicts, 1);
});

test("remote with travel unspecified: location meets, travel stays unknown (remote never implies no travel)", () => {
  const p = prefs({
    location: { value: "remote", level: "must" },
    travel: { value: "little", level: "must" },
  });
  const facts = cpPostingFacts("Fully remote customer success role. Start in January.");
  assert.strictEqual(facts.location, "remote");
  assert.strictEqual(facts.travel, null);
  const result = cpEvaluate(p, facts);
  assert.strictEqual(row(result, "location").status, "meets");
  assert.strictEqual(row(result, "travel").status, "unknown");
  assert.match(row(result, "travel").detail, /does not say how often/);
});

test("local-only travel: a stated 30% travel conflicts with little travel, and does not establish nights away", () => {
  const p = prefs({
    travel: { value: "little", level: "must" },
    overnight: { value: "none", level: "must" },
  });
  const facts = cpPostingFacts("Field coordinator. Requires 30% travel within the metro area.");
  assert.strictEqual(facts.travel_percent, 30);
  assert.strictEqual(facts.overnight, null, "a percentage never sets overnight trips");
  const result = cpEvaluate(p, facts);
  assert.strictEqual(row(result, "travel").status, "conflict");
  assert.match(row(result, "travel").detail, /30% travel/);
  assert.match(row(result, "travel").detail, /not the same as nights away/);
  assert.strictEqual(row(result, "overnight").status, "unknown");
});

test("posting that says no overnight trips meets a must-have of no overnights", () => {
  const p = prefs({ overnight: { value: "none", level: "must" } });
  const result = cpEvaluate(p, cpPostingFacts("Local role. No overnight travel."));
  assert.strictEqual(row(result, "overnight").status, "meets");
});

test("sales support without quota meets a move-away-from-sales preference; explicit revenue ownership conflicts", () => {
  const away = prefs({ work: { selling: { direction: "away", level: "must" } } });
  const supportFacts = cpPostingFacts("Sales support analyst. No quota. Helps the team with proposals.");
  assert.strictEqual(supportFacts.work.selling, false);
  assert.strictEqual(row(cpEvaluate(away, supportFacts), "work-selling").status, "meets");

  const ownerFacts = cpPostingFacts("Account executive who owns revenue targets and a quota of $1.2M.");
  assert.strictEqual(ownerFacts.work.selling, true);
  const owner = cpEvaluate(away, ownerFacts);
  assert.strictEqual(row(owner, "work-selling").status, "conflict");
  assert.strictEqual(owner.rows[0].key, "work-selling");
});

test("a work item the posting never mentions is unknown, not a match", () => {
  const keep = prefs({ work: { people: { direction: "keep", level: "preferred" } } });
  const r = row(cpEvaluate(keep, cpPostingFacts("Data entry specialist.")), "work-people");
  assert.strictEqual(r.status, "unknown");
  assert.strictEqual(r.level, "preferred");
});

test("changing one preference changes only its own row", () => {
  const facts = cpPostingFacts("Travel 30% of the time. Hybrid role.");
  const before = cpEvaluate(prefs({
    travel: { value: "little", level: "must" },
    location: { value: "hybrid", level: "preferred" },
  }), facts);
  const after = cpEvaluate(prefs({
    travel: { value: "regular", level: "must" },
    location: { value: "hybrid", level: "preferred" },
  }), facts);
  assert.strictEqual(row(before, "travel").status, "conflict");
  assert.strictEqual(row(after, "travel").status, "meets");
  assert.strictEqual(row(before, "location").status, row(after, "location").status);
  assert.strictEqual(row(after, "location").status, "meets");
});

test("a posting that names both remote and on-site is not read as one setting (unknown, not a guess)", () => {
  const facts = cpPostingFacts("Remote-friendly, with on-site days as needed.");
  assert.strictEqual(facts.location, null);
  const r = row(cpEvaluate(prefs({ location: { value: "remote", level: "must" } }), facts), "location");
  assert.strictEqual(r.status, "unknown");
});

test("the schedule preference reads only explicit hours", () => {
  const flex = prefs({ schedule: { value: "flexible", level: "preferred" } });
  assert.strictEqual(row(cpEvaluate(flex, cpPostingFacts("Rotating shifts including weekends.")), "schedule").status, "conflict");
  assert.strictEqual(row(cpEvaluate(flex, cpPostingFacts("Flexible hours, mostly weekdays.")), "schedule").status, "meets");
  assert.strictEqual(row(cpEvaluate(flex, cpPostingFacts("Team lead role.")), "schedule").status, "unknown");
});

test("every row that is not stated carries a question to ask the employer", () => {
  const p = prefs({
    travel: { value: "little", level: "must" },
    overnight: { value: "none", level: "must" },
  });
  const result = cpEvaluate(p, cpPostingFacts("Community program lead."));
  for (const r of result.rows) {
    assert.strictEqual(r.status, "unknown");
    assert.ok(r.ask && r.ask.endsWith("?"), "question to ask the employer: " + r.label);
  }
});

test("the card, the comparison block, and the page hooks are present in the markup and scripts", () => {
  assert.match(html, /<h2 id="career-prefs-heading" tabindex="-1">My Career Preferences<\/h2>/);
  assert.match(html, /What would you like your next job to make possible for you\?/);
  assert.match(html, /id="career-prefs-edit-btn"[^>]*aria-expanded="false"/);
  assert.match(html, /id="career-prefs-clear-btn"/);
  assert.match(html, /id="career-prefs-summary" aria-live="polite"/);
  assert.match(html, /id="career-fit-block" class="cp-fit" hidden/);
  assert.match(html, /<script src="js\/careerPreferences\.js"><\/script>/);
  assert.match(html, /temporary/);
  // the comparison block is kept apart from the existing Job Fit block
  assert.ok(html.indexOf('id="job-fit-block"') < html.indexOf('id="career-fit-block"'));
  assert.match(jobMatchJs, /cpRenderJobComparison\(jobState\.jobDescription\)/);
  assert.match(loginJs, /careerPrefsApi\.reset\(\)/);
  assert.match(myUserIdJs, /careerPrefsApi\.setOwner\(me\.id\)/);
});

test("the module keeps choices in memory only: no storage, no network, no logging, nothing in URLs", () => {
  assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB|document\.cookie/);
  assert.doesNotMatch(src, /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|navigator\.|import\(/);
  assert.doesNotMatch(src, /console\./);
  assert.doesNotMatch(src, /location\.(search|hash|href)|history\.(push|replace)State|URLSearchParams/);
});

test("the choices clear on account change, sign-out, and restored history", () => {
  assert.match(src, /window\.addEventListener\("pageshow", \(e\) => \{ if \(e\.persisted\) cpReset\(\); \}\)/);
  assert.match(src, /if \(cpOwnerId !== null && id !== cpOwnerId\) cpReset\(\)/);
  assert.match(loginJs, /function showLoginForm\(message\) \{\n  if \(window\.careerPrefsApi\) window\.careerPrefsApi\.reset\(\);/);
});

test("the comparison block shows nothing when nothing is chosen, and keeps the skills evidence separate", () => {
  assert.match(src, /if \(!window\.careerPrefsApi\.hasChoices\(\)\) return;/);
  assert.match(src, /if \(!result\.rows\.length\) return;/);
  assert.doesNotMatch(src, /score|rank|disqualif/i, "no score, ranking, or automatic disqualification");
});

test("the card and the comparison use plain labels, text content only, and phone-width layout", () => {
  assert.match(src, /createElement\("legend"\)/);
  assert.doesNotMatch(src, /innerHTML/);
  assert.match(css, /@media \(max-width: 420px\)/);
  assert.doesNotMatch(css.slice(css.indexOf("My Career Preferences (dashboard")), /(?<![-\w])width:\s*\d{3,}px/);
});

test("a fictional military communications posting: hybrid against a must-have of remote, overnight field travel against no overnights, weekday hours fit", () => {
  // Synthetic and invented for this test. It is not a real job, employer, unit or person.
  const p = prefs({
    location: { value: "remote", level: "must" },
    overnight: { value: "none", level: "must" },
    schedule: { value: "weekdays", level: "preferred" },
  });
  const posting = "Communications Specialist (fictional example). Hybrid role supporting a unit's radio and signal networks. " +
    "Monday to Friday schedule. Overnight travel to field sites may be required for exercises.";
  const result = cpEvaluate(p, cpPostingFacts(posting));
  assert.strictEqual(row(result, "location").status, "conflict");
  assert.strictEqual(row(result, "overnight").status, "conflict");
  assert.strictEqual(row(result, "schedule").status, "meets");
  assert.strictEqual(result.summary.conflicts, 2);
  assert.strictEqual(cpHasChoices(p), true);
});

test("the editor is a real form, so Save my choices submits it (a div would never fire submit)", () => {
  assert.match(html, /<form id="career-prefs-form"[^>]*><\/form>/);
  assert.match(src, /cpEl\.form\.addEventListener\("submit"/);
  assert.match(html, /<button type="button" id="career-prefs-edit-btn"/);
});

// Issue #495: a negated posting phrase must not be read as the thing it negates. Synthetic postings only.
test("'Remote work is not available' is not read as a remote posting (unknown, never a match for a remote must-have)", () => {
  const facts = cpPostingFacts("Customer support lead. Remote work is not available for this team.");
  assert.strictEqual(facts.location, null);
  const r = row(cpEvaluate(prefs({ location: { value: "remote", level: "must" } }), facts), "location");
  assert.strictEqual(r.status, "unknown");
  assert.match(r.detail, /does not say whether this job is remote/);
});

test("'No weekend work required' is not read as evenings or weekends (unknown, never a false conflict with weekday hours)", () => {
  const facts = cpPostingFacts("Operations analyst. No weekend work required.");
  assert.strictEqual(facts.schedule, null);
  const r = row(cpEvaluate(prefs({ schedule: { value: "weekdays", level: "must" } }), facts), "schedule");
  assert.strictEqual(r.status, "unknown");
});

test("'No quota, but responsible for revenue targets' is not read as sales work to move away from (unknown)", () => {
  const facts = cpPostingFacts("Account manager. No quota, but responsible for revenue targets.");
  assert.strictEqual(facts.work.selling, null);
  const r = row(cpEvaluate(prefs({ work: { selling: { direction: "away", level: "must" } } }), facts), "work-selling");
  assert.strictEqual(r.status, "unknown");
});

test("a negated location phrase is dropped, but a positive mention of the same kind still counts", () => {
  assert.strictEqual(cpPostingFacts("Remote work is available. No on-site requirement.").location, "remote");
  assert.strictEqual(cpPostingFacts("Not a remote role. On-site in our downtown office.").location, "onsite");
  assert.strictEqual(cpPostingFacts("Hybrid role. No remote work.").location, "hybrid");
  assert.strictEqual(cpPostingFacts("Fully remote customer success role.").location, "remote");
  // "not only" is a positive idiom: remote and on-site are both named, so the location stays unknown.
  assert.strictEqual(cpPostingFacts("Not only remote, but also on-site.").location, null);
  // A negation after a conjunction negates only the term it touches; the positive term before it is kept.
  assert.strictEqual(cpPostingFacts("Remote and not on-site.").location, "remote");
  assert.strictEqual(cpPostingFacts("Remote work available not on-site.").location, "remote");
  assert.strictEqual(cpPostingFacts("On-site and not remote.").location, "onsite");
  // Existing rule kept: naming both remote and on-site is not read as one setting.
  assert.strictEqual(cpPostingFacts("Remote-friendly, with on-site days as needed.").location, null);
});

test("a negated weekend or evening phrase is dropped, but a positive one still reads as evenings or weekends", () => {
  assert.strictEqual(cpPostingFacts("Weekend shifts required, remote role.").schedule, "evenings_weekends");
  assert.strictEqual(cpPostingFacts("Evenings or weekends are fine.").schedule, "evenings_weekends");
  assert.strictEqual(cpPostingFacts("Weekend work is not required.").schedule, null);
  assert.strictEqual(cpPostingFacts("Remote role with no weekend work. Monday to Friday.").schedule, "weekdays");
  // A negated list is removed as a whole, including the second term.
  assert.strictEqual(cpPostingFacts("No evenings or weekends.").schedule, null);
  assert.strictEqual(cpPostingFacts("Weekends or evenings are not required.").schedule, null);
  assert.strictEqual(cpPostingFacts("No evenings, weekends, or holidays. Monday to Friday.").schedule, "weekdays");
});

test("a negated list of locations is removed as a whole ('No remote or hybrid work' is not hybrid)", () => {
  assert.strictEqual(cpPostingFacts("No remote or hybrid work. On-site team.").location, "onsite");
  assert.strictEqual(cpPostingFacts("No remote or hybrid work.").location, null);
  assert.strictEqual(cpPostingFacts("Remote or hybrid, your choice.").location, null);
});

test("a quota stated without a negation still reads as sales work; 'No quota' alone still reads as no sales work", () => {
  assert.strictEqual(cpPostingFacts("Quota-carrying account executive.").work.selling, true);
  assert.strictEqual(cpPostingFacts("No quota. Sales support analyst.").work.selling, false);
});

// Issue #499: remaining interpretation corrections. Conservative explicit evidence only; when wording is unclear or
// contradictory the row stays unknown. Synthetic postings only.
test("#499 schedule: negated shift phrases are not evenings or weekends (unknown, never a false conflict)", () => {
  for (const text of ["No rotating shifts.", "Weekend work, not required.", "No shift work.",
    "Rotating shifts are not required.", "No rotating shifts or weekends."]) {
    const facts = cpPostingFacts(text);
    assert.strictEqual(facts.schedule, null, text);
    assert.strictEqual(row(cpEvaluate(prefs({ schedule: { value: "flexible", level: "must" } }), facts), "schedule").status, "unknown", text);
  }
});

test("#499 schedule positive controls: explicit weekday, flexible, rotating and weekend phrases still read", () => {
  assert.strictEqual(cpPostingFacts("Monday to Friday. No weekend work.").schedule, "weekdays");
  assert.strictEqual(cpPostingFacts("Flexible hours. No evenings.").schedule, "flexible");
  assert.strictEqual(cpPostingFacts("Rotating shifts.").schedule, "evenings_weekends");
  assert.strictEqual(cpPostingFacts("Weekend shifts required.").schedule, "evenings_weekends");
});

test("#499 sales: 'No sales targets' is no sales work; with revenue targets it is unknown", () => {
  assert.strictEqual(cpPostingFacts("No sales targets.").work.selling, false);
  assert.strictEqual(cpPostingFacts("No sales targets, but revenue targets apply.").work.selling, null);
  assert.strictEqual(cpPostingFacts("Sales targets apply.").work.selling, true);
  assert.strictEqual(cpPostingFacts("No quota.").work.selling, false);
  assert.strictEqual(cpPostingFacts("No quota, but responsible for revenue targets.").work.selling, null);
});

test("#499 overnight: 'not required' is not a required overnight trip; mixed statements are unknown, never a match", () => {
  assert.strictEqual(cpPostingFacts("Overnight travel is not required.").overnight, "not_required");
  // A none preference cannot be confirmed from "not required" alone: unknown, not a match.
  const noneRow = row(cpEvaluate(prefs({ overnight: { value: "none", level: "must" } }),
    cpPostingFacts("Overnight travel is not required.")), "overnight");
  assert.strictEqual(noneRow.status, "unknown");
  // An occasional-overnights tolerance is satisfied when nothing is required.
  const occRow = row(cpEvaluate(prefs({ overnight: { value: "occasional", level: "preferred" } }),
    cpPostingFacts("Overnight travel is not required.")), "overnight");
  assert.strictEqual(occRow.status, "meets");
  const mixed = cpPostingFacts("No overnight travel, but overnight trips are required during training.");
  assert.strictEqual(mixed.overnight, "mixed");
  const mixedRow = row(cpEvaluate(prefs({ overnight: { value: "none", level: "must" } }), mixed), "overnight");
  assert.strictEqual(mixedRow.status, "unknown");
  assert.match(mixedRow.detail, /both/);
});

test("#499 overnight positive controls: no overnight trips meets a none preference; required trips are mentioned", () => {
  assert.strictEqual(cpPostingFacts("No overnight trips.").overnight, "none");
  assert.strictEqual(row(cpEvaluate(prefs({ overnight: { value: "none", level: "must" } }),
    cpPostingFacts("No overnight trips.")), "overnight").status, "meets");
  assert.strictEqual(cpPostingFacts("Overnight trips required.").overnight, "mentioned");
});

test("#499 travel: an impossible percentage or a hedged 'up to' percentage is unknown, not a travel level", () => {
  assert.strictEqual(cpPostingFacts("Travel: 120%.").travel, null);
  assert.strictEqual(cpPostingFacts("Travel is not required; up to 25% travel may be optional.").travel, null);
  const hedged = row(cpEvaluate(prefs({ travel: { value: "little", level: "must" } }),
    cpPostingFacts("Travel is not required; up to 25% travel may be optional.")), "travel");
  assert.strictEqual(hedged.status, "unknown");
  assert.strictEqual(row(cpEvaluate(prefs({ travel: { value: "little", level: "must" } }), cpPostingFacts("Travel: 120%.")), "travel").status, "unknown");
});

test("#499 travel positive controls: explicit 0, 25 and 80 percent still read as travel levels", () => {
  assert.strictEqual(cpPostingFacts("Travel 0%.").travel, "little");
  assert.strictEqual(cpPostingFacts("Requires 25% travel.").travel, "regular");
  assert.strictEqual(cpPostingFacts("Requires 80% travel.").travel, "frequent");
});

test("#499 location: a remote or on-site word that names a task is not a work arrangement (unknown)", () => {
  assert.strictEqual(cpPostingFacts("Remote monitoring required.").location, null);
  assert.strictEqual(cpPostingFacts("On-site equipment maintenance.").location, null);
  const r = row(cpEvaluate(prefs({ location: { value: "remote", level: "must" } }), cpPostingFacts("Remote monitoring required.")), "location");
  assert.strictEqual(r.status, "unknown");
});

test("#499 location positive controls: explicit hybrid, remote and on-site arrangements still read", () => {
  assert.strictEqual(cpPostingFacts("Hybrid role.").location, "hybrid");
  assert.strictEqual(cpPostingFacts("Remote role.").location, "remote");
  assert.strictEqual(cpPostingFacts("Fully remote.").location, "remote");
  assert.strictEqual(cpPostingFacts("Remote work is available.").location, "remote");
  assert.strictEqual(cpPostingFacts("On-site in our downtown office.").location, "onsite");
  assert.strictEqual(cpPostingFacts("No remote work.").location, null);
});

test("#499 sales: a joined negated list ('No quota or sales targets') is no sales work; a mixed list stays unknown", () => {
  assert.strictEqual(cpPostingFacts("No quota or sales targets.").work.selling, false);
  assert.strictEqual(cpPostingFacts("No sales targets, no quota.").work.selling, false);
  assert.strictEqual(cpPostingFacts("No quota or sales targets, but revenue ownership applies.").work.selling, null);
  assert.strictEqual(cpPostingFacts("No quota, but responsible for revenue targets.").work.selling, null);
});
