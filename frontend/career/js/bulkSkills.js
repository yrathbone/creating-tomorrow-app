// "Add several skills at once": paste one skill per line, check the list, fix or remove
// rows, then save with an explicit button. Each saved row goes through the normal
// POST /api/career/skills, one at a time. Nothing is saved until the person presses
// "Save these skills", and rows that fail stay in the list so they can be saved again
// without re-saving the ones that worked.
// A save whose reply was lost may still have been saved (#574). Its name is held as "not confirmed": it is not sent again until the saved
// list, read from the server, shows it. A read that fails, or a list that does not show it yet, confirms nothing, so the name stays held (#576).
// A server error or timeout (5xx or 408) may also come after the save was committed, so it is held the same way and the batch stops (#576).
// This route has no verified answer that is returned before any write, so no 5xx is read as a refusal here (the layout route differs; see resumeLayout.js).
// Relies on authedFetch()/formatErrorDetail()/loadSkills() and the global allSkills from login.js.
//
// The helpers at the top are pure (no DOM) so the tests can load them in a bare VM.

const BULK_MAX_ROWS = 25;        // names per paste; more than this is refused, not silently cut
const BULK_MAX_WORDS = 4;        // matches the single "Skill (a short keyword, 1-4 words)" rule and quick add
const BULK_MAX_CHARS = 300;      // matches the server's Short limit for a skill name

// Trim the ends and collapse inner runs of spaces. Nothing else changes, so "C", "C++"
// and "C#" stay three different names, and so do "Node.js" and "Node js".
function tidyBulkName(raw) {
  return String(raw == null ? "" : raw).replace(/\s+/g, " ").trim();
}

// Duplicate key: the tidied name, Unicode-normalized, case-insensitive. Punctuation is kept.
function bulkKey(name) {
  return tidyBulkName(name).normalize("NFC").toLowerCase();
}

// One skill per non-empty line. Commas are not separators, because "C, C++" is one name.
function splitBulkLines(text) {
  return String(text == null ? "" : text).split(/\r\n|\r|\n/).map(tidyBulkName).filter((line) => line.length > 0);
}

const BULK_STATUS_TEXT = {
  ready: "Ready to save.",
  existing: "Already in your skills. It will not be saved again.",
  repeat: "Listed earlier in this batch. It will not be saved again.",
  unconfirmed: "We couldn’t confirm whether this skill was saved. It is not sent again while your saved skills do not show it. Press Save to check.",
  empty: "Empty. Add a name, or remove this row.",
  too_long_words: "Keep a skill to 4 words or fewer.",
  too_long_chars: "Too long. Keep a skill under 300 characters.",
};

// rows: [{ id, name, error? }]. existingNames: the names already saved on the profile. unconfirmedKeys: the name keys of saves whose outcome
// is not known (#574); a row with such a key is "unconfirmed" and is never ready until that key is settled. Returns new objects with a status and key.
// Only the first of a repeated name can be "ready" or "unconfirmed".
function classifyBulkRows(rows, existingNames, unconfirmedKeys) {
  const existing = new Set((existingNames || []).map(bulkKey));
  const seen = new Set();
  return (rows || []).map((row) => {
    const name = tidyBulkName(row.name);
    const key = bulkKey(name);
    let status = "ready";
    if (!name) status = "empty";
    else if (name.split(" ").length > BULK_MAX_WORDS) status = "too_long_words";
    else if (name.length > BULK_MAX_CHARS) status = "too_long_chars";
    else if (existing.has(key)) status = "existing";
    else if (seen.has(key)) status = "repeat";
    else if (unconfirmedKeys && unconfirmedKeys.has(key)) status = "unconfirmed";
    if (status === "ready" || status === "unconfirmed") seen.add(key);
    return { id: row.id, name: row.name, error: row.error || null, status, key };
  });
}

function countBulkRows(rows) {
  const counts = { ready: 0, existing: 0, repeat: 0, needsFix: 0 };
  for (const row of rows) {
    if (row.status === "ready") counts.ready += 1;
    else if (row.status === "existing") counts.existing += 1;
    else if (row.status === "repeat") counts.repeat += 1;
    else if (row.status !== "unconfirmed") counts.needsFix += 1;
  }
  return counts;
}

