// Draft privacy wording (#714): what the My LinkedIn notice and the Privacy page say is sent to the AI provider, and the
// deletion and secure-transfer claims they no longer make. The behavior behind the words is checked in test_ai_disclosure.py
// and test_picture_pdf.py.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const FE = path.join(__dirname, "..", "..", "..", "frontend");
const read = (p) => fs.readFileSync(path.join(FE, p), "utf8");
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const linkedin = read("spotlight.html");
const privacy = text(read("privacy.html").match(/<main class="doc-main">([\s\S]*?)<\/main>/)[1]);
const notice = text(linkedin.match(/<p class="hint privacy-note">([\s\S]*?)<\/p>/)[1]);
const UNVERIFIED = /30 days|typically delete|normally delete|securely/i;

test("the My LinkedIn notice names the provider and each kind of thing the review sends", () => {
  assert.match(notice, /to our AI provider, Anthropic:/);
  assert.match(notice, /your pasted text, your screenshots, and the text we read from a PDF or resume you upload/);
  assert.match(notice, /If we can’t read any text from your profile PDF, such as a scan, we send the PDF file itself/);
  assert.match(linkedin, /<p class="hint privacy-note">[\s\S]*?<a href="privacy\.html">Privacy page<\/a>/);
});

test("the My LinkedIn draft builder says what it sends and what it does not save", () => {
  assert.match(text(linkedin), /To write the draft, we send your Career Profile details, and the text from any resume you choose, to our AI provider, Anthropic\. We don’t save the draft to your account\./);
});

test("the Privacy page lists what the free tools send", () => {
  assert.match(privacy, /To create your result, we send our AI provider, Anthropic:/);
  assert.match(privacy, /Text you type or paste\./);
  assert.match(privacy, /The text we read from a file you upload\./);
  assert.match(privacy, /Screenshots you add to the LinkedIn review, sent as pictures\./);
  assert.match(privacy, /The PDF file itself, if we can’t read any text from a LinkedIn profile PDF, such as a scan\./);
});

test("the Privacy page lists what dashboard AI features send, including saved details and the name and contact line", () => {
  assert.match(privacy, /What AI features send\./);
  assert.match(privacy, /Details from your Career Profile, such as your roles, skills, education, and certifications\./);
  assert.match(privacy, /Your name and contact line, including any links on it, when you build a resume\./);
  assert.match(privacy, /The PDF file itself, if we can’t read any text from a resume PDF you import, such as a scan\./);
});

test("neither page promises when the provider deletes, claims secure transfer, or says screenshots are never saved", () => {
  for (const page of [text(linkedin), privacy]) assert.doesNotMatch(page, UNVERIFIED);
  assert.doesNotMatch(text(linkedin), /We don’t save your screenshots|We do not keep your profile information/);
});
