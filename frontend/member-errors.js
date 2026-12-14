/*
Member-facing error text for the AI tools (Elevate and Prepare).

The server's `detail` is shown only when it is an actionable message about the member's input, such as
"That file type isn’t supported yet." Provider, configuration and server failures never reach the screen as
raw text: a 5xx answer, or any text that names an internal word (for example ANTHROPIC_API_KEY or "on the server"),
gets one plain sentence instead. The server keeps the real reason in its own log.
*/
(function (root) {
  "use strict";

  var GENERIC = "We couldn’t finish this step just now. Please try again in a few minutes.";
  var INTERNAL = /ANTHROPIC|API[_ ]KEY|on the server|traceback|exception|errno|status code|\/api\/|\bHTTP\s*\d{3}\b|\bNone\b|\bundefined\b/i;

  function messageFor(status, detail) {
    var text = typeof detail === "string" ? detail.trim() : "";
    if (!text) return GENERIC;
    // 503 is the AI service's own busy, paused or unavailable sentence, written for members already.
    if (typeof status === "number" && status >= 500 && status !== 503) return GENERIC;
    if (INTERNAL.test(text)) return GENERIC;
    return text;
  }

  var api = { messageFor: messageFor, GENERIC: GENERIC };
  root.CTMemberError = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
