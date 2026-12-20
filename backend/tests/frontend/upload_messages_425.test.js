// Assignment #460 (workstream B): the member-facing allowlist must show the exact, safe upload-screening sentences the
// server writes for a 400 (REFUSED_WORD, REFUSED_PDF) and the exact bot-check sentence for a 403 (turnstile.FAILED_MESSAGE).
// Everything else, at any status, still gets the plain generic sentence. Synthetic strings only; no network.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const errors = require(path.join(__dirname, "..", "..", "..", "frontend", "member-errors.js"));
const GENERIC = "We couldn’t finish this step just now. Please try again in a few minutes.";

// Copied exactly from backend/upload_screen.py and backend/turnstile.py.
const REFUSED_WORD = "That Word file contains macros, embedded objects, or remote content, which we can’t accept. Save it again as a plain .docx, or paste the text instead.";
const REFUSED_PDF = "That PDF contains scripts, attachments, or interactive content, which we can’t accept. Save or print it again as a plain PDF, or paste the text instead.";
const FAILED_MESSAGE = "We couldn’t confirm that you’re a person. Please reload the page and try again. If you use a privacy or ad blocker, please allow challenges.cloudflare.com for this site.";
const UPSTREAM = "Upstream connection failed at internal.example.test";

test("the exact upload-refusal sentences are shown at 400", () => {
  assert.strictEqual(errors.messageFor(400, REFUSED_WORD), REFUSED_WORD);
  assert.strictEqual(errors.messageFor(400, REFUSED_PDF), REFUSED_PDF);
});

// Assignment #464 (Codex P3 on #425): the server sends these refusals only as HTTP 400, so 413 must not show them.
test("the upload-refusal sentences are not shown at 413", () => {
  assert.strictEqual(errors.messageFor(413, REFUSED_WORD), GENERIC);
  assert.strictEqual(errors.messageFor(413, REFUSED_PDF), GENERIC);
  assert.strictEqual(errors.textFor(errors.memberError(413, REFUSED_PDF)), GENERIC);
});

test("other legitimate 413 messages are still shown at 413", () => {
  assert.strictEqual(errors.messageFor(413, "File too large (5 MB max)."), "File too large (5 MB max).");
  assert.strictEqual(errors.messageFor(413, "That PDF is too large (20 MB max)."), "That PDF is too large (20 MB max).");
});

test("the exact bot-check sentence is shown at 403, and only there", () => {
  assert.strictEqual(errors.messageFor(403, FAILED_MESSAGE), FAILED_MESSAGE);
  assert.strictEqual(errors.messageFor(400, FAILED_MESSAGE), GENERIC, "the bot-check sentence is not an input message");
  assert.strictEqual(errors.messageFor(403, REFUSED_WORD), GENERIC, "an upload refusal is not a 403");
  assert.strictEqual(errors.messageFor(500, FAILED_MESSAGE), GENERIC);
});

test("changed or extended versions and unknown 403 text stay generic", () => {
  assert.strictEqual(errors.messageFor(400, REFUSED_WORD + " " + UPSTREAM), GENERIC);
  assert.strictEqual(errors.messageFor(403, FAILED_MESSAGE.replace("person", "robot")), GENERIC);
  assert.strictEqual(errors.messageFor(403, UPSTREAM), GENERIC);
  assert.strictEqual(errors.messageFor(403, ""), GENERIC);
});

test("the end-to-end helper returns the safe sentence as a member message", () => {
  assert.strictEqual(errors.textFor(errors.memberError(403, FAILED_MESSAGE)), FAILED_MESSAGE);
  assert.strictEqual(errors.textFor(errors.memberError(400, REFUSED_PDF)), REFUSED_PDF);
  assert.strictEqual(errors.textFor(errors.memberError(403, UPSTREAM)), GENERIC);
});
