// Run: node test/mcp/vault.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, run, tmpVault } = require('./helpers');
const { loadConfig } = require('../../agent/mcp/config.js');
const V = require('../../agent/mcp/vault.js');

function cfgFor(vault, extra) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mdr-cfg-')), 'config.json');
  fs.writeFileSync(f, JSON.stringify(Object.assign({ vault }, extra || {})));
  return loadConfig(f);
}

test('loadConfig fills the defaults', () => {
  const v = tmpVault({});
  const c = cfgFor(v);
  assert.strictEqual(c.vault, fs.realpathSync(v));
  assert.strictEqual(c.cacheDir, path.join(os.homedir(), '.cache/md-review-mcp'));
  assert.deepStrictEqual(c.summaryHeadings, ['Summary', 'In one minute']);
  assert.deepStrictEqual(c.exclude, ['.obsidian/**', '**/_archive/**']);
  assert.strictEqual(c.maxCards, 20);
  assert.deepStrictEqual(c.checks, []);
});

test('loadConfig expands ~, resolves relative vault, validates', () => {
  const v = tmpVault({});
  const dir = path.dirname(v);
  const f = path.join(dir, 'rel.json');
  fs.writeFileSync(f, JSON.stringify({ vault: path.basename(v), cacheDir: '~/x', move: { command: ['~/bin/mv'] } }));
  const c = loadConfig(f);
  assert.strictEqual(c.vault, fs.realpathSync(v));
  assert.strictEqual(c.cacheDir, path.join(os.homedir(), 'x'));
  assert.strictEqual(c.move.command[0], path.join(os.homedir(), 'bin/mv'));
  const g = path.join(dir, 'none.json');
  fs.writeFileSync(g, '{}');
  assert.throws(() => loadConfig(g), /vault/);
  fs.writeFileSync(g, JSON.stringify({ vault: '/nonexistent-mdr-vault' }));
  assert.throws(() => loadConfig(g), /vault/);
});

test('loadConfig resolves a relative cacheDir against the config file folder', () => {
  const v = tmpVault({});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdr-cfg-'));
  const f = path.join(dir, 'config.json');
  fs.writeFileSync(f, JSON.stringify({ vault: v, cacheDir: 'cache/mcp' }));
  assert.strictEqual(loadConfig(f).cacheDir, path.join(dir, 'cache', 'mcp'));
});

test('resolveNote accepts relative and absolute form', () => {
  const v = tmpVault({ 'a/b.md': 'x' });
  const c = cfgFor(v);
  const r1 = V.resolveNote(c, 'a/b.md');
  const r2 = V.resolveNote(c, path.join(v, 'a/b.md'));
  assert.strictEqual(r1.rel, 'a/b.md');
  assert.strictEqual(r2.rel, 'a/b.md');
  assert.strictEqual(r1.abs, r2.abs);
  assert.strictEqual(V.resolveNote(c, 'a/new.md').rel, 'a/new.md');
});

test('resolveNote refuses .. and symlinks out of the vault', () => {
  const v = tmpVault({ 'a/b.md': 'x' });
  const c = cfgFor(v);
  assert.throws(() => V.resolveNote(c, '../x.md'), /outside the vault: \.\.\/x\.md/);
  fs.symlinkSync(os.tmpdir(), path.join(v, 'link'));
  assert.throws(() => V.resolveNote(c, 'link/x.md'), /outside the vault/);
  assert.throws(() => V.resolveNote(c, 'link'), /outside the vault/);
});

test('writeAtomic leaves no temporary file', () => {
  const v = tmpVault({});
  const f = path.join(v, 'n.md');
  V.writeAtomic(f, 'hello');
  assert.strictEqual(V.readText(f), 'hello');
  V.writeAtomic(f, 'again');
  assert.strictEqual(V.readText(f), 'again');
  assert.deepStrictEqual(fs.readdirSync(v).sort(), ['.obsidian', 'n.md']);
});

test('frontmatter reads simple keys', () => {
  const fm = V.frontmatter('---\nstatus: active\ntopic: "X"\nq: \'Y\'\n---\nbody: no\n');
  assert.deepStrictEqual(fm, { status: 'active', topic: 'X', q: 'Y' });
  assert.deepStrictEqual(V.frontmatter('no front\n---\na: b\n---'), {});
});

test('listMarkdown skips excluded and is sorted', () => {
  const v = tmpVault({ 'b.md': '', 'a/z.md': '', 'a/_archive/o.md': '', '_archive/p.md': '', 'a/t.txt': '' });
  const c = cfgFor(v);
  assert.deepStrictEqual(V.listMarkdown(c, ''), ['a/z.md', 'b.md']);
  assert.deepStrictEqual(V.listMarkdown(c, 'a'), ['a/z.md']);
});

test('listMarkdown skips dot-folders and dot-files', () => {
  const v = tmpVault({ 'p/Plan.md': '', '.trash/Plan.md': '', '.git/x.md': '', 'p/.hidden.md': '', 'p/.sub/y.md': '' });
  const c = cfgFor(v, { exclude: [] });
  assert.deepStrictEqual(V.listMarkdown(c, ''), ['p/Plan.md']);
  assert.deepStrictEqual(V.findByName(c, 'Plan'), ['p/Plan.md']);
});

test('findByName is case-insensitive and accepts folder paths', () => {
  const v = tmpVault({ 'a/Foo.md': '', 'x/a/b.md': '', '_archive/Foo.md': '' });
  const c = cfgFor(v);
  assert.deepStrictEqual(V.findByName(c, 'foo'), ['a/Foo.md']);
  assert.deepStrictEqual(V.findByName(c, 'a/b'), ['x/a/b.md']);
  assert.deepStrictEqual(V.findByName(c, 'nope'), []);
});

test('matchGlob', () => {
  assert.ok(V.matchGlob('**/_archive/**', 'a/_archive/x.md'));
  assert.ok(V.matchGlob('**/_archive/**', '_archive/x.md'));
  assert.ok(V.matchGlob('projects/**/*.md', 'projects/x.md'));
  assert.ok(V.matchGlob('projects/**/*.md', 'projects/a/b.md'));
  assert.ok(!V.matchGlob('projects/**/*.md', 'other/x.md'));
  assert.ok(!V.matchGlob('*.md', 'a/x.md'));
  assert.ok(V.matchGlob('a?.md', 'ab.md'));
});

run();
