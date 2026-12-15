// Labelled items: the list item or paragraph that ends on a line with a block ID ("- **Q5. ...** ^q5").

const LIST_OPENER = /^\s*([-*+]|\d+[.)])\s/;
const HEADING = /^#{1,6}(\s|$)/;
const TRAILING_ID = /\s+\^[A-Za-z0-9-]+\s*$/;
// A leading label inside the bold span: letters, digits, dotted parts and a final dot ("Q5.", "T2.1.", "D1.").
// Without the final dot it is ordinary bold text ("**MP3 player**").
const LABEL = /^[A-Za-z]+\d+(?:\.\d+)*\.(?:\s+|$)/;

// itemAt(lines, idLine, minLine = 1) -> { start, end, text, bold }. Lines are 1-based; `lines` is the
// note split on "\n". The item ends on idLine and starts at the list-item opener or the first line of
// the paragraph above it; it never starts before minLine (the first body line after front matter).
// A heading that carries the ID is an item by itself.
function itemAt(lines, idLine, minLine) {
  const floor = Math.max(1, minLine || 1);
  let start = idLine;
  while (start > floor && !LIST_OPENER.test(lines[start - 1]) && !HEADING.test(lines[start - 1])) {
    const prev = lines[start - 2];
    if (!prev || !prev.trim() || HEADING.test(prev)) break;
    start--;
  }
  const text = lines.slice(start - 1, idLine).join('\n').replace(TRAILING_ID, '');
  const m = /\*\*([\s\S]+?)\*\*/.exec(text);
  const bold = m ? m[1].replace(LABEL, '').trim() || null : null;
  return { start, end: idLine, text, bold };
}

// labelToId("T2.1") -> "t2-1": the block ID written for a label; a leading "^" is accepted.
function labelToId(label) {
  return String(label).trim().replace(/^\^/, '').replace(/\.+$/, '').toLowerCase().replace(/\./g, '-');
}

module.exports = { itemAt, labelToId, LABEL };
