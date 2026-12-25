// Speak-your-answer for the resume interview: on-device speech-to-text only, typed answers always available.
//
// Rules (Jo, 2026-11-22):
// - processLocally is set to true and never to false. If the browser will not confirm on-device mode, the mic is not offered.
// - Nothing starts without the member's click. Nothing is recorded, uploaded or stored: no MediaRecorder, no audio, no fetch.
// - The transcript goes into the answer box only. The existing "Continue" button is still what sends answers, as for typed text.
// - A language pack is never downloaded automatically. install() runs only from a click, and only when available() says "downloadable".
//
// Sources (read 2026-11-22):
// - MDN SpeechRecognition.processLocally: https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/processLocally
// - MDN Web Speech API (security, Permissions-Policy): https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API
// - MDN SpeechRecognition.available(): https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/available_static
// - MDN SpeechRecognition.install(): https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/install_static
// Loaded by login.html before resumeReview.js. Tests: backend/tests/frontend/voice_answer.test.js.

(function (root) {
  "use strict";

  var DEFAULT_LANG = "en-US";

  // Pilot voice hold (#567, founder hold recorded on the queue issue #280). Speech input is OFF for the pilot. With this gate off, resumeReview.js
  // adds no microphone control, and the browser speech API is never read, constructed or asked for availability. Typed answers are the only path.
  // Turning it on is a separate, founder-approved change with its own tests. This file never downloads a pack, starts a provider or records audio.
  var PILOT_VOICE_INPUT_ENABLED = false;

  function isVoiceInputEnabled() {
    return PILOT_VOICE_INPUT_ENABLED === true;
  }

  // Only the unprefixed constructor is used. Prefixed webkit support is not used because it has no proven on-device mode here.
  function getRecognitionCtor(win) {
    var SR = win && win.SpeechRecognition;
    if (typeof SR !== "function") return null;
    if (typeof SR.available !== "function" || typeof SR.install !== "function") return null;
    return SR;
  }

  // Asks the browser whether on-device recognition for this language is ready. Resolves one of:
  // "available" | "downloadable" | "downloading" | "unavailable" | "unsupported" (no API) | "error".
  function checkOnDevice(SR, lang) {
    if (!SR) return Promise.resolve("unsupported");
    var langs = [lang || DEFAULT_LANG];
    try {
      return Promise.resolve(SR.available({ langs: langs, processLocally: true })).then(
        function (status) {
          return typeof status === "string" ? status : "error";
        },
        function () { return "error"; }
      );
    } catch (e) {
      return Promise.resolve("error");
    }
  }

  // Installs the language pack. Must be called from a click handler (transient activation); MDN: install() rejects without it.
  function installPack(SR, lang) {
    if (!SR) return Promise.resolve(false);
    try {
      return Promise.resolve(SR.install({ langs: [lang || DEFAULT_LANG] })).then(
        function (ok) { return ok === true; },
        function () { return false; }
      );
    } catch (e) {
      return Promise.resolve(false);
    }
  }

  // Maps a recognition error code to a message the member can act on. Never falls back to remote recognition.
  function errorMessage(code) {
    switch (code) {
      case "not-allowed":
      case "service-not-allowed":
        return "Microphone access was blocked, or the on-device speech pack is not allowed here. You can type your answer instead.";
      case "no-speech":
        return "No speech was heard. Try again, or type your answer.";
      case "audio-capture":
        return "No microphone was found. You can type your answer instead.";
      case "language-not-supported":
      case "language-unavailable":
        return "Speech for this language is not available on this device. You can type your answer instead.";
      case "aborted":
        return "Listening was stopped.";
      default:
        return "Speech input stopped with an error. You can type your answer instead.";
    }
  }

  // Creates a controller bound to one textarea. Nothing is started here: start() must be called from a click.
  // deps.SR is the recognition constructor; deps.onState(state, message) updates the button; deps.onFinal(text) appends text.
  // Each start() opens a session, and every callback belongs to the session that created it. Once that session has
  // ended or been cancelled, its callbacks do nothing, so they cannot write text or change the state of a newer session.
  function createVoiceInput(deps) {
    var SR = deps && deps.SR;
    var lang = (deps && deps.lang) || DEFAULT_LANG;
    var onState = (deps && deps.onState) || function () {};
    var onFinal = (deps && deps.onFinal) || function () {};
    // deps.isPageCurrent() is false once the page is locked (account change, sign-out or deletion). Default: always current.
    var isPageCurrent = (deps && deps.isPageCurrent) || function () { return true; };
    var session = null; // the live session, or null when not listening
    var ticket = 0;     // bumped by cancel() and dispose(); a pending start may run only while its ticket is current
    var disposed = false;

    function endSession(s) {
      s.live = false;
      if (session === s) session = null;
    }

    // (#571) A locked page starts nothing and shows nothing. A session still open when the page locks ends here, quietly: its
    // transcript is dropped and the browser's session is aborted, with no status change.
    function pageOpen() { return isPageCurrent() === true; }
    function liveOnPage(s) {
      if (!s.live) return false;
      if (pageOpen()) return true;
      endSession(s);
      try { s.rec.abort(); } catch (e) { /* already ended */ }
      return false;
    }

    function fail(s, message) {
      if (!s.live) return;
      endSession(s);
      onState("idle", message || "");
    }

    // start() returns true only if recognition actually started with processLocally === true.
    function start() {
      if (disposed || session || !pageOpen()) return false;
      if (!SR) { onState("idle", "Speech input is not available in this browser. You can type your answer instead."); return false; }
      var candidate;
      try {
        candidate = new SR();
        candidate.lang = lang;
        candidate.continuous = true;
        candidate.interimResults = true;
        candidate.processLocally = true;
      } catch (e) {
        onState("idle", "Speech input could not start. You can type your answer instead.");
        return false;
      }
      if (candidate.processLocally !== true) {
        // The browser did not keep the on-device setting: refuse rather than run remote recognition.
        onState("idle", "Speech input is not confirmed to run on this device, so it is off. You can type your answer instead.");
        return false;
      }
      var s = { live: true, rec: candidate };
      session = s;
      candidate.onresult = function (event) {
        if (!liveOnPage(s)) return;
        var interim = "";
        for (var i = event.resultIndex; i < event.results.length; i++) {
          var result = event.results[i];
          if (result.isFinal) {
            onFinal(result[0].transcript);
          } else {
            interim += result[0].transcript;
          }
        }
        if (interim) onState("listening", "Hearing: " + interim);
      };
      candidate.onerror = function (event) {
        if (!liveOnPage(s)) return;
        fail(s, errorMessage(event && event.error));
      };
      candidate.onend = function () {
        if (!liveOnPage(s)) return;
        endSession(s);
        onState("idle", "");
      };
      try {
        candidate.start();
      } catch (e) {
        fail(s, "Speech input could not start. You can type your answer instead.");
        return false;
      }
      if (!s.live) return false; // the browser ended the session during start()
      onState("listening", "Listening on this device. Press Stop when you are done.");
      return true;
    }

    // stop(): keep what was heard so far. Final results that arrive before the end event are still appended.
    function stop() {
      if (session) { try { session.rec.stop(); } catch (e) { /* already ended */ } }
    }

    // cancel(): ends the current session at once and discards anything not yet appended. A pending start that was
    // taken before this call can no longer begin listening. The controller stays usable for a new click.
    // cancel({ quiet: true }) is used when the page locks: the same stop, with no status change on a locked page (#571).
    function cancel(opts) {
      ticket += 1;
      var s = session;
      if (!s) return;
      endSession(s);
      try { s.rec.abort(); } catch (e) { /* already ended */ }
      if (!(opts && opts.quiet)) onState("idle", "Listening was cancelled.");
    }

    // dispose(): cancel for good, for a card that has been removed from the page. start() refuses from then on.
    function dispose() {
      disposed = true;
      cancel();
    }

    // A click that must check availability first takes a ticket, and may start only while that ticket is still current.
    function beginStart() {
      ticket += 1;
      return ticket;
    }

    function isCurrentStart(t) {
      return !disposed && t === ticket && pageOpen();
    }

    // Whether a click may begin at all: not for a removed card, and not on a locked page (no check, pack install or start).
    function canBegin() {
      return !disposed && pageOpen();
    }

    return {
      start: start,
      stop: stop,
      cancel: cancel,
      dispose: dispose,
      beginStart: beginStart,
      isCurrentStart: isCurrentStart,
      canBegin: canBegin,
      isListening: function () { return session !== null; },
    };
  }

  // The speech controllers of the cards on one page. cancelAll() stops listening and keeps the cards usable.
  // disposeAll() also forgets them, for cards that are being removed from the page.
  function createVoiceRegistry() {
    var controllers = [];
    return {
      add: function (controller) { controllers.push(controller); return controller; },
      cancelAll: function (opts) { controllers.slice().forEach(function (c) { c.cancel(opts); }); },
      disposeAll: function () { controllers.splice(0).forEach(function (c) { c.dispose(); }); },
    };
  }

  // Adds text to the end of the answer box. Typed text already there is kept. Does not save anything.
  function appendTranscript(current, heard) {
    var add = (heard || "").trim();
    if (!add) return current || "";
    var base = (current || "").replace(/\s+$/, "");
    return base ? base + " " + add : add;
  }

  var api = {
    DEFAULT_LANG: DEFAULT_LANG,
    isVoiceInputEnabled: isVoiceInputEnabled,
    getRecognitionCtor: getRecognitionCtor,
    checkOnDevice: checkOnDevice,
    installPack: installPack,
    createVoiceInput: createVoiceInput,
    createVoiceRegistry: createVoiceRegistry,
    appendTranscript: appendTranscript,
    errorMessage: errorMessage,
  };
  root.VoiceAnswer = api;
})(typeof window !== "undefined" ? window : this);
