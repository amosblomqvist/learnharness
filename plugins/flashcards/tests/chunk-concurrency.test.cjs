'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { activate } = require('../src/backend.cjs');

const LIMIT = 4;
const flush = () => new Promise(resolve => setImmediate(resolve));
const terminal = task => ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(task.status);

// Deterministic in-memory worker service that records in-flight concurrency.
function workerService() {
  const tasks = new Map(), subscriptions = new Map(), waiters = new Map(), definitions = new Map();
  const stats = { starts: 0, maxInFlight: 0, order: [] };
  const emit = task => {
    for (const listener of subscriptions.get(task.id) ?? []) listener(structuredClone(task));
    if (terminal(task)) for (const done of [...(waiters.get(task.id) ?? [])]) done();
  };
  const service = {
    register(value) { definitions.set(value.id, value); return () => {}; },
    start(workerId, options) {
      const prior = [...tasks.values()].find(t => t.requestId === options.requestId);
      if (prior) return structuredClone(prior);
      stats.starts++;
      const task = { id: randomUUID(), workerId, requestId: options.requestId, input: structuredClone(options.input), options: structuredClone(options.options), status: 'running', turns: 0, activity: 'waiting' };
      tasks.set(task.id, task);
      stats.order.push(task.requestId);
      stats.maxInFlight = Math.max(stats.maxInFlight, [...tasks.values()].filter(t => !terminal(t)).length);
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
    service, tasks, stats,
    running: () => [...tasks.values()].filter(t => !terminal(t)),
    complete(id, value, status = 'succeeded', code = 'run_error') {
      const task = tasks.get(id);
      if (status === 'succeeded') definitions.get(task.workerId).validateResult(value, { input: task.input });
      task.status = status;
      if (status === 'succeeded') task.result = structuredClone(value);
      else task.error = { code, message: 'Synthetic worker failure' };
      emit(task);
    },
  };
}

function harness(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flashcards-concurrency-'));
  const workers = workerService();
  const h = { workers, directory, catalog: {
    slots: { cheap: { model: { provider: 'mock', id: 'cheap' }, thinkingLevel: 'high' } },
    models: [{ provider: 'mock', id: 'cheap', name: 'Mock cheap', supportedLevels: ['off', 'low', 'medium', 'high'], contextWindow: 100000, maxTokens: 8192 }],
  } };
  let handlers, controller, cleanups = [];
  h.dispose = () => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); controller?.abort(); };
  h.activate = () => {
    h.dispose(); handlers = new Map(); controller = new AbortController();
    activate({ dataDirectory: directory, signal: controller.signal, workers: workers.service,
      learning: { graph: () => ({ propositions: [], chains: [], sessions: {}, fileSources: {} }) },
      inference: { catalog: async () => structuredClone(h.catalog) },
      events: { emit() {} }, handle: (name, handler) => handlers.set(name, handler),
      cleanup: fn => cleanups.push(fn) });
  };
  h.call = async (name, input = {}) => { assert.ok(handlers.has(name), name); return handlers.get(name)(input); };
  h.state = () => handlers.get('get-state')({});
  h.disk = () => JSON.parse(fs.readFileSync(path.join(directory, 'flashcards.json'), 'utf8'));
  h.activate();
  t.after(() => { h.dispose(); fs.rmSync(directory, { recursive: true, force: true }); });
  return h;
}

let factCounter = 0;
const ok = () => { factCounter++; return { facts: [{ name: `Fact ${factCounter}`, statement: `Fact ${factCounter} statement`, cards: [{ question: `Q${factCounter}?`, answer: `A${factCounter}` }] }] }; };
const paragraphs = (label, n) => Array.from({ length: n }, (_, i) => `${label} paragraph ${String(i).padStart(2, '0')} with enough padding text.`).join('\n\n');

async function startFile(h, chunks, name = 'Big.md') {
  await h.call('save-settings', { chunkBudget: 20 }); // ~80 chars per chunk
  const plan = await h.call('preflight-file', { name, markdown: paragraphs(name, chunks) });
  assert.equal(plan.chunkCount, chunks, 'fixture must produce the requested chunk count');
  await h.call('start-generation', { preflightId: plan.id, requestId: randomUUID() });
  await flush();
  return h.state().batch;
}

// Settle running workers wave by wave; decide(task, wave) -> 'ok' | 'timeout' | 'error'.
async function settle(h, decide = () => 'ok') {
  for (let wave = 0; wave < 60; wave++) {
    const running = h.workers.running();
    if (!running.length) return;
    for (const task of running) {
      const verdict = decide(task, wave);
      if (verdict === 'ok') h.workers.complete(task.id, ok());
      else if (verdict === 'timeout') h.workers.complete(task.id, null, 'failed', 'timeout');
      else h.workers.complete(task.id, null, 'failed', 'run_error');
    }
    await flush();
  }
  assert.fail('workers never settled');
}

const isFirst = (h, task) => h.state().batch.chunks[0].requestId === task.requestId;
const counts = batch => batch.chunks.reduce((m, c) => ({ ...m, [c.status]: (m[c.status] ?? 0) + 1 }), {});

test('13 chunks never exceed 4 workers in flight and all complete with 13/13 progress', async t => {
  const h = harness(t);
  const batch = await startFile(h, 13);
  assert.equal(batch.total, 13);
  assert.equal(h.workers.stats.starts, LIMIT, 'only the first four chunks start');
  assert.deepEqual(counts(h.state().batch), { pending: 9, running: 4 });
  await settle(h);
  const done = h.state().batch;
  assert.equal(h.workers.stats.starts, 13);
  assert.ok(h.workers.stats.maxInFlight <= LIMIT, `max in flight ${h.workers.stats.maxInFlight}`);
  assert.equal(done.status, 'completed');
  assert.equal(done.completed, 13);
  assert.equal(done.total, 13);
  assert.deepEqual(counts(done), { applied: 13 });
  assert.equal(done.added, 13);
});

