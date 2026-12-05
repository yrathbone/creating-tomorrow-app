// Application tracker: jobs the candidate says they applied for, with a status
// they come back and update. The app can't know when someone applies, so every
// entry is added by them: one click from the finished-resume screen
// (jobMatch.js calls addApplication) or by hand in the Applications tile.
// Relies on authedFetch()/formatErrorDetail()/updateDashboardSummary() from
// login.js. If the server's applications table doesn't exist yet (the database
// step hasn't been run), the page keeps working and the panel says so.

let allApplications = [];
let applicationsUnavailable = false;

const APPLICATION_STATUS_LABELS = {
  applied: "Applied, waiting",
  no_response: "No response",
  interview: "Interview",
  rejected: "Rejected",
  offer: "Offer",
};

// The board view: one column per status, in the order a search usually moves.
const APPLICATION_BOARD_COLUMNS = ["applied", "interview", "offer", "no_response", "rejected"];

// Pure helper (unit-tested): { status: [entries...] } with every column present, newest first.
function groupApplicationsByStatus(apps) {
  const groups = {};
  for (const status of APPLICATION_BOARD_COLUMNS) groups[status] = [];
  for (const entry of apps || []) {
    const status = groups[entry.status] ? entry.status : "applied";
    groups[status].push(entry);
  }
  for (const status of APPLICATION_BOARD_COLUMNS) {
    groups[status].sort((a, b) => String(b.applied_on || "").localeCompare(String(a.applied_on || "")));
  }
  return groups;
}

// How an application card looks (pure, unit-tested): colour by status, a short "days" badge.
const APPLICATION_TONES = { applied: "good", interview: "fair", offer: "strong", no_response: "neutral", rejected: "low" };

function applicationCardInfo(entry, now) {
  const status = APPLICATION_TONES[entry.status] ? entry.status : "applied";
  const then = new Date((entry.applied_on || "") + "T00:00:00");
  const days = isNaN(then) ? null : Math.floor(((now || Date.now()) - then.getTime()) / 86400000);
  return {
    tone: APPLICATION_TONES[status],
    typeLabel: APPLICATION_STATUS_LABELS[status],
    badge: days === null || days < 0 ? "" : days === 0 ? "Today" : days + (days === 1 ? " day" : " days"),
    days,
    stale: status === "applied" && days !== null && days >= 14,
  };
}

// Pure helper (unit-tested): "Tue, 2 Dec 2026, 9:30 am" from a stored YYYY-MM-DD date and 24-hour HH:MM time.
// Anything it cannot read is shown as it was stored rather than guessed at.
function formatInterviewWhen(scheduledOn, scheduledTime) {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(scheduledOn || "");
  const t = /^(\d{2}):(\d{2})$/.exec(scheduledTime || "");
  if (!d || !t) return [scheduledOn, scheduledTime].filter(Boolean).join(" ");
  const when = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  if (isNaN(when.getTime())) return [scheduledOn, scheduledTime].filter(Boolean).join(" ");
  const day = when.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const hour = when.getHours() % 12 || 12;
  return day + ", " + hour + ":" + t[2] + " " + (when.getHours() < 12 ? "am" : "pm");
}

// Pure helper (unit-tested): when an interview starts, as a local Date, or null when its stored date or time cannot be read.
function interviewStartsAt(interview) {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec((interview && interview.scheduled_on) || "");
  const t = /^(\d{2}):(\d{2})$/.exec((interview && interview.scheduled_time) || "");
  if (!d || !t) return null;
  const when = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  return isNaN(when.getTime()) ? null : when;
}

// Pure helper (unit-tested): only the interviews still to come, soonest first. Past rounds stay saved but are not shown.
function upcomingInterviews(interviews, now) {
  const moment = now || new Date();
  return (Array.isArray(interviews) ? interviews : [])
    .map((interview) => ({ interview, at: interviewStartsAt(interview) }))
    .filter((row) => row.at && row.at.getTime() >= moment.getTime())
    .sort((a, b) => a.at - b.at)
    .map((row) => row.interview);
}

