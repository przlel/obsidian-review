// Tool read_note: the note's numbered lines with its review threads under the lines they comment on.
const fs = require('fs');
const { ToolError } = require('../protocol');
const { resolveNote, readText } = require('../vault');
const { loadSidecar } = require('../sidecar');
const { renderView, sectionRange, splitNote } = require('../view');
const { checkRecord } = require('../record');
const { cardsFor } = require('../cards');

// Link cards for the view: its shown lines and printed thread messages. The quotes of threads whose
// text is gone ("    > …") are not note lines, so their links get no card. Cards never fail the read.
function viewCards(cfg, view, rel, range) {
  try {
    return cardsFor(cfg, view.split('\n').filter(l => !l.startsWith('    > ')).join('\n'), rel, range);
  } catch (e) {
    console.error(`md-review-mcp: link cards of ${rel}: ${e.message}`);
    return '';
  }
}

function oneOf(args, key, allowed) {
  const v = args[key] === undefined ? allowed[0] : args[key];
  if (!allowed.includes(v)) throw new ToolError(`${key} must be one of: ${allowed.map(a => `"${a}"`).join(', ')}`);
  return v;
}

const readNote = {
  name: 'read_note',
  description: 'Read a note instead of opening the file: numbered lines ("<n>\\t<text>"), with the review threads '
    + 'from <note>.review.json shown under the lines they comment on, and SVG diagrams replaced by their outline. '
    + 'Threads whose text is gone are listed at the end. Use section or lines to read part of a long note. '
    + 'The header ends with "turn agent" when the user handed the review to you, "turn user" otherwise '
    + '(no turn: the note has no review file). '
    + 'A line starting with "⚠" at the top names a thread whose item changed since your last read while the thread got no reply from you. '
    + 'A "Link cards:" block at the end gives one line per [[link]] in the shown lines and threads: the target\'s title, '
    + 'status and summary (and the linked item or section), so you rarely need to open the linked note.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Note path, relative to the vault or absolute.' },
      section: { type: 'string', description: 'Heading text or heading path ("A > B"); shows that section only.' },
      lines: { type: 'string', description: 'Line range "a-b" (1-based, inclusive).' },
      threads: { type: 'string', enum: ['open', 'all', 'none'], description: 'Which threads to show; default "open" (also resolved threads that still wait for an accepted change).' },
      svg: { type: 'string', enum: ['outline', 'full'], description: 'Show an SVG as its outline (default) or as its full source.' },
    },
    required: ['path'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    if (typeof args.path !== 'string' || !args.path) throw new ToolError('path is required');
    const threads = oneOf(args, 'threads', ['open', 'all', 'none']);
    const svg = oneOf(args, 'svg', ['outline', 'full']);
    let note;
    try { note = resolveNote(ctx.cfg, args.path); } catch (e) { throw new ToolError(e.message); }
    let stat = null;
    try { stat = fs.statSync(note.abs); } catch (e) { /* missing */ }
    if (!stat || !stat.isFile()) throw new ToolError(`no such note: ${args.path}`);
    const text = readText(note.abs);
    const data = loadSidecar(note.abs);

    const total = splitNote(text).shown;
    let from = 1, to = total;
    if (args.section !== undefined) ({ from, to } = sectionRange(text, args.section));
    if (args.lines !== undefined) {
      const m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(String(args.lines));
      const a = m && Number(m[1]), b = m && (m[2] ? Number(m[2]) : a);
      if (!m || a < 1 || b < a) throw new ToolError(`lines must look like "a-b" with 1 <= a <= b, got "${args.lines}"`);
      if (a > total) throw new ToolError(`lines ${args.lines} lie after the end of the note (${total} lines)`);
      const f = Math.max(from, a), t = Math.min(to, b);
      if (f > t) throw new ToolError(`lines ${args.lines} lie outside section "${args.section}" (lines ${from}-${to})`);
      from = f; to = t;
    }
    // The block record never fails the read: an error is logged and the read goes on without warnings.
    let check = null;
    try { check = checkRecord(ctx.cfg, note.abs, text, data, { from, to }); } catch (e) {
      console.error(`md-review-mcp: block record of ${note.rel}: ${e.message}`);
    }
    const view = renderView(text, data, { from, to, svg, threads, rel: note.rel });
    if (check) {
      try { check.save(); } catch (e) { console.error(`md-review-mcp: block record of ${note.rel}: ${e.message}`); }
    }
    const warnings = check && check.warnings.length ? check.warnings.join('\n') + '\n\n' : '';
    const cards = viewCards(ctx.cfg, view, note.rel, { from, to });
    return warnings + view + (cards ? '\n\n' + cards : '');
  },
};

module.exports = [readNote];
