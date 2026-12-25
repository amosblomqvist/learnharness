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
  // Fault injection: waitReject = number of upcoming wait() calls that reject; getFail = task id set; holdNext = park the next wait() until release();
  // listFail = list() throws; startThrow = { left, accept } makes start() throw (optionally after accepting); onStart = hook.
  const faults = { waitReject: 0, getFail: new Set(), holdNext: 0, listFail: false, startThrow: null, onStart: null };
  const held = new Map();
  const emit = task => {
    for (const listener of subscriptions.get(task.id) ?? []) listener(structuredClone(task));
    if (terminal(task)) for (const done of [...(waiters.get(task.id) ?? [])]) done();
  };
  const service = {
    register(value) { definitions.set(value.id, value); return () => {}; },
    start(workerId, options) {
      const prior = [...tasks.values()].find(t => t.requestId === options.requestId);
      if (prior) return structuredClone(prior);
      const throwing = faults.startThrow?.left > 0 && (faults.startThrow.left--, true);
      if (throwing && !faults.startThrow.accept) throw new Error('start rejected');
      faults.onStart?.();
      stats.starts++;
      const task = {
        id: randomUUID(),
        workerId,
        requestId: options.requestId,
        input: structuredClone(options.input),
        model: structuredClone(options.model),
        timeoutMs: options.timeoutMs,
        hasOptions: Object.hasOwn(options, 'options'),
        hasMaxTurns: Object.hasOwn(options, 'maxTurns'),
        options: options.options === undefined ? undefined : structuredClone(options.options),
        status: 'running',
        turns: 0,
        activity: 'waiting',
      };
      tasks.set(task.id, task);
      stats.order.push(task.requestId);
      stats.maxInFlight = Math.max(stats.maxInFlight, [...tasks.values()].filter(t => !terminal(t)).length);
      if (throwing) throw new Error('start failed after acceptance');
      return structuredClone(task);
    },
    list() { if (faults.listFail) throw new Error('list failed'); return structuredClone([...tasks.values()]); },
    get(id) { if (faults.getFail.has(id)) throw new Error('get failed'); return structuredClone(tasks.get(id)); },
    subscribe(id, listener) {
      const listeners = subscriptions.get(id) ?? new Set(); subscriptions.set(id, listeners); listeners.add(listener);
      return () => listeners.delete(listener);
    },
    wait(id, signal) {
      if (faults.waitReject > 0) { faults.waitReject--; return Promise.reject(new Error('wait failed')); }
      if (faults.holdNext > 0) { faults.holdNext--; return new Promise(resolve => held.set(id, resolve)); }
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
    service, tasks, stats, faults, release: id => held.get(id)?.(),
    running: () => [...tasks.values()].filter(t => !terminal(t)),
    complete(id, value, status = 'succeeded', code = 'run_error') {
      const task = tasks.get(id);
      if (status === 'succeeded') definitions.get(task.workerId).validateResult(value, { input: task.input });
      task.status = status;
      if (status === 'succeeded') task.result = structuredClone(value);
      else task.error = { code, message: 'Synthetic worker failure' };
      emit(task);
    },
    // Mirrors PluginWorkerService's wall-clock deadline classification: only tasks
    // started with top-level `timeoutMs` emit error.code === 'timeout'.
    expireWallClock(id) {
      const task = tasks.get(id);
      task.status = 'failed';
      task.error = task.timeoutMs !== undefined
        ? { code: 'timeout', message: 'Worker task timed out' }
        : { code: 'run_error', message: 'Request timed out without worker timeoutMs' };
      emit(task);
    },
  };
}

