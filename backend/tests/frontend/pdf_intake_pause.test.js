// Runs frontend/pdf-intake.js and frontend/guide.js against a fake browser, to prove the pilot pause on PDF intake as the pages
// show it: a page starts in the pilot state (Word and text only) and gets PDF options back only when the server says PDF is on;
// a PDF picked while paused is refused on the spot, with the server's own message; the page never receives the file and is left
// with nothing chosen, even if a file was picked before; a Word or text file is not refused. Also checks the static pages for the same markup, and the homepage guide's wording.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (rel) => fs.readFileSync(path.join(FRONTEND, rel), "utf8");
const PDF_INTAKE_JS = read("pdf-intake.js");
const GUIDE_JS = read("guide.js");
const SERVER_MESSAGE = (() => {
  const py = fs.readFileSync(path.join(__dirname, "..", "..", "pdf_intake.py"), "utf8");
  const block = py.match(/PDF_PAUSED_MESSAGE = \(([\s\S]*?)\n\)/);
  assert.ok(block, "the server's paused message is found in pdf_intake.py");
  return [...block[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join("");
})();
const PDF = { name: "resume.pdf", type: "application/pdf" };
const DOCX = { name: "resume.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
const TXT = { name: "resume.txt", type: "text/plain" };
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
// What a person can see or hear in the refusal place: nothing when it is hidden or empty.
const shownText = (note) => (note.hidden ? "" : note.textContent);

// ---- a small fake DOM: elements with attributes, parents and children; events that capture, target and bubble ----
class Element {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.type = this.attrs.type || "";
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.hidden = Object.prototype.hasOwnProperty.call(attrs, "hidden");
    this.textContent = "";
    this.files = [];
    this._value = "";
  }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    return this.parentNode.children[this.parentNode.children.indexOf(this) + 1] || null;
  }
  get value() {
    return this._value;
  }
  set value(v) {
    this._value = v;
    if (v === "") this.files = [];
  }
  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name);
  }
  getAttribute(name) {
    return this.hasAttribute(name) ? this.attrs[name] : null;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }
  removeAttribute(name) {
    delete this.attrs[name];
  }
  closest(selector) {
    for (let el = this; el; el = el.parentNode) {
      if (selector.startsWith("[") ? el.hasAttribute(selector.slice(1, -1)) : el.tagName === selector.toUpperCase()) return el;
    }
    return null;
  }
  insertAdjacentElement(where, el) {
    if (where !== "afterend") throw new Error("unsupported position " + where);
    const siblings = this.parentNode.children;
    siblings.splice(siblings.indexOf(this) + 1, 0, el);
    el.parentNode = this.parentNode;
    return el;
  }
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }
  append(...kids) {
    kids.forEach((k) => {
      k.parentNode = this;
      this.children.push(k);
    });
    return this;
  }
}

const everything = (el) => [el, ...el.children.flatMap(everything)];

function makeEnvironment(body) {
  const root = new Element("html");
  const captureListeners = {};
  const bubbleListeners = {};
  const doc = {
    readyState: "complete",
    documentElement: root,
    body,
    activeElement: null,
    createElement: (tag) => new Element(tag),
    getElementById: (id) => everything(body).find((el) => el.attrs.id === id) || null,
    querySelectorAll: (selector) => {
      const needed = [...selector.matchAll(/\[([a-zA-Z-]+)\]/g)].map((m) => m[1]);
      return everything(body).filter((el) => needed.every((attr) => el.hasAttribute(attr)));
    },
    addEventListener: (type, fn, capture) => {
      const table = capture === true ? captureListeners : bubbleListeners;
      (table[type] = table[type] || []).push(fn);
    },
  };
  return { doc, root, body, captureListeners, bubbleListeners };
}

// A change event the way a browser delivers it: capture listeners on the document first, then the target, then bubbling.
function pick(env, input, file) {
  const event = { type: "change", target: input, stopped: false, stopImmediatePropagation() { this.stopped = true; }, preventDefault() {} };
  input.files = file ? [file] : [];
  for (const fn of env.captureListeners.change || []) {
    fn(event);
    if (event.stopped) return event;
  }
  for (const fn of input.listeners.change || []) {
    fn(event);
    if (event.stopped) return event;
  }
  for (const fn of env.bubbleListeners.change || []) fn(event);
  return event;
}

