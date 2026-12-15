// Run: node test/mcp/protocol.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { test, run, tmpVault } = require('./helpers');
const { createServer, ToolError } = require('../../agent/mcp/protocol.js');

const dummy = {
  name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  run: async (args) => 'got ' + args.text,
};
const failing = {
  name: 'fail', description: 'Always fails', inputSchema: { type: 'object' },
  run: async () => { throw new ToolError('nope'); },
};
const srv = createServer({ name: 'md-review', version: '9.9.9', tools: [dummy, failing] });

test('initialize echoes a supported version', async () => {
  const r = await srv.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.strictEqual(r.id, 1);
  assert.strictEqual(r.result.protocolVersion, '2025-06-18');
  assert.ok(r.result.capabilities.tools);
  assert.strictEqual(r.result.serverInfo.name, 'md-review');
  assert.strictEqual(r.result.serverInfo.version, '9.9.9');
});

test('initialize falls back for an unknown version', async () => {
  const r = await srv.handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
  assert.strictEqual(r.result.protocolVersion, '2025-06-18');
  const r2 = await srv.handle({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  assert.strictEqual(r2.result.protocolVersion, '2024-11-05');
});

test('notifications get no response', async () => {
  assert.strictEqual(await srv.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
});

test('tools/list lists the tools', async () => {
  const r = await srv.handle({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
  const t = r.result.tools.find(x => x.name === 'echo');
  assert.strictEqual(t.description, 'Echo text');
  assert.strictEqual(t.inputSchema.type, 'object');
  assert.strictEqual(t.run, undefined);
});

test('tools/call returns the tool text', async () => {
  const r = await srv.handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hi' } } });
  assert.deepStrictEqual(r.result, { content: [{ type: 'text', text: 'got hi' }] });
});

test('ToolError becomes isError result', async () => {
  const r = await srv.handle({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'fail', arguments: {} } });
  assert.deepStrictEqual(r.result, { content: [{ type: 'text', text: 'nope' }], isError: true });
});

test('unexpected exception also becomes isError result', async () => {
  const s = createServer({ name: 'x', version: '1', tools: [{ name: 'boom', description: '', inputSchema: {}, run: async () => { throw new Error('kaboom'); } }] });
  const orig = console.error; console.error = () => {};
  const r = await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'boom' } });
  console.error = orig;
  assert.strictEqual(r.result.isError, true);
  assert.strictEqual(r.result.content[0].text, 'kaboom');
});

test('unknown tool and unknown method return errors', async () => {
  const a = await srv.handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'zzz' } });
  assert.strictEqual(a.error.code, -32602);
  const b = await srv.handle({ jsonrpc: '2.0', id: 8, method: 'nope/nothing' });
  assert.strictEqual(b.error.code, -32601);
});

test('ctx is passed to the tool', async () => {
  const s = createServer({ name: 'x', version: '1', ctx: { k: 5 }, tools: [{ name: 'c', description: '', inputSchema: {}, run: async (a, ctx) => String(ctx.k) }] });
  const r = await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'c' } });
  assert.strictEqual(r.result.content[0].text, '5');
});

test('createServer throws on a duplicate tool name', () => {
  assert.throws(() => createServer({ name: 'x', version: '1', tools: [dummy, Object.assign({}, dummy)] }), /duplicate tool name: echo/);
});

test('the tool index registers exactly the thirteen tools', () => {
  const all = [].concat(...require('../../agent/mcp/tools/index.js'));
  assert.deepStrictEqual(all.map(t => t.name).sort(), [
    'read_note', 'list_threads', 'reply_thread', 'open_thread', 'edit_note', 'write_note',
    'outline', 'find_label', 'search', 'list_notes', 'move_note', 'render_diagrams', 'hand_back',
  ].sort());
  for (const t of all) {
    assert.ok(t.description && t.inputSchema && t.inputSchema.type === 'object' && typeof t.run === 'function', t.name);
  }
});

test('spawned server lists the thirteen tools', async () => {
  const dir = tmpVault({});
  const cfg = path.join(dir, 'cfg.json');
  fs.writeFileSync(cfg, JSON.stringify({ vault: dir }));
  const child = spawn(process.execPath, [path.join(__dirname, '../../agent/mcp/server.js'), '--config', cfg]);
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stdin.end('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
  await new Promise(r => child.on('close', r));
  assert.strictEqual(JSON.parse(out).result.tools.length, 13);
});

test('spawned server answers ping and reports bad JSON', async () => {
  const dir = tmpVault({});
  const cfg = path.join(dir, 'cfg.json');
  fs.writeFileSync(cfg, JSON.stringify({ vault: dir }));
  const child = spawn(process.execPath, [path.join(__dirname, '../../agent/mcp/server.js'), '--config', cfg]);
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  child.stdin.write('not json\n');
  child.stdin.end();
  await new Promise(r => child.on('close', r));
  const lines = out.split('\n').filter(Boolean).map(l => JSON.parse(l));
  assert.strictEqual(lines.length, 2);
  const ping = lines.find(l => l.id === 1);
  assert.deepStrictEqual(ping.result, {});
  const bad = lines.find(l => l.id === null);
  assert.strictEqual(bad.error.code, -32700);
});

run();
