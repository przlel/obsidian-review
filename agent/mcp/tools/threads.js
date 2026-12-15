// Thread tools: list_threads, reply_thread, open_thread, hand_back. They change `<note>.review.json`
// through mutateSidecar, so the agent never edits the JSON by hand (see PROTOCOL.md).
const fs = require('fs');
const { ToolError } = require('../protocol');
const { resolveNote, readText, listMarkdown } = require('../vault');
const { loadSidecar, mutateSidecar } = require('../sidecar');
const { cardsForMany } = require('../cards');
const { stepText } = require('../view');

const AGENT = 'agent';
const REPLY_KINDS = ['proposal', 'answer', 'done', 'question'];
const OPEN_KINDS = ['question', 'proposal'];
const STATES = ['open', 'addressed', 'resolved'];
const WAITING = ['agent', 'user', 'all'];
const LAST_TEXT_CHARS = 200;

function oneOf(args, key, allowed, fallback) {
  const v = args[key] === undefined ? fallback : args[key];
  if (!allowed.includes(v)) throw new ToolError(`${key} must be one of: ${allowed.map(a => `"${a}"`).join(', ')}`);
  return v;
}

function needText(args, key) {
  if (typeof args[key] !== 'string' || !args[key].trim()) throw new ToolError(`${key} is required`);
  return args[key];
}

function statOf(abs) {
  try { return fs.statSync(abs); } catch (e) { return null; }
}

function resolveOrFail(cfg, p) {
  try { return resolveNote(cfg, p); } catch (e) { throw new ToolError(e.message); }
}

// The note named by args.path; it must exist.
function noteOf(ctx, args) {
  const p = needText(args, 'path');
  const note = resolveOrFail(ctx.cfg, p);
  const st = statOf(note.abs);
  if (!st || !st.isFile()) throw new ToolError(`no such note: ${p}`);
  return note;
}

// Lines as the plugin sees them: no "\r", the empty piece after a final newline kept.
function noteLines(abs) { return readText(abs).replace(/\r/g, '').split('\n'); }

// R-t5: "agent" also takes resolved threads whose accepted change is not applied yet.
function waitsFor(c, waiting, core) {
  const turn = core.turnOf(c);
  if (waiting === 'agent') return turn === 'agent' || core.pendingApply(c);
  if (waiting === 'user') return turn === 'you';
  return turn !== 'resolved' || core.pendingApply(c);
}

// First block ID in the thread's resolved lines ("^q5"), else "-".
function labelOf(lines, r, core) {
  if (r.status === 'outdated') return '-';
  for (let n = r.start; n <= r.end; n++) {
    const id = core.blockId(lines[n - 1]);
    if (id) return '^' + id;
  }
  return '-';
}

function threadLine(rel, lines, c, r, core) {
  const last = c.thread[c.thread.length - 1];
  const text = String((last && last.text) || '').replace(/\s*\r?\n\s*/g, ' ').slice(0, LAST_TEXT_CHARS);
  const at = r.status === 'outdated' ? '?' : String(r.start);
  return `${rel}:${at} ${c.id} ${labelOf(lines, r, core)} · ${stepText(core, c)} · ${text}`;
}

