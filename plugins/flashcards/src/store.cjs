'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function atomicWrite(file, content) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(fd, content); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
    fs.renameSync(temporary, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
// Keep retry receipts separate from card text so deletion can be physical.
function migrate(state) {
  let changed = false;
  for (const p of Object.values(state.propositions)) {
    for (const cue of p.cues) if (cue.creation) {
      state.creationReceipts ??= [];
      if (!state.creationReceipts.some(r => r.requestId === cue.creation.requestId)) state.creationReceipts.push({ ...cue.creation, propositionId: p.id, cueId: cue.id });
      delete cue.creation; changed = true;
    }
    const active = p.cues.filter(c => !c.deleted);
    if (active.length !== p.cues.length || !active.length) {
      changed = true;
      if (active.length) {
        p.cues = active; p.version++;
        if (!active.some(c => c.id === p.learningCueId)) p.learningCueId = null;
      } else {
        delete state.propositions[p.id];
        for (const d of state.decks) d.propositionIds = d.propositionIds.filter(id => id !== p.id);
      }
    }
  }
  // Older deck-only deletion could leave an upload record that recreated the
  // deleted deck. Source assets now belong strictly to an existing deck.
  for (const source of Object.values(state.fileSources ?? {})) if (!state.decks.some(d => d.id === source.deckId)) {
    delete state.fileSources[source.id];
    state.pendingSourceRemovals ??= [];
    if (!state.pendingSourceRemovals.includes(source.id)) state.pendingSourceRemovals.push(source.id);
    changed = true;
  }
  // Ratings/timing/schedule snapshots suffice for statistics and retry receipts.
  for (const r of state.reviews) for (const key of ['question', 'answer']) if (Object.hasOwn(r, key)) { delete r[key]; changed = true; }
  return changed;
}
const defaults = () => ({ retention: 0.9, learningSteps: [1, 10], relearningSteps: [10], dayStart: 4, fuzz: false, chunkBudget: 4000, modelOverride: null });
const emptyState = () => ({ version: 1, revision: 0, settings: defaults(), decks: [], propositions: {}, reviews: [], batches: [] });
function parseAndMigrate(file, raw) {
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch (error) { throw new Error(`Could not read Flashcards data: ${error.message}`); }
  if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || !Number.isSafeInteger(parsed.revision) || !Array.isArray(parsed.decks) || !Array.isArray(parsed.reviews) || !Array.isArray(parsed.batches) || !parsed.propositions || !parsed.settings) {
    throw new Error('Unsupported or invalid Flashcards data. No data was changed.');
  }
  const migrated = structuredClone(parsed);
  if (migrate(migrated)) {
    migrated.revision++;
    const serialized = JSON.stringify(migrated);
    atomicWrite(file, serialized);
    return { state: migrated, raw: serialized };
  }
  return { state: parsed, raw };
}
function openStore(directory, options = {}) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'flashcards.json');
  const onReload = typeof options.onReload === 'function' ? options.onReload : null;
  let state = emptyState(), lastRaw = null;
  function syncFromDisk(initial = false) {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Could not read Flashcards data: ${error.message}`);
      if (lastRaw === null) return false;
      state = emptyState();
      lastRaw = null;
      if (!initial) onReload?.();
      return true;
    }
    if (!initial && raw === lastRaw) return false;
    const loaded = parseAndMigrate(file, raw);
    state = loaded.state;
    lastRaw = loaded.raw;
    if (!initial) onReload?.();
    return true;
  }
  syncFromDisk(true);
  const sourceFile = id => {
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('Invalid file source ID.');
    return path.join(directory, 'sources', `${id}.md`);
  };
  return {
    get: () => { syncFromDisk(); return state; },
    reload: () => syncFromDisk(),
    writeSource(id, markdown) { const file = sourceFile(id); fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); atomicWrite(file, markdown); },
    readSource(id) { return fs.readFileSync(sourceFile(id), 'utf8'); },
    removeSource(id) { try { fs.unlinkSync(sourceFile(id)); } catch (error) { if (error.code !== 'ENOENT') throw error; } },
    change(update) {
      syncFromDisk();
      const next = structuredClone(state);
      const result = update(next);
      next.revision++;
      const serialized = JSON.stringify(next);
      fs.mkdirSync(directory, { recursive: true });
      atomicWrite(file, serialized);
      state = next;
      lastRaw = serialized;
      return result;
    },
  };
}
module.exports = { openStore, defaults };