// The fixture is a résumé form as the pages build it: a file field with its PDF options, a LinkedIn tip with both wordings.
function resumeForm() {
  const body = new Element("body");
  const form = new Element("form", { id: "upload-form" });
  const label = new Element("label", { class: "field" });
  const span = new Element("span", { "data-pdf-enabled-text": "Your current resume (.docx, .pdf, or .txt)" });
  span.textContent = "Your current resume (.docx or .txt)";
  const input = new Element("input", { type: "file", id: "resume-file", accept: ".docx,.txt", "data-pdf-input": "", "data-pdf-enabled-accept": ".docx,.pdf,.txt" });
  label.append(span, input);
  const pdfList = new Element("ol", { "data-pdf-only": "", hidden: "" });
  const pilotList = new Element("ol", { "data-pdf-paused-only": "" });
  const pausedNote = new Element("p", { "data-pdf-paused-only": "" });
  pausedNote.textContent = "PDF uploads are paused right now.";
  form.append(label, pausedNote, pdfList, pilotList);
  body.append(form);
  return { body, label, input, span, pdfList, pilotList, pausedNote };
}

function serverAnswers(answer) {
  return { fetch: (url) => (String(url) === "/api/pdf-intake-config" ? answer() : Promise.reject(new Error("unexpected " + url))) };
}

async function loadPdfIntake(answer, body) {
  const env = makeEnvironment(body);
  const api = serverAnswers(answer);
  const ctx = { document: env.doc, window: {}, fetch: api.fetch, Promise, console, Object, Array, String, Error };
  vm.createContext(ctx);
  vm.runInContext(PDF_INTAKE_JS, ctx);
  await tick();
  return env;
}

const answerWith = (config) => () => Promise.resolve({ ok: true, json: async () => config });
const offline = () => Promise.reject(new Error("offline"));

test("while the server cannot answer, the page stays in the pilot state: Word and text only, PDF options hidden", async () => {
  const f = resumeForm();
  const env = await loadPdfIntake(offline, f.body);
  assert.strictEqual(env.root.getAttribute("data-pdf-intake"), "paused");
  assert.strictEqual(f.input.getAttribute("accept"), ".docx,.txt");
  assert.strictEqual(f.span.textContent, "Your current resume (.docx or .txt)");
  assert.strictEqual(f.pdfList.hidden, true, "the PDF version of the LinkedIn steps stays hidden");
  assert.strictEqual(f.pilotList.hidden, false, "the pilot version of the LinkedIn steps is shown");
  assert.strictEqual(f.pausedNote.hidden, false, "the note that PDF is paused is shown");
});

test("an answer that is not a clear yes keeps the pilot state", async () => {
  const answers = [
    () => Promise.resolve({ ok: false, status: 500, json: async () => ({}) }),
    () => Promise.resolve({ ok: true, json: async () => { throw new SyntaxError("not json"); } }),
    answerWith({ pdf_intake_enabled: "true" }),
    answerWith({}),
  ];
  for (const answer of answers) {
    const f = resumeForm();
    const env = await loadPdfIntake(answer, f.body);
    assert.strictEqual(env.root.getAttribute("data-pdf-intake"), "paused");
    assert.strictEqual(f.input.getAttribute("accept"), ".docx,.txt");
  }
});

test("when the server says PDF intake is on, the PDF options come back with the PDF accept list and wording", async () => {
  const f = resumeForm();
  const env = await loadPdfIntake(answerWith({ pdf_intake_enabled: true }), f.body);
  assert.strictEqual(env.root.getAttribute("data-pdf-intake"), "on");
  assert.strictEqual(f.input.getAttribute("accept"), ".docx,.pdf,.txt");
  assert.strictEqual(f.span.textContent, "Your current resume (.docx, .pdf, or .txt)");
  assert.strictEqual(f.pdfList.hidden, false);
  assert.strictEqual(f.pilotList.hidden, true);
  assert.strictEqual(f.pausedNote.hidden, true);
});

test("while paused, a PDF picked in a résumé field is cleared at once, and the refusal is announced beside the field", async () => {
  const f = resumeForm();
  const env = await loadPdfIntake(offline, f.body);
  const pageSaw = [];
  f.input.addEventListener("change", () => pageSaw.push(f.input.files.map((file) => file.name)));
  const event = pick(env, f.input, PDF);
  assert.strictEqual(event.stopped, false, "the page's own handler still runs, so it can forget an earlier file");
  assert.deepStrictEqual(pageSaw, [[]], "the page sees an empty field and never the PDF");
  assert.strictEqual(f.input.files.length, 0, "the selection is cleared");
  const note = f.label.nextElementSibling;
  assert.strictEqual(note.getAttribute("role"), "alert", "the refusal is announced");
  assert.strictEqual(shownText(note), SERVER_MESSAGE, "the refusal is the server's own message");
  assert.match(shownText(note), /Word \(\.docx\) or text \(\.txt\)/, "the refusal offers the alternative");
});

