#!/usr/bin/env node
// MCP server over stdio: newline-delimited JSON-RPC on stdin/stdout. Logs go to stderr only.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { createServer } = require('./protocol');
const { loadConfig } = require('./config');

function die(msg) { console.error(msg); process.exit(1); }

const root = path.join(__dirname, '..', '..');
const corePath = path.join(root, 'dist', 'core.js');
if (!fs.existsSync(corePath)) die('dist/core.js not found: run ./build.sh first');

const argv = process.argv.slice(2);
const ci = argv.indexOf('--config');
let cfg;
try { cfg = loadConfig(ci >= 0 ? argv[ci + 1] : undefined); } catch (e) { die(e.message); }

const core = require(corePath);
const version = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')).version;
const tools = [].concat(...require('./tools'));
const server = createServer({ name: 'md-review', version, tools, ctx: { cfg, core } });

// Pipe writes are asynchronous on macOS: exit only after the last write is flushed,
// or a large last response is cut.
let flushed = Promise.resolve();
function send(obj) {
  const line = JSON.stringify(obj) + '\n';
  flushed = new Promise((resolve) => process.stdout.write(line, resolve));
}

let pending = 0, ended = false;
function maybeExit() { if (ended && pending === 0) flushed.then(() => process.exit(0)); }

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch (e) {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  pending++;
  Promise.resolve(server.handle(msg))
    .then((res) => { if (res) send(res); })
    .catch((e) => { console.error(e && e.stack || e); send({ jsonrpc: '2.0', id: msg && msg.id !== undefined ? msg.id : null, error: { code: -32603, message: 'Internal error' } }); })
    .finally(() => { pending--; maybeExit(); });
});
rl.on('close', () => { ended = true; maybeExit(); });
