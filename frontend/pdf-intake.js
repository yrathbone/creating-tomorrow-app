/*
 * Pilot pause on PDF intake, as the pages show it.
 *
 * The server decides. GET /api/pdf-intake-config says whether PDF intake is on (CT_PDF_INTAKE_ENABLED). The pages start in the
 * pilot state, which is what the HTML already shows: Word and plain text only, with the PDF-only options hidden. Only an answer
 * of "on" brings the PDF options back. If the answer cannot be read, the pages stay in the pilot state.
 *
 * A PDF picked while the pilot state is showing is cleared at once, and a plain message appears beside the field. The place for
 * that message is put on the page at the start, empty, so a screen reader hears it when it is filled, and the field points to it
 * while it shows (aria-describedby). The page's
 * own change handler then runs and finds the field empty, so it also forgets a file it kept from an earlier pick. The server
 * refuses PDFs whatever a page shows, so this script helps the visitor; it is not the control.
 *
 * Markup this script reads (the HTML carries the pilot state, and this script adds the PDF options back when the server allows):
 *   data-pdf-input                 a file input that takes a PDF when intake is on
 *   data-pdf-enabled-accept="..."  the accept list to use when intake is on
 *   data-pdf-enabled-text="..."    text to show when intake is on, in place of the element's own text
 *   data-pdf-only                  hidden in the pilot state; shown when intake is on
 *   data-pdf-paused-only           shown in the pilot state; hidden when intake is on
 *   data-pdf-also="..."            on a file input: what else this page offers, added after the refusal
 *
 * The root element's data-pdf-intake attribute ("on" or "paused") is also read by guide.js.
 */
(function () {
  "use strict";

  var CONFIG_URL = "/api/pdf-intake-config";
  var REFUSAL = "PDF uploads are temporarily unavailable. Choose a Word (.docx) or text (.txt) file instead.";

  function each(selector, fn) {
    Array.prototype.forEach.call(document.querySelectorAll(selector), fn);
  }

  function pdfIntakeOn() {
    return document.documentElement.getAttribute("data-pdf-intake") === "on";
  }

  function looksLikePdf(file) {
    var name = String(file.name || "").trim().toLowerCase();
    var type = String(file.type || "").split(";")[0].trim().toLowerCase();
    return name.slice(-4) === ".pdf" || type === "application/pdf";
  }

  function applyState(enabled) {
    document.documentElement.setAttribute("data-pdf-intake", enabled ? "on" : "paused");
    if (enabled) {
      each("[data-pdf-input][data-pdf-enabled-accept]", function (input) {
        input.setAttribute("accept", input.getAttribute("data-pdf-enabled-accept"));
      });
      each("[data-pdf-enabled-text]", function (el) {
        el.textContent = el.getAttribute("data-pdf-enabled-text");
      });
      each("[data-pdf-only]", function (el) {
        el.hidden = false;
      });
    }
    each("[data-pdf-paused-only]", function (el) {
      el.hidden = enabled;
    });
  }

  function findNote(input) {
    var anchor = input.closest("label") || input;
    var next = anchor.nextElementSibling;
    return next && next.hasAttribute("data-pdf-note") ? next : null;
  }

  function noteFor(input) {
    var existing = findNote(input);
    if (existing) return existing;
    var anchor = input.closest("label") || input;
    var note = document.createElement("p");
    note.className = "error";
    note.setAttribute("id", input.getAttribute("id") + "-pdf-note");
    note.setAttribute("role", "alert");
    note.setAttribute("data-pdf-note", "");
    anchor.insertAdjacentElement("afterend", note);
    return note;
  }

  // Adds the note to, or takes it out of, what the field is described by. Other descriptions are left as they are.
  function describe(input, note, on) {
    var id = note.getAttribute("id");
    var ids = (input.getAttribute("aria-describedby") || "").split(" ").filter(function (other) {
      return other && other !== id;
    });
    if (on) ids.push(id);
    if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
    else input.removeAttribute("aria-describedby");
  }

  document.addEventListener("change", function (event) {
    var input = event.target;
    if (!input || input.type !== "file" || !input.hasAttribute("data-pdf-input")) return;
    var file = input.files && input.files[0];
    if (!pdfIntakeOn() && file && looksLikePdf(file)) {
      input.value = ""; // before the page's own handler runs: it sees an empty field, never the PDF
      var note = noteFor(input);
      var also = input.getAttribute("data-pdf-also");
      note.textContent = also ? REFUSAL + " " + also : REFUSAL;
      describe(input, note, true);
      return;
    }
    var shown = findNote(input);
    if (shown) {
      shown.textContent = "";
      describe(input, shown, false);
    }
  }, true);

  function start() {
    applyState(false); // the pilot state until the server says otherwise; the HTML already shows it
    each("[data-pdf-input]", noteFor);
    if (typeof fetch !== "function") return;
    fetch(CONFIG_URL, { cache: "no-store", credentials: "same-origin" })
      .then(function (response) {
        return response.ok ? response.json() : null;
      })
      .then(function (config) {
        applyState(!!config && config.pdf_intake_enabled === true);
      })
      .catch(function () {
        applyState(false);
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
