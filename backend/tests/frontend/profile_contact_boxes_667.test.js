// Contact boxes (#667): City, Phone and Email kept in their own saved fields (migration 0028), and a contact line saved before that migration.
// Runs the real resumeLayout.js and profileBasics.js in one VM with the synthetic DOM of profile_header_confirmation.test.js, and a small
// synthetic server. The server keeps what a save stores, following the backend rules (backend/career/routes.py: contact_join,
// _structured_contact_parts, _write_contact_boxes, _contact_reply), and the backend tests pin the same rules in
// backend/tests/test_contact_boxes_667.py. The shared cases are in fixtures/contact_boxes_667.json. Synthetic data only; no browser, no network.
// Run:            node --test backend/tests/frontend/profile_contact_boxes_667.test.js
// Parent control: CT_PROFILE_JS=<path to the parent profileBasics.js> node --test backend/tests/frontend/profile_contact_boxes_667.test.js
// #669 (a question before a saved legacy line is replaced, and Cancel) is at the end of this file; its wording is in fixtures/contact_replace_669.json.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const JS = path.join(__dirname, "..", "..", "..", "frontend", "career", "js");
const layoutSource = fs.readFileSync(path.join(JS, "resumeLayout.js"), "utf8");
const profileSource = fs.readFileSync(process.env.CT_PROFILE_JS || path.join(JS, "profileBasics.js"), "utf8");
const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "contact_boxes_667.json"), "utf8"));
const SAMPLE = FIXTURE.sample;
const NOTE_LEGACY = "This contact line was saved as one line, so we can’t tell which part is the city, the phone, or the email. Enter each one in its own box, then press Save.";
const NOT_CONFIRMED = "We couldn’t confirm that your header was saved. What you typed is still here. Press Save to try again.";
const plain = (value) => JSON.parse(JSON.stringify(value));

// The synthetic element of profile_header_confirmation.test.js: a tree, attributes, and listeners that bubble.
class El {
  constructor(tag, doc) {
    this.tagName = tag;
    this.doc = doc;
    this.id = "";
    this.className = "";
    this.value = "";
    this.hidden = false;
    this.disabled = false;
    this.parent = null;
    this.children = [];
    this.attrs = {};
    this.listeners = {};
    this.text = "";
  }
  get textContent() {
    return this.children.length ? this.children.map((c) => c.textContent).join("") : this.text;
  }
  set textContent(value) {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.text = String(value);
  }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  dispatch(type, extra = {}) {
    const results = [];
    for (let node = this; node; node = node.parent) {
      for (const fn of node.listeners[type] || []) results.push(fn({ target: this, preventDefault() {}, ...extra }));
    }
    return results;
  }
  typeIn(text) { this.value = text; this.dispatch("input"); }
  choose(value) { this.value = value; this.dispatch("change"); }
  focus() { this.doc.activeElement = this; }
  appendChild(node) { node.parent = this; this.children.push(node); return node; }
  querySelector(selector) { return select(this, selector)[0] || null; }
  querySelectorAll(selector) { return select(this, selector); }
}

function matchesOne(node, token) {
  if (token[0] === "#") return node.id === token.slice(1);
  if (token[0] === ".") return node.className.split(/\s+/).includes(token.slice(1));
  return node.tagName === token;
}
function select(scope, selector) {
  const steps = selector.trim().split(/\s+/);
  const last = steps.pop();
  const found = [];
  const visit = (node) => {
    for (const child of node.children) {
      if (matchesOne(child, last) && ancestorsMatch(child, steps, scope)) found.push(child);
      visit(child);
    }
  };
  visit(scope);
  return found;
}
function ancestorsMatch(node, steps, scope) {
  let want = steps.length - 1;
  for (let p = node.parent; p && want >= 0; p = p.parent) {
    if (matchesOne(p, steps[want])) want -= 1;
    if (p === scope) break;
  }
  return want < 0;
}

// The resume-header form as the page has it, with the #667 note under the three boxes. The links are hidden: these cases send no links.
function makeDocument() {
  const body = new El("body", null);
  const doc = {
    body,
    activeElement: null,
    byId: {},
    getElementById(id) { return this.byId[id] || null; },
    createElement(tag) { return new El(tag, doc); },
    querySelectorAll(selector) { return select(body, selector); },
  };
  body.doc = doc;
  const make = (tag, id, parent, props = {}) => {
    const node = new El(tag, doc);
    node.id = id;
    Object.assign(node, props);
    doc.byId[id] = node;
    parent.appendChild(node);
    return node;
  };
  const form = make("form", "profile-basics-form", body);
  make("input", "profile-display-name", form);
  make("input", "profile-city", form);
  make("input", "profile-phone", form);
  make("input", "profile-email", form);
  make("p", "profile-contact-note", form, { hidden: true });
  make("div", "profile-links-field", form, { hidden: true });
  make("div", "profile-links-list", form);
  make("button", "profile-link-add-btn", form);
  make("select", "profile-resume-layout", form).value = "classic";
  make("button", "profile-basics-save-btn", form);
  make("span", "profile-basics-msg", form, { hidden: true });
  return doc;
}

