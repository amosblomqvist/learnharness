'use strict';
const { randomUUID, createHash } = require('node:crypto');
const path = require('node:path');
const { openStore } = require('./store.cjs');
const scheduler = require('./scheduler.cjs');
const { statistics } = require('./statistics.cjs');
const fileGeneration = require('./file-generation.cjs');
const { normalizeFolder, folderKey, resolveCanonicalFolder } = require('./folders.cjs');
const directImport = require('./direct-import.cjs');

const { graphInstructions: instructions, graphPromptFor: promptFor } = require('./generation-prompts.cjs');
const resultSchema = {
  type: 'object', additionalProperties: false, required: ['propositions'], properties: {
    propositions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['propositionId', 'cards'], properties: {
      propositionId: { type: 'string', minLength: 1 }, cards: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['question', 'answer'], properties: { question: { type: 'string', minLength: 1 }, answer: { type: 'string', minLength: 1 } } } },
    } } },
  },
};
const MAX_BATCH_FILES = 20;
const MAX_BATCH_MARKDOWN_BYTES = 10 * 1024 * 1024;
const isFileBatch = b => b?.kind === 'file' || b?.kind === 'files';
const estimate = (input) => Math.ceil(Buffer.byteLength(instructions + JSON.stringify(resultSchema) + promptFor(input), 'utf8') / 3) + 256;
const fingerprint = (input) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const activeBatch = (s) => s.batches.findLast(b => ['running', 'cancelling'].includes(b.status));
const memberships = (s, id) => s.decks.filter(d => d.propositionIds.includes(id)).map(d => d.id);
const isLocal = p => p.origin === 'file' || p.origin === 'manual';
const reviewConfiguration = s => fingerprint({ retention: s.retention, learningSteps: s.learningSteps, relearningSteps: s.relearningSteps, dayStart: s.dayStart, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
// At most this many chunk workers run at once; the rest wait as `pending` and start as slots free.
const MAX_CONCURRENT_CHUNK_WORKERS = 4;
// Wall-clock deadline per chunk worker attempt; enforced by PluginWorkerService so timeouts emit code 'timeout'.
const CHUNK_WORKER_TIMEOUT_MS = 120000;
// A chunk whose worker timed out is requeued automatically this many times (other errors never are).
const MAX_TIMEOUT_RETRIES = 1;
const fail = (message) => { throw new Error(message); };
function requiredText(value, label) { if (typeof value !== 'string' || !value.trim()) fail(`${label} must not be blank.`); return value; }
function validateSettings(patch, old) {
  const allowed = new Set(['retention', 'learningSteps', 'relearningSteps', 'dayStart', 'chunkBudget', 'modelOverride', 'thinkingOverride']);
  for (const key of Object.keys(patch)) if (!allowed.has(key)) fail(`Unsupported setting: ${key}`);
  const s = { ...old, ...patch };
  if (s.thinkingOverride === null) delete s.thinkingOverride;
  if (!Number.isFinite(s.retention) || s.retention < .7 || s.retention > .99) fail('Desired retention must be between 70% and 99%.');
  for (const key of ['learningSteps', 'relearningSteps']) {
    if (!Array.isArray(s[key]) || !s[key].length || s[key].some((v, i, a) => !Number.isSafeInteger(v) || v < 1 || v >= 1440 || (i > 0 && v <= a[i - 1]))) fail('Use nonempty, increasing whole-minute steps shorter than one day.');
  }
  if (!Number.isInteger(s.dayStart) || s.dayStart < 0 || s.dayStart > 23) fail('Study-day start must be a whole hour from 0 to 23.');
  if (!Number.isSafeInteger(s.chunkBudget) || s.chunkBudget < 1) fail('Input budget must be a positive safe whole number.');
  if (s.modelOverride !== null && (!s.modelOverride || typeof s.modelOverride.provider !== 'string' || typeof s.modelOverride.id !== 'string')) fail('Invalid model override.');
  if (s.thinkingOverride !== undefined && !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(s.thinkingOverride)) fail('Invalid thinking level.');
  return s;
}
function validateResult(result, context) {
  const input = context.input;
  if (!result || !Array.isArray(result.propositions)) fail('Return a propositions array.');
  const remaining = new Set(input.targets);
  for (const row of result.propositions) {
    if (!remaining.delete(row.propositionId)) fail(`Unknown or repeated target: ${row.propositionId}`);
    if (!Array.isArray(row.cards)) fail('Each target needs a cards array.');
    const known = input.cards.find(c => c.propositionId === row.propositionId);
    const questions = new Set((known?.active ?? []).map(c => c.question.trim()));
    for (const card of row.cards) {
      requiredText(card.question, 'Question'); requiredText(card.answer, 'Answer');
      if (questions.has(card.question.trim())) fail(`Duplicate question for ${row.propositionId}; propose a distinct missing cue.`);
      questions.add(card.question.trim());
    }
  }
  if (remaining.size) fail(`Missing targets: ${[...remaining].join(', ')}`);
}
function pack(graph, ids, state) {
  const nodes = new Map(graph.propositions.map(n => [n.id, n]));
  const targets = [...new Set(ids)];
  if (!targets.length) fail('Select at least one proposition.');
  for (const id of targets) if (!nodes.has(id)) fail(`Selected proposition is no longer in the graph: ${id}`);
  function assemble(selected) {
    const selectedSet = new Set(selected);
    const chains = graph.chains.filter(c => selectedSet.has(c.conclusion) || c.premises.some(id => selectedSet.has(id)));
    const needed = new Set([...selected, ...chains.flatMap(c => [...c.premises, c.conclusion])]);
    const propositions = [...needed].map(id => {
      const n = nodes.get(id); if (!n) fail(`Incomplete reasoning chain: ${id}`);
      return { id, name: n.name, statement: n.statement };
    });
    const sources = selected.map(id => {
      const node = nodes.get(id), sourceId = node.provenance[0]?.chatId;
      if (!sourceId) fail(`No birth source is recorded for ${node.name}.`);
      const label = graph.sessions[sourceId] ?? (graph.fileSources[sourceId] ? path.basename(graph.fileSources[sourceId]) : sourceId);
      return { propositionId: id, sourceId, label, node };
    });
    const cards = selected.map(id => {
      const cues = state.propositions[id]?.cues ?? [];
      return { propositionId: id, active: cues.filter(c => !c.deleted).map(({ question, answer }) => ({ question, answer })) };
    });
    return { targets: selected, propositions, chains: chains.map(({ id, premises, conclusion }) => ({ id, premises, conclusion })), cards, sources };
  }
  // Like core extraction, the chunk budget covers source material only.
  // Instructions, schema, chains and existing cards still count in estimate()
  // for the full-request preview, but not for chunk grouping.
  const chunks = []; let current = [], currentTokens = 0;
  for (const id of targets) {
    const node = nodes.get(id), tokens = Math.ceil(`${node.name}\n${node.statement}`.length / 4);
    if (current.length && currentTokens + tokens > state.settings.chunkBudget) {
      chunks.push(assemble(current)); current = []; currentTokens = 0;
    }
    // An indivisible over-budget target rides alone, as a core message does.
    current.push(id); currentTokens += tokens;
  }
  if (current.length) chunks.push(assemble(current));
  return chunks;
}

function activate(ctx) {
  if (!ctx.workers?.register || !ctx.learning?.graph) fail('This app build does not provide the plugin capabilities required by Flashcards.');
  const store = openStore(ctx.dataDirectory);
  const preflights = new Map(), tickets = new Map(), observers = new Map(), applicationErrors = new Map(), jobs = new Map();
  let disposed = false, sourceCleanupError = null;
  const alive = () => { if (disposed || ctx.signal.aborted) fail('Flashcards is disabled.'); };
  const notify = (topic = 'changed') => { if (!disposed && !ctx.signal.aborted) ctx.events.emit(topic); };
  function change(update, topic) { alive(); const result = store.change(update); notify(topic); return result; }
  // Commit metadata removal first; a durable queue makes file cleanup retryable
  // after unlink/save failures without resurrecting decks or source records.
  function finishSourceCleanup() {
    const pending = store.get().pendingSourceRemovals ?? [];
    if (!pending.length) { sourceCleanupError = null; return; }
    try {
      for (const id of pending) store.removeSource(id);
      change(s => { delete s.pendingSourceRemovals; });
      sourceCleanupError = null;
    } catch (error) {
      sourceCleanupError = `Content was deleted, but saved-file cleanup is pending: ${error.message}. Retry deletion or reload Flashcards to finish cleanup.`;
      throw new Error(sourceCleanupError);
    }
  }
  try { finishSourceCleanup(); } catch { /* expose pending cleanup in the view; retry on deletion or next activation */ }
  function graphNow() { const g = ctx.learning.graph(); if (!Array.isArray(g.propositions) || !Array.isArray(g.chains)) fail('Could not read the knowledge graph.'); return g; }
  const prop = (s, id) => Object.hasOwn(s.propositions, id) ? s.propositions[id] : fail('Proposition not found.');
  const deck = (s, id) => s.decks.find(d => d.id === id) ?? fail('Deck not found.');
  const fileSource = (s, id) => Object.hasOwn(s.fileSources ?? {}, id) ? s.fileSources[id] : fail('File source not found.');
  function liveIds(s) { return new Set([...graphNow().propositions.map(p => p.id), ...Object.values(s.propositions).filter(isLocal).map(p => p.id)]); }
  function counts(s, now) {
    const { start, end } = scheduler.dayBounds(now, s.settings.dayStart);
    const result = Object.fromEntries(s.decks.map(d => [d.id, 0]));
    for (const review of s.reviews) if (review.introduced && review.at >= start && review.at < end) for (const id of review.deckIds) if (id in result) result[id]++;
    return result;
  }
  function view() {
    alive(); const s = store.get(), live = liveIds(s), now = Date.now();
    const newCounts = counts(s, now);
    const propositions = Object.values(s.propositions).map(p => ({ ...p, memberships: memberships(s, p.id), archived: !live.has(p.id) }));
    const decks = s.decks.map(d => ({ ...d, newToday: newCounts[d.id], due: propositions.filter(p => !p.archived && d.propositionIds.includes(p.id) && p.cues.some(c => !c.deleted) && p.schedule.state !== 0 && scheduler.isDue(p.schedule, now, s.settings.dayStart)).length }));
    const b = s.batches.at(-1);
    const batch = b ? { ...b, kind: b.kind ?? 'graph', chunks: b.chunks.map(c => {
      if (applicationErrors.has(c.id)) return { ...c, error: applicationErrors.get(c.id) };
      if (['queued', 'running'].includes(c.status) && c.taskId) { try { const t = ctx.workers.get(c.taskId); return { ...c, status: t.status === 'succeeded' ? 'saving' : t.status }; } catch { /* keep durable application status */ } }
      return c;
    }), added: b.chunks.reduce((n, c) => n + (c.added || 0), 0), completed: b.chunks.filter(c => ['applied', 'failed', 'cancelled', 'interrupted'].includes(c.status)).length, total: b.chunks.length,
      failedTargetIds: b.chunks.filter(c => ['failed', 'cancelled', 'interrupted'].includes(c.status)).flatMap(c => c.targetIds ?? []),
      ...(isFileBatch(b) ? { failedChunkIds: b.chunks.filter(c => ['failed', 'cancelled', 'interrupted'].includes(c.status)).map(c => c.id) } : {}),
      error: b.chunks.map(c => applicationErrors.get(c.id)).find(Boolean),
    } : null;
    return { revision: s.revision, settings: s.settings, decks, propositions, batch, statistics: statistics(s, live, now), ...(sourceCleanupError ? { cleanupError: sourceCleanupError } : {}) };
  }
  function finishBatch(s, b) {
    if (b.chunks.some(c => !['applied', 'failed', 'cancelled', 'interrupted'].includes(c.status))) return;
    b.status = b.cancelRequested ? 'cancelled' : b.chunks.every(c => c.status === 'applied') ? 'completed' : b.chunks.every(c => c.status === 'interrupted') ? 'interrupted' : 'partial';
  }
  function applyOutcome(batchId, chunkId, task) {
    if (disposed || ctx.signal.aborted) return;
    let retryQueued = false, stale = false;
    try {
      change(s => {
        const b = s.batches.find(b => b.id === batchId), c = b?.chunks.find(c => c.id === chunkId);
        if (!c || c.status === 'applied' || ['failed', 'cancelled', 'interrupted'].includes(c.status)) return;
        // A late outcome of an older attempt (e.g. one already auto-retried) must not touch the current attempt.
        if (task.requestId !== c.requestId || (c.taskId && task.id !== c.taskId)) { stale = true; return; }
        if (b.cancelRequested) { c.status = 'cancelled'; finishBatch(s, b); return; }
        if (task.status === 'failed' && task.error?.code === 'timeout' && (c.attempts ?? 0) < MAX_TIMEOUT_RETRIES && jobs.has(batchId)) {
          // Timeout-only automatic retry: fresh worker request, back of the queue.
          c.attempts = (c.attempts ?? 0) + 1; c.status = 'pending'; c.requestId = randomUUID(); c.taskId = null; retryQueued = true; return;
        }
        if (task.status !== 'succeeded') { c.status = task.status === 'cancelled' ? 'cancelled' : task.status === 'interrupted' ? 'interrupted' : 'failed'; c.error = `Worker did not return a result (${task.error?.code || task.status}). Check Background agents for details.`; finishBatch(s, b); return; }
        let added = 0;
        if (isFileBatch(b)) {
          const sid = b.kind === 'files' ? c.sourceId : b.sourceId;
          const source = fileSource(s, sid), destination = deck(s, source.deckId);
          for (const row of task.result.facts) {
            let p = Object.values(s.propositions).find(p => p.origin === 'file' && p.sourceId === source.id && p.statement.trim() === row.statement.trim());
            if (!p) {
              p = { id: `file:${randomUUID()}`, origin: 'file', sourceId: source.id, name: row.name, statement: row.statement, cues: [], schedule: scheduler.createSchedule(), firstReviewedAt: null, learningCueId: null, version: 0 };
              s.propositions[p.id] = p; destination.propositionIds.push(p.id);
            }
            const seen = new Set(p.cues.map(c => c.question.trim()));
            for (const card of row.cards) if (!seen.has(card.question.trim())) {
              seen.add(card.question.trim()); p.cues.push({ id: randomUUID(), question: card.question, answer: card.answer, latestRating: null }); p.version++; added++;
            }
          }
        } else for (const row of task.result.propositions) {
          const source = task.input.sources.find(x => x.propositionId === row.propositionId);
          let p = s.propositions[row.propositionId];
          const seen = new Set((p?.cues ?? []).map(c => c.question.trim()));
          const additions = row.cards.filter(card => { const q = card.question.trim(); if (seen.has(q)) return false; seen.add(q); return true; });
          if (!p && additions.length) {
            let destination = s.decks.find(d => d.sourceId === source.sourceId);
            if (!destination) { destination = { id: randomUUID(), name: source.label, sourceId: source.sourceId, newLimit: 20, propositionIds: [] }; s.decks.push(destination); }
            p = { id: row.propositionId, origin: 'graph', name: source.node.name, statement: source.node.statement, snapshot: source.node, cues: [], schedule: scheduler.createSchedule(), firstReviewedAt: null, learningCueId: null, version: 0 };
            s.propositions[p.id] = p; destination.propositionIds.push(p.id);
          }
          if (p) for (const card of additions) { p.cues.push({ id: randomUUID(), question: card.question, answer: card.answer, latestRating: null }); p.version++; added++; }
        }
        c.status = 'applied'; c.added = added; finishBatch(s, b);
      }, 'batch-changed');
      if (stale) return;
      applicationErrors.delete(chunkId);
      if (retryQueued) jobs.get(batchId)?.requeue(chunkId);
    } catch (error) { applicationErrors.set(chunkId, `Result could not be saved: ${error.message}`); notify('batch-changed'); }
  }
  function watch(batchId, chunkId, taskId, requestId) {
    if (observers.has(taskId)) return;
    let last = '';
    const unsubscribe = ctx.workers.subscribe(taskId, task => {
      const current = `${task.status}:${task.turns}:${task.activity}`;
      if (current !== last) { last = current; notify('batch-changed'); }
    });
    observers.set(taskId, unsubscribe);
    ctx.workers.wait(taskId, ctx.signal).then(() => {
      if (disposed || ctx.signal.aborted) return;
      applyOutcome(batchId, chunkId, ctx.workers.get(taskId));
    }).catch(error => { if (!disposed && !ctx.signal.aborted) { applicationErrors.set(chunkId, error.message); notify('batch-changed'); } })
      .finally(() => {
        if (disposed || ctx.signal.aborted) return;
        // Always release the observer and this attempt's slot, even when wait()/get() failed.
        try { observers.get(taskId)?.(); } catch { /* best-effort unsubscribe */ }
        observers.delete(taskId);
        jobs.get(batchId)?.done(chunkId, requestId);
      });
  }
  // Backend-owned dispatcher: bounded concurrency, queued chunks stay `pending` until a slot frees.
  // `active` maps chunkId -> requestId of the attempt that owns the slot.
  function dispatchChunks(batchId, plan) {
    const batchOf = () => store.get().batches.find(b => b.id === batchId);
    const queue = batchOf().chunks.map((chunk, index) => ({ chunkId: chunk.id, index }));
    const active = new Map();
    const watchAttempt = (chunkId, taskId, requestId) => {
      active.set(chunkId, requestId);
      try { watch(batchId, chunkId, taskId, requestId); } catch (error) { active.delete(chunkId); applicationErrors.set(chunkId, error.message); }
    };
    const launch = ({ chunkId, index }, chunk) => {
      let task;
      try {
        const p = plan.plans[index];
        // Leave output sizing and context fit to native Pi/provider handling.
        // Always pass top-level timeoutMs so PluginWorkerService enforces the wall-clock
        // deadline and classifies expiry as error.code === 'timeout' (enabling timeout
        // auto-retry). Antigravity ACP rejects raw inference options.
        const limits = plan.model?.provider === 'antigravity'
          ? { timeoutMs: CHUNK_WORKER_TIMEOUT_MS }
          : { timeoutMs: CHUNK_WORKER_TIMEOUT_MS, options: { timeoutMs: CHUNK_WORKER_TIMEOUT_MS, maxRetries: 0 } };
        const filePlan = isFileBatch(plan);
        const chunkSourceId = p.sourceId ?? plan.sourceId;
        task = ctx.workers.start(filePlan ? 'generate-file-facts-v1' : 'generate-cues-v1', { requestId: chunk.requestId, input: filePlan ? { ...p.input, sourceId: chunkSourceId } : p.input, prompt: p.prompt, model: plan.model, purpose: 'user', ...limits });
      } catch (error) {
        // If acceptance happened, the durable request ID is enough to recover it.
        let accepted;
        try { accepted = ctx.workers.list().find(t => t.requestId === chunk.requestId); } catch { accepted = undefined; }
        if (accepted) { applicationErrors.set(chunkId, error.message); watchAttempt(chunkId, accepted.id, chunk.requestId); return; }
        try { change(s => { const b = s.batches.find(b => b.id === batchId), c = b.chunks.find(c => c.id === chunkId); c.status = 'failed'; c.error = error.message; finishBatch(s, b); }, 'batch-changed'); } catch (failure) { applicationErrors.set(chunkId, failure.message); }
        return;
      }
      // The worker is accepted: it owns a slot until its outcome is handled, even if saving the task id fails.
      try { change(s => { const c = s.batches.find(b => b.id === batchId).chunks.find(c => c.id === chunkId); c.taskId = task.id; c.status = 'queued'; }, 'batch-changed'); } catch (error) { applicationErrors.set(chunkId, error.message); }
      watchAttempt(chunkId, task.id, chunk.requestId);
    };
    const pump = () => {
      while (active.size < MAX_CONCURRENT_CHUNK_WORKERS && queue.length) {
        if (disposed || ctx.signal.aborted) return;
        const batch = batchOf();
        if (batch.cancelRequested) { queue.length = 0; break; }
        const item = queue.shift(), chunk = batch.chunks.find(c => c.id === item.chunkId);
        if (!chunk || chunk.status !== 'pending') continue;
        try { launch(item, chunk); } catch (error) { active.delete(item.chunkId); applicationErrors.set(item.chunkId, error.message); }
      }
      if (!active.size && !queue.length) jobs.delete(batchId);
    };
    jobs.set(batchId, {
      requeue(chunkId) { const index = batchOf().chunks.findIndex(c => c.id === chunkId); queue.push({ chunkId, index }); },
      done(chunkId, requestId) { if (active.get(chunkId) === requestId) { active.delete(chunkId); pump(); } },
    });
    pump();
  }
  function reconcile() {
    alive(); const tasks = ctx.workers.list();
    for (const b of store.get().batches) for (const c of b.chunks) {
      if (['applied', 'failed', 'cancelled', 'interrupted'].includes(c.status)) continue;
      const t = tasks.find(t => t.requestId === c.requestId);
      if (!t) {
        // Still waiting in this activation's dispatch queue: not interrupted, just not started yet.
        if (c.status === 'pending' && !c.taskId && !b.cancelRequested && jobs.has(b.id)) continue;
        if (c.taskId && !b.cancelRequested) { applicationErrors.set(c.id, 'The worker record could not be read. No result has been assumed.'); continue; }
        change(s => { const batch = s.batches.find(x => x.id === b.id), chunk = batch.chunks.find(x => x.id === c.id); chunk.status = batch.cancelRequested ? 'cancelled' : 'interrupted'; finishBatch(s, batch); }, 'batch-changed'); continue;
      }
      if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(t.status)) { applyOutcome(b.id, c.id, t); jobs.get(b.id)?.done(c.id, t.requestId); }
      else {
        if (!c.taskId) change(s => { const chunk = s.batches.find(x => x.id === b.id).chunks.find(x => x.id === c.id); chunk.taskId = t.id; chunk.status = t.status; }, 'batch-changed');
        watch(b.id, c.id, t.id, t.requestId);
      }
    }
  }
  ctx.cleanup(ctx.workers.register({ id: 'generate-cues-v1', instructions, resultSchema, validateResult }));
  ctx.cleanup(ctx.workers.register({ id: 'generate-file-facts-v1', instructions: fileGeneration.instructions, resultSchema: fileGeneration.resultSchema, validateResult: fileGeneration.validateResult }));
  reconcile();

  async function resolveModel(settings) {
    const catalog = await ctx.inference.catalog(); alive();
    const pin = settings.modelOverride ? { model: settings.modelOverride } : catalog.slots?.cheap;
    if (!pin?.model) fail('Configure the cheap model slot or choose a Flashcards model override.');
    const entry = catalog.models.find(m => m.provider === pin.model.provider && m.id === pin.model.id);
    if (!entry) fail('The selected model is unavailable. Choose a configured model.');
    const thinkingLevel = settings.thinkingOverride ?? pin.thinkingLevel;
    if (thinkingLevel && !entry.supportedLevels.includes(thinkingLevel)) fail('The selected thinking level is not supported by this model.');
    return { spec: { ...pin.model, ...(thinkingLevel ? { thinkingLevel } : {}) }, entry };
  }
  function register(name, handler) { ctx.handle(name, (input = {}) => { alive(); if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Invalid operation input.'); return handler(input); }); }
  register('get-state', view);
  register('get-catalog', () => ctx.inference.catalog());
  register('save-settings', patch => { change(s => { s.settings = validateSettings(patch, s.settings); }); return view(); });
  register('create-deck', ({ name, folder }) => {
    const cleanName = requiredText(name, 'Deck name').trim();
    const cleanFolder = normalizeFolder(folder);
    change(s => {
      const canonicalFolder = cleanFolder ? resolveCanonicalFolder(s.decks, cleanFolder) : undefined;
      s.decks.push({
        id: randomUUID(),
        name: cleanName,
        ...(canonicalFolder ? { folder: canonicalFolder } : {}),
        newLimit: 20,
        propositionIds: [],
      });
    });
    return view();
  });
  function createManualCard(input, newTarget) {
    const requestId = requiredText(input.requestId, 'Request ID');
    const question = requiredText(input.question, 'Question'), answer = requiredText(input.answer, 'Answer');
    const destination = newTarget
      ? { deckId: requiredText(input.deckId, 'Deck ID'), name: requiredText(input.name, 'Name').trim() }
      : { propositionId: requiredText(input.propositionId, 'Target ID') };
    const hash = fingerprint({ kind: newTarget ? 'create-card' : 'create-cue', ...destination, question, answer });
    const prior = store.get().creationReceipts?.find(r => r.requestId === requestId);
    if (prior) {
      if (prior.hash !== hash) fail('This request ID was already used for different work.');
      return { state: view(), propositionId: prior.propositionId, cueId: prior.cueId };
    }
    const created = change(s => {
      let p;
      if (newTarget) {
        const d = deck(s, destination.deckId);
        p = { id: `manual:${randomUUID()}`, origin: 'manual', name: destination.name, statement: '', cues: [], schedule: scheduler.createSchedule(), firstReviewedAt: null, learningCueId: null, version: 0 };
        s.propositions[p.id] = p; d.propositionIds.push(p.id);
      } else {
        p = prop(s, destination.propositionId);
        if (!isLocal(p) && !graphNow().propositions.some(node => node.id === p.id)) fail('The target is no longer in the graph.');
      }
      const cue = { id: randomUUID(), question, answer, latestRating: null };
      p.cues.push(cue); p.version++;
      s.creationReceipts ??= [];
      s.creationReceipts.push({ requestId, hash, propositionId: p.id, cueId: cue.id });
      return { propositionId: p.id, cueId: cue.id };
    });
    return { state: view(), ...created };
  }
  register('create-card', input => createManualCard(input, true));
  register('create-cue', input => createManualCard(input, false));
  register('save-deck', patch => {
    const hasFolder = Object.hasOwn(patch, 'folder');
    if (hasFolder) normalizeFolder(patch.folder);
    change(s => {
      const d = deck(s, patch.id);
      if (Object.hasOwn(patch, 'name')) d.name = requiredText(patch.name, 'Deck name').trim();
      if (Object.hasOwn(patch, 'newLimit')) { if (!Number.isSafeInteger(patch.newLimit) || patch.newLimit < 0) fail('Daily limit must be a nonnegative safe whole number.'); d.newLimit = patch.newLimit; }
      if (hasFolder) {
        const canonicalFolder = resolveCanonicalFolder(s.decks, patch.folder, x => x.id === d.id);
        if (canonicalFolder) d.folder = canonicalFolder;
        else delete d.folder;
      }
      for (const source of Object.values(s.fileSources ?? {})) if (source.deckId === d.id) { source.deckName = d.name; source.newLimit = d.newLimit; }
    }); return view();
  });
  register('rename-folder', ({ from, to }) => {
    const normalizedFrom = normalizeFolder(from);
    if (!normalizedFrom) fail('Folder name must not be blank.');
    const normalizedTo = normalizeFolder(to);
    if (!normalizedTo) fail('Folder name must not be blank.');
    const fromKey = folderKey(normalizedFrom);
    const toKey = folderKey(normalizedTo);
    change(s => {
      const matching = s.decks.filter(d => folderKey(d.folder) === fromKey);
      if (!matching.length) fail('Folder not found.');
      const targetName = fromKey === toKey
        ? normalizedTo
        : resolveCanonicalFolder(s.decks, normalizedTo, d => folderKey(d.folder) === fromKey);
      for (const d of matching) d.folder = targetName;
    });
    return view();
  });
  register('ungroup-folder', ({ folder }) => {
    const normalized = normalizeFolder(folder);
    if (!normalized) fail('Folder name must not be blank.');
    const key = folderKey(normalized);
    change(s => {
      const matching = s.decks.filter(d => folderKey(d.folder) === key);
      if (!matching.length) fail('Folder not found.');
      for (const d of matching) delete d.folder;
    });
    return view();
  });
  // Bulk move: one atomic mutation for many decks. `folder: null` ungroups. Folders stay derived from `deck.folder`.
  register('move-decks', input => {
    if (!input || typeof input !== 'object') fail('Move input must be an object.');
    const { deckIds, folder } = input;
    if (Object.hasOwn(input, 'requestId') && input.requestId !== undefined && typeof input.requestId !== 'string') fail('Request ID must be text.');
    if (!Array.isArray(deckIds) || !deckIds.length) fail('Choose at least one deck.');
    if (deckIds.some(id => typeof id !== 'string' || !id)) fail('Deck IDs must be non-empty text.');
    let cleanFolder;
    if (folder !== null && folder !== undefined) {
      cleanFolder = normalizeFolder(folder);
      if (!cleanFolder) fail('Folder name must not be blank.');
    }
    const ids = [...new Set(deckIds)];
    const plan = s => {
      const decks = ids.map(id => deck(s, id));
      const target = cleanFolder ? resolveCanonicalFolder(s.decks, cleanFolder) : undefined;
      return { decks, target, changed: decks.some(d => d.folder !== target) };
    };
    if (!plan(store.get()).changed) return view();
    change(s => {
      const { decks, target } = plan(s);
      for (const d of decks) { if (target) d.folder = target; else delete d.folder; }
    });
    return view();
  });
  function deleteContent(input) {
    const requestId = requiredText(input.requestId, 'Request ID');
    const ids = key => {
      const values = input[key] === undefined ? [] : input[key];
      if (!Array.isArray(values) || values.some(id => typeof id !== 'string' || !id.trim())) fail(`Invalid ${key} deletion selection.`);
      return [...new Set(values)].sort();
    };
    const scope = { deckIds: ids('deckIds'), propositionIds: ids('propositionIds'), cueIds: ids('cueIds'), deleteEmptyDecks: input.deleteEmptyDecks, revision: input.revision };
    if (typeof scope.deleteEmptyDecks !== 'boolean' || !Number.isSafeInteger(scope.revision)) fail('Invalid deletion options.');
    if (!scope.deckIds.length && !scope.propositionIds.length && !scope.cueIds.length) fail('Select content to delete.');
    const hash = fingerprint(scope), prior = store.get().deletionReceipts?.find(r => r.requestId === requestId);
    if (prior) {
      if (prior.hash !== hash) fail('This request ID was already used for different work.');
      finishSourceCleanup(); return view();
    }
    change(s => {
      if (activeBatch(s)) fail('Wait for generation to finish or cancel it before deleting content.');
      if (s.revision !== scope.revision) fail('The library changed. Reload and confirm the deletion again.');
      const whole = new Set(scope.propositionIds), cueIds = new Set(scope.cueIds), affectedDecks = new Set(scope.deckIds);
      for (const id of scope.deckIds) for (const pid of deck(s, id).propositionIds) whole.add(pid);
      for (const id of whole) prop(s, id);
      const owners = new Map(Object.values(s.propositions).flatMap(p => p.cues.map(c => [c.id, p.id])));
      for (const id of cueIds) if (!owners.has(id)) fail('Selected card no longer exists.');
      const affected = new Set([...whole, ...[...cueIds].map(id => owners.get(id))]);
      for (const id of affected) {
        const p = prop(s, id);
        for (const deckId of memberships(s, id)) affectedDecks.add(deckId);
        p.cues = whole.has(id) ? [] : p.cues.filter(c => !cueIds.has(c.id));
        if (!p.cues.length) {
          delete s.propositions[id];
          for (const d of s.decks) d.propositionIds = d.propositionIds.filter(pid => pid !== id);
        } else {
          if (!p.cues.some(c => c.id === p.learningCueId)) p.learningCueId = null;
          p.version++;
        }
      }
      if (scope.deleteEmptyDecks) s.decks = s.decks.filter(d => !affectedDecks.has(d.id) || d.propositionIds.length);
      for (const source of Object.values(s.fileSources ?? {})) if (!s.decks.some(d => d.id === source.deckId)) {
        // Only decks removed by this action own the sources being cleaned up.
        if (!affectedDecks.has(source.deckId) || !scope.deleteEmptyDecks) continue;
        delete s.fileSources[source.id];
        s.pendingSourceRemovals ??= [];
        if (!s.pendingSourceRemovals.includes(source.id)) s.pendingSourceRemovals.push(source.id);
      }
      s.deletionReceipts ??= []; s.deletionReceipts.push({ requestId, hash });
    });
    finishSourceCleanup(); return view();
  }
  register('delete-content', deleteContent);
  register('delete-deck', ({ id, replacementDeckId }) => {
    if (replacementDeckId !== undefined) fail('Replacement decks are no longer used. Reload Flashcards.');
    return deleteContent({ deckIds: [id], deleteEmptyDecks: true, revision: store.get().revision, requestId: randomUUID() });
  });
  register('set-memberships', ({ propositionId, deckIds }) => {
    change(s => {
      if (!Array.isArray(deckIds) || !deckIds.length || deckIds.some(id => typeof id !== 'string')) fail('Keep at least one deck membership.');
      const selected = new Set(deckIds); for (const id of selected) deck(s, id);
      const p = prop(s, propositionId);
      for (const d of s.decks) { d.propositionIds = d.propositionIds.filter(id => id !== p.id || selected.has(d.id)); if (selected.has(d.id) && !d.propositionIds.includes(p.id)) d.propositionIds.push(p.id); }
      p.version++;
    }); return view();
  });
  register('save-cue', ({ propositionId, cueId, question, answer, version }) => {
    requiredText(question, 'Question'); requiredText(answer, 'Answer');
    change(s => { const p = prop(s, propositionId); if (p.version !== version) fail('This card changed elsewhere. Reload before saving.'); const c = p.cues.find(c => c.id === cueId && !c.deleted) ?? fail('Card not found.'); c.question = question; c.answer = answer; p.version++; }); return view();
  });
  register('delete-cue', ({ propositionId, cueId, version }) => {
    const p = prop(store.get(), propositionId);
    if (p.version !== version) fail('This card changed elsewhere. Reload before deleting.');
    if (!p.cues.some(c => c.id === cueId)) fail('Card not found.');
    return deleteContent({ cueIds: [cueId], deleteEmptyDecks: true, revision: store.get().revision, requestId: randomUUID() });
  });
  register('reorder', ({ kind, id, deckId, propositionId, direction }) => {
    if (![-1, 1].includes(direction)) fail('Invalid order direction.');
    if (kind === 'folder') {
      const normalizedId = normalizeFolder(id);
      if (!normalizedId) fail('Folder not found.');
      const targetKey = folderKey(normalizedId);
      change(s => {
        const folderOrder = [];
        const seenFolders = new Set();
        for (const d of s.decks) {
          const k = folderKey(d.folder);
          if (k && !seenFolders.has(k)) { seenFolders.add(k); folderOrder.push(k); }
        }
        const index = folderOrder.indexOf(targetKey);
        if (index < 0) fail('Folder not found.');
        const other = index + direction;
        if (other >= 0 && other < folderOrder.length) {
          [folderOrder[index], folderOrder[other]] = [folderOrder[other], folderOrder[index]];
          const byFolder = new Map(folderOrder.map(k => [k, []]));
          const unfoldered = [];
          for (const d of s.decks) {
            const k = folderKey(d.folder);
            if (k) byFolder.get(k).push(d);
            else unfoldered.push(d);
          }
          s.decks = [...folderOrder.flatMap(k => byFolder.get(k)), ...unfoldered];
        }
      });
      return view();
    }
    const live = kind === 'proposition' ? liveIds(store.get()) : null;
    change(s => {
      if (kind === 'deck') {
        const targetDeck = s.decks.find(d => d.id === id);
        if (!targetDeck) fail('Item not found.');
        const targetKey = folderKey(targetDeck.folder);
        const positions = s.decks.flatMap((d, i) => folderKey(d.folder) === targetKey ? [i] : []);
        const index = positions.findIndex(i => s.decks[i].id === id);
        const other = index + direction;
        if (other >= 0 && other < positions.length) { const a = positions[index], b = positions[other]; [s.decks[a], s.decks[b]] = [s.decks[b], s.decks[a]]; }
        return;
      }
      const list = kind === 'proposition' ? deck(s, deckId).propositionIds : kind === 'cue' ? prop(s, propositionId).cues : fail('Invalid order kind.');
      const positions = list.flatMap((x, i) => (kind === 'cue' ? !x.deleted : live.has(x)) ? [i] : []);
      const index = positions.findIndex(i => (typeof list[i] === 'string' ? list[i] : list[i].id) === id);
      if (index < 0) fail('Item not found.');
      const other = index + direction;
      if (other >= 0 && other < positions.length) { const a = positions[index], b = positions[other]; [list[a], list[b]] = [list[b], list[a]]; }
    }); return view();
  });
  register('preflight', async ({ propositionIds }) => {
    if (!Array.isArray(propositionIds) || propositionIds.some(id => typeof id !== 'string')) fail('Select proposition IDs.');
    if (activeBatch(store.get())) fail('A generation batch is already active.');
    const resolved = await resolveModel(store.get().settings);
    const state = store.get(), chunks = pack(graphNow(), propositionIds, state);
    const plans = chunks.map(input => ({ input, prompt: promptFor(input), tokens: estimate(input) }));
    const id = randomUUID();
    preflights.set(id, { kind: 'graph', revision: state.revision, settingsHash: fingerprint(state.settings), model: resolved.spec, plans, createdAt: Date.now() });
    for (const [key, value] of preflights) if (Date.now() - value.createdAt > 600000) preflights.delete(key);
    return { id, chunkCount: plans.length, propositionCount: new Set(propositionIds).size, estimatedTokens: plans.reduce((n, p) => n + p.tokens, 0), modelLabel: resolved.entry.name };
  });
  function rememberFilePlan(file, resolved, state, source, ranges, retryOf) {
    const plans = fileGeneration.prepareFileChunks({ name: file.name, markdown: file.markdown, chunkBudget: state.settings.chunkBudget, ...(ranges ? { ranges } : {}) });
    const id = randomUUID(), sourceId = source?.id ?? randomUUID(), deckId = source?.deckId ?? randomUUID();
    preflights.set(id, { kind: 'file', file, sourceId, deckId, retryOf, revision: state.revision, settingsHash: fingerprint(state.settings), model: resolved.spec, plans, createdAt: Date.now() });
    for (const [key, value] of preflights) if (Date.now() - value.createdAt > 600000) preflights.delete(key);
    return { id, kind: 'file', name: file.name, chunkCount: plans.length, estimatedTokens: plans.reduce((n, p) => n + p.tokens, 0), modelLabel: resolved.entry.name };
  }
  register('preflight-file', async input => {
    const file = fileGeneration.validateFileInput(input), state = store.get();
    const previous = Object.values(state.fileSources ?? {}).find(source => source.fingerprint === file.fingerprint);
    if (previous) return { existingSourceId: previous.id, ...(state.decks.some(d => d.id === previous.deckId) ? { deckId: previous.deckId } : {}), name: previous.name };
    if (activeBatch(state)) fail('A generation batch is already active.');
    const resolved = await resolveModel(state.settings);
    const latest = store.get(), concurrent = Object.values(latest.fileSources ?? {}).find(source => source.fingerprint === file.fingerprint);
    if (concurrent) return { existingSourceId: concurrent.id, ...(latest.decks.some(d => d.id === concurrent.deckId) ? { deckId: concurrent.deckId } : {}), name: concurrent.name };
    if (activeBatch(latest)) fail('A generation batch is already active.');
    return rememberFilePlan(file, resolved, latest);
  });
  function rememberMultiFilePlan(items, resolved, state, { existingFiles = [], skippedDuplicates = [], retryOf } = {}) {
    const entries = [], allPlans = [];
    for (const item of items) {
      const file = item.file;
      const sourceId = item.source?.id ?? randomUUID();
      const deckId = item.source?.deckId ?? randomUUID();
      const filePlans = fileGeneration.prepareFileChunks({
        name: file.name,
        markdown: file.markdown,
        chunkBudget: state.settings.chunkBudget,
        ...(item.ranges ? { ranges: item.ranges } : {}),
      });
      for (const p of filePlans) {
        allPlans.push({ ...p, sourceId, deckId, fileName: file.name });
      }
      const fileTokens = filePlans.reduce((n, p) => n + p.tokens, 0);
      entries.push({ file, sourceId, deckId, chunkCount: filePlans.length, estimatedTokens: fileTokens });
    }
    const id = randomUUID();
    const chunkCount = allPlans.length;
    const estimatedTokens = allPlans.reduce((n, p) => n + p.tokens, 0);
    preflights.set(id, { kind: 'files', entries, retryOf, revision: state.revision, settingsHash: fingerprint(state.settings), model: resolved.spec, plans: allPlans, createdAt: Date.now() });
    for (const [key, value] of preflights) if (Date.now() - value.createdAt > 600000) preflights.delete(key);
    return {
      id,
      kind: 'files',
      files: entries.map(e => ({ name: e.file.name, chunkCount: e.chunkCount, estimatedTokens: e.estimatedTokens })),
      existingFiles,
      skippedDuplicates,
      chunkCount,
      estimatedTokens,
      modelLabel: resolved.entry.name,
    };
  }
  function partitionBatchFiles(validated, state) {
    const existingByFingerprint = new Map(Object.values(state.fileSources ?? {}).map(source => [source.fingerprint, source]));
    const seen = new Set();
    const ready = [], existingFiles = [], skippedDuplicates = [];
    for (const file of validated) {
      if (seen.has(file.fingerprint)) {
        skippedDuplicates.push({ name: file.name, reason: 'duplicate-in-batch' });
        continue;
      }
      seen.add(file.fingerprint);
      const previous = existingByFingerprint.get(file.fingerprint);
      if (previous) {
        existingFiles.push({
          name: file.name,
          existingSourceId: previous.id,
          ...(state.decks.some(d => d.id === previous.deckId) ? { deckId: previous.deckId } : {}),
        });
        continue;
      }
      ready.push(file);
    }
    return { ready, existingFiles, skippedDuplicates };
  }
  register('preflight-files', async input => {
    if (!Array.isArray(input.files) || !input.files.length) fail('Select at least one file.');
    if (input.files.length > MAX_BATCH_FILES) fail(`Choose at most ${MAX_BATCH_FILES} files at a time.`);
    let totalBytes = 0;
    const validated = input.files.map(raw => {
      const file = fileGeneration.validateFileInput(raw);
      totalBytes += Buffer.byteLength(file.markdown, 'utf8');
      return file;
    });
    if (totalBytes > MAX_BATCH_MARKDOWN_BYTES) fail('Combined source Markdown exceeds the 10 MiB UTF-8 limit.');
    const state = store.get();
    if (activeBatch(state)) fail('A generation batch is already active.');
    const initial = partitionBatchFiles(validated, state);
    if (!initial.ready.length) {
      return { id: null, kind: 'files', files: [], existingFiles: initial.existingFiles, skippedDuplicates: initial.skippedDuplicates, chunkCount: 0, estimatedTokens: 0 };
    }
    const resolved = await resolveModel(state.settings);
    const latest = store.get();
    if (activeBatch(latest)) fail('A generation batch is already active.');
    const current = partitionBatchFiles(validated, latest);
    if (!current.ready.length) {
      return { id: null, kind: 'files', files: [], existingFiles: current.existingFiles, skippedDuplicates: current.skippedDuplicates, chunkCount: 0, estimatedTokens: 0 };
    }
    return rememberMultiFilePlan(
      current.ready.map(file => ({ file })),
      resolved,
      latest,
      { existingFiles: current.existingFiles, skippedDuplicates: current.skippedDuplicates },
    );
  });
  register('open-file-deck', ({ sourceId }) => {
    const source = fileSource(store.get(), sourceId);
    deck(store.get(), source.deckId);
    return { state: view(), deckId: source.deckId };
  });
  register('preflight-file-retry', async ({ batchId }) => {
    const state = store.get(), batch = state.batches.find(b => b.id === batchId);
    if (!batch || !isFileBatch(batch)) fail('File generation batch not found.');
    if (activeBatch(state)) fail('A generation batch is already active.');
    const failedBySource = new Map();
    for (const c of batch.chunks) {
      if (!['failed', 'cancelled', 'interrupted'].includes(c.status)) continue;
      const sid = batch.kind === 'files' ? c.sourceId : batch.sourceId;
      if (!sid) continue;
      let list = failedBySource.get(sid);
      if (!list) { list = []; failedBySource.set(sid, list); }
      list.push({ start: c.start, end: c.end });
    }
    const surviving = [];
    let hadRemainingRanges = false;
    for (const [sid, rawRanges] of failedBySource) {
      let ranges = rawRanges;
      // Old batch IDs cannot replay portions already accepted by a later retry.
      for (const b of state.batches) {
        if (!isFileBatch(b)) continue;
        for (const c of b.chunks) {
          if (c.status !== 'applied') continue;
          const cSid = b.kind === 'files' ? c.sourceId : b.sourceId;
          if (cSid !== sid) continue;
          ranges = ranges.flatMap(r => c.end <= r.start || c.start >= r.end ? [r] : [r.start < c.start ? { start: r.start, end: c.start } : null, c.end < r.end ? { start: c.end, end: r.end } : null].filter(Boolean));
        }
      }
      if (!ranges.length) continue;
      hadRemainingRanges = true;
      if (!Object.hasOwn(state.fileSources ?? {}, sid)) continue;
      const source = state.fileSources[sid];
      if (!state.decks.some(d => d.id === source.deckId)) continue;
      const file = fileGeneration.validateFileInput({ name: source.name, markdown: store.readSource(source.id) });
      if (file.fingerprint !== source.fingerprint) fail('The saved file source changed. Retry was not started.');
      surviving.push({ source, file, ranges });
    }
    if (!hadRemainingRanges) fail('No failed file chunks remain to retry.');
    if (!surviving.length) fail('File source not found.');
    const resolved = await resolveModel(state.settings);
    const latest = store.get();
    if (activeBatch(latest)) fail('A generation batch is already active.');
    if (batch.kind === 'file') {
      const only = surviving[0];
      return rememberFilePlan(only.file, resolved, latest, only.source, only.ranges, batch.id);
    }
    return rememberMultiFilePlan(surviving, resolved, latest, { retryOf: batch.id });
  });
  register('start-generation', async input => {
    const { preflightId, requestId } = input;
    requiredText(requestId, 'Request ID');
    const requestedFolder = Object.hasOwn(input, 'folder') ? normalizeFolder(input.folder) : undefined;
    const previous = store.get().batches.find(b => b.requestId === requestId);
    if (previous) {
      if (previous.preflightId !== preflightId || (previous.requestedFolder ?? null) !== (requestedFolder ?? null)) {
        fail('This request ID was already used for different work.');
      }
      return view();
    }
    const plan = preflights.get(preflightId) ?? fail('The generation plan expired. Run preflight again.');
    if (requestedFolder && (plan.kind === 'graph' || plan.retryOf)) {
      fail('Folder can only be set when generating new file decks.');
    }
    const resolved = await resolveModel(store.get().settings);
    const accepted = store.get().batches.find(b => b.requestId === requestId);
    if (accepted) {
      if (accepted.preflightId !== preflightId || (accepted.requestedFolder ?? null) !== (requestedFolder ?? null)) {
        fail('This request ID was already used for different work.');
      }
      return view();
    }
    if (plan.revision !== store.get().revision || plan.settingsHash !== fingerprint(store.get().settings) || fingerprint(plan.model) !== fingerprint(resolved.spec)) fail('The library or model changed. Run preflight again.');
    if (plan.kind === 'file') {
      const checked = fileGeneration.validateFileInput(plan.file);
      if (checked.fingerprint !== plan.file.fingerprint) fail('The file changed. Run preflight again.');
      if (plan.retryOf) fileSource(store.get(), plan.sourceId);
    } else if (plan.kind === 'files') {
      const currentState = store.get();
      for (const entry of plan.entries) {
        const checked = fileGeneration.validateFileInput(entry.file);
        if (checked.fingerprint !== entry.file.fingerprint) fail('The file changed. Run preflight again.');
        if (plan.retryOf) fileSource(currentState, entry.sourceId);
      }
    } else {
      const live = new Set(graphNow().propositions.map(n => n.id));
      if (plan.plans.some(p => p.input.targets.some(id => !live.has(id)))) fail('Selected knowledge changed. Run preflight again.');
    }
    const batchId = randomUUID();
    const existingSources = store.get().fileSources ?? {};
    const writtenIds = [];
    try {
      if (plan.kind === 'file') {
        if (!Object.hasOwn(existingSources, plan.sourceId)) {
          store.writeSource(plan.sourceId, plan.file.markdown);
          writtenIds.push(plan.sourceId);
        }
      } else if (plan.kind === 'files') {
        for (const entry of plan.entries) {
          if (!Object.hasOwn(existingSources, entry.sourceId)) {
            store.writeSource(entry.sourceId, entry.file.markdown);
            writtenIds.push(entry.sourceId);
          }
        }
      }
      change(s => {
        if (activeBatch(s)) fail('A generation batch is already active.');
        if (plan.kind === 'file') {
          s.fileSources ??= {};
          const isNew = !Object.hasOwn(s.fileSources, plan.sourceId);
          s.fileSources[plan.sourceId] ??= { id: plan.sourceId, name: plan.file.name, fingerprint: plan.file.fingerprint, deckId: plan.deckId, deckName: plan.file.name, newLimit: 20 };
          const source = fileSource(s, plan.sourceId);
          if (isNew) {
            const deckFolder = requestedFolder ? resolveCanonicalFolder(s.decks, requestedFolder) : undefined;
            s.decks.push({
              id: source.deckId,
              name: source.deckName,
              ...(deckFolder ? { folder: deckFolder } : {}),
              newLimit: source.newLimit,
              propositionIds: [],
            });
          } else deck(s, source.deckId);
        } else if (plan.kind === 'files') {
          s.fileSources ??= {};
          const batchFolder = requestedFolder ? resolveCanonicalFolder(s.decks, requestedFolder) : undefined;
          for (const entry of plan.entries) {
            const isNew = !Object.hasOwn(s.fileSources, entry.sourceId);
            if (isNew) {
              if (Object.values(s.fileSources).some(existing => existing.fingerprint === entry.file.fingerprint)) {
                fail('A selected file is already in the library. Run preflight again.');
              }
              s.fileSources[entry.sourceId] = {
                id: entry.sourceId,
                name: entry.file.name,
                fingerprint: entry.file.fingerprint,
                deckId: entry.deckId,
                deckName: entry.file.name,
                newLimit: 20,
              };
              s.decks.push({
                id: entry.deckId,
                name: entry.file.name,
                ...(batchFolder ? { folder: batchFolder } : {}),
                newLimit: 20,
                propositionIds: [],
              });
            } else {
              const source = fileSource(s, entry.sourceId);
              deck(s, source.deckId);
            }
          }
        }
        s.batches.push({ id: batchId, kind: plan.kind ?? 'graph', requestId, preflightId, status: 'running', cancelRequested: false, createdAt: Date.now(),
          ...(requestedFolder ? { requestedFolder } : {}),
          ...(plan.kind === 'file' ? { sourceId: plan.sourceId, deckId: plan.deckId, name: plan.file.name } : {}),
          ...(plan.kind === 'files' ? { files: plan.entries.map(e => ({ sourceId: e.sourceId, deckId: e.deckId, name: e.file.name })) } : {}),
          chunks: plan.plans.map(p => ({
            id: randomUUID(),
            requestId: randomUUID(),
            ...(plan.kind === 'file'
              ? { start: p.start, end: p.end }
              : plan.kind === 'files'
                ? { sourceId: p.sourceId, deckId: p.deckId, fileName: p.fileName, start: p.start, end: p.end }
                : { targetIds: p.input.targets }),
            status: 'pending',
            taskId: null,
            added: 0,
          })) });
      }, 'batch-changed');
    } catch (error) {
      const persistedSources = store.get().fileSources ?? {};
      for (const id of writtenIds) {
        if (!Object.hasOwn(persistedSources, id)) {
          try { store.removeSource(id); } catch { /* best-effort rollback */ }
        }
      }
      throw error;
    }
    preflights.delete(preflightId);
    // Dispatch is backend-owned; navigation cannot stop accepted work.
    queueMicrotask(() => dispatchChunks(batchId, plan));
    return view();
  });
  register('cancel-generation', ({ batchId }) => {
    const b = store.get().batches.find(b => b.id === batchId) ?? fail('Batch not found.');
    change(s => { const current = s.batches.find(x => x.id === b.id); current.cancelRequested = true; current.status = 'cancelling'; for (const c of current.chunks) if (c.status === 'pending') c.status = 'cancelled'; finishBatch(s, current); }, 'batch-changed');
    for (const c of b.chunks) { const t = ctx.workers.list().find(t => t.requestId === c.requestId); if (t && !['succeeded', 'failed', 'cancelled', 'interrupted'].includes(t.status)) ctx.workers.cancel(t.id); }
    reconcile(); return view();
  });
  register('resume-results', () => { reconcile(); return view(); });

  register('import-cards', input => {
    const requestId = requiredText(input.requestId, 'Request ID').trim();
    if (Buffer.byteLength(JSON.stringify(input), 'utf8') > directImport.MAX_IMPORT_PAYLOAD_BYTES) {
      fail('Import payload exceeds the 4 MiB UTF-8 limit.');
    }
    const cleanFolder = Object.hasOwn(input, 'folder') ? normalizeFolder(input.folder) : undefined;
    if (!Array.isArray(input.decks) || !input.decks.length) fail('Provide at least one deck to import.');
    if (input.decks.length > directImport.MAX_IMPORT_DECKS) {
      fail(`Import supports at most ${directImport.MAX_IMPORT_DECKS} decks at once.`);
    }

    let totalCards = 0;
    const normalizedDecks = input.decks.map(rawDeck => {
      if (!rawDeck || typeof rawDeck !== 'object' || Array.isArray(rawDeck)) fail('Each deck must be an object.');
      const rawName = requiredText(rawDeck.name, 'Deck name');
      if (!directImport.isWellFormedUnicode(rawName)) fail('Deck name must contain valid Unicode.');
      if (/\p{Cc}/u.test(rawName)) fail('Deck name must not contain control characters.');
      const deckName = rawName.normalize('NFC').trim();
      const deckFolder = Object.hasOwn(rawDeck, 'folder') && rawDeck.folder !== undefined && rawDeck.folder !== null && String(rawDeck.folder).trim() !== ''
        ? normalizeFolder(rawDeck.folder)
        : undefined;
      if (!Array.isArray(rawDeck.cards) || !rawDeck.cards.length) fail(`Deck "${deckName}" must include at least one card.`);
      totalCards += rawDeck.cards.length;
      if (totalCards > directImport.MAX_IMPORT_CARDS) {
        fail(`Import supports at most ${directImport.MAX_IMPORT_CARDS} cards at once.`);
      }
      const cards = rawDeck.cards.map(rawCard => {
        if (!rawCard || typeof rawCard !== 'object' || Array.isArray(rawCard)) fail('Each card must be an object.');
        const rawQ = requiredText(rawCard.question, 'Question');
        const rawA = requiredText(rawCard.answer, 'Answer');
        if (!directImport.isWellFormedUnicode(rawQ) || !directImport.isWellFormedUnicode(rawA)) {
          fail('Card text must contain valid Unicode.');
        }
        if (rawCard.name !== undefined && rawCard.name !== null) {
          if (typeof rawCard.name !== 'string' || !directImport.isWellFormedUnicode(rawCard.name)) {
            fail('Card name must contain valid Unicode.');
          }
        }
        if (rawCard.statement !== undefined && rawCard.statement !== null) {
          if (typeof rawCard.statement !== 'string' || !directImport.isWellFormedUnicode(rawCard.statement)) {
            fail('Card statement must contain valid Unicode.');
          }
        }
        const question = rawQ.replace(/\r\n?/g, '\n').trim();
        const answer = rawA.replace(/\r\n?/g, '\n').trim();
        directImport.validateCardContent(question, answer);
        const name = typeof rawCard.name === 'string' && rawCard.name.trim()
          ? rawCard.name.trim()
          : directImport.deriveCardName(question, answer);
        const statement = typeof rawCard.statement === 'string'
          ? rawCard.statement.replace(/\r\n?/g, '\n').trim()
          : '';
        return { name, statement, question, answer };
      });
      return { name: deckName, ...(deckFolder ? { folder: deckFolder } : {}), cards };
    });

    if (totalCards < 1) fail('Provide at least one card to import.');

    const hash = fingerprint({
      kind: 'import-cards',
      ...(cleanFolder ? { folder: cleanFolder } : {}),
      decks: normalizedDecks,
    });
    const prior = store.get().creationReceipts?.find(r => r.requestId === requestId);
    if (prior) {
      if (prior.hash !== hash) fail('This request ID was already used for different work.');
      return {
        state: view(),
        deckIds: [...prior.deckIds],
        addedCount: prior.addedCount,
        skippedDuplicateCount: prior.skippedDuplicateCount,
      };
    }

    const deckLookupKey = (name, folder) => `${name.trim().normalize('NFC').toLowerCase()}\u0000${folderKey(folder)}`;

    const imported = change(s => {
      const deckIds = [];
      const seenDeckIds = new Set();
      const deckPairs = new Map();
      let addedCount = 0;
      let skippedDuplicateCount = 0;

      for (const spec of normalizedDecks) {
        const requestedFolder = spec.folder ?? cleanFolder;
        const canonicalFolder = requestedFolder ? resolveCanonicalFolder(s.decks, requestedFolder) : undefined;
        const key = deckLookupKey(spec.name, canonicalFolder);
        let targetDeck = s.decks.find(d => deckLookupKey(d.name, d.folder) === key) ?? null;
        if (!targetDeck) {
          targetDeck = {
            id: randomUUID(),
            name: spec.name,
            ...(canonicalFolder ? { folder: canonicalFolder } : {}),
            newLimit: 20,
            propositionIds: [],
          };
          s.decks.push(targetDeck);
        }
        if (!seenDeckIds.has(targetDeck.id)) {
          seenDeckIds.add(targetDeck.id);
          deckIds.push(targetDeck.id);
        }

        let pairs = deckPairs.get(targetDeck.id);
        if (!pairs) {
          pairs = new Set();
          for (const pid of targetDeck.propositionIds) {
            const p = s.propositions[pid];
            if (!p) continue;
            for (const c of p.cues) {
              if (c.deleted) continue;
              pairs.add(`${directImport.normalizeCardKey(c.question)}\u0000${directImport.normalizeCardKey(c.answer)}`);
            }
          }
          deckPairs.set(targetDeck.id, pairs);
        }

        for (const card of spec.cards) {
          const pairKey = `${directImport.normalizeCardKey(card.question)}\u0000${directImport.normalizeCardKey(card.answer)}`;
          if (pairs.has(pairKey)) {
            skippedDuplicateCount++;
            continue;
          }
          pairs.add(pairKey);
          const cue = { id: randomUUID(), question: card.question, answer: card.answer, latestRating: null };
          const p = {
            id: `manual:${randomUUID()}`,
            origin: 'manual',
            name: card.name,
            statement: card.statement,
            cues: [cue],
            schedule: scheduler.createSchedule(),
            firstReviewedAt: null,
            learningCueId: null,
            version: 0,
          };
          s.propositions[p.id] = p;
          targetDeck.propositionIds.push(p.id);
          addedCount++;
        }
      }

      s.creationReceipts ??= [];
      s.creationReceipts.push({
        requestId,
        hash,
        kind: 'import-cards',
        deckIds,
        addedCount,
        skippedDuplicateCount,
      });

      return { deckIds, addedCount, skippedDuplicateCount };
    });

    return { state: view(), ...imported };
  });

  function scopeIds(s, scope) {
    if (scope.deckIds !== undefined && (!Array.isArray(scope.deckIds) || scope.deckIds.some(id => !s.decks.some(d => d.id === id)))) fail('Selected deck no longer exists.');
    if (scope.propositionIds !== undefined && !Array.isArray(scope.propositionIds)) fail('Invalid review selection.');
    if (scope.cueIds !== undefined && (!Array.isArray(scope.cueIds) || scope.cueIds.some(id => typeof id !== 'string'))) fail('Invalid cue selection: use an array of cue IDs.');
    const ds = scope.deckIds ? s.decks.filter(d => scope.deckIds.includes(d.id)) : s.decks;
    let ids = [...new Set(ds.flatMap(d => d.propositionIds))];
    if (scope.propositionIds) ids = ids.filter(id => scope.propositionIds.includes(id));
    return { decks: ds, ids };
  }
  function reviewCues(p, scope) {
    const active = p.cues.filter(c => !c.deleted);
    if (scope.cueIds === undefined) return active;
    const pinned = [1, 3].includes(p.schedule.state) && active.find(c => c.id === p.learningCueId);
    // Do not switch away from an active learning cue just because it is unselected.
    if (pinned && !scope.cueIds.includes(pinned.id)) return [];
    return active.filter(c => scope.cueIds.includes(c.id));
  }
  function validTicket(id, mustReveal = false, now = Date.now()) {
    const t = tickets.get(id) ?? fail('This review expired. Load the next card.');
    const s = store.get(), p = prop(s, t.propositionId);
    if (p.version !== t.version || reviewConfiguration(s.settings) !== t.settingsHash || scheduler.studyDay(now, s.settings.dayStart) !== t.day) fail('This review changed elsewhere. Load the next card.');
    if (!isLocal(p) && !graphNow().propositions.some(n => n.id === p.id)) fail('The proposition is no longer in the graph.');
    const { ids } = scopeIds(s, t.scope);
    if (!ids.includes(p.id)) fail('The review selection changed. Load the next card.');
    const c = reviewCues(p, t.scope).find(c => c.id === t.cueId) ?? fail('This card is no longer available in the review selection.');
    if (mustReveal && !t.revealed) fail('Reveal the answer before rating.');
    if (p.schedule.state === 0) { const d = deck(s, t.admittingDeckId); if (counts(s, now)[d.id] >= d.newLimit) fail('The new-proposition limit has been reached for this deck.'); }
    else if (!scheduler.isDue(p.schedule, now, s.settings.dayStart)) fail('This proposition is not due.');
    return { t, p, c, s };
  }
  register('next-review', scope => {
    const s = store.get(), live = liveIds(s), now = Date.now();
    const selection = scopeIds(s, scope), used = counts(s, now);
    const candidates = selection.ids.map(id => s.propositions[id]).filter(p => p && live.has(p.id) && reviewCues(p, scope).length);
    const ready = candidates.filter(p => p.schedule.state !== 0 && scheduler.isDue(p.schedule, now, s.settings.dayStart));
    ready.sort((a, b) => ((a.schedule.state === 1 || a.schedule.state === 3) ? 0 : 1) - ((b.schedule.state === 1 || b.schedule.state === 3) ? 0 : 1) || a.schedule.due - b.schedule.due);
    let p = ready[0], admittingDeckId = null;
    if (!p) {
      for (const d of selection.decks) {
        if (used[d.id] >= d.newLimit) continue;
        p = candidates.find(p => p.schedule.state === 0 && d.propositionIds.includes(p.id));
        if (p) { admittingDeckId = d.id; break; }
      }
    }
    if (!p) {
      const future = candidates.filter(p => [1, 3].includes(p.schedule.state) && p.schedule.due > now).map(p => p.schedule.due);
      return { ticket: null, ...(future.length ? { nextDue: Math.min(...future) } : {}), remaining: 0 };
    }
    // Count introductions in the same deterministic admission order without
    // consuming allowances, changing schedules, or making additional cue choices.
    let remaining = ready.length;
    const simulated = { ...used }, introduced = new Set();
    for (const d of selection.decks) for (const candidate of candidates) {
      if (simulated[d.id] >= d.newLimit) break;
      if (candidate.schedule.state !== 0 || introduced.has(candidate.id) || !d.propositionIds.includes(candidate.id)) continue;
      introduced.add(candidate.id); remaining++;
      for (const id of memberships(s, candidate.id)) simulated[id]++;
    }
    const active = reviewCues(p, scope);
    const chosen = ([1, 3].includes(p.schedule.state) && active.find(c => c.id === p.learningCueId)) || scheduler.chooseCue(active);
    const id = randomUUID();
    tickets.set(id, { id, propositionId: p.id, cueId: chosen.id, version: p.version, settingsHash: reviewConfiguration(s.settings), day: scheduler.studyDay(now, s.settings.dayStart), scope: structuredClone(scope), admittingDeckId, revealed: false });
    return { ticket: { id, propositionId: p.id, cueId: chosen.id, question: chosen.question, propositionName: p.name }, remaining };
  });
  register('reveal-review', ({ ticketId }) => {
    const now = Date.now();
    const { t, p, c, s } = validTicket(ticketId, false, now); t.revealed = true;
    const previews = scheduler.preview(p.schedule, now, s.settings);
    return { answer: c.answer, intervals: Object.fromEntries([1, 2, 3, 4].map(r => [r, previews[r].state === 2 ? previews[r].scheduled_days * 86400000 : previews[r].due - now])) };
  });
  register('rate-review', ({ ticketId, rating, requestId }) => {
    requiredText(requestId, 'Request ID');
    const previous = store.get().reviews.find(r => r.requestId === requestId);
    if (previous) { if (previous.ticketId !== ticketId || previous.rating !== rating) fail('This request ID was already used for different work.'); return { ok: true }; }
    if (![1, 2, 3, 4].includes(rating)) fail('Invalid rating.');
    const now = Date.now(), { t } = validTicket(ticketId, true, now);
    change(s => {
      const p = prop(s, t.propositionId), c = p.cues.find(c => c.id === t.cueId);
      const before = p.schedule, introduced = p.firstReviewedAt == null;
      p.schedule = scheduler.rate(before, rating, now, s.settings);
      p.learningCueId = [1, 3].includes(p.schedule.state) ? c.id : null;
      p.firstReviewedAt ??= now; c.latestRating = rating; c.lastReviewedAt = now; p.version++;
      s.reviews.push({ id: randomUUID(), requestId, ticketId, propositionId: p.id, cueId: c.id, rating, at: now, before, after: p.schedule, introduced, deckIds: introduced ? memberships(s, p.id) : [], settings: structuredClone(s.settings) });
    });
    tickets.delete(ticketId); return { ok: true };
  });
  const cleanup = () => { disposed = true; jobs.clear(); for (const stop of observers.values()) stop(); observers.clear(); preflights.clear(); tickets.clear(); };
  ctx.cleanup(cleanup);
}
module.exports = { activate, pack, validateResult, estimate, instructions, resultSchema, validateSettings, MAX_BATCH_FILES, MAX_BATCH_MARKDOWN_BYTES };