const listThreads = {
  name: 'list_threads',
  description: 'List review threads in a note, or in every note under a folder (recursive), one line each: '
    + '"<note>:<line> <thread id> <^block or -> · <next step> · <last message, first 200 characters>". '
    + 'Line "?" means the commented text is gone. waiting: "agent" (default; also resolved threads whose '
    + 'accepted change is not applied yet), "user", or "all" (every thread that is not resolved, and resolved threads '
    + 'whose accepted change is not applied yet). A line "<note>: turn agent" follows for each listed note whose review '
    + 'the user handed to you ("Finish review"), whatever waiting says; every other note has turn "user". '
    + 'In a folder, a note with a broken review file is skipped and named. '
    + 'A "Link cards:" block at the end gives one line per [[link]] in the listed last messages: the target\'s title, '
    + 'status and summary.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Note or folder, relative to the vault or absolute; "." is the whole vault.' },
      waiting: { type: 'string', enum: WAITING, description: 'Whose move the listed threads wait for; default "agent".' },
    },
    required: ['path'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const core = ctx.core;
    const p = needText(args, 'path');
    const waiting = oneOf(args, 'waiting', WAITING, 'agent');
    const target = resolveOrFail(ctx.cfg, p);
    const st = statOf(target.abs);
    let rels;
    if (st && st.isDirectory()) rels = listMarkdown(ctx.cfg, target.rel);
    else if (st && st.isFile()) rels = [target.rel];
    else throw new ToolError(`no such note or folder: ${p}`);

    const out = [], turns = [], broken = [], texts = [];
    for (const rel of rels) {
      const abs = resolveNote(ctx.cfg, rel).abs;
      let data;
      // R-broken: in a folder, one broken review file does not fail the list; a single note does.
      try { data = loadSidecar(abs); } catch (e) {
        if (!(e instanceof ToolError) || !st.isDirectory()) throw e;
        broken.push(`${rel}: broken review file`);
        continue;
      }
      if (data && data.turn === 'agent') turns.push(`${rel}: turn agent`);
      if (!data || !data.comments.length) continue;
      const lines = noteLines(abs);
      for (const { c, r } of core.resolveAll(data, lines.join('\n'))) {
        if (!waitsFor(c, waiting, core)) continue;
        out.push(threadLine(rel, lines, c, r, core));
        const last = c.thread[c.thread.length - 1];
        if (last && last.text) texts.push({ text: String(last.text), ownRel: rel, shownRange: null });
      }
    }
    const result = (out.length ? out : [`No threads waiting for ${waiting}.`]).concat(turns, broken).join('\n');
    let cards = '';
    try { cards = cardsForMany(ctx.cfg, texts); } catch (e) { console.error(`md-review-mcp: link cards: ${e.message}`); }
    return cards ? result + '\n\n' + cards : result;
  },
};

const replyThread = {
  name: 'reply_thread',
  description: 'Append your reply to a review thread and set its state. The review file is read again right before '
    + 'the write, so changes made in the plugin meanwhile are kept. kind: "proposal" (a change you propose; the user '
    + 'accepts or rejects), "answer", "done" (you applied a change; sets state "addressed" unless state is given) or '
    + '"question". state "resolved" is allowed only on a thread the user resolved with an accepted change you have '
    + 'now applied (it stays resolved anyway), or with user_asked: true when the user asked you to resolve it. '
    + 'Pass hand_back: true on the last reply of a review pass: it sets the review\'s turn to "user". '
    + 'A pass with no reply to write hands the review back with the hand_back tool.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Note path, relative to the vault or absolute.' },
      id: { type: 'string', description: 'Thread id ("c_…").' },
      kind: { type: 'string', enum: REPLY_KINDS },
      text: { type: 'string', description: 'Message text (Markdown).' },
      state: { type: 'string', enum: STATES, description: 'New thread state; default "addressed" for kind "done", else unchanged.' },
      user_asked: { type: 'boolean', description: 'The user explicitly asked you to resolve this thread.' },
      hand_back: { type: 'boolean', description: 'Last reply of this pass: set the review\'s turn to "user".' },
    },
    required: ['path', 'id', 'kind', 'text'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const core = ctx.core;
    const note = noteOf(ctx, args);
    const id = needText(args, 'id');
    const kind = oneOf(args, 'kind', REPLY_KINDS);
    const text = needText(args, 'text');
    if (args.state !== undefined) oneOf(args, 'state', STATES);
    // Every check on the thread runs on the fresh data inside the callback; a throw writes nothing.
    const res = mutateSidecar(note.abs, note.rel, (data) => {
      const c = data.comments.find(x => x.id === id);
      if (!c) throw new ToolError(`no thread ${id} in ${note.rel}`);
      const wasPending = core.pendingApply(c);
      if (args.state === 'resolved' && !wasPending && args.user_asked !== true) {
        throw new ToolError(`state "resolved" needs user_asked: true, or a thread the user resolved with an accepted `
          + `change to apply; thread ${id} is ${c.state}. Use "addressed" after a change.`);
      }
      let state;
      if (wasPending) state = 'resolved';
      else if (args.state !== undefined) state = args.state;
      else if (kind === 'done') state = 'addressed';
      else state = c.state;
      c.thread.push({ id: core.newId('m_'), author: AGENT, kind, at: core.nowIso(), text });
      c.state = state;
      if (args.hand_back === true) data.turn = 'user';
      return { state, turn: data.turn === 'agent' ? 'agent' : 'user' };
    });
    let out = `Replied to ${id}: state ${res.state}, turn ${res.turn}.`;
    if (res.turn === 'agent') out += '\nThe review is still on your turn; pass hand_back: true on your last reply of this pass.';
    return out;
  },
};

