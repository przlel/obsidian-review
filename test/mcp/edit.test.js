// Run: node test/mcp/edit.test.js   (needs dist/core.js: ./build.sh)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run, tmpVault } = require('./helpers');
const { createServer } = require('../../agent/mcp/protocol.js');
const core = require('../../dist/core.js');
const tools = require('../../agent/mcp/tools/edit.js');
const { runCommand, runChecks } = require('../../agent/mcp/checks.js');

const NOTE = [
  '# Plan',                           // 1
  '',                                 // 2
  '## Questions',                     // 3
  '',                                 // 4
  '- Q4: which format? ^q4',          // 5
  '- Q5: which cache? ^q5',           // 6
  '- Q6: no block id here.',          // 7
  '',                                 // 8
  '## Notes',                         // 9
  '',                                 // 10
  'Plain text.',                      // 11
].join('\n') + '\n';

function anchor(lines, n, section) {
  return { lineHint: n, lineCount: 1, quote: lines[n - 1], prefix: lines[n - 2] || '', suffix: lines[n] || '', section };
}
const user = (id, text) => ({ id, author: 'user', at: '2026-12-09T10:00:00.000Z', text });
const json = (d) => JSON.stringify(d, null, 2) + '\n';

function planSidecar() {
  const L = NOTE.split('\n');
  return {
    version: 1, turn: 'agent', note: 'notes/plan.md',
    comments: [
      { id: 'c_q5', createdAt: '2026-12-09T10:00:00.000Z', state: 'open', anchor: anchor(L, 6, 'Plan > Questions'),
        thread: [user('m_1', 'Which cache?')] },
      { id: 'c_txt', createdAt: '2026-12-09T10:00:00.000Z', state: 'open', anchor: anchor(L, 11, 'Plan > Notes'),
        thread: [user('m_2', 'Shorter?')] },
    ],
  };
}

const SCRIPTS = {
  'bin/fail.sh': '#!/bin/sh\necho "bad: $1"\necho "on stderr" >&2\nexit 1\n',
  'bin/pass.sh': '#!/bin/sh\necho "fine"\nexit 0\n',
  'bin/mark.sh': '#!/bin/sh\ntouch "$1"\nexit 0\n',
  'bin/args.sh': '#!/bin/sh\nprintf "%s\\n" "$@" > args.txt\n',
  'bin/slow.sh': '#!/bin/sh\nsleep 5\n',
  'bin/loud.sh': '#!/bin/sh\ni=0\nwhile [ $i -lt 1000 ]; do echo "0123456789"; i=$((i+1)); done\nexit 2\n',
};