// Pure helper (unit-tested): rounds that have already happened, most recent first. A round whose date or time cannot be read is left out.
function previousInterviews(interviews, now) {
  const moment = now || new Date();
  return (Array.isArray(interviews) ? interviews : [])
    .map((interview) => ({ interview, at: interviewStartsAt(interview) }))
    .filter((row) => row.at && row.at.getTime() < moment.getTime())
    .sort((a, b) => b.at - a.at)
    .map((row) => row.interview);
}

// Pure helper (unit-tested): the interview a card or the board shows - the next one still to come, or none.
function nextInterview(interviews, now) {
  return upcomingInterviews(interviews, now)[0] || null;
}

// The Interview widget on an application card: { id, step } while open - "ask" the question, then the round "form". null when closed.
let interviewWidget = null;

// Whether the add form under Upcoming interviews is open. Closed until its "+ Add an interview" button is pressed.
let upcomingAddOpen = false;

// The application tracked for a job scan, if any. Pure helper (unit-tested).
function applicationForScan(applications, scanId) {
  return (Array.isArray(applications) ? applications : []).find((a) => a.scan_history_id === scanId) || null;
}

// List or Board: remembered for this tab only (sessionStorage, like the sign-in).
let applicationView = "list";
try {
  if (typeof sessionStorage !== "undefined" && sessionStorage.getItem("ct_application_view") === "board") applicationView = "board";
} catch (err) { /* storage blocked: stay on the list */ }

function setApplicationView(view) {
  applicationView = view === "board" ? "board" : "list";
  try { sessionStorage.setItem("ct_application_view", applicationView); } catch (err) { /* ignore */ }
  renderApplications();
}

function daysSince(isoDate) {
  const then = new Date(isoDate + "T00:00:00");
  if (isNaN(then)) return null;
  return Math.floor((Date.now() - then.getTime()) / 86400000);
}

function todayIso() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

async function loadApplications() {
  try {
    const res = await authedFetch("/api/career/applications");
    if (!res.ok) throw new Error("unavailable");
    const list = await res.json();
    allApplications = Array.isArray(list) ? list : [];
    applicationsUnavailable = false;
  } catch (err) {
    allApplications = [];
    applicationsUnavailable = true;
  }
  renderApplications();
  renderUpcomingInterviews();
  // A job scan shows "Did you apply?" only until it is in the tracker, so the scan list follows the tracker once both have loaded.
  if (typeof scansLoaded !== "undefined" && scansLoaded && typeof renderScanCards === "function") renderScanCards();
  if (typeof updateDashboardSummary === "function") updateDashboardSummary();
}

async function saveApplication(entry, changes) {
  const res = await authedFetch("/api/career/applications/" + entry.id, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      job_title: entry.job_title,
      company: entry.company,
      applied_on: entry.applied_on,
      status: entry.status,
      notes: entry.notes,
      scan_history_id: entry.scan_history_id,
      resume_version_id: entry.resume_version_id,
      ...changes,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(formatErrorDetail(err.detail, "Couldn’t save that change."));
  }
  await loadApplications();
}

// Used by the finished-resume screen (jobMatch.js) and the manual form below.
async function addApplication(payload) {
  const res = await authedFetch("/api/career/applications", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(formatErrorDetail(err.detail, "Couldn’t add that application."));
  }
  await loadApplications();
}

function renderApplications() {
  const list = document.getElementById("application-list");
  const summary = document.getElementById("application-summary");
  if (!list || !summary) return;
  list.textContent = "";
  syncApplicationViewToggle();

  if (applicationsUnavailable) {
    summary.textContent = "";
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "The application tracker isn’t switched on yet. It needs a one-time database step on the server.";
    list.appendChild(p);
    return;
  }

  const counts = {};
  for (const a of allApplications) counts[a.status] = (counts[a.status] || 0) + 1;
  summary.textContent = allApplications.length
    ? Object.keys(APPLICATION_STATUS_LABELS).filter((k) => counts[k]).map((k) => counts[k] + " " + APPLICATION_STATUS_LABELS[k].toLowerCase()).join(" · ")
    : "";

  if (allApplications.length === 0) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "Nothing tracked yet. After you build a resume for a job and apply, press \"I applied for this job\" to add it here.";
    list.appendChild(p);
    return;
  }

  if (applicationView === "board") {
    renderApplicationBoard(list);
    return;
  }

  const grid = document.createElement("div");
  grid.className = "vis-grid";
  for (const entry of allApplications) grid.appendChild(buildApplicationCard(entry));
  list.appendChild(grid);
}

