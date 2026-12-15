// Run: node test/mcp/lookup.test.js   (needs dist/core.js: ./build.sh)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run, tmpVault } = require('./helpers');
const { createServer } = require('../../agent/mcp/protocol.js');
const core = require('../../dist/core.js');
const tools = require('../../agent/mcp/tools/lookup.js');
const { labelToId, itemAt } = require('../../agent/mcp/labels.js');

const PLAN = [
  '---',                                          // 1
  'status: active',                               // 2
  'date: 2026-12-01',                             // 3
  'topic: caching',                               // 4
  '---',                                          // 5
  'Intro with [[Other Note|the alias]] link.',    // 6
  '',                                             // 7
  '# Plan',                                       // 8
  '',                                             // 9
  '## Questions',                                 // 10
  '',                                             // 11
  '- **Q5. Which cache?** Pick one',              // 12
  '  of the two options, see',                    // 13
  '  [[Design#Cache]]. ^q5',                      // 14
  '- **MP3 player** support. ^m1',                // 15
  '- Plain item without bold ^p2',                // 16
  '',                                             // 17
  '## Notes ^notes',                              // 18
  'Plain paragraph about the cache.',             // 19
  '',                                             // 20
  '```',                                          // 21
  '# not a heading',                              // 22
  '```',                                          // 23
  '### Deep',                                     // 24
  'Deep text links [[Other Notes]] only. ^d1',    // 25
].join('\n') + '\n';

const OTHER = [
  '# Other',                                      // 1
  '- **Q5. Another cache?** ^q5',                 // 2
  'See [[other note]] and [[folder/Other Note#Part]].', // 3
].join('\n') + '\n';

function anchor(lines, n, section) {
  return { lineHint: n, lineCount: 1, quote: lines[n - 1], prefix: lines[n - 2] || '', suffix: lines[n] || '', section };
}
const user = (id, text, extra) => Object.assign({ id, author: 'user', at: '2026-12-09T10:00:00.000Z', text }, extra || {});
const agent = (id, kind, text) => ({ id, author: 'agent', kind, at: '2026-12-09T11:00:00.000Z', text });
const json = (d) => JSON.stringify(d, null, 2) + '\n';

function planSidecar() {
  const L = PLAN.split('\n');
  return {
    version: 1, turn: 'agent', note: 'notes/plan.md',
    comments: [
      // Open, under "## Questions".
      { id: 'c_open', createdAt: '2026-12-09T10:00:00.000Z', state: 'open', anchor: anchor(L, 13, 'Plan > Questions'),
        thread: [user('m_1', 'Why?')] },
      // Resolved: not counted.
      { id: 'c_done', createdAt: '2026-12-09T10:00:00.000Z', state: 'resolved', anchor: anchor(L, 19, 'Plan > Notes'),
        thread: [user('m_2', 'Fine.')] },
      // Resolved with an accepted change not applied yet: counted, under "### Deep".
      { id: 'c_pend', createdAt: '2026-12-09T10:00:00.000Z', state: 'resolved', anchor: anchor(L, 25, 'Plan > Notes > Deep'),
        thread: [agent('m_3', 'proposal', 'Reword.'), user('m_4', '', { verdict: 'accept', resolveAfterApply: true })] },
      // Before the first heading.
      { id: 'c_top', createdAt: '2026-12-09T10:00:00.000Z', state: 'addressed', anchor: anchor(L, 6, ''),
        thread: [user('m_5', 'Link?'), agent('m_6', 'done', 'Fixed.')] },
    ],
  };
}

