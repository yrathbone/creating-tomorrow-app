// Request status registry (#609, A2 first flow): an owner-bound, in-memory record of this page's own tracked requests. The Requests panel
// (requestsPanel.js) is built from its summary as Active, Needs attention and Ready. Nothing is stored, no DOM is touched, and the registry
// never sends, retries or re-sends a request.
//
// Only an operation listed in OPERATIONS can start, and only for a verified account. Each start returns a handle that the registry alone
// issues. A handle is accepted only while its account, its generation and its record are all still current, and only as the very object
// that start() returned. A copy or a look-alike object is refused.
//
// Settling is endpoint-specific. A definite success needs HTTP 200 and the confirm() check of that operation, which reads the expected
// answer (for general-build: the generated resume and the id of the resume version the server saved). Any other 2xx, including 202, is not
// complete. A refusal is a 4xx other than 408 and 429. A timeout, 408, 429, 5xx, a redirect or no answer at all (null) is uncertain. A
// confirmed success may replace an uncertain answer. A refusal or a weaker answer never replaces a settled outcome. A status that is not an
// integer from 100 to 599 settles nothing and is reported as "invalid".
//
// A change of account, a sign-out or a page lock clears every record and bumps the generation, so a late answer is discarded and nothing from
// the old account comes back. Only one request of a type may be active for an account at a time.
(function (g) {
  "use strict";

  // Only operations that are wired end to end are listed. A type that is not listed cannot start, so the summary never claims a flow that
  // is not tracked. general-build saves a resume version on the server, so an uncertain answer may mean that something was saved.
  const OPERATIONS = Object.freeze({
    "general-build": Object.freeze({
      label: "General resume",
      confirm: confirmGeneralBuild,
    }),
  });

  // Fixed copy only: no server text is ever shown. The wording is the Dot copy approved on Dec 25 (queue #280 8078424319), with "resume" written
  // without an accent as the founder's Dec 6 American English decision and the copy guardrail require (flagged for founder confirmation). Each
  // message is used only on its own domain evidence, and an uncertain answer never reads as a failure or as a save.
  const MESSAGES = Object.freeze({
    active: "We’re working on your resume.",
    ready: "Your resume is ready to review.",
    rejected: "We couldn’t create your resume.",
    uncertain: "We couldn’t confirm whether your changes were saved.",
  });

  const CANONICAL_ID = /^[1-9][0-9]*$/;

  let owner = null; // the verified account id as a canonical string, or null when nobody is verified
  let generation = 0; // bumped by every change of account, sign-out and page lock
  let seq = 0;
  let records = new Map(); // record id -> record
  const issued = new WeakMap(); // handle object -> its record; holds only handles that start() returned

  // The verified /api/career/me id: a positive safe integer, as a number or as its canonical string. Anything else is no owner.
  function normalizeOwner(id) {
    if (typeof id === "number") return Number.isSafeInteger(id) && id > 0 ? String(id) : null;
    if (typeof id === "string" && CANONICAL_ID.test(id) && Number.isSafeInteger(Number(id)) && String(Number(id)) === id) return id;
    return null;
  }

  // The expected answer of POST /api/career/build-general-resume, by the one shared rule (generalResumeResult.js, loaded first). The rule
  // checks the generated resume's shape and the id of the version the server saved. Without that rule nothing is Ready.
  function confirmGeneralBuild(body) {
    const rule = g.CTGeneralResumeResult;
    return !!rule && rule.isReadyBody(body);
  }

  function isHttpStatus(status) {
    return Number.isInteger(status) && status >= 100 && status <= 599;
  }

  function dropAll() {
    generation += 1;
    records = new Map();
  }

  // Called with the id that /api/career/me verified. The same account keeps its records. A different account, or an id that is not
  // verified, clears everything: records from one account are never shown to, or settled for, another.
  function setOwner(id) {
    const next = normalizeOwner(id);
    if (next !== null && next === owner) return;
    dropAll();
    owner = next;
  }

  // Sign-out and page lock: nobody is verified, and every record and every outstanding handle is discarded.
  function clear() {
    dropAll();
    owner = null;
  }

  function currentOwner() {
    return owner;
  }

  // (#610) True while a request of this type is still in progress for the verified account. A caller refuses to send a duplicate then.
  function hasActive(type) {
    if (owner === null) return false;
    for (const rec of records.values()) {
      if (rec.type === type && rec.state === "active") return true;
    }
    return false;
  }

  // (#610) The state of a handle this registry issued and that is still current: "active", "ready", "rejected" or "uncertain". Null when the
  // handle is not current, so the caller treats the answer as belonging to nothing on this page.
  function stateOf(handle) {
    const found = currentRecord(handle);
    return found.status === "current" ? found.rec.state : null;
  }

  // (#610) A request that was never sent (the page refused it before any write) is a known failure, not an uncertain one. Only an active
  // record of a current handle changes.
  function refuseUnsent(handle) {
    const found = currentRecord(handle);
    if (found.status !== "current") return found.status;
    if (found.rec.state !== "active") return "ignored";
    found.rec.state = "rejected";
    return "settled";
  }

  // Starts a record for the verified account and returns its handle. Returns null when nothing may start: no verified account, a type that
  // is not wired, a binding (none applies to these operations), or a request of the same type that is still active. Null means that no
  // request should be sent. (#610) A caller that is refused for a duplicate or an unverified account must not send the request untracked.
  function start(type, binding) {
    if (owner === null || !Object.prototype.hasOwnProperty.call(OPERATIONS, type)) return null;
    if (binding !== undefined && binding !== null) return null;
    for (const rec of records.values()) {
      if (rec.type === type && rec.state === "active") return null;
    }
    seq += 1;
    const id = "r" + seq;
    const handle = Object.freeze({ id, type, owner, generation });
    const rec = { id, type, owner, generation, state: "active", handle };
    records.set(id, rec);
    issued.set(handle, rec);
    return handle;
  }

  // The record of a handle the registry issued, if the handle is still current; otherwise null.
  function currentRecord(handle) {
    const rec = issued.get(handle); // a primitive or an unissued object gives undefined
    if (!rec) return { status: "invalid" };
    if (rec.generation !== generation || rec.owner !== owner || records.get(rec.id) !== rec) return { status: "discarded" };
    return { status: "current", rec };
  }

  // Reads one answer. A null status means that no answer came back at all.
  function classify(type, status, body) {
    if (status === null) return "uncertain";
    if (status === 200 && OPERATIONS[type].confirm(body)) return "ready";
    if (status >= 400 && status < 500 && status !== 408 && status !== 429) return "rejected";
    return "uncertain";
  }

  // Settles one record with the answer of its request. Returns one of: "settled" (the state changed), "ignored" (already final, or only a
  // weaker answer), "discarded" (a stale handle: another account, a sign-out, a lock or a removed record), "invalid" (not a handle the
  // registry issued, or a malformed status). Nothing changes unless the result is "settled".
  function settle(handle, status, body) {
    const found = currentRecord(handle);
    if (found.status !== "current") return found.status;
    if (status !== null && !isHttpStatus(status)) return "invalid";
    const rec = found.rec;
    if (rec.state === "ready" || rec.state === "rejected") return "ignored";
    const outcome = classify(rec.type, status, body);
    if (rec.state === "uncertain") {
      if (outcome !== "ready") return "ignored"; // only a confirmed success may replace an uncertain answer
      rec.state = "ready";
      return "settled";
    }
    rec.state = outcome;
    return "settled";
  }

  // Groups the records of the verified account. Each item carries only the fixed label, the state and the fixed message: no record id, no
  // account id, no binding, no payload and no server text. Returns new objects, so a caller cannot change the registry through them.
  function summary() {
    const out = { active: [], needsAttention: [], ready: [] };
    if (owner === null) return out;
    for (const rec of records.values()) {
      const item = { label: OPERATIONS[rec.type].label, state: rec.state, message: MESSAGES[rec.state] };
      if (rec.state === "active") out.active.push(item);
      else if (rec.state === "ready") out.ready.push(item);
      else out.needsAttention.push(item);
    }
    return out;
  }

  // (#610) outcomeOf is the same pure rule that settle() applies, so a caller can check its own answer against the registry's.
  const api = { start, settle, setOwner, clear, currentOwner, summary, hasActive, stateOf, refuseUnsent, outcomeOf: classify };
  g.CTRequestStatus = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
