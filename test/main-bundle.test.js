// Run: node test/main-bundle.test.js  (after ./build.sh, which writes dist/main.js)
// Loads the shipped plugin bundle with stubs for the Obsidian and CodeMirror modules.
const Module = require('module');
const path = require('path');
const assert = require('assert');
const stub = { Plugin: class {}, ItemView: class {}, PluginSettingTab: class {}, Notice: class {}, MarkdownView: class {}, Setting: class {},
  StateField: { define: () => ({}) }, StateEffect: { define: () => ({ of: v => v }) }, EditorState: {},
  EditorView: {}, Decoration: {}, WidgetType: class {}, GutterMarker: class {}, gutter: () => ({}), showTooltip: {} };
const orig = Module._load;
Module._load = function (req, ...rest) { return ['obsidian', '@codemirror/state', '@codemirror/view'].includes(req) ? stub : orig.call(this, req, ...rest); };

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('ok -', name); };
const main = require(path.join(__dirname, '../dist/main.js'));
t('dist/main.js loads and exports the plugin class', () => assert.strictEqual(typeof main, 'function'));
t('dist/main.js exports the core functions', () => assert.strictEqual(typeof main.core.resolveAnchor, 'function'));
console.log(`${passed} tests passed`);