// One application as the shared card, plus the status menu and notes box it always had.
function buildApplicationCard(entry) {
  const info = applicationCardInfo(entry);

  const statusSelect = document.createElement("select");
  statusSelect.className = "application-status";
  statusSelect.name = "application-status";
  statusSelect.setAttribute("aria-label", "Status for " + entry.job_title);
  for (const [value, label] of Object.entries(APPLICATION_STATUS_LABELS)) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    statusSelect.appendChild(opt);
  }
  statusSelect.value = entry.status;
  statusSelect.addEventListener("change", async () => {
    statusSelect.disabled = true;
    // Moving to Interview opens the round form on this card straight away: no question first.
    const opensRoundForm = statusSelect.value === "interview" && entry.status !== "interview";
    try {
      await saveApplication(entry, { status: statusSelect.value });
      if (opensRoundForm) {
        interviewWidget = { id: entry.id };
        renderApplications();
      }
    } catch (err) {
      window.alert(err.message);
      statusSelect.value = entry.status;
      statusSelect.disabled = false;
    }
  });

  const extra = [statusSelect];
  if (interviewWidget && interviewWidget.id === entry.id) extra.push(buildInterviewWidget(entry));
  // Gentle nudge: still "waiting" after two weeks is worth a status update.
  if (info.stale) {
    const nudge = document.createElement("p");
    nudge.className = "hint application-nudge";
    nudge.textContent = "No word in " + info.days + " days? Mark it \"No response\" or follow up.";
    extra.push(nudge);
  }

  const notes = document.createElement("textarea");
  notes.className = "application-notes";
  notes.rows = 2;
  notes.placeholder = "Notes (who you spoke to, next step, date of the interview...)";
  notes.value = entry.notes || "";
  notes.addEventListener("blur", async () => {
    if ((notes.value.trim() || null) === (entry.notes || null)) return;
    try {
      await saveApplication(entry, { notes: notes.value });
    } catch (err) {
      window.alert(err.message);
    }
  });
  extra.push(notes);

  return buildVisualCard({
    kind: "application",
    tone: info.tone,
    typeLabel: info.typeLabel,
    badge: info.badge,
    title: entry.job_title,
    lines: [entry.company],
    extra,
    footerText: "Applied " + (shortDate(entry.applied_on + "T00:00:00") || entry.applied_on),
    actions: [visualButton(interviewWidget && interviewWidget.id === entry.id ? "Close" : "Interview", "btn-secondary", () => {
      interviewWidget = interviewWidget && interviewWidget.id === entry.id ? null : { id: entry.id };
      renderApplications();
    }), visualButton("Delete", "entry-remove-btn", async () => {
      if (!window.confirm("Remove this application from your tracker?")) return;
      await authedFetch("/api/career/applications/" + entry.id, { method: "DELETE" });
      await loadApplications();
    })],
  });
}

// The round form used by the Interview widget: date and time are needed; who it is with and notes are
// optional. It saves the round to this application, then calls onSaved.
function buildRoundForm(entry, onSaved) {
  const form = document.createElement("form");
  form.className = "application-interview-form application-interview-inline";
  const dateField = interviewField("Date", "date", "interview-date", "");
  const timeField = interviewField("Time", "time", "interview-time", "");
  const whoField = interviewField("Who with", "text", "interview-who", "", WHO_WITH_HINT);
  const notesField = interviewField("Notes", "text", "interview-notes", "");
  dateField.querySelector("input").required = true;
  timeField.querySelector("input").required = true;
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "btn-secondary";
  submit.textContent = "Save interview";
  const error = interviewFormError();
  form.append(dateField, timeField, whoField, notesField, submit, error);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    error.hidden = true;
    const scheduledOn = dateField.querySelector("input").value;
    const scheduledTime = timeField.querySelector("input").value;
    if (!scheduledOn || !scheduledTime) {
      error.textContent = "Please enter the date and time of the interview.";
      error.hidden = false;
      return;
    }
    submit.disabled = true;
    try {
      const res = await authedFetch("/api/career/applications/" + entry.id + "/interviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scheduled_on: scheduledOn,
          scheduled_time: scheduledTime,
          interviewer: whoField.querySelector("input").value.trim() || null,
          notes: notesField.querySelector("input").value.trim() || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(interviewSaveMessage(res, err, "Couldn’t add that interview."));
      }
      await onSaved();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      submit.disabled = false;
    }
  });
  return form;
}

