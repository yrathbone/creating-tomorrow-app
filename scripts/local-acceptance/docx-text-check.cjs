// Synthetic, offline controls for docx-text.cjs (review only; #692, #694). No file, network, browser or database is used.
//
// Usage: node scripts/local-acceptance/docx-text-check.cjs
// Each control prints one JSON line with its name, whether it passed, and the expected and observed values where they are text.
// The last line is a summary. The exit status is 0 only when every control passes.
'use strict';

const { docxXmlText } = require('./docx-text.cjs');

const results = [];
function record(name, pass, detail) {
  results.push({ name, pass: pass === true });
  console.log(JSON.stringify({ check: name, pass: pass === true, ...detail }));
}

const DOC = (inner) => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + `<w:document xmlns:w="urn:example"><w:body>${inner}</w:body></w:document>`;
const PARA = (text) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

// Expected text is written out by hand, so each control states the result it requires.
const CONTROLS = [
  // Ordinary text: paragraphs, tabs, unknown tags, escaped markup, and references that are not entities we decode.
  ['paragraphs and tabs', DOC('<w:p><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t></w:r></w:p><w:p><w:r><w:t>C</w:t></w:r></w:p>'), 'A B\nC\n'],
  ['unknown tags are removed', DOC('<w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:t>Z</w:t></w:r></w:p>'), 'Z\n'],
  ['escaped markup is text, not a tag', DOC(PARA('Stock &lt;tag&gt; check')), 'Stock <tag> check\n'],
  ['named entities and quotes are decoded', DOC(PARA('Tom &amp; Jerry &quot;say&quot; it&apos;s')), 'Tom & Jerry "say" it\'s\n'],
  ['a literal greater-than sign is kept', DOC(PARA('2 > 1')), '2 > 1\n'],
  ['other references are kept as written', DOC(PARA('&nbsp; &#8217;')), '&nbsp; &#8217;\n'],
  // Double-encoded entities are decoded once. The earlier chain decoded "&amp;" first and gave "<b>" for the first case below
  // (CodeQL: double escaping or unescaping).
  ['double-encoded lt and gt are decoded once', DOC(PARA('&amp;lt;b&amp;gt;')), '&lt;b&gt;\n'],
  ['double-encoded quote and apostrophe are decoded once', DOC(PARA('&amp;quot;x&amp;apos;')), '&quot;x&apos;\n'],
  ['double-encoded amp is decoded once', DOC(PARA('&amp;amp;')), '&amp;\n'],
  ['a decoded < is not read as a tag', DOC(PARA('&lt;w:tab/&gt;')), '<w:tab/>\n'],
  // Tags are removed in one scan, and no tag is reassembled from its fragments (CodeQL: incomplete multi-character sanitization).
  ['a nested tag opener is removed in one scan', '<<b>b>', 'b>'],
  ['a tag fragment is not reassembled', '<scr<a>ipt>x', 'ipt>x'],
  ['an unclosed < is kept', 'a < b', 'a < b'],
  ['an empty <> is kept', 'x<>y', 'x<>y'],
];

for (const [name, xml, want] of CONTROLS) {
  const got = docxXmlText(xml);
  record(name, got === want, { expected: want, observed: got });
}

// The double-encoded control must differ from the earlier chain's output, so the control detects that defect.
const earlierChainOutput = '<b>\n';
const doubleEncoded = docxXmlText(DOC(PARA('&amp;lt;b&amp;gt;')));
record('the double-encoded control detects the earlier chain', doubleEncoded !== earlierChainOutput,
  { earlierChainOutput, observed: doubleEncoded });

// Seeded differential test on tag-free text: the output must equal a character-by-character reference that decodes each
// named entity once. The seed is fixed, so every run checks the same 3,000 synthetic fragments.
const ENTITY_TEXT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeOnce(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '&') {
      const name = Object.keys(ENTITY_TEXT).find((n) => text.startsWith(`&${n};`, i));
      if (name) {
        out += ENTITY_TEXT[name];
        i += name.length + 2;
        continue;
      }
    }
    out += text[i];
    i += 1;
  }
  return out;
}

function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = ['&amp;', '&lt;', '&gt;', '&quot;', '&apos;', '&amp;lt;', '&amp;amp;', '&amp;gt;', '&amp;quot;', '&nbsp;',
  '&#8217;', '&', ';', 'lt;', 'amp;', 'quot;', 'x', ' '];
const random = seededRandom(0x6e6b7474);
let mismatches = 0;
let firstMismatch = null;
for (let i = 0; i < 3000; i += 1) {
  const pieces = Math.floor(random() * 12);
  let fragment = '';
  for (let j = 0; j < pieces; j += 1) fragment += PIECES[Math.floor(random() * PIECES.length)];
  const got = docxXmlText(fragment);
  const want = decodeOnce(fragment);
  if (got !== want) {
    mismatches += 1;
    if (firstMismatch === null) firstMismatch = { fragment, expected: want, observed: got };
  }
}
record('3,000 seeded synthetic fragments decode each entity once (0 mismatches)', mismatches === 0,
  { fragments: 3000, mismatches, firstMismatch });

const failed = results.filter((r) => !r.pass).length;
console.log(JSON.stringify({ summary: true, controls: results.length, passed: results.length - failed, failed }));
process.exitCode = failed === 0 ? 0 : 1;
