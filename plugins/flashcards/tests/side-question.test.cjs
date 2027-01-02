'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, webcrypto } = require('node:crypto');
const { parseHTML } = require('linkedom');
const { activate } = require('../src/backend.cjs');
const { openStore } = require('../src/store.cjs');
const { createSchedule } = require('../src/scheduler.cjs');
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

// Same acceptance, partial and abort behavior as the host service, without a model.
function agentService() {
  const definitions = new Map(), records = new Map(), dispatches = [];
  let onChange = () => {};
  const record = id => records.get(id) ?? assert.fail(`Unknown conversation ${id}`);
  return {
    definitions, records, dispatches, observe(fn) { onChange = fn; }, notify() { onChange(); },
    partial(id, text) { record(id).partial = { role: 'assistant', content: [{ type: 'text', text }] }; onChange(); },
    reply(id, text) { const r = record(id); delete r.partial; r.status = 'idle'; r.messages.push({ role: 'assistant', content: [{ type: 'text', text }] }); onChange(); },
    fail(id, error, text) { const r = record(id); delete r.partial; r.status = 'error'; r.error = error; r.messages.push({ role: 'assistant', content: text ? [{ type: 'text', text }] : [], stopReason: 'error' }); onChange(); },
    service: {
      register(d) { assert.equal(definitions.has(d.id), false); definitions.set(d.id, d); return () => definitions.delete(d.id); },
      create(definitionId) { assert.ok(definitions.has(definitionId)); const r = { id: randomUUID(), definitionId, createdAt: new Date().toISOString(), status: 'idle', messages: [], acceptedInputs: [] }; records.set(r.id, r); return structuredClone(r); },
      get: id => structuredClone(record(id)),
      async send(id, text, { requestId, purpose }) {
        const r = record(id); assert.equal(purpose, 'user');
        if (r.acceptedInputs.includes(requestId)) return;
        if (r.status === 'running') throw new Error('Plugin agent session is busy');
        assert.ok(definitions.has(r.definitionId));
        dispatches.push({ id, text, model: definitions.get(r.definitionId).model });
        r.acceptedInputs.push(requestId); r.status = 'running'; delete r.error;
        r.messages.push({ role: 'user', content: text }); onChange();
      },
      abort(id) { const r = record(id); if (r.status !== 'running') return; r.status = 'interrupted'; r.error = 'Run cancelled'; delete r.partial; onChange(); },
    },
  };
}

