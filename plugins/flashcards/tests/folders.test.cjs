'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { activate } = require('../src/backend.cjs');
const { defaults } = require('../src/store.cjs');
const { MAX_FOLDER_LENGTH, normalizeFolder, folderKey, resolveCanonicalFolder } = require('../src/folders.cjs');

const flush = () => new Promise(resolve => setImmediate(resolve));
const node = (id, source = 'source') => ({ id, name: `Fact ${id}`, statement: `Statement ${id}`, provenance: [{ chatId: source }] });
const graph = (...ids) => ({ propositions: ids.map(id => node(id)), chains: [], sessions: { source: 'Source lesson' }, fileSources: {} });

function workerService() {
  const tasks = new Map(), subscriptions = new Map(), waiters = new Map(), definitions = new Map();
  const terminal = task => ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(task.status);
  const emit = task => {
    for (const listener of subscriptions.get(task.id) ?? []) listener(structuredClone(task));
    if (terminal(task)) for (const done of [...(waiters.get(task.id) ?? [])]) done();
  };
  const service = {
    register(value) { definitions.set(value.id, value); return () => {}; },
    start(workerId, options) {
      const prior = [...tasks.values()].find(t => t.requestId === options.requestId);
      if (prior) return structuredClone(prior);
      const task = { id: randomUUID(), workerId, requestId: options.requestId, input: structuredClone(options.input), prompt: options.prompt, options: structuredClone(options.options), status: 'running', turns: 0, activity: 'waiting' };
      tasks.set(task.id, task);
      return structuredClone(task);
    },
    list: () => structuredClone([...tasks.values()]),
    get(id) { return structuredClone(tasks.get(id)); },
    subscribe(id, listener) {
      const listeners = subscriptions.get(id) ?? new Set(); subscriptions.set(id, listeners); listeners.add(listener);
      return () => listeners.delete(listener);
    },
    wait(id, signal) {
      if (terminal(tasks.get(id))) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const pending = waiters.get(id) ?? new Set(); waiters.set(id, pending);
        const cleanup = () => { pending.delete(done); signal.removeEventListener('abort', abort); };
        const done = () => { cleanup(); resolve(); };
        const abort = () => { cleanup(); reject(new Error('Activation disposed')); };
        pending.add(done); signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      });
    },
    cancel(id) { tasks.get(id).cancelRequested = true; },
  };
  return {
    service,
    complete(id, value, status = 'succeeded') {
      const task = tasks.get(id);
      if (status === 'succeeded') definitions.get(task.workerId).validateResult(value, { input: task.input });
      task.status = status;
      if (status === 'succeeded') task.result = structuredClone(value);
      else task.error = { code: 'synthetic', message: 'Synthetic worker failure' };
      emit(task);
    },
  };
}

function harness(t, initialGraph = graph('p1'), seedFile = null) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flashcards-folders-'));
  if (seedFile) {
    fs.writeFileSync(path.join(directory, 'flashcards.json'), JSON.stringify(seedFile));
  }
  const workers = workerService();
  const h = {
    graph: initialGraph,
    workers,
    directory,
    catalog: {
      slots: { cheap: { model: { provider: 'mock', id: 'cheap' }, thinkingLevel: 'off' } },
      models: [{ provider: 'mock', id: 'cheap', name: 'Mock cheap', supportedLevels: ['off', 'low'], contextWindow: 100000, maxTokens: 8192 }],
    },
  };
  let handlers, controller, cleanups = [];
  h.dispose = () => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); controller?.abort(); };
  h.activate = () => {
    h.dispose(); handlers = new Map(); controller = new AbortController();
    activate({
      dataDirectory: directory,
      signal: controller.signal,
      workers: workers.service,
      learning: { graph: () => structuredClone(h.graph) },
      inference: { catalog: async () => structuredClone(h.catalog) },
      events: { emit() {} },
      handle: (name, handler) => handlers.set(name, handler),
      cleanup: fn => cleanups.push(fn),
    });
  };
  h.call = async (name, input = {}) => { assert.ok(handlers.has(name), name); return handlers.get(name)(input); };
  h.state = () => handlers.get('get-state')({});
  h.disk = () => JSON.parse(fs.readFileSync(path.join(directory, 'flashcards.json'), 'utf8'));
  h.activate();
  t.after(() => { h.dispose(); fs.rmSync(directory, { recursive: true, force: true }); });
  return h;
}