// The round form on an application card. It opens from the Interview button, or straight after the status is set to Interview.
// Saving closes it again, and the Interview button stays on the card for the next round.
function buildInterviewWidget(entry) {
  const wrap = document.createElement("div");
  wrap.className = "application-interview-widget";
  wrap.appendChild(buildRoundForm(entry, async () => {
    interviewWidget = null;
    await loadApplications();
  }));
  wrap.appendChild(visualButton("Cancel", "btn-secondary", () => {
    interviewWidget = null;
    renderApplications();
  }));
  return wrap;
}

// The Upcoming interviews box: its own card under My job search. Every round still to come, across all the applications, with the
// application each one belongs to. Change time and Cancel interview work on each round; the form at the bottom adds a round to any
// application. Rounds already past are listed under Previous interviews.
function upcomingInterviewRows() {
  const rows = [];
  for (const app of allApplications) {
    for (const interview of upcomingInterviews(app.interviews)) rows.push({ app, interview });
  }
  return rows.sort((a, b) => interviewStartsAt(a.interview) - interviewStartsAt(b.interview));
}

// The rounds already past, across all the applications, most recent first. Shown under Upcoming interviews so a round stays on record.
function pastInterviewRows() {
  const rows = [];
  for (const app of allApplications) {
    for (const interview of previousInterviews(app.interviews)) rows.push({ app, interview });
  }
  return rows.sort((a, b) => interviewStartsAt(b.interview) - interviewStartsAt(a.interview));
}

function renderUpcomingInterviews() {
  const list = document.getElementById("interview-list");
  const slot = document.getElementById("interview-add-slot");
  if (!list || !slot) return;
  list.textContent = "";
  list.classList.remove("has-previous");
  const rows = upcomingInterviewRows();
  const past = pastInterviewRows();
  // Upcoming on the left and Previous on the right when there are past rounds: two columns on a wide screen, one stacked column on a phone.
  const upcoming = document.createElement("div");
  upcoming.className = "interview-col interview-col-upcoming";
  const upcomingHead = document.createElement("h3");
  upcomingHead.className = "interview-col-head";
  upcomingHead.textContent = "Upcoming";
  upcoming.appendChild(upcomingHead);
  if (rows.length === 0) {
    const none = document.createElement("p");
    none.className = "hint application-interviews-none";
    none.textContent = allApplications.length
      ? "No upcoming interviews. Add one below."
      : "Track an application first; then its interviews can be added here.";
    upcoming.appendChild(none);
  } else {
    const ul = document.createElement("ul");
    ul.className = "application-interview-list";
    for (const row of rows) ul.appendChild(buildInterviewItem(row.app, row.interview));
    upcoming.appendChild(ul);
  }
  list.appendChild(upcoming);
  if (past.length > 0) {
    list.classList.add("has-previous");
    const previous = document.createElement("div");
    previous.className = "interview-col interview-col-previous";
    const head = document.createElement("h3");
    head.className = "interview-col-head";
    head.textContent = "Previous";
    const pastList = document.createElement("ul");
    pastList.className = "application-interview-list interview-previous";
    for (const row of past) pastList.appendChild(buildInterviewItem(row.app, row.interview));
    previous.append(head, pastList);
    list.appendChild(previous);
  }
  list.appendChild(buildInterviewCalendar(rows, new Date()));
  if (slot.childElementCount === 0) slot.appendChild(buildUpcomingAddBlock());
  refreshInterviewApplicationOptions(slot.querySelector('select[name="interview-application"]'));
  syncUpcomingAdd(slot);
}

