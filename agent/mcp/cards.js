// Link cards: one line per Obsidian link in a tool result, with the target's title, status and
// summary, so the agent does not open every linked note.
// "[[Target#^q5]] → Title (status: active): Two summary sentences. — Q5: Bold sentence of the item."
const path = require('path');
const core = require(path.join(__dirname, '..', '..', 'dist', 'core.js'));
const { resolveNote, readText, frontmatter, listMarkdown, findByName } = require('./vault');
const { itemAt, LABEL } = require('./labels');

// [[target#fragment|alias]], with an optional "!" before it (an embed).
const LINK = /(!?)\[\[([^[\]|#\n]*)(#[^[\]|\n]*)?(?:\|[^[\]\n]*)?\]\]/g;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;
const LIST_OPENER = /^\s*([-*+]|\d+[.)])\s+/;
const TRAILING_ID = /\s+\^[A-Za-z0-9-]+\s*$/;
// A file extension other than ".md": an attachment, not a note ("image.png"; "v1.2" has no letter, so it is a name).
const ATTACHMENT = /\.([A-Za-z0-9]{1,6})$/;
const SUMMARY_CHARS = 300;

const norm = (s) => String(s).replace(TRAILING_ID, '').replace(/\s+/g, ' ').trim().toLowerCase();

function isAttachment(target) {
  const m = ATTACHMENT.exec(target);
  return !!m && /[A-Za-z]/.test(m[1]) && m[1].toLowerCase() !== 'md';
}

// Lines, front matter, headings and fenced-code lines of one note. Line numbers are 1-based.
function parse(text) {
  const lines = String(text).replace(/\r/g, '').split('\n');
  const body = core.bodyStart(lines);
  const heads = [];
  const code = new Set();
  let fence = false;
  for (let n = body; n <= lines.length; n++) {
    const l = lines[n - 1];
    if (FENCE.test(l)) { fence = !fence; code.add(n); continue; }
    if (fence) { code.add(n); continue; }
    const h = HEADING.exec(l);
    if (h) heads.push({ line: n, level: h[1].length, text: h[2].replace(TRAILING_ID, '').trim() });
  }
  return { lines, body, heads, code, fm: frontmatter(text) };
}

// The first paragraph from line `start` on: blank lines, code and headings deeper than `level` are
// skipped; a heading of `level` or higher ends the search (no `level`: every heading is skipped).
function firstParagraph(note, start, level) {
  const { lines, code } = note;
  const headAt = new Map(note.heads.map(h => [h.line, h]));
  let n = start;
  for (; n <= lines.length; n++) {
    const h = headAt.get(n);
    if (h && level && h.level <= level) return '';
    if (!h && !code.has(n) && lines[n - 1].trim()) break;
  }
  const par = [];
  for (; n <= lines.length && lines[n - 1].trim() && !headAt.has(n) && !code.has(n); n++) par.push(lines[n - 1]);
  return clean(par);
}

// Lines joined with a space, without list markers, heading marks, block IDs and "**".
function clean(ls) {
  return ls.map(l => l.replace(LIST_OPENER, '').replace(/^#{1,6}\s+/, '').replace(TRAILING_ID, ''))
    .join(' ').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
}

// The first `n` sentences: a sentence ends at ".", "!" or "?" before whitespace or the end.
function sentences(par, n) {
  const out = [];
  const re = /[.!?](?=\s|$)/g;
  let start = 0, m;
  while (out.length < n && (m = re.exec(par))) { out.push(par.slice(start, m.index + 1).trim()); start = m.index + 1; }
  const rest = par.slice(start).trim();
  if (out.length < n && rest) out.push(rest);
  const s = out.join(' ');
  return s.length > SUMMARY_CHARS ? s.slice(0, SUMMARY_CHARS - 1) + '…' : s;
}

function headingOf(note, fragment) {
  // "[[Note#A#B]]" names a nested heading; the last part is the heading text.
  const want = norm(fragment.split('#').pop());
  return note.heads.find(h => norm(h.text) === want) || null;
}

function blockLine(note, id) {
  const want = id.toLowerCase();
  for (let n = note.body; n <= note.lines.length; n++) {
    if (note.code.has(n)) continue;
    const b = core.blockId(note.lines[n - 1]);
    if (b && b.toLowerCase() === want) return n;
  }
  return null;
}

// The line a link points at, for the same-note check: the block, the heading, or line 1.
function targetLine(note, fragment) {
  if (!fragment) return 1;
  if (fragment.startsWith('^')) return blockLine(note, fragment.slice(1));
  const h = headingOf(note, fragment);
  return h ? h.line : null;
}

// "Q5: Which cache?" for an item, "^p2: first sentence." without a label.
function itemPart(note, n, id) {
  const it = itemAt(note.lines, n, note.body);
  const m = /\*\*([\s\S]+?)\*\*/.exec(it.text);
  const lab = m && LABEL.exec(m[1].trim());
  const label = lab ? lab[0].trim().replace(/\.$/, '') : '^' + id;
  // Without bold text after the label ("**Q5.** Which cache?"), the label is not the first sentence.
  const plain = clean(it.text.split('\n'));
  const desc = it.bold ? it.bold.replace(/\s+/g, ' ') : sentences(lab ? plain.replace(LABEL, '') : plain, 1);
  return `${label}: ${desc}`;
}

function noteSummary(cfg, note) {
  const want = (cfg.summaryHeadings || ['Summary', 'In one minute']).map(norm);
  const h = note.heads.find(x => want.includes(norm(x.text)));
  if (h) return { text: sentences(firstParagraph(note, h.line + 1, h.level), 2), marked: false };
  const title = note.heads.find(x => x.level === 1);
  return { text: sentences(firstParagraph(note, title ? title.line + 1 : note.body), 2), marked: true };
}

function card(cfg, left, rel, note, fragment) {
  const title = note.heads.find(x => x.level === 1);
  let head = `${left} → ${title ? title.text : path.posix.basename(rel, '.md')}`;
  if (note.fm.status) head += ` (status: ${note.fm.status})`;
  let sum = null, extra = '';
  if (fragment.startsWith('^')) {
    const id = fragment.slice(1);
    const n = id ? blockLine(note, id) : null;
    extra = n ? ' — ' + itemPart(note, n, id) : ` — ^${id} not found`;
  } else if (fragment) {
    const h = headingOf(note, fragment);
    if (h) sum = { text: sentences(firstParagraph(note, h.line + 1, h.level), 2), marked: false };
    else extra = ` — #${fragment} not found`;
  }
  if (!sum) sum = noteSummary(cfg, note);
  return head + (sum.text ? ': ' + sum.text : '') + (sum.marked ? ' (no summary)' : '') + extra;
}

// cardsForMany(cfg, [{ text, ownRel, shownRange }]) -> string: one merged, deduplicated block.
// shownRange = { from, to } or null; a link into ownRel whose target line lies in it gets no card.
function cardsForMany(cfg, items) {
  const max = cfg.maxCards || 20;
  let rels = null;
  const names = new Map();
  const notes = new Map();
  const lookup = (target) => {
    const k = target.toLowerCase();
    if (!names.has(k)) {
      if (!rels) rels = listMarkdown(cfg, '');
      names.set(k, findByName(cfg, target, rels));
    }
    return names.get(k);
  };
  const noteOf = (rel) => {
    if (!notes.has(rel)) {
      let note = null;
      try { note = parse(readText(resolveNote(cfg, rel).abs)); } catch (e) { /* unreadable: not found */ }
      notes.set(rel, note);
    }
    return notes.get(rel);
  };

  const cards = [];
  const seen = new Set();
  let more = 0;
  for (const { text, ownRel, shownRange } of items) {
    LINK.lastIndex = 0;
    let m;
    while ((m = LINK.exec(String(text || '')))) {
      // In a table row the alias pipe is escaped ("[[Target\|T]]"): the "\" is not part of the link.
      const name = m[2].replace(/\\$/, '');
      const frag = (m[3] || '').replace(/\\$/, '');
      const target = name.trim();
      const fragment = frag.slice(1).trim();
      if (m[1] || isAttachment(target)) continue;
      const left = `[[${name}${frag}]]`;
      const hits = target ? lookup(target) : [ownRel];
      const note = hits.length === 1 ? noteOf(hits[0]) : null;
      if (note && hits[0] === ownRel && shownRange) {
        const n = targetLine(note, fragment);
        if (n && n >= shownRange.from && n <= shownRange.to) continue;
      }
      const key = (note ? hits[0] : '?' + target.toLowerCase()) + '#' + fragment.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (cards.length >= max) { more++; continue; }
      if (hits.length > 1) cards.push(`${left} → ambiguous: ${hits.join(', ')}`);
      else if (!note) cards.push(`${left} → not found`);
      else cards.push(card(cfg, left, hits[0], note, fragment));
    }
  }
  if (!cards.length) return '';
  if (more) cards.push(`… ${more} more links without cards`);
  return 'Link cards:\n' + cards.join('\n');
}

// cardsFor(cfg, text, ownRel, shownRange) -> '' or "Link cards:\n<card>\n…".
function cardsFor(cfg, text, ownRel, shownRange) {
  return cardsForMany(cfg, [{ text, ownRel, shownRange: shownRange || null }]);
}

module.exports = { cardsFor, cardsForMany };
