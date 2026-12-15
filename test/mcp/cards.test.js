// Run: node test/mcp/cards.test.js   (needs dist/core.js: ./build.sh)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run, tmpVault } = require('./helpers');
const { createServer } = require('../../agent/mcp/protocol.js');
const core = require('../../dist/core.js');
const { cardsFor } = require('../../agent/mcp/cards.js');
const readTools = require('../../agent/mcp/tools/read-note.js');
const threadTools = require('../../agent/mcp/tools/threads.js');

const PLAN = [
  '---',                                                   // 1
  'status: active',                                        // 2
  '---',                                                   // 3
  '# Cache plan',                                          // 4
  '',                                                      // 5
  '## Summary',                                            // 6
  '',                                                      // 7
  'The cache keeps **parsed notes** in memory. It drops them after ten minutes! The third sentence is not shown.', // 8
  'Second line of the same paragraph.',                    // 9
  '',                                                      // 10
  '## Questions',                                          // 11
  '',                                                      // 12
  '- **Q5. Which cache do we use?** Pick one of the two. ^q5', // 13
  '- Plain item without bold. It has two sentences. ^p2',  // 14
  '',                                                      // 15
  '## Details',                                            // 16
  '',                                                      // 17
  'Details paragraph one. Two. Three.',                    // 18
  'See [[#^q5]] and [[plan#Details]].',                    // 19
].join('\n') + '\n';

const BARE = 'First paragraph here. Second sentence. Third.\n\nMore text.\n';
const MINUTE = '# Minute note\n\nIntro that is not the summary.\n\n### in ONE minute\n\nShort answer? Yes.\n';

const SUM = 'The cache keeps parsed notes in memory. It drops them after ten minutes!';
const PLAN_HEAD = 'Cache plan (status: active): ' + SUM;

function setup(files) {
  const dir = tmpVault(Object.assign({
    'notes/plan.md': PLAN,
    'notes/bare.md': BARE,
    'notes/minute.md': MINUTE,
    'a/dup.md': 'A\n',
    'b/dup.md': 'B\n',
    'pics/image.png': 'png',
  }, files || {}));
  const cfg = { vault: fs.realpathSync(dir), cacheDir: path.join(dir, '.cache'), summaryHeadings: ['Summary', 'In one minute'], exclude: ['.obsidian/**'], maxCards: 20, checks: [] };
  return { dir: cfg.vault, cfg };
}

const lines = (s) => s.split('\n');

test('a table link with an escaped alias pipe gives the card of its target', () => {
  const { cfg } = setup();
  const out = cardsFor(cfg, '| a | [[plan\\|P]] | [[plan#^q5\\|Q]] |', 'notes/bare.md', null);
  assert.strictEqual(out, 'Link cards:\n[[plan]] → ' + PLAN_HEAD + '\n[[plan#^q5]] → ' + PLAN_HEAD + ' — Q5: Which cache do we use?');
});

test('a link to #^q5 in another note gives title, status, two summary sentences and the bold sentence', () => {
  const { cfg } = setup();
  const out = cardsFor(cfg, 'See [[plan#^q5|the question]] here.', 'notes/bare.md', null);
  assert.strictEqual(out, 'Link cards:\n[[plan#^q5]] → ' + PLAN_HEAD + ' — Q5: Which cache do we use?');
});

test('an item without bold gives its first sentence and ^id; a missing id or heading is named', () => {
  const { cfg } = setup();
  const out = cardsFor(cfg, '[[plan#^p2]] [[plan#^zz]] [[plan#Nope]]', 'notes/bare.md', null);
  assert.deepStrictEqual(lines(out), [
    'Link cards:',
    '[[plan#^p2]] → ' + PLAN_HEAD + ' — ^p2: Plain item without bold.',
    '[[plan#^zz]] → ' + PLAN_HEAD + ' — ^zz not found',
    '[[plan#Nope]] → ' + PLAN_HEAD + ' — #Nope not found',
  ]);
});

test('a bold span that holds only the label gives the first sentence after the label', () => {
  const { cfg } = setup({ 'notes/labelonly.md': '# Label only\n\n- **Q5.** Which cache do we use? Pick one. ^q5\n' });
  assert.strictEqual(cardsFor(cfg, '[[labelonly#^q5]]', 'notes/plan.md', null),
    'Link cards:\n[[labelonly#^q5]] → Label only: Q5. Which cache do we use? (no summary) — Q5: Which cache do we use?');
});

test('a heading link gives the first two sentences of that section', () => {
  const { cfg } = setup();
  assert.strictEqual(cardsFor(cfg, '[[notes/plan#details]]', 'notes/bare.md', null),
    'Link cards:\n[[notes/plan#details]] → Cache plan (status: active): Details paragraph one. Two.');
});

test('a note without a summary heading gives its first paragraph and (no summary)', () => {
  const { cfg } = setup();
  assert.strictEqual(cardsFor(cfg, '[[bare]]', 'notes/plan.md', null),
    'Link cards:\n[[bare]] → bare: First paragraph here. Second sentence. (no summary)');
});

test('a summary heading matches case-insensitively at any level', () => {
  const { cfg } = setup();
  assert.strictEqual(cardsFor(cfg, '[[Minute]]', 'notes/plan.md', null),
    'Link cards:\n[[Minute]] → Minute note: Short answer? Yes.');
});

test('missing and ambiguous targets; embeds and attachments get no card', () => {
  const { cfg } = setup();
  const out = cardsFor(cfg, '[[ghost]] [[dup]] ![[plan]] [[image.png]] [[pics/image.png|pic]]', 'notes/plan.md', null);
  assert.deepStrictEqual(lines(out), ['Link cards:', '[[ghost]] → not found', '[[dup]] → ambiguous: a/dup.md, b/dup.md']);
  assert.strictEqual(cardsFor(cfg, 'No links at all. ![[plan]]', 'notes/plan.md', null), '');
});