function setup(opts) {
  opts = opts || {};
  const files = Object.assign({ 'notes/plan.md': NOTE, 'notes/plain.md': 'One.\nTwo.\n' }, SCRIPTS, opts.files || {});
  if (opts.sidecar !== false) files['notes/plan.review.json'] = json(planSidecar());
  const dir = fs.realpathSync(tmpVault(files));
  for (const s of Object.keys(SCRIPTS)) fs.chmodSync(path.join(dir, s), 0o755);
  const checks = (opts.checks || []).map(c => Object.assign({}, c, { command: [path.join(dir, c.command[0])].concat(c.command.slice(1)) }));
  const cfg = { vault: dir, cacheDir: path.join(dir, '.cache'), summaryHeadings: ['Summary'], exclude: ['.obsidian/**'], maxCards: 20, checks };
  const srv = createServer({ name: 'md-review', version: '0', tools, ctx: { cfg, core } });
  return {
    dir, cfg, srv,
    note: path.join(dir, 'notes', 'plan.md'),
    sidecarFile: path.join(dir, 'notes', 'plan.review.json'),
  };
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
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const thread = (file, id) => readJson(file).comments.find(c => c.id === id);

test('edit_note and write_note are exported and registered in the index', () => {
  assert.deepStrictEqual(tools.map(t => t.name), ['edit_note', 'write_note']);
  const all = [].concat(...require('../../agent/mcp/tools/index.js'));
  for (const n of ['edit_note', 'write_note']) assert.ok(all.some(t => t.name === n), n);
});

// ---------- edit_note: exact replacements (D1) ----------

test('an old text found twice fails and leaves the file unchanged', async () => {
  const { srv, note } = setup();
  const before = fs.readFileSync(note);
  const msg = await err(srv, 'edit_note', { path: 'notes/plan.md', edits: [{ old: 'which', new: 'what' }] });
  assert.ok(/edits\[0\]/.test(msg) && /2 times/.test(msg), msg);
  assert.ok(fs.readFileSync(note).equals(before));
});

test('an old text not found fails with count 0', async () => {
  const { srv, note } = setup();
  const before = fs.readFileSync(note);
  const msg = await err(srv, 'edit_note', { path: 'notes/plan.md', edits: [{ old: 'nowhere', new: 'x' }] });
  assert.ok(/edits\[0\]/.test(msg) && /0 times/.test(msg), msg);
  assert.ok(fs.readFileSync(note).equals(before));
});

test('two edits apply in order, the second on the text of the first', async () => {
  const { srv, note } = setup();
  await ok(srv, 'edit_note', { path: 'notes/plan.md', edits: [
    { old: 'Plain text.', new: 'Plain text. Step one.' },
    { old: 'Step one.', new: 'Step two.' },
  ] });
  assert.ok(fs.readFileSync(note, 'utf8').includes('\nPlain text. Step two.\n'));
});

test('a failing later edit writes nothing (all or none)', async () => {
  const { srv, note } = setup();
  const before = fs.readFileSync(note);
  const msg = await err(srv, 'edit_note', { path: 'notes/plan.md', edits: [
    { old: 'Plain text.', new: 'Changed.' },
    { old: 'Plain text.', new: 'Again.' },
  ] });
  assert.ok(/edits\[1\]/.test(msg) && /0 times/.test(msg), msg);
  assert.ok(fs.readFileSync(note).equals(before));
});

test('new text with $&, $1, a backtick, an emoji and Polish letters lands byte for byte', async () => {
  const { srv, note } = setup();
  const repl = 'Cost $& and $1 and $$ and `code` 🙂 ąęłż ĄĘŁŻ';
  await ok(srv, 'edit_note', { path: 'notes/plan.md', edits: [{ old: 'Plain text.', new: repl }] });
  const want = Buffer.from(NOTE.replace('Plain text.', () => repl), 'utf8');
  assert.ok(fs.readFileSync(note).equals(want), fs.readFileSync(note, 'utf8'));
});

test('a note with \\r\\n line endings is refused, naming its path (D7)', async () => {
  const { srv, dir } = setup({ files: { 'notes/win.md': 'One.\r\nTwo.\r\n' } });
  const file = path.join(dir, 'notes', 'win.md');
  const before = fs.readFileSync(file);
  const msg = await err(srv, 'edit_note', { path: 'notes/win.md', edits: [{ old: 'One.', new: 'Uno.' }] });
  assert.ok(msg.includes('notes/win.md') && /\\r\\n/.test(msg), msg);
  assert.ok(fs.readFileSync(file).equals(before));
});

test('an edit that would create \\r\\n line endings is refused and writes nothing (D7)', async () => {
  const { srv, note } = setup();
  const before = fs.readFileSync(note);
  const msg = await err(srv, 'edit_note', { path: 'notes/plan.md', edits: [{ old: 'Plain text.', new: 'Plain text.\r' }] });
  assert.ok(msg.includes('notes/plan.md') && /\\r\\n/.test(msg), msg);
  assert.ok(fs.readFileSync(note).equals(before));
  assert.ok(/\\r\\n/.test(await err(srv, 'write_note', { path: 'notes/plan.md', content: 'One.\r\nTwo.\n', overwrite: true })));
  assert.ok(fs.readFileSync(note).equals(before));
});

test('empty edits, an empty old text and a missing note are refused', async () => {
  const { srv } = setup();
  assert.ok(/edits/.test(await err(srv, 'edit_note', { path: 'notes/plan.md', edits: [] })));
  assert.ok(/edits\[0\]/.test(await err(srv, 'edit_note', { path: 'notes/plan.md', edits: [{ old: '', new: 'x' }] })));
  assert.ok(/no such note/.test(await err(srv, 'edit_note', { path: 'notes/none.md', edits: [{ old: 'a', new: 'b' }] })));
  assert.ok(/outside the vault/.test(await err(srv, 'edit_note', { path: '../x.md', edits: [{ old: 'a', new: 'b' }] })));
});

test('edit_note and write_note refuse ../, a symlinked folder out of the vault and a review file, writing nothing', async () => {
  const { srv, dir, sidecarFile } = setup();
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(require('os').tmpdir(), 'mdr-outside-')));
  fs.writeFileSync(path.join(outside, 'x.md'), 'a\n');
  fs.symlinkSync(outside, path.join(dir, 'link'));
  const up = path.basename(dir) + '-up.md';
  fs.writeFileSync(path.join(dir, '..', up), 'a\n');
  const sideBefore = fs.readFileSync(sidecarFile);

  const edit = (p) => err(srv, 'edit_note', { path: p, edits: [{ old: 'a', new: 'b' }] });
  const write = (p) => err(srv, 'write_note', { path: p, content: 'b\n', overwrite: true });
  for (const call of [edit, write]) {
    assert.ok(/outside the vault/.test(await call('../' + up)));
    assert.ok(/outside the vault/.test(await call('link/x.md')));
    assert.ok(/review file/.test(await call('notes/plan.review.json')));
  }
  assert.ok(/outside the vault/.test(await err(srv, 'write_note', { path: 'link/new.md', content: 'b\n' })));
  assert.ok(/review file/.test(await err(srv, 'write_note', { path: 'notes/new.review.json', content: '{}\n' })));

  assert.strictEqual(fs.readFileSync(path.join(dir, '..', up), 'utf8'), 'a\n');
  assert.deepStrictEqual(fs.readdirSync(outside), ['x.md']);
  assert.strictEqual(fs.readFileSync(path.join(outside, 'x.md'), 'utf8'), 'a\n');
  assert.ok(fs.readFileSync(sidecarFile).equals(sideBefore));
  assert.ok(!fs.existsSync(path.join(dir, 'notes', 'new.review.json')));
  fs.unlinkSync(path.join(dir, '..', up));
});