// The backend rules for the contact fields (#667). A save that sends the boxes stores all three (an empty box as null), confirms them, and
// sets the line to the non-empty boxes joined by " | ". A save that sends only contact_line stores that line and leaves the boxes as they are.
// A reply returns the boxes only as the confirmed identity of the stored line.
function joinBoxes(city, phone, email) {
  return [city, phone, email].map((v) => (v || "").trim()).filter(Boolean).join(" | ") || null;
}
function makeServer(saved = {}) {
  const store = { display_name: null, contact_line: null, links: null, boxes: null, confirmed: false, ...saved };
  const server = {
    store,
    requests: [],
    dropBoxConfirmation: false, // a reply that does not confirm the boxes (for the unconfirmed-reply case)
    reply() {
      const line = store.contact_line || null;
      const identity = !!store.boxes && store.confirmed && line === joinBoxes(store.boxes.city, store.boxes.phone, store.boxes.email);
      const out = { display_name: store.display_name, contact_line: line, links: store.links };
      // The contact fields appear only as the confirmed identity (#667); any other reply keeps the shape it had before the migration.
      if (identity && !server.dropBoxConfirmation) {
        Object.assign(out, { contact_confirmed: true, contact_city: store.boxes.city, contact_phone: store.boxes.phone, contact_email: store.boxes.email });
      }
      return out;
    },
    handle(url, opts) {
      server.requests.push({ url, opts });
      // The resume layout is its own route (resumeLayout.js). It never carries the contact fields.
      if (url === "/api/career/resume-layout") {
        if (opts && opts.method === "PUT") store.layout = JSON.parse(opts.body).layout;
        return { layout: store.layout || "classic" };
      }
      if (opts && opts.method === "PUT") {
        const body = JSON.parse(opts.body);
        store.display_name = (body.display_name || "").trim() || null;
        if (["contact_city", "contact_phone", "contact_email"].some((key) => key in body)) {
          const boxed = { city: (body.contact_city || "").trim() || null, phone: (body.contact_phone || "").trim() || null, email: (body.contact_email || "").trim() || null };
          store.boxes = boxed;
          store.confirmed = true;
          store.contact_line = joinBoxes(boxed.city, boxed.phone, boxed.email);
        } else {
          store.contact_line = (body.contact_line || "").trim() || null;
        }
        if (Array.isArray(body.links)) store.links = body.links;
      }
      return server.reply();
    },
  };
  return server;
}

// One page: the real resumeLayout.js and profileBasics.js in one context, with authedFetch answered by the synthetic server.
// options.answers: the answers to the confirmation dialog, in order (true is OK, false is Cancel); after them the dialog answers OK (#669).
// options.noWindow: the page has no confirmation dialog at all (#669).
function world(server, source = profileSource, options = {}) {
  const doc = makeDocument();
  const prompts = [];
  const answers = [...(options.answers || [])];
  const sandbox = {
    authedFetch: async (url, opts) => {
      const data = plain(server.handle(url, opts));
      return { ok: true, status: 200, json: async () => data };
    },
    document: doc,
    pageIsLocked: () => false,
    setProfileEditorOpen: () => {},
    renderProfileStatus: () => {},
  };
  if (!options.noWindow) {
    sandbox.window = { confirm: (question) => { prompts.push(question); return answers.length ? answers.shift() : true; } };
  }
  vm.createContext(sandbox);
  require("./operation_keys_support").load(sandbox);
  vm.runInContext(layoutSource, sandbox);
  vm.runInContext("preferredLayoutRevision = 0;", sandbox);
  vm.runInContext(source, sandbox);
  vm.runInContext('preferredResumeLayout = "classic";', sandbox);
  const el = (id) => doc.getElementById(id);
  return {
    sandbox,
    el,
    server,
    load: () => sandbox.loadProfileBasics(),
    submit: () => Promise.all(el("profile-basics-form").dispatch("submit")),
    headerText: () => plain(vm.runInContext("headerContactText(profileBasics)", sandbox)),
    boxesShown: () => ({ city: el("profile-city").value, phone: el("profile-phone").value, email: el("profile-email").value }),
    noteShown: () => !el("profile-contact-note").hidden,
    noteText: () => el("profile-contact-note").textContent,
    message: () => el("profile-basics-msg").textContent,
    puts: () => server.requests.filter((r) => r.opts && r.opts.method === "PUT"),
    prompts, // the questions the confirmation dialog was shown, in order (#669)
    doc,
  };
}

