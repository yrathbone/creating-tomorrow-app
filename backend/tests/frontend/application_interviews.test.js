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

test("the card shows the first interview still to come, else the most recent one", () => {
  const sb = load();
  const held = [
    { scheduled_on: "2026-12-20", scheduled_time: "10:00" },
    { scheduled_on: "2026-12-02", scheduled_time: "09:00" },
    { scheduled_on: "2026-12-09", scheduled_time: "14:30" },
  ];
  assert.strictEqual(sb.nextInterview(held, "2026-12-05").scheduled_on, "2026-12-09");
  assert.strictEqual(sb.nextInterview(held, "2027-01-15").scheduled_on, "2026-12-20");
  assert.strictEqual(sb.nextInterview([], "2026-12-05"), null);
});

test("the Interviews box opens at Interview and stays while any interview is held", () => {
  assert.match(source, /if \(entry\.status === "interview" \|\| \(entry\.interviews \|\| \[\]\)\.length\) extra\.push\(buildInterviewBox\(entry\)\)/);
});

test("adding an interview posts its date, time and optional notes to the application, then reloads the list", () => {
  assert.match(source, /"\/api\/career\/applications\/" \+ entry\.id \+ "\/interviews", \{\s*method: "POST"/);
  assert.match(source, /JSON\.stringify\(\{ scheduled_on: dateInput\.value, scheduled_time: timeInput\.value, notes: notesInput\.value\.trim\(\) \|\| null \}\)/);
  assert.match(source, /Please enter the date and time of the interview\./);
});

test("removing an interview asks first and calls its own address", () => {
  assert.match(source, /window\.confirm\("Remove this interview\?"\)/);
  assert.match(source, /"\/api\/career\/applications\/" \+ entry\.id \+ "\/interviews\/" \+ interview\.id, \{ method: "DELETE" \}/);
});

test("the date and time inputs and the add button meet the 44px tap height", () => {
  assert.match(css, /\.application-interview-form input \{ min-height: 44px; \}/);
  assert.match(css, /\.application-interview-form button \{ min-height: 44px; \}/);
});