// ---------- touched threads ----------

test('an edit inside a thread\'s lines lists that thread as touched', async () => {
  const { srv } = setup();
  const out = await ok(srv, 'edit_note', { path: 'notes/plan.md', edits: [{ old: 'which cache?', new: 'which cache, and why?' }] });
  assert.strictEqual(out, [
    'Edited notes/plan.md: line 6',
    'Touched threads:',
    '  c_q5 on line 6 (^q5) · waiting for agent — answer it with reply_thread',
    'Checks: none for this note.',
  ].join('\n'));
});

test('an edit elsewhere lists no touched thread', async () => {
  const { srv } = setup();
  const out = await ok(srv, 'edit_note', { path: 'notes/plan.md', edits: [{ old: '- Q4: which format?', new: '- Q4: which file format?' }] });
  assert.ok(out.startsWith('Edited notes/plan.md: line 5\nTouched threads: none\n'), out);
});

test('edits away from threads move their lineHint and section, in one write', async () => {
  const { srv, sidecarFile } = setup();
  const out = await ok(srv, 'edit_note', { path: 'notes/plan.md', edits: [
    { old: '# Plan\n', new: '# Plan\n\nIntro one.\nIntro two.\n' },
    { old: '## Notes\n', new: '## Notes and links\n' },
  ] });
  assert.ok(/^Edited notes\/plan\.md: lines (2-4|3-5), 12\nTouched threads: none\n/.test(out), out);
  const q5 = thread(sidecarFile, 'c_q5'), txt = thread(sidecarFile, 'c_txt');
  assert.strictEqual(q5.anchor.lineHint, 9);
  assert.strictEqual(q5.anchor.section, 'Plan > Questions');
  assert.strictEqual(txt.anchor.lineHint, 14);
  assert.strictEqual(txt.anchor.section, 'Plan > Notes and links');
  const text = fs.readFileSync(sidecarFile, 'utf8');
  assert.ok(text.endsWith('}\n') && text.split('\n')[2] === '  "turn": "agent",', 'written through normalizeData');
});