function harness(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flashcards-concurrency-'));
  const workers = workerService();
  const h = { workers, directory, graph: { propositions: [], chains: [], sessions: {}, fileSources: {} }, catalog: {
    slots: { cheap: { model: { provider: 'mock', id: 'cheap' }, thinkingLevel: 'high' } },
    models: [{ provider: 'mock', id: 'cheap', name: 'Mock cheap', supportedLevels: ['off', 'low', 'medium', 'high'], contextWindow: 100000, maxTokens: 8192 }],
  } };
  let handlers, controller, cleanups = [];
  h.dispose = () => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); controller?.abort(); };
  h.activate = () => {
    h.dispose(); handlers = new Map(); controller = new AbortController();
    activate({ dataDirectory: directory, signal: controller.signal, workers: workers.service,
      learning: { graph: () => structuredClone(h.graph) },
      inference: { catalog: async () => structuredClone(h.catalog) },
      events: { emit() { if (h.failNextEmit) { h.failNextEmit = false; throw new Error('emit failed'); } } }, handle: (name, handler) => handlers.set(name, handler),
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

const slotsHeld = h => h.workers.running().length;

test('a rejecting wait() releases the slot, so queued chunks still drain', async t => {
  const h = harness(t);
  h.workers.faults.waitReject = 1;
  await startFile(h, 6);
  await flush();
  assert.equal(h.workers.stats.starts, 5, 'the failed observer freed its slot and the queue advanced');
  assert.ok(h.workers.stats.maxInFlight <= LIMIT + 1);
  const stuck = h.workers.running()[0];
  for (let wave = 0; wave < 10; wave++) {
    const others = h.workers.running().filter(x => x.id !== stuck.id);
    if (!others.length) break;
    for (const task of others) h.workers.complete(task.id, ok());
    await flush();
  }
  assert.equal(h.workers.stats.starts, 6);
  await h.call('resume-results'); // re-observes the still-running worker
  h.workers.complete(stuck.id, ok());
  await flush();
  assert.equal(h.state().batch.status, 'completed');
});

test('resume-results after a transient get() failure drains every chunk', async t => {
  const h = harness(t);
  await startFile(h, 6);
  const victim = h.workers.running()[0];
  h.workers.faults.getFail.add(victim.id);
  await settle(h);
  assert.equal(h.workers.stats.starts, 6, 'the queue advanced despite the failing get()');
  assert.equal(h.state().batch.status, 'running');
  h.workers.faults.getFail.clear();
  await h.call('resume-results');
  await flush();
  const batch = h.state().batch;
  assert.equal(batch.status, 'completed');
  assert.deepEqual(counts(batch), { applied: 6 });
});

test('resume-results frees slots and pumps remaining pending chunks', async t => {
  const h = harness(t);
  await startFile(h, 6);
  // Terminal tasks whose watchers have not fired yet: reconcile must apply them and release their slots.
  for (const task of h.workers.running()) h.workers.complete(task.id, ok());
  await h.call('resume-results');
  assert.equal(h.workers.stats.starts, 6);
  await settle(h);
  assert.equal(h.state().batch.status, 'completed');
});

test('a throw while recording the task id does not stall or leak the slot', async t => {
  const h = harness(t);
  h.workers.faults.onStart = () => { h.workers.faults.onStart = null; h.failNextEmit = true; };
  await startFile(h, 6);
  await settle(h);
  assert.equal(h.workers.stats.starts, 6);
  assert.equal(h.state().batch.status, 'completed');
  assert.ok(h.workers.stats.maxInFlight <= LIMIT);
});

test('start() rejecting (with list() also throwing) fails only that chunk and the queue keeps going', async t => {
  const h = harness(t);
  h.workers.faults.startThrow = { left: 1, accept: false };
  h.workers.faults.listFail = true;
  await startFile(h, 6);
  await settle(h);
  h.workers.faults.listFail = false;
  const batch = h.state().batch;
  assert.equal(h.workers.stats.starts, 5);
  assert.deepEqual(counts(batch), { applied: 5, failed: 1 });
  assert.equal(batch.status, 'partial');
});

test('start() throwing after the worker was accepted still watches that worker', async t => {
  const h = harness(t);
  h.workers.faults.startThrow = { left: 1, accept: true };
  await startFile(h, 6);
  await settle(h);
  assert.equal(h.workers.stats.starts, 6);
  assert.equal(h.state().batch.chunks.filter(c => c.status === 'applied').length, 6);
});

test('stale attempt 2A: resume-results applies a timeout, then the old watcher firing must not fail the retry', async t => {
  const h = harness(t);
  await startFile(h, 4);
  const [first] = h.workers.running();
  h.workers.complete(first.id, null, 'failed', 'timeout');
  await h.call('resume-results'); // applies the timeout and queues the retry before the old watcher runs
  await flush();
  const chunk = h.state().batch.chunks[0];
  assert.notEqual(chunk.status, 'failed', 'old watcher must not mark the retried chunk failed');
  assert.equal(chunk.attempts, 1);
  assert.equal(h.workers.stats.starts, 5, 'exactly one retry worker started');
  await settle(h);
  assert.equal(h.state().batch.status, 'completed');
  assert.ok(h.workers.stats.maxInFlight <= LIMIT);
});

test('stale attempt 2B: a late success of a timed-out attempt cannot overwrite the retry or free its slot', async t => {
  const h = harness(t);
  h.workers.faults.holdNext = 1; // the first attempt's watcher stays parked until released
  await startFile(h, 5);
  const [first, second] = h.workers.running();
  h.workers.complete(first.id, null, 'failed', 'timeout');
  h.workers.complete(second.id, null, 'failed', 'timeout');
  await h.call('resume-results'); // both timeouts applied: retries queued, slots reused
  await flush();
  const chunk0 = h.state().batch.chunks[0];
  assert.equal(chunk0.attempts, 1);
  assert.equal(h.workers.running().length, LIMIT);
  assert.equal(h.workers.stats.starts, 6, 'chunk 4 and the retry of chunk 0 are running; the retry of chunk 1 waits');
  // Late, conflicting success of the old attempt arrives through its parked watcher.
  const old = h.workers.tasks.get(first.id);
  old.status = 'succeeded'; old.result = ok(); delete old.error;
  h.workers.release(first.id);
  await flush();
  assert.notEqual(h.state().batch.chunks[0].status, 'applied', 'late old result is ignored');
  assert.equal(h.workers.running().length, LIMIT, 'the old attempt did not free a slot for a fifth worker');
  assert.equal(h.workers.stats.starts, 6);
  assert.ok(h.workers.stats.maxInFlight <= LIMIT);
  await settle(h);
  const batch = h.state().batch;
  assert.equal(batch.status, 'completed');
  assert.equal(batch.chunks[0].added, 1);
});

test('FC-1: non-Antigravity chunk workers pass top-level timeoutMs alongside transport options so wall-clock timeouts auto-retry once', async t => {
  for (const [provider, id] of [['openai', 'gpt-4o-mini'], ['anthropic', 'claude-haiku-4-5'], ['google', 'gemini-2.5-flash'], ['ollama', 'llama3.2']]) {
    const h = harness(t);
    h.catalog = {
      slots: { cheap: { model: { provider, id }, thinkingLevel: 'low' } },
      models: [{ provider, id, name: `${provider}/${id}`, supportedLevels: ['off', 'low', 'medium', 'high'], contextWindow: 100000, maxTokens: 8192 }],
    };
    // File batch: verify top-level timeoutMs + transport options and real wall-clock timeout -> auto-retry.
    await startFile(h, 2, `${provider}.md`);
    const initialTasks = h.workers.running();
    assert.equal(initialTasks.length, 2);
    for (const task of initialTasks) {
      assert.equal(task.timeoutMs, 120000, `${provider}: top-level timeoutMs must be passed to PluginWorkerService`);
      assert.deepEqual(task.options, { timeoutMs: 120000, maxRetries: 0 }, `${provider}: transport options preserved`);
      assert.equal(task.hasMaxTurns, false, `${provider}: official workers omit maxTurns`);
    }
    const first = initialTasks[0];
    h.workers.expireWallClock(first.id);
    h.workers.complete(initialTasks[1].id, ok());
    await flush();
    const retries = h.workers.running();
    assert.equal(retries.length, 1, `${provider}: wall-clock timeout must trigger one automatic retry`);
    assert.notEqual(retries[0].requestId, first.requestId);
    assert.equal(retries[0].timeoutMs, 120000);
    assert.deepEqual(retries[0].options, { timeoutMs: 120000, maxRetries: 0 });
    h.workers.complete(retries[0].id, ok());
    await flush();
    assert.equal(h.state().batch.status, 'completed');
    assert.equal(h.state().batch.chunks[0].attempts, 1);

    // Graph batch: verify generate-cues-v1 receives the exact same timeout contract.
    h.graph = {
      propositions: [{ id: 'p1', name: 'Fact 1', statement: 'Statement 1', provenance: [{ chatId: 'chat-1' }] }],
      chains: [],
      sessions: { 'chat-1': 'Session 1' },
      fileSources: {},
    };
    const graphPlan = await h.call('preflight', { propositionIds: ['p1'] });
    await h.call('start-generation', { preflightId: graphPlan.id, requestId: randomUUID() });
    await flush();
    const [graphTask] = h.workers.running();
    assert.equal(graphTask.workerId, 'generate-cues-v1');
    assert.equal(graphTask.timeoutMs, 120000);
    assert.deepEqual(graphTask.options, { timeoutMs: 120000, maxRetries: 0 });
    assert.equal(graphTask.hasMaxTurns, false);
    h.workers.expireWallClock(graphTask.id);
    await flush();
    const [graphRetry] = h.workers.running();
    assert.equal(graphRetry.timeoutMs, 120000);
    h.workers.complete(graphRetry.id, { propositions: [{ propositionId: 'p1', cards: [{ question: 'Q?', answer: 'A' }] }] });
    await flush();
    assert.equal(h.state().batch.status, 'completed');
    assert.equal(h.state().batch.chunks[0].attempts, 1);
  }
});

test('FC-1: Antigravity chunk workers pass top-level timeoutMs without raw inference options and auto-retry timeouts once', async t => {
  const h = harness(t);
  h.catalog = {
    slots: { cheap: { model: { provider: 'antigravity', id: 'gemini-2.5-pro' }, thinkingLevel: 'medium' } },
    models: [{ provider: 'antigravity', id: 'gemini-2.5-pro', name: 'Antigravity Pro', supportedLevels: ['off', 'low', 'medium', 'high'], contextWindow: 100000, maxTokens: 8192 }],
  };
  // Enforce PluginInference's Antigravity contract: raw inference options are rejected.
  const originalStart = h.workers.service.start;
  h.workers.service.start = (workerId, opts) => {
    if (opts.model?.provider === 'antigravity' && opts.options && Object.keys(opts.options).some(k => k !== 'reasoning')) {
      throw new Error('Antigravity managed tasks support model selection and thinking level, not raw inference options.');
    }
    return originalStart(workerId, opts);
  };
  await startFile(h, 1, 'agy.md');
  const [task] = h.workers.running();
  assert.equal(task.timeoutMs, 120000, 'Antigravity worker must still enforce wall-clock timeoutMs');
  assert.equal(task.hasOptions, false, 'Antigravity worker must omit raw inference options');
  assert.equal(task.hasMaxTurns, false);
  h.workers.expireWallClock(task.id);
  await flush();
  const [retry] = h.workers.running();
  assert.notEqual(retry.requestId, task.requestId);
  assert.equal(retry.timeoutMs, 120000);
  assert.equal(retry.hasOptions, false);
  h.workers.complete(retry.id, ok());
  await flush();
  assert.equal(h.state().batch.status, 'completed');
  assert.equal(h.state().batch.chunks[0].attempts, 1);
});
