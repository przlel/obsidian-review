// Run: node test/mcp/threads.test.js   (needs dist/core.js: ./build.sh)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run, tmpVault } = require('./helpers');
const { createServer } = require('../../agent/mcp/protocol.js');
const core = require('../../dist/core.js');
const tools = require('../../agent/mcp/tools/threads.js');
const { loadSidecar } = require('../../agent/mcp/sidecar.js');

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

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
const user = (id, text, extra) => Object.assign({ id, author: 'user', at: '2026-12-09T10:00:00.000Z', text }, extra || {});
const agent = (id, kind, text) => ({ id, author: 'agent', kind, at: '2026-12-09T11:00:00.000Z', text });

function planSidecar(turn) {
  const L = NOTE.split('\n');
  return {
    version: 1, turn: turn || 'agent', note: 'notes/plan.md',
    comments: [
      // Waiting for the agent: the user wrote last.
      { id: 'c_wait', createdAt: '2026-12-09T10:00:00.000Z', state: 'open', anchor: anchor(L, 6, 'Plan > Questions'),
        thread: [user('m_1', 'Why this cache?\nExplain.')] },
      // Waiting for the user: the agent wrote last.
      { id: 'c_you', createdAt: '2026-12-09T10:00:00.000Z', state: 'open', anchor: anchor(L, 11, 'Plan > Notes'),
        thread: [user('m_2', 'Shorter?'), agent('m_3', 'proposal', 'Cut the second sentence.')] },
      // Resolved, nothing to do.
      { id: 'c_done', createdAt: '2026-12-09T10:00:00.000Z', state: 'resolved', anchor: anchor(L, 1, 'Plan'),
        thread: [user('m_4', 'Fine.')] },
      // Resolved with "Send & Resolve" on Accept: the agent still applies the change.
      { id: 'c_pend', createdAt: '2026-12-09T10:00:00.000Z', state: 'resolved', anchor: anchor(L, 7, 'Plan > Questions'),
        thread: [agent('m_5', 'proposal', 'Add a block id.'), user('m_6', '', { verdict: 'accept', resolveAfterApply: true })] },
      // Text gone: the anchor no longer resolves.
      { id: 'c_gone', createdAt: '2026-12-09T10:00:00.000Z', state: 'open',
        anchor: { lineHint: 4, lineCount: 1, quote: 'A paragraph about a removed migration step entirely.', prefix: 'x', suffix: 'y', section: 'Plan > Removed' },
        thread: [user('m_7', 'Still true?')] },
    ],
  };
}

const json = (d) => JSON.stringify(d, null, 2) + '\n';

