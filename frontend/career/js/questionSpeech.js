// Optional "Listen" for one resume-interview question (#506). It is shown only when the server reports the feature on and
// the browser can decode audio (see resumeReview.js). Rules:
// - Playback starts only when the member presses Listen. Nothing plays on load, on a new question, or after a reply.
// - Audio comes from our own server and is decoded with the Web Audio API, so the page's Content-Security-Policy is unchanged.
// - Audio is never stored. A decoded question is kept only while it is on screen; cancel() and dispose() drop it.
// - Every halt, cancel and dispose moves a generation counter on, so a reply that arrives late is dropped unplayed. This
//   covers a draft change, a new round, a sign-out or a page change.
// - Only one question plays at a time. Starting another stops the first.
// Loaded by login.html before resumeReview.js. Tests: backend/tests/frontend/question_speech.test.js (mocked audio, no network).
(function (root) {
  "use strict";

  var SPEEDS = [0.75, 1, 1.25];
  var FALLBACK_MESSAGE = "Reading this question aloud is not available right now. Read it on the screen instead.";

  function createAudioContext() {
    var Ctor = root.AudioContext || root.webkitAudioContext;
    return Ctor ? new Ctor() : null;
  }

  function isSupported() {
    return !!(root.AudioContext || root.webkitAudioContext) && typeof root.fetch === "function";
  }

  function createSpeechRegistry(deps) {
    var shared = null;   // one AudioContext per page is enough: only one question plays at a time
    var players = [];
    var current = null;

    function getContext() {
      if (!shared) shared = deps.createContext();
      return shared;
    }

    // Starting one player stops the other. The other keeps its decoded audio so it can be replayed.
    function claim(player) {
      if (current && current !== player) current.halt();
      current = player;
    }

    function create(questionId, onState) {
      var player = createSpeechPlayer({
        questionId: questionId,
        onState: onState,
        getContext: getContext,
        fetchAudio: deps.fetchAudio,
        claim: claim,
        forget: function (p) { if (current === p) current = null; },
      });
      players.push(player);
      return player;
    }

    return {
      create: create,
      // Stops every question and drops every decoded question: used when the question list is left, changed or refused.
      cancelAll: function () {
        players.forEach(function (p) { p.cancel(); });
        current = null;
      },
      // Also releases the audio device. Used when the page leaves or the question cards are replaced.
      disposeAll: function () {
        players.forEach(function (p) { p.dispose(); });
        players = [];
        current = null;
        if (shared && typeof shared.close === "function") shared.close().catch(function () {});
        shared = null;
      },
    };
  }

  function createSpeechPlayer(opts) {
    var questionId = String(opts.questionId);
    var onState = opts.onState || function () {};
    var generation = 0;   // moves on at every halt, cancel, dispose and new play: older replies are dropped
    var disposed = false;
    var state = "idle";   // idle | loading | playing | paused | ended | error
    var message = "";
    var muted = false;
    var speed = 1;
    var buffer = null;    // decoded audio for this question only
    var ctx = null;
    var source = null;
    var gain = null;

    function emit() {
      onState({ state: state, message: message, muted: muted, speed: speed, hasAudio: !!buffer });
    }

    function setState(next, text) {
      state = next;
      message = text || "";
      emit();
    }

    function stopSource() {
      if (source) {
        source.onended = null;
        try { source.stop(); } catch (err) { /* already stopped */ }
        try { source.disconnect(); } catch (err) { /* already disconnected */ }
        source = null;
      }
      if (gain) {
        try { gain.disconnect(); } catch (err) { /* already disconnected */ }
        gain = null;
      }
    }

    function startSource() {
      stopSource();
      var mine = ctx.createBufferSource();
      mine.buffer = buffer;
      mine.playbackRate.value = speed;
      gain = ctx.createGain();
      gain.gain.value = muted ? 0 : 1;
      mine.connect(gain);
      gain.connect(ctx.destination);
      mine.onended = function () {
        if (source !== mine) return;   // a halted or replaced source ends quietly
        source = null;
        setState("ended", "Finished. Replay, or type your answer.");
      };
      source = mine;
      mine.start(0);
      setState("playing", "Playing the question.");
    }

    function isCurrent(mark) {
      return !disposed && mark === generation;
    }

    function play() {
      if (disposed) return Promise.resolve();
      if (state === "playing" || state === "loading") return Promise.resolve();
      if (state === "paused") return resume();
      // Created or resumed here, inside the member's click, so the browser allows sound.
      ctx = ctx || opts.getContext();
      if (ctx && ctx.state === "suspended" && typeof ctx.resume === "function") ctx.resume();
      opts.claim(api);
      var mark = ++generation;
      if (buffer) {
        startSource();
        return Promise.resolve();
      }
      setState("loading", "Getting the question audio…");
      // The request is made at once, inside the click. A synchronous throw becomes a rejection, handled below.
      var request;
      try { request = Promise.resolve(opts.fetchAudio(questionId)); } catch (err) { request = Promise.reject(err); }
      return request
        .then(function (bytes) {
          if (!isCurrent(mark)) return null;
          return ctx.decodeAudioData(bytes);
        })
        .then(function (decoded) {
          if (!decoded || !isCurrent(mark)) return;
          buffer = decoded;
          startSource();
        })
        .catch(function (err) {
          if (!isCurrent(mark)) return;
          var text = err && err.memberMessage ? err.memberMessage : FALLBACK_MESSAGE;
          setState("error", text);
        });
    }

    function pause() {
      if (disposed || state !== "playing" || !ctx) return Promise.resolve();
      setState("paused", "Paused.");
      return Promise.resolve(typeof ctx.suspend === "function" ? ctx.suspend() : null).catch(function () {});
    }

    function resume() {
      if (disposed || state !== "paused" || !ctx) return Promise.resolve();
      opts.claim(api);
      setState("playing", "Playing the question.");
      return Promise.resolve(typeof ctx.resume === "function" ? ctx.resume() : null).catch(function () {});
    }

    function replay() {
      if (disposed || !buffer) return Promise.resolve();
      generation += 1;
      opts.claim(api);
      ctx = ctx || opts.getContext();
      if (typeof ctx.resume === "function" && ctx.state === "suspended") ctx.resume();
      startSource();
      return Promise.resolve();
    }

    // Stops audio and forgets any reply still on its way, but keeps the decoded question for Replay.
    function halt() {
      generation += 1;
      stopSource();
      if (state !== "idle" && state !== "error") setState("idle", "");
    }

    // Stops everything and drops the decoded question. The next Listen fetches it again.
    function cancel() {
      generation += 1;
      stopSource();
      buffer = null;
      setState("idle", "");   // always reported, so the Replay control hides even when nothing was playing
      opts.forget(api);
    }

    function dispose() {
      cancel();
      disposed = true;
    }

    function toggleMute() {
      muted = !muted;
      if (gain) gain.gain.value = muted ? 0 : 1;
      emit();
      return muted;
    }

    function setSpeed(value) {
      var next = Number(value);
      if (SPEEDS.indexOf(next) === -1) return speed;
      speed = next;
      if (source) source.playbackRate.value = speed;
      emit();
      return speed;
    }

    var api = {
      play: play,
      pause: pause,
      resume: resume,
      replay: replay,
      halt: halt,
      cancel: cancel,
      dispose: dispose,
      toggleMute: toggleMute,
      setSpeed: setSpeed,
      getState: function () { return { state: state, message: message, muted: muted, speed: speed, hasAudio: !!buffer }; },
      questionId: questionId,
    };
    return api;
  }

  // The on-page controls for one question: one Listen/Pause/Resume toggle, Replay, Mute and speed. Each button keeps its
  // visible words as its accessible name, and the toggle keeps its element when its label changes, so keyboard focus stays put.
  // Returns the row element. The question's player is created here, inside the given registry.
  function createSpeechControls(registry, questionId, doc) {
    var row = doc.createElement("div");
    row.className = "speech-row";
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", "Listen to this question");

    var toggle = doc.createElement("button");
    toggle.type = "button";
    toggle.className = "secondary-btn speech-toggle-btn";
    toggle.textContent = "Listen to question";

    var replay = doc.createElement("button");
    replay.type = "button";
    replay.className = "secondary-btn speech-replay-btn";
    replay.textContent = "Replay";
    replay.hidden = true;

    var mute = doc.createElement("button");
    mute.type = "button";
    mute.className = "secondary-btn speech-mute-btn";
    mute.textContent = "Mute";
    mute.setAttribute("aria-pressed", "false");

    var speedLabel = doc.createElement("label");
    speedLabel.className = "speech-speed-label";
    speedLabel.appendChild(doc.createTextNode("Speed "));
    var speed = doc.createElement("select");
    speed.className = "speech-speed";
    SPEEDS.forEach(function (value) {
      var option = doc.createElement("option");
      option.value = String(value);
      option.textContent = value + "x";
      if (value === 1) option.selected = true;
      speed.appendChild(option);
    });
    speedLabel.appendChild(speed);

    var status = doc.createElement("p");
    status.className = "speech-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");

    function render(view) {
      if (view.state === "playing") toggle.textContent = "Pause";
      else if (view.state === "paused") toggle.textContent = "Resume";
      else toggle.textContent = view.state === "ended" ? "Listen again" : "Listen to question";
      replay.hidden = !view.hasAudio;
      mute.textContent = view.muted ? "Unmute" : "Mute";
      mute.setAttribute("aria-pressed", view.muted ? "true" : "false");
      speed.value = String(view.speed);
      status.textContent = view.message || "";
    }

    var player = registry.create(String(questionId), render);

    toggle.addEventListener("click", function () {
      var s = player.getState().state;
      if (s === "playing") player.pause();
      else if (s === "paused") player.resume();
      else player.play();
    });
    replay.addEventListener("click", function () { player.replay(); });
    mute.addEventListener("click", function () { player.toggleMute(); });
    speed.addEventListener("change", function () { player.setSpeed(speed.value); });

    row.append(toggle, replay, mute, speedLabel, status);
    render(player.getState());
    return row;
  }

  var api = {
    SPEEDS: SPEEDS.slice(),
    FALLBACK_MESSAGE: FALLBACK_MESSAGE,
    isSupported: isSupported,
    createAudioContext: createAudioContext,
    createSpeechRegistry: createSpeechRegistry,
    createSpeechPlayer: createSpeechPlayer,
    createSpeechControls: createSpeechControls,
  };
  root.QuestionSpeech = api;
})(typeof window !== "undefined" ? window : globalThis);
