// Run: node test/mcp/commands.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run, tmpVault } = require('./helpers');
const { createServer } = require('../../agent/mcp/protocol.js');
const core = require('../../dist/core.js');
const tools = require('../../agent/mcp/tools/commands.js');
const { runCommand, runChecks } = require('../../agent/mcp/checks.js');

const SCRIPTS = {
  // Writes one argument per line to args.txt in the working folder.
  'bin/move.sh': '#!/bin/sh\nprintf "%s\\n" "$@" > args.txt\necho "moved it"\n',
  'bin/move-fail.sh': '#!/bin/sh\necho "cannot move: $1"\nexit 3\n',
  'bin/move-quiet.sh': '#!/bin/sh\nexit 0\n',
  // Writes the note path into <outDir>/diagrams.png.
  'bin/render.sh': '#!/bin/sh\nprintf "%s" "$1" > "$2/diagrams.png"\necho "rendered 2 diagrams"\n',
  'bin/render-none.sh': '#!/bin/sh\necho "no diagrams"\nexit 4\n',
  'bin/gaps.sh': '#!/bin/sh\nprintf "a\\n\\n  \\nb\\n"\nexit 1\n',
};

function setup(extra) {
  const files = Object.assign({ 'notes/plan.md': '# Plan\n\nText.\n', 'archive/.keep': '' }, SCRIPTS);
  const dir = fs.realpathSync(tmpVault(files));
  for (const s of Object.keys(SCRIPTS)) fs.chmodSync(path.join(dir, s), 0o755);
  const bin = (name) => path.join(dir, 'bin', name);
  const cfg = Object.assign({ vault: dir, cacheDir: path.join(dir, '.cache'), summaryHeadings: ['Summary'], exclude: ['.obsidian/**'], maxCards: 20, checks: [] },
    typeof extra === 'function' ? extra(bin) : extra || {});
  const srv = createServer({ name: 'md-review', version: '0', tools, ctx: { cfg, core } });
  return { dir, cfg, srv, bin, note: path.join(dir, 'notes', 'plan.md') };
}

async function call(srv, name, args) {
  const r = await srv.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  return r.result;
}
async function ok(srv, name, args) {
  const r = await call(srv, name, args);
  assert.ok(!r.isError, 'unexpected error: ' + r.content[0].text);
  return r.content[0].text;
}
async function err(srv, name, args) {
  const r = await call(srv, name, args);
  assert.strictEqual(r.isError, true, 'expected an error, got: ' + r.content[0].text);
  return r.content[0].text;
}
const argsTxt = (dir) => fs.readFileSync(path.join(dir, 'args.txt'), 'utf8');

test('move_note and render_diagrams are exported and registered in the index', () => {
  assert.deepStrictEqual(tools.map(t => t.name), ['move_note', 'render_diagrams']);
  const all = [].concat(...require('../../agent/mcp/tools/index.js'));
  for (const n of ['move_note', 'render_diagrams']) assert.ok(all.some(t => t.name === n), n);
});

// ---------- move_note ----------

test('move_note passes {source}, {destination} and {name} in order and runs in the vault folder', async () => {
  const { srv, dir, note } = setup((bin) => ({ move: { command: [bin('move.sh'), '{source}', 'to={destination}'], renameArgs: ['--rename', '{name}'] } }));
  const out = await ok(srv, 'move_note', { path: 'notes/plan.md', to: 'archive', name: 'Old plan' });
  assert.strictEqual(argsTxt(dir), `${note}\nto=${path.join(dir, 'archive')}\n--rename\nOld plan\n`);
  assert.strictEqual(out, 'Moved notes/plan.md to archive\nmoved it');
});

test('move_note without name leaves renameArgs out; an absolute destination works', async () => {
  const { srv, dir, note } = setup((bin) => ({ move: { command: [bin('move.sh'), '{source}', '{destination}'], renameArgs: ['--rename', '{name}'] } }));
  await ok(srv, 'move_note', { path: note, to: path.join(dir, 'archive') });
  assert.strictEqual(argsTxt(dir), `${note}\n${path.join(dir, 'archive')}\n`);
});

test('a placeholder inside a substituted value is not substituted again', async () => {
  const { srv, dir, note } = setup((bin) => ({ move: { command: [bin('move.sh'), '{source}|{destination}'], renameArgs: ['{name}'] } }));
  await ok(srv, 'move_note', { path: 'notes/plan.md', to: 'archive', name: '{source} $& $1' });
  assert.strictEqual(argsTxt(dir), `${note}|${path.join(dir, 'archive')}\n{source} $& $1\n`);
});

test('move_note with a quiet command reports only the move', async () => {
  const { srv } = setup((bin) => ({ move: { command: [bin('move-quiet.sh'), '{source}', '{destination}'] } }));
  assert.strictEqual(await ok(srv, 'move_note', { path: 'notes/plan.md', to: '.' }), 'Moved notes/plan.md to .');
});

test('without move in the configuration move_note returns isError (D4)', async () => {
  const { srv, note } = setup();
  const text = await err(srv, 'move_note', { path: 'notes/plan.md', to: 'archive' });
  assert.ok(/"move"/.test(text) && /review\.json/.test(text) && /links/.test(text), text);
  assert.ok(fs.existsSync(note));
});

test('a failing move command returns isError with the exit code and output', async () => {
  const { srv, note } = setup((bin) => ({ move: { command: [bin('move-fail.sh'), '{source}', '{destination}'] } }));
  const text = await err(srv, 'move_note', { path: 'notes/plan.md', to: 'archive' });
  assert.ok(text.includes('exit 3'), text);
  assert.ok(text.includes(`cannot move: ${note}`), text);
});