test('a same-note link inside the shown lines gives no card; outside it does', () => {
  const { cfg } = setup();
  assert.strictEqual(cardsFor(cfg, '[[#^q5]] [[plan#^q5]] [[#Details]]', 'notes/plan.md', { from: 1, to: 19 }), '');
  assert.strictEqual(cardsFor(cfg, '[[#^q5]] [[plan#^q5]]', 'notes/plan.md', { from: 15, to: 19 }),
    'Link cards:\n[[#^q5]] → ' + PLAN_HEAD + ' — Q5: Which cache do we use?');
});

test('cards are deduplicated by note and fragment', () => {
  const { cfg } = setup();
  const out = cardsFor(cfg, '[[bare]] [[Bare|again]] [[notes/bare]] [[plan#^q5]] [[plan#^q5|x]]', 'notes/minute.md', null);
  assert.strictEqual(lines(out).length, 3, out);
});

test('25 links give 20 cards and one line about the rest; the vault is listed once', () => {
  const files = {};
  for (let i = 1; i <= 25; i++) files[`many/n${String(i).padStart(2, '0')}.md`] = `# N${i}\n\nText ${i}.\n`;
  const { cfg } = setup(files);
  const text = Object.keys(files).map(f => `[[${path.basename(f, '.md')}]]`).join(' ');
  const real = fs.readdirSync;
  let rootReads = 0;
  fs.readdirSync = function (p, ...rest) { if (path.resolve(String(p)) === cfg.vault) rootReads++; return real.call(this, p, ...rest); };
  let out;
  try { out = cardsFor(cfg, text, 'notes/plan.md', null); } finally { fs.readdirSync = real; }
  const ls = lines(out);
  assert.strictEqual(ls.length, 22, out);
  assert.strictEqual(ls[1], '[[n01]] → N1: Text 1. (no summary)');
  assert.strictEqual(ls[20], '[[n20]] → N20: Text 20. (no summary)');
  assert.strictEqual(ls[21], '… 5 more links without cards');
  assert.strictEqual(rootReads, 1);
});

// ---------- the tools ----------

function anchor(ls, n) {
  return { lineHint: n, lineCount: 1, quote: ls[n - 1], prefix: ls[n - 2] || '', suffix: ls[n] || '', section: '' };
}
const user = (id, text) => ({ id, author: 'user', at: '2026-12-09T10:00:00.000Z', text });
const json = (d) => JSON.stringify(d, null, 2) + '\n';

const DOC = [
  '# Doc',          // 1
  '',               // 2
  'Line with [[bare]].', // 3
  'Line with [[Minute]].', // 4
  'Plain line.',    // 5
].join('\n') + '\n';

function toolSetup() {
  const L = DOC.split('\n');
  const long = 'y'.repeat(250) + ' see [[plan#^q5]]';
  const { cfg } = setup({
    'doc.md': DOC,
    'doc.review.json': json({ version: 1, turn: 'agent', note: 'doc.md', comments: [
      { id: 'c_a', createdAt: '2026-12-09T10:00:00.000Z', state: 'open', anchor: anchor(L, 5), thread: [user('m_1', long)] },
      { id: 'c_b', createdAt: '2026-12-09T10:00:00.000Z', state: 'resolved', anchor: anchor(L, 5), thread: [user('m_2', 'Done, see [[dup]].')] },
    ] }),
  });
  const srv = createServer({ name: 'md-review', version: '0', tools: [...readTools, ...threadTools], ctx: { cfg, core } });
  return { cfg, srv };
}

async function ok(srv, name, args) {
  const r = await srv.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  assert.ok(!r.result.isError, 'unexpected error: ' + r.result.content[0].text);
  return r.result.content[0].text;
}

test('read_note appends cards for links in the shown lines and in printed thread messages', async () => {
  const { srv } = toolSetup();
  const out = await ok(srv, 'read_note', { path: 'doc.md', lines: '3-5' });
  const [view, cards] = out.split('\n\nLink cards:\n');
  assert.ok(view.includes('5\tPlain line.'), out);
  assert.deepStrictEqual(lines(cards), [
    '[[bare]] → bare: First paragraph here. Second sentence. (no summary)',
    '[[Minute]] → Minute note: Short answer? Yes.',
    '[[plan#^q5]] → ' + PLAN_HEAD + ' — Q5: Which cache do we use?',
  ]);
  // Line 3 not shown, resolved thread not printed: no cards for [[bare]] or [[dup]].
  const part = await ok(srv, 'read_note', { path: 'doc.md', lines: '4-5' });
  assert.ok(!part.includes('[[bare]] →') && !part.includes('[[dup]] →'), part);
  assert.ok(!(await ok(srv, 'read_note', { path: 'doc.md', lines: '5', threads: 'none' })).includes('Link cards'));
});

test('a link in a thread message of list_threads output gets a card', async () => {
  const { srv } = toolSetup();
  const out = await ok(srv, 'list_threads', { path: 'doc.md' });
  const [list, cards] = out.split('\n\nLink cards:\n');
  assert.strictEqual(list, 'doc.md:5 c_a - · Waiting for agent · ' + 'y'.repeat(200) + '\ndoc.md: turn agent');
  assert.strictEqual(cards, '[[plan#^q5]] → ' + PLAN_HEAD + ' — Q5: Which cache do we use?');
  // The resolved thread is listed with waiting "all"? No: it is resolved and not pending, so no [[dup]] card.
  assert.ok(!(await ok(srv, 'list_threads', { path: '.', waiting: 'all' })).includes('[[dup]]'));
});

run();
