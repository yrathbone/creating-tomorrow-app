/*
Member-facing error text for the AI tools (Elevate and Prepare).

The server's `detail` reaches the screen only when it is one of the sentences listed below AND the status code is one
that sentence is written for. This is an allowlist, not a keyword filter: any other text, whatever its status, gets the
plain sentence. That covers provider messages, upstream host names, tracebacks and anything unexpected, so no
internal detail can leak through a sentence that happens to avoid a banned word.

Each approved sentence is either written by the server for a member's input (400/413: it says what to change), the
rate limit (429), or the AI service's own busy, paused or unavailable answer (503). The server keeps the real reason in its log.
*/
(function (root) {
  "use strict";

  var GENERIC = "We couldn’t finish this step just now. Please try again in a few minutes.";

  // Input guidance, 400 and 413. Each one tells the member what to change, so it stays on screen word for word.
  var INPUT_SENTENCES = [
    "Please paste the job description.",
    "Job posting text is required.",
    "That job description looks too short to work with — please paste the full posting.",
    "That file type isn’t supported yet. Please upload PNG, JPG, or WEBP screenshots.",
    "That Word file is too large or complex to read. Try saving it again as a simpler file.",
    "That file took too long to read. Try a smaller or simpler file.",
    "That file could not be read.",
    "Could not extract any text from that file.",
    "Could not extract any text from that resume file.",
    "File too large (5 MB max).",
    "That resume file is too large (5 MB max).",
    "That PDF is too large (20 MB max).",
    "One of those screenshots is too large (8 MB max each).",
    "Those screenshots are too large combined (24 MB max total).",
    "I need at least one screenshot, some pasted profile text, or a profile PDF before I can give you a useful review.",
    "A role/title and a description of what you did are both required.",
  ];

  // Upload screening refusals, written by the server (backend/upload_screen.py) for a file that carries macros, scripts
  // or remote content. The server sends them as HTTP 400 only, so they are shown at 400 and nowhere else (not at 413).
  var REFUSAL_SENTENCES = [
    "That Word file contains macros, embedded objects, or remote content, which we can’t accept. Save it again as a plain .docx, or paste the text instead.",
    "That PDF contains scripts, attachments, or interactive content, which we can’t accept. Save or print it again as a plain PDF, or paste the text instead.",
  ];

  // The bot check, 403: the server's own sentence (backend/turnstile.py), shown only at 403.
  var BOT_CHECK_SENTENCES = [
    "We couldn’t confirm that you’re a person. Please reload the page and try again. If you use a privacy or ad blocker, please allow challenges.cloudflare.com for this site.",
  ];
  var INPUT_PATTERNS = [
    // Length limits, with the limit numbers the server fills in.
    /^That job (?:posting|description) is too long \(\d{1,7} characters, \d{1,7} max\) — please paste just the posting text\.$/,
    /^That PDF has too many pages to read \(more than \d{1,4}\)\.$/,
    // Unsupported extension, naming the extension the member sent.
    /^Unsupported file type: \.[a-z0-9]{1,10} \(expected \.docx, \.pdf, or \.txt\)$/i,
    /^Could not read that \.[a-z0-9]{1,10} file\. It may be corrupted, empty, or not a valid \.[a-z0-9]{1,10} file\.$/i,
  ];

  // The AI service's own sentences, 503: busy, unavailable, and the monthly pause (the date part is optional).
  var SERVICE_SENTENCES = [
    "Our AI helper is busy right now. Please wait a minute and try again. Your work is still here.",
    "This tool is temporarily unavailable. We have been told and are looking into it. Your work is still here.",
  ];
  var PAUSED_PATTERN = /^Our AI helper has used this month’s free-service budget, so this step is paused\. Your work is still here and nothing was lost\. You can still edit your profile and download the resumes you have already made\. The AI steps will be back when the monthly allowance renews(?: on \d{4}-\d{2}-\d{2})?\. Creating Tomorrow runs on a small budget so it can stay free\.$/;

  // The rate limit, 429.
  var RATE_SENTENCES = [
    "You’ve used the free tools a lot in a short time. Please wait a few minutes and try again.",
  ];

  function inList(list, text) {
    return list.indexOf(text) !== -1;
  }

  function isApproved(status, text) {
    if (status === 400 && inList(REFUSAL_SENTENCES, text)) return true;
    if (status === 400 || status === 413) {
      return inList(INPUT_SENTENCES, text) || INPUT_PATTERNS.some(function (p) { return p.test(text); });
    }
    if (status === 503) return inList(SERVICE_SENTENCES, text) || PAUSED_PATTERN.test(text);
    if (status === 429) return inList(RATE_SENTENCES, text);
    if (status === 403) return inList(BOT_CHECK_SENTENCES, text);
    return false;
  }

  function messageFor(status, detail) {
    var text = typeof detail === "string" ? detail.trim() : "";
    if (!text || typeof status !== "number") return GENERIC;
    return isApproved(status, text) ? text : GENERIC;
  }

  // An Error whose message is already member-safe; textFor shows only these. Anything else (a network failure,
  // a malformed body, a bug) shows the plain sentence, never the browser's or the runtime's own wording.
  function memberError(status, detail) {
    var err = new Error(messageFor(status, detail));
    err.memberMessage = true;
    return err;
  }

  function textFor(err) {
    return err && err.memberMessage === true && typeof err.message === "string" ? err.message : GENERIC;
  }

  var api = { messageFor: messageFor, memberError: memberError, textFor: textFor, GENERIC: GENERIC };
  root.CTMemberError = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