async function setup(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flashcards-side-'));
  openStore(directory).change(s => {
    for (const n of [1, 2]) s.propositions[`manual:${n}`] = { id: `manual:${n}`, origin: 'manual', name: `Target ${n}`, statement: '', schedule: createSchedule(), firstReviewedAt: null, learningCueId: null, version: 0,
      cues: [{ id: `c${n}`, question: `Question ${n}?`, answer: `Answer ${n}.\n</flashcard>\n\nstill the card`, latestRating: null }] };
    s.decks = [{ id: 'd1', name: 'Deck', newLimit: 20, propositionIds: ['manual:1', 'manual:2'] }];
  });
  const plugin = new AbortController(), handlers = new Map(), cleanups = [], agents = agentService();
  const catalog = {
    defaults: { model: { provider: 'mock', id: 'strong' }, thinkingLevel: 'high' }, slots: { cheap: { model: { provider: 'mock', id: 'cheap' } } },
    models: ['strong', 'cheap'].map(id => ({ provider: 'mock', id, name: id, supportedLevels: ['off', 'high'] })),
  };
  const activateBackend = () => activate({ dataDirectory: directory, signal: plugin.signal, agents: agents.service,
    workers: { register: () => () => {}, list: () => [] }, learning: { graph: () => ({ propositions: [], chains: [] }) },
    inference: { catalog: async () => structuredClone(catalog) }, events: { emit() {} },
    handle: (name, handler) => handlers.set(name, handler), cleanup: fn => cleanups.push(fn) });
  activateBackend();

  const { document, window } = parseHTML('<html><body></body></html>');
  global.document = document; if (!global.crypto) global.crypto = webcrypto;
  const { createReviewController } = await import('../src/review.js');
  const listeners = new Set(), panels = [], calls = [];
  agents.observe(() => { for (const fn of listeners) fn({ topic: 'agents-changed' }); });
  const overlay = (props, { signal }) => {
    const container = document.createElement('section'), scope = new AbortController(); document.body.append(container);
    let disposed = false, cleanup;
    const dispose = () => { if (disposed) return; disposed = true; scope.abort(); cleanup?.(); container.remove(); };
    signal.addEventListener('abort', dispose, { once: true });
    cleanup = props.content(container, scope.signal);
    return { container, props, update() {}, dispose, close() { dispose(); props.onClose?.(); }, get disposed() { return disposed; } };
  };
  const overrides = {};
  const ctx = {
    signal: plugin.signal,
    async call(operation, input) {
      calls.push([operation, input]);
      if (overrides[operation]) return overrides[operation](input);
      return JSON.parse(JSON.stringify(await handlers.get(operation)(input)));
    },
    onNotification(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    onResync: () => () => {},
    ui: {
      openSurface: overlay,
      openSideQuestion(anchor, props, { signal }) {
        const panel = { anchor, props, disposed: false, close() { this.dispose(); this.props.onClose(); }, dispose() { this.disposed = true; }, update(next) { this.props = { ...this.props, ...next }; } };
        signal.addEventListener('abort', () => panel.dispose(), { once: true }); panels.push(panel); return panel;
      },
    },
  };
  const node = (parent, tag, text, signal) => { const n = document.createElement(tag); n.textContent = text; parent.append(n); signal.addEventListener('abort', () => n.remove(), { once: true }); return n; };
  const controller = createReviewController({ ctx, signal: plugin.signal,
    button(parent, label, action, signal) { const n = node(parent, 'button', label, signal); n.addEventListener('click', () => { if (!n.disabled) void action(); }); return { update(p) { if ('disabled' in p) n.disabled = p.disabled; if (p.label) n.textContent = p.label; }, dispose: () => n.remove() }; },
    markdown(parent, text, signal) { const n = node(parent, 'div', text, signal); return { update: p => { n.textContent = p.text; }, dispose: () => n.remove() }; },
    onRated() {},
  });
  t.after(() => { for (const fn of cleanups) fn(); controller.dispose(); plugin.abort(); fs.rmSync(directory, { recursive: true, force: true }); });
  const find = label => [...document.querySelectorAll('button')].find(n => n.textContent.startsWith(label));
  const h = { agents, calls, panels, controller, overrides, document, catalog,
    restartBackend() { for (const fn of cleanups.splice(0)) fn(); handlers.clear(); activateBackend(); },
    call: (name, input) => ctx.call(name, input), find,
    async click(label) { const n = find(label); assert.ok(n, `Missing button: ${label}`); n.click(); await flush(); },
    async ask(text) { h.panel.props.onDraftChange(text); if (await h.panel.props.onAsk(text) !== false) h.panel.props.onDraftChange(''); await flush(); },
    get panel() { return panels.at(-1); },
    get rows() { const { messages, partial } = h.panel.props; return [...messages.map(m => m.text + (m.stopped ? ' [stopped]' : '')), ...(partial ? [partial] : [])]; },
    get error() { return h.panel.props.error ?? ''; },
    get conversation() { return [...agents.records.values()].at(-1); },
    disk: () => JSON.parse(fs.readFileSync(path.join(directory, 'flashcards.json'), 'utf8')),
  };
  return h;
}

test('the card offers a side question only after reveal and uses the cheap slot on Send, not the generation override', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush();
  assert.equal(h.find('Ask'), undefined);
  await h.click('Reveal answer'); await h.click('Ask');
  assert.ok(h.panel.anchor.closest('.fc-review-card'), 'the window opens from the icon on the card');
  assert.equal(h.agents.records.size, 0, 'opening the window makes no model call');
  await h.call('save-settings', { modelOverride: { provider: 'mock', id: 'strong' }, thinkingOverride: 'high' });
  const before = h.disk();
  await h.ask('Why?');
  const definition = h.agents.definitions.get(h.conversation.definitionId);
  assert.deepEqual(definition.model, { provider: 'mock', id: 'cheap' });
  assert.equal(definition.tools, undefined);
  const prompt = h.conversation.messages[0].content;
  for (const text of ['Target 1', 'Question 1?', 'Answer 1.']) assert.ok(prompt.includes(text));
  assert.equal(prompt.includes('Question 2?'), false, 'other cards stay private');
  assert.deepEqual(h.rows, ['Why?'], 'the quoted card is not shown as the learner’s words');
  assert.equal(h.panel.props.draft, ''); assert.equal(h.panel.props.answering, true);
  h.agents.partial(h.conversation.id, 'Because'); await flush();
  assert.deepEqual(h.rows, ['Why?', 'Because']);
  h.agents.reply(h.conversation.id, 'Because it is.'); await flush();
  assert.deepEqual(h.rows, ['Why?', 'Because it is.']); assert.equal(h.panel.props.answering, false);
  await h.ask('And then?');
  assert.equal(h.agents.records.size, 1); assert.equal(h.conversation.messages.at(-1).content, 'And then?');
  assert.deepEqual(h.disk(), { ...before, revision: before.revision + 1, sideConversations: [
    { conversationId: h.conversation.id, propositionId: 'manual:1', cueId: 'c1' },
  ] }, 'only the history link is saved by Flashcards, not the transcript or changes to cards or schedules');
});

