// Speak-your-answer for the resume interview: on-device speech-to-text only, typed answers always available.
//
// Rules:
// - processLocally is set to true and never to false. If the browser will not confirm on-device mode, the mic is not offered.
// - Nothing starts without the member's click. Nothing is recorded, uploaded or stored: no MediaRecorder, no audio, no fetch.
// - The transcript goes into the answer box only. The existing "Continue" button is still what sends answers, as for typed text.
// - A language pack is never downloaded automatically. install() runs only from a click, and only when available() says "downloadable".
// - (#36) Listening stops when its card is hidden or removed, when the member leaves by an in-page link, or when another field starts.
//   Continue waits until listening has stopped, so no answer is sent while speech is still arriving.
// - (#607) A speech check and a Stop each have a bounded wait. If the browser does not answer in time, the check is cancelled or the session is
//   aborted, and any later answer or end event is ignored. The typed answer is always kept.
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

  // (#36) Shown after Stop, when words were captured: the box stays editable and nothing is sent until the member presses Continue.
  var REVIEW_PROMPT = "Review what was heard. Edit the answer if you need to, then press Continue when you are ready.";

  // (#607) Bounded waits, in milliseconds. A check the browser does not answer in time is cancelled. A Stop the browser does not confirm in
  // time is aborted by the page. Each message is plain and points to the typed answer. Copy is not yet approved.
  var CHECK_TIMEOUT_MS = 8000;
  var STOP_TIMEOUT_MS = 3000;
  var CHECKING_PROMPT = "Checking speech on this device. Press Cancel to type your answer instead.";
  var CHECK_CANCELLED_MESSAGE = "Speech check was cancelled. You can type your answer instead.";
  var CHECK_TIMEOUT_MESSAGE = "The speech check took too long. You can type your answer instead.";
  var STOPPING_PROMPT = "Stopping. Words heard so far stay in the box.";
  var BUSY_CHECKING = "Cancel the speech check, then review your answer.";
  var BUSY_LISTENING = "Stop the microphone, then review your answer.";
  var BUSY_STOPPING = "Wait for the microphone to stop, then review your answer.";
  // (#652) Shown when a pack download the member started is left (cancel, leave, hidden card) before its result arrives.
  var INSTALL_STOPPED_MESSAGE = "Speech setup was stopped here. You can type your answer instead.";

  // Pilot voice hold (#567, founder hold recorded on the queue issue #280). Speech input is OFF for the pilot. With this gate off, resumeReview.js
  // adds no microphone control, and the browser speech API is never read, constructed or asked for availability. Typed answers are the only path.
  // Turning it on is a separate, founder-approved change with its own tests. This file downloads a pack only through installPack(), which the page
  // calls only from the member's explicit "Download speech pack" click (#652). It never starts a provider or records audio.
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
      return Promise.resolve(SR.install({ langs: [lang || DEFAULT_LANG], processLocally: true })).then(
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

  // (#36) True when the element and every element around it is shown and still on the page. A card hidden by any control, or removed,
  // is not shown, so it cannot listen.
  function elementShown(el) {
    if (!el || el.isConnected === false) return false;
    for (var n = el; n; n = n.parentNode) {
      if (n.hidden === true) return false;
    }
    return true;
  }

  // (#36) One speech session on the whole page: the controller that is listening, stopping or waiting for its availability check. A field
  // that starts or becomes pending ends the other one first, so two answer boxes never take speech at the same time.
  var owner = null;
  function claimOwner(c) {
    var prev = owner;
    owner = c;
    if (prev && prev !== c) prev.cancel();
  }
  function releaseOwner(c) {
    if (owner === c) owner = null;
  }
  function cancelActive(opts) {
    if (owner) owner.cancel(opts);
  }
  function isSpeechBusy() {
    return owner !== null && owner.isBusy();
  }
  function speechBusyMessage() {
    return owner !== null ? owner.busyMessage() : "";
  }

  // (#607) A permission or device refusal is "denied" so the page can say so; other codes are "idle" with their message.
  function stateForError(code) {
    switch (code) {
      case "not-allowed":
      case "service-not-allowed":
      case "audio-capture":
      case "language-not-supported":
      case "language-unavailable":
        return "denied";
      default:
        return "idle";
    }
  }

  // (#607) The bounded waits use the browser's timers. Tests pass their own through deps.timers.
  // Returns null when the page has no timers: the controller then refuses to start or check, so nothing runs unbounded.
  function defaultTimers() {
    if (!root || typeof root.setTimeout !== "function" || typeof root.clearTimeout !== "function") return null;
    return {
      set: function (fn, ms) { return root.setTimeout(fn, ms); },
      clear: function (handle) { root.clearTimeout(handle); },
    };
  }

  // Creates a controller bound to one textarea. Nothing is started here: start() must be called from a click.
  // deps.SR is the recognition constructor; deps.onState(state, message) updates the button; deps.onFinal(text) appends text.
  // States: "idle"; "checking" (availability check pending); "listening"; "stopping" (Stop pressed, waiting for the browser to end);
  // "review" (stopped with words captured; Continue remains the member's choice); "denied" (permission or device refused).
  // Each start() opens a session, and every callback belongs to the session that created it. Once that session has
  // ended or been cancelled, its callbacks do nothing, so they cannot write text or change the state of a newer session.
  function createVoiceInput(deps) {
    var SR = deps && deps.SR;
    var lang = (deps && deps.lang) || DEFAULT_LANG;
    var onState = (deps && deps.onState) || function () {};
    var onFinal = (deps && deps.onFinal) || function () {};
    // deps.isPageCurrent() is false once the page is locked (account change, sign-out or deletion). Default: always current.
    var isPageCurrent = (deps && deps.isPageCurrent) || function () { return true; };
    // (#36) deps.isShown() is false while the card, or anything around it, is hidden or removed. Default: always shown.
    var isShown = (deps && deps.isShown) || function () { return true; };
    var timers = (deps && deps.timers) || defaultTimers();
    var session = null;    // the live session, or null when not listening
    var ticket = 0;        // bumped by cancel(), a timeout and dispose(); a pending start may run only while its ticket is current
    var disposed = false;
    var pending = false;   // (#36) true from a click that is checking availability, until the check is answered, cancelled or times out
    var installing = false; // (#652) true from the member's download click until its result is applied or made stale
    var checkTimer = null; // (#607) bounds the availability check
    var ctl = null;        // this controller, set at the end of createVoiceInput

    // (#571, #607) A locked page is never written to. An open page receives every state change, including for a card that is only hidden.
    function pageOpen() { return isPageCurrent() === true; }
    function notify(state, message) {
      if (pageOpen()) onState(state, message || "");
    }
    function clearSessionTimer(s) {
      if (s.timer !== null) { timers.clear(s.timer); s.timer = null; }
    }
    function clearCheckTimer() {
      if (checkTimer !== null) { timers.clear(checkTimer); checkTimer = null; }
    }

    function endSession(s) {
      s.live = false;
      clearSessionTimer(s);
      if (session === s) session = null;
      releaseOwner(ctl);
    }

    // (#571) A locked page starts nothing and shows nothing. A session still open when the page locks ends here, quietly: its
    // transcript is dropped and the browser's session is aborted, with no status change.
    // (#36) A hidden or removed card cannot start either. A session still open on it ends here too, and an open page resets the
    // control to idle, so a reopened card never shows a stale Stop (#607).
    function usable() { return pageOpen() && isShown() === true; }
    function liveOnPage(s) {
      if (!s.live) return false;
      if (usable()) return true;
      endSession(s);
      try { s.rec.abort(); } catch (e) { /* already ended */ }
      notify("idle", "");
      return false;
    }

    function fail(s, message, state) {
      if (!s.live) return;
      endSession(s);
      notify(state || "idle", message || "");
    }

    // (#607) Ends a session the page has stopped waiting for: Stop was pressed and the browser did not end it in time, or stop() threw.
    // Words already in the box stay there. Nothing else from this session is written afterwards.
    function settleAborted(s) {
      if (!s.live) return;
      endSession(s);
      try { s.rec.abort(); } catch (e) { /* already ended */ }
      notify(s.captured ? "review" : "idle", s.captured ? REVIEW_PROMPT : errorMessage("aborted"));
    }

    // start() returns true only if recognition actually started with processLocally === true.
    function start() {
      if (disposed || session || pending || !usable()) return false;
      if (!timers) { notify("idle", "Speech input could not start. You can type your answer instead."); return false; }
      if (!SR) { notify("idle", "Speech input is not available in this browser. You can type your answer instead."); return false; }
      var candidate;
      try {
        candidate = new SR();
        candidate.lang = lang;
        candidate.continuous = true;
        candidate.interimResults = true;
        candidate.processLocally = true;
      } catch (e) {
        notify("idle", "Speech input could not start. You can type your answer instead.");
        return false;
      }
      if (candidate.processLocally !== true) {
        // The browser did not keep the on-device setting: refuse rather than run remote recognition.
        notify("idle", "Speech input is not confirmed to run on this device, so it is off. You can type your answer instead.");
        return false;
      }
      var s = { live: true, rec: candidate, captured: false, stopRequested: false, timer: null };
      session = s;
      claimOwner(ctl);
      candidate.onresult = function (event) {
        if (!liveOnPage(s)) return;
        var interim = "";
        for (var i = event.resultIndex; i < event.results.length; i++) {
          var result = event.results[i];
          if (result.isFinal) {
            if (result[0].transcript && result[0].transcript.trim()) s.captured = true;
            onFinal(result[0].transcript);
          } else {
            interim += result[0].transcript;
          }
        }
        if (interim) notify(s.stopRequested ? "stopping" : "listening", "Hearing: " + interim);
      };
      candidate.onerror = function (event) {
        if (!liveOnPage(s)) return;
        var code = event && event.error;
        fail(s, errorMessage(code), stateForError(code));
      };
      candidate.onend = function () {
        if (!liveOnPage(s)) return;
        // (#36) After Stop, the words captured stay in the box and the member is asked to review them before Continue.
        var review = s.stopRequested && s.captured;
        endSession(s);
        notify(review ? "review" : "idle", review ? REVIEW_PROMPT : "");
      };
      try {
        candidate.start();
      } catch (e) {
        fail(s, "Speech input could not start. You can type your answer instead.");
        return false;
      }
      if (!s.live) return false; // the browser ended the session during start()
      notify("listening", "Listening on this device. Press Stop when you are done.");
      return true;
    }

    // stop(): keep what was heard so far. Final results that arrive before the end event are still appended. (#607) Stop during a pending
    // check cancels the check, since nothing is listening yet. A stop the browser does not confirm within STOP_TIMEOUT_MS is aborted by the
    // page, and stop() that throws is aborted at once.
    function stop() {
      if (!session) { if (pending) cancel(); return; }
      var s = session;
      if (s.stopRequested) return;
      s.stopRequested = true;
      notify("stopping", STOPPING_PROMPT);
      s.timer = timers.set(function () { s.timer = null; settleAborted(s); }, STOP_TIMEOUT_MS);
      try { s.rec.stop(); } catch (e) { settleAborted(s); }
    }

    // cancel(): ends the current session, or a pending check, at once and discards anything not yet appended. A pending start taken before
    // this call can no longer begin listening. The controller stays usable for a new click. opts.quiet: no message; used when the card is
    // hidden or the page locks. A locked page is never written to (#571).
    function cancel(opts) {
      var quiet = !!(opts && opts.quiet);
      var wasPending = pending;
      var wasInstalling = installing;
      ticket += 1;
      pending = false;
      installing = false;
      clearCheckTimer();
      var s = session;
      if (!s) {
        releaseOwner(ctl);
        if (wasPending) notify("idle", quiet ? "" : CHECK_CANCELLED_MESSAGE);
        else if (wasInstalling) notify("idle", quiet ? "" : INSTALL_STOPPED_MESSAGE);
        return;
      }
      endSession(s);
      try { s.rec.abort(); } catch (e) { /* already ended */ }
      notify("idle", quiet ? "" : "Listening was cancelled.");
    }

    // dispose(): cancel for good, for a card that has been removed from the page. start() refuses from then on.
    function dispose() {
      disposed = true;
      cancel({ quiet: true });
    }

    // (#36) A click that must check availability first takes a ticket and claims the page's speech session, so no other field can listen
    // while the check runs. Only the current ticket may start. (#607) The check is bounded: one not answered within CHECK_TIMEOUT_MS is
    // cancelled, and an answer that arrives later is ignored.
    function beginStart() {
      ticket += 1;
      pending = true;
      claimOwner(ctl);
      var t = ticket;
      clearCheckTimer();
      checkTimer = timers.set(function () {
        checkTimer = null;
        if (t !== ticket || !pending) return;
        ticket += 1;
        pending = false;
        releaseOwner(ctl);
        notify("idle", CHECK_TIMEOUT_MESSAGE);
      }, CHECK_TIMEOUT_MS);
      notify("checking", CHECKING_PROMPT);
      return ticket;
    }

    // Answers the pending check. True only for the current ticket, on a page and a card that are still open. A check that is no longer
    // current never starts listening, and a check that ends without listening gives the page's session back.
    function isCurrentStart(t) {
      if (t !== ticket) return false;
      pending = false;
      clearCheckTimer();
      if (!session) releaseOwner(ctl);
      if (disposed || !usable()) { notify("idle", ""); return false; }
      return true;
    }

    // Whether a click may begin at all: not for a removed or hidden card, and not on a locked page (no check, pack install or start).
    function canBegin() {
      return !disposed && usable() && timers !== null;
    }

    // (#652) A pack download the member started from the download control. It is not a speech session: nothing listens and nothing is recorded.
    // It takes a ticket like a check, so cancel(), a lock, a hidden or removed card, or a later check makes its result stale, and a stale result is ignored.
    function beginInstall() {
      ticket += 1;
      installing = true;
      return ticket;
    }
    // True only for the current download, on a page and a card that are still open.
    function isCurrentInstall(t) {
      return installing && t === ticket && !disposed && usable();
    }
    function endInstall(t) {
      if (t === ticket) installing = false;
    }

    // (#36) True while this field is listening, stopping, or waiting for its availability check. Continue waits for all three.
    function isBusy() {
      return session !== null || pending;
    }

    // (#607) The sentence Continue shows while this field is busy. Each state names the next step the member can take.
    function busyMessage() {
      if (pending) return BUSY_CHECKING;
      if (session && session.stopRequested) return BUSY_STOPPING;
      return BUSY_LISTENING;
    }

    ctl = {
      start: start,
      stop: stop,
      cancel: cancel,
      dispose: dispose,
      beginStart: beginStart,
      isCurrentStart: isCurrentStart,
      canBegin: canBegin,
      beginInstall: beginInstall,
      isCurrentInstall: isCurrentInstall,
      endInstall: endInstall,
      isBusy: isBusy,
      busyMessage: busyMessage,
      isListening: function () { return session !== null; },
    };
    return ctl;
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
    REVIEW_PROMPT: REVIEW_PROMPT,
    isVoiceInputEnabled: isVoiceInputEnabled,
    getRecognitionCtor: getRecognitionCtor,
    checkOnDevice: checkOnDevice,
    installPack: installPack,
    createVoiceInput: createVoiceInput,
    createVoiceRegistry: createVoiceRegistry,
    appendTranscript: appendTranscript,
    errorMessage: errorMessage,
    isShown: elementShown,
    isBusy: isSpeechBusy,
    busyMessage: speechBusyMessage,
    cancelActive: cancelActive,
    CHECK_TIMEOUT_MS: CHECK_TIMEOUT_MS,
    STOP_TIMEOUT_MS: STOP_TIMEOUT_MS,
  };
  root.VoiceAnswer = api;

  // (#36) Leaving the current view by an in-page link (the dashboard overview jumps, the skip link) stops listening at once. Typed text
  // stays in its box. Browser back and forward do the same through hashchange.
  if (typeof document !== "undefined" && document && typeof document.addEventListener === "function") {
    document.addEventListener("click", function (e) {
      var t = e && e.target;
      if (t && typeof t.closest === "function" && t.closest('a[href^="#"]')) cancelActive();
    }, true);
  }
  if (typeof window !== "undefined" && window && typeof window.addEventListener === "function") {
    window.addEventListener("hashchange", function () { cancelActive(); });
  }
})(typeof window !== "undefined" ? window : this);
