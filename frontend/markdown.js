// A small, deliberately limited markdown-to-HTML converter. Handles just
// what our own articles use: headers, paragraphs, bold/italic, links, and
// unordered lists. Not a general-purpose parser - kept self-contained on
// purpose so the site has no external JS dependency for something this
// simple.
function renderMarkdown(md) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const htmlParts = [];
  let paragraphBuffer = [];
  let listBuffer = [];

  function flushParagraph() {
    if (paragraphBuffer.length) {
      htmlParts.push(`<p>${inlineMarkdown(paragraphBuffer.join(" "))}</p>`);
      paragraphBuffer = [];
    }
  }

  function flushList() {
    if (listBuffer.length) {
      const items = listBuffer.map((item) => `<li>${inlineMarkdown(item)}</li>`).join("");
      htmlParts.push(`<ul>${items}</ul>`);
      listBuffer = [];
    }
  }

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (line === "") {
      flushParagraph();
      flushList();
      continue;
    }

    const headerMatch = line.match(/^(#{1,3})\s+(.*)$/);
    if (headerMatch) {
      flushParagraph();
      flushList();
      const level = headerMatch[1].length;
      htmlParts.push(`<h${level}>${inlineMarkdown(headerMatch[2])}</h${level}>`);
      continue;
    }

    const listMatch = line.match(/^[-*]\s+(.*)$/);
    if (listMatch) {
      flushParagraph();
      listBuffer.push(listMatch[1]);
      continue;
    }

    flushList();
    paragraphBuffer.push(line);
  }

  flushParagraph();
  flushList();

  return htmlParts.join("\n");
}

function inlineMarkdown(text) {
  // Escape HTML first so raw source text can never inject markup.
  let escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  escaped = escaped.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  escaped = escaped.replace(/\*(.+?)\*/g, "<em>$1</em>");
  // Links: only http, https, mailto and ordinary relative links are kept. Anything else (javascript:, data:, vbscript:, file:, protocol-relative
  // //host, or a URL with spaces or control characters) is shown as its plain label. Quotes are escaped so a URL can never leave its attribute.
  escaped = escaped.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, label, url) => {
    const href = safeHref(url);
    return href === null ? label : `<a href="${href}" target="_blank" rel="noopener">${label}</a>`;
  });

  return escaped;
}

function safeHref(raw) {
  const url = raw.trim();
  if (/[\u0000-\u0020\u007f-\u009f]/.test(url)) return null; // spaces and control characters anywhere
  if (/&amp;#|&#/i.test(url)) return null; // numeric character references are a classic filter-bypass trick; articles never need them in URLs
  // Browsers treat "\" as "/" in URLs, so "/\host" and "\\host" are protocol-relative too: reject any leading pair of slashes or backslashes.
  if (/^[\/\\]{2}/.test(url)) return null;
  if (/^[^\/?#]*:/.test(url)) {
    // anything that looks like "something:" before the first / ? # is treated as a scheme; only these are allowed
    if (!/^(https?|mailto):/i.test(url)) return null;
  }
  return url.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
