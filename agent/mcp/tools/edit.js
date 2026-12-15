// Note-writing tools: edit_note (exact replacements, D1) and write_note. Each result names the
// review threads on the changed lines and runs the configured note checks, so the agent sees
// which threads its edit answered and still has to reply to.
const fs = require('fs');
const path = require('path');
const { ToolError } = require('../protocol');
const { resolveNote, readText, writeAtomic } = require('../vault');
const { loadSidecar, mutateSidecar } = require('../sidecar');
const { runChecks } = require('../checks');
const { stepText } = require('../view');

function resolveOrFail(cfg, p) {
  if (typeof p !== 'string' || !p.trim()) throw new ToolError('path is required');
  let note;
  try { note = resolveNote(cfg, p); } catch (e) { throw new ToolError(e.message); }
  if (/\.review\.json$/i.test(note.rel)) throw new ToolError(`${note.rel} is a review file; change threads with reply_thread or open_thread`);
  return note;
}

function statOf(abs) {
  try { return fs.statSync(abs); } catch (e) { return null; }
}

// Start offsets of `needle` in `text`, overlapping matches included.
function occurrences(text, needle) {
  const at = [];
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + 1)) at.push(i);
  return at;
}

// Lines as text.split('\n') numbers them; a diff part of whole lines holds this many.
function lineCount(text) {
  if (!text) return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

// Line-level diff of two texts -> { oldRanges, newRanges }, 1-based inclusive [a, b] pairs.
// Old ranges are the replaced or deleted lines; a pure insertion counts as touching the line
// before and the line after it. New ranges are the inserted lines; a pure deletion gives the
// lines on both sides of the gap.
function changedRanges(core, oldText, newText) {
  const dmp = new core.diff_match_patch();
  dmp.Diff_Timeout = 1;
  const a = dmp.diff_linesToChars_(oldText, newText);
  const diffs = dmp.diff_main(a.chars1, a.chars2, false);
  dmp.diff_charsToLines_(diffs, a.lineArray);
  const oldTotal = oldText.split('\n').length, newTotal = newText.split('\n').length;
  const clip = (x, y, total) => [Math.max(1, Math.min(x, total)), Math.max(1, Math.min(y, total))];
  const oldRanges = [], newRanges = [];
  let oldLine = 1, newLine = 1, i = 0;
  while (i < diffs.length) {
    if (diffs[i][0] === 0) { const n = lineCount(diffs[i][1]); oldLine += n; newLine += n; i++; continue; }
    let del = 0, ins = 0;
    for (; i < diffs.length && diffs[i][0] !== 0; i++) {
      if (diffs[i][0] < 0) del += lineCount(diffs[i][1]); else ins += lineCount(diffs[i][1]);
    }
    oldRanges.push(del ? [oldLine, oldLine + del - 1] : clip(oldLine - 1, oldLine, oldTotal));
    newRanges.push(ins ? [newLine, newLine + ins - 1] : clip(newLine - 1, newLine, newTotal));
    oldLine += del; newLine += ins;
  }
  return { oldRanges, newRanges };
}

// Sorted, with overlapping or adjacent ranges joined.
function mergeRanges(ranges) {
  const out = [];
  for (const [a, b] of ranges.slice().sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}

const span = ([a, b]) => (a === b ? String(a) : `${a}-${b}`);

function rangesText(ranges) {
  const m = mergeRanges(ranges);
  if (!m.length) return 'no line changed';
  return (m.length === 1 && m[0][0] === m[0][1] ? 'line ' : 'lines ') + m.map(span).join(', ');
}

// Threads the change touched: the resolved range in the old text meets a changed old range,
// or the anchor resolved "ok" before and is "outdated" now. A resolved thread counts only
// while it waits for its accepted change (pendingApply). Returns the result lines.
function touchedThreads(core, data, oldText, newText, oldRanges) {
  const before = core.resolveAll(data, oldText);
  const after = core.resolveAll(data, newText);
  const newLines = newText.split('\n');
  const out = [];
  before.forEach(({ c, r }, k) => {
    if (c.state === 'resolved' && !core.pendingApply(c)) return;
    const now = after[k].r;
    const meets = r.status !== 'outdated' && oldRanges.some(([a, b]) => r.start <= b && a <= r.end);
    const gone = r.status === 'ok' && now.status === 'outdated';
    if (!meets && !gone) return;
    const step = stepText(core, c);
    const stepLower = step.charAt(0).toLowerCase() + step.slice(1);
    let where;
    if (now.status === 'outdated') where = '(text gone)';
    else {
      where = `on ${now.start === now.end ? 'line' : 'lines'} ${span([now.start, now.end])}`;
      for (let n = now.start; n <= now.end; n++) {
        const id = core.blockId(newLines[n - 1]);
        if (id) { where += ` (^${id})`; break; }
      }
    }
    out.push(`  ${c.id} ${where} · ${stepLower} — answer it with reply_thread`);
  });
  return out.length ? ['Touched threads:'].concat(out) : ['Touched threads: none'];
}

// After the note write: threads that still resolve "ok" but moved get the new lineHint and
// section, in one write of the review file (read fresh, so plugin changes are kept).
function updateMovedAnchors(core, note, newText) {
  if (!fs.existsSync(core.sidecarPath(note.abs))) return;
  const lines = newText.split('\n');
  const paths = core.headingPaths(lines);
  mutateSidecar(note.abs, note.rel, (data) => {
    let changed = 0;
    for (const c of data.comments) {
      if (!c.anchor) continue;
      const r = core.resolveAnchor(c.anchor, lines, paths);
      if (r.status !== 'ok') continue;
      const section = paths[r.start - 1] || '';
      if (c.anchor.lineHint === r.start && c.anchor.section === section) continue;
      c.anchor.lineHint = r.start;
      c.anchor.section = section;
      changed++;
    }
    return changed > 0;
  });
}

function refuseCrlf(text, rel, what) {
  if (text.includes('\r\n')) throw new ToolError(`${rel} ${what} \\r\\n line endings; edit_note and write_note handle only \\n notes`);
}

const editNote = {
  name: 'edit_note',
  description: 'Change a note with exact text replacements instead of editing the file with a shell command. '
    + 'Edits apply in order, each on the text the previous one produced; each "old" must occur exactly once at '
    + 'its turn, else nothing is written. Copy "old" from read_note without the "<n>\\t" line prefix. The result '
    + 'lists the changed lines, the review threads on them (answer each with reply_thread) and the configured '
    + 'checks. A failing check does not undo the edit.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Note path, relative to the vault or absolute.' },
      edits: {
        type: 'array',
        minItems: 1,
        description: 'Replacements, applied in order.',
        items: {
          type: 'object',
          properties: {
            old: { type: 'string', description: 'Exact text to replace; must occur exactly once. Not empty.' },
            new: { type: 'string', description: 'Replacement text, taken literally.' },
          },
          required: ['old', 'new'],
          additionalProperties: false,
        },
      },
    },
    required: ['path', 'edits'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const core = ctx.core;
    const note = resolveOrFail(ctx.cfg, args.path);
    const st = statOf(note.abs);
    if (!st || !st.isFile()) throw new ToolError(`no such note: ${args.path}`);
    const edits = args.edits;
    if (!Array.isArray(edits) || !edits.length) throw new ToolError('edits must be a non-empty array of { old, new }');
    edits.forEach((e, i) => {
      if (!e || typeof e.old !== 'string' || typeof e.new !== 'string') throw new ToolError(`edits[${i}] needs string "old" and "new"`);
      if (!e.old) throw new ToolError(`edits[${i}]: "old" is empty`);
      if (e.new.includes('\r\n')) throw new ToolError(`edits[${i}]: "new" holds \\r\\n line endings; use \\n`);
    });
    const oldText = readText(note.abs);
    refuseCrlf(oldText, note.rel, 'has');
    // Every edit is checked and applied in memory first: nothing is written unless all apply (D1).
    let text = oldText;
    edits.forEach((e, i) => {
      const at = occurrences(text, e.old);
      if (at.length !== 1) {
        throw new ToolError(`edits[${i}]: old text occurs ${at.length} times in ${note.rel}, expected exactly 1; nothing written`);
      }
      text = text.slice(0, at[0]) + e.new + text.slice(at[0] + e.old.length);
    });
    // A "new" ending in "\r" before an existing "\n" (or a deleted text between them) makes "\r\n" too.
    refuseCrlf(text, note.rel, 'would get');
    const data = loadSidecar(note.abs);
    const { oldRanges, newRanges } = changedRanges(core, oldText, text);
    writeAtomic(note.abs, text);
    const out = [`Edited ${note.rel}: ${rangesText(newRanges)}`];
    if (data) {
      out.push(...touchedThreads(core, data, oldText, text, oldRanges));
      updateMovedAnchors(core, note, text);
    } else out.push('Touched threads: none');
    out.push(await runChecks(ctx.cfg, note.rel, note.abs));
    return out.join('\n');
  },
};