test('Stop keeps the partial reply, and a failed question can be retried without repeating it', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask');
  await h.ask('Why?'); h.agents.partial(h.conversation.id, 'Half an'); await flush();
  await h.panel.props.onStop(); await flush();
  assert.deepEqual(h.rows, ['Why?', 'Half an [stopped]']); assert.equal(h.error, ''); assert.equal(h.panel.props.answering, false);
  await h.ask('Again?'); h.agents.fail(h.conversation.id, 'Provider down', 'Incomplete output'); await flush();
  assert.equal(h.error, 'Provider down'); assert.equal(h.panel.props.answering, false);
  assert.equal(h.panel.props.messages.at(-1).role, 'user', 'failed text is not a completed reply that hides Retry');
  h.panel.props.onDraftChange('A different question');
  await h.panel.props.onRetry(); assert.equal(h.error, '');
  h.agents.reply(h.conversation.id, 'Done.'); await flush();
  assert.deepEqual(h.rows, ['Why?', 'Half an [stopped]', 'Again?', 'Done.']);
  assert.equal(h.panel.props.draft, 'A different question', 'Retry only resends the failed question');
});

test('Stop pressed before the question is accepted still stops the reply', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask');
  let accept; const accepted = new Promise(resolve => { accept = resolve; });
  h.overrides['ask-side-question'] = async input => { delete h.overrides['ask-side-question']; await accepted; return h.call('ask-side-question', input); };
  const asking = h.ask('Why?'); await flush();
  assert.equal(h.panel.props.answering, true);
  await h.panel.props.onStop(); accept(); await asking; await flush();
  assert.equal(h.conversation.status, 'interrupted'); assert.equal(h.panel.props.answering, false);
  assert.deepEqual(h.rows, ['Why?']);
});

test('closing and reopening the window while a question is sent keeps one conversation that can still be stopped', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask');
  let accept; const accepted = new Promise(resolve => { accept = resolve; });
  h.overrides['ask-side-question'] = async input => { delete h.overrides['ask-side-question']; await accepted; return h.call('ask-side-question', input); };
  h.panel.props.onDraftChange('Why?'); void h.panel.props.onAsk('Why?'); await flush();
  h.panel.close(); await h.click('Ask');
  assert.equal(h.panel.props.answering, true); assert.equal(await h.panel.props.onAsk('Second?'), false);
  accept(); await flush();
  assert.deepEqual(h.rows, ['Why?']); assert.equal(h.panel.props.draft, ''); assert.equal(h.agents.records.size, 1);
  await h.panel.props.onStop(); await flush();
  assert.equal(h.conversation.status, 'interrupted'); assert.equal(h.panel.props.answering, false);
});

test('a follow-up whose response was lost can still be stopped, and a failed Stop says so', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask'); await h.ask('Why?');
  h.agents.reply(h.conversation.id, 'Because it is.'); await flush();
  h.overrides['ask-side-question'] = async input => { await h.call('ask-side-question-accepted', input); throw new Error('Connection lost'); };
  h.overrides['ask-side-question-accepted'] = async input => { const lost = h.overrides['ask-side-question']; delete h.overrides['ask-side-question']; await h.call('ask-side-question', input); h.overrides['ask-side-question'] = lost; };
  await h.ask('And then?'); assert.equal(h.panel.props.answering, true);
  h.overrides['stop-side-question'] = async () => { throw new Error('Stop failed'); };
  await h.panel.props.onStop(); await flush(); assert.equal(h.error, 'Stop failed');
  delete h.overrides['stop-side-question'];
  await h.panel.props.onStop(); await flush();
  assert.equal(h.error, ''); assert.equal(h.conversation.status, 'interrupted'); assert.equal(h.panel.props.answering, false);
});

