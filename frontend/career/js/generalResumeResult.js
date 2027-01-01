// General resume result rule (#611): the one authoritative test for an answer from POST /api/career/build-general-resume. The Requests
// panel (requestStatus.js) and the General resume card (generalResume.js) both use it, so they cannot disagree about Ready. It is pure: no
// DOM, no storage, no network. Loaded before requestStatus.js and generalResume.js.
//
// Ready needs HTTP 200, a resume_data object with the generator's expected shape, and a positive safe-integer saved version id. Required
// fields must be present with the right type. Optional fields (certifications) may be absent. A sparse but real result, with empty lists or an
// empty headline or summary, is Ready. Anything else is not: an empty or arbitrary object, a missing or mistyped field, malformed nested
// entries, HTTP 202, a 200 without a saved version id, and a status that is not an integer. The expected shape is the generator's schema
// (backend/career/job_match.py, GENERAL_RESUME_TOOL) plus the entry fields it describes for experience.
(function (g) {
  "use strict";

  function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function isText(value) {
    return typeof value === "string";
  }

  function isTextList(value) {
    return Array.isArray(value) && value.every(isText);
  }

  // One experience entry: a title, a subtitle (organization, place and dates) and its bullets, each of the expected type.
  function isExperienceEntry(entry) {
    return isPlainObject(entry) && isText(entry.title) && isText(entry.subtitle) && isTextList(entry.bullets);
  }

  function isUsableResume(resume) {
    if (!isPlainObject(resume)) return false;
    if (!isText(resume.name) || resume.name.trim() === "") return false;
    if (!isText(resume.contact) || resume.contact.trim() === "") return false;
    if (!isText(resume.headline) || !isText(resume.summary)) return false;
    if (!isTextList(resume.skills) || !isTextList(resume.education)) return false;
    if (!Array.isArray(resume.experience) || !resume.experience.every(isExperienceEntry)) return false;
    if (resume.certifications !== undefined && !isTextList(resume.certifications)) return false;
    return true;
  }

  // True only for a body that carries a usable generated resume and the id of the version the server saved for it.
  function isReadyBody(body) {
    return isPlainObject(body) && isUsableResume(body.resume_data)
      && Number.isSafeInteger(body.resume_version_id) && body.resume_version_id > 0;
  }

  // One outcome for one answer: "ready"; "rejected" (a refusal before any write: a 4xx other than 408 and 429); or "uncertain" for everything
  // else, including HTTP 202, 5xx, 408, 429, a timeout, a malformed reply and no answer at all (null). In every uncertain case the server may
  // have saved, so the page must not say that nothing was saved.
  function outcomeOf(status, body) {
    if (status === null) return "uncertain";
    if (!Number.isInteger(status)) return "uncertain"; // a status that is text, a fraction or NaN is never read as a refusal
    if (status === 200 && isReadyBody(body)) return "ready";
    if (status >= 400 && status < 500 && status !== 408 && status !== 429) return "rejected";
    return "uncertain";
  }

  const api = { isReadyBody, outcomeOf };
  g.CTGeneralResumeResult = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