test('an insertion right before a thread\'s line touches it', async () => {
  const { srv } = setup();
  const out = await ok(srv, 'edit_note', { path: 'notes/plan.md', edits: [{ old: '## Notes\n', new: '## Notes\n\nExtra line.\n' }] });
  assert.ok(out.includes('  c_txt on line 13 · waiting for agent — answer it with reply_thread'), out);
});

test('an insertion right after a thread\'s line touches it', async () => {
  const { srv } = setup();
  const out = await ok(srv, 'edit_note', { path: 'notes/plan.md', edits: [{ old: 'cache? ^q5\n', new: 'cache? ^q5\n  - Answer: disk.\n' }] });
  assert.ok(out.includes('  c_q5 on line 6 (^q5) · waiting for agent — answer it with reply_thread'), out);
  assert.ok(out.startsWith('Edited notes/plan.md: line 7\n'), out);
});

test('a thread whose text is deleted shows (text gone)', async () => {
  const { srv } = setup();
  const out = await ok(srv, 'edit_note', { path: 'notes/plan.md', edits: [{ old: '- Q5: which cache? ^q5\n', new: '' }] });
  assert.ok(out.includes('  c_q5 (text gone) · waiting for agent — answer it with reply_thread'), out);
});

test('edit_note never creates a review file', async () => {
  const { srv, dir } = setup();
  await ok(srv, 'edit_note', { path: 'notes/plain.md', edits: [{ old: 'Two.', new: 'Three.' }] });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'notes', 'plain.md'), 'utf8'), 'One.\nThree.\n');
  assert.ok(!fs.existsSync(path.join(dir, 'notes', 'plain.review.json')));
});

// ---------- checks ----------

test('a check that exits 1 shows FAIL with its output while the edit stays', async () => {
  const { srv, note } = setup({ checks: [{ name: 'lint', when: 'notes/**/*.md', command: ['bin/fail.sh', '--file={note}'] }] });
  const out = await ok(srv, 'edit_note', { path: 'notes/plan.md', edits: [{ old: 'Plain text.', new: 'Plain words.' }] });
  // stdout and stderr are two pipes: their lines may arrive in either order.
  const tail = out.split('\n').slice(-4);
  assert.deepStrictEqual(tail.slice(0, 2), ['Checks:', 'FAIL lint (exit 1)'], out);
  assert.deepStrictEqual(tail.slice(2).sort(), [`  bad: --file=${note}`, '  on stderr'].sort(), out);
  assert.ok(fs.readFileSync(note, 'utf8').includes('Plain words.'));
});

test('a passing check shows PASS without output; a check whose when does not match is not run', async () => {
  const { srv, dir } = setup({ checks: [
    { name: 'ok-check', when: 'notes/*.md', command: ['bin/pass.sh'] },
    { name: 'other', when: 'elsewhere/**', command: ['bin/mark.sh', 'marker'] },
  ] });
  const out = await ok(srv, 'edit_note', { path: 'notes/plan.md', edits: [{ old: 'Plain text.', new: 'Plain words.' }] });
  assert.ok(out.endsWith('Checks:\nPASS ok-check'), out);
  assert.ok(!fs.existsSync(path.join(dir, 'marker')), 'the non-matching check did not run');
});

test('runChecks substitutes {note} in every argument and runs in the vault folder', async () => {
  const { cfg, dir, note } = setup({ checks: [{ name: 'args', when: '**/*.md', command: ['bin/args.sh', '{note}', 'x={note}={note}', 'plain'] }] });
  const out = await runChecks(cfg, 'notes/plan.md', note);
  assert.strictEqual(out, 'Checks:\nPASS args');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'args.txt'), 'utf8'), `${note}\nx=${note}=${note}\nplain\n`);
  assert.strictEqual(await runChecks(Object.assign({}, cfg, { checks: [] }), 'notes/plan.md', note), 'Checks: none for this note.');
});