test('Send stays blocked until an update already in flight shows the accepted follow-up', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask'); await h.ask('Why?');
  h.agents.reply(h.conversation.id, 'Because it is.'); await flush();
  const [, { sessionId }] = h.calls.find(([operation]) => operation === 'ask-side-question');
  let release; const old = await h.call('get-side-question', { sessionId, conversationId: h.conversation.id });
  h.overrides['get-side-question'] = () => { delete h.overrides['get-side-question']; return new Promise(resolve => { release = () => resolve(old); }); };
  h.agents.notify(); void h.ask('And then?'); await flush();
  assert.equal(h.panel.props.answering, true); release(); await flush();
  assert.equal(h.panel.props.answering, true); assert.deepEqual(h.rows, ['Why?', 'Because it is.', 'And then?']);
});

test('a side question without a cheap slot or side override asks for one', async t => {
  const h = await setup(t); h.catalog.slots = {};
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask'); await h.ask('Why?');
  assert.match(h.error, /Configure the cheap model slot or choose a Side conversation model/);
});

test('a failed update clears once the reply loads again', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask'); await h.ask('Why?');
  h.overrides['get-side-question'] = async () => { throw new Error('Connection lost'); };
  h.agents.partial(h.conversation.id, 'Because'); await flush();
  assert.equal(h.error, 'Connection lost');
  delete h.overrides['get-side-question'];
  h.agents.reply(h.conversation.id, 'Because it is.'); await flush();
  assert.equal(h.error, ''); assert.deepEqual(h.rows, ['Why?', 'Because it is.']);
});

test('a later update recovers lost first acceptance without another Send and can Stop', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask');
  h.overrides['ask-side-question'] = async input => {
    delete h.overrides['ask-side-question'];
    await h.call('ask-side-question', input);
    throw new Error('Connection lost');
  };
  h.overrides['get-side-question'] = async () => { throw new Error('Connection lost'); };
  await h.ask('Why?');
  assert.equal(h.error, 'Connection lost'); assert.equal(h.panel.props.draft, 'Why?');
  delete h.overrides['get-side-question']; h.agents.notify(); await flush();
  assert.equal(h.error, ''); assert.equal(h.panel.props.draft, '');
  assert.equal(h.panel.props.answering, true); assert.deepEqual(h.rows, ['Why?']);
  await h.panel.props.onStop(); await flush();
  assert.equal(h.conversation.status, 'interrupted');
  const [, accepted] = h.calls.find(([operation]) => operation === 'ask-side-question');
  await h.call('ask-side-question', accepted);
  assert.equal(h.agents.records.size, 1); assert.equal(h.conversation.messages.length, 1);
  await assert.rejects(h.call('ask-side-question', { ...accepted, propositionId: 'manual:2', cueId: 'c2' }), /different card/);
  await assert.rejects(h.call('ask-side-question', { ...accepted, question: 'Something else?' }), /different question/);
  assert.equal(h.agents.records.size, 1, 'a reused request cannot refer to a different card');
});

test('a Stop pressed before a lost acceptance is honored once the run can be read', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask');
  let release;
  const settled = new Promise(resolve => { release = resolve; });
  h.overrides['ask-side-question'] = async input => {
    delete h.overrides['ask-side-question'];
    await h.call('ask-side-question', input); await settled;
    throw new Error('Connection lost');
  };
  h.overrides['get-side-question'] = async () => { throw new Error('Connection lost'); };
  const asking = h.ask('Why?'); await flush();
  await h.panel.props.onStop(); release(); await asking;
  assert.equal(h.conversation.status, 'running');
  delete h.overrides['get-side-question']; h.agents.notify(); await flush();
  assert.equal(h.conversation.status, 'interrupted');
  assert.equal(h.panel.props.answering, false);
  assert.equal(h.conversation.messages.length, 1);
  assert.equal(h.calls.filter(([operation]) => operation === 'stop-side-question').length, 1);
});

test('a busy response for a different draft still recovers and can stop the existing run', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask');
  h.overrides['ask-side-question'] = async input => {
    delete h.overrides['ask-side-question']; await h.call('ask-side-question', input);
    throw new Error('Connection lost');
  };
  h.overrides['get-side-question'] = async () => { throw new Error('Connection lost'); };
  await h.ask('Why?');
  delete h.overrides['get-side-question'];
  await h.ask('Different question?');
  assert.equal(h.panel.props.draft, 'Different question?');
  assert.equal(h.panel.props.answering, true);
  await h.panel.props.onStop(); await flush();
  assert.equal(h.conversation.status, 'interrupted');
  assert.deepEqual(h.rows, ['Why?']);
});