test('folders.cjs normalizes, validates Unicode/control chars/length, computes deterministic keys, and resolves canonical casing', () => {
  assert.equal(MAX_FOLDER_LENGTH, 80);
  assert.equal(normalizeFolder(undefined), undefined);
  assert.equal(normalizeFolder(null), undefined);
  assert.equal(normalizeFolder(''), undefined);
  assert.equal(normalizeFolder('   \u00A0  '), undefined);
  assert.equal(normalizeFolder('  Cell   Biology  '), 'Cell Biology');
  assert.equal(normalizeFolder('Cafe\u0301'), 'Caf\u00E9');
  assert.equal(normalizeFolder(`  ${'a'.repeat(80)}  `), 'a'.repeat(80));

  assert.throws(() => normalizeFolder(42), /Folder name must be text\./);
  assert.throws(() => normalizeFolder({}), /Folder name must be text\./);
  assert.throws(() => normalizeFolder(['Bio']), /Folder name must be text\./);
  assert.throws(() => normalizeFolder('\uD800'), /Folder name must contain valid Unicode\./);
  assert.throws(() => normalizeFolder('Bio\uDC00'), /Folder name must contain valid Unicode\./);
  assert.throws(() => normalizeFolder('Bio\nChem'), /Folder name must not contain control characters\./);
  assert.throws(() => normalizeFolder('Bio\tChem'), /Folder name must not contain control characters\./);
  assert.throws(() => normalizeFolder('Bio\rChem'), /Folder name must not contain control characters\./);
  assert.throws(() => normalizeFolder('Bio\x00'), /Folder name must not contain control characters\./);
  assert.throws(() => normalizeFolder('a'.repeat(81)), /Folder name must be at most 80 characters\./);

  assert.equal(folderKey('Cafe\u0301'), 'caf\u00e9');
  assert.equal(folderKey('Caf\u00E9'), 'caf\u00e9');
  assert.equal(folderKey('  CELL   BIOLOGY  '), 'cell biology');
  assert.equal(folderKey('I'), 'i');
  assert.equal(folderKey('   '), '');
  assert.equal(folderKey(null), '');
  assert.equal(folderKey(undefined), '');

  const decks = [{ id: '1', folder: 'Biology' }, { id: '2', folder: 'Caf\u00E9' }];
  assert.equal(resolveCanonicalFolder(decks, '  biology '), 'Biology');
  assert.equal(resolveCanonicalFolder(decks, 'Cafe\u0301'), 'Caf\u00E9');
  assert.equal(resolveCanonicalFolder(decks, 'Chemistry'), 'Chemistry');
  assert.equal(resolveCanonicalFolder(decks, '   '), undefined);
  assert.equal(resolveCanonicalFolder([{ id: '1', folder: 'bio' }], 'Bio', d => d.id === '1'), 'Bio');
});

test('legacy flashcards.json without folder fields loads with zero revision bump and keeps flat decks shape', t => {
  const legacy = {
    version: 1,
    revision: 7,
    settings: defaults(),
    decks: [{ id: 'd1', name: 'Legacy deck', newLimit: 20, propositionIds: [] }],
    propositions: {},
    reviews: [],
    batches: [],
  };
  const h = harness(t, graph('p1'), legacy);
  const state = h.state();
  assert.equal(state.revision, 7);
  assert.equal(h.disk().revision, 7);
  assert.equal(state.decks.length, 1);
  assert.equal(Object.hasOwn(state.decks[0], 'folder'), false);
});

test('create-deck and save-deck normalize, canonicalize, preserve on inline rename, and clear folders', async t => {
  const h = harness(t);
  await h.call('create-deck', { name: 'Cell', folder: '  Biology  ' });
  await h.call('create-deck', { name: 'Genetics', folder: 'biology' });
  await h.call('create-deck', { name: 'Loose', folder: '   ' });
  let state = h.state();
  assert.equal(state.decks[0].folder, 'Biology');
  assert.equal(state.decks[1].folder, 'Biology');
  assert.equal(Object.hasOwn(state.decks[2], 'folder'), false);

  await assert.rejects(() => h.call('create-deck', { name: 'Bad', folder: 'A\nB' }), /control characters/);
  await assert.rejects(() => h.call('create-deck', { name: 'Bad', folder: 'x'.repeat(81) }), /at most 80 characters/);

  // Inline rename without folder key preserves existing folder.
  await h.call('save-deck', { id: state.decks[0].id, name: 'Cell Structure' });
  state = h.state();
  assert.equal(state.decks[0].name, 'Cell Structure');
  assert.equal(state.decks[0].folder, 'Biology');

  // Clearing folder via save-deck removes the key cleanly.
  await h.call('save-deck', { id: state.decks[1].id, folder: '' });
  state = h.state();
  assert.equal(Object.hasOwn(state.decks[1], 'folder'), false);
  assert.equal(Object.hasOwn(h.disk().decks[1], 'folder'), false);

  // Single-deck folder case-only edit via save-deck updates casing instead of snapping back.
  await h.call('save-deck', { id: state.decks[0].id, folder: 'BIOLOGY' });
  assert.equal(h.state().decks[0].folder, 'BIOLOGY');
});

