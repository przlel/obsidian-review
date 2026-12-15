// Block record: what the agent saw of each labelled item at its last read_note, so the next read can
// warn about a thread whose item changed while the thread got no agent reply (answered silently).
// Only read_note updates the record (D2); a warned block keeps its old hash and read time, so the
// warning repeats.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const core = require(path.join(__dirname, '..', '..', 'dist', 'core.js'));
const { writeAtomic } = require('./vault');
const { itemAt } = require('./labels');

const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');
const splitLines = (text) => String(text).replace(/\r/g, '').split('\n');
// Milliseconds of an ISO time, 0 for a missing or bad one (as timeOf in core.js). Sidecars have several
// writers, so times may carry an offset or no milliseconds; string comparison would mis-order them.
function timeOf(iso) { const t = Date.parse(iso || ''); return isNaN(t) ? 0 : t; }

// blocks(text) -> { [id]: { start, line, hash } } for every line with a block ID after the front
// matter; start..line are the labelled item's lines, hash = SHA-1 of its text. A duplicate ID keeps the first.
function blocks(text) {
  const lines = splitLines(text);
  const body = core.bodyStart(lines);
  const out = {};
  for (let n = body; n <= lines.length; n++) {
    const id = core.blockId(lines[n - 1]);
    if (!id || out[id]) continue;
    const it = itemAt(lines, n, body);
    out[id] = { start: it.start, line: n, hash: sha1(it.text) };
  }
  return out;
}

function recordFile(cfg, abs) { return path.join(cfg.cacheDir, 'records', sha1(abs) + '.json'); }

const isEntry = (e) => !!e && typeof e === 'object' && typeof e.hash === 'string' && typeof e.at === 'string';

// The saved record { blocks: { [id]: { hash, at } } }, or null when there is none. A missing file (or a
// cache path that is not a folder) is no record; an unreadable or broken file is logged on stderr and
// counts as no record, so save() overwrites it.
function loadRecord(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    console.error(`md-review-mcp: block record ${file} is broken (${e.message}); it will be overwritten`);
    return null;
  }
  let rec = null;
  try { rec = JSON.parse(text); } catch (e) { /* broken */ }
  const ok = rec && typeof rec === 'object' && rec.blocks && typeof rec.blocks === 'object' && !Array.isArray(rec.blocks)
    && Object.values(rec.blocks).every(isEntry);
  if (!ok) {
    console.error(`md-review-mcp: block record ${file} is broken (not {"blocks": {id: {hash, at}}}); it will be overwritten`);
    return null;
  }
  return rec;
}

function warningText(id, at, threadId) {
  return `⚠ Block ^${id} changed since your read at ${at}, and thread ${threadId} has no agent reply since. `
    + 'Answer it with reply_thread, or say why no answer is needed.';
}

// checkRecord(cfg, abs, text, data, shown?) -> { warnings, save() }. data may be null; shown =
// { from, to } (1-based, inclusive), the whole note when omitted. A changed block warns once per
// thread whose resolved range overlaps the block's item lines, that is not resolved, and that has no
// agent message later than the block's recorded read time. Warnings cover the whole note; save()
// records the shown blocks only (blocks outside keep their old entry, warned blocks too, D2).
function checkRecord(cfg, abs, text, data, shown) {
  const file = recordFile(cfg, abs);
  const rec = loadRecord(file);
  const now = blocks(text);
  const warnings = [];
  const warned = new Set();

  if (rec) {
    const resolved = data && Array.isArray(data.comments) ? core.resolveAll(data, splitLines(text).join('\n')) : [];
    const ids = Object.keys(now).sort((a, b) => now[a].line - now[b].line);
    for (const id of ids) {
      const old = rec.blocks[id];
      if (!old || old.hash === now[id].hash) continue;
      const { start, line } = now[id];
      for (const { c, r } of resolved) {
        if (r.status === 'outdated' || r.end < start || r.start > line) continue;
        if (c.state === 'resolved') continue;
        if (c.thread.some(m => core.isAgent(m) && timeOf(m.at) > timeOf(old.at))) continue;
        warnings.push(warningText(id, old.at, c.id));
        warned.add(id);
      }
    }
  }

  function save() {
    const from = shown && shown.from !== undefined ? shown.from : 1;
    const to = shown && shown.to !== undefined ? shown.to : Infinity;
    const at = core.nowIso();
    const next = Object.assign({}, rec ? rec.blocks : {});
    for (const [id, b] of Object.entries(now)) {
      if (b.line < from || b.line > to) continue;
      if (warned.has(id)) continue;
      next[id] = { hash: b.hash, at };
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeAtomic(file, JSON.stringify({ blocks: next }, null, 2) + '\n');
  }

  return { warnings, save };
}

module.exports = { blocks, checkRecord };