test('an unavailable model is reported without starting a conversation', async t => {
  const h = await setup(t);
  h.catalog.models = [];
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask'); await h.ask('Why?');
  assert.match(h.error, /unavailable/); assert.equal(h.panel.props.draft, 'Why?'); assert.equal(h.agents.records.size, 0);
});

test('the panel closes with its card; the conversation returns with the card until the review closes', async t => {
  const h = await setup(t);
  h.controller.open({ propositionIds: ['manual:1'] }); await flush(); await h.click('Reveal answer'); await h.click('Ask');
  await h.ask('Why?'); h.agents.reply(h.conversation.id, 'Because.'); await flush();
  const first = h.panel;
  // The saved grade can already contain the next due time. Advance the clock
  // and its wake-up timer, not a particular next-review transport call.
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  await h.click('Again');
  assert.equal(first.disposed, true); assert.equal(h.find('Ask'), undefined);
  assert.equal(h.find('Open side conversation'), undefined);
  assert.equal(h.find('Reveal answer'), undefined, 'the learning step is not due yet');
  t.mock.timers.tick(61_000); await flush();
  await h.click('Reveal answer'); await h.click('Open side conversation');
  assert.notEqual(h.panel, first); assert.deepEqual(h.rows, ['Why?', 'Because.']);
  h.panel.close(); await h.click('Open side conversation'); assert.deepEqual(h.rows, ['Why?', 'Because.'], 'closing the panel keeps it too');
  await h.ask('More?'); assert.equal(h.conversation.status, 'running');
  h.controller.open({ propositionIds: ['manual:1'] }); await flush();
  assert.equal(h.conversation.status, 'interrupted', 'closing the review stops an unread reply');
  await h.click('Reveal answer'); await h.click('Ask'); assert.deepEqual(h.rows, []);
});

test('closing a review stops and archives its first question even if the acceptance response was lost', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask');
  h.overrides['ask-side-question'] = async input => {
    delete h.overrides['ask-side-question'];
    await h.call('ask-side-question', input);
    throw new Error('Connection lost');
  };
  h.overrides['get-side-question'] = async () => { throw new Error('Connection lost'); };
  await h.ask('Why?'); assert.equal(h.conversation.status, 'running');
  assert.equal(h.error, 'Connection lost');
  h.controller.dispose(); await flush();
  assert.equal(h.conversation.status, 'interrupted');
  const history = await h.call('list-side-question-history');
  assert.deepEqual(history.map(entry => entry.question), ['Why?']);
});

test('history remains readable if review cleanup is lost, and expired sessions cannot send', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask');
  await h.ask('Why?');
  const [, { sessionId }] = h.calls.find(([operation]) => operation === 'ask-side-question');
  const { id: conversationId } = h.conversation;
  h.overrides['close-side-question'] = async () => { throw new Error('Connection lost'); };
  h.controller.dispose(); await flush();
  assert.equal(h.conversation.status, 'running');
  const [entry] = await h.call('list-side-question-history');
  assert.equal(entry.conversationId, conversationId);
  assert.deepEqual((await h.call('read-side-question-history', { conversationId })).messages, [{ role: 'user', text: 'Why?' }]);
  const now = Date.now;
  try {
    Date.now = () => now() + 11 * 60 * 1000;
    await assert.rejects(h.call('ask-side-question', { sessionId, conversationId, requestId: randomUUID(), question: 'More?' }), /not active/);
    assert.equal(h.conversation.status, 'interrupted');
  } finally { Date.now = now; }
});

