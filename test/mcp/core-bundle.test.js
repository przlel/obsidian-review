// Run: node test/mcp/core-bundle.test.js  (after ./build.sh, which writes dist/core.js)
const assert = require('assert');
const { test, run } = require('./helpers');
const core = require('../../dist/core.js');

test('core bundle exports anchor functions', () => {
  for (const k of ['buildAnchor', 'headingPaths', 'resolveAnchor', 'blockId', 'normalizeData']) assert.strictEqual(typeof core[k], 'function');
  assert.strictEqual(core.blockId('- **Q5. x** ^q5'), 'q5');
});

run();