const writeNote = {
  name: 'write_note',
  description: 'Write a whole note: create a new one (missing folders inside the vault are created) or, with '
    + 'overwrite: true, replace an existing one. Prefer edit_note for changes to an existing note. The result '
    + 'names review threads whose text is gone and the configured checks.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Note path, relative to the vault or absolute.' },
      content: { type: 'string', description: 'The full note text.' },
      overwrite: { type: 'boolean', description: 'Replace an existing file; default false.' },
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const core = ctx.core;
    const note = resolveOrFail(ctx.cfg, args.path);
    if (typeof args.content !== 'string') throw new ToolError('content is required');
    refuseCrlf(args.content, 'content', 'holds');
    const st = statOf(note.abs);
    if (st && !st.isFile()) throw new ToolError(`${note.rel} exists and is not a file`);
    if (st && args.overwrite !== true) throw new ToolError(`${note.rel} exists; pass overwrite: true to replace it, or use edit_note`);
    const oldText = st ? readText(note.abs) : null;
    const data = st ? loadSidecar(note.abs) : null;
    fs.mkdirSync(path.dirname(note.abs), { recursive: true });
    writeAtomic(note.abs, args.content);
    const n = lineCount(args.content);
    const out = [`Wrote ${note.rel} (${n} ${n === 1 ? 'line' : 'lines'})`];
    if (data) {
      // Overwrite: only threads whose text is gone count; the whole note is "changed".
      out.push(...touchedThreads(core, data, oldText, args.content, []));
      updateMovedAnchors(core, note, args.content);
    }
    out.push(await runChecks(ctx.cfg, note.rel, note.abs));
    return out.join('\n');
  },
};

module.exports = [editNote, writeNote];
