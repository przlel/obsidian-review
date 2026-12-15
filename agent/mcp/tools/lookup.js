// Lookup tools: outline, find_label, search, list_notes. They replace grep and find over the vault,
// and show review-thread counts next to the notes. Every line that points into a note is "<note>:<line>".
const fs = require('fs');
const path = require('path');
const { ToolError } = require('../protocol');
const { resolveNote, readText, frontmatter, listMarkdown, isExcluded } = require('../vault');
const { loadSidecar } = require('../sidecar');
const { itemAt, labelToId } = require('../labels');

const MAX_LABEL_MATCHES = 20;
const MAX_SEARCH_MATCHES = 100;
const MAX_NAME_MATCHES = 50;
const ITEM_CHARS = 80;
const LINE_CHARS = 200;
// As headingPaths in core.js: a fence line toggles code, a heading is "#".."######" and a space.
const FENCE = /^\s*(```|~~~)/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const LIST_OPENER = /^\s*([-*+]|\d+[.)])\s+/;

function needText(args, key) {
  if (typeof args[key] !== 'string' || !args[key].trim()) throw new ToolError(`${key} is required`);
  return args[key];
}

function optText(args, key) {
  const v = args[key];
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string') throw new ToolError(`${key} must be a string`);
  return v;
}

function statOf(abs) {
  try { return fs.statSync(abs); } catch (e) { return null; }
}

function resolveOrFail(cfg, p) {
  try { return resolveNote(cfg, p); } catch (e) { throw new ToolError(e.message); }
}

// The note named by args.path; it must exist.
function noteOf(ctx, args) {
  const p = needText(args, 'path');
  const note = resolveOrFail(ctx.cfg, p);
  const st = statOf(note.abs);
  if (!st || !st.isFile()) throw new ToolError(`no such note: ${p}`);
  return note;
}

// Vault-relative notes under p: one note, every note under a folder, or the whole vault when p is empty.
function notesUnder(ctx, p) {
  if (!p) return listMarkdown(ctx.cfg, '');
  const target = resolveOrFail(ctx.cfg, p);
  const st = statOf(target.abs);
  if (st && st.isDirectory()) return listMarkdown(ctx.cfg, target.rel);
  if (st && st.isFile()) return [target.rel];
  throw new ToolError(`no such note or folder: ${p}`);
}

const absOf = (cfg, rel) => resolveNote(cfg, rel).abs;

// Lines as the plugin sees them: no "\r", the empty piece after a final newline kept.
function noteLines(abs) { return readText(abs).replace(/\r/g, '').split('\n'); }

// Not resolved, or resolved with an accepted change the agent has not applied yet.
function notResolved(c, core) { return core.turnOf(c) !== 'resolved' || core.pendingApply(c); }

// Sidecar data, or undefined when the review file is broken (a lookup reports "?" and goes on).
function sidecarOrBroken(abs) {
  try { return loadSidecar(abs); } catch (e) {
    if (e instanceof ToolError) return undefined;
    throw e;
  }
}

// Count of threads that are not resolved; "?" for a broken review file.
function openCount(abs, core) {
  const data = sidecarOrBroken(abs);
  if (data === undefined) return '?';
  return data ? data.comments.filter(c => notResolved(c, core)).length : 0;
}

// Headings (outside code fences, after front matter) and labelled items (lines ending in a block ID).
// Line numbers are 1-based.
function structure(lines, core) {
  const body = core.bodyStart(lines);
  const headings = [];
  const items = [];
  let fence = false;
  for (let n = 1; n <= lines.length; n++) {
    const t = lines[n - 1];
    if (FENCE.test(t)) { fence = !fence; continue; }
    if (fence || n < body) continue;
    const h = HEADING.exec(t);
    if (h) headings.push({ line: n, level: h[1].length, text: t.trim() });
    const id = core.blockId(t);
    if (id) items.push(Object.assign({ id, heading: !!h }, itemAt(lines, n, body)));
  }
  return { body, headings, items };
}

// Bold sentence, else the item text on one line without its list marker, cut to ITEM_CHARS.
function itemSummary(it) {
  if (it.bold) return it.bold.replace(/\s+/g, ' ');
  return it.text.replace(LIST_OPENER, '').replace(/\s+/g, ' ').trim().slice(0, ITEM_CHARS);
}

// "Plan > Notes ^notes" -> "Plan > Notes": block IDs on headings are not part of the path.
function cleanPath(p) { return p.replace(/\s+\^[A-Za-z0-9-]+(?= > |$)/g, ''); }

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const outline = {
  name: 'outline',
  description: 'Outline of a note instead of reading it whole: one line per heading "<line>\\t<# heading> · <n> open" '
    + '(n = review threads not resolved, or resolved with an accepted change still to apply, from that heading to the '
    + 'next heading of any level; "· 0 open" is left out), and each labelled item (a line ending in a block ID) '
    + 'indented under it as "<line>\\t  ^<id> <bold sentence or first 80 characters>". "(top)" counts threads before '
    + 'the first heading, "(text gone)" threads whose text is no longer in the note.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Note path, relative to the vault or absolute.' },
    },
    required: ['path'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const core = ctx.core;
    const note = noteOf(ctx, args);
    const lines = noteLines(note.abs);
    const { headings, items } = structure(lines, core);
    const counts = new Map();
    let top = 0, gone = 0;
    const data = sidecarOrBroken(note.abs);
    if (data) {
      for (const { c, r } of core.resolveAll(data, lines.join('\n'))) {
        if (!notResolved(c, core)) continue;
        if (r.status === 'outdated') { gone++; continue; }
        let under = null;
        for (const h of headings) if (h.line <= r.start) under = h.line;
        if (under === null) top++;
        else counts.set(under, (counts.get(under) || 0) + 1);
      }
    }
    const open = (n) => (n ? ` · ${n} open` : '');
    const out = [];
    if (data === undefined) out.push(`(review file broken: thread counts unknown)`);
    if (top) out.push(`(top)${open(top)}`);
    const rows = headings.map(h => ({ line: h.line, text: `${h.line}\t${h.text}${open(counts.get(h.line))}` }))
      .concat(items.filter(it => !it.heading).map(it => ({ line: it.start, text: `${it.start}\t  ^${it.id} ${itemSummary(it)}` })))
      .sort((a, b) => a.line - b.line);
    for (const r of rows) out.push(r.text);
    if (gone) out.push(`(text gone)${open(gone)}`);
    return out.length ? out.join('\n') : 'No headings or labelled items.';
  },
};

const findLabel = {
  name: 'find_label',
  description: 'Find a labelled item by its label ("Q5", "T2.1", or the block ID "^q5"; the label maps to the '
    + 'block ID lowercased with dots as dashes) instead of grep. Each match: "<note>:<start>-<end> ^<id>", then '
    + '"bold: <bold sentence>" when the item has one, then the item text indented by 2 spaces. Without path it '
    + 'searches the whole vault and stops at 20 matches.',
  inputSchema: {
    type: 'object',
    properties: {
      label: { type: 'string', description: 'Label such as "Q5" or "T2.1", or a block ID such as "^q5".' },
      path: { type: 'string', description: 'Note or folder, relative to the vault or absolute; default the whole vault.' },
    },
    required: ['label'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const core = ctx.core;
    const id = labelToId(needText(args, 'label'));
    if (!/^[a-z0-9-]+$/.test(id)) throw new ToolError(`not a label or block ID: ${args.label}`);
    const rels = notesUnder(ctx, optText(args, 'path'));
    const found = [];
    let more = false;
    for (const rel of rels) {
      const lines = noteLines(absOf(ctx.cfg, rel));
      for (const it of structure(lines, core).items) {
        if (it.id.toLowerCase() !== id) continue;
        if (found.length === MAX_LABEL_MATCHES) { more = true; break; }
        const block = [`${rel}:${it.start}-${it.end} ^${it.id}`];
        if (it.bold) block.push(`bold: ${it.bold}`);
        for (const l of it.text.split('\n')) block.push('  ' + l);
        found.push(block.join('\n'));
      }
      if (more) break;
    }
    if (!found.length) return `No item ^${id} found.`;
    if (more) found.push('… more matches, narrow with path');
    return found.join('\n\n');
  },
};

const search = {
  name: 'search',
  description: 'Search notes line by line instead of grep: "<note>:<line> [<heading path>] ^<block id> <line text, '
    + 'first 200 characters>" (the heading path and the block ID of the item holding the line appear when there '
    + 'are any). pattern is a case-insensitive substring, or a case-insensitive JavaScript regex with regex: true. '
    + 'links_to: "Name" finds links to that note ([[Name]], [[Name#...]], [[Name|...]], [[Name\\|...]] in a table, also with folders). With '
    + 'both, a line must match both. At most 100 lines.',
  inputSchema: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Text to find (case-insensitive).' },
      path: { type: 'string', description: 'Note or folder, relative to the vault or absolute; default the whole vault.' },
      regex: { type: 'boolean', description: 'Treat pattern as a regular expression (flag i).' },
      links_to: { type: 'string', description: 'Note name the line links to, without "[[" and ".md".' },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const core = ctx.core;
    const pattern = optText(args, 'pattern');
    const linksTo = optText(args, 'links_to').trim().replace(/\.md$/i, '');
    if (!pattern && !linksTo) throw new ToolError('give pattern, links_to, or both');
    const tests = [];
    if (pattern && args.regex === true) {
      let re;
      try { re = new RegExp(pattern, 'i'); } catch (e) { throw new ToolError(`invalid regex: ${e.message}`); }
      tests.push(l => re.test(l));
    } else if (pattern) {
      const want = pattern.toLowerCase();
      tests.push(l => l.toLowerCase().includes(want));
    }
    if (linksTo) {
      // "\|" is the alias pipe of a link inside a table row.
      const re = new RegExp('\\[\\[(?:[^\\]|#\\n]*/)?' + escapeRe(linksTo) + '(?:\\.md)?(?:\\]\\]|#|\\\\?\\|)', 'i');
      tests.push(l => re.test(l));
    }
    const rels = notesUnder(ctx, optText(args, 'path'));
    const out = [];
    let more = false;
    for (const rel of rels) {
      const lines = noteLines(absOf(ctx.cfg, rel));
      let paths = null, labelOf = null;
      for (let n = 1; n <= lines.length; n++) {
        const l = lines[n - 1];
        if (!tests.every(t => t(l))) continue;
        if (out.length === MAX_SEARCH_MATCHES) { more = true; break; }
        if (!paths) {
          // Heading paths and item ranges only for notes that match.
          paths = core.headingPaths(lines);
          labelOf = new Map();
          for (const it of structure(lines, core).items) {
            for (let k = it.start; k <= it.end; k++) if (!labelOf.has(k)) labelOf.set(k, it.id);
          }
        }
        const parts = [`${rel}:${n}`];
        const hp = cleanPath(paths[n - 1]);
        if (hp) parts.push(`[${hp}]`);
        let text = l;
        if (labelOf.has(n)) {
          parts.push('^' + labelOf.get(n));
          // The ID line: its "^id" is already printed as the label.
          if (core.blockId(l) === labelOf.get(n)) text = l.replace(/\s+\^[A-Za-z0-9-]+\s*$/, '');
        }
        parts.push(text.trim().slice(0, LINE_CHARS));
        out.push(parts.join(' '));
      }
      if (more) break;
    }
    if (!out.length) return 'No matches.';
    if (more) out.push(`… more than ${MAX_SEARCH_MATCHES} matches, narrow the search`);
    return out.join('\n');
  },
};

// One list_notes line: label, then status, date and topic from the front matter, then open threads.
function noteEntry(label, abs, core) {
  const fm = frontmatter(readText(abs));
  const parts = [label];
  for (const k of ['status', 'date', 'topic']) if (fm[k]) parts.push(`${k}: ${fm[k]}`);
  const n = openCount(abs, core);
  if (n === '?') parts.push('? open threads');
  else if (n) parts.push(`${n} open thread${n === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

const listNotes = {
  name: 'list_notes',
  description: 'List one folder instead of ls/find (not recursive): subfolders first as "<name>/", then notes as '
    + '"<name>.md · status: <s> · date: <d> · topic: <t> · <n> open threads" from the front matter and the review '
    + 'file (missing fields and 0 open threads are left out; "?" means the review file is broken). '
    + 'Open threads include resolved ones whose accepted change is not applied yet. '
    + 'With name, find notes by file name instead: every note under path, in all subfolders, whose file name '
    + 'contains name (case-insensitive), as "<path from the vault root>.md · …", at most ' + MAX_NAME_MATCHES + '.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Folder, relative to the vault or absolute; default the vault root.' },
      name: { type: 'string', description: 'Part of a note\'s file name, e.g. its title; searches all subfolders.' },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const core = ctx.core;
    const p = optText(args, 'path');
    const dir = resolveOrFail(ctx.cfg, p || '.');
    const st = statOf(dir.abs);
    if (!st || !st.isDirectory()) throw new ToolError(`no such folder: ${p}`);
    const name = optText(args, 'name').trim().replace(/\.md$/i, '').toLowerCase();
    if (name) {
      const hits = listMarkdown(ctx.cfg, dir.rel).filter(rel => path.posix.basename(rel, '.md').toLowerCase().includes(name));
      if (!hits.length) return `No notes whose name contains "${args.name.trim()}".`;
      const out = hits.slice(0, MAX_NAME_MATCHES).map(rel => noteEntry(rel, resolveNote(ctx.cfg, rel).abs, core));
      if (hits.length > MAX_NAME_MATCHES) out.push(`… ${hits.length - MAX_NAME_MATCHES} more; give a longer name or a folder.`);
      return out.join('\n');
    }
    const relOf = (name) => (dir.rel ? dir.rel + '/' + name : name);
    const folders = [], notes = [];
    for (const ent of fs.readdirSync(dir.abs, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      if (ent.isDirectory()) {
        if (!isExcluded(ctx.cfg, relOf(ent.name) + '/x')) folders.push(ent.name);
      } else if (ent.isFile() && ent.name.endsWith('.md') && !isExcluded(ctx.cfg, relOf(ent.name))) notes.push(ent.name);
    }
    const out = folders.sort().map(n => n + '/');
    for (const file of notes.sort()) out.push(noteEntry(file, path.join(dir.abs, file), core));
    return out.length ? out.join('\n') : 'Empty folder.';
  },
};

module.exports = [outline, findLabel, search, listNotes];
