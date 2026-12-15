// Shared test helpers for the MCP server tests.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

// Runs the registered tests in order; stops with a non-zero exit on the first failure.
async function run() {
  let passed = 0;
  for (const { name, fn } of tests) {
    try { await fn(); } catch (e) {
      console.error('not ok - ' + name);
      console.error(e && e.stack || e);
      process.exit(1);
    }
    passed++;
    console.log('ok - ' + name);
  }
  console.log(`${passed} tests passed`);
}

// Creates a fresh vault folder with an empty .obsidian/ and the given files ({relPath: content}).
function tmpVault(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdr-vault-'));
  fs.mkdirSync(path.join(dir, '.obsidian'));
  for (const [rel, content] of Object.entries(files || {})) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

module.exports = { test, run, tmpVault };