// Opens the page fresh on the same server, as a reload does.
async function reopen(server, source) {
  const w = world(server, source);
  await w.load();
  return w;
}

// Types the given boxes (undefined leaves a box alone), then saves with the name.
async function saveBoxes(w, values, name = "Ada Lovelace") {
  if (name) w.el("profile-display-name").typeIn(name); // pass null to leave the name as it is
  if (values.city !== undefined) w.el("profile-city").typeIn(values.city);
  if (values.phone !== undefined) w.el("profile-phone").typeIn(values.phone);
  if (values.email !== undefined) w.el("profile-email").typeIn(values.email);
  await w.submit();
  return w;
}

const lastPut = (server) => JSON.parse(server.requests.filter((r) => r.opts && r.opts.method === "PUT").pop().opts.body);

// ---- the shared cases: the compatibility line, and the legacy split ----

for (const c of FIXTURE.join_cases) {
  test(`the contact line for ${c.id} is the non-empty boxes joined by " | " (client and server rules agree)`, async () => {
    const w = world(makeServer());
    const line = vm.runInContext(
      `joinContactLine(${JSON.stringify(c.boxes.city)}, ${JSON.stringify(c.boxes.phone)}, ${JSON.stringify(c.boxes.email)})`,
      w.sandbox,
    );
    assert.strictEqual(line, c.line);
    assert.strictEqual(joinBoxes(c.boxes.city, c.boxes.phone, c.boxes.email), c.line);
  });
}

for (const c of FIXTURE.legacy_cases) {
  test(`a saved line for ${c.id} is never split into boxes: the boxes stay empty and the line is kept (#668)`, async () => {
    const w = world(makeServer());
    const parts = plain(vm.runInContext(`contactFormParts({ contact_line: ${JSON.stringify(c.line)}, contact_confirmed: false })`, w.sandbox));
    assert.strictEqual(parts.legacy, true);
    assert.strictEqual(parts.line, c.line);
    assert.deepStrictEqual({ city: parts.city, phone: parts.phone, email: parts.email }, c.boxes_shown);
  });
}

// ---- the eight presence and absence combinations, through the real form and a reopened page ----

const COMBOS = [];
for (const city of [true, false]) for (const phone of [true, false]) for (const email of [true, false]) COMBOS.push({ city, phone, email });

for (const combo of COMBOS) {
  const values = { city: combo.city ? SAMPLE.city : "", phone: combo.phone ? SAMPLE.phone : "", email: combo.email ? SAMPLE.email : "" };
  const label = ["city", "phone", "email"].filter((k) => combo[k]).join(" + ") || "no boxes";
  test(`boxes with ${label}: saved, reopened, displayed and edited exactly, with a clean header line`, async () => {
    const server = makeServer({ display_name: "Ada" });
    const first = await reopen(server);
    await saveBoxes(first, values);
    assert.strictEqual(first.message(), "Saved.");
    const sent = lastPut(server);
    assert.deepStrictEqual({ city: sent.contact_city, phone: sent.contact_phone, email: sent.contact_email }, { city: values.city, phone: values.phone, email: values.email });
    const expectedLine = joinBoxes(values.city, values.phone, values.email);
    assert.strictEqual(sent.contact_line, expectedLine);

    const reopened = await reopen(server);
    assert.deepStrictEqual(reopened.boxesShown(), values, "each value comes back in its own box");
    assert.strictEqual(reopened.noteShown(), false, "a confirmed contact line has no legacy note");
    assert.strictEqual(reopened.headerText(), expectedLine, "the header line has no stray separators");

    const edited = { phone: "555-0199" };
    await saveBoxes(reopened, edited, null);
    assert.strictEqual(reopened.message(), "Saved.");
    const after = await reopen(server);
    assert.deepStrictEqual(after.boxesShown(), { ...values, phone: "555-0199" }, "an edit changes only the box edited");
    assert.strictEqual(after.headerText(), joinBoxes(values.city, "555-0199", values.email));
  });
}

test("a value that contains the separator stays in its own box after reopening", async () => {
  const c = FIXTURE.join_cases.find((j) => j.id === "separator_inside_city");
  const server = makeServer({ display_name: "Ada" });
  const first = await reopen(server);
  await saveBoxes(first, c.boxes);
  assert.strictEqual(first.message(), "Saved.");
  const reopened = await reopen(server);
  assert.deepStrictEqual(reopened.boxesShown(), { city: "Synthetic | Town", phone: "555-0100", email: "" });
  assert.strictEqual(reopened.headerText(), c.line);
});