function setup(files) {
  const dir = tmpVault(Object.assign({
    'notes/plan.md': PLAN,
    'notes/plan.review.json': json(planSidecar()),
    'notes/other.md': OTHER,
    'notes/broken.md': '---\nstatus: draft\n---\n# Broken\n- **Q5. Broken cache?** ^q5\n',
    'notes/broken.review.json': '{ not json',
    'notes/sub/deep.md': '# Deep\n',
    'notes/_archive/old.md': '- **Q5. Archived** ^q5\n',
    'top.md': '# Top\n',
  }, files || {}));
  const cfg = { vault: fs.realpathSync(dir), cacheDir: path.join(dir, '.cache'), summaryHeadings: ['Summary'],
    exclude: ['.obsidian/**', '**/_archive/**'], maxCards: 20, checks: [] };
  const srv = createServer({ name: 'md-review', version: '0', tools, ctx: { cfg, core } });
  return { dir: cfg.vault, cfg, srv };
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

test('the four tools are exported as an array and registered in the index', () => {
  assert.ok(Array.isArray(tools));
  assert.deepStrictEqual(tools.map(t => t.name), ['outline', 'find_label', 'search', 'list_notes']);
  const all = [].concat(...require('../../agent/mcp/tools/index.js'));
  for (const n of ['outline', 'find_label', 'search', 'list_notes', 'read_note']) assert.ok(all.some(t => t.name === n), n);
});

// ---------- labels.js ----------

test('labelToId: lowercase, dots to dashes, an optional leading caret', () => {
  assert.strictEqual(labelToId('T2.1'), 't2-1');
  assert.strictEqual(labelToId('Q5'), 'q5');
  assert.strictEqual(labelToId('^Q5'), 'q5');
  assert.strictEqual(labelToId('D1.'), 'd1');
});

test('itemAt: a label needs letters, digits and a final dot; other bold text stays whole', () => {
  assert.strictEqual(itemAt(['- **MP3 player** ^m'], 1).bold, 'MP3 player');
  assert.strictEqual(itemAt(['- **Q5. Which cache?** ^q5'], 1).bold, 'Which cache?');
  assert.strictEqual(itemAt(['- **T2.1. Nested** ^t'], 1).bold, 'Nested');
  assert.strictEqual(itemAt(['- **D1.** Decided. ^d'], 1).bold, null);
  assert.strictEqual(itemAt(['- **Version 2 only** ^v'], 1).bold, 'Version 2 only');
});

test('itemAt: an ID on a heading line starts at the heading, not in the paragraph above', () => {
  const lines = ['Paragraph above', '## Title ^h', 'after'];
  assert.deepStrictEqual(itemAt(lines, 2), { start: 2, end: 2, text: '## Title', bold: null });
});

test('itemAt: an item wrapped over three lines starts at its "- " line', () => {
  const lines = PLAN.split('\n');
  const it = itemAt(lines, 14, 6);
  assert.strictEqual(it.start, 12);
  assert.strictEqual(it.end, 14);
  assert.strictEqual(it.text, '- **Q5. Which cache?** Pick one\n  of the two options, see\n  [[Design#Cache]].');
});

// ---------- find_label ----------

test('find_label Q5 in one note: the item text without ^q5, with its bold sentence', async () => {
  const { srv } = setup();
  const out = await ok(srv, 'find_label', { label: 'Q5', path: 'notes/plan.md' });
  assert.strictEqual(out, [
    'notes/plan.md:12-14 ^q5',
    'bold: Which cache?',
    '  - **Q5. Which cache?** Pick one',
    '    of the two options, see',
    '    [[Design#Cache]].',
  ].join('\n'));
  assert.ok(!out.includes('^q5\n  '), out);
});

test('find_label without bold omits the bold line; no match says so', async () => {
  const { srv } = setup();
  assert.strictEqual(await ok(srv, 'find_label', { label: '^p2', path: 'notes/plan.md' }),
    'notes/plan.md:16-16 ^p2\n  - Plain item without bold');
  assert.strictEqual(await ok(srv, 'find_label', { label: 'Q9', path: 'notes/plan.md' }), 'No item ^q9 found.');
  await err(srv, 'find_label', { path: 'notes/plan.md' });
  await err(srv, 'find_label', { label: 'Q5', path: 'notes/missing.md' });
});

test('find_label without path searches the vault, skips excluded notes, reads broken-sidecar notes', async () => {
  const { srv } = setup();
  const out = await ok(srv, 'find_label', { label: 'q5' });
  const heads = out.split('\n').filter(l => /^\S+:\d+-\d+ \^q5$/.test(l));
  assert.deepStrictEqual(heads, ['notes/broken.md:5-5 ^q5', 'notes/other.md:2-2 ^q5', 'notes/plan.md:12-14 ^q5']);
  assert.ok(!out.includes('Archived'), out);
});

test('find_label stops at 20 matches', async () => {
  const many = {};
  for (let i = 0; i < 25; i++) many[`bulk/n${String(i).padStart(2, '0')}.md`] = `- **X1. Item ${i}** ^x1\n`;
  const { srv } = setup(many);
  const out = await ok(srv, 'find_label', { label: 'X1' });
  assert.strictEqual(out.split('\n').filter(l => / \^x1$/.test(l)).length, 20);
  assert.ok(out.endsWith('… more matches, narrow with path'), out);
});

// ---------- search ----------

test('search links_to finds a link with an alias, a heading link and a folder link, not a longer name', async () => {
  const { srv } = setup();
  const out = await ok(srv, 'search', { links_to: 'Other Note' });
  assert.deepStrictEqual(out.split('\n'), [
    'notes/other.md:3 [Other] See [[other note]] and [[folder/Other Note#Part]].',
    'notes/plan.md:6 Intro with [[Other Note|the alias]] link.',
  ]);
});

test('search links_to finds a table link whose alias pipe is escaped', async () => {
  const { srv } = setup({ 'notes/table.md': '| a | b |\n|---|---|\n| one | [[Other Note\\|O]] |\n| two | [[Other Notes\\|N]] |\n' });
  assert.strictEqual(await ok(srv, 'search', { links_to: 'Other Note', path: 'notes/table.md' }),
    'notes/table.md:3 | one | [[Other Note\\|O]] |');
});

test('search pattern: case-insensitive substring with heading path and block ID; path limits it', async () => {
  const { srv } = setup();
  const out = await ok(srv, 'search', { pattern: 'OPTIONS', path: 'notes/plan.md' });
  assert.strictEqual(out, 'notes/plan.md:13 [Plan > Questions] ^q5 of the two options, see');
  const folder = await ok(srv, 'search', { pattern: 'cache', path: 'notes' });
  assert.ok(folder.includes('notes/plan.md:19 [Plan > Notes] Plain paragraph about the cache.'), folder);
  assert.ok(!folder.includes('top.md'), folder);
});

test('search regex and pattern with links_to; errors for bad input', async () => {
  const { srv } = setup();
  assert.strictEqual(await ok(srv, 'search', { pattern: '^deep text', regex: true }),
    'notes/plan.md:25 [Plan > Notes > Deep] ^d1 Deep text links [[Other Notes]] only.');
  assert.strictEqual(await ok(srv, 'search', { pattern: 'intro', links_to: 'Other Note' }),
    'notes/plan.md:6 Intro with [[Other Note|the alias]] link.');
  assert.strictEqual(await ok(srv, 'search', { pattern: 'zzz-nothing' }), 'No matches.');
  await err(srv, 'search', {});
  await err(srv, 'search', { pattern: '(', regex: true });
  await err(srv, 'search', { pattern: 'x', path: 'nowhere' });
});

test('search stops at 100 matches', async () => {
  const lines = [];
  for (let i = 0; i < 150; i++) lines.push('needle ' + i);
  const { srv } = setup({ 'big.md': lines.join('\n') + '\n' });
  const out = await ok(srv, 'search', { pattern: 'needle', path: 'big.md' });
  const rows = out.split('\n');
  assert.strictEqual(rows.length, 101);
  assert.strictEqual(rows[100], '… more than 100 matches, narrow the search');
});

// ---------- outline ----------

test('outline counts one open thread under the right heading and lists labelled items', async () => {
  const { srv } = setup();
  const out = await ok(srv, 'outline', { path: 'notes/plan.md' });
  assert.strictEqual(out, [
    '(top) · 1 open',
    '8\t# Plan',
    '10\t## Questions · 1 open',
    '12\t  ^q5 Which cache?',
    '15\t  ^m1 MP3 player',
    '16\t  ^p2 Plain item without bold',
    '18\t## Notes ^notes',
    '24\t### Deep · 1 open',
    '25\t  ^d1 Deep text links [[Other Notes]] only.',
  ].join('\n'));
});

test('outline counts threads whose text is gone on a last "(text gone)" line', async () => {
  const { srv } = setup({ 'notes/other.review.json': json({ version: 1, turn: 'agent', note: 'notes/other.md', comments: [
    { id: 'c_gone', createdAt: '2026-12-09T10:00:00.000Z', state: 'open',
      anchor: { lineHint: 2, lineCount: 1, quote: 'A paragraph about a removed migration step entirely.', prefix: 'x', suffix: 'y', section: 'Other' },
      thread: [user('m_1', 'Still true?')] },
  ] }) });
  assert.strictEqual(await ok(srv, 'outline', { path: 'notes/other.md' }),
    '1\t# Other\n2\t  ^q5 Another cache?\n(text gone) · 1 open');
});

test('outline: a broken review file still gives the outline; a missing note is an error', async () => {
  const { srv } = setup();
  const out = await ok(srv, 'outline', { path: 'notes/broken.md' });
  assert.ok(out.includes('4\t# Broken'), out);
  assert.ok(out.includes('5\t  ^q5 Broken cache?'), out);
  assert.ok(/thread counts unknown/.test(out), out);
  await err(srv, 'outline', { path: 'notes/missing.md' });
  await err(srv, 'outline', {});
});

// ---------- list_notes ----------

test('list_notes shows subfolders first, then notes with status, date, topic and open threads', async () => {
  const { srv } = setup();
  const out = await ok(srv, 'list_notes', { path: 'notes' });
  assert.deepStrictEqual(out.split('\n'), [
    'sub/',
    'broken.md · status: draft · ? open threads',
    'other.md',
    'plan.md · status: active · date: 2026-12-01 · topic: caching · 3 open threads',
  ]);
});

test('list_notes defaults to the vault root, not recursive; a missing folder is an error', async () => {
  const { srv } = setup();
  assert.deepStrictEqual((await ok(srv, 'list_notes', {})).split('\n'), ['notes/', 'top.md']);
  await err(srv, 'list_notes', { path: 'nowhere' });
  await err(srv, 'list_notes', { path: 'top.md' });
});

test('list_notes with name finds notes by file name in every subfolder, with paths from the vault root', async () => {
  const { srv } = setup();
  assert.strictEqual(await ok(srv, 'list_notes', { name: 'PLAN' }),
    'notes/plan.md · status: active · date: 2026-12-01 · topic: caching · 3 open threads');
  assert.strictEqual(await ok(srv, 'list_notes', { path: 'notes', name: 'dee' }), 'notes/sub/deep.md');
  assert.deepStrictEqual((await ok(srv, 'list_notes', { name: 'o' })).split('\n'),
    ['notes/broken.md · status: draft · ? open threads', 'notes/other.md', 'top.md']);
  // Excluded folders stay excluded; a folder name alone does not match; a ".md" suffix is ignored.
  assert.strictEqual(await ok(srv, 'list_notes', { name: 'old' }), 'No notes whose name contains "old".');
  assert.strictEqual(await ok(srv, 'list_notes', { name: 'sub' }), 'No notes whose name contains "sub".');
  assert.strictEqual(await ok(srv, 'list_notes', { name: 'top.md' }), 'top.md');
  await err(srv, 'list_notes', { path: 'nowhere', name: 'plan' });
});

test('list_notes with name stops after 50 notes and says how many more there are', async () => {
  const many = {};
  for (let k = 0; k < 53; k++) many[`bulk/match ${String(k).padStart(2, '0')}.md`] = '# M\n';
  const { srv } = setup(many);
  const out = (await ok(srv, 'list_notes', { path: 'bulk', name: 'match' })).split('\n');
  assert.strictEqual(out.length, 51);
  assert.strictEqual(out[0], 'bulk/match 00.md');
  assert.strictEqual(out[50], '… 3 more; give a longer name or a folder.');
});

run();
