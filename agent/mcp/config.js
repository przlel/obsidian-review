// Configuration loader for the MCP server.
const fs = require('fs');
const os = require('os');
const path = require('path');

function expandHome(p) {
  if (typeof p !== 'string') return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function expandCommand(c, what) {
  if (c === undefined) return undefined;
  if (!c || !Array.isArray(c.command) || !c.command.length) throw new Error(`config: "${what}.command" must be a non-empty array`);
  const out = Object.assign({}, c, { command: c.command.slice() });
  out.command[0] = expandHome(out.command[0]);
  return out;
}

function defaultConfigPath() {
  return process.env.MD_REVIEW_MCP_CONFIG || path.join(os.homedir(), '.config', 'md-review-mcp', 'config.json');
}

// loadConfig(path?) -> Config. Reads a JSON file; a relative "vault" or "cacheDir" is resolved against the file's folder.
function loadConfig(file) {
  const cfgPath = path.resolve(expandHome(file || defaultConfigPath()));
  let raw;
  try { raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch (e) {
    throw new Error(`cannot read config ${cfgPath}: ${e.message}`);
  }
  if (!raw || typeof raw.vault !== 'string' || !raw.vault) throw new Error(`config ${cfgPath}: "vault" is required`);
  const vaultPath = path.resolve(path.dirname(cfgPath), expandHome(raw.vault));
  let vault;
  try {
    vault = fs.realpathSync(vaultPath);
    if (!fs.statSync(vault).isDirectory()) throw new Error('not a folder');
  } catch (e) {
    throw new Error(`config ${cfgPath}: "vault" is not an existing folder: ${vaultPath}`);
  }
  const cfg = {
    vault,
    cacheDir: path.resolve(path.dirname(cfgPath), expandHome(raw.cacheDir || '~/.cache/md-review-mcp')),
    summaryHeadings: Array.isArray(raw.summaryHeadings) ? raw.summaryHeadings.slice() : ['Summary', 'In one minute'],
    exclude: Array.isArray(raw.exclude) ? raw.exclude.slice() : ['.obsidian/**', '**/_archive/**'],
    maxCards: Number.isInteger(raw.maxCards) && raw.maxCards > 0 ? raw.maxCards : 20,
    checks: (Array.isArray(raw.checks) ? raw.checks : []).map((c, i) => {
      const e = expandCommand(c, `checks[${i}]`);
      if (typeof e.name !== 'string' || typeof e.when !== 'string') throw new Error(`config: checks[${i}] needs "name" and "when"`);
      return e;
    }),
  };
  const move = expandCommand(raw.move, 'move');
  const render = expandCommand(raw.render, 'render');
  if (move) cfg.move = move;
  if (render) cfg.render = render;
  return cfg;
}

module.exports = { loadConfig, expandHome };