test("explicit clearing: one box cleared is saved as empty, and clearing all three leaves no contact line", async () => {
  const server = makeServer({ display_name: "Ada" });
  const first = await reopen(server);
  await saveBoxes(first, { city: SAMPLE.city, phone: SAMPLE.phone, email: SAMPLE.email });
  const second = await reopen(server);
  await saveBoxes(second, { phone: "" }, null);
  assert.strictEqual(second.message(), "Saved.");
  const afterOne = await reopen(server);
  assert.deepStrictEqual(afterOne.boxesShown(), { city: SAMPLE.city, phone: "", email: SAMPLE.email }, "only the phone was cleared");
  assert.strictEqual(afterOne.headerText(), `${SAMPLE.city} | ${SAMPLE.email}`);

  await saveBoxes(afterOne, { city: "", email: "" }, null);
  assert.strictEqual(afterOne.message(), "Saved.");
  const cleared = await reopen(server);
  assert.deepStrictEqual(cleared.boxesShown(), { city: "", phone: "", email: "" });
  assert.strictEqual(cleared.headerText(), null, "no contact line is shown");
  assert.strictEqual(cleared.noteShown(), false, "a deliberate empty contact is confirmed, not legacy");
  assert.strictEqual(server.store.confirmed, true);
});

// ---- legacy lines saved before migration 0028 ----

test("#668: a legacy line with three parts is not placed in boxes; the line stays as saved until the member enters the boxes and saves", async () => {
  const c = FIXTURE.legacy_cases.find((j) => j.id === "legacy_three_parts");
  const server = makeServer({ display_name: "Ada", contact_line: c.line, confirmed: false });
  const w = await reopen(server);
  assert.deepStrictEqual(w.boxesShown(), { city: "", phone: "", email: "" }, "no guess from position: the boxes stay empty");
  assert.strictEqual(w.noteShown(), true);
  assert.strictEqual(w.noteText(), `${NOTE_LEGACY} Until you save these boxes, your resume header keeps the line as it is. Saved line: “${c.line}”.`);
  assert.strictEqual(w.headerText(), c.line, "the header shows the saved line exactly");
  assert.strictEqual(writesOf(server).length, 0, "opening the page writes nothing");

  await saveBoxes(w, {}, "Ada Lovelace");
  assert.strictEqual(w.message(), "Saved.");
  const [sent] = writesOf(server);
  assert.strictEqual(sent.contact_line, c.line, "a name-only save sends the saved line unchanged");
  assert.strictEqual("contact_city" in sent, false, "and writes no box");
  const again = await reopen(server);
  assert.strictEqual(again.noteShown(), true, "a name-only save does not confirm the line");
  assert.strictEqual(again.headerText(), c.line);

  await saveBoxes(w, { city: SAMPLE.city, phone: SAMPLE.phone, email: SAMPLE.email }, null);
  const after = await reopen(server);
  assert.strictEqual(after.noteShown(), false, "entering and saving the boxes confirms them");
  assert.deepStrictEqual(after.boxesShown(), { city: SAMPLE.city, phone: SAMPLE.phone, email: SAMPLE.email });
});

test("a legacy line with two parts is not placed in boxes by position; Save with other fields keeps it unchanged", async () => {
  const c = FIXTURE.legacy_cases.find((j) => j.id === "legacy_two_parts");
  const server = makeServer({ display_name: "Ada", contact_line: c.line, confirmed: false });
  const w = await reopen(server);
  assert.deepStrictEqual(w.boxesShown(), { city: "", phone: "", email: "" }, "no guess: the boxes stay empty");
  assert.strictEqual(w.noteShown(), true);
  assert.strictEqual(w.noteText(), `${NOTE_LEGACY} Until you save these boxes, your resume header keeps the line as it is. Saved line: “${c.line}”.`);
  assert.strictEqual(w.headerText(), c.line);

  await saveBoxes(w, {}, "Ada L.");
  assert.strictEqual(w.message(), "Saved.");
  const sent = lastPut(server);
  assert.strictEqual(sent.contact_line, c.line, "the saved line is sent back unchanged");
  assert.strictEqual("contact_city" in sent, false, "no box is written by a save that did not touch them");
  const again = await reopen(server);
  assert.strictEqual(again.headerText(), c.line, "the header line still shows exactly what was saved");
  assert.strictEqual(again.noteShown(), true, "the line is still legacy until the boxes are saved");
});

