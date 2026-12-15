// Run: node test/mcp/record.test.js   (needs dist/core.js: ./build.sh)
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { test, run, tmpVault } = require('./helpers');
const { createServer } = require('../../agent/mcp/protocol.js');
const core = require('../../dist/core.js');
const tools = [].concat(require('../../agent/mcp/tools/read-note.js'), require('../../agent/mcp/tools/threads.js'));
const { itemAt } = require('../../agent/mcp/labels.js');
const { blocks, checkRecord } = require('../../agent/mcp/record.js');

const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const NOTE = [
  '# Review',                                  // 1
  '',                                          // 2
  '## Questions',                              // 3
  '',                                          // 4
  '- **Q5. Which cache?** ^q5',                // 5
  '- **Q6. Which format?**',                   // 6
  '  Wrapped detail line.',                    // 7
  '  More detail. ^q6',                        // 8
  '',                                          // 9
  'Plain paragraph without a thread. ^p1',     // 10
].join('\n') + '\n';

function anchor(lines, n, section) {
  return { lineHint: n, lineCount: 1, quote: lines[n - 1], prefix: lines[n - 2] || '', suffix: lines[n] || '', section };
}

function sidecar() {
  const L = NOTE.split('\n');
  return {
    version: 1, turn: 'agent', note: 'review.md',
    comments: [
      { id: 'c_q5', createdAt: '2026-12-09T10:00:00.000Z', state: 'open', anchor: anchor(L, 5, 'Review > Questions'),
        thread: [
          { id: 'm_0', author: 'agent', kind: 'question', at: '2026-12-01T09:00:00.000Z', text: 'Which cache?' },
          { id: 'm_1', author: 'user', at: '2026-12-09T10:00:00.000Z', text: 'Answer it in the item.' },
        ] },
      { id: 'c_q6', createdAt: '2026-12-09T10:00:00.000Z', state: 'resolved', anchor: anchor(L, 8, 'Review > Questions'),
        thread: [{ id: 'm_2', author: 'user', at: '2026-12-09T10:00:00.000Z', text: 'Fine.' }] },
    ],
  };
}

function setup() {
  const dir = tmpVault({ 'review.md': NOTE, 'review.review.json': JSON.stringify(sidecar(), null, 2) + '\n' });
  const vault = fs.realpathSync(dir);
  const cfg = { vault, cacheDir: path.join(vault, '.cache'), summaryHeadings: ['Summary'], exclude: ['.obsidian/**'], maxCards: 20, checks: [] };
  const srv = createServer({ name: 'md-review', version: '0', tools, ctx: { cfg, core } });
  const abs = path.join(vault, 'review.md');
  const recordFile = path.join(cfg.cacheDir, 'records', sha1(abs) + '.json');
  const edit = (from, to) => fs.writeFileSync(abs, fs.readFileSync(abs, 'utf8').replace(from, to));
  return { cfg, srv, abs, recordFile, edit };
}

async function call(srv, name, args) {
  const r = await srv.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  assert.ok(!r.result.isError, 'unexpected error: ' + r.result.content[0].text);
  return r.result.content[0].text;
}
const read = (srv, extra) => call(srv, 'read_note', Object.assign({ path: 'review.md' }, extra || {}));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const HEADER = /^review\.md · 10 lines · \d+ threads? shown · turn (agent|user)$/;
const warning = (id, at, thread) => `⚠ Block ^${id} changed since your read at ${at}, and thread ${thread} has no agent reply since. `
  + 'Answer it with reply_thread, or say why no answer is needed.';

test('itemAt: a list item wrapped over three lines starts at its "- " line', () => {
  const lines = NOTE.split('\n');
  const it = itemAt(lines, 8);
  assert.deepStrictEqual(it, {
    start: 6, end: 8, text: '- **Q6. Which format?**\n  Wrapped detail line.\n  More detail.', bold: 'Which format?',
  });
  assert.deepStrictEqual(itemAt(lines, 5), { start: 5, end: 5, text: '- **Q5. Which cache?**', bold: 'Which cache?' });
});

test('itemAt: bold without a label, a dotted label, no bold, a paragraph after a heading', () => {
  const lines = ['## Head', 'First **plain bold** line', 'second line ^x1', '', '1. **T2.1. Nested label** ^t21', '- no bold here ^n1'];
  assert.deepStrictEqual(itemAt(lines, 3), { start: 2, end: 3, text: 'First **plain bold** line\nsecond line', bold: 'plain bold' });
  assert.strictEqual(itemAt(lines, 5).bold, 'Nested label');
  assert.strictEqual(itemAt(lines, 5).start, 5);
  assert.deepStrictEqual(itemAt(lines, 6), { start: 6, end: 6, text: '- no bold here', bold: null });
});