// The next 30 days as a month grid, Monday first, with a dot on each day that has an upcoming round. Sits under the two columns.
function buildInterviewCalendar(rows, today) {
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dayKey = (d) => d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
  const shortDate = (d) => dayNames[d.getDay()] + " " + monthNames[d.getMonth()] + " " + d.getDate();
  const first = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const last = new Date(first.getFullYear(), first.getMonth(), first.getDate() + 29);

  const wrap = document.createElement("div");
  wrap.className = "interview-calendar";
  const caption = document.createElement("p");
  caption.className = "interview-calendar-caption";
  caption.textContent = "Next 30 days, " + shortDate(first) + " to " + shortDate(last);
  wrap.appendChild(caption);

  const weekdays = document.createElement("div");
  weekdays.className = "interview-calendar-grid interview-calendar-head";
  for (const name of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) {
    const label = document.createElement("span");
    label.textContent = name;
    weekdays.appendChild(label);
  }
  wrap.appendChild(weekdays);

  const byDay = new Map();
  for (const row of rows) {
    const at = interviewStartsAt(row.interview);
    if (!at) continue;
    const key = dayKey(at);
    byDay.set(key, (byDay.get(key) || []).concat([row]));
  }

  const grid = document.createElement("div");
  grid.className = "interview-calendar-grid";
  const lead = (first.getDay() + 6) % 7;
  for (let i = 0; i < lead; i++) grid.appendChild(document.createElement("span"));
  for (let i = 0; i < 30; i++) {
    const d = new Date(first.getFullYear(), first.getMonth(), first.getDate() + i);
    const cell = document.createElement("div");
    cell.className = "interview-calendar-day";
    const number = document.createElement("span");
    number.textContent = (d.getDate() === 1 ? monthNames[d.getMonth()] + " " : "") + d.getDate();
    cell.appendChild(number);
    const todays = byDay.get(dayKey(d));
    if (todays) {
      cell.title = todays.map((r) => r.app.job_title + (r.app.company ? " at " + r.app.company : "") + ", " + formatInterviewWhen(r.interview.scheduled_on, r.interview.scheduled_time)).join("; ");
      const dot = document.createElement("span");
      dot.className = "interview-calendar-dot";
      dot.setAttribute("aria-hidden", "true");
      cell.appendChild(dot);
    }
    grid.appendChild(cell);
  }
  wrap.appendChild(grid);

  const legend = document.createElement("p");
  legend.className = "interview-calendar-legend";
  const key = document.createElement("span");
  key.className = "interview-calendar-dot";
  key.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  text.textContent = "Upcoming round";
  legend.append(key, text);
  wrap.appendChild(legend);
  return wrap;
}

// The add form under Upcoming interviews sits behind a button: press it to open the form, press again to close it. Closed by default.
function buildUpcomingAddBlock() {
  const block = document.createElement("div");
  block.className = "upcoming-add";
  const toggle = visualButton("+ Add an interview", "btn-secondary", () => {
    upcomingAddOpen = !upcomingAddOpen;
    syncUpcomingAdd(block);
  });
  toggle.classList.add("upcoming-add-toggle");
  block.append(toggle, buildInterviewAddForm());
  return block;
}

// Shows or hides the add form under Upcoming interviews to match upcomingAddOpen, and keeps the button's label and state in step.
function syncUpcomingAdd(scope) {
  const toggle = scope.querySelector(".upcoming-add-toggle");
  const form = scope.querySelector("form.application-interview-add");
  if (!toggle || !form) return;
  form.hidden = !upcomingAddOpen;
  toggle.textContent = upcomingAddOpen ? "Close" : "+ Add an interview";
  toggle.setAttribute("aria-expanded", String(upcomingAddOpen));
}

// The application picker in the add form: every tracked application, keeping the choice made before a refresh.
function refreshInterviewApplicationOptions(select) {
  if (!select) return;
  const keep = select.value;
  select.textContent = "";
  for (const app of allApplications) {
    const option = document.createElement("option");
    option.value = String(app.id);
    option.textContent = app.job_title + (app.company ? " at " + app.company : "");
    select.appendChild(option);
  }
  if (keep && [...select.options].some((o) => o.value === keep)) select.value = keep;
}