test("a legacy line with two parts becomes confirmed boxes only when the member enters them and saves", async () => {
  const c = FIXTURE.legacy_cases.find((j) => j.id === "legacy_two_parts");
  const server = makeServer({ display_name: "Ada", contact_line: c.line, confirmed: false });
  const w = await reopen(server);
  await saveBoxes(w, { city: SAMPLE.city, phone: "555-0100", email: "synthetic@example.invalid" }, null);
  assert.strictEqual(w.message(), "Saved.");
  const after = await reopen(server);
  assert.deepStrictEqual(after.boxesShown(), { city: SAMPLE.city, phone: "555-0100", email: "synthetic@example.invalid" });
  assert.strictEqual(after.noteShown(), false);
  assert.strictEqual(after.headerText(), "Synthetic Town | 555-0100 | synthetic@example.invalid");
});

test("a legacy line with one part is never placed in the City box", async () => {
  const c = FIXTURE.legacy_cases.find((j) => j.id === "legacy_one_part");
  const server = makeServer({ display_name: "Ada", contact_line: c.line, confirmed: false });
  const w = await reopen(server);
  assert.deepStrictEqual(w.boxesShown(), { city: "", phone: "", email: "" });
  assert.strictEqual(w.headerText(), c.line);
});

test("with no contact line, a save sends the older request shape and shows no note", async () => {
  const server = makeServer({ display_name: "Ada" });
  const w = await reopen(server);
  await saveBoxes(w, {}, "Ada Lovelace");
  assert.strictEqual(w.message(), "Saved.");
  assert.deepStrictEqual(lastPut(server), { display_name: "Ada Lovelace", contact_line: null });
  assert.strictEqual(w.noteShown(), false);
});

test("a reply that does not confirm the boxes is unconfirmed: nothing is applied and the typed boxes stay", async () => {
  const server = makeServer({ display_name: "Ada" });
  server.dropBoxConfirmation = true;
  const w = await reopen(server);
  await saveBoxes(w, { city: SAMPLE.city, phone: SAMPLE.phone, email: SAMPLE.email }, "Ada Lovelace");
  assert.strictEqual(w.message(), NOT_CONFIRMED);
  assert.deepStrictEqual(w.boxesShown(), { city: SAMPLE.city, phone: SAMPLE.phone, email: SAMPLE.email }, "what the member typed is still here");
});

test("the note and the boxes are linked for screen readers in the page markup", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "..", "..", "frontend", "career", "login.html"), "utf8");
  assert.match(html, /id="profile-contact-note"/);
  for (const id of ["profile-city", "profile-phone", "profile-email"]) {
    assert.match(html, new RegExp(`id="${id}"[^>]*aria-describedby="profile-contact-note"`));
  }
});

// ---- #668: a legacy line is never split into boxes, and only a deliberate save writes the boxes ----

const writesOf = (server) => server.requests
  .filter((r) => r.url === "/api/career/profile" && r.opts && r.opts.method === "PUT")
  .map((r) => JSON.parse(r.opts.body));

test("#668: a name-only save keeps a legacy line byte for byte, odd spacing included, and writes no box", async () => {
  const line = "Synthetic Town|555-0100|synthetic@example.invalid";
  const server = makeServer({ display_name: "Ada", contact_line: line, confirmed: false });
  const w = await reopen(server);
  assert.strictEqual(w.headerText(), line, "the saved line is displayed exactly");
  await saveBoxes(w, {}, "Ada Lovelace");
  assert.strictEqual(w.message(), "Saved.");
  const [sent] = writesOf(server);
  assert.strictEqual(sent.contact_line, line, "sent back byte for byte");
  assert.strictEqual("contact_city" in sent, false, "no box is written");
  assert.strictEqual(server.store.confirmed, false, "the line stays unconfirmed");
  const again = await reopen(server);
  assert.strictEqual(again.headerText(), line);
  assert.strictEqual(again.noteShown(), true);
});

test("#668: a separator inside the city, with the phone omitted, is never read as a phone", async () => {
  const c = FIXTURE.legacy_cases.find((j) => j.id === "legacy_separator_in_city_phone_omitted");
  const server = makeServer({ display_name: "Ada", contact_line: c.line, confirmed: false });
  const w = await reopen(server);
  assert.deepStrictEqual(w.boxesShown(), { city: "", phone: "", email: "" }, "no box is filled from the line");
  assert.strictEqual(w.headerText(), c.line);
  await saveBoxes(w, {}, "Ada L.");
  const [sent] = writesOf(server);
  assert.strictEqual(sent.contact_line, c.line);
  assert.strictEqual("contact_phone" in sent, false);
});

