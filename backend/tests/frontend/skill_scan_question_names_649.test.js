// (#649) Skill-scan question cards. Each visible question names its own answer field (detail) or its Yes / No / Not sure group (choice),
// so the computed accessible name is the question. Runs the real renderSkillScanQuestionsBatch (skillScan.js) in a VM with stand-in
// elements and checks IDs and attributes only. Computed accessible names, native keyboard behavior and layout are checked in a real
// browser outside this suite. Synthetic data only.
// Run:  node --test backend/tests/frontend/skill_scan_question_names_649.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CAREER = path.join(__dirname, "..", "..", "..", "frontend", "career");
const SOURCE = fs.readFileSync(path.join(CAREER, "js", "skillScan.js"), "utf8");

// The source of one function, from its declaration up to the given end marker. The file itself is not run.
function functionSource(name, endMarker) {
  const start = SOURCE.indexOf("function " + name + "(");
  const end = SOURCE.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `${name} not found in skillScan.js`);
  return SOURCE.slice(start, end);
}
const RENDER = functionSource("renderSkillScanQuestionsBatch", "\nfunction collectSkillScanAnswers(");
// The per-render counter, when the file declares one (a single top-level line). Absent in a file without it.
const COUNTER = (SOURCE.match(/^let skillScanQuestionRenderSeq = 0;$/m) || [""])[0];

// A stand-in element: records attributes, dataset, children and properties. Assigning innerHTML "" empties the children, as a DOM does.
function element(tag) {
  const el = {
    tagName: tag, id: "", className: "", rows: 0, placeholder: "", textContent: "", hidden: false,
    attrs: {}, dataset: {}, children: [], html: "",
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    appendChild(child) { this.children.push(child); return child; },
  };
  Object.defineProperty(el, "innerHTML", {
    get() { return this.html; },
    set(v) { this.html = String(v); if (this.html === "") this.children = []; },
  });
  return el;
}

const escapeHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// One container and the real render function. Each render() call renders one batch into the same container, as a same-view re-render does.
function makeRenderer() {
  const container = element("div");
  const sandbox = {
    document: { createElement: element, getElementById: (id) => (id === "skill-scan-questions-list" ? container : null) },
    escapeHtml,
    __questions: [],
    Array, Object, String, console,
  };
  vm.createContext(sandbox);
  vm.runInContext(COUNTER + "\n" + RENDER, sandbox);
  return {
    container,
    render(questions) {
      sandbox.__questions = questions;
      vm.runInContext("renderSkillScanQuestionsBatch(__questions);", sandbox);
      return container.children.slice();
    },
  };
}

const DETAIL = (id, question) => ({ id, type: "detail", category: "teamwork", question });
const CHOICE = (id, question) => ({ id, type: "yes_no", category: "leadership", question });

const BATCH = [
  CHOICE("skill_led_team", "Have you led a team of at least five people?"),
  DETAIL("skill_conflict", "Describe a time you resolved a disagreement on a team."),
  CHOICE("skill_budget", "Have you managed a budget of at least $50,000?"),
  DETAIL("skill_result", "What measurable result did you deliver in your last role?"),
];

// The visible question paragraph is the card's first child; the answer field or option group is the second.
const promptOf = (card) => card.children[0];
const fieldOf = (card) => card.children[1];
const isDetail = (q) => q.type === "detail";

test("each detail answer field is named by its visible question", () => {
  const { render } = makeRenderer();
  const cards = render(BATCH);
  BATCH.forEach((q, i) => {
    if (!isDetail(q)) return;
    const prompt = promptOf(cards[i]);
    const textarea = fieldOf(cards[i]).children[0];
    assert.strictEqual(prompt.textContent, q.question, "the visible question text");
    assert.ok(prompt.id, `question ${q.id} has an ID`);
    assert.strictEqual(textarea.tagName, "textarea");
    assert.strictEqual(textarea.attrs["aria-labelledby"], prompt.id, `detail ${q.id} is named by its question`);
  });
});

test("each Yes / No / Not sure group is a radiogroup named by its visible question", () => {
  const { render } = makeRenderer();
  const cards = render(BATCH);
  BATCH.forEach((q, i) => {
    if (isDetail(q)) return;
    const prompt = promptOf(cards[i]);
    const group = fieldOf(cards[i]);
    assert.strictEqual(prompt.textContent, q.question, "the visible question text");
    assert.strictEqual(group.attrs.role, "radiogroup", `choice ${q.id} is a radiogroup`);
    assert.strictEqual(group.attrs["aria-labelledby"], prompt.id, `choice ${q.id} is named by its question`);
  });
});