// One round in the box, laid out the same way in both columns: the application and employer (two lines reserved), the date and
// time, who it is with (a line reserved even when empty), any notes, then Change time and Cancel interview on their own row.
function buildInterviewItem(app, interview) {
  const item = document.createElement("li");
  item.className = "application-interview application-interview-card";

  const role = document.createElement("p");
  role.className = "application-interview-role";
  role.textContent = app.job_title + (app.company ? " · " + app.company : "");
  const when = document.createElement("p");
  when.className = "application-interview-when";
  when.textContent = formatInterviewWhen(interview.scheduled_on, interview.scheduled_time);
  const who = document.createElement("p");
  who.className = "application-interview-with";
  who.textContent = interview.interviewer ? "With " + interview.interviewer : "";
  item.append(role, when, who);
  if (interview.notes) {
    const notes = document.createElement("p");
    notes.className = "application-interview-notes";
    notes.textContent = interview.notes;
    item.appendChild(notes);
  }

  const editor = buildInterviewEditor(app, interview);
  editor.hidden = true;
  const actions = document.createElement("span");
  actions.className = "application-interview-actions";
  actions.appendChild(visualButton("Change time", "btn-secondary", () => {
    editor.hidden = !editor.hidden;
    if (!editor.hidden) editor.querySelector('input[name="interview-time"]').focus();
  }));
  actions.appendChild(visualButton("Cancel interview", "entry-remove-btn", async () => {
    if (!window.confirm("Cancel this interview? It will be removed from your tracker.")) return;
    const res = await authedFetch("/api/career/applications/" + app.id + "/interviews/" + interview.id, { method: "DELETE" });
    if (!res.ok) {
      window.alert("Couldn’t cancel that interview.");
      return;
    }
    await loadApplications();
  }));
  item.append(actions, editor);
  return item;
}

// The message when a round cannot be saved: the server's own reason when it gives one, otherwise the fallback with the status the server
// answered, so a failure can be reported as it happened. Pure helper (unit-tested).
function interviewSaveMessage(res, body, fallback) {
  const reason = formatErrorDetail(body && body.detail, "");
  const status = res && res.status ? res.status : "an error";
  return reason || fallback + " (the server answered " + status + ")";
}

// A labelled input for the interview forms.
let interviewHintCount = 0;

// hint (optional): a short line under the box, tied to it with aria-describedby so a screen reader reads it too.
function interviewField(text, type, name, value, hint) {
  const label = document.createElement("label");
  label.className = "application-interview-field";
  label.textContent = text;
  const input = document.createElement("input");
  input.type = type;
  input.name = name;
  input.value = value || "";
  if (type === "text") input.maxLength = 300;
  label.appendChild(input);
  if (hint) {
    interviewHintCount += 1;
    const note = document.createElement("span");
    note.className = "hint application-interview-hint";
    note.id = "interview-hint-" + interviewHintCount;
    note.textContent = hint;
    input.setAttribute("aria-describedby", note.id);
    label.appendChild(note);
  }
  return label;
}

// Shown under every "Who with" box: the field is optional, and less detail about someone else is better.
const WHO_WITH_HINT = "Optional. A first name or job title is enough.";

function interviewFormError() {
  const error = document.createElement("p");
  error.className = "error application-interview-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  return error;
}

// Change time for one round: its date, time and who it is with. Keep this time closes it without saving.
function buildInterviewEditor(app, interview) {
  const form = document.createElement("form");
  form.className = "application-interview-form application-interview-editor";
  const dateField = interviewField("Date", "date", "interview-date", interview.scheduled_on);
  const timeField = interviewField("Time", "time", "interview-time", interview.scheduled_time);
  const whoField = interviewField("Who with", "text", "interview-who", interview.interviewer, WHO_WITH_HINT);
  dateField.querySelector("input").required = true;
  timeField.querySelector("input").required = true;
  const save = document.createElement("button");
  save.type = "submit";
  save.className = "btn-secondary";
  save.textContent = "Save time";
  const keep = visualButton("Keep this time", "btn-secondary", () => { form.hidden = true; });
  const error = interviewFormError();
  form.append(dateField, timeField, whoField, save, keep, error);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    error.hidden = true;
    const scheduledOn = dateField.querySelector("input").value;
    const scheduledTime = timeField.querySelector("input").value;
    if (!scheduledOn || !scheduledTime) {
      error.textContent = "Please enter the date and time of the interview.";
      error.hidden = false;
      return;
    }
    save.disabled = true;
    try {
      const res = await authedFetch("/api/career/applications/" + app.id + "/interviews/" + interview.id, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scheduled_on: scheduledOn,
          scheduled_time: scheduledTime,
          interviewer: whoField.querySelector("input").value.trim() || null,
          notes: interview.notes || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(formatErrorDetail(err.detail, "Couldn’t change that interview."));
      }
      await loadApplications();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      save.disabled = false;
    }
  });
  return form;
}

