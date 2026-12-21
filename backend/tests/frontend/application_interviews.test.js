// Application tracker: the Interviews box. The pure helpers run in a bare VM (the real applications.js), and the card's wiring
// is pinned against the source, since the page itself needs a signed-in dashboard.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend", "career");
const source = fs.readFileSync(path.join(FRONTEND, "js", "applications.js"), "utf8");
const css = fs.readFileSync(path.join(FRONTEND, "dashboard-v8.css"), "utf8");

function load() {
  const sandbox = {
    document: { getElementById: () => null },
    window: { alert() {}, confirm: () => true },
    authedFetch: async () => ({ ok: true, json: async () => [] }),
    formatErrorDetail: (d, fallback) => fallback,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return sandbox;
}

test("an interview reads as day, time and am/pm, from the stored date and 24-hour time", () => {
  const sb = load();
  const morning = sb.formatInterviewWhen("2026-12-02", "09:00");
  const afternoon = sb.formatInterviewWhen("2026-12-09", "14:30");
  const midnight = sb.formatInterviewWhen("2026-12-09", "00:05");
  assert.match(morning, /2026/);
  assert.match(morning, /9:00 am$/);
  assert.match(afternoon, /2:30 pm$/);
  assert.match(midnight, /12:05 am$/);
});

test("a date or time that cannot be read is shown as stored, never guessed at", () => {
  const sb = load();
  assert.strictEqual(sb.formatInterviewWhen("someday", "10:00"), "someday 10:00");
  assert.strictEqual(sb.formatInterviewWhen("2026-12-02", ""), "2026-12-02");
});

test("the Upcoming interviews box stays hidden until the Interviews tile opens it, and the tile is not the Application Tracking panel", () => {
  const login = fs.readFileSync(path.join(FRONTEND, "login.js"), "utf8");
  const css = fs.readFileSync(path.join(FRONTEND, "dashboard-v8.css"), "utf8");
  assert.match(login, /\{ key: "interviews", number: interviewCount,/);
  assert.ok(!/key: "interviews", panel: "applications"/.test(login), "the Interviews tile no longer opens Application Tracking");
  assert.match(css, /body\.chrome-v6\.dashboard-v4 \.interviews-card\[hidden\] \{ display: none; \}/);
});

test("a round that cannot be saved reports the server's reason, or the status it answered with", () => {
  const sb = load();
  const res = { status: 500 };
  assert.strictEqual(sb.interviewSaveMessage(res, {}, "Couldn’t add that interview."), "Couldn’t add that interview. (the server answered 500)");
  assert.strictEqual(sb.interviewSaveMessage({}, {}, "Couldn’t add that interview."), "Couldn’t add that interview. (the server answered an error)");
});

test("rounds already past are listed most recent first, apart from the ones still to come", () => {
  const sb = load();
  const held = [
    { scheduled_on: "2026-12-02", scheduled_time: "09:00" },
    { scheduled_on: "2026-11-20", scheduled_time: "14:00" },
    { scheduled_on: "2026-12-09", scheduled_time: "14:30" },
    { scheduled_on: "someday", scheduled_time: "10:00" },
  ];
  const now = new Date("2026-12-05T00:00:00");
  const past = sb.previousInterviews(held, now).map((i) => i.scheduled_on + " " + i.scheduled_time);
  assert.deepStrictEqual(past, ["2026-12-02 09:00", "2026-11-20 14:00"]);
  const upcoming = sb.upcomingInterviews(held, now).map((i) => i.scheduled_on + " " + i.scheduled_time);
  assert.deepStrictEqual(upcoming, ["2026-12-09 14:30"]);
});

test("the Upcoming box lists the past rounds under a Previous interviews heading", () => {
  assert.match(source, /function pastInterviewRows\(\)/);
  assert.match(source, /head\.textContent = "Previous";/);
  assert.match(source, /previous\.append\(head, pastList\);/);
});

test("setting a status to Interview opens the round form on that card straight away, with no question first", () => {
  assert.ok(!source.includes("shouldPromptForInterview"), "the status question is gone");
  assert.ok(!source.includes("Add an interview to your tracker?"), "the status question text is gone");
  assert.ok(!source.includes("function buildInterviewPrompt"), "the status question builder is gone");
  assert.match(source, /const opensRoundForm = statusSelect\.value === "interview" && entry\.status !== "interview";/);
  assert.match(source, /await saveApplication\(entry, \{ status: statusSelect\.value \}\);\s*if \(opensRoundForm\) \{\s*interviewWidget = \{ id: entry\.id \};\s*renderApplications\(\);/);
  assert.match(source, /function buildInterviewWidget\(entry\)/);
});

test("the Interview button opens the round form directly; the Did you get an interview? question is gone", () => {
  assert.ok(!source.includes("Did you get an interview?"), "the Yes/No question is gone");
  assert.ok(!source.includes("application-interview-ask"), "its markup is gone");
  assert.match(source, /interviewWidget = interviewWidget && interviewWidget\.id === entry\.id \? null : \{ id: entry\.id \};/);
});

test("a job scan finds its tracked application by the scan it came from, and only then", () => {
  const sb = load();
  const apps = [{ id: 1, scan_history_id: 7 }, { id: 2, scan_history_id: null }];
  assert.strictEqual(sb.applicationForScan(apps, 7).id, 1);
  assert.strictEqual(sb.applicationForScan(apps, 8), null);
  assert.strictEqual(sb.applicationForScan(undefined, 7), null);
});

test("the Interview widget and the Upcoming add form open and close with their button, and close again after a save", () => {
  assert.match(source, /let interviewWidget = null;/);
  assert.match(source, /function buildRoundForm\(entry, onSaved\)/);
  assert.match(source, /interviewWidget = null;\s*await loadApplications\(\);/);
  assert.match(source, /form\.hidden = !upcomingAddOpen;/);
  assert.match(source, /toggle\.textContent = upcomingAddOpen \? "Close" : "\+ Add an interview";/);
  assert.match(source, /form\.reset\(\);\s*upcomingAddOpen = false;/);
});

test("a job comparison offers Did you apply? until it is in the tracker, then says it is", () => {
  const history = fs.readFileSync(path.join(FRONTEND, "js", "history.js"), "utf8");
  assert.match(history, /canOfferApply\(entry\) \? \[visualButton\(applyScanOpen === entry\.id \? "Close" : "Did you apply\?"/);
  assert.match(history, /!applicationForScan\(allApplications, entry\.id\)/);
  assert.match(history, /trackedApplicationFor\(entry\) \? \[inTrackerButton\(\)\] : \[\]/);
  assert.match(history, /visualButton\("In your tracker", "btn-secondary"/);
  assert.match(history, /"Next interview: " \+ formatInterviewWhen/);
  assert.match(history, /scan_history_id: entry\.id,\s*resume_version_id: resume \? resume\.id : null/);
});

test("Upcoming sits on the left and Previous on the right, with a line between; it stacks on a phone", () => {
  assert.match(source, /list\.classList\.add\("has-previous"\);/);
  assert.match(source, /previous\.className = "interview-col interview-col-previous";/);
  const css = fs.readFileSync(path.join(FRONTEND, "dashboard-v8.css"), "utf8");
  assert.match(css, /@media \(min-width: 720px\) \{/);
  assert.match(css, /#interview-list\.has-previous \{ grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\);/);
  assert.match(css, /\.interview-col-previous \{ border-top: 0; padding-top: 0; border-left: 1px solid var\(--v4-line\);/);
});

test("the box is headed Interviews, centred above the two columns", () => {
  const html = fs.readFileSync(path.join(FRONTEND, "login.html"), "utf8");
  assert.match(html, /<div class="dashboard-card-header"><h2>Interviews<\/h2><\/div>/);
  const css = fs.readFileSync(path.join(FRONTEND, "dashboard-v8.css"), "utf8");
  assert.match(css, /\.interviews-card \.dashboard-card-header \{ justify-content: center; text-align: center; \}/);
});

test("the box shows a 30-day calendar under the two columns, with a dot on each day that has an upcoming round", () => {
  assert.match(source, /function buildInterviewCalendar\(rows, today\)/);
  assert.match(source, /"Next 30 days, " \+ shortDate\(first\) \+ " to " \+ shortDate\(last\)/);
  assert.match(source, /list\.appendChild\(buildInterviewCalendar\(rows, new Date\(\)\)\);/);
  assert.match(source, /cell\.className = "interview-calendar-day";/);
  assert.match(source, /"Upcoming round"/);
  const css = fs.readFileSync(path.join(FRONTEND, "dashboard-v8.css"), "utf8");
  assert.match(css, /\.interview-calendar \{ grid-column: 1 \/ -1;/);
});

test("the card shows the next interview still to come, and none once they have all passed", () => {
  const sb = load();
  const held = [
    { scheduled_on: "2026-12-20", scheduled_time: "10:00" },
    { scheduled_on: "2026-12-02", scheduled_time: "09:00" },
    { scheduled_on: "2026-12-09", scheduled_time: "14:30" },
  ];
  assert.strictEqual(sb.nextInterview(held, new Date("2026-12-05T00:00:00")).scheduled_on, "2026-12-09");
  assert.strictEqual(sb.nextInterview(held, new Date("2026-12-10T00:00:00")).scheduled_on, "2026-12-20");
  assert.strictEqual(sb.nextInterview(held, new Date("2027-01-15T00:00:00")), null);
  assert.strictEqual(sb.nextInterview([], new Date("2026-12-05T00:00:00")), null);
});

test("only the interviews still to come are listed, soonest first; a round whose date cannot be read is left out", () => {
  const sb = load();
  const held = [
    { scheduled_on: "2026-12-20", scheduled_time: "10:00" },
    { scheduled_on: "2026-12-02", scheduled_time: "09:00" },
    { scheduled_on: "2026-12-09", scheduled_time: "14:30" },
    { scheduled_on: "someday", scheduled_time: "10:00" },
  ];
  const listed = sb.upcomingInterviews(held, new Date("2026-12-05T00:00:00")).map((i) => i.scheduled_on + " " + i.scheduled_time);
  assert.deepStrictEqual(listed, ["2026-12-09 14:30", "2026-12-20 10:00"]);
});

test("the Upcoming interviews box is its own card under My job search, not inside an application card", () => {
  const html = fs.readFileSync(path.join(FRONTEND, "login.html"), "utf8");
  assert.match(html, /<div class="card span-2 interviews-card snapshot-panel" id="panel-interviews" hidden>/);
  assert.match(html, /<div id="interview-list" aria-live="polite"><\/div>/);
  assert.ok(html.indexOf('id="panel-interviews"') < html.indexOf('id="tools-card"'), "the box sits above Your Tools");
  assert.ok(!source.includes("buildInterviewBox(entry)"), "application cards no longer carry an interview box");
  assert.match(source, /renderUpcomingInterviews\(\);/);
});

test("adding an interview posts its date, time and optional notes to the application, then reloads the list", () => {
  assert.match(source, /"\/api\/career\/applications\/" \+ app\.id \+ "\/interviews", \{\s*method: "POST"/);
  assert.match(source, /interviewer: whoField\.querySelector\("input"\)\.value\.trim\(\) \|\| null/);
  assert.match(source, /Please enter the date and time of the interview\./);
});

test("cancelling an interview asks first and calls its own address; changing its time saves with a PUT to that address", () => {
  assert.match(source, /window\.confirm\("Cancel this interview\?/);
  assert.match(source, /method: "PUT"/);
  assert.match(source, /"\/api\/career\/applications\/" \+ app\.id \+ "\/interviews\/" \+ interview\.id, \{\s*method: "PUT"/);
  assert.match(source, /"\/api\/career\/applications\/" \+ app\.id \+ "\/interviews\/" \+ interview\.id, \{ method: "DELETE" \}/);
});

test("the date and time inputs and the add button meet the 44px tap height", () => {
  assert.match(css, /\.application-interview-form input \{ min-height: 44px; \}/);
  assert.match(css, /\.application-interview-form button \{ min-height: 44px; \}/);
});

// Founder direction CT-DECISION-2026-12-05-PRIVACY-01: a minimisation hint under every "Who with" box.
function fakeElement(tag) {
  return {
    tag, children: [], attrs: {}, className: "", id: "", textContent: "", value: "",
    appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = v; },
    querySelector(sel) { return this.children.find((c) => c.tag === sel.replace(/\[.*$/, "")) || null; },
  };
}

test("the Who with box carries a hint that the screen reader reads with it", () => {
  const sb = load();
  sb.document.createElement = fakeElement;
  const field = sb.interviewField("Who with", "text", "interview-who", "", "Optional. A first name or job title is enough.");
  const input = field.children.find((c) => c.tag === "input");
  const hint = field.children.find((c) => c.tag === "span");
  assert.strictEqual(hint.textContent, "Optional. A first name or job title is enough.");
  assert.strictEqual(input.attrs["aria-describedby"], hint.id);
  const second = sb.interviewField("Who with", "text", "interview-who", "", "Optional. A first name or job title is enough.");
  assert.notStrictEqual(second.children.find((c) => c.tag === "span").id, hint.id, "each hint id is unique on the page");
});

test("fields without a hint stay exactly as they were", () => {
  const sb = load();
  sb.document.createElement = fakeElement;
  const field = sb.interviewField("Notes", "text", "interview-notes", "");
  assert.strictEqual(field.children.length, 1);
  assert.strictEqual(field.children[0].attrs["aria-describedby"], undefined);
});

test("all three Who with boxes (add, inline round, change time) pass the hint, and the hint text is the agreed one", () => {
  assert.match(source, /const WHO_WITH_HINT = "Optional. A first name or job title is enough.";/);
  const calls = source.match(/interviewField\("Who with"[^)]*\)/g) || [];
  assert.strictEqual(calls.length, 3);
  for (const c of calls) assert.match(c, /WHO_WITH_HINT\)$/);
});