// (#651) The group name comes from the render and the position, not from the server ID, so duplicate IDs cannot share a group.
test("a choice group keeps its three native radios in one group, with Not sure / skip checked", () => {
  const { render } = makeRenderer();
  const cards = render(BATCH);
  BATCH.forEach((q, i) => {
    if (isDetail(q)) return;
    const html = fieldOf(cards[i]).innerHTML;
    const name = (html.match(/name="([^"]*)"/) || [])[1];
    assert.ok(name && !name.includes(q.id), `${q.id}: the group name does not carry the server ID`);
    assert.ok(html.includes(`<input type="radio" name="${name}" value="yes" />`), `${q.id} yes radio`);
    assert.ok(html.includes(`<input type="radio" name="${name}" value="no" />`), `${q.id} no radio`);
    assert.ok(html.includes(`<input type="radio" name="${name}" value="skip" checked />`), `${q.id} skip radio, default checked`);
    assert.strictEqual((html.match(/type="radio"/g) || []).length, 3, `${q.id} has exactly three radios`);
  });
});

test("the detail field keeps its label.field wrapper and data-qid, and the choice group keeps its class", () => {
  const { render } = makeRenderer();
  const cards = render(BATCH);
  BATCH.forEach((q, i) => {
    if (isDetail(q)) {
      const wrap = fieldOf(cards[i]);
      assert.strictEqual(wrap.tagName, "label");
      assert.strictEqual(wrap.className, "field");
      assert.strictEqual(wrap.children[0].dataset.qid, q.id, "business ID stays in data-qid");
    } else {
      assert.strictEqual(fieldOf(cards[i]).className, "question-options");
    }
  });
});

test("association IDs are unique within a batch and do not contain the business question ID", () => {
  const { render } = makeRenderer();
  const cards = render(BATCH);
  const ids = cards.map((card) => promptOf(card).id);
  assert.strictEqual(new Set(ids).size, BATCH.length, "one distinct ID per question");
  BATCH.forEach((q, i) => assert.ok(!ids[i].includes(q.id), `ID ${ids[i]} must not carry server ID ${q.id}`));
});

test("a same-view re-render names the new batch only, with IDs that were not used by the earlier batch", () => {
  const { render, container } = makeRenderer();
  const first = render(BATCH);
  const firstIds = new Set(first.map((card) => promptOf(card).id));
  const SECOND = [
    CHOICE("skill_second_choice", "Have you mentored a colleague who was later promoted?"),
    DETAIL("skill_second_detail", "Describe a process you improved and what changed."),
  ];
  const second = render(SECOND);
  assert.strictEqual(container.children.length, SECOND.length, "only the new batch is in the container");
  const secondIds = second.map((card) => promptOf(card).id);
  assert.strictEqual(new Set(secondIds).size, SECOND.length, "distinct IDs in the new batch");
  secondIds.forEach((id) => assert.ok(!firstIds.has(id), `ID ${id} was not reused from the earlier batch`));
  SECOND.forEach((q, i) => {
    const prompt = promptOf(second[i]);
    assert.strictEqual(prompt.textContent, q.question, "visible text of the new batch");
    if (isDetail(q)) assert.strictEqual(fieldOf(second[i]).children[0].attrs["aria-labelledby"], prompt.id);
    else assert.strictEqual(fieldOf(second[i]).attrs["aria-labelledby"], prompt.id);
  });
});

test("duplicate business IDs in one batch keep separate, correct names", () => {
  const { render } = makeRenderer();
  const DUP = [
    CHOICE("dup_id", "First question with a repeated server ID?"),
    DETAIL("dup_id", "Second question with the same server ID?"),
  ];
  const cards = render(DUP);
  const p0 = promptOf(cards[0]);
  const p1 = promptOf(cards[1]);
  assert.notStrictEqual(p0.id, p1.id, "distinct association IDs");
  assert.strictEqual(fieldOf(cards[0]).attrs["aria-labelledby"], p0.id, "choice names its own question");
  assert.strictEqual(fieldOf(cards[1]).children[0].attrs["aria-labelledby"], p1.id, "detail names its own question");
});

test("unusual characters in a server ID do not leak into association IDs or break naming", () => {
  const { render } = makeRenderer();
  const ODD = [
    CHOICE('q"<&>\'x', "A question whose server ID has quotes and markup?"),
    DETAIL("q\u00e9 space", "A detail question whose server ID has a space?"),
  ];
  const cards = render(ODD);
  ODD.forEach((q, i) => {
    const prompt = promptOf(cards[i]);
    assert.ok(/^[A-Za-z0-9_-]+$/.test(prompt.id), `ID ${JSON.stringify(prompt.id)} is a plain token`);
    if (isDetail(q)) assert.strictEqual(fieldOf(cards[i]).children[0].attrs["aria-labelledby"], prompt.id);
    else assert.strictEqual(fieldOf(cards[i]).attrs["aria-labelledby"], prompt.id);
  });
});

test("an empty batch renders no cards", () => {
  const { render, container } = makeRenderer();
  render(BATCH);
  render([]);
  assert.strictEqual(container.children.length, 0);
});