test("while paused, a Word or text file reaches the page, and an earlier refusal is hidden", async () => {
  const f = resumeForm();
  const env = await loadPdfIntake(offline, f.body);
  const pageSaw = [];
  f.input.addEventListener("change", () => pageSaw.push(f.input.files.map((file) => file.name)));
  pick(env, f.input, PDF);
  const note = f.label.nextElementSibling;
  assert.notStrictEqual(shownText(note), "");
  pick(env, f.input, DOCX);
  assert.strictEqual(shownText(note), "", "the old refusal goes once a usable file is chosen");
  pick(env, f.input, TXT);
  assert.deepStrictEqual(pageSaw, [[], ["resume.docx"], ["resume.txt"]]);
});

// The real page scripts beside pdf-intake.js: a refused replacement must not leave an earlier file behind to be sent.
// Any element a script asks for is created on demand; the file field sits in a label, as it does on the pages.
async function loadPageScript(file, inputId) {
  const body = new Element("body");
  const label = new Element("label", { class: "field" });
  const input = new Element("input", { type: "file", id: inputId, "data-pdf-input": "" });
  body.append(label.append(input));
  const env = makeEnvironment(body);
  const byId = { [inputId]: input };
  env.doc.getElementById = (id) => (byId[id] = byId[id] || new Element("div", { id }));
  const matching = env.doc.querySelectorAll;
  env.doc.querySelectorAll = (selector) => (/^(\[[a-zA-Z-]+\])+$/.test(selector) ? matching(selector) : []);
  const sent = [];
  class FormData {
    constructor() { this.parts = []; }
    append(name, value) { this.parts.push([name, value && value.name ? value.name : value]); }
  }
  const fetch = (url, options) => {
    if (String(url) === "/api/pdf-intake-config") return offline();
    sent.push({ url: String(url), parts: options.body.parts });
    return new Promise(() => {});
  };
  const window = { addEventListener() {} }; // a page may also listen for leaving and returning
  const ctx = { document: env.doc, window, fetch, FormData, startProcessingState() {}, stopProcessingState() {}, Promise, console };
  vm.createContext(ctx);
  vm.runInContext(PDF_INTAKE_JS, ctx);
  vm.runInContext(read(file), ctx);
  await tick();
  return { env, input, byId, sent };
}

const PAGES_THAT_KEEP_THE_CHOSEN_FILE = [
  {
    page: "Prepare", script: "prepare.js", inputId: "resume-file", selectedName: "resume-selected-name",
    submit: (f) => {
      f.byId["job-description"].value = "Customer service associate. Greet guests and solve problems.";
      f.byId["prepare-form"].listeners.submit[0]({ preventDefault() {} });
    },
  },
  {
    page: "Spotlight", script: "spotlight.js", inputId: "resume-input", selectedName: "resume-selected-name",
    submit: (f) => {
      for (const id of ["paste-headline", "paste-about", "paste-experience", "paste-skills", "paste-additional"]) f.byId[id].value = "Cashier";
      f.byId["review-btn"].listeners.click[0]();
    },
  },
];

for (const { page, script, inputId, selectedName, submit } of PAGES_THAT_KEEP_THE_CHOSEN_FILE) {
  test(`${page}: a PDF that replaces a chosen Word file does not leave the Word file to be sent`, async () => {
    const f = await loadPageScript(script, inputId);
    pick(f.env, f.input, DOCX);
    assert.strictEqual(f.byId[selectedName].hidden, false, "the Word file is shown as chosen");
    pick(f.env, f.input, PDF);
    assert.strictEqual(f.byId[selectedName].hidden, true, "the earlier file name is no longer shown as chosen");
    submit(f);
    await tick();
    assert.strictEqual(f.sent.length, 1, "the page still submits the rest of the form");
    assert.deepStrictEqual(f.sent[0].parts.filter(([name]) => name === "resume_file"), [], "no file is sent from an empty picker");
  });
}

test("when PDF intake is on, a PDF picked in a résumé field goes to the page untouched, with no refusal", async () => {
  const f = resumeForm();
  const env = await loadPdfIntake(answerWith({ pdf_intake_enabled: true }), f.body);
  const pageSaw = [];
  f.input.addEventListener("change", () => pageSaw.push(f.input.files.map((file) => file.name)));
  const event = pick(env, f.input, PDF);
  assert.strictEqual(event.stopped, false);
  assert.deepStrictEqual(pageSaw, [["resume.pdf"]]);
  assert.deepStrictEqual(env.doc.querySelectorAll("[data-pdf-note]").map(shownText), [""], "no refusal is shown");
});