test("#668: a links save never confirms a legacy line", async () => {
  const c = FIXTURE.legacy_cases.find((j) => j.id === "legacy_three_parts");
  const server = makeServer({ display_name: "Ada", contact_line: c.line, confirmed: false });
  const w = await reopen(server);
  w.el("profile-links-field").hidden = false; // the links section is shown and saved as it is
  await saveBoxes(w, {}, "Ada L.");
  assert.strictEqual(w.message(), "Saved.");
  const [sent] = writesOf(server);
  assert.ok(Array.isArray(sent.links), "the links were sent");
  assert.strictEqual("contact_city" in sent, false);
  assert.strictEqual(sent.contact_line, c.line);
  assert.strictEqual(server.store.confirmed, false);
});

test("#668: a layout save never confirms a legacy line, and the layout request carries no contact field", async () => {
  const c = FIXTURE.legacy_cases.find((j) => j.id === "legacy_three_parts");
  const server = makeServer({ display_name: "Ada", contact_line: c.line, confirmed: false });
  const w = await reopen(server);
  const other = vm.runInContext("Object.keys(RESUME_LAYOUT_NAMES).find((k) => k !== preferredResumeLayout)", w.sandbox);
  w.el("profile-resume-layout").value = other; // a layout change only; no box is typed
  await saveBoxes(w, {}, "Ada L.");
  const layoutPuts = server.requests.filter((r) => r.url === "/api/career/resume-layout" && r.opts && r.opts.method === "PUT");
  assert.strictEqual(layoutPuts.length, 1, "the layout was saved");
  assert.strictEqual(JSON.parse(layoutPuts[0].opts.body).layout, other);
  assert.strictEqual(layoutPuts[0].opts.body.includes("contact_"), false, "the layout request carries no contact field");
  const [sent] = writesOf(server);
  assert.strictEqual("contact_city" in sent, false);
  assert.strictEqual(sent.contact_line, c.line);
  assert.strictEqual(server.store.confirmed, false);
});

test("#668: entering and saving the boxes confirms them, and a later name-only save keeps them unchanged", async () => {
  const server = makeServer({ display_name: "Ada", contact_line: "Synthetic Town|555-0100|synthetic@example.invalid", confirmed: false });
  const w = await reopen(server);
  await saveBoxes(w, { city: SAMPLE.city, phone: SAMPLE.phone, email: SAMPLE.email }, "Ada Lovelace");
  assert.strictEqual(w.message(), "Saved.");
  assert.strictEqual(server.store.confirmed, true);
  assert.strictEqual(server.store.contact_line, joinBoxes(SAMPLE.city, SAMPLE.phone, SAMPLE.email), "the saved boxes replace the line with their joined form");
  const again = await reopen(server);
  assert.strictEqual(again.noteShown(), false);
  await saveBoxes(again, {}, "Ada L.");
  const sent = writesOf(server).pop();
  assert.deepStrictEqual([sent.contact_city, sent.contact_phone, sent.contact_email], [SAMPLE.city, SAMPLE.phone, SAMPLE.email]);
  assert.strictEqual(server.store.confirmed, true);
  assert.deepStrictEqual(again.boxesShown(), { city: SAMPLE.city, phone: SAMPLE.phone, email: SAMPLE.email });
});

test("#668: a member who types in a legacy box and clears it has cleared the line: Save sends an empty, confirmed contact", async () => {
  const c = FIXTURE.legacy_cases.find((j) => j.id === "legacy_three_parts");
  const server = makeServer({ display_name: "Ada", contact_line: c.line, confirmed: false });
  const w = await reopen(server);
  w.el("profile-phone").typeIn("5");
  w.el("profile-phone").typeIn("");
  await saveBoxes(w, {}, "Ada L.");
  assert.strictEqual(w.message(), "Saved.");
  const [sent] = writesOf(server);
  assert.strictEqual(sent.contact_line, null, "the cleared contact is sent as empty");
  assert.strictEqual(server.store.contact_line, null);
  assert.strictEqual(server.store.confirmed, true, "an empty contact is a confirmed identity");
  const again = await reopen(server);
  assert.strictEqual(again.noteShown(), false);
  assert.deepStrictEqual(again.boxesShown(), { city: "", phone: "", email: "" });
});

test("#668: a confirmed identity whose line an older client changed is shown as a legacy line, and nothing is rewritten", async () => {
  const boxes = { city: SAMPLE.city, phone: SAMPLE.phone, email: SAMPLE.email };
  const server = makeServer({ display_name: "Ada", boxes, confirmed: true, contact_line: "Changed elsewhere" });
  const w = await reopen(server);
  assert.strictEqual(w.noteShown(), true, "the boxes are not trusted while the line differs from them");
  assert.deepStrictEqual(w.boxesShown(), { city: "", phone: "", email: "" });
  assert.strictEqual(w.headerText(), "Changed elsewhere");
  assert.strictEqual(writesOf(server).length, 0, "opening the page writes nothing");
});

