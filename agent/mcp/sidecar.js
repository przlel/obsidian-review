// Reads and writes `<note>.review.json` next to a note.
const fs = require('fs');
const path = require('path');
const core = require(path.join(__dirname, '..', '..', 'dist', 'core.js'));
const { ToolError } = require('./protocol');
const { writeAtomic } = require('./vault');

// loadSidecar(noteAbs) -> normalized data | null (no sidecar). Throws ToolError on a broken file.
function loadSidecar(noteAbs) {
  const file = core.sidecarPath(noteAbs);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  let data;
  try { data = JSON.parse(text); } catch (e) { data = null; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ToolError(`broken review file: ${file}`);
  return core.normalizeData(data, typeof data.note === 'string' ? data.note : '');
}

// mutateSidecar(noteAbs, rel, fn): reads the file again, applies fn(data), writes the
// result through normalizeData unless fn returns false. Returns what fn returned.
function mutateSidecar(noteAbs, rel, fn) {
  const data = loadSidecar(noteAbs) || core.emptyData(rel);
  const ret = fn(data);
  if (ret !== false) writeAtomic(core.sidecarPath(noteAbs), JSON.stringify(core.normalizeData(data, rel), null, 2) + '\n');
  return ret;
}

module.exports = { loadSidecar, mutateSidecar };