test("the place a refusal is announced is on the page before it is needed, and the field is described by it", async () => {
  const f = resumeForm();
  f.input.setAttribute("aria-describedby", "own-hint");
  const env = await loadPdfIntake(offline, f.body);
  const note = f.label.nextElementSibling;
  assert.ok(note.hasAttribute("data-pdf-note"), "the announcing place is there before any file is picked");
  assert.strictEqual(note.getAttribute("role"), "alert");
  assert.strictEqual(Boolean(note.hidden), false, "a hidden region may not be announced when it is filled");
  assert.strictEqual(note.textContent, "");
  assert.strictEqual(f.input.getAttribute("aria-describedby"), "own-hint");

  pick(env, f.input, PDF);
  const id = note.getAttribute("id");
  assert.ok(id, "the refusal has an id to be referred to");
  assert.strictEqual(f.input.getAttribute("aria-describedby"), `own-hint ${id}`);
  pick(env, f.input, PDF);
  assert.strictEqual(f.input.getAttribute("aria-describedby"), `own-hint ${id}`, "a second refusal does not repeat the link");
  assert.strictEqual(env.doc.querySelectorAll("[data-pdf-note]").length, 1, "and adds no second message");

  pick(env, f.input, DOCX);
  assert.strictEqual(f.input.getAttribute("aria-describedby"), "own-hint", "only the refusal's own link is taken away");
});

test("a PDF picked before the server has answered is refused too", async () => {
  const f = resumeForm();
  const env = await loadPdfIntake(() => new Promise(() => {}), f.body);
  pick(env, f.input, PDF);
  assert.strictEqual(f.input.files.length, 0);
  assert.strictEqual(shownText(f.label.nextElementSibling), SERVER_MESSAGE);
});

test("the refusal adds what else that field's page offers, after the server's message", async () => {
  const f = resumeForm();
  f.input.setAttribute("data-pdf-also", "You can also continue without a resume.");
  const env = await loadPdfIntake(offline, f.body);
  pick(env, f.input, PDF);
  assert.strictEqual(shownText(f.label.nextElementSibling), `${SERVER_MESSAGE} You can also continue without a resume.`);
});

// What else each upload offers when a PDF is refused, and the markup that shows the page really offers it.
// null: that page needs a file, so only a Word or text file is offered.
const ALSO_OFFERED = {
  "career/login.html": {
    "resume-file": { text: "You can also paste your resume or profile text.", offered: [/<textarea id="resume-paste-text"/] },
  },
  "elevate.html": { "resume-file": null },
  "tool.html": { "resume-file": null },
  "prepare.html": {
    "resume-file": { text: "You can also continue without a resume.", offered: [/<input type="file" id="resume-file"(?![^>]*\brequired\b)[^>]*>/] },
  },
  "spotlight.html": {
    "resume-input": {
      text: "You can also paste your profile text or add screenshots.",
      offered: [/id="paste-headline"/, /id="screenshot-input"/],
    },
    "build-resume-input": {
      text: "You can also build the draft from your Career Profile only.",
      offered: [/<input type="radio" name="build-source" value="profile"/],
    },
  },
};

test("each upload field offers only the other ways that its own page has", () => {
  for (const [page, fields] of Object.entries(ALSO_OFFERED)) {
    const html = read(page);
    const tags = html.match(/<input[^>]*\bdata-pdf-input\b[^>]*>/g) || [];
    assert.deepStrictEqual(tags.map((tag) => tag.match(/\sid="([^"]*)"/)[1]).sort(), Object.keys(fields).sort(), page);
    for (const tag of tags) {
      const id = tag.match(/\sid="([^"]*)"/)[1];
      const also = (tag.match(/\sdata-pdf-also="([^"]*)"/) || [])[1];
      const want = fields[id];
      assert.strictEqual(also, want ? want.text : undefined, `${page} #${id}`);
      for (const pattern of want ? want.offered : []) assert.match(html, pattern, `${page} offers what #${id} says it does`);
      if (!want) assert.match(tag, /\srequired\b/, `${page} #${id} needs a file, so nothing else is offered`);
    }
  }
});

test("Prepare's resume field says it is optional and names the file types, with PDF only when PDF is on", () => {
  const found = read("prepare.html").match(/<span data-pdf-enabled-text="([^"]*)">([^<]*)<\/span>\s*<input type="file" id="resume-file"/);
  assert.ok(found, "the label has wording for both states");
  assert.strictEqual(found[2], "Add your resume (optional). Word (.docx) or text (.txt).");
  assert.strictEqual(found[1], "Add your resume (optional). Word (.docx), PDF (.pdf), or text (.txt).");
});

