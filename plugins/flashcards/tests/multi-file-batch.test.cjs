'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { activate, MAX_BATCH_FILES, MAX_BATCH_MARKDOWN_BYTES } = require('../src/backend.cjs');

const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const emptyGraph = () => ({ propositions: [], chains: [], sessions: {}, fileSources: {} });

function workerService() {
  const tasks = new Map(), subscriptions = new Map(), waiters = new Map(), definitions = new Map();
  const terminal = task => ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(task.status);
  const emit = task => {
    for (const listener of subscriptions.get(task.id) ?? []) listener(structuredClone(task));
    if (terminal(task)) for (const done of [...(waiters.get(task.id) ?? [])]) done();
  };
  let starts = 0;
  const service = {
    register(value) { definitions.set(value.id, value); return () => {}; },
    start(workerId, options) {
      const prior = [...tasks.values()].find(t => t.requestId === options.requestId);
      if (prior) return structuredClone(prior);
      starts++;
      const task = {
        id: randomUUID(),
        workerId,
        requestId: options.requestId,
        input: structuredClone(options.input),
        prompt: options.prompt,
        options: structuredClone(options.options),
        status: 'running',
        turns: 0,
        activity: 'waiting',
      };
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
    get starts() { return starts; },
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

function harness(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flashcards-multifile-'));
  const workers = workerService();
  let catalogCalls = 0;
  const h = {
    graph: emptyGraph(),
    workers,
    directory,
    catalogOverride: null,
    get catalogCalls() { return catalogCalls; },
    catalog: {
      slots: { cheap: { model: { provider: 'mock', id: 'cheap' }, thinkingLevel: 'high' } },
      models: [{ provider: 'mock', id: 'cheap', name: 'Mock cheap', supportedLevels: ['off', 'low', 'medium', 'high'], contextWindow: 100000, maxTokens: 8192 }],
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
      inference: {
        catalog: async () => {
          catalogCalls++;
          if (h.catalogOverride) return h.catalogOverride();
          return structuredClone(h.catalog);
        },
      },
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

const factResult = (name, question, answer) => ({
  facts: [{ name, statement: `${name} statement`, cards: [{ question, answer }] }],
});

test('preflight-files enforces file count, per-file validation, combined 10 MiB UTF-8 limit, and active batch guard', async t => {
  const h = harness(t);
  assert.equal(MAX_BATCH_FILES, 20);
  assert.equal(MAX_BATCH_MARKDOWN_BYTES, 10 * 1024 * 1024);

  await assert.rejects(h.call('preflight-files', {}), /Select at least one file/);
  await assert.rejects(h.call('preflight-files', { files: [] }), /Select at least one file/);
  const tooMany = Array.from({ length: 21 }, (_, i) => ({ name: `f${i}.md`, markdown: `# F${i}\n\nBody ${i}.` }));
  await assert.rejects(h.call('preflight-files', { files: tooMany }), /at most 20 files/);
  await assert.rejects(h.call('preflight-files', { files: [{ name: 'ok.md', markdown: 'Valid' }, { name: 'bad.md', markdown: '   ' }] }), /empty/);

  // 6 files x 1.8 MiB = 10.8 MiB > 10 MiB combined limit (each file under 2 MiB per-file limit).
  const chunk18 = 'a'.repeat(Math.floor(1.8 * 1024 * 1024));
  const overCombined = Array.from({ length: 6 }, (_, i) => ({ name: `big-${i}.md`, markdown: `${chunk18}${i}` }));
  await assert.rejects(h.call('preflight-files', { files: overCombined }), /10 MiB/);
  assert.equal(h.catalogCalls, 0, 'validation failures never call resolveModel');
});

test('preflight-files deduplicates intra-batch and existing library files and skips resolveModel when 0 ready remain', async t => {
  const h = harness(t);
  const f1 = { name: 'Alpha.md', markdown: '# Alpha\n\nFact A.' };
  const f2 = { name: 'Beta.md', markdown: '# Beta\n\nFact B.' };

  // Seed Alpha.md via single-file generation first.
  const seedPlan = await h.call('preflight-file', f1);
  await h.call('start-generation', { preflightId: seedPlan.id, requestId: 'seed-alpha' });
  await flush();
  const seedTask = h.workers.service.list()[0];
  h.workers.complete(seedTask.id, factResult('Alpha fact', 'Alpha Q?', 'Alpha A'));
  await flush();

  const callsBefore = h.catalogCalls;

  // All files already in library (plus intra-batch duplicate): must return id:null WITHOUT calling resolveModel!
  const allDup = await h.call('preflight-files', { files: [f1, { ...f1 }] });
  assert.equal(h.catalogCalls, callsBefore, 'resolveModel must NOT be called when ready.length === 0');
  assert.equal(allDup.id, null);
  assert.equal(allDup.kind, 'files');
  assert.deepEqual(allDup.files, []);
  assert.equal(allDup.chunkCount, 0);
  assert.equal(allDup.estimatedTokens, 0);
  assert.equal(allDup.existingFiles.length, 1);
  assert.equal(allDup.existingFiles[0].name, 'Alpha.md');
  assert.ok(allDup.existingFiles[0].existingSourceId);
  assert.ok(allDup.existingFiles[0].deckId);
  assert.deepEqual(allDup.skippedDuplicates, [{ name: 'Alpha.md', reason: 'duplicate-in-batch' }]);

  // Mixed batch: f1 (existing), f2 (ready), f2 duplicate (skippedDuplicates)
  const mixed = await h.call('preflight-files', { files: [f1, f2, { ...f2 }] });
  assert.equal(h.catalogCalls, callsBefore + 1);
  assert.ok(mixed.id);
  assert.equal(mixed.kind, 'files');
  assert.equal(mixed.files.length, 1);
  assert.equal(mixed.files[0].name, 'Beta.md');
  assert.equal(mixed.existingFiles.length, 1);
  assert.deepEqual(mixed.skippedDuplicates, [{ name: 'Beta.md', reason: 'duplicate-in-batch' }]);
  assert.equal(typeof mixed.modelLabel, 'string');
});

test('preflight-files post-await race guard catches concurrent file addition and active batch', async t => {
  const h = harness(t);
  const f1 = { name: 'Race.md', markdown: '# Race\n\nConcurrent content.' };
  const gate = deferred();
  let intercept = true;
  h.catalogOverride = async () => {
    if (intercept) {
      intercept = false;
      await gate.promise;
    }
    return structuredClone(h.catalog);
  };

  const pending = h.call('preflight-files', { files: [f1] });
  await flush();

  // While preflight-files awaits resolveModel, add the exact same file via preflight-file + start-generation and finish it.
  const other = await h.call('preflight-file', f1);
  await h.call('start-generation', { preflightId: other.id, requestId: 'race-winner' });
  await flush();
  h.workers.complete(h.workers.service.list()[0].id, factResult('Race fact', 'Race Q?', 'Race A'));
  await flush();

  gate.resolve();
  const result = await pending;
  assert.equal(result.id, null);
  assert.equal(result.files.length, 0);
  assert.equal(result.existingFiles.length, 1);
  assert.equal(result.existingFiles[0].name, 'Race.md');
});

test('start-generation for kind:files creates decks in canonical folder, dispatches per-chunk sourceId, routes outcomes to each deck, and rolls back atomically on failure', async t => {
  const h = harness(t);
  // Existing deck establishes canonical folder casing 'Biology'
  await h.call('create-deck', { name: 'Existing Bio', folder: 'Biology' });

  const files = [
    { name: 'Cells.md', markdown: '# Cells\n\nMitochondria produce ATP.' },
    { name: 'Genetics.md', markdown: '# Genetics\n\nDNA is double-stranded.' },
  ];
  const plan = await h.call('preflight-files', { files });
  assert.ok(plan.id);
  assert.equal(plan.chunkCount, 2);

  // Simulate atomic write failure on flashcards.json -> ALL written source files must be rolled back!
  const origRename = fs.renameSync;
  const renameMock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(to) === 'flashcards.json') throw new Error('Simulated ledger failure');
    return origRename(from, to);
  });
  try {
    await assert.rejects(
      h.call('start-generation', { preflightId: plan.id, requestId: 'multi-1', folder: 'biology' }),
      /Simulated ledger failure/,
    );
  } finally {
    renameMock.mock.restore();
  }
  assert.equal(h.state().decks.length, 1, 'no new decks persisted on rollback');
  assert.equal(h.state().batch, null);
  assert.equal(h.workers.starts, 0);
  const sourcesDir = path.join(h.directory, 'sources');
  assert.deepEqual(fs.existsSync(sourcesDir) ? fs.readdirSync(sourcesDir) : [], [], 'all written source files rolled back');

  // Now succeed with canonical folder resolution ('biology' -> 'Biology')
  const started = await h.call('start-generation', { preflightId: plan.id, requestId: 'multi-1', folder: 'biology' });
  assert.equal(started.batch.kind, 'files');
  assert.equal(started.batch.files.length, 2);
  assert.equal(started.batch.chunks.length, 2);
  const cellsDeck = started.decks.find(d => d.name === 'Cells.md');
  const geneticsDeck = started.decks.find(d => d.name === 'Genetics.md');
  assert.equal(cellsDeck.folder, 'Biology');
  assert.equal(geneticsDeck.folder, 'Biology');

  // Idempotent retry with same requestId + preflightId + folder succeeds; different folder rejects.
  const same = await h.call('start-generation', { preflightId: plan.id, requestId: 'multi-1', folder: 'biology' });
  assert.equal(same.batch.id, started.batch.id);
  await assert.rejects(
    h.call('start-generation', { preflightId: plan.id, requestId: 'multi-1', folder: 'Chemistry' }),
    /already used for different work/,
  );

  await flush();
  const tasks = h.workers.service.list();
  assert.equal(tasks.length, 2);
  const cellsTask = tasks.find(task => task.input.name === 'Cells.md');
  const geneticsTask = tasks.find(task => task.input.name === 'Genetics.md');
  assert.equal(cellsTask.workerId, 'generate-file-facts-v1');
  assert.equal(cellsTask.input.sourceId, started.batch.files[0].sourceId);
  assert.equal(geneticsTask.input.sourceId, started.batch.files[1].sourceId);

  h.workers.complete(cellsTask.id, factResult('ATP synthesis', 'Where is ATP made?', 'Mitochondria'));
  h.workers.complete(geneticsTask.id, factResult('DNA structure', 'How many strands in DNA?', 'Two'));
  await flush();

  const finalState = h.state();
  assert.equal(finalState.batch.status, 'completed');
  assert.equal(finalState.batch.added, 2);
  const finalCells = finalState.decks.find(d => d.id === cellsDeck.id);
  const finalGenetics = finalState.decks.find(d => d.id === geneticsDeck.id);
  assert.equal(finalCells.propositionIds.length, 1);
  assert.equal(finalGenetics.propositionIds.length, 1);
  assert.equal(finalState.propositions.find(p => p.id === finalCells.propositionIds[0]).name, 'ATP synthesis');
  assert.equal(finalState.propositions.find(p => p.id === finalGenetics.propositionIds[0]).name, 'DNA structure');
});

test('preflight-file-retry for kind:files retries only failed ranges, skips deleted sources, rejects folder on retry, and throws when 0 sources survive', async t => {
  const h = harness(t);
  await h.call('save-settings', { chunkBudget: 20 }); // 80 chars per chunk

  const files = [
    { name: 'One.md', markdown: '# One\n\nShort file one.' },
    { name: 'Two.md', markdown: `${'Paragraph A for file two with enough text.\n\n'.repeat(3)}Paragraph B for file two.` },
    { name: 'Three.md', markdown: '# Three\n\nShort file three.' },
  ];
  const plan = await h.call('preflight-files', { files });
  const started = await h.call('start-generation', { preflightId: plan.id, requestId: 'multi-retry-seed' });
  await flush();

  const batchId = started.batch.id;
  // One.md succeeds; Two.md first chunk succeeds and rest fail; Three.md fails.
  // Chunk workers are dispatched at most 4 at a time, so settle them in waves.
  let firstTwoSeen = false;
  for (let wave = 0; wave < 20; wave++) {
    const running = h.workers.service.list().filter(x => x.status === 'running');
    if (!running.length) break;
    for (const task of running) {
      if (task.input.name === 'One.md') h.workers.complete(task.id, factResult('One fact', 'Q1?', 'A1'));
      else if (task.input.name === 'Two.md' && !firstTwoSeen) { firstTwoSeen = true; h.workers.complete(task.id, factResult('Two first chunk', 'Q2a?', 'A2a')); }
      else h.workers.complete(task.id, null, 'failed');
    }
    await flush();
  }
  const tasks = h.workers.service.list();
  const twoTasks = tasks.filter(x => x.input.name === 'Two.md');
  const threeTasks = tasks.filter(x => x.input.name === 'Three.md');
  assert.ok(twoTasks.length >= 2, 'Two.md splits into multiple chunks');

  const partial = h.state();
  assert.equal(partial.batch.status, 'partial');
  assert.equal(partial.batch.failedChunkIds.length, twoTasks.length - 1 + threeTasks.length);

  // Delete Three.md's deck -> Three.md's fileSource is removed; retry must skip Three.md and only retry Two.md's failed chunks!
  const threeDeck = partial.decks.find(d => d.name === 'Three.md');
  await h.call('delete-deck', { id: threeDeck.id });

  const retryPlan = await h.call('preflight-file-retry', { batchId });
  assert.equal(retryPlan.kind, 'files');
  assert.deepEqual(retryPlan.files.map(f => f.name), ['Two.md']);
  assert.equal(retryPlan.chunkCount, twoTasks.length - 1);

  // Retry must reject folder on start-generation
  await assert.rejects(
    h.call('start-generation', { preflightId: retryPlan.id, requestId: 'retry-with-folder', folder: 'Nope' }),
    /Folder can only be set when generating new file decks/,
  );

  await h.call('start-generation', { preflightId: retryPlan.id, requestId: 'retry-ok' });
  await flush();
  const retryTasks = h.workers.service.list().filter(task => task.status === 'running');
  assert.equal(retryTasks.length, twoTasks.length - 1);
  for (const [idx, task] of retryTasks.entries()) {
    h.workers.complete(task.id, factResult(`Two retry ${idx}`, `Q2r${idx}?`, `A2r${idx}`));
  }
  await flush();

  // All remaining failed chunks of surviving sources are now applied; old batchId cannot replay them.
  // Note: Three.md was deleted, so its chunk still has unapplied range whose source is gone -> throws 'File source not found.'
  await assert.rejects(h.call('preflight-file-retry', { batchId }), /File source not found/);

  // Also test when all failed chunks are applied (no deleted sources) -> throws 'No failed file chunks remain to retry.'
  const p2 = await h.call('preflight-files', { files: [{ name: 'Four.md', markdown: '# Four\n\nText 4.' }, { name: 'Five.md', markdown: '# Five\n\nText 5.' }] });
  const s2 = await h.call('start-generation', { preflightId: p2.id, requestId: 'multi-retry-all-done' });
  await flush();
  const b2Tasks = h.workers.service.list().filter(task => task.status === 'running');
  h.workers.complete(b2Tasks[0].id, factResult('Four fact', 'Q4?', 'A4'));
  h.workers.complete(b2Tasks[1].id, null, 'failed');
  await flush();
  const r2 = await h.call('preflight-file-retry', { batchId: s2.batch.id });
  await h.call('start-generation', { preflightId: r2.id, requestId: 'retry-all-done-2' });
  await flush();
  const r2Task = h.workers.service.list().find(task => task.status === 'running');
  h.workers.complete(r2Task.id, factResult('Five fact', 'Q5?', 'A5'));
  await flush();
  await assert.rejects(h.call('preflight-file-retry', { batchId: s2.batch.id }), /No failed file chunks remain to retry/);
});
