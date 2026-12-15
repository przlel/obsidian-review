// Tools that run configured commands (D3): move_note and render_diagrams. Each command is an argv
// run without a shell, in the vault folder; placeholders such as "{note}" are replaced in every argument.
const fs = require('fs');
const path = require('path');
const { ToolError } = require('../protocol');
const { resolveNote } = require('../vault');
const { runCommand } = require('../checks');

const MOVE_TIMEOUT_MS = 120 * 1000;
const RENDER_TIMEOUT_MS = 120 * 1000;

function needText(args, key) {
  if (typeof args[key] !== 'string' || !args[key].trim()) throw new ToolError(`${key} is required`);
  return args[key];
}

function resolveOrFail(cfg, p) {
  try { return resolveNote(cfg, p); } catch (e) { throw new ToolError(e.message); }
}

function statOf(abs) {
  try { return fs.statSync(abs); } catch (e) { return null; }
}

// The note named by args.path; it must exist.
function noteOf(ctx, args) {
  const p = needText(args, 'path');
  const note = resolveOrFail(ctx.cfg, p);
  const st = statOf(note.abs);
  if (!st || !st.isFile()) throw new ToolError(`no such note: ${p}`);
  return note;
}

// Replaces each "{key}" of values in every argument, in one pass (split and join, no replace): a value
// that contains a placeholder is not replaced again, and "$" in a value is taken literally.
function fill(argv, values) {
  const keys = Object.keys(values).map(k => '\\{' + k + '\\}');
  const pattern = new RegExp('(' + keys.join('|') + ')');
  return argv.map(a => String(a).split(pattern)
    .map((part, i) => (i % 2 === 1 ? values[part.slice(1, -1)] : part)).join(''));
}

// The command's output without trailing white space, or no line at all when it is empty.
function outputLines(output) {
  const text = output.replace(/\s+$/, '');
  return text ? [text] : [];
}

const moveNote = {
  name: 'move_note',
  description: 'Move a note into another folder of the vault, optionally under a new name, instead of mv. Runs '
    + 'the configured "move" command, which also moves the note\'s review file and updates links to the note. '
    + 'Fails when no move command is configured.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Note path, relative to the vault or absolute.' },
      to: { type: 'string', description: 'Destination folder, relative to the vault or absolute; "." is the vault root.' },
      name: { type: 'string', description: 'New note name, a plain file name without "/" and not starting with "-"; works only when the move command has "renameArgs".' },
    },
    required: ['path', 'to'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const move = ctx.cfg.move;
    if (!move) {
      throw new ToolError('move_note needs a "move" command in the server configuration. Moving a note must also '
        + 'move its <note>.review.json review file and update the links to the note, so the server does not move '
        + 'files itself. Ask the user to move the note, or to configure a "move" command.');
    }
    const note = noteOf(ctx, args);
    const dest = resolveOrFail(ctx.cfg, needText(args, 'to'));
    const st = statOf(dest.abs);
    if (st && !st.isDirectory()) throw new ToolError(`not a folder: ${args.to}`);
    const name = args.name === undefined || args.name === null ? '' : args.name;
    if (typeof name !== 'string') throw new ToolError('name must be a string');
    // The name reaches the move command as is: a folder part would move the note elsewhere, even outside the vault.
    if (name && (/[\/\\\0]/.test(name) || name === '.' || name === '..')) {
      throw new ToolError(`name must be a plain file name, without "/", "\\" or a folder part: ${JSON.stringify(name)}`);
    }
    // A leading "-" could be read as an option by the move command.
    if (name.startsWith('-')) throw new ToolError(`name must not start with "-": ${JSON.stringify(name)}`);
    if (name && !Array.isArray(move.renameArgs)) throw new ToolError('name needs "renameArgs" in the configured move command');
    const argv = fill(move.command.concat(name ? move.renameArgs : []), { source: note.abs, destination: dest.abs, name });
    const r = await runCommand(argv, { cwd: ctx.cfg.vault, timeoutMs: MOVE_TIMEOUT_MS });
    if (r.code !== 0) throw new ToolError([`move failed (exit ${r.code})`].concat(outputLines(r.output)).join('\n'));
    return [`Moved ${note.rel} to ${dest.rel || '.'}`].concat(outputLines(r.output)).join('\n');
  },
};

const renderDiagrams = {
  name: 'render_diagrams',
  description: 'Render the diagrams of a note with the configured "render" command, to check how they look. '
    + 'Returns "PASS render" or "FAIL render (exit <code>)", the command output and, when the command wrote '
    + 'one, "PNG: <absolute path of diagrams.png>" (open that image to see the result). Fails when no render '
    + 'command is configured.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Note path, relative to the vault or absolute.' },
    },
    required: ['path'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const render = ctx.cfg.render;
    if (!render) throw new ToolError('render_diagrams needs a "render" command in the server configuration; none is set.');
    const note = noteOf(ctx, args);
    const rendersDir = path.join(ctx.cfg.cacheDir, 'renders');
    fs.mkdirSync(rendersDir, { recursive: true });
    const outDir = fs.mkdtempSync(path.join(rendersDir, 'r-'));
    const argv = fill(render.command, { note: note.abs, outDir });
    const r = await runCommand(argv, { cwd: ctx.cfg.vault, timeoutMs: RENDER_TIMEOUT_MS });
    const out = [r.code === 0 ? 'PASS render' : `FAIL render (exit ${r.code})`].concat(outputLines(r.output));
    const png = path.join(outDir, 'diagrams.png');
    if (fs.existsSync(png)) out.push(`PNG: ${png}`);
    return out.join('\n');
  },
};

module.exports = [moveNote, renderDiagrams];