function setup(files) {
  const dir = tmpVault(Object.assign({
    'notes/plan.md': NOTE,
    'notes/plan.review.json': json(planSidecar()),
    'notes/sub/other.md': 'Alpha\nBeta\n',
    'notes/sub/other.review.json': json({ version: 1, turn: 'user', note: 'notes/sub/other.md', comments: [
      { id: 'c_sub', createdAt: '2026-12-09T10:00:00.000Z', state: 'open', anchor: anchor(['Alpha', 'Beta', ''], 2, ''),
        thread: [user('m_8', 'x'.repeat(250))] },
    ] }),
    'notes/plain.md': 'No sidecar.\n',
    'elsewhere/far.md': 'Far\n',
    'elsewhere/far.review.json': json({ version: 1, turn: 'user', note: 'elsewhere/far.md', comments: [
      { id: 'c_far', createdAt: '2026-12-09T10:00:00.000Z', state: 'open', anchor: anchor(['Far', ''], 1, ''),
        thread: [user('m_9', 'Outside the folder.')] },
    ] }),
  }, files || {}));
  const cfg = { vault: fs.realpathSync(dir), cacheDir: path.join(dir, '.cache'), summaryHeadings: ['Summary'], exclude: ['.obsidian/**'], maxCards: 20, checks: [] };
  const srv = createServer({ name: 'md-review', version: '0', tools, ctx: { cfg, core } });
  const sidecarFile = path.join(cfg.vault, 'notes', 'plan.review.json');
  return { dir: cfg.vault, cfg, srv, sidecarFile };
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

test('the four tools are exported as an array and registered in the index', () => {
  assert.ok(Array.isArray(tools));
  assert.deepStrictEqual(tools.map(t => t.name), ['list_threads', 'reply_thread', 'open_thread', 'hand_back']);
  const all = [].concat(...require('../../agent/mcp/tools/index.js'));
  for (const n of ['read_note', 'list_threads', 'reply_thread', 'open_thread', 'hand_back']) assert.ok(all.some(t => t.name === n), n);
});

// ---------- reply_thread ----------

test('reply_thread appends an agent message with an m_ id and an ISO time', async () => {
  const { srv, sidecarFile } = setup();
  const out = await ok(srv, 'reply_thread', { path: 'notes/plan.md', id: 'c_wait', kind: 'answer', text: 'Because reads repeat.' });
  const c = thread(sidecarFile, 'c_wait');
  assert.strictEqual(c.thread.length, 2);
  const m = c.thread[1];
  assert.strictEqual(m.author, 'agent');
  assert.strictEqual(m.kind, 'answer');
  assert.strictEqual(m.text, 'Because reads repeat.');
  assert.ok(/^m_/.test(m.id), m.id);
  assert.ok(ISO.test(m.at), m.at);
  assert.strictEqual(c.state, 'open', 'an answer keeps the state');
  assert.strictEqual(c.thread[0].text, 'Why this cache?\nExplain.', 'the user message is untouched');
  assert.strictEqual(out, 'Replied to c_wait: state open, turn agent.\nThe review is still on your turn; pass hand_back: true on your last reply of this pass.');
});

test('reply_thread with kind done and no state sets addressed', async () => {
  const { srv, sidecarFile } = setup();
  await ok(srv, 'reply_thread', { path: 'notes/plan.md', id: 'c_wait', kind: 'done', text: 'Done: added the reason.' });
  assert.strictEqual(thread(sidecarFile, 'c_wait').state, 'addressed');
  await ok(srv, 'reply_thread', { path: 'notes/plan.md', id: 'c_you', kind: 'done', text: 'Done.', state: 'open' });
  assert.strictEqual(thread(sidecarFile, 'c_you').state, 'open', 'an explicit state wins');
});

test('resolved without user_asked on a normal thread returns isError and writes nothing', async () => {
  const { srv, sidecarFile } = setup();
  const before = fs.readFileSync(sidecarFile);
  const msg = await err(srv, 'reply_thread', { path: 'notes/plan.md', id: 'c_wait', kind: 'done', text: 'Done.', state: 'resolved' });
  assert.ok(/resolved/.test(msg) && /user_asked/.test(msg), msg);
  assert.ok(fs.readFileSync(sidecarFile).equals(before));
  await ok(srv, 'reply_thread', { path: 'notes/plan.md', id: 'c_wait', kind: 'done', text: 'Done.', state: 'resolved', user_asked: true });
  assert.strictEqual(thread(sidecarFile, 'c_wait').state, 'resolved');
});

test('a pendingApply thread stays resolved whatever state says', async () => {
  const { srv, sidecarFile } = setup();
  const out = await ok(srv, 'reply_thread', { path: 'notes/plan.md', id: 'c_pend', kind: 'done', text: 'Done: added ^q6.', state: 'addressed' });
  const c = thread(sidecarFile, 'c_pend');
  assert.strictEqual(c.state, 'resolved');
  assert.strictEqual(c.thread[2].kind, 'done');
  assert.ok(out.startsWith('Replied to c_pend: state resolved, turn agent.'), out);
});

test('hand_back: true puts "turn": "user" on line 3', async () => {
  const { srv, sidecarFile } = setup();
  assert.strictEqual(fs.readFileSync(sidecarFile, 'utf8').split('\n')[2], '  "turn": "agent",');
  const out = await ok(srv, 'reply_thread', { path: 'notes/plan.md', id: 'c_wait', kind: 'answer', text: 'Ok.', hand_back: true });
  const text = fs.readFileSync(sidecarFile, 'utf8');
  assert.strictEqual(text.split('\n')[2], '  "turn": "user",');
  assert.ok(text.endsWith('}\n'));
  assert.strictEqual(out, 'Replied to c_wait: state open, turn user.');
});

test('a sidecar changed on disk after the first read keeps that change', async () => {
  const { srv, sidecarFile, cfg } = setup();
  const first = loadSidecar(path.join(cfg.vault, 'notes', 'plan.md'));
  assert.ok(first.comments.some(c => c.id === 'c_you'));
  // The plugin appends a user message to another thread meanwhile.
  const onDisk = readJson(sidecarFile);
  onDisk.comments.find(c => c.id === 'c_you').thread.push(user('m_plugin', 'Yes, cut it.', { verdict: 'accept' }));
  fs.writeFileSync(sidecarFile, json(onDisk));
  await ok(srv, 'reply_thread', { path: 'notes/plan.md', id: 'c_wait', kind: 'answer', text: 'Reply.' });
  const after = readJson(sidecarFile);
  assert.strictEqual(after.comments.find(c => c.id === 'c_you').thread.slice(-1)[0].id, 'm_plugin');
  assert.strictEqual(after.comments.find(c => c.id === 'c_wait').thread.slice(-1)[0].text, 'Reply.');
});

test('a broken sidecar stays byte-identical', async () => {
  const { srv, sidecarFile } = setup();
  const broken = Buffer.from('{ "version": 1, "comments": [ oops\n');
  fs.writeFileSync(sidecarFile, broken);
  const a = await err(srv, 'reply_thread', { path: 'notes/plan.md', id: 'c_wait', kind: 'answer', text: 'x' });
  assert.ok(a.startsWith('broken review file: '), a);
  const b = await err(srv, 'open_thread', { path: 'notes/plan.md', block: 'q5', text: 'x' });
  assert.ok(b.startsWith('broken review file: '), b);
  const c = await err(srv, 'list_threads', { path: 'notes/plan.md' });
  assert.ok(c.startsWith('broken review file: '), c);
  assert.ok(fs.readFileSync(sidecarFile).equals(broken));
});

test('reply_thread refuses an unknown id, a bad kind and an empty text', async () => {
  const { srv, sidecarFile } = setup();
  const before = fs.readFileSync(sidecarFile);
  assert.ok((await err(srv, 'reply_thread', { path: 'notes/plan.md', id: 'c_nope', kind: 'answer', text: 'x' })).includes('c_nope'));
  assert.ok(/kind/.test(await err(srv, 'reply_thread', { path: 'notes/plan.md', id: 'c_wait', kind: 'chat', text: 'x' })));
  assert.ok(/text/.test(await err(srv, 'reply_thread', { path: 'notes/plan.md', id: 'c_wait', kind: 'answer', text: '' })));
  assert.ok(/state/.test(await err(srv, 'reply_thread', { path: 'notes/plan.md', id: 'c_wait', kind: 'answer', text: 'x', state: 'closed' })));
  assert.ok(fs.readFileSync(sidecarFile).equals(before));
  // A note without a sidecar has no threads, and no sidecar is created.
  assert.ok((await err(srv, 'reply_thread', { path: 'notes/plain.md', id: 'c_wait', kind: 'answer', text: 'x' })).includes('c_wait'));
  assert.ok(!fs.existsSync(path.join(path.dirname(sidecarFile), 'plain.review.json')));
});

// ---------- open_thread ----------

test('open_thread with block "q5" anchors on the ^q5 line and returns SKIP the second time', async () => {
  const { srv, sidecarFile } = setup();
  const before = readJson(sidecarFile);
  const out = await ok(srv, 'open_thread', { path: 'notes/plan.md', block: 'q5', text: 'Which cache did you mean?' });
  const m = /^Opened (c_\S+) on line 6$/.exec(out);
  assert.ok(m, out);
  const d = readJson(sidecarFile);
  assert.strictEqual(d.turn, 'agent', 'open_thread does not change turn');
  assert.strictEqual(d.comments.length, before.comments.length + 1);
  const c = d.comments[d.comments.length - 1];
  assert.strictEqual(c.id, m[1]);
  assert.strictEqual(c.state, 'open');
  assert.ok(ISO.test(c.createdAt));
  assert.ok(!('readAt' in c));
  assert.deepStrictEqual(c.anchor, { lineHint: 6, lineCount: 1, quote: '- Q5: which cache? ^q5', prefix: '- Q4: which format? ^q4', suffix: '- Q6: no block id here.', section: 'Plan > Questions' });
  assert.strictEqual(c.thread.length, 1);
  assert.strictEqual(c.thread[0].author, 'agent');
  assert.strictEqual(c.thread[0].kind, 'question');
  assert.strictEqual(c.thread[0].text, 'Which cache did you mean?');
  assert.ok(/^m_/.test(c.thread[0].id) && ISO.test(c.thread[0].at));
  const bytes = fs.readFileSync(sidecarFile);
  assert.strictEqual(await ok(srv, 'open_thread', { path: 'notes/plan.md', block: 'q5', text: 'Again?' }), 'SKIP ' + c.id);
  assert.ok(fs.readFileSync(sidecarFile).equals(bytes), 'SKIP writes nothing');
});

test('open_thread anchors on a line range and creates a missing sidecar', async () => {
  const { srv, cfg } = setup();
  const out = await ok(srv, 'open_thread', { path: 'notes/plain.md', lines: '1-2', kind: 'proposal', text: 'Add a heading.' });
  assert.ok(/^Opened c_\S+ on line 1$/.test(out), out);
  const file = path.join(cfg.vault, 'notes', 'plain.review.json');
  const text = fs.readFileSync(file, 'utf8');
  assert.strictEqual(text.split('\n')[2], '  "turn": "user",');
  const d = JSON.parse(text);
  assert.strictEqual(d.note, 'notes/plain.md');
  assert.deepStrictEqual(d.comments[0].anchor, { lineHint: 1, lineCount: 2, quote: 'No sidecar.\n', prefix: '', suffix: '', section: '' });
  assert.strictEqual(d.comments[0].thread[0].kind, 'proposal');
});

test('open_thread refuses a block with no or several matches and a bad range', async () => {
  const { srv, sidecarFile } = setup({ 'notes/twice.md': 'a ^x1\nb ^x1\n' });
  const before = fs.readFileSync(sidecarFile);
  assert.ok(/\^q9: 0 matches, expected 1/.test(await err(srv, 'open_thread', { path: 'notes/plan.md', block: 'q9', text: 'x' })));
  assert.ok(/\^x1: 2 matches, expected 1/.test(await err(srv, 'open_thread', { path: 'notes/twice.md', block: 'x1', text: 'x' })));
  assert.ok(/outside the note/.test(await err(srv, 'open_thread', { path: 'notes/plan.md', lines: '11-40', text: 'x' })));
  assert.ok(/lines/.test(await err(srv, 'open_thread', { path: 'notes/plan.md', lines: 'abc', text: 'x' })));
  assert.ok(/block or lines/.test(await err(srv, 'open_thread', { path: 'notes/plan.md', text: 'x' })));
  assert.ok(/block or lines/.test(await err(srv, 'open_thread', { path: 'notes/plan.md', block: 'q5', lines: '1', text: 'x' })));
  assert.ok(/kind/.test(await err(srv, 'open_thread', { path: 'notes/plan.md', block: 'q5', kind: 'done', text: 'x' })));
  assert.ok(fs.readFileSync(sidecarFile).equals(before));
  assert.ok(!fs.existsSync(path.join(path.dirname(sidecarFile), 'twice.review.json')));
});

// ---------- list_threads ----------

test('list_threads on a folder lists only threads waiting for the agent', async () => {
  const { srv } = setup();
  const out = await ok(srv, 'list_threads', { path: 'notes' });
  assert.strictEqual(out, [
    'notes/plan.md:6 c_wait ^q5 · Waiting for agent · Why this cache? Explain.',
    'notes/plan.md:7 c_pend - · Resolved — agent applies the accepted change · ',
    'notes/plan.md:? c_gone - · Waiting for agent · Still true?',
    'notes/sub/other.md:2 c_sub - · Waiting for agent · ' + 'x'.repeat(200),
    'notes/plan.md: turn agent',
  ].join('\n'));
  assert.ok(!out.includes('c_far') && !out.includes('c_you') && !out.includes('c_done'));
});

test('list_threads waiting "user" and "all", on a note, and with nothing waiting', async () => {
  const { srv } = setup();
  assert.strictEqual(await ok(srv, 'list_threads', { path: 'notes/plan.md', waiting: 'user' }),
    'notes/plan.md:11 c_you - · Proposal — accept, reject or reply · Cut the second sentence.\nnotes/plan.md: turn agent');
  const all = await ok(srv, 'list_threads', { path: 'notes/plan.md', waiting: 'all' });
  assert.deepStrictEqual(all.split('\n').map(l => l.split(' ')[1]), ['c_wait', 'c_you', 'c_pend', 'c_gone', 'turn']);
  assert.strictEqual(await ok(srv, 'list_threads', { path: 'notes/plain.md' }), 'No threads waiting for agent.');
  assert.strictEqual(await ok(srv, 'list_threads', { path: 'elsewhere', waiting: 'user' }), 'No threads waiting for user.');
  // The whole vault, with the default waiting.
  assert.ok((await ok(srv, 'list_threads', { path: '.' })).includes('elsewhere/far.md:1 c_far - · Waiting for agent · Outside the folder.'));
  assert.ok(/waiting/.test(await err(srv, 'list_threads', { path: 'notes', waiting: 'nobody' })));
  assert.ok(/no such note or folder/.test(await err(srv, 'list_threads', { path: 'missing' })));
});

test('list_threads survives a hand-written thread without messages', async () => {
  const { srv } = setup({ 'bare.md': 'One\n', 'bare.review.json': json({ version: 1, note: 'bare.md', comments: [
    { id: 'c_bare', state: 'open', anchor: anchor(['One', ''], 1, ''), thread: [] },
  ] }) });
  assert.strictEqual(await ok(srv, 'list_threads', { path: 'bare.md' }), 'bare.md:1 c_bare - · Waiting for agent · ');
});

test('list_threads on a folder skips a note with a broken review file and names it', async () => {
  const { srv, sidecarFile } = setup();
  fs.writeFileSync(sidecarFile, '{ oops\n');
  const out = await ok(srv, 'list_threads', { path: 'notes' });
  assert.strictEqual(out, [
    'notes/sub/other.md:2 c_sub - · Waiting for agent · ' + 'x'.repeat(200),
    'notes/plan.md: broken review file',
  ].join('\n'));
  const only = await ok(srv, 'list_threads', { path: 'notes', waiting: 'user' });
  assert.strictEqual(only, 'No threads waiting for user.\nnotes/plan.md: broken review file');
});

test('list_threads describes that waiting "all" includes resolved threads waiting for an accepted change', () => {
  const d = tools.find(t => t.name === 'list_threads').description;
  assert.ok(/"all" \([^)]*resolved threads whose accepted change is not applied yet/.test(d), d);
});

test('list_threads collapses CRLF line breaks and indentation in the last message to one space', async () => {
  const L = NOTE.split('\n');
  const { srv } = setup({ 'crlf.md': NOTE, 'crlf.review.json': json({ version: 1, note: 'crlf.md', comments: [
    { id: 'c_crlf', state: 'open', anchor: anchor(L, 11, 'Plan > Notes'), thread: [user('m_c', 'First line.\r\n   Second line.\r\n\r\nThird.')] },
  ] }) });
  assert.strictEqual(await ok(srv, 'list_threads', { path: 'crlf.md' }), 'crlf.md:11 c_crlf - · Waiting for agent · First line. Second line. Third.');
});

test('list_threads gives the next step of an empty thread that is not on the agent\'s turn', async () => {
  const { srv } = setup({ 'bare.md': 'One\n', 'bare.review.json': json({ version: 1, note: 'bare.md', comments: [
    { id: 'c_addr', state: 'addressed', anchor: anchor(['One', ''], 1, ''), thread: [] },
  ] }) });
  assert.strictEqual(await ok(srv, 'list_threads', { path: 'bare.md', waiting: 'user' }), 'bare.md:1 c_addr - · Check the change, then resolve · ');
});

test('list_threads names a note handed to the agent even when no thread waits', async () => {
  const L = NOTE.split('\n');
  const { srv } = setup({ 'idle.md': NOTE, 'idle.review.json': json({ version: 1, turn: 'agent', note: 'idle.md', comments: [
    { id: 'c_idle', state: 'resolved', anchor: anchor(L, 11, 'Plan > Notes'), thread: [user('m_i', 'Fine.')] },
  ] }) });
  assert.strictEqual(await ok(srv, 'list_threads', { path: 'idle.md' }), 'No threads waiting for agent.\nidle.md: turn agent');
  assert.strictEqual(await ok(srv, 'list_threads', { path: 'notes/sub/other.md' }).then(o => o.includes('turn')), false);
});

// ---------- hand_back ----------

test('hand_back sets the turn to user on line 3 and changes nothing else', async () => {
  const { srv, sidecarFile } = setup();
  const before = readJson(sidecarFile);
  assert.strictEqual(await ok(srv, 'hand_back', { path: 'notes/plan.md' }), 'Handed back notes/plan.md: turn user (was agent).');
  const text = fs.readFileSync(sidecarFile, 'utf8');
  assert.strictEqual(text.split('\n')[2], '  "turn": "user",');
  assert.deepStrictEqual(readJson(sidecarFile).comments, before.comments);
  assert.strictEqual(await ok(srv, 'hand_back', { path: 'notes/plan.md' }), 'Handed back notes/plan.md: turn user (was user).');
});

test('hand_back on a note without a review file writes nothing', async () => {
  const { srv, dir } = setup();
  assert.strictEqual(await ok(srv, 'hand_back', { path: 'notes/plain.md' }), 'notes/plain.md has no review file; nothing to hand back.');
  assert.ok(!fs.existsSync(path.join(dir, 'notes', 'plain.review.json')));
  assert.ok(/no such note/.test(await err(srv, 'hand_back', { path: 'notes/missing.md' })));
});

test('hand_back keeps a broken review file byte-identical', async () => {
  const { srv, sidecarFile } = setup();
  fs.writeFileSync(sidecarFile, '{ oops\n');
  assert.ok(/broken review file/.test(await err(srv, 'hand_back', { path: 'notes/plan.md' })));
  assert.strictEqual(fs.readFileSync(sidecarFile, 'utf8'), '{ oops\n');
});

run();