// Adds a round to the application chosen in the picker: date and time are needed; who it is with and notes are optional.
function buildInterviewAddForm() {
  const form = document.createElement("form");
  form.className = "application-interview-form application-interview-add";
  const appField = document.createElement("label");
  appField.className = "application-interview-field";
  appField.textContent = "Application";
  const picker = document.createElement("select");
  picker.name = "interview-application";
  appField.appendChild(picker);
  const dateField = interviewField("Date", "date", "interview-date", "");
  const timeField = interviewField("Time", "time", "interview-time", "");
  const whoField = interviewField("Who with", "text", "interview-who", "", WHO_WITH_HINT);
  const notesField = interviewField("Notes", "text", "interview-notes", "");
  dateField.querySelector("input").required = true;
  timeField.querySelector("input").required = true;
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "btn-secondary";
  submit.textContent = "Add interview";
  const error = interviewFormError();
  form.append(appField, dateField, timeField, whoField, notesField, submit, error);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    error.hidden = true;
    const app = allApplications.find((a) => String(a.id) === picker.value);
    if (!app) {
      error.textContent = "Choose the application this interview is for.";
      error.hidden = false;
      return;
    }
    const scheduledOn = dateField.querySelector("input").value;
    const scheduledTime = timeField.querySelector("input").value;
    if (!scheduledOn || !scheduledTime) {
      error.textContent = "Please enter the date and time of the interview.";
      error.hidden = false;
      return;
    }
    submit.disabled = true;
    try {
      const res = await authedFetch("/api/career/applications/" + app.id + "/interviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scheduled_on: scheduledOn,
          scheduled_time: scheduledTime,
          interviewer: whoField.querySelector("input").value.trim() || null,
          notes: notesField.querySelector("input").value.trim() || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(interviewSaveMessage(res, err, "Couldn’t add that interview."));
      }
      form.reset();
      upcomingAddOpen = false;
      await loadApplications();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });
  return form;
}

// The List / Board switch is only shown when there is something to show.
function syncApplicationViewToggle() {
  const toggle = document.getElementById("application-view-toggle");
  if (!toggle) return;
  toggle.hidden = applicationsUnavailable || allApplications.length === 0;
  const listBtn = document.getElementById("application-view-list");
  const boardBtn = document.getElementById("application-view-board");
  if (listBtn) listBtn.setAttribute("aria-pressed", String(applicationView === "list"));
  if (boardBtn) boardBtn.setAttribute("aria-pressed", String(applicationView === "board"));
}

// Moves an application to another column. Used by drag and drop and by the "Move to" menu.
async function moveApplication(entry, status) {
  if (!entry || entry.status === status) return;
  try {
    await saveApplication(entry, { status });
  } catch (err) {
    window.alert(err.message);
    renderApplications();
  }
}

