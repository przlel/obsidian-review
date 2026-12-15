// Run: node test/mcp/read-note.test.js   (needs dist/core.js: ./build.sh)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { test, run, tmpVault } = require('./helpers');
const { createServer } = require('../../agent/mcp/protocol.js');
const core = require('../../dist/core.js');
const tools = require('../../agent/mcp/tools/read-note.js');
const { loadSidecar, mutateSidecar } = require('../../agent/mcp/sidecar.js');
const { renderView } = require('../../agent/mcp/view.js');

const NOTE = [
  '---',                                   // 1
  'status: active',                        // 2
  '---',                                   // 3
  '# Plan',                                // 4
  '',                                      // 5
  'Intro line.',                           // 6
  '',                                      // 7
  '## Decisions',                          // 8
  '',                                      // 9
  '- D1: use JSON.',                       // 10
  '- D2: keep it small.',                  // 11
  '',                                      // 12
  '<svg width="100" height="50">',         // 13
  '<metadata id="outline"><![CDATA[',      // 14
  'Box A -> Box B',                        // 15
  ']]></metadata>',                        // 16
  '<rect x="10" y="10" width="30" height="30"/>', // 17
  '</svg>',                                // 18
  '',                                      // 19
  '## Open',                               // 20
  '',                                      // 21
  'Last line.',                            // 22
].join('\n') + '\n';

function anchor(lines, n, section) {
  return { lineHint: n, lineCount: 1, quote: lines[n - 1], prefix: lines[n - 2] || '', suffix: lines[n] || '', section };
}

function sidecar() {
  const L = NOTE.split('\n');
  return {
    version: 1, turn: 'user', note: 'plan.md',
    comments: [
      { id: 'c_open1', createdAt: '2026-12-09T10:00:00.000Z', state: 'open', anchor: anchor(L, 10, 'Plan > Decisions'),
        thread: [{ id: 'm_1', author: 'user', at: '2026-12-09T10:00:00.000Z', text: 'Why JSON?\nAnd not YAML?' }] },
      { id: 'c_prop', createdAt: '2026-12-09T10:00:00.000Z', state: 'open', anchor: anchor(L, 11, 'Plan > Decisions'),
        thread: [
          { id: 'm_2', author: 'user', at: '2026-12-09T10:00:00.000Z', text: 'Too vague.' },
          { id: 'm_3', author: 'agent', kind: 'proposal', at: '2026-12-09T11:00:00.000Z', text: 'Say "under 500 lines".' },
        ] },
      { id: 'c_res1', createdAt: '2026-12-09T10:00:00.000Z', state: 'resolved', anchor: anchor(L, 6, 'Plan'),
        thread: [{ id: 'm_4', author: 'user', at: '2026-12-09T10:00:00.000Z', text: 'Fine now.' }] },
      { id: 'c_pend', createdAt: '2026-12-09T10:00:00.000Z', state: 'resolved', anchor: anchor(L, 22, 'Plan > Open'),
        thread: [
          { id: 'm_5', author: 'agent', kind: 'proposal', at: '2026-12-09T10:00:00.000Z', text: 'Add a period.' },
          { id: 'm_6', author: 'user', at: '2026-12-09T12:00:00.000Z', text: '', verdict: 'accept', resolveAfterApply: true },
        ] },
      { id: 'c_svg', createdAt: '2026-12-09T10:00:00.000Z', state: 'open', anchor: anchor(L, 17, 'Plan > Decisions'),
        thread: [{ id: 'm_7', author: 'user', at: '2026-12-09T10:00:00.000Z', text: 'Bigger box.' }] },
      { id: 'c_gone', createdAt: '2026-12-09T10:00:00.000Z', state: 'open',
        anchor: { lineHint: 7, lineCount: 1, quote: 'Paragraph about the removed migration step entirely.', prefix: 'x', suffix: 'y', section: 'Plan > Removed section' },
        thread: [{ id: 'm_8', author: 'user', at: '2026-12-09T10:00:00.000Z', text: 'Still true?' }] },
    ],
  };
}

