// Operation keys for saves that can be retried safely (#580, migration 0024; revised for #582 and #583).
// A key names one intended change. The page keeps it from the first send until the server gives a definite answer, and sends the
// same key again only for the identical request. So a lost reply can be resolved from the server's receipt instead of by a second save.
//
// Each attempt is settled on its own: begin() returns the key and a finish(status) that releases only that attempt's key. A late reply
// can therefore never clear a newer intent that shares its slot (#582). Several unresolved intents can share a slot; none overwrites another.
//
// An owner-scoped attempt (#583) is bound to its owner and to its operation kind (the part of the slot before the first ":", such as
// "compare-skill"). No key is shared across owners, and one owner's record is never replaced by another's. The tab's sessionStorage keeps
// only the owner scope, the operation kind and the key: never the slot's name, the request content or a token. So a reload can ask the
// server what happened (reconcile). A fresh page that has no memory of an owner's attempts of a kind refuses (notSent) a new send of that kind
// while the record of an unconfirmed attempt stands, rather than making a second key. An owner-scoped attempt is also refused when storage
// cannot be read or written. A 404 receipt answer means "no receipt yet", not "not saved", so its record is kept. Nothing is re-sent automatically.
// Once an answer is uncertain, its key is kept until a definite success or a confirmed receipt. A later refusal, a request that never left
// the page, or a storage failure does not release that key (#584).
// Since #585: a record list with any malformed entry is unreadable, so a scoped send is refused and nothing is written over it. A definite
// 2xx is final for its key: a later uncertain answer cannot reopen it, and its record is removed at once. reconcile reports
// "unable-to-check" when the list cannot be read, and probes nothing.
// Since #586: storage that throws when read, and a stored value that is empty, are both unreadable (fail closed; nothing is written over
// them). A definite 2xx that lands while a receipt lookup is in flight is final for that owner and key: a 404 answered for that key
// afterwards is reported as saved. Absence of a record is never taken as a save.
// Since #587: success is monotonic within a receipt lookup window. Once an authoritative success for an owner and key (a definite 2xx, or a
// 200 whose route is the one expected) is seen while a lookup is open, every lookup for that owner and key in the same window reports
// saved, whichever answers first. A later 404, an uncertain answer, a route mismatch or a missing record never reverses it. The window
// closes when the last lookup ends, so a later lookup decides from the server's answer alone.
// Since #589: an attempt that reuses a key already confirmed by a definite 2xx or a confirmed receipt does not record that key again as
// unconfirmed. A sibling still in flight keeps the key, and storage is still checked, so nothing is recorded that the server has settled.
(function (g) {
  "use strict";

  const held = new Map(); // slot name -> [{ key, digest, scope, inFlight, unresolved }]
  let reconciling = 0; // receipt lookups in flight (#586)
  const confirmedInWindow = new Set(); // "owner|key" of authoritative successes seen while a lookup is open (#586, #587)
  const STORE = "ct.operationKeys.v1";
  const KEY_SHAPE = /^[A-Za-z0-9_-]{22,64}$/;
  const HOLD_MESSAGE = "Nothing was sent. An earlier save of this kind has not been confirmed yet. Check your Skills list before you add it again.";
  const STORAGE_MESSAGE = "Nothing was sent. This page cannot keep the record needed to check this save safely. Check your Skills list before you try again.";

  // A key must be unguessable. Without secure randomness no key is made, and the save is not sent (it is marked notSent).
  function randomKey() {
    const c = g.crypto;
    if (c && typeof c.randomUUID === "function") return c.randomUUID();
    if (!c || typeof c.getRandomValues !== "function") {
      const err = new Error("This browser cannot make a safe save key, so nothing was saved. Try again in a different browser.");
      err.notSent = true;
      throw err;
    }
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function refusal(message) {
    const err = new Error(message);
    err.notSent = true;
    return err;
  }

  // Any 5xx and a 408 may come after the write was committed, and a reply that never arrived (no status) is the same case. Only a 4xx
  // other than 408 saved nothing.
  function answerIsUncertain(status) {
    return !status || status === 408 || status >= 500;
  }

  // Only a 2xx answer shows that the server accepted the operation under this key.
  function isSuccess(status) {
    return status >= 200 && status < 300;
  }

  // The operation kind of a slot: the fixed prefix before the first ":". Slot names carry request data after it, so only the prefix is stored.
  function kindOf(slot) {
    const s = String(slot);
    const i = s.indexOf(":");
    return i < 0 ? s : s.slice(0, i);
  }

  function entriesFor(slot) {
    return held.get(slot) || [];
  }

  // The entry for this slot, owner and payload. The same request for the same owner in the same slot keeps its entry and key. A different
  // request, or another owner, gets its own entry (#583).
  function entryFor(slot, payload, scope) {
    const owner = scope || null;
    const digest = JSON.stringify(payload);
    const list = entriesFor(slot);
    // Attempts in flight share one key until all of them have answered (#582). A released key is never reused: the next request is a new intent.
    const same = list.find((e) => e.digest === digest && e.scope === owner);
    if (same) return same;
    const fresh = { key: randomKey(), digest, scope: owner, inFlight: 0, unresolved: false, done: false };
    held.set(slot, list.concat([fresh]));
    return fresh;
  }

  function release(slot, entry) {
    const list = entriesFor(slot);
    const rest = list.filter((e) => e !== entry);
    if (rest.length) held.set(slot, rest);
    else held.delete(slot);
    forgetDurable(entry.key, entry.scope);
  }

  // Releases the entry once nothing is in flight and no uncertain answer still needs its key (#584).
  function settleIdle(slot, entry) {
    if (entry.inFlight <= 0 && !entry.unresolved) release(slot, entry);
  }

  // This page has its own attempts for this owner and operation kind (in memory). Its per-slot rules then apply and nothing is held.
  function pageKnows(owner, kind) {
    for (const [slot, list] of held) {
      if (kindOf(slot) === kind && list.some((e) => e.scope === owner)) return true;
    }
    return false;
  }

  // --- durable record: owner scope, operation kind and key only (no slot name, no request content) -------------------------------

  function validRecord(r) {
    return !!r && typeof r === "object" && typeof r.key === "string" && KEY_SHAPE.test(r.key)
      && typeof r.scope === "string" && r.scope !== "" && typeof r.kind === "string" && r.kind !== "";
  }

  // The records, or null when storage is missing, cannot be read, or holds anything other than a list of valid records. A malformed entry
  // makes the whole list unreadable: it is never skipped, so a scoped attempt is refused rather than made on a guess (#585). A scoped
  // attempt needs a readable list before it may send. Since #586, reading the storage object itself may throw, and that is inside the
  // try as well. Only an absent value counts as an empty list; an empty stored value is unreadable.
  function storeList() {
    try {
      const store = g.sessionStorage;
      if (!store) return null;
      const raw = store.getItem(STORE);
      if (raw === null) return [];
      if (typeof raw !== "string" || raw === "") return null;
      const list = JSON.parse(raw);
      if (!Array.isArray(list) || !list.every(validRecord)) return null;
      return list;
    } catch (err) {
      return null;
    }
  }

  // Writes the list. Returns false when storage is missing or refuses the write.
  function storeWrite(list) {
    try {
      if (!g.sessionStorage) return false;
      if (list.length) g.sessionStorage.setItem(STORE, JSON.stringify(list));
      else g.sessionStorage.removeItem(STORE);
      return true;
    } catch (err) {
      return false;
    }
  }

  // Adds the record. Returns false, and writes nothing, when the current records cannot be read: an unreadable list is never taken as
  // empty, so a prior record is never overwritten (#584). Only this owner's record with the same key is replaced; another owner's record
  // is kept even where it carries the same key (#586). A key already confirmed (`confirmed`) is never recorded again (#589): the write
  // then only checks that storage still accepts writes, so an owner-scoped attempt is still refused when it cannot be recorded.
  function rememberDurable(scope, kind, key, confirmed) {
    const list = storeList();
    if (list === null) return false;
    const rest = list.filter((r) => !(r.key === key && r.scope === scope));
    return storeWrite(confirmed ? rest : rest.concat([{ scope, kind, key }]));
  }

  // Removes this owner's record for the key. Nothing is removed when the list cannot be read, and nothing is written then (#584, #585).
  function forgetDurable(key, scope) {
    if (!scope) return;
    const before = storeList();
    if (before === null) return;
    const after = before.filter((r) => !(r.key === key && r.scope === scope));
    if (after.length !== before.length) storeWrite(after);
  }

  // The owner-and-key name of a definite answer seen while a receipt lookup is in flight (#586).
  function ownerKey(scope, key) {
    return scope + "|" + key;
  }

  // A definite 2xx is final for its key (#585): its record goes at once, and a later uncertain answer for that key cannot reopen it. A
  // definite refusal changes nothing. An uncertain answer keeps the key until a definite success or a confirmed receipt (#584).
  function markAnswer(entry, status) {
    if (entry.done) return;
    if (isSuccess(status)) {
      entry.done = true;
      entry.unresolved = false;
      forgetDurable(entry.key, entry.scope);
      if (reconciling > 0 && entry.scope) confirmedInWindow.add(ownerKey(entry.scope, entry.key));
    } else if (answerIsUncertain(status)) {
      entry.unresolved = true;
    }
  }

  // A receipt confirmed that this key was saved for this owner: its durable record goes, and the in-memory entry for it is retired, so the
  // same request later is a new intent with a new key (#584). Another owner's entry or record is never touched (#585).
  function confirmSaved(scope, key) {
    forgetDurable(key, scope);
    for (const [slot, list] of Array.from(held)) {
      for (const entry of list.filter((e) => e.key === key && e.scope === scope)) {
        entry.done = true;
        entry.unresolved = false;
        settleIdle(slot, entry);
      }
    }
  }

  // An opaque owner scope for the durable record: SHA-256 of the signed-in person's subject from the access token. Without it (no Web
  // Crypto, or an unreadable token) the attempt is kept in memory only.
  async function scopeFor(accessToken) {
    try {
      const part = String(accessToken || "").split(".")[1];
      if (!part || !g.crypto || !g.crypto.subtle || typeof g.TextEncoder !== "function") return null;
      let b64 = part.replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      const claims = JSON.parse(g.atob(b64));
      if (!claims || typeof claims.sub !== "string" || !claims.sub) return null;
      const digest = await g.crypto.subtle.digest("SHA-256", new g.TextEncoder().encode("ct-operation-scope:" + claims.sub));
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    } catch (err) {
      return null;
    }
  }

  // --- attempts --------------------------------------------------------------------------------------------------------------

  // One attempt at a keyed save. `headers` carries the key; `finish(status)` settles this attempt and must be called once (later calls are
  // ignored). A missing status (network failure, exception) counts as uncertain. `scope`, when given, keeps the key durable for that owner.
  // Throws (notSent) without making a key when an owner-scoped attempt cannot be recorded safely (#583).
  function begin(slot, payload, scope) {
    const owner = scope || null;
    const kind = kindOf(slot);
    if (owner) {
      // An owner-scoped attempt needs a readable record list, even on a page that already knows this kind (#584). A fresh page must also not
      // make a second key for this owner's operation kind while an earlier attempt of that kind is unconfirmed (#583).
      const list = storeList();
      if (list === null) throw refusal(STORAGE_MESSAGE);
      if (!pageKnows(owner, kind) && list.some((r) => r.scope === owner && r.kind === kind)) throw refusal(HOLD_MESSAGE);
    }
    const entry = entryFor(slot, payload, owner);
    entry.inFlight += 1;
    // A sibling attempt of a key that is already confirmed is answered by the server's replay. It must not re-create an unconfirmed record,
    // which would make a fresh page refuse a different save of this kind (#588 residual 1; #589).
    if (owner && !rememberDurable(owner, kind, entry.key, entry.done)) {
      entry.inFlight -= 1;
      settleIdle(slot, entry);
      throw refusal(STORAGE_MESSAGE);
    }
    let settled = false;
    return {
      key: entry.key,
      headers: { "Idempotency-Key": entry.key },
      finish(status) {
        if (settled) return;
        settled = true;
        entry.inFlight -= 1;
        markAnswer(entry, status);
        settleIdle(slot, entry);
      },
      // The request never left the page, so this attempt saved nothing. An earlier uncertain attempt's key is still held (#584).
      notSent() {
        if (settled) return;
        settled = true;
        entry.inFlight -= 1;
        settleIdle(slot, entry);
      },
    };
  }

  // One keyed request with its attempt. `send(headers)` performs the fetch and returns the response; the attempt is settled from its status,
  // or as uncertain when the request throws. Resolves to the response.
  async function run(slot, payload, scope, send) {
    const op = begin(slot, payload, scope);
    let res;
    try {
      res = await send(op.headers);
    } catch (err) {
      if (err && err.notSent) op.notSent();
      else op.finish(0);
      throw err;
    }
    op.finish(res.status);
    return res;
  }

  // Legacy, slot-wide form. New code uses begin(). Kept so existing callers and tests behave as before.
  function keyFor(slot, payload) {
    return entryFor(slot, payload).key;
  }

  // Headers to add to a keyed request, e.g. { "Idempotency-Key": "…" }.
  function headersFor(slot, payload) {
    return { "Idempotency-Key": keyFor(slot, payload) };
  }

  // Releases every key in the slot (legacy form).
  function settle(slot) {
    for (const entry of entriesFor(slot).slice()) release(slot, entry);
  }

  // After an answer (legacy, slot-wide form): idle keys are released for a success or a definite refusal, and kept for an uncertain answer.
  function resolve(slot, status) {
    for (const entry of entriesFor(slot).slice()) {
      markAnswer(entry, status);
      settleIdle(slot, entry);
    }
  }

  // After a reload or a sign-in: asks the server about each key this tab recorded for this owner. `probe(key, kind)` resolves to the receipt
  // lookup's answer: { status, route } (or a bare HTTP status). Only a 200 whose route is the one `routeFor(kind)` expects counts as saved,
  // and that record is removed. A 404 means no receipt yet, not a refusal, so its record is kept. Every other answer is kept too. A
  // 200 for a different operation is kept and reported as route-mismatch (#583). Nothing is sent again here. When the record list cannot be
  // read, nothing is probed or changed, and the single outcome is "unable-to-check": an empty result would wrongly claim nothing is pending (#585).
  async function reconcile(scope, probe, routeFor) {
    const records = storeList();
    if (records === null) return [{ key: null, kind: null, saved: null, state: "unable-to-check" }];
    // A definite 2xx for this owner and key that lands while a lookup is in flight is recorded (#586). That record is cleared when the
    // last lookup ends, so nothing accumulates between lookups.
    reconciling += 1;
    try {
      return await lookUp(scope, records, probe, routeFor);
    } finally {
      reconciling -= 1;
      if (reconciling === 0) confirmedInWindow.clear();
    }
  }

  async function lookUp(scope, records, probe, routeFor) {
    const outcomes = [];
    for (const record of records.filter((r) => r.scope === scope)) {
      let answer = { status: 0 };
      try {
        const got = await probe(record.key, record.kind);
        answer = typeof got === "number" ? { status: got } : got || { status: 0 };
      } catch (err) {
        answer = { status: 0 };
      }
      const expected = typeof routeFor === "function" ? routeFor(record.kind) : null;
      const base = { key: record.key, kind: record.kind };
      const pair = ownerKey(scope, record.key);
      if (confirmedInWindow.has(pair)) {
        // An authoritative success for this owner and key was already seen in this window: a definite 2xx (#586), or a route-verified receipt
        // from an overlapping lookup (#587). It is final, so this answer does not undo it, whichever completes first. Only that success
        // counts: a record that has gone is never taken as a save.
        outcomes.push({ ...base, saved: true, state: "saved" });
        confirmSaved(scope, record.key);
      } else if (answer.status === 200 && expected && answer.route === expected) {
        confirmedInWindow.add(pair);
        outcomes.push({ ...base, saved: true, state: "saved" });
        confirmSaved(scope, record.key);
      } else if (answer.status === 200 && expected) {
        outcomes.push({ ...base, saved: null, state: "route-mismatch" });
      } else if (answer.status === 200) {
        // No expected route to check the answer against, so a 200 proves nothing about this save (#584).
        outcomes.push({ ...base, saved: null, state: "unknown" });
      } else if (answer.status === 404) {
        outcomes.push({ ...base, saved: null, state: "not-confirmed" });
      } else {
        outcomes.push({ ...base, saved: null, state: "unknown" });
      }
    }
    return outcomes;
  }

  const api = { keyFor, headersFor, begin, run, settle, resolve, answerIsUncertain, scopeFor, reconcile };
  g.CTOperationKeys = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
