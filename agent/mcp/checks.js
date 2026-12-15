// Configured note checks (D3): each runs as an argv without a shell, in the vault folder.
const { spawn } = require('child_process');
const { matchGlob } = require('./vault');

const OUTPUT_CHARS = 4000;
const CHECK_TIMEOUT_MS = 120 * 1000;
// Bytes kept from a command's output before decoding; enough for OUTPUT_CHARS characters (one UTF-16
// unit takes at most 3 bytes). The rest is read and dropped, so the command never blocks on a full pipe.
const KEEP_BYTES = OUTPUT_CHARS * 4;
// After the command exits, how long to wait for its output pipes to close: a child it left
// running in the background may hold them open.
const CLOSE_GRACE_MS = 500;

// The first OUTPUT_CHARS UTF-16 units of text, one less when the cut would split a surrogate pair.
function cut(text) {
  if (text.length <= OUTPUT_CHARS) return text;
  const last = text.charCodeAt(OUTPUT_CHARS - 1);
  return text.slice(0, last >= 0xD800 && last <= 0xDBFF ? OUTPUT_CHARS - 1 : OUTPUT_CHARS);
}

// runCommand(argv, { cwd, timeoutMs }) -> Promise<{ code, output }>. stdout and stderr are
// combined in arrival order and cut to 4000 characters; standard input is empty. code is the exit
// code, 'timeout', 'not found' (no such command), or the error code or signal name for any other failure.
function runCommand(argv, opts) {
  const { cwd, timeoutMs } = opts || {};
  return new Promise((resolve) => {
    const chunks = [];
    let kept = 0, timedOut = false, done = false, child;
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      resolve({ code, output: cut(Buffer.concat(chunks).toString('utf8')) });
    };
    const collect = (buf) => {
      if (kept >= KEEP_BYTES) return;
      // A copy, so the rest of a large chunk is not kept alive.
      chunks.push(Buffer.from(buf.subarray(0, KEEP_BYTES - kept)));
      kept += Math.min(buf.length, KEEP_BYTES - kept);
    };
    // Own process group, so a timeout also stops what the command started.
    const killAll = () => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (e) {
        try { child.kill('SIGKILL'); } catch (_) { /* gone */ }
      }
    };
    let grace = null;
    try {
      child = spawn(argv[0], argv.slice(1), { cwd, shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ code: e.code === 'ENOENT' ? 'not found' : String(e.code || e.message), output: '' });
    }
    const timer = timeoutMs ? setTimeout(() => { timedOut = true; killAll(); finish('timeout'); }, timeoutMs) : null;
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (e) => finish(e.code === 'ENOENT' ? 'not found' : String(e.code || e.message)));
    let exitCode = null;
    child.on('exit', (code, signal) => {
      exitCode = code !== null ? code : signal;
      grace = setTimeout(() => finish(timedOut ? 'timeout' : exitCode), CLOSE_GRACE_MS);
    });
    child.on('close', (code, signal) => finish(timedOut ? 'timeout' : (code !== null ? code : signal)));
  });
}

// runChecks(cfg, rel, abs) -> Promise<string>: the "Checks:" block for a note. Runs, in config
// order, every check whose `when` glob matches the vault-relative path; `{note}` in any
// argument becomes the note's absolute path.
async function runChecks(cfg, rel, abs) {
  const checks = (cfg.checks || []).filter(c => matchGlob(c.when, rel));
  if (!checks.length) return 'Checks: none for this note.';
  const out = ['Checks:'];
  for (const c of checks) {
    const argv = c.command.map(a => String(a).split('{note}').join(abs));
    const r = await runCommand(argv, { cwd: cfg.vault, timeoutMs: CHECK_TIMEOUT_MS });
    if (r.code === 0) { out.push(`PASS ${c.name}`); continue; }
    out.push(`FAIL ${c.name} (exit ${r.code})`);
    const text = r.output.replace(/\s+$/, '');
    if (text) for (const line of text.split('\n')) out.push(/\S/.test(line) ? '  ' + line : '');
  }
  return out.join('\n');
}

module.exports = { runCommand, runChecks, OUTPUT_CHARS, CHECK_TIMEOUT_MS };
