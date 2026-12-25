// Resume-header link confirmation against the server's rules (#564). The client must store the same list the server stores for each
// accepted case in fixtures/profile_links_contract.json, and must confirm a reply that returns exactly that list. Any other list, in any
// order, with any field changed, or a reply with no list where links were sent, confirms nothing. The Python test
// backend/tests/test_profile_link_contract.py reads the same fixture and checks the server against it. Runs the real profileBasics.js
// in a bare VM with no DOM and no network. Synthetic data only.
// Run:  node --test backend/tests/frontend
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const profileSource = fs.readFileSync(path.join(__dirname, "..", "..", "..", "frontend", "career", "js", "profileBasics.js"), "utf8");
const { cases } = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "profile_links_contract.json"), "utf8"));

const sandbox = vm.createContext({});
vm.runInContext(profileSource, sandbox);

// Objects made inside the VM have another realm's prototypes; a JSON copy compares as the plain value it is.
const plain = (value) => JSON.parse(JSON.stringify(value));
const storedFor = (sent) => { sandbox.__sent = sent; return plain(vm.runInContext("storedLinkList(__sent)", sandbox)); };
const confirms = (reply, sent) => {
  sandbox.__reply = reply;
  sandbox.__sent = sent;
  return vm.runInContext("profileSaveConfirmed(__reply, 'Ada', 'Paris', __sent)", sandbox);
};

const accepted = cases.filter((c) => "stored" in c);

for (const c of accepted) {
  test(`the client stores the same list as the server: ${c.name}`, () => {
    assert.deepStrictEqual(storedFor(c.sent), c.stored);
  });

  test(`a reply that returns the stored list confirms the save: ${c.name}`, () => {
    assert.strictEqual(confirms({ display_name: "Ada", contact_line: "Paris", links: c.stored }, c.sent), true);
  });

  const variants = [
    ["omits links", { display_name: "Ada", contact_line: "Paris" }],
    ["returns null for links", { display_name: "Ada", contact_line: "Paris", links: null }],
    ["adds a row", { display_name: "Ada", contact_line: "Paris", links: [...c.stored, { kind: "website", label: null, url: "https://extra.example.test" }] }],
  ];
  if (c.stored.length > 0) {
    variants.push(["drops the last row", { display_name: "Ada", contact_line: "Paris", links: c.stored.slice(0, -1) }]);
    variants.push(["changes an address", { display_name: "Ada", contact_line: "Paris", links: c.stored.map((row) => ({ ...row, url: row.url + "/changed" })) }]);
    variants.push(["changes a kind", { display_name: "Ada", contact_line: "Paris", links: c.stored.map((row) => ({ ...row, kind: row.kind === "github" ? "website" : "github" })) }]);
  }
  if (c.stored.length > 1) {
    variants.push(["reverses the order", { display_name: "Ada", contact_line: "Paris", links: [...c.stored].reverse() }]);
  }
  for (const [label, reply] of variants) {
    test(`a reply that ${label} does not confirm the save: ${c.name}`, () => {
      assert.strictEqual(confirms(reply, c.sent), false);
    });
  }
}

test("a valid clear confirms with an empty list, and a reply with no list does not", () => {
  assert.strictEqual(confirms({ display_name: "Ada", contact_line: "Paris", links: [] }, [{ kind: "github", label: "", url: " " }]), true);
  assert.strictEqual(confirms({ display_name: "Ada", contact_line: "Paris", links: null }, []), false);
});

test("when no links were sent, a reply that omits them confirms the header and a well-formed list it returns is accepted", () => {
  assert.strictEqual(confirms({ display_name: "Ada", contact_line: "Paris" }, null), true);
  assert.strictEqual(confirms({ display_name: "Ada", contact_line: "Paris", links: null }, null), true);
  const wellFormed = [{ kind: "website", label: null, url: "https://site.example.test" }, { kind: "other", label: "Blog", url: "https://ada.dev" }];
  assert.strictEqual(confirms({ display_name: "Ada", contact_line: "Paris", links: wellFormed }, null), true);
});

test("when no links were sent, a returned list that is not well formed confirms nothing", () => {
  const malformed = [
    [null],
    [42],
    [{ kind: "twitter", label: null, url: "https://x.example.test" }],
    [{ kind: "website", label: null, url: "javascript:alert(1)" }],
    [{ kind: "website", label: null, url: "https://site with space.example.test" }],
    [{ kind: "website", label: 5, url: "https://site.example.test" }],
    [{ kind: "website", label: null }],
    "https://site.example.test",
  ];
  for (const links of malformed) {
    assert.strictEqual(confirms({ display_name: "Ada", contact_line: "Paris", links }, null), false, JSON.stringify(links));
  }
});