function setup(files) {
  const dir = tmpVault(Object.assign({ 'plan.md': NOTE, 'plan.review.json': JSON.stringify(sidecar(), null, 2) + '\n' }, files || {}));
  const cfg = { vault: fs.realpathSync(dir), cacheDir: path.join(dir, '.cache'), summaryHeadings: ['Summary'], exclude: ['.obsidian/**'], maxCards: 20, checks: [] };
  const srv = createServer({ name: 'md-review', version: '0', tools, ctx: { cfg, core } });
  return { dir, cfg, srv };
}

async function call(srv, args) {
  const r = await srv.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_note', arguments: args } });
  return r.result;
}
async function view(srv, args) {
  const r = await call(srv, args);
  assert.ok(!r.isError, 'unexpected error: ' + r.content[0].text);
  return r.content[0].text;
}

test('read_note is exported as an array and registered in the index', () => {
  assert.ok(Array.isArray(tools));
  assert.strictEqual(tools[0].name, 'read_note');
  const all = [].concat(...require('../../agent/mcp/tools/index.js'));
  assert.ok(all.some(t => t.name === 'read_note'));
});

test('the view numbers lines from 1 and starts with a header', async () => {
  const { srv } = setup();
  const out = (await view(srv, { path: 'plan.md', threads: 'none' })).split('\n');
  assert.strictEqual(out[0], 'plan.md · 22 lines · 0 threads shown · turn user');
  assert.strictEqual(out[1], '1\t---');
  assert.strictEqual(out[2], '2\tstatus: active');
  assert.strictEqual(out[4], '4\t# Plan');
  assert.ok(out.includes('22\tLast line.'));
  assert.ok(!out.some(l => l.startsWith('23\t')));
});

test('the header gives the review turn when the note has a review file', async () => {
  const { srv, dir } = setup();
  assert.strictEqual((await view(srv, { path: 'plan.md', threads: 'none' })).split('\n')[0], 'plan.md · 22 lines · 0 threads shown · turn user');
  const f = path.join(dir, 'plan.review.json');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('"turn": "user"', '"turn": "agent"'));
  assert.strictEqual((await view(srv, { path: 'plan.md', threads: 'none' })).split('\n')[0], 'plan.md · 22 lines · 0 threads shown · turn agent');
});

test('an open thread appears after its anchor line', async () => {
  const { srv } = setup();
  const out = await view(srv, { path: 'plan.md' });
  assert.ok(out.includes([
    '10\t- D1: use JSON.',
    '    ┌ thread c_open1 · open · waiting for agent · 1 message',
    '    │ user 2026-12-09: Why JSON?',
    '    │ And not YAML?',
    '    └',
    '11\t- D2: keep it small.',
    '    ┌ thread c_prop · open · proposal — accept, reject or reply · 2 messages',
    '    │ user 2026-12-09: Too vague.',
    '    │ agent proposal 2026-12-09: Say "under 500 lines".',
    '    └',
    '12\t',
  ].join('\n')), out);
});

test('a resolved thread appears only with threads: "all"', async () => {
  const { srv } = setup();
  const open = await view(srv, { path: 'plan.md' });
  assert.ok(!open.includes('c_res1'));
  // A resolved thread that still waits for its accepted change counts as open.
  assert.ok(open.includes([
    '22\tLast line.',
    '    ┌ thread c_pend · resolved · resolved — agent applies the accepted change · 2 messages',
    '    │ agent proposal 2026-12-09: Add a period.',
    '    │ user [accept] 2026-12-09:',
    '    └',
  ].join('\n')), open);
  assert.ok(open.startsWith('plan.md · 22 lines · 5 threads shown · turn user\n'), open.split('\n')[0]);
  const all = await view(srv, { path: 'plan.md', threads: 'all' });
  assert.ok(all.includes('6\tIntro line.\n    ┌ thread c_res1 · resolved · resolved · 1 message\n'), all);
  assert.ok(all.startsWith('plan.md · 22 lines · 6 threads shown · turn user\n'));
  const none = await view(srv, { path: 'plan.md', threads: 'none' });
  assert.ok(!none.includes('┌'));
  assert.ok(!none.includes('Threads whose text is gone'));
});

test('section: a heading that carries a block ID is found by its text and by its path', async () => {
  const { srv } = setup({ 'ids.md': '# Top\n\n## Notes ^notes\n\nText under notes.\n\n## Other\n\nx\n' });
  const want = ['ids.md · 9 lines · 0 threads shown', '3\t## Notes ^notes', '4\t', '5\tText under notes.', '6\t'].join('\n');
  assert.strictEqual(await view(srv, { path: 'ids.md', section: 'Notes', threads: 'none' }), want);
  assert.strictEqual(await view(srv, { path: 'ids.md', section: 'Top > Notes', threads: 'none' }), want);
});

