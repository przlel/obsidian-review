// Registry of tool modules; each module exports an array of tools. server.js registers them all.
module.exports = [
  require('./read-note'),
  require('./threads'),
  require('./edit'),
  require('./lookup'),
  require('./commands'),
];
