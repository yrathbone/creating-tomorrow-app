// Text of a .docx body for the local acceptance checks (review only; #692, #694). Pure and offline: no file, network, browser
// or database access.
//
// The input is the word/document.xml part of a .docx file. The output has the same text as the chain of replace calls that
// job-journey-check.cjs used before, except for one difference: a double-encoded entity is decoded once, not twice. That holds
// for XML in which every "<" starts a tag, as well-formed XML requires outside CDATA sections (the backend writes none).
// Malformed input with a stray "<" is outside that statement. The work is done in two single passes, and neither pass reads
// its own output:
// - tags: one left-to-right scan removes each tag. <w:tab/> becomes a space, </w:p> becomes a newline, and every other tag becomes
//   nothing. A "<" with no later ">", and an empty "<>", are kept as text, as the regular expression /<[^>]+>/ kept them.
// - entities: one pass decodes &amp; &lt; &gt; &quot; and &apos;. So "&amp;lt;" becomes "&lt;", not "<". Other references, such
//   as &nbsp; and &#8217;, are kept as written, as before.
'use strict';

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

// The text for one complete tag.
function textForTag(tag) {
  if (tag === '<w:tab/>') return ' ';
  if (tag === '</w:p>') return '\n';
  return '';
}

// Removes tags in one left-to-right scan. The scan never looks back at text it has already written.
function stripTags(xml) {
  let out = '';
  let pos = 0;
  for (;;) {
    const open = xml.indexOf('<', pos);
    if (open === -1) break;
    const close = xml.indexOf('>', open + 1);
    if (close === -1) break; // An unclosed "<" is text. No later ">" exists, so no tag can start at or after it.
    if (close === open + 1) { // "<>" is not a tag.
      out += xml.slice(pos, open + 1);
      pos = open + 1;
      continue;
    }
    out += xml.slice(pos, open) + textForTag(xml.slice(open, close + 1));
    pos = close + 1;
  }
  return out + xml.slice(pos);
}

// Decodes each named entity once. Each match is replaced by its character, and the scan resumes after that match.
function decodeEntities(text) {
  return text.replace(/&(amp|lt|gt|quot|apos);/g, (match, name) => NAMED_ENTITIES[name]);
}

function docxXmlText(xml) {
  return decodeEntities(stripTags(String(xml)));
}

module.exports = { docxXmlText };