test('section: "Decisions" returns only that section, numbered as in the file', async () => {
  const { srv } = setup();
  const out = await view(srv, { path: 'plan.md', section: 'decisions', svg: 'full' });
  const numbered = out.split('\n').filter(l => /^\d+\t/.test(l)).map(l => Number(l.split('\t')[0]));
  assert.deepStrictEqual(numbered, [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  assert.ok(out.includes('c_open1') && out.includes('c_svg'));
  assert.ok(!out.includes('c_pend'), 'a thread outside the section is not shown');
  const byPath = await view(srv, { path: 'plan.md', section: 'Plan > Decisions', threads: 'none' });
  assert.ok(byPath.split('\n')[1] === '8\t## Decisions');
  const r = await call(srv, { path: 'plan.md', section: 'Nope' });
  assert.strictEqual(r.isError, true);
  assert.ok(/no section "Nope"/.test(r.content[0].text) && r.content[0].text.includes('Plan > Decisions'), r.content[0].text);
});

test('lines: "a-b" limits the view and is clamped to the file', async () => {
  const { srv } = setup();
  const out = await view(srv, { path: 'plan.md', lines: '20-99', threads: 'none' });
  assert.deepStrictEqual(out.split('\n').slice(1), ['20\t## Open', '21\t', '22\tLast line.']);
  const bad = await call(srv, { path: 'plan.md', lines: 'x' });
  assert.strictEqual(bad.isError, true);
});

test('an SVG with an outline shows the outline and not the coordinates', async () => {
  const { srv } = setup();
  const out = await view(srv, { path: 'plan.md' });
  assert.ok(out.includes([
    '13-18\t[SVG replaced by its outline]',
    'Box A -> Box B',
    '    ┌ thread c_svg · open · waiting for agent · 1 message',
    '    │ user 2026-12-09: Bigger box.',
    '    └',
    '19\t',
  ].join('\n')), out);
  assert.ok(!out.includes('rect x='));
  assert.ok(!out.includes('14\t'));
  const full = await view(srv, { path: 'plan.md', svg: 'full', threads: 'none' });
  assert.ok(full.includes('17\t<rect x="10" y="10" width="30" height="30"/>'));
});

test('an SVG without an outline gives its size', async () => {
  const svg = '<svg><rect/></svg>';
  const { srv } = setup({ 'pic.md': 'Text\n  ' + svg + '\nEnd\n' });
  const out = await view(srv, { path: 'pic.md' });
  assert.strictEqual(out, `pic.md · 3 lines · 0 threads shown\n1\tText\n2-2\t[SVG, no outline, ${svg.length + 2} characters; use svg: "full"]\n3\tEnd`);
});

test('an outdated anchor lands under "Threads whose text is gone"', async () => {
  const { srv } = setup();
  const out = await view(srv, { path: 'plan.md' });
  const i = out.indexOf('\nThreads whose text is gone\n');
  assert.ok(i > out.indexOf('22\tLast line.'), out);
  const tail = out.slice(i);
  assert.ok(tail.includes('    ┌ thread c_gone · open · waiting for agent · 1 message'), tail);
  assert.ok(tail.includes('Paragraph about the removed migration step entirely.'));
  assert.strictEqual(out.split('c_gone').length, 2, 'shown once, only at the end');
  // Shown also when only a section is viewed.
  const sec = await view(srv, { path: 'plan.md', section: 'Open' });
  assert.ok(sec.includes('Threads whose text is gone') && sec.includes('c_gone'));
});

test('a note without a sidecar shows plain lines', async () => {
  const { srv } = setup({ 'bare.md': 'a\nb' });
  assert.strictEqual(await view(srv, { path: 'bare.md' }), 'bare.md · 2 lines · 0 threads shown\n1\ta\n2\tb');
});

test('a thread on the empty line after a final newline prints after the last line', async () => {
  const side = { version: 1, turn: 'user', note: 'n.md', comments: [{ id: 'c_end', state: 'open',
    anchor: { lineHint: 3, lineCount: 1, quote: '', prefix: 'b', suffix: '', section: '' },
    thread: [{ id: 'm_1', author: 'user', at: '2026-12-09T10:00:00.000Z', text: 'Add more.' }] }] };
  const { srv } = setup({ 'n.md': 'a\nb\n', 'n.review.json': JSON.stringify(side, null, 2) + '\n' });
  assert.strictEqual(await view(srv, { path: 'n.md' }), [
    'n.md · 2 lines · 1 thread shown · turn user', '1\ta', '2\tb',
    '    ┌ thread c_end · open · waiting for agent · 1 message',
    '    │ user 2026-12-09: Add more.',
    '    └',
  ].join('\n'));
  assert.ok(!(await view(srv, { path: 'n.md', lines: '1-1' })).includes('c_end'));
});

test('a broken sidecar returns isError', async () => {
  const { srv, dir } = setup();
  fs.writeFileSync(path.join(dir, 'plan.review.json'), '{ "version": 1, ');
  const r = await call(srv, { path: 'plan.md' });
  assert.strictEqual(r.isError, true);
  assert.ok(r.content[0].text.startsWith('broken review file: '), r.content[0].text);
  assert.ok(r.content[0].text.endsWith('plan.review.json'));
});

test('a missing note and a path outside the vault return isError', async () => {
  const { srv } = setup();
  const a = await call(srv, { path: 'nope.md' });
  assert.strictEqual(a.isError, true);
  assert.ok(/no such note: nope\.md/.test(a.content[0].text), a.content[0].text);
  const b = await call(srv, { path: '../x.md' });
  assert.strictEqual(b.isError, true);
  assert.ok(/outside the vault/.test(b.content[0].text));
});

test('loadSidecar returns null without a file', () => {
  const { dir } = setup();
  assert.strictEqual(loadSidecar(path.join(dir, 'other.md')), null);
  assert.strictEqual(loadSidecar(path.join(dir, 'plan.md')).comments.length, 6);
});

test('mutateSidecar writes through normalizeData, turn on line 3', () => {
  const { dir } = setup();
  const note = path.join(dir, 'new.md');
  const side = path.join(dir, 'new.review.json');
  const ret = mutateSidecar(note, 'new.md', (d) => { d.comments.push({ anchor: { quote: 'q' }, thread: [{ author: 'agent', text: 'hi' }] }); return 'x'; });
  assert.strictEqual(ret, 'x');
  const text = fs.readFileSync(side, 'utf8');
  assert.ok(text.endsWith('}\n'));
  assert.strictEqual(text.split('\n')[2], '  "turn": "user",');
  const d = JSON.parse(text);
  assert.strictEqual(d.note, 'new.md');
  assert.ok(/^c_/.test(d.comments[0].id) && d.comments[0].state === 'open');
  // fn returning false writes nothing.
  mutateSidecar(note, 'new.md', (x) => { x.comments = []; return false; });
  assert.strictEqual(fs.readFileSync(side, 'utf8'), text);
  // A broken file is never written.
  fs.writeFileSync(side, '{bad');
  assert.throws(() => mutateSidecar(note, 'new.md', () => true), /broken review file: .*new\.review\.json/);
  assert.strictEqual(fs.readFileSync(side, 'utf8'), '{bad');
  assert.ok(!fs.readdirSync(dir).some(f => f.endsWith('.tmp')));
});

test('renderView limits to from..to', () => {
  const out = renderView('a\nb\nc\nd', null, { from: 2, to: 3 });
  assert.strictEqual(out, '2\tb\n3\tc');
});

test('spawned server delivers a large last response before exiting', async () => {
  const big = Array.from({ length: 20000 }, (_, i) => 'line number ' + i + ' ' + 'x'.repeat(60)).join('\n');
  const { dir } = setup({ 'big.md': big });
  const cfgFile = path.join(dir, 'cfg.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ vault: dir }));
  const child = spawn(process.execPath, [path.join(__dirname, '../../agent/mcp/server.js'), '--config', cfgFile]);
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'read_note', arguments: { path: 'big.md' } } }) + '\n');
  await new Promise(r => child.on('close', r));
  const res = JSON.parse(out.trim());
  assert.strictEqual(res.id, 9);
  assert.ok(res.result.content[0].text.endsWith('20000\tline number 19999 ' + 'x'.repeat(60)));
});

run();
