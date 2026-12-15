// Vault paths, safe reads and writes, note lookup.
const fs = require('fs');
const path = require('path');

// Glob -> RegExp: `**/` zero or more folders, `*` within one segment, `?` one char.
function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$');
}

function matchGlob(glob, rel) { return globToRegExp(glob).test(rel); }

function isExcluded(cfg, rel) { return cfg.exclude.some(g => matchGlob(g, rel)); }

// Real path of the deepest existing ancestor, with the missing tail appended.
function realpathLoose(abs) {
  let cur = abs;
  const tail = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...tail.reverse()); } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

// resolveNote(cfg, p) -> { abs, rel }. Works for paths that do not exist yet.
function resolveNote(cfg, p) {
  const root = fs.realpathSync(cfg.vault);
  const joined = path.isAbsolute(p) ? path.normalize(p) : path.join(root, p);
  const abs = realpathLoose(joined);
  const rel = path.relative(root, abs);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error(`outside the vault: ${p}`);
  return { abs, rel: rel.split(path.sep).join('/') };
}

function readText(abs) { return fs.readFileSync(abs, 'utf8'); }

// Writes to a temporary file in the same folder, then renames.
function writeAtomic(abs, text) {
  const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, abs);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
    throw e;
  }
}

// Simple `key: value` lines between the opening and closing `---`.
function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!m) return {};
  const out = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*?)\s*$/.exec(line);
    if (!kv) continue;
    let v = kv[2];
    if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) v = v.slice(1, -1);
    out[kv[1]] = v;
  }
  return out;
}

// Recursive, vault-relative, `/`-separated, sorted; excluded paths and dot-entries
// (`.trash/`, `.git/`, hidden files) skipped.
function listMarkdown(cfg, relDir) {
  const base = resolveNote(cfg, relDir || '.');
  const out = [];
  const walk = (absDir, relPath) => {
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const rel = relPath ? relPath + '/' + ent.name : ent.name;
      if (ent.isDirectory()) {
        if (!isExcluded(cfg, rel + '/x')) walk(path.join(absDir, ent.name), rel);
      } else if (ent.isFile() && ent.name.endsWith('.md') && !isExcluded(cfg, rel)) out.push(rel);
    }
  };
  walk(base.abs, base.rel === '' ? '' : base.rel);
  return out.sort();
}

// Obsidian-style lookup: file base name without `.md`, case-insensitive; a name with folders matches a path suffix.
// `rels` is an optional listMarkdown(cfg, '') result, so several lookups list the vault once.
function findByName(cfg, name, rels) {
  const want = name.replace(/\.md$/i, '').toLowerCase();
  return (rels || listMarkdown(cfg, '')).filter(rel => {
    const noExt = rel.slice(0, -3).toLowerCase();
    return noExt === want || noExt.endsWith('/' + want);
  });
}

module.exports = { resolveNote, readText, writeAtomic, frontmatter, listMarkdown, findByName, matchGlob, isExcluded };