// ---- #669: a save that would replace a saved legacy line asks first; Cancel changes nothing ----

const F669 = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "contact_replace_669.json"), "utf8"));
const LEGACY_LINE = FIXTURE.legacy_cases.find((j) => j.id === "legacy_three_parts").line;

// A page that opened on the saved legacy line above: the boxes are empty and the line is shown as saved.
async function legacyPage(options = {}, saved = {}) {
  const server = makeServer({ display_name: "Ada", contact_line: LEGACY_LINE, confirmed: false, ...saved });
  const w = world(server, profileSource, options);
  await w.load();
  return { w, server };
}

test("#669: a box typed over a saved legacy line asks first; OK saves it, and the saved line becomes that box", async () => {
  const { w, server } = await legacyPage({ answers: [true] });
  w.el("profile-phone").typeIn(SAMPLE.phone);
  await w.submit();
  assert.deepStrictEqual(w.prompts, [F669.replace_question], "one question, with the approved wording");
  assert.strictEqual(w.message(), "Saved.");
  assert.strictEqual(server.store.contact_line, SAMPLE.phone, "the saved line is replaced by the boxes saved");
  const after = await reopen(server);
  assert.deepStrictEqual(after.boxesShown(), { city: "", phone: SAMPLE.phone, email: "" });
  assert.strictEqual(after.noteShown(), false, "the boxes are now confirmed");
});

test("#669: partial replacement: the question says what is removed, and OK removes the information left out", async () => {
  const { w, server } = await legacyPage({ answers: [true] });
  w.el("profile-city").typeIn(SAMPLE.city);
  w.el("profile-email").typeIn(SAMPLE.email);
  await w.submit();
  assert.deepStrictEqual(w.prompts, [F669.replace_question]);
  assert.strictEqual(w.message(), "Saved.");
  assert.strictEqual(server.store.contact_line, `${SAMPLE.city} | ${SAMPLE.email}`, "the phone on the saved line is not kept");
  const after = await reopen(server);
  assert.deepStrictEqual(after.boxesShown(), { city: SAMPLE.city, phone: "", email: SAMPLE.email });
});

test("#669: a box typed in and then cleared asks the removal question; OK removes the line as an explicit, confirmed removal", async () => {
  const { w, server } = await legacyPage({ answers: [true] });
  w.el("profile-phone").typeIn("5");
  w.el("profile-phone").typeIn("");
  await w.submit();
  assert.deepStrictEqual(w.prompts, [F669.remove_question]);
  assert.strictEqual(w.message(), "Saved.");
  assert.strictEqual(server.store.contact_line, null);
  assert.strictEqual(server.store.confirmed, true, "an explicit, confirmed removal stays supported");
});

test("#669: Cancel sends nothing: the saved line and the typed text stay, Save is available, and the message says so", async () => {
  const { w, server } = await legacyPage({ answers: [false] });
  w.el("profile-city").typeIn("Typed Town");
  await w.submit();
  assert.deepStrictEqual(w.prompts, [F669.replace_question]);
  assert.strictEqual(writesOf(server).length, 0, "no save request is sent");
  assert.strictEqual(server.store.contact_line, LEGACY_LINE, "the saved line is unchanged");
  assert.strictEqual(server.store.confirmed, false, "the line is still unconfirmed");
  assert.deepStrictEqual(w.boxesShown(), { city: "Typed Town", phone: "", email: "" }, "the typed text stays");
  assert.strictEqual(w.headerText(), LEGACY_LINE, "the header still shows the saved line");
  assert.strictEqual(w.message(), F669.cancelled_message);
  assert.strictEqual(w.el("profile-basics-save-btn").disabled, false, "Save is not left disabled");
});

test("#669: Cancel on the removal question also sends nothing and keeps the saved line", async () => {
  const { w, server } = await legacyPage({ answers: [false] });
  w.el("profile-phone").typeIn("5");
  w.el("profile-phone").typeIn("");
  await w.submit();
  assert.deepStrictEqual(w.prompts, [F669.remove_question]);
  assert.strictEqual(writesOf(server).length, 0);
  assert.strictEqual(server.store.contact_line, LEGACY_LINE);
});