test("the refusal text the page shows is the server's own refusal text, and promises nothing a page may lack", () => {
  assert.strictEqual(SERVER_MESSAGE, "PDF uploads are temporarily unavailable. Choose a Word (.docx) or text (.txt) file instead.");
  const jsText = PDF_INTAKE_JS.match(/var REFUSAL = "((?:[^"\\]|\\.)*)";/);
  assert.ok(jsText, "pdf-intake.js defines the refusal text");
  assert.strictEqual(jsText[1], SERVER_MESSAGE);
});

const PAGES = ["index.html", "career/login.html", "elevate.html", "prepare.html", "tool.html", "spotlight.html"];

test("every page with a résumé field loads the shared script and offers only Word and text in its static markup", () => {
  for (const page of PAGES) {
    const html = read(page);
    assert.match(html, /<script src="(\.\.\/)?pdf-intake\.js"><\/script>/, `${page} loads pdf-intake.js`);
    for (const tag of html.match(/<input[^>]*type="file"[^>]*>/g) || []) {
      if (/id="pdf-input"/.test(tag)) continue; // Spotlight's PDF input sits inside a PDF-only block, checked below
      const accept = (tag.match(/\saccept="([^"]*)"/) || [])[1] || "";
      assert.ok(!/\.pdf/i.test(accept), `${page} offers no PDF in the pilot state: ${tag}`);
    }
  }
});

test("each error place that can carry a refused upload announces it", () => {
  const places = {
    "elevate.html": "upload-error",
    "prepare.html": "prepare-error",
    "tool.html": "analyze-error",
    "spotlight.html": "input-error",
    "career/login.html": "resume-upload-error",
  };
  for (const [page, id] of Object.entries(places)) {
    const tag = read(page).match(new RegExp(`<div id="${id}"[^>]*>`));
    assert.ok(tag, `${page} has #${id}`);
    assert.match(tag[0], /role="alert"/, `${page} #${id} is announced`);
  }
});

test("Spotlight's PDF option is hidden in the pilot state, and the alternative is offered in its place", () => {
  const html = read("spotlight.html");
  assert.match(html, /<div class="input-option" data-pdf-only hidden>\s*<button[^>]*data-target="pdf-panel"/);
  assert.match(html, /<input type="file" id="pdf-input" accept="\.pdf" \/>/);
  assert.match(html, /<p class="hint" data-pdf-paused-only>PDF uploads are paused right now\. You can paste your profile text or add screenshots instead\.<\/p>/);
});

function guideWith(state) {
  const elements = {};
  const stub = () => ({
    hidden: false, textContent: "", innerHTML: "", href: "", className: "", dataset: {}, style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, closest() { return null; },
    appendChild(child) { return child; }, focus() {}, setAttribute() {}, getAttribute() { return null; }, hasAttribute() { return false; },
  });
  const doc = {
    readyState: "complete",
    documentElement: { getAttribute: (name) => (name === "data-pdf-intake" ? state : null) },
    getElementById: (id) => (elements[id] = elements[id] || stub()),
    createElement: () => stub(),
    querySelectorAll: () => [],
    addEventListener() {},
    activeElement: null,
  };
  const ctx = { document: doc, window: {}, console, Object, Array, String, Error };
  vm.createContext(ctx);
  vm.runInContext(GUIDE_JS, ctx);
  return { ctx, elements };
}

test("the homepage guide describes Spotlight without a PDF while PDF intake is paused, and as before when it is on", () => {
  const paused = guideWith("paused");
  paused.ctx.showGuideRecommendation(vm.runInContext("GUIDE_OPTIONS.find((o) => o.id === 'linkedin-profile')", paused.ctx));
  const pausedText = paused.elements["guide-recommendation-text"].textContent;
  assert.match(pausedText, /screenshots or pasted text\.$/);
  assert.doesNotMatch(pausedText, /PDF/);

  const unknown = guideWith(null);
  unknown.ctx.showGuideRecommendation(vm.runInContext("GUIDE_OPTIONS.find((o) => o.id === 'linkedin-profile')", unknown.ctx));
  assert.doesNotMatch(unknown.elements["guide-recommendation-text"].textContent, /PDF/, "a page that has not heard from the server is treated as paused");

  const on = guideWith("on");
  on.ctx.showGuideRecommendation(vm.runInContext("GUIDE_OPTIONS.find((o) => o.id === 'linkedin-profile')", on.ctx));
  assert.match(on.elements["guide-recommendation-text"].textContent, /screenshots, pasted text, or a PDF you share\.$/);
});