const openThread = {
  name: 'open_thread',
  description: 'Open your own thread on lines of a note, to ask the user one question (kind "question", default) '
    + 'or to propose one change (kind "proposal"). Anchor it with block (a block ID such as "q5": the line that '
    + 'ends with "^q5") or with lines ("a-b", 1-based). Returns "SKIP <id>" when a thread you opened on the same '
    + 'text is not resolved yet. Does not change the review\'s turn.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Note path, relative to the vault or absolute.' },
      block: { type: 'string', description: 'Block ID without the caret, e.g. "q5".' },
      lines: { type: 'string', description: 'Line or line range "a-b" (1-based, inclusive).' },
      kind: { type: 'string', enum: OPEN_KINDS, description: 'Default "question".' },
      text: { type: 'string', description: 'The question or the proposal (Markdown).' },
    },
    required: ['path', 'text'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const core = ctx.core;
    const note = noteOf(ctx, args);
    const kind = oneOf(args, 'kind', OPEN_KINDS, 'question');
    const text = needText(args, 'text');
    if ((args.block === undefined) === (args.lines === undefined)) throw new ToolError('give exactly one of block or lines');
    const lines = noteLines(note.abs);
    let start, end;
    if (args.block !== undefined) {
      const block = String(args.block).replace(/^\^/, '');
      if (!block) throw new ToolError('block is empty');
      // As open-thread.py: the one line whose end (trailing spaces ignored) is "^<block>".
      const hits = [];
      lines.forEach((l, i) => { if (l.trimEnd().endsWith('^' + block)) hits.push(i + 1); });
      if (hits.length !== 1) throw new ToolError(`block ^${block}: ${hits.length} matches, expected 1`);
      start = end = hits[0];
    } else {
      const m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(String(args.lines));
      if (!m) throw new ToolError(`lines must look like "a-b", got "${args.lines}"`);
      start = Number(m[1]);
      end = m[2] ? Number(m[2]) : start;
    }
    if (!(start >= 1 && start <= end && end <= lines.length)) {
      throw new ToolError(`lines ${start}-${end} outside the note (${lines.length} lines)`);
    }
    const anchor = core.buildAnchor(lines, core.headingPaths(lines), start, end);
    let skip = null, opened = null;
    mutateSidecar(note.abs, note.rel, (data) => {
      // Never open the same agent thread twice: one not resolved on the same quote wins.
      const dup = data.comments.find(c => c.state !== 'resolved' && c.anchor && c.anchor.quote === anchor.quote
        && c.thread.length && core.isAgent(c.thread[0]));
      if (dup) { skip = dup.id; return false; }
      const now = core.nowIso();
      opened = core.newId('c_');
      data.comments.push({
        id: opened, createdAt: now, state: 'open', anchor,
        thread: [{ id: core.newId('m_'), author: AGENT, kind, at: now, text }],
      });
      return true;
    });
    return skip ? `SKIP ${skip}` : `Opened ${opened} on line ${start}`;
  },
};

const handBack = {
  name: 'hand_back',
  description: 'Hand the review of a note back to the user: set its turn to "user" without writing a reply. '
    + 'Use it to end a review pass that wrote no reply; after a reply, pass hand_back: true to reply_thread instead. '
    + 'A note without a review file is left as it is.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Note path, relative to the vault or absolute.' },
    },
    required: ['path'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const note = noteOf(ctx, args);
    // loadSidecar throws on a broken file before anything is written.
    if (!loadSidecar(note.abs)) return `${note.rel} has no review file; nothing to hand back.`;
    const was = mutateSidecar(note.abs, note.rel, (data) => {
      const prev = data.turn === 'agent' ? 'agent' : 'user';
      data.turn = 'user';
      return prev;
    });
    return `Handed back ${note.rel}: turn user (was ${was}).`;
  },
};

module.exports = [listThreads, replyThread, openThread, handBack];