test("#669: after Cancel, focus returns to the box the person was typing in, or to Save when Save was used", async () => {
  const { w } = await legacyPage({ answers: [false, false] });
  w.el("profile-email").typeIn(SAMPLE.email);
  w.el("profile-email").focus(); // the person pressed Enter in the Email box
  await w.submit();
  assert.strictEqual(w.prompts.length, 1, "the question was asked");
  assert.strictEqual(w.doc.activeElement, w.el("profile-email"), "focus is back in the box");
  w.el("profile-basics-save-btn").focus(); // the person pressed Save
  await w.submit();
  assert.strictEqual(w.prompts.length, 2, "the question was asked again");
  assert.strictEqual(w.doc.activeElement, w.el("profile-basics-save-btn"), "focus is back on Save");
});

test("#669: after Cancel, Save asks again, and a second, affirmative answer saves once", async () => {
  const { w, server } = await legacyPage({ answers: [false, true] });
  w.el("profile-phone").typeIn(SAMPLE.phone);
  await w.submit();
  assert.strictEqual(writesOf(server).length, 0, "the first Save was cancelled");
  await w.submit();
  assert.strictEqual(w.prompts.length, 2, "the second Save asks again");
  assert.strictEqual(writesOf(server).length, 1, "and sends one request");
  assert.strictEqual(w.message(), "Saved.");
});

test("#669: a Save pressed again while the confirmed save is pending asks once and sends once", async () => {
  const { w, server } = await legacyPage({ answers: [true] });
  w.el("profile-phone").typeIn(SAMPLE.phone);
  await Promise.all([w.submit(), w.submit()]);
  assert.strictEqual(w.prompts.length, 1, "one question");
  assert.strictEqual(writesOf(server).length, 1, "one request");
  assert.strictEqual(w.message(), "Saved.");
});

test("#669: with no confirmation dialog on the page, a replacement is not sent (the check fails closed)", async () => {
  const { w, server } = await legacyPage({ noWindow: true });
  w.el("profile-phone").typeIn(SAMPLE.phone);
  await w.submit();
  assert.strictEqual(writesOf(server).length, 0);
  assert.strictEqual(server.store.contact_line, LEGACY_LINE);
  assert.strictEqual(w.message(), F669.cancelled_message);
});

test("#669: name, link and layout saves on a saved legacy line ask nothing and keep the line byte for byte", async () => {
  const named = await legacyPage({ answers: [false] });
  await saveBoxes(named.w, {}, "Ada L.");
  assert.deepStrictEqual(named.w.prompts, [], "a name save asks nothing");
  assert.strictEqual(named.w.message(), "Saved.");
  assert.strictEqual(named.server.store.contact_line, LEGACY_LINE);

  const linked = await legacyPage({ answers: [false] });
  linked.w.el("profile-links-field").hidden = false;
  await saveBoxes(linked.w, {}, null);
  assert.deepStrictEqual(linked.w.prompts, [], "a links save asks nothing");
  assert.strictEqual(linked.w.message(), "Saved.");
  assert.strictEqual(linked.server.store.contact_line, LEGACY_LINE);

  const laid = await legacyPage({ answers: [false] });
  const other = vm.runInContext("Object.keys(RESUME_LAYOUT_NAMES).find((k) => k !== preferredResumeLayout)", laid.w.sandbox);
  laid.w.el("profile-resume-layout").value = other;
  await saveBoxes(laid.w, {}, "Ada L.");
  assert.deepStrictEqual(laid.w.prompts, [], "a layout save asks nothing");
  assert.strictEqual(laid.server.store.contact_line, LEGACY_LINE);
});

test("#669: a confirmed identity and a page with no saved line ask nothing and save as before", async () => {
  const boxes = { city: SAMPLE.city, phone: SAMPLE.phone, email: SAMPLE.email };
  const confirmed = world(makeServer({ display_name: "Ada", boxes, confirmed: true, contact_line: joinBoxes(boxes.city, boxes.phone, boxes.email) }), profileSource, { answers: [false] });
  await confirmed.load();
  confirmed.el("profile-phone").typeIn("555-0199");
  await confirmed.submit();
  assert.deepStrictEqual(confirmed.prompts, [], "a confirmed identity is edited without a question");
  assert.strictEqual(confirmed.message(), "Saved.");
  assert.strictEqual(confirmed.server.store.contact_line, joinBoxes(boxes.city, "555-0199", boxes.email));

  const none = world(makeServer({ display_name: "Ada" }), profileSource, { answers: [false] });
  await none.load();
  await saveBoxes(none, boxes, "Ada L.");
  assert.deepStrictEqual(none.prompts, [], "with no saved line there is nothing to replace");
  assert.strictEqual(none.message(), "Saved.");
  assert.strictEqual(none.server.store.contact_line, joinBoxes(boxes.city, boxes.phone, boxes.email));
});