function bulkStatusText(row) {
  if (row.error) return row.error;
  return BULK_STATUS_TEXT[row.status] || BULK_STATUS_TEXT.empty;
}

// A row is shown as a problem when it has an error or cannot be saved as it is.
function bulkRowIsProblem(row) {
  return Boolean(row.error) || row.status === "empty" || row.status === "too_long_words" || row.status === "too_long_chars" || row.status === "unconfirmed";
}

// The "Check these skills" step. Returns { rows } or { error }.
function prepareBulkRows(text) {
  const lines = splitBulkLines(text);
  if (lines.length === 0) return { error: "Paste at least one skill name, one per line." };
  if (lines.length > BULK_MAX_ROWS) {
    return { error: "That is " + lines.length + " names. Check up to " + BULK_MAX_ROWS + " at a time. Paste the rest in a second batch." };
  }
  return { rows: lines.map((name, i) => ({ id: "bulk-" + (i + 1), name })) };
}

// Browser-only wiring below. Skipped when the page has no batch form (for example in tests).
(function wireBulkSkills() {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const section = document.getElementById("bulk-skill-section");
  if (!section) return;

  const pasteArea = document.getElementById("bulk-skill-paste-area");
  const pasteText = document.getElementById("bulk-skill-text");
  const pasteMsg = document.getElementById("bulk-skill-paste-msg");
  const checkBtn = document.getElementById("bulk-skill-check-btn");
  const preview = document.getElementById("bulk-skill-preview");
  const previewHeading = document.getElementById("bulk-skill-preview-heading");
  const summary = document.getElementById("bulk-skill-summary");
  const rowList = document.getElementById("bulk-skill-rows");
  const saveBtn = document.getElementById("bulk-skill-save-btn");
  const startOverBtn = document.getElementById("bulk-skill-start-over-btn");
  const resultMsg = document.getElementById("bulk-skill-result");

  let rows = [];
  let nextId = 1;
  let busy = false;
  // Name keys of saves whose outcome is not known (#574). The page keeps the name, not a row, so an edited or removed row cannot release it.
  const unconfirmedKeys = new Set();

  function existingNames() {
    return typeof allSkills !== "undefined" && Array.isArray(allSkills) ? allSkills.map((s) => s.name) : [];
  }

  function bulkPageLocked() {
    return typeof pageIsLocked === "function" && pageIsLocked();
  }

  function reclassify() {
    rows = classifyBulkRows(rows, existingNames(), unconfirmedKeys);
  }

  function setResult(text) {
    resultMsg.textContent = text;
    resultMsg.hidden = !text;
  }

  function renderSummary() {
    const c = countBulkRows(rows);
    const held = rows.filter((r) => r.status === "unconfirmed").length;
    const parts = [c.ready + (c.ready === 1 ? " skill" : " skills") + " ready to save"];
    if (c.existing) parts.push(c.existing + " already in your skills");
    if (c.repeat) parts.push(c.repeat + " repeated in this list");
    if (held) parts.push(held + (held === 1 ? " skill" : " skills") + " not confirmed as saved");
    if (c.needsFix) parts.push(c.needsFix + " need a fix");
    summary.textContent = parts.join(". ") + ".";
    saveBtn.disabled = busy || (c.ready === 0 && held === 0);
    if (c.ready === 0 && held > 0) saveBtn.textContent = "Check saved skills";
    else saveBtn.textContent = c.ready === 1 ? "Save this skill" : "Save these skills";
  }

  // Rebuilds the list. Called on structural changes only (add, remove, save), so typing never loses focus.
  function renderRows() {
    rowList.textContent = "";
    rows.forEach((row, index) => {
      const li = document.createElement("li");
      li.className = "bulk-skill-row";
      li.dataset.rowId = row.id;

      const label = document.createElement("label");
      label.className = "field";
      label.htmlFor = "bulk-skill-name-" + row.id;
      const labelText = document.createElement("span");
      labelText.textContent = "Skill " + (index + 1) + " name";
      label.appendChild(labelText);

      const input = document.createElement("input");
      input.type = "text";
      input.id = "bulk-skill-name-" + row.id;
      input.maxLength = BULK_MAX_CHARS;
      input.autocomplete = "off";
      input.value = row.name;
      // While a batch is being saved the rows are frozen: read-only, not removable, and no edit is taken (#532).
      input.readOnly = busy;
      input.setAttribute("aria-describedby", "bulk-skill-status-" + row.id);
      input.addEventListener("input", () => {
        if (busy) return;
        const current = rows.find((r) => r.id === row.id);
        if (!current) return;
        current.name = input.value;
        current.error = null;
        reclassify();
        refreshRowStatuses();
        renderSummary();
      });
      label.appendChild(input);
      li.appendChild(label);

      const status = document.createElement("p");
      status.className = "hint bulk-skill-status";
      status.id = "bulk-skill-status-" + row.id;
      status.textContent = bulkStatusText(row);
      if (bulkRowIsProblem(row)) status.classList.add("bulk-skill-status-problem");
      li.appendChild(status);

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn-secondary bulk-skill-remove";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", "Remove " + (tidyBulkName(row.name) || "this empty row"));
      remove.disabled = busy;
      remove.addEventListener("click", () => {
        if (busy) return;
        rows = rows.filter((r) => r.id !== row.id);
        reclassify();
        renderRows();
        renderSummary();
        setResult(rows.length ? "Row removed." : "Row removed. No skills are left to save.");
      });
      li.appendChild(remove);

      rowList.appendChild(li);
    });
    rowList.setAttribute("aria-busy", String(busy));
  }

  function refreshRowStatuses() {
    for (const row of rows) {
      const el = document.getElementById("bulk-skill-status-" + row.id);
      if (el) {
        el.textContent = bulkStatusText(row);
        el.classList.toggle("bulk-skill-status-problem", bulkRowIsProblem(row));
      }
    }
  }

  function showPreview() {
    pasteArea.hidden = true;
    preview.hidden = false;
    renderRows();
    renderSummary();
    previewHeading.focus();
  }

  function resetToPaste() {
    rows = [];
    pasteText.value = "";
    pasteMsg.hidden = true;
    setResult("");
    preview.hidden = true;
    pasteArea.hidden = false;
    pasteText.focus();
  }

  // Reads the owner's saved list through loadSkills(). True only when the server answered with the list (#574).
  async function readSavedList() {
    if (typeof loadSkills !== "function") return false;
    try {
      return (await loadSkills()) === true;
    } catch (err) {
      return false;
    }
  }

  // Settles held saves against a list the server answered with (#574). A name the list holds was saved: its row leaves the list, or it is counted
  // when no row for it is on screen. A name the list does not hold is NOT proven to have failed: the original request may still be waiting to be
  // committed on the server, so it stays held (#576). Without a list nothing is settled. Returns how many held saves were confirmed with no row on screen.
  function settleUnconfirmed(listRead, savedIds) {
    if (!listRead) return 0;
    const onList = new Set(existingNames().map(bulkKey));
    let confirmedOffScreen = 0;
    for (const key of [...unconfirmedKeys]) {
      if (!onList.has(key)) continue;
      const onScreen = rows.filter((r) => r.key === key);
      if (onScreen.length) onScreen.forEach((r) => savedIds.add(r.id));
      else confirmedOffScreen += 1;
      unconfirmedKeys.delete(key);
    }
    return confirmedOffScreen;
  }

  checkBtn.addEventListener("click", () => {
    const parsed = prepareBulkRows(pasteText.value);
    if (parsed.error) {
      pasteMsg.textContent = parsed.error;
      pasteMsg.hidden = false;
      return;
    }
    pasteMsg.hidden = true;
    nextId = 1;
    rows = parsed.rows.map((r) => ({ id: "row-" + nextId++, name: r.name, error: null }));
    reclassify();
    setResult("");
    showPreview();
  });

  startOverBtn.addEventListener("click", () => {
    if (busy) return;
    resetToPaste();
  });

  saveBtn.addEventListener("click", async () => {
    if (busy || bulkPageLocked()) return;
    const ready = rows.filter((r) => r.status === "ready");
    const held = rows.filter((r) => r.status === "unconfirmed");
    if (ready.length === 0 && held.length === 0) {
      setResult("Nothing new to save. Fix or remove the rows marked above.");
      return;
    }
    // While the batch runs, the rows are frozen (#532): read-only, Remove disabled, and no edit or removal is taken. The batch then
    // sends exactly the rows on screen. Results are matched by row id, and the finally block always unlocks the list, whatever happened.
    busy = true;
    startOverBtn.disabled = true;
    renderRows();
    renderSummary();
    previewHeading.focus();
    const savedIds = new Set();
    const failures = new Map();
    const lost = new Map(); // row id -> name key of a save whose reply was lost (#574)
    let stopMessage = "";
    let confirmedOffScreen = 0;
    try {
      if (unconfirmedKeys.size > 0) {
        // Held names are checked before anything is sent. The saved list decides: a name it lists was saved, and a name it does not list may be saved again.
        setResult("Checking your saved skills...");
        confirmedOffScreen += settleUnconfirmed(await readSavedList(), savedIds);
        reclassify();
      }
      const toSend = rows.filter((r) => r.status === "ready");
      for (let i = 0; i < toSend.length; i += 1) {
        const row = toSend[i];
        setResult("Saving " + (i + 1) + " of " + toSend.length + "...");
        let res;
        try {
          // One key per row, held until the server answers for it (#580). A lost reply keeps the key, so the next press replays it.
          const payload = { name: tidyBulkName(row.name), source_text: null, experience_id: null };
          const slot = "bulk-skill:" + row.id;
          res = await CTOperationKeys.run(slot, payload, null, (headers) => authedFetch("/api/career/skills", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...headers },
            body: JSON.stringify(payload),
          }));
        } catch (err) {
          stopMessage = (err && err.message) || "Couldn’t save these skills. Try again.";
          // A request that never left the page saved nothing. Any other failure may still have been saved, so this name is held until it is checked (#574).
          if (!(err && err.notSent)) lost.set(row.id, row.key);
          break;
        }
        if (res.status === 401) {
          stopMessage = "Your sign-in has ended. Sign in again, then save these skills again.";
          break;
        }
        if (!res.ok && (res.status === 408 || res.status >= 500)) {
          // A server error or timeout may come after the row was committed, so it is not a refusal. The name is held until the list shows it,
          // and the batch stops here: nothing after an uncertain save is sent in this press (#576).
          lost.set(row.id, row.key);
          stopMessage = "The server did not confirm this save, so it may or may not have been saved. Nothing after it was sent.";
          break;
        }
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          failures.set(row.id, typeof formatErrorDetail === "function"
            ? formatErrorDetail(body.detail, "Couldn’t save this skill.")
            : "Couldn’t save this skill.");
          continue;
        }
        savedIds.add(row.id);
      }
      // The saved list is read once more at the end of the batch. A read that fails confirms nothing, and the lost saves stay held.
      for (const key of lost.values()) unconfirmedKeys.add(key);
      confirmedOffScreen += settleUnconfirmed(await readSavedList(), savedIds);
    } finally {
      busy = false;
      startOverBtn.disabled = false;
    }

    if (bulkPageLocked()) {
      // A page closed for another account shows nothing from this batch and keeps no held name (#552).
      rows = [];
      unconfirmedKeys.clear();
      renderRows();
      renderSummary();
      return;
    }
    rows = rows.filter((r) => !savedIds.has(r.id));
    rows.forEach((r) => { if (failures.has(r.id)) r.error = failures.get(r.id); });
    reclassify();
    const saved = savedIds.size + confirmedOffScreen;
    renderRows();
    renderSummary();

    const failed = rows.filter((r) => r.error).length;
    const stillHeld = rows.filter((r) => r.status === "unconfirmed").length;
    if (rows.length === 0) {
      setResult(saved === 1 ? "Saved 1 skill." : "Saved " + saved + " skills.");
      preview.hidden = true;
      pasteArea.hidden = false;
      pasteText.value = "";
      return;
    }
    const pieces = [];
    if (saved) pieces.push("Saved " + saved + (saved === 1 ? " skill" : " skills") + ".");
    if (failed) pieces.push(failed + (failed === 1 ? " skill" : " skills") + " could not be saved. Fix or try again.");
    // Reloading this page clears the hold (it is kept only in this page), so it is not a check: the saved list is (#577).
    if (stillHeld) pieces.push(stillHeld + (stillHeld === 1 ? " skill" : " skills") + " not confirmed as saved. It stays held until your saved skills show it. Press Save to check again. Reloading this page clears this hold, so check your Skills list before adding these names again.");
    if (stopMessage) pieces.push(stopMessage);
    setResult(pieces.join(" ") || "Nothing was saved.");
  });
})();