test('rename-folder handles case-only renames, NFC/NFD matching, renames, merges preserving target casing, and errors', async t => {
  const h = harness(t);
  await h.call('create-deck', { name: 'D1', folder: 'bio' });
  await h.call('create-deck', { name: 'D2', folder: 'bio' });
  await h.call('create-deck', { name: 'D3', folder: 'Chemistry' });
  await h.call('create-deck', { name: 'D4' });

  // Case-only rename: "bio" -> "Bio"
  await h.call('rename-folder', { from: 'bio', to: 'Bio' });
  assert.deepEqual(h.state().decks.map(d => d.folder), ['Bio', 'Bio', 'Chemistry', undefined]);

  // Rename to accented folder and match via NFD
  await h.call('rename-folder', { from: 'Bio', to: 'Cafe\u0301' });
  assert.deepEqual(h.state().decks.map(d => d.folder), ['Caf\u00E9', 'Caf\u00E9', 'Chemistry', undefined]);

  // Merge into existing folder preserves existing target casing ("Chemistry")
  await h.call('rename-folder', { from: 'Cafe\u0301', to: 'chemistry' });
  assert.deepEqual(h.state().decks.map(d => d.folder), ['Chemistry', 'Chemistry', 'Chemistry', undefined]);

  const revBefore = h.state().revision;
  await assert.rejects(() => h.call('rename-folder', { from: 'Missing', to: 'Other' }), /Folder not found\./);
  await assert.rejects(() => h.call('rename-folder', { from: 'Chemistry', to: '   ' }), /Folder name must not be blank\./);
  await assert.rejects(() => h.call('rename-folder', { from: '   ', to: 'Other' }), /Folder name must not be blank\./);
  assert.equal(h.state().revision, revBefore);
});

test('ungroup-folder removes only folder keys, preserves decks/cards/fileSources, and works during active generation', async t => {
  const h = harness(t);
  const plan = await h.call('preflight-file', { name: 'Notes.md', markdown: '# Topic\n\nFact one.' });
  await h.call('start-generation', { preflightId: plan.id, requestId: 'req-ungroup-1', folder: 'Biology' });
  await flush();

  let state = h.state();
  const deckId = state.batch.deckId;
  assert.equal(state.batch.status, 'running');
  assert.equal(state.decks.find(d => d.id === deckId).folder, 'Biology');

  // Add a manual card to verify propositions & cues are preserved too.
  await h.call('create-card', { deckId, name: 'Manual fact', question: 'Q?', answer: 'A.', requestId: 'req-card-1' });

  // Ungroup while generation batch is still active.
  await h.call('ungroup-folder', { folder: 'biology' });
  state = h.state();
  const ungrouped = state.decks.find(d => d.id === deckId);
  assert.ok(ungrouped);
  assert.equal(Object.hasOwn(ungrouped, 'folder'), false);
  assert.equal(ungrouped.propositionIds.length, 1);
  assert.equal(Object.keys(h.disk().fileSources).length, 1);
  assert.equal(state.propositions.length, 1);

  await assert.rejects(() => h.call('ungroup-folder', { folder: 'Biology' }), /Folder not found\./);
  await assert.rejects(() => h.call('ungroup-folder', { folder: '  ' }), /Folder name must not be blank\./);
});