// Board: five columns, a card per application. Notes and Delete stay in List view.
function renderApplicationBoard(container) {
  const groups = groupApplicationsByStatus(allApplications);
  const board = document.createElement("div");
  board.className = "app-board";

  for (const status of APPLICATION_BOARD_COLUMNS) {
    const col = document.createElement("section");
    col.className = "app-col app-col-" + status;
    col.setAttribute("aria-label", APPLICATION_STATUS_LABELS[status]);

    const head = document.createElement("h4");
    head.className = "app-col-head";
    const name = document.createElement("span");
    name.textContent = APPLICATION_STATUS_LABELS[status];
    const count = document.createElement("span");
    count.className = "app-col-count";
    count.textContent = String(groups[status].length);
    head.appendChild(name);
    head.appendChild(count);
    col.appendChild(head);

    const body = document.createElement("div");
    body.className = "app-col-body";
    body.addEventListener("dragover", (e) => {
      e.preventDefault();
      body.classList.add("app-drop");
    });
    body.addEventListener("dragleave", () => body.classList.remove("app-drop"));
    body.addEventListener("drop", (e) => {
      e.preventDefault();
      body.classList.remove("app-drop");
      const id = e.dataTransfer && e.dataTransfer.getData("text/plain");
      const entry = allApplications.find((a) => String(a.id) === String(id));
      moveApplication(entry, status);
    });

    if (groups[status].length === 0) {
      const empty = document.createElement("p");
      empty.className = "app-col-empty";
      empty.textContent = "Nothing here";
      body.appendChild(empty);
    }

    for (const entry of groups[status]) {
      const card = document.createElement("article");
      card.className = "app-card";
      card.draggable = true;
      card.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("text/plain", String(entry.id));
        e.dataTransfer.effectAllowed = "move";
        card.classList.add("app-dragging");
      });
      card.addEventListener("dragend", () => card.classList.remove("app-dragging"));

      const title = document.createElement("strong");
      title.className = "app-card-title";
      title.textContent = entry.job_title;
      card.appendChild(title);

      if (entry.company) {
        const company = document.createElement("span");
        company.className = "app-card-company";
        company.textContent = entry.company;
        card.appendChild(company);
      }

      const days = daysSince(entry.applied_on);
      const when = document.createElement("span");
      when.className = "app-card-when";
      when.textContent = days !== null && days >= 0 ? (days === 0 ? "Applied today" : "Applied " + days + (days === 1 ? " day ago" : " days ago")) : "Applied " + entry.applied_on;
      card.appendChild(when);

      const interview = nextInterview(entry.interviews);
      if (interview) {
        const booked = document.createElement("span");
        booked.className = "app-card-interview";
        booked.textContent = "Interview " + formatInterviewWhen(interview.scheduled_on, interview.scheduled_time);
        card.appendChild(booked);
      }

      if (entry.status === "applied" && days !== null && days >= 14) {
        const nudge = document.createElement("span");
        nudge.className = "app-card-nudge";
        nudge.textContent = "No word in " + days + " days. Follow up?";
        card.appendChild(nudge);
      }

      // The menu does the same job as dragging: for keyboards, phones and screen readers.
      const move = document.createElement("select");
      move.className = "app-card-move";
      move.name = "application-move";
      move.setAttribute("aria-label", "Move " + entry.job_title + " to");
      for (const s of APPLICATION_BOARD_COLUMNS) {
        const opt = document.createElement("option");
        opt.value = s;
        opt.textContent = (s === entry.status ? "" : "Move to: ") + APPLICATION_STATUS_LABELS[s];
        move.appendChild(opt);
      }
      move.value = entry.status;
      move.addEventListener("change", () => moveApplication(entry, move.value));
      card.appendChild(move);

      body.appendChild(card);
    }

    col.appendChild(body);
    board.appendChild(col);
  }

  const tip = document.createElement("p");
  tip.className = "hint app-board-tip";
  tip.textContent = "Drag a card to a new column, or use the menu on the card. Switch to List to add notes or delete an application.";
  container.appendChild(board);
  container.appendChild(tip);
}

if (typeof document !== "undefined" && document.getElementById("application-add-toggle-btn")) {
  // List / Board switch
  document.getElementById("application-view-list").addEventListener("click", () => setApplicationView("list"));
  document.getElementById("application-view-board").addEventListener("click", () => setApplicationView("board"));

  // Add by hand
  document.getElementById("application-add-toggle-btn").addEventListener("click", () => {
    const form = document.getElementById("application-form");
    form.hidden = !form.hidden;
    if (!form.hidden) {
      document.getElementById("application-date").value = todayIso();
      document.getElementById("application-title").focus();
    }
  });

  document.getElementById("application-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errorEl = document.getElementById("application-form-error");
    errorEl.hidden = true;
    try {
      await addApplication({
        job_title: document.getElementById("application-title").value,
        company: document.getElementById("application-company").value,
        applied_on: document.getElementById("application-date").value || null,
      });
      document.getElementById("application-form").reset();
      document.getElementById("application-form").hidden = true;
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    }
  });
}