test('move_note refuses a destination outside the vault, a missing note and a name without renameArgs', async () => {
  const { srv, dir } = setup((bin) => ({ move: { command: [bin('move.sh'), '{source}', '{destination}'] } }));
  assert.ok(/outside the vault/.test(await err(srv, 'move_note', { path: 'notes/plan.md', to: '../elsewhere' })));
  assert.ok(/outside the vault/.test(await err(srv, 'move_note', { path: 'notes/plan.md', to: path.dirname(dir) })));
  assert.ok(/no such note/.test(await err(srv, 'move_note', { path: 'notes/none.md', to: 'archive' })));
  assert.ok(/renameArgs/.test(await err(srv, 'move_note', { path: 'notes/plan.md', to: 'archive', name: 'X' })));
  assert.ok(/to is required/.test(await err(srv, 'move_note', { path: 'notes/plan.md' })));
  assert.ok(!fs.existsSync(path.join(dir, 'args.txt')), 'the command never ran');
});

test('move_note refuses a name that is not a plain file name', async () => {
  const { srv, dir } = setup((bin) => ({ move: { command: [bin('move.sh'), '{source}', '{destination}'], renameArgs: ['--rename', '{name}'] } }));
  for (const name of ['../../../tmp/x', 'sub/x', 'a\\b', 'a\u0000b', '.', '..']) {
    assert.ok(/plain file name/.test(await err(srv, 'move_note', { path: 'notes/plan.md', to: 'archive', name })), JSON.stringify(name));
  }
  for (const name of ['-rf', '--force', '-']) {
    assert.ok(/start with "-"/.test(await err(srv, 'move_note', { path: 'notes/plan.md', to: 'archive', name })), JSON.stringify(name));
  }
  assert.ok(!fs.existsSync(path.join(dir, 'args.txt')), 'the command never ran');
});

// ---------- render_diagrams ----------

test('render_diagrams returns the output and the PNG path the command wrote', async () => {
  const { srv, cfg, note } = setup((bin) => ({ render: { command: [bin('render.sh'), '{note}', '{outDir}'] } }));
  const out = await ok(srv, 'render_diagrams', { path: 'notes/plan.md' });
  const lines = out.split('\n');
  assert.strictEqual(lines[0], 'PASS render');
  assert.strictEqual(lines[1], 'rendered 2 diagrams');
  const m = /^PNG: (.+)$/.exec(lines[2]);
  assert.ok(m, out);
  assert.strictEqual(path.dirname(path.dirname(m[1])), path.join(cfg.cacheDir, 'renders'));
  assert.ok(path.basename(path.dirname(m[1])).startsWith('r-'));
  assert.strictEqual(fs.readFileSync(m[1], 'utf8'), note);
  // A second render gets a new folder.
  const again = await ok(srv, 'render_diagrams', { path: 'notes/plan.md' });
  assert.notStrictEqual(/PNG: (.+)/.exec(again)[1], m[1]);
});

test('a failing render shows FAIL with the exit code and no PNG line', async () => {
  const { srv } = setup((bin) => ({ render: { command: [bin('render-none.sh'), '{note}', '{outDir}'] } }));
  const out = await ok(srv, 'render_diagrams', { path: 'notes/plan.md' });
  assert.strictEqual(out, 'FAIL render (exit 4)\nno diagrams');
});

test('without render in the configuration render_diagrams returns isError', async () => {
  const { srv } = setup();
  assert.ok(/"render"/.test(await err(srv, 'render_diagrams', { path: 'notes/plan.md' })));
});

test('render_diagrams refuses a missing note', async () => {
  const { srv } = setup((bin) => ({ render: { command: [bin('render.sh'), '{note}', '{outDir}'] } }));
  assert.ok(/no such note/.test(await err(srv, 'render_diagrams', { path: 'notes/none.md' })));
});

// ---------- runCommand and runChecks ----------

test('runCommand keeps at most 4000 characters of a 1 MB output and lets the child finish', async () => {
  const { dir } = setup();
  const script = 'process.stdout.write("x".repeat(1 << 20)); require("fs").writeFileSync("done.txt", "1")';
  const r = await runCommand([process.execPath, '-e', script], { cwd: dir, timeoutMs: 10000 });
  assert.strictEqual(r.code, 0);
  assert.ok(r.output.length <= 4000, String(r.output.length));
  assert.strictEqual(r.output, 'x'.repeat(4000));
  assert.ok(fs.existsSync(path.join(dir, 'done.txt')), 'the child ran to the end');
});

test('runCommand does not split a surrogate pair at the cut', async () => {
  const { dir } = setup();
  const script = 'process.stdout.write("a".repeat(3999) + "\\u{1F600}" + "b".repeat(100))';
  const r = await runCommand([process.execPath, '-e', script], { cwd: dir, timeoutMs: 10000 });
  assert.strictEqual(r.output, 'a'.repeat(3999));
});

test('runCommand gives the command no standard input', async () => {
  const { dir } = setup();
  const r = await runCommand([process.execPath, '-e', 'process.stdin.resume(); process.stdin.on("end", () => console.log("eof"))'], { cwd: dir, timeoutMs: 5000 });
  assert.deepStrictEqual(r, { code: 0, output: 'eof\n' });
});

test('runChecks indents output lines without trailing spaces on empty or blank lines', async () => {
  const { cfg, bin, note } = setup();
  const out = await runChecks(Object.assign({}, cfg, { checks: [{ name: 'gaps', when: '**/*.md', command: [bin('gaps.sh')] }] }), 'notes/plan.md', note);
  assert.strictEqual(out, 'Checks:\nFAIL gaps (exit 1)\n  a\n\n\n  b');
});

run();