test('reorder scopes deck moves to same folderKey and reorders folders into contiguous blocks with unfoldered decks last', async t => {
  const h = harness(t);
  await h.call('create-deck', { name: 'A1', folder: 'Alpha' });
  await h.call('create-deck', { name: 'U1' });
  await h.call('create-deck', { name: 'B1', folder: 'Beta' });
  await h.call('create-deck', { name: 'A2', folder: 'Alpha' });
  await h.call('create-deck', { name: 'U2' });
  await h.call('create-deck', { name: 'B2', folder: 'Beta' });

  const idOf = name => h.state().decks.find(d => d.name === name).id;

  // Deck reorder inside Alpha: move A2 up -> swaps with A1, does not disturb U1/B1/U2/B2 positions.
  await h.call('reorder', { kind: 'deck', id: idOf('A2'), direction: -1 });
  assert.deepEqual(h.state().decks.map(d => d.name), ['A2', 'U1', 'B1', 'A1', 'U2', 'B2']);

  // Moving A2 up again is a no-op (boundary of Alpha).
  await h.call('reorder', { kind: 'deck', id: idOf('A2'), direction: -1 });
  assert.deepEqual(h.state().decks.map(d => d.name), ['A2', 'U1', 'B1', 'A1', 'U2', 'B2']);

  // Moving U2 up swaps with U1 only.
  await h.call('reorder', { kind: 'deck', id: idOf('U2'), direction: -1 });
  assert.deepEqual(h.state().decks.map(d => d.name), ['A2', 'U2', 'B1', 'A1', 'U1', 'B2']);

  // Folder reorder: move Beta up -> contiguous blocks [Beta (B1, B2), Alpha (A2, A1), Unfoldered (U2, U1)].
  await h.call('reorder', { kind: 'folder', id: 'beta', direction: -1 });
  assert.deepEqual(h.state().decks.map(d => d.name), ['B1', 'B2', 'A2', 'A1', 'U2', 'U1']);

  // Move Beta down -> back to Alpha first, Beta second, unfoldered last.
  await h.call('reorder', { kind: 'folder', id: 'Beta', direction: 1 });
  assert.deepEqual(h.state().decks.map(d => d.name), ['A2', 'A1', 'B1', 'B2', 'U2', 'U1']);

  await assert.rejects(() => h.call('reorder', { kind: 'folder', id: 'Missing', direction: -1 }), /Folder not found\./);
});

test('start-generation supports optional folder for new file decks, checks requestId replay folder match, and rejects graph/retry folders', async t => {
  const h = harness(t);
  await h.call('create-deck', { name: 'Existing Bio', folder: 'Biology' });

  // Graph preflight rejects non-empty folder.
  const graphPlan = await h.call('preflight', { propositionIds: ['p1'] });
  await assert.rejects(
    () => h.call('start-generation', { preflightId: graphPlan.id, requestId: 'req-graph-folder', folder: 'Biology' }),
    /Folder can only be set when generating new file decks\./
  );

  // File preflight remains untouched and start-generation accepts folder + canonicalizes it.
  const filePlan = await h.call('preflight-file', { name: 'Lecture.md', markdown: '# Lecture\n\nKey fact.' });
  assert.equal(Object.hasOwn(filePlan, 'folder'), false);
  await h.call('start-generation', { preflightId: filePlan.id, requestId: 'req-file-1', folder: '  biology  ' });
  await flush();

  let state = h.state();
  const createdDeck = state.decks.find(d => d.id === state.batch.deckId);
  assert.equal(createdDeck.folder, 'Biology');
  assert.equal(state.batch.requestedFolder, 'biology');

  // Replay with equivalent normalized folder succeeds idempotently.
  const replay = await h.call('start-generation', { preflightId: filePlan.id, requestId: 'req-file-1', folder: 'biology' });
  assert.equal(replay.batch.id, state.batch.id);

  // Replay with different folder or omitted folder fails.
  await assert.rejects(
    () => h.call('start-generation', { preflightId: filePlan.id, requestId: 'req-file-1', folder: 'Chemistry' }),
    /This request ID was already used for different work\./
  );
  await assert.rejects(
    () => h.call('start-generation', { preflightId: filePlan.id, requestId: 'req-file-1' }),
    /This request ID was already used for different work\./
  );

  // Fail the chunk so we can test file retry preflight rejecting folder.
  const task = h.workers.service.list().find(item => item.requestId === state.batch.chunks[0].requestId);
  h.workers.complete(task.id, null, 'failed');
  await flush();

  const retryPlan = await h.call('preflight-file-retry', { batchId: state.batch.id });
  await assert.rejects(
    () => h.call('start-generation', { preflightId: retryPlan.id, requestId: 'req-retry-folder', folder: 'Biology' }),
    /Folder can only be set when generating new file decks\./
  );
  // Empty folder on retry is ignored and succeeds.
  await h.call('start-generation', { preflightId: retryPlan.id, requestId: 'req-retry-ok', folder: '  ' });
  await flush();
  assert.equal(h.state().batch.status, 'running');
});

async function moveHarness(t) {
  const h = harness(t);
  await h.call('create-deck', { name: 'A', folder: 'Bio' });
  await h.call('create-deck', { name: 'B' });
  await h.call('create-deck', { name: 'C' });
  await h.call('create-deck', { name: 'D', folder: 'Chem' });
  h.ids = Object.fromEntries(h.state().decks.map(d => [d.name, d.id]));
  return h;
}

