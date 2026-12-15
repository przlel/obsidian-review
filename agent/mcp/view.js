// Numbered view of a note with its review threads under the lines they comment on.
const path = require('path');
const core = require(path.join(__dirname, '..', '..', 'dist', 'core.js'));
const { ToolError } = require('./protocol');

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;
const OUTLINE_OPEN = '<metadata id="outline"><![CDATA[';
const OUTLINE_CLOSE = ']]></metadata>';
const GONE_TITLE = 'Threads whose text is gone';

// Lines as the plugin sees them (no "\r"); `shown` drops the empty piece after a final newline.
function splitNote(text) {
  const lines = String(text).replace(/\r/g, '').split('\n');
  const shown = lines.length > 1 && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
  return { lines, shown };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Headings outside fenced code: [{ line (1-based), level, path }].
function headings(lines) {
  const paths = core.headingPaths(lines);
  const out = [];
  let fence = false;
  lines.forEach((l, i) => {
    if (FENCE.test(l)) { fence = !fence; return; }
    const m = !fence && HEADING.exec(l);
    if (m) out.push({ line: i + 1, level: m[1].length, path: paths[i] });
  });
  return out;
}

// sectionRange(text, name) -> { from, to }: the first heading whose text equals `name`
// or whose path ends with it (case-insensitive), up to the next heading of the same or
// a higher level.
function sectionRange(text, name) {
  const { lines, shown } = splitNote(text);
  // A heading's block ID ("## Notes ^notes") is not part of its name.
  const hs = headings(lines.slice(0, shown)).map(h => Object.assign(h, { path: h.path.replace(/\s+\^[A-Za-z0-9-]+(?= > |$)/g, '') }));
  const want = String(name).trim().replace(/\s*>\s*/g, ' > ').toLowerCase();
  const i = hs.findIndex(h => { const p = h.path.toLowerCase(); return p === want || p.endsWith(' > ' + want); });
  if (i < 0) {
    const list = hs.slice(0, 10).map(h => h.path).join('; ');
    throw new ToolError(`no section "${name}"; headings: ${list || '(none)'}${hs.length > 10 ? '; …' : ''}`);
  }
  const next = hs.slice(i + 1).find(h => h.level <= hs[i].level);
  return { from: hs[i].line, to: next ? next.line - 1 : shown };
}

// SVG blocks outside fenced code: [{ a, b }] (1-based, inclusive). An unclosed <svg> is no block.
function svgBlocks(lines, shown) {
  const blocks = [];
  let fence = false;
  for (let i = 0; i < shown; i++) {
    if (FENCE.test(lines[i])) { fence = !fence; continue; }
    if (fence || !/^\s*<svg/.test(lines[i])) continue;
    let j = i;
    while (j < shown && !lines[j].includes('</svg>')) j++;
    if (j === shown) continue;
    blocks.push({ a: i + 1, b: j + 1 });
    i = j;
  }
  return blocks;
}

function svgSummary(lines, blk) {
  const body = lines.slice(blk.a - 1, blk.b);
  const open = body.findIndex(l => l.includes(OUTLINE_OPEN));
  const close = open < 0 ? -1 : body.findIndex((l, k) => k > open && l.includes(OUTLINE_CLOSE));
  if (close < 0) return [`${blk.a}-${blk.b}\t[SVG, no outline, ${body.join('\n').length} characters; use svg: "full"]`];
  return [`${blk.a}-${blk.b}\t[SVG replaced by its outline]`, ...body.slice(open + 1, close)];
}

function lowerFirst(s) { return s ? s[0].toLowerCase() + s.slice(1) : s; }

// The thread's next step, as the plugin shows it ("Waiting for agent"). core.nextStep reads the
// last message on the agent's turn; a hand-written open thread may have none.
function stepText(coreFns, c) {
  return c.thread.length || coreFns.turnOf(c) !== 'agent' ? coreFns.nextStep(c, 'agent') : 'Waiting for agent';
}

function threadBlock(c) {
  const step = stepText(core, c);
  const out = [`    ┌ thread ${c.id} · ${c.state} · ${lowerFirst(step)} · ${plural(c.thread.length, 'message')}`];
  for (const m of c.thread) {
    const who = [m.author];
    if (m.kind) who.push(m.kind);
    if (m.verdict) who.push(`[${m.verdict}]`);
    if (m.at) who.push(String(m.at).slice(0, 10));
    const text = String(m.text || '').replace(/\r/g, '').split('\n');
    out.push(`    │ ${who.join(' ')}:` + (text[0] ? ' ' + text[0] : ''));
    for (const l of text.slice(1)) out.push(l ? `    │ ${l}` : '    │');
  }
  out.push('    └');
  return out;
}

function wantThread(c, mode) {
  if (mode === 'none') return false;
  if (mode === 'all') return true;
  return c.state !== 'resolved' || core.pendingApply(c);
}

// renderView(text, data, { from, to, svg, threads, rel }) -> string.
// svg: "outline" (default) | "full"; threads: "open" (default) | "all" | "none".
// With `rel`, the view starts with "<rel> · <n> lines · <k> threads shown", plus " · turn <agent|user>"
// when the note has a review file.
function renderView(text, data, opts) {
  const o = opts || {};
  const { lines, shown } = splitNote(text);
  const from = Math.max(1, Math.min(o.from || 1, shown));
  const to = Math.max(from, Math.min(o.to || shown, shown));
  const outline = o.svg !== 'full';
  const blocks = outline ? svgBlocks(lines, shown) : [];
  const blockAt = new Map();
  for (const blk of blocks) for (let n = blk.a; n <= blk.b; n++) blockAt.set(n, blk);

  const at = new Map(), gone = [];
  if (data && Array.isArray(data.comments)) {
    const clean = lines.join('\n');
    for (const { c, r } of core.resolveAll(data, clean)) {
      if (!wantThread(c, o.threads || 'open')) continue;
      if (r.status === 'outdated') { gone.push(c); continue; }
      // Anchors resolve on the full split; the empty line after a final newline is not
      // shown, so a thread anchored there prints after the last shown line.
      const end = Math.min(r.end, shown);
      if (end < from || end > to) continue;
      if (!at.has(end)) at.set(end, []);
      at.get(end).push(c);
    }
  }

  const out = [];
  let shownThreads = 0;
  const threadsAt = (n) => {
    for (const c of at.get(n) || []) { out.push(...threadBlock(c)); shownThreads++; }
  };
  for (let n = from; n <= to; n++) {
    const blk = blockAt.get(n);
    if (blk) {
      out.push(...svgSummary(lines, blk));
      for (let k = n; k <= Math.min(blk.b, to); k++) threadsAt(k);
      n = blk.b;
      continue;
    }
    out.push(`${n}\t${lines[n - 1]}`);
    threadsAt(n);
  }
  if (gone.length) {
    out.push(GONE_TITLE);
    for (const c of gone) {
      const a = c.anchor || {};
      out.push(`    was at line ${a.lineHint || '?'}` + (a.section ? `, section "${a.section}"` : '') + ':');
      for (const l of String(a.quote || '').split('\n')) out.push(`    > ${l}`);
      out.push(...threadBlock(c));
      shownThreads++;
    }
  }
  if (o.rel !== undefined) {
    const turn = data ? ` · turn ${data.turn === 'agent' ? 'agent' : 'user'}` : '';
    out.unshift(`${o.rel} · ${plural(shown, 'line')} · ${shownThreads} ${shownThreads === 1 ? 'thread' : 'threads'} shown${turn}`);
  }
  return out.join('\n');
}

module.exports = { renderView, sectionRange, splitNote, stepText };
