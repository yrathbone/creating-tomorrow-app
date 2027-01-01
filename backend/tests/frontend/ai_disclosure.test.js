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
  assert.match(notice, /we send your text and screenshots to our AI provider, Anthropic\./);
  assert.match(notice, /If you upload a document, we send the text we read from it\./);
  assert.match(notice, /If you upload a profile PDF and we can’t read any text from it, such as a scan, we send the whole PDF file\./);
  assert.match(linkedin, /<p class="hint privacy-note">[\s\S]*?<a href="privacy\.html">Privacy page<\/a>/);
});

test("the My LinkedIn draft builder says what it sends and what it does not save", () => {
  assert.match(text(linkedin), /To write the draft, we send your Career Profile details, and the text from any resume you choose, to our AI provider, Anthropic\. We don’t save the draft to your account\./);
});

test("the Privacy page lists what the free tools send", () => {
  assert.match(privacy, /To create your result, we send our AI provider, Anthropic:/);
  assert.match(privacy, /Text you type or paste\./);
  assert.match(privacy, /The text we read from a document you upload\./);
  assert.match(privacy, /Screenshots you add to the LinkedIn review, sent as pictures\./);
  assert.match(privacy, /The whole PDF file, if you upload a LinkedIn profile PDF and we can’t read any text from it, such as a scan\./);
});

test("the Privacy page lists what dashboard AI features send, including saved details and the name and contact line", () => {
  assert.match(privacy, /What AI features send\./);
  assert.match(privacy, /Details from your Career Profile, such as your roles, skills, education, and certifications\./);
  assert.match(privacy, /Your name and contact line, including any links on it, when you build a resume\./);
  assert.match(privacy, /The whole PDF file, if you import a resume PDF and we can’t read any text from it, such as a scan\./);
});

test("neither page promises when the provider deletes, claims secure transfer, or says screenshots are never saved", () => {
  for (const page of [text(linkedin), privacy]) assert.doesNotMatch(page, UNVERIFIED);
  assert.doesNotMatch(text(linkedin), /We don’t save your screenshots|We do not keep your profile information/);
});

test("the Privacy page says interview answers and import drafts may be kept, with no expiry promise", () => {
  assert.match(privacy, /When you answer questions for a job comparison or a tailored resume, we may keep your answers with that work\./);
  assert.match(privacy, /we keep a draft of the details we find in it and your answers, before you confirm them/);
  assert.match(privacy, /Saving a resume doesn’t erase the answers kept with its job comparison\./);
  assert.doesNotMatch(privacy, /until you (save|discard|delete)/);
});

test("neither page makes a blanket storage, deletion-timing or anonymity claim", () => {
  for (const page of [text(linkedin), privacy]) {
    assert.doesNotMatch(page, /in our database|nothing is saved here|straight away|everything saved|anonymous|review isn’t saved,/i);
  }
  assert.match(privacy, /This doesn’t cover any backups, or information already sent to Anthropic\./);
  assert.match(privacy, /We don’t promise when Anthropic deletes it\./);
});

const htmlPages = (dir = FE) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? htmlPages(path.join(dir, e.name)) : e.name.endsWith(".html") ? [path.relative(FE, path.join(dir, e.name))] : []);

test("no page on the site makes a retention, storage or anonymity promise that the Privacy page does not make", () => {
  const pages = htmlPages();
  assert.ok(pages.length > 15, "the whole site is checked");
  for (const p of pages) {
    assert.doesNotMatch(text(read(p)), /(delete|deleted|deletes)[^.]*30 days|securely|free tools don’t keep|We do not keep your|fully anonymous|anonymous tools|not retained|straight away|permanently delete|delete everything/i, p);
  }
});

test("the consent screen and the Privacy page describe account deletion, resume drafts and the PDF case in the same words", () => {
  const consent = text(read("career/login.html"));
  for (const same of [
    "If you delete your account. Your saved information is removed from our live database, and then your sign-in account is removed. If that last step doesn’t go through, email us for help. This doesn’t cover any backups, or information already sent to Anthropic.",
    "When you import a resume, we keep a draft of the details we find in it and your answers, before you confirm them, so you can come back to it.",
  ]) {
    assert.ok(privacy.includes(same), "Privacy: " + same);
    assert.ok(consent.includes(same), "consent: " + same);
  }
  assert.match(consent, /If you import a resume PDF and we can’t read any text from it, such as a scan, we send the whole PDF file\./);
});