test('blocks: every block ID after the front matter, hashed item text, the first of a duplicate ID kept', () => {
  const text = '---\nid: x ^fm\n---\nPara one ^a\n\n- item ^b\n- again ^a\n';
  const b = blocks(text);
  assert.deepStrictEqual(Object.keys(b).sort(), ['a', 'b']);
  assert.deepStrictEqual(b.a, { start: 4, line: 4, hash: sha1('Para one') });
  assert.deepStrictEqual(b.b, { start: 6, line: 6, hash: sha1('- item') });
  assert.deepStrictEqual(blocks(NOTE).q6, { start: 6, line: 8, hash: sha1('- **Q6. Which format?**\n  Wrapped detail line.\n  More detail.') });
});

test('the first read creates a record and warns nothing', async () => {
  const { srv, recordFile } = setup();
  assert.ok(!fs.existsSync(recordFile));
  const out = await read(srv);
  assert.ok(HEADER.test(out.split('\n')[0]), out);
  assert.ok(!out.includes('⚠'));
  const rec = readJson(recordFile);
  assert.deepStrictEqual(Object.keys(rec), ['blocks']);
  assert.deepStrictEqual(Object.keys(rec.blocks).sort(), ['p1', 'q5', 'q6']);
  assert.strictEqual(rec.blocks.q5.hash, sha1('- **Q5. Which cache?**'));
  assert.match(rec.blocks.q5.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
});

test('a changed block with an open thread and no later agent message warns before the header', async () => {
  const { srv, recordFile, edit } = setup();
  await read(srv);
  const at = readJson(recordFile).blocks.q5.at;
  edit('Which cache?** ^q5', 'Which cache?** Redis, shared by both workers. ^q5');
  const lines = (await read(srv)).split('\n');
  assert.strictEqual(lines[0], warning('q5', at, 'c_q5'));
  assert.strictEqual(lines[1], '');
  assert.ok(HEADER.test(lines[2]), lines[2]);
  assert.strictEqual(lines.filter(l => l.startsWith('⚠')).length, 1);
});

test('the warning repeats on the next read with the time of the read that stored the old hash (D2)', async () => {
  const { srv, recordFile, edit } = setup();
  await read(srv);
  const old = readJson(recordFile).blocks.q5;
  edit('Which cache?** ^q5', 'Which cache?** Redis. ^q5');
  await sleep(5);
  await read(srv);
  assert.deepStrictEqual(readJson(recordFile).blocks.q5, old);
  await sleep(5);
  const lines = (await read(srv)).split('\n');
  assert.strictEqual(lines[0], warning('q5', old.at, 'c_q5'));
});

test('after reply_thread the next read is silent and the block takes its new hash', async () => {
  const { srv, recordFile, edit } = setup();
  await read(srv);
  edit('Which cache?** ^q5', 'Which cache?** Redis. ^q5');
  assert.ok((await read(srv)).startsWith('⚠'));
  await sleep(5);
  await call(srv, 'reply_thread', { path: 'review.md', id: 'c_q5', kind: 'answer', text: 'Redis; see the item.' });
  const out = await read(srv);
  assert.ok(!out.includes('⚠'), out);
  assert.strictEqual(readJson(recordFile).blocks.q5.hash, sha1('- **Q5. Which cache?** Redis.'));
});

test('a changed block without a thread warns nothing', async () => {
  const { srv, recordFile, edit } = setup();
  await read(srv);
  edit('without a thread. ^p1', 'without a thread, now longer. ^p1');
  const out = await read(srv);
  assert.ok(!out.includes('⚠'), out);
  assert.strictEqual(readJson(recordFile).blocks.p1.hash, sha1('Plain paragraph without a thread, now longer.'));
});

test('a changed block whose thread is resolved warns nothing', async () => {
  const { srv, edit } = setup();
  await read(srv);
  edit('More detail. ^q6', 'More detail, rewritten. ^q6');
  assert.ok(!(await read(srv)).includes('⚠'));
});

test('a new block warns nothing; blocks outside the shown lines keep their old record entry', async () => {
  const { srv, recordFile, edit } = setup();
  await read(srv, { lines: '1-5' });
  assert.deepStrictEqual(Object.keys(readJson(recordFile).blocks), ['q5']);
  edit('without a thread. ^p1', 'without a thread, changed. ^p1');
  await read(srv, { lines: '9-10' });
  const rec = readJson(recordFile);
  assert.deepStrictEqual(Object.keys(rec.blocks).sort(), ['p1', 'q5']);
  assert.strictEqual(rec.blocks.p1.hash, sha1('Plain paragraph without a thread, changed.'));
});

test('checkRecord: a block new to the record warns nothing; blocks outside the shown lines warn; data may be null', () => {
  const { cfg, abs } = setup();
  const text = fs.readFileSync(abs, 'utf8');
  const data = core.normalizeData(sidecar(), 'review.md');
  const changed = text.replace('Which cache?** ^q5', 'Which cache?** Redis. ^q5');
  // Only p1 recorded: q5 is new to the record, so its open thread warns nothing.
  checkRecord(cfg, abs, text, data, { from: 9, to: 10 }).save();
  assert.deepStrictEqual(checkRecord(cfg, abs, changed, data).warnings, []);
  checkRecord(cfg, abs, text, data).save();
  assert.strictEqual(checkRecord(cfg, abs, changed, data, { from: 9, to: 10 }).warnings.length, 1);
  assert.deepStrictEqual(checkRecord(cfg, abs, changed, null).warnings, []);
});

test('a reply after a read, then a partial read without the block, then a full read warns nothing', async () => {
  const { srv, recordFile, edit } = setup();
  await read(srv);
  const old = readJson(recordFile).blocks.q5;
  edit('Which cache?** ^q5', 'Which cache?** Redis. ^q5');
  await sleep(5);
  await call(srv, 'reply_thread', { path: 'review.md', id: 'c_q5', kind: 'answer', text: 'Redis; see the item.' });
  await sleep(5);
  assert.ok(!(await read(srv, { lines: '9-10' })).includes('⚠'));
  assert.deepStrictEqual(readJson(recordFile).blocks.q5, old);
  await sleep(5);
  const out = await read(srv);
  assert.ok(!out.includes('⚠'), out);
  assert.strictEqual(readJson(recordFile).blocks.q5.hash, sha1('- **Q5. Which cache?** Redis.'));
});

test('a thread on the first line of a wrapped three-line item belongs to the item', () => {
  const { cfg, abs } = setup();
  const text = fs.readFileSync(abs, 'utf8');
  const raw = sidecar();
  const L = NOTE.split('\n');
  raw.comments[1] = { id: 'c_q6', createdAt: '2026-12-09T10:00:00.000Z', state: 'open', anchor: anchor(L, 6, 'Review > Questions'),
    thread: [{ id: 'm_2', author: 'user', at: '2026-12-09T10:00:00.000Z', text: 'Which one?' }] };
  const data = core.normalizeData(raw, 'review.md');
  checkRecord(cfg, abs, text, data).save();
  const at = readJson(path.join(cfg.cacheDir, 'records', sha1(abs) + '.json')).blocks.q6.at;
  const changed = text.replace('More detail. ^q6', 'More detail: JSON. ^q6');
  assert.deepStrictEqual(checkRecord(cfg, abs, changed, data).warnings, [warning('q6', at, 'c_q6')]);
});

test('reply times are compared as dates, not as strings', () => {
  const { cfg, abs, recordFile } = setup();
  const changed = fs.readFileSync(abs, 'utf8').replace('Which cache?** ^q5', 'Which cache?** Redis. ^q5');
  const warnsWith = (recordAt, agentAt) => {
    fs.mkdirSync(path.dirname(recordFile), { recursive: true });
    fs.writeFileSync(recordFile, JSON.stringify({ blocks: { q5: { hash: sha1('- **Q5. Which cache?**'), at: recordAt } } }));
    const raw = sidecar();
    raw.comments[0].thread.push({ id: 'm_9', author: 'agent', kind: 'answer', at: agentAt, text: 'Redis.' });
    return checkRecord(cfg, abs, changed, core.normalizeData(raw, 'review.md')).warnings.length;
  };
  // 11:30+01:00 is 10:30Z, earlier than the read at 11:00Z, although it sorts later as a string.
  assert.strictEqual(warnsWith('2026-12-09T11:00:00.000Z', '2026-12-09T11:30:00+01:00'), 1);
  assert.strictEqual(warnsWith('2026-12-09T10:00:00.500Z', '2026-12-09T10:00:00Z'), 1);
  assert.strictEqual(warnsWith('2026-12-09T11:00:00.000Z', '2026-12-09T12:30:00+01:00'), 0);
  assert.strictEqual(warnsWith('2026-12-09T11:00:00.000Z', 'not a time'), 1);
});

test('a broken record is logged once on stderr, then overwritten', async () => {
  const { srv, recordFile, edit } = setup();
  fs.mkdirSync(path.dirname(recordFile), { recursive: true });
  for (const broken of ['{ not json', JSON.stringify({ at: '2026-12-09T10:00:00.000Z', blocks: { q5: 'abc' } })]) {
    fs.writeFileSync(recordFile, broken);
    const logged = [];
    const orig = console.error;
    console.error = (...a) => logged.push(a.join(' '));
    let out;
    try { out = await read(srv); } finally { console.error = orig; }
    assert.ok(!out.includes('⚠'), out);
    assert.strictEqual(logged.length, 1, logged.join('\n'));
    assert.match(logged[0], /block record .* is broken/);
    assert.strictEqual(readJson(recordFile).blocks.q5.hash, sha1('- **Q5. Which cache?**'));
  }
  edit('Which cache?** ^q5', 'Which cache?** Redis. ^q5');
  assert.ok((await read(srv)).startsWith('⚠'));
});

test('a record that cannot be written does not fail read_note', async () => {
  const { cfg, srv } = setup();
  fs.writeFileSync(cfg.cacheDir, 'a file, not a folder');
  const logged = [];
  const orig = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  let out;
  try { out = await read(srv); } finally { console.error = orig; }
  assert.ok(HEADER.test(out.split('\n')[0]), out);
  assert.strictEqual(logged.length, 1);
  assert.match(logged[0], /block record/);
});

run();