test('move-decks moves many decks into a folder in one revision bump and persists to disk', async t => {
  const h = await moveHarness(t);
  const before = h.state().revision;
  const state = await h.call('move-decks', { deckIds: [h.ids.B, h.ids.C], folder: 'Physics' });
  assert.equal(state.revision, before + 1);
  assert.deepEqual(h.state().decks.map(d => d.folder), ['Bio', 'Physics', 'Physics', 'Chem']);
  assert.deepEqual(h.disk().decks.map(d => d.folder), ['Bio', 'Physics', 'Physics', 'Chem']);
  assert.equal(h.disk().version, 1);
});

test('move-decks ungroups with folder null and removes the folder key', async t => {
  const h = await moveHarness(t);
  await h.call('move-decks', { deckIds: [h.ids.A, h.ids.D], folder: null });
  assert.equal(h.state().decks.every(d => !Object.hasOwn(d, 'folder')), true);
  assert.equal(h.disk().decks.some(d => Object.hasOwn(d, 'folder')), false);
});

test('move-decks reuses the canonical spelling of an existing folder (bio -> Bio) and NFC-normalizes', async t => {
  const h = await moveHarness(t);
  await h.call('move-decks', { deckIds: [h.ids.B], folder: '  bio  ' });
  assert.equal(h.state().decks.find(d => d.id === h.ids.B).folder, 'Bio');
  await h.call('move-decks', { deckIds: [h.ids.C], folder: 'Cafe\u0301' });
  assert.equal(h.state().decks.find(d => d.id === h.ids.C).folder, 'Caf\u00E9');
});

test('move-decks rejects unknown ids, empty lists, blank folders and bad types without mutating', async t => {
  const h = await moveHarness(t);
  const snapshot = JSON.stringify(h.disk());
  const rev = h.state().revision;
  await assert.rejects(() => h.call('move-decks', { deckIds: [h.ids.B, 'missing'], folder: 'Physics' }), /Deck not found\./);
  await assert.rejects(() => h.call('move-decks', { deckIds: [], folder: 'Physics' }), /at least one deck/);
  await assert.rejects(() => h.call('move-decks', { folder: 'Physics' }), /at least one deck/);
  await assert.rejects(() => h.call('move-decks', { deckIds: [h.ids.B], folder: '   ' }), /must not be blank/);
  await assert.rejects(() => h.call('move-decks', { deckIds: [h.ids.B], folder: 'A\nB' }), /control characters/);
  await assert.rejects(() => h.call('move-decks', { deckIds: [42], folder: 'X' }), /non-empty text/);
  await assert.rejects(() => h.call('move-decks', { deckIds: [h.ids.B], folder: 'X', requestId: 7 }), /Request ID must be text/);
  assert.equal(h.state().revision, rev);
  assert.equal(JSON.stringify(h.disk()), snapshot);
});

test('move-decks is idempotent: repeating the same move or moving decks already there is a no-op with no revision bump', async t => {
  const h = await moveHarness(t);
  await h.call('move-decks', { deckIds: [h.ids.B, h.ids.C], folder: 'Physics' });
  const rev = h.state().revision;
  await h.call('move-decks', { deckIds: [h.ids.B, h.ids.C], folder: 'physics' });
  await h.call('move-decks', { deckIds: [h.ids.B, h.ids.B], folder: 'Physics', requestId: 'r1' });
  await h.call('move-decks', { deckIds: [h.ids.A], folder: 'BIO' });
  assert.equal(h.state().revision, rev);
  assert.equal(h.state().decks.find(d => d.id === h.ids.A).folder, 'Bio');
  const ungroupRev = h.state().revision;
  await h.call('move-decks', { deckIds: [h.ids.B, h.ids.C], folder: null });
  await h.call('move-decks', { deckIds: [h.ids.B, h.ids.C], folder: null });
  assert.equal(h.state().revision, ungroupRev + 1);
});

test('move-decks works during an active generation batch like save-deck', async t => {
  const h = await moveHarness(t);
  const plan = await h.call('preflight-file', { name: 'Notes.md', markdown: '# Topic\n\nFact one.' });
  await h.call('start-generation', { preflightId: plan.id, requestId: 'req-move-1' });
  await flush();
  assert.equal(h.state().batch.status, 'running');
  await h.call('move-decks', { deckIds: [h.ids.B, h.state().batch.deckId], folder: 'Physics' });
  assert.equal(h.state().decks.find(d => d.id === h.state().batch.deckId).folder, 'Physics');
});