test('runCommand: timeout, command not found, output cut to 4000 characters', async () => {
  const { dir } = setup();
  const t0 = Date.now();
  const slow = await runCommand([path.join(dir, 'bin/slow.sh')], { cwd: dir, timeoutMs: 300 });
  assert.strictEqual(slow.code, 'timeout');
  assert.ok(Date.now() - t0 < 3000, 'returned soon after the timeout');
  const missing = await runCommand([path.join(dir, 'bin/none.sh')], { cwd: dir, timeoutMs: 1000 });
  assert.strictEqual(missing.code, 'not found');
  const loud = await runCommand([path.join(dir, 'bin/loud.sh')], { cwd: dir, timeoutMs: 5000 });
  assert.strictEqual(loud.code, 2);
  assert.strictEqual(loud.output.length, 4000);
  const fine = await runCommand([path.join(dir, 'bin/pass.sh')], { cwd: dir, timeoutMs: 5000 });
  assert.deepStrictEqual(fine, { code: 0, output: 'fine\n' });
});

test('an addressed thread without messages shows its real next step, not "waiting for agent"', async () => {
  const { srv, sidecarFile } = setup();
  const d = planSidecar();
  d.comments = [{ id: 'c_empty', createdAt: '2026-12-09T10:00:00.000Z', state: 'addressed', anchor: anchor(NOTE.split('\n'), 6, 'Plan > Questions'), thread: [] }];
  fs.writeFileSync(sidecarFile, json(d));
  const out = await ok(srv, 'edit_note', { path: 'notes/plan.md', edits: [{ old: 'which cache?', new: 'which cache, and why?' }] });
  assert.ok(out.includes('  c_empty on line 6 (^q5) · check the change, then resolve — answer it with reply_thread'), out);
  const view = require('../../agent/mcp/view.js');
  assert.strictEqual(view.stepText(core, d.comments[0]), 'Check the change, then resolve');
  assert.strictEqual(view.stepText(core, { state: 'open', thread: [] }), 'Waiting for agent');
});

// ---------- write_note ----------

test('write_note on an existing file without overwrite fails and keeps the file', async () => {
  const { srv, note } = setup();
  const before = fs.readFileSync(note);
  const msg = await err(srv, 'write_note', { path: 'notes/plan.md', content: 'New.\n' });
  assert.ok(/overwrite/.test(msg) && msg.includes('notes/plan.md'), msg);
  assert.ok(fs.readFileSync(note).equals(before));
});

test('write_note creates a new note and its missing folders, and runs checks', async () => {
  const { srv, dir } = setup({ checks: [{ name: 'ok-check', when: '**/*.md', command: ['bin/pass.sh'] }] });
  const content = 'Line $& 🙂 ąęłż\nTwo\n';
  const out = await ok(srv, 'write_note', { path: 'new/deep/n.md', content });
  assert.strictEqual(out, 'Wrote new/deep/n.md (2 lines)\nChecks:\nPASS ok-check');
  assert.ok(fs.readFileSync(path.join(dir, 'new', 'deep', 'n.md')).equals(Buffer.from(content, 'utf8')));
  assert.ok(/outside the vault/.test(await err(srv, 'write_note', { path: '../out.md', content: 'x' })));
});

test('write_note with overwrite lists threads whose text is gone', async () => {
  const { srv, note } = setup();
  const out = await ok(srv, 'write_note', { path: 'notes/plan.md', content: NOTE.replace('- Q5: which cache? ^q5\n', ''), overwrite: true });
  assert.strictEqual(out, [
    'Wrote notes/plan.md (10 lines)',
    'Touched threads:',
    '  c_q5 (text gone) · waiting for agent — answer it with reply_thread',
    'Checks: none for this note.',
  ].join('\n'));
  assert.ok(!fs.readFileSync(note, 'utf8').includes('^q5'));
});

run();