test('chunks stay pending while queued and resume-results does not mark them interrupted', async t => {
  const h = harness(t);
  await startFile(h, 6);
  await h.call('resume-results');
  assert.deepEqual(counts(h.state().batch), { pending: 2, running: 4 });
  await settle(h);
  assert.equal(h.state().batch.status, 'completed');
});

test('cancel while chunks are queued cancels them without ever starting a worker for them', async t => {
  const h = harness(t);
  await startFile(h, 13);
  await h.call('cancel-generation', { batchId: h.state().batch.id });
  assert.deepEqual(counts(h.state().batch), { cancelled: 9, running: 4 });
  for (const task of h.workers.running()) h.workers.complete(task.id, ok());
  await flush(); await flush();
  assert.equal(h.workers.stats.starts, LIMIT, 'queued chunks never start after cancel');
  const batch = h.state().batch;
  assert.equal(batch.status, 'cancelled');
  assert.equal(batch.completed, 13);
  assert.equal(batch.chunks.filter(c => c.status === 'cancelled').length, 13);
});

test('a timeout is retried once automatically at the end of the queue and can succeed', async t => {
  const h = harness(t);
  await startFile(h, 13);
  let timedOutRequestId = null;
  await settle(h, task => {
    if (!timedOutRequestId && isFirst(h, task)) { timedOutRequestId = task.requestId; return 'timeout'; }
    return 'ok';
  });
  assert.ok(timedOutRequestId, 'first chunk timed out');
  assert.equal(h.workers.stats.starts, 14, '13 chunks plus exactly one retry');
  assert.ok(h.workers.stats.maxInFlight <= LIMIT);
  const retryRequestId = h.state().batch.chunks[0].requestId;
  assert.notEqual(retryRequestId, timedOutRequestId, 'retry uses a fresh worker request');
  assert.equal(h.workers.stats.order.indexOf(retryRequestId), 13, 'retry starts last, after every first attempt');
  const batch = h.state().batch;
  assert.equal(batch.status, 'completed');
  assert.deepEqual(counts(batch), { applied: 13 });
  assert.equal(batch.chunks.filter(c => c.attempts === 1).length, 1);
  assert.equal(h.disk().version, 1);
});

test('two timeouts fail the chunk, leave the batch partial and Retry failed still works', async t => {
  const h = harness(t);
  await startFile(h, 6);
  await settle(h, task => isFirst(h, task) ? 'timeout' : 'ok');
  assert.equal(h.workers.stats.starts, 7, 'one automatic retry only');
  const batch = h.state().batch;
  assert.equal(batch.status, 'partial');
  const failed = batch.chunks.filter(c => c.status === 'failed');
  assert.equal(failed.length, 1);
  assert.match(failed[0].error, /Worker did not return a result \(timeout\)/);
  const retry = await h.call('preflight-file-retry', { batchId: batch.id });
  assert.equal(retry.chunkCount, 1);
  await h.call('start-generation', { preflightId: retry.id, requestId: randomUUID() });
  await flush();
  await settle(h);
  assert.equal(h.state().batch.status, 'completed');
});

test('non-timeout errors are never retried automatically', async t => {
  const h = harness(t);
  await startFile(h, 6);
  await settle(h, task => isFirst(h, task) ? 'error' : 'ok');
  assert.equal(h.workers.stats.starts, 6);
  const batch = h.state().batch;
  assert.equal(batch.status, 'partial');
  assert.deepEqual(counts(batch), { applied: 5, failed: 1 });
  assert.equal(batch.chunks.some(c => c.attempts), false);
});

test('restart with queued chunks marks never-started chunks interrupted and they are recoverable', async t => {
  const h = harness(t);
  await startFile(h, 13);
  h.activate(); // simulated restart: queue lives in memory only
  await flush();
  assert.deepEqual(counts(h.state().batch), { interrupted: 9, running: 4 });
  await settle(h);
  assert.equal(h.workers.stats.starts, LIMIT, 'queued chunks are not started after restart');
  const batch = h.state().batch;
  assert.equal(batch.status, 'partial');
  const retry = await h.call('preflight-file-retry', { batchId: batch.id });
  assert.equal(retry.chunkCount, 9);
  await h.call('start-generation', { preflightId: retry.id, requestId: randomUUID() });
  await flush();
  await settle(h);
  assert.ok(h.workers.stats.maxInFlight <= LIMIT);
  assert.equal(h.state().batch.status, 'completed');
});

test('multi-file batches share the same limit and complete every file', async t => {
  const h = harness(t);
  await h.call('save-settings', { chunkBudget: 20 });
  const files = [{ name: 'A.md', markdown: paragraphs('A', 7) }, { name: 'B.md', markdown: paragraphs('B', 7) }];
  const plan = await h.call('preflight-files', { files });
  assert.equal(plan.chunkCount, 14);
  await h.call('start-generation', { preflightId: plan.id, requestId: randomUUID() });
  await flush();
  assert.equal(h.workers.stats.starts, LIMIT);
  await settle(h);
  const batch = h.state().batch;
  assert.equal(batch.kind, 'files');
  assert.equal(batch.status, 'completed');
  assert.equal(batch.completed, 14);
  assert.ok(h.workers.stats.maxInFlight <= LIMIT);
  assert.equal(h.state().decks.length, 2);
});