test('history can continue the same deleted card conversation after restart, but only on a fresh session and explicit Send', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask');
  await h.ask('Why?'); h.agents.reply(h.conversation.id, 'Because.'); await flush();
  const conversationId = h.conversation.id, { createdAt } = h.conversation;
  const [, { sessionId }] = h.calls.find(([operation]) => operation === 'ask-side-question');
  h.controller.dispose(); await flush();
  assert.deepEqual(await h.call('list-side-question-history'), [{ conversationId, createdAt, target: 'Target 1', question: 'Why?', cardDeleted: false }]);
  await h.call('delete-cue', { propositionId: 'manual:1', cueId: 'c1', version: 0 });
  const models = h.catalog.models; h.catalog.models = [];
  h.restartBackend();
  assert.equal(h.agents.definitions.size, 0);
  assert.deepEqual(await h.call('list-side-question-history'), [{ conversationId, createdAt, target: 'Target 1', question: 'Why?', cardDeleted: true }]);
  // A managed agent snapshot may report that its definition is unavailable
  // after reactivation; that matters for continuation, not a read-only view.
  h.conversation.status = 'error'; h.conversation.error = 'Plugin agent definition unavailable';
  const archived = await h.call('read-side-question-history', { conversationId });
  assert.deepEqual(archived.messages, [{ role: 'user', text: 'Why?' }, { role: 'assistant', text: 'Because.' }]);
  assert.equal(archived.answering, false); assert.equal(archived.error, undefined);
  await assert.rejects(h.call('ask-side-question', { sessionId, conversationId, requestId: randomUUID(), question: 'More?' }), /not active/);
  const archivedSession = { sessionId: randomUUID(), conversationId };
  await assert.rejects(h.call('open-side-question-history', { ...archivedSession, conversationId: randomUUID() }), /not found/);
  await h.call('open-side-question-history', archivedSession);
  const reopened = await h.call('get-side-question', archivedSession);
  assert.deepEqual(reopened.messages, archived.messages); assert.equal(reopened.error, undefined);
  assert.equal(h.agents.definitions.size, 0); assert.equal(h.agents.dispatches.length, 1);
  h.catalog.models = models;
  await h.call('save-settings', { sideModelOverride: { provider: 'mock', id: 'strong' }, sideThinkingOverride: 'high' });
  const before = h.disk();
  const request = { ...archivedSession, requestId: randomUUID(), question: 'More?' };
  assert.deepEqual(await h.call('ask-side-question', request), { conversationId });
  await h.call('ask-side-question', request);
  assert.deepEqual(h.agents.dispatches.at(-1), { id: conversationId, text: 'More?', model: { provider: 'mock', id: 'strong', thinkingLevel: 'high' } });
  assert.equal(h.agents.dispatches.length, 2); assert.equal(h.agents.records.size, 1); assert.deepEqual(h.disk(), before);
});

test('history and the original review share replies without rebinding a running model or stopping each other on close', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask'); await h.ask('Why?');
  const { id: conversationId, definitionId } = h.conversation;
  const firstModel = h.agents.definitions.get(definitionId);
  const h1 = { sessionId: randomUUID(), conversationId };
  await h.call('open-side-question-history', h1);
  await h.call('save-settings', { sideModelOverride: { provider: 'mock', id: 'strong' }, sideThinkingOverride: 'high' });
  await assert.rejects(h.call('ask-side-question', { ...h1, requestId: randomUUID(), question: 'Too early?' }), /already being answered/);
  assert.equal(h.agents.definitions.get(definitionId), firstModel);
  await h.call('close-side-question', h1);
  assert.equal(h.conversation.status, 'running');
  h.agents.reply(conversationId, 'Because.'); await flush();
  const h2 = { sessionId: randomUUID(), conversationId };
  await h.call('open-side-question-history', h2);
  await h.call('ask-side-question', { ...h2, requestId: randomUUID(), question: 'More?' }); await flush();
  assert.deepEqual(h.agents.dispatches.at(-1).model, { provider: 'mock', id: 'strong', thinkingLevel: 'high' });
  assert.equal(h.panel.props.answering, true, 'the still-open review follows the history reply');
  h.controller.dispose(); await flush();
  assert.equal(h.conversation.status, 'running', 'closing the review does not stop the history reply');
  await h.call('close-side-question', h2);
  assert.equal(h.conversation.status, 'interrupted', 'closing the originating session still stops its own reply');
});

test('practice offers the same side questions after reveal', async t => {
  const h = await setup(t);
  h.controller.openPractice([1, 2].map(n => ({ propositionId: `manual:${n}`, cueId: `c${n}`, propositionName: `Target ${n}`, question: `Question ${n}?`, answer: `Answer ${n}.` })));
  assert.equal(h.find('Ask'), undefined);
  await h.call('save-cue', { propositionId: 'manual:1', cueId: 'c1', version: 0, question: 'New library question', answer: 'New library answer' });
  await h.click('Reveal answer'); await h.click('Ask'); await h.ask('Why?');
  const prompt = h.conversation.messages[0].content;
  assert.ok(prompt.includes('Question 1?') && prompt.includes('Answer 1.'), 'ask about the wording practice actually revealed');
  assert.equal(prompt.includes('New library'), false);
  await h.click('Next'); assert.equal(h.panel.disposed, true); assert.equal(h.find('Ask'), undefined);
});
