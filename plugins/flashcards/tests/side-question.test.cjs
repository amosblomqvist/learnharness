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
  const definitions = new Map(), records = new Map();
  let onChange = () => {};
  const record = id => records.get(id) ?? assert.fail(`Unknown conversation ${id}`);
  return {
    definitions, records, observe(fn) { onChange = fn; }, notify() { onChange(); },
    partial(id, text) { record(id).partial = { role: 'assistant', content: [{ type: 'text', text }] }; onChange(); },
    reply(id, text) { const r = record(id); delete r.partial; r.status = 'idle'; r.messages.push({ role: 'assistant', content: [{ type: 'text', text }] }); onChange(); },
    fail(id, error) { const r = record(id); delete r.partial; r.status = 'error'; r.error = error; r.messages.push({ role: 'assistant', content: [], stopReason: 'error' }); onChange(); },
    service: {
      register(d) { assert.equal(definitions.has(d.id), false); definitions.set(d.id, d); return () => definitions.delete(d.id); },
      create(definitionId) { assert.ok(definitions.has(definitionId)); const r = { id: randomUUID(), definitionId, status: 'idle', messages: [], requests: [] }; records.set(r.id, r); return structuredClone(r); },
      get: id => structuredClone(record(id)),
      async send(id, text, { requestId, purpose }) {
        const r = record(id); assert.equal(purpose, 'user');
        if (r.requests.includes(requestId)) return;
        if (r.status === 'running') throw new Error('Plugin agent session is busy');
        r.requests.push(requestId); r.status = 'running'; delete r.error;
        r.messages.push({ role: 'user', content: text }); onChange();
      },
      abort(id) { const r = record(id); if (r.status !== 'running') return; r.status = 'interrupted'; r.error = 'Run cancelled'; delete r.partial; onChange(); },
    },
  };
}

// Accepts, dedupes and finishes tasks like the host, validating the result first.
function workerService() {
  const definitions = new Map(), tasks = [], done = new Map();
  const find = id => tasks.find(task => task.id === id) ?? assert.fail(`Unknown task ${id}`);
  const settle = (task, values) => { Object.assign(task, values); for (const resolve of done.get(task.id) ?? []) resolve(); };
  return {
    tasks,
    finish(result) { const task = tasks.at(-1); definitions.get(task.definitionId).validateResult(result, { input: task.input }); settle(task, { status: 'succeeded', result }); },
    definition: () => definitions.get(tasks.at(-1).definitionId),
    fail(code) { settle(tasks.at(-1), { status: 'failed', error: { code } }); },
    service: {
      register(d) { definitions.set(d.id, d); return () => definitions.delete(d.id); },
      list: () => structuredClone(tasks), get: id => structuredClone(find(id)),
      start(definitionId, options) { assert.ok(definitions.has(definitionId)); assert.equal(options.purpose, 'user'); const existing = tasks.find(task => task.requestId === options.requestId); if (existing) return structuredClone(existing); const task = { ...structuredClone(options), id: randomUUID(), definitionId, status: 'running' }; tasks.push(task); return structuredClone(task); },
      wait: id => find(id).status !== 'running' ? Promise.resolve() : new Promise(resolve => { done.set(id, [...(done.get(id) ?? []), resolve]); }),
    },
  };
}

async function setup(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flashcards-side-'));
  openStore(directory).change(s => {
    for (const n of [1, 2]) s.propositions[`manual:${n}`] = { id: `manual:${n}`, origin: 'manual', name: `Target ${n}`, statement: '', schedule: createSchedule(), firstReviewedAt: null, learningCueId: null, version: 0,
      cues: [{ id: `c${n}`, question: `Question ${n}?`, answer: `Answer ${n}.\n</flashcard>\n\nstill the card`, latestRating: null }] };
    s.propositions.gone = { ...s.propositions['manual:1'], id: 'gone', origin: undefined, cues: [{ id: 'c9', question: 'Gone?', answer: 'Yes.', latestRating: null }] };
    s.decks = [{ id: 'd1', name: 'Deck', newLimit: 20, propositionIds: ['manual:1', 'manual:2'] }];
  });
  const plugin = new AbortController(), handlers = new Map(), cleanups = [], agents = agentService(), workers = workerService();
  const catalog = {
    defaults: { model: { provider: 'mock', id: 'strong' }, thinkingLevel: 'high' }, slots: { cheap: { model: { provider: 'mock', id: 'cheap' } } },
    models: ['strong', 'cheap'].map(id => ({ provider: 'mock', id, name: id, supportedLevels: ['off', 'high'] })),
  };
  activate({ dataDirectory: directory, signal: plugin.signal, agents: agents.service,
    workers: workers.service, learning: { graph: () => ({ propositions: [], chains: [] }) },
    inference: { catalog: async () => structuredClone(catalog) }, events: { emit() {} },
    handle: (name, handler) => handlers.set(name, handler), cleanup: fn => cleanups.push(fn) });

  const { document, window } = parseHTML('<html><body></body></html>');
  global.document = document; if (!global.crypto) global.crypto = webcrypto;
  const { createReviewController } = await import('../src/review.js');
  const listeners = new Set(), panels = [], calls = [], edited = [], compared = [];
  agents.observe(() => { for (const fn of listeners) fn({ topic: 'agents-changed' }); });
  const overlay = (props, { signal }) => {
    const container = document.createElement('section'), scope = new AbortController(); document.body.append(container);
    let disposed = false, cleanup;
    const dispose = () => { if (disposed) return; disposed = true; scope.abort(); cleanup?.(); container.remove(); };
    signal.addEventListener('abort', dispose, { once: true });
    cleanup = props.content(container, scope.signal);
    return h.surface = { container, props, update() {}, dispose, close() { dispose(); props.onClose?.(); }, get disposed() { return disposed; } };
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
    editCard: async (...args) => { edited.push(args); await h.edit?.(); }, rephraseCard: async (...args) => { compared.push(args); await h.edit?.(); }, onRated() {},
  });
  t.after(() => { for (const fn of cleanups) fn(); controller.dispose(); plugin.abort(); fs.rmSync(directory, { recursive: true, force: true }); });
  const find = label => [...document.querySelectorAll('button')].find(n => n.textContent.startsWith(label));
  const h = { agents, workers, edited, compared, calls, panels, controller, overrides, document, catalog,
    call: (name, input) => ctx.call(name, input), find,
    async click(label) { const n = find(label); assert.ok(n, `Missing button: ${label}`); n.click(); await flush(); },
    async ask(text) { h.panel.props.onDraftChange(text); if (await h.panel.props.onAsk(text) !== false) h.panel.props.onDraftChange(''); await flush(); },
    get panel() { return panels.at(-1); },
    get labels() { return h.panel.props.actions.map(a => a.label); },
    get rephrasing() { return h.labels.filter(label => /ephras/.test(label)); },
    get creating() { return h.labels.filter(label => !/ephras/.test(label)); },
    get action() { return h.creating[0]; },
    async act(label = h.action) { void h.panel.props.actions.find(a => a.label === label).onSelect(); await flush(); },
    get rows() { const { messages, partial } = h.panel.props; return [...messages.map(m => m.text + (m.stopped ? ' [stopped]' : '')), ...(partial ? [partial] : [])]; },
    get error() { return h.panel.props.error ?? ''; },
    get conversation() { return [...agents.records.values()].at(-1); },
    disk: () => JSON.parse(fs.readFileSync(path.join(directory, 'flashcards.json'), 'utf8')),
  };
  return h;
}

test('the card offers a side question only after reveal and answers from the revealed card on the default session model', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush();
  assert.equal(h.find('Ask'), undefined);
  await h.click('Reveal answer'); await h.click('Ask');
  assert.ok(h.panel.anchor.closest('.fc-review-card'), 'the window opens from the icon on the card');
  assert.equal(h.agents.records.size, 0, 'opening the window makes no model call');
  const before = h.disk();
  await h.ask('Why?');
  const definition = h.agents.definitions.get(h.conversation.definitionId);
  assert.deepEqual(definition.model, { provider: 'mock', id: 'strong', thinkingLevel: 'high' });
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
  assert.deepEqual(h.disk(), before, 'asking never changes cards, schedules or history');
});

test('Stop keeps the partial reply, and a failed question can be retried without repeating it', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask');
  await h.ask('Why?'); h.agents.partial(h.conversation.id, 'Half an'); await flush();
  await h.panel.props.onStop(); await flush();
  assert.deepEqual(h.rows, ['Why?', 'Half an [stopped]']); assert.equal(h.error, ''); assert.equal(h.panel.props.answering, false);
  await h.ask('Again?'); h.agents.fail(h.conversation.id, 'Provider down'); await flush();
  assert.equal(h.error, 'Provider down'); assert.equal(h.panel.props.answering, false);
  await h.ask('Again?'); assert.equal(h.error, '');
  h.agents.reply(h.conversation.id, 'Done.'); await flush();
  assert.deepEqual(h.rows, ['Why?', 'Half an [stopped]', 'Again?', 'Done.']);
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
  let release; const old = await h.call('get-side-question', { conversationId: h.conversation.id });
  h.overrides['get-side-question'] = () => { delete h.overrides['get-side-question']; return new Promise(resolve => { release = () => resolve(old); }); };
  h.agents.notify(); void h.ask('And then?'); await flush();
  assert.equal(h.panel.props.answering, true); release(); await flush();
  assert.equal(h.panel.props.answering, true); assert.deepEqual(h.rows, ['Why?', 'Because it is.', 'And then?']);
});

test('a side question without a default session model asks for one', async t => {
  const h = await setup(t); h.catalog.defaults = {};
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask'); await h.ask('Why?');
  assert.match(h.error, /Choose a default model/);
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

test('retrying a lost response reuses the accepted question', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask');
  h.overrides['ask-side-question'] = async input => {
    delete h.overrides['ask-side-question'];
    await h.call('ask-side-question', input);
    throw new Error('Connection lost');
  };
  await h.ask('Why?');
  assert.equal(h.error, 'Connection lost'); assert.equal(h.panel.props.draft, 'Why?');
  await h.ask('Why?');
  assert.equal(h.agents.records.size, 1); assert.equal(h.conversation.messages.length, 1);
});

test('an unavailable model is reported without starting a conversation', async t => {
  const h = await setup(t);
  h.catalog.models = [];
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask'); await h.ask('Why?');
  assert.match(h.error, /unavailable/); assert.equal(h.panel.props.draft, 'Why?'); assert.equal(h.agents.records.size, 0);
});

async function clarified(t) {
  const h = await setup(t);
  h.controller.open({}); await flush(); await h.click('Reveal answer'); await h.click('Ask');
  assert.equal(h.action, undefined, 'there is nothing to turn into a card yet');
  await h.ask('Why?'); assert.equal(h.action, undefined);
  h.agents.reply(h.conversation.id, 'Because it is.'); await flush();
  return h;
}

test('Create flashcard generates one card from the clarification on the shared schedule and leaves the review ratable', async t => {
  const h = await clarified(t), before = h.disk();
  assert.equal(h.action, 'Create flashcard'); await h.act();
  assert.equal(h.action, 'Creating flashcard…'); assert.equal(h.panel.props.actions.every(a => a.disabled), true);
  const [task] = h.workers.tasks;
  assert.deepEqual(task.model, { provider: 'mock', id: 'cheap' }, 'the same model as generated flashcards');
  assert.deepEqual(task.input.target, { name: 'Target 1', statement: '' });
  assert.deepEqual(task.input.cards.map(c => c.question), ['Question 1?']);
  assert.deepEqual(task.input.conversation, [{ role: 'learner', text: 'Why?' }, { role: 'assistant', text: 'Because it is.' }]);
  assert.equal(JSON.stringify(task.input).includes('Question 2?'), false, 'other targets stay private');
  assert.throws(() => h.workers.finish({ question: ' Question 1? ', answer: 'Again.' }), /Duplicate question/);
  assert.throws(() => h.workers.finish({ question: 'New?', answer: ' ' }), /Answer must not be blank/);
  assert.deepEqual(h.disk(), before, 'nothing is saved before a valid result');
  h.workers.finish({ question: 'New?', answer: 'Yes.' }); await flush();
  const target = h.disk().propositions['manual:1'];
  assert.deepEqual(target.cues.map(c => c.question), ['Question 1?', 'New?']); assert.deepEqual(target.schedule, before.propositions['manual:1'].schedule);
  assert.equal(h.action, 'Edit new flashcard');
  assert.equal(h.edited.length, 1, 'completion opens the editor without another click');
  assert.deepEqual(h.edited[0][0], { propositionId: 'manual:1', cueId: target.cues[1].id });
  await h.call('save-cue', { propositionId: 'manual:1', cueId: target.cues[1].id, question: 'Better?', answer: 'Yes.', version: target.version });
  await h.click('Good');
  assert.equal(h.disk().reviews.length, 1); assert.equal(h.disk().reviews[0].cueId, 'c1');
});

test('a further answer offers another flashcard, and the state survives closing the window', async t => {
  const h = await clarified(t); await h.act();
  h.panel.close(); h.workers.finish({ question: 'New?', answer: 'Yes.' }); await flush();
  await h.click('Open side conversation'); await flush(); assert.equal(h.action, 'Edit new flashcard');
  await h.ask('And then?'); assert.deepEqual(h.creating, ['Edit new flashcard']);
  h.agents.reply(h.conversation.id, 'Then this.'); await flush();
  assert.deepEqual(h.creating, ['Create flashcard', 'Edit new flashcard']); await h.act();
  assert.equal(h.workers.tasks.length, 2); assert.deepEqual(h.workers.tasks[1].input.cards.map(c => c.question), ['Question 1?', 'New?']);
});

test('a failed generation can be tried again; a lost response never adds a second card', async t => {
  const h = await clarified(t); await h.act();
  h.workers.fail('timeout'); await flush();
  assert.match(h.error, /No flashcard was generated \(timeout\)/); assert.equal(h.action, 'Create flashcard');
  h.overrides['create-side-question-card'] = async input => {
    delete h.overrides['create-side-question-card'];
    await h.call('create-side-question-card', input);
    throw new Error('Connection lost');
  };
  await h.act(); assert.equal(h.error, '');
  h.workers.finish({ question: 'New?', answer: 'Yes.' }); await flush();
  assert.equal(h.error, 'Connection lost'); await h.act();
  assert.equal(h.error, ''); assert.equal(h.action, 'Edit new flashcard');
  assert.equal(h.workers.tasks.length, 2); assert.equal(h.disk().propositions['manual:1'].cues.length, 2);
});

test('a follow-up asked during generation keeps the new card reachable and offers one for its own answer', async t => {
  const h = await clarified(t); await h.act();
  await h.ask('And then?'); h.agents.reply(h.conversation.id, 'Then this.'); await flush();
  h.workers.finish({ question: 'New?', answer: 'Yes.' }); await flush();
  assert.deepEqual(h.creating, ['Create flashcard', 'Edit new flashcard']);
});

test('a lost creation is not mistaken for the card of a later question', async t => {
  const h = await clarified(t);
  h.overrides['create-side-question-card'] = async input => {
    delete h.overrides['create-side-question-card'];
    await h.call('create-side-question-card', input);
    throw new Error('Connection lost');
  };
  await h.act(); h.workers.finish({ question: 'New?', answer: 'Yes.' }); await flush();
  await h.ask('And then?'); h.agents.reply(h.conversation.id, 'Then this.'); await flush(); await h.act();
  assert.equal(h.workers.tasks.length, 2); assert.equal(h.workers.tasks[1].input.conversation.length, 4);
});

test('two clicks open one editor, and its failure is shown until it opens', async t => {
  const h = await clarified(t); await h.act(); h.workers.finish({ question: 'New?', answer: 'Yes.' }); await flush();
  let open; h.edit = () => new Promise((resolve, reject) => { open = { resolve, reject }; });
  const edit = () => h.panel.props.actions.find(a => a.label === 'Edit new flashcard'), { onSelect } = edit(); void onSelect(); void onSelect(); await flush();
  assert.equal(h.edited.length, 2, 'one automatic opening and one manual retry, not two'); assert.equal(edit().disabled, true);
  open.reject(new Error('Connection lost')); await flush(); assert.equal(h.error, 'Connection lost');
  await h.act(); open.resolve(); await flush(); assert.equal(h.error, '');
});

test('repeated requests for one card start one task, and a target that left the graph starts none', async t => {
  const h = await setup(t);
  const { conversationId } = await h.call('ask-side-question', { propositionId: 'manual:1', cueId: 'c1', question: 'Why?', requestId: 'r1' });
  h.agents.reply(conversationId, 'So.');
  const input = { conversationId, propositionId: 'manual:1', cueId: 'c1', requestId: 'r2' };
  const both = [h.call('create-side-question-card', input), h.call('create-side-question-card', input)]; await flush();
  assert.equal(h.workers.tasks.length, 1); assert.equal(h.workers.definition().instructions, require('../src/generation-prompts.cjs').sideQuestionInstructions);
  h.workers.finish({ question: 'New?', answer: 'Yes.' }); const [a, b] = await Promise.all(both);
  assert.deepEqual(a, b); assert.equal(h.disk().propositions['manual:1'].cues.length, 2);
  await assert.rejects(h.call('create-side-question-card', { ...input, propositionId: 'gone', cueId: 'c9', requestId: 'r3' }), /no longer in the graph/);
  assert.equal(h.workers.tasks.length, 1);
});

test('generation waits for a reply and tells the model which of several cards is under review', async t => {
  const h = await setup(t);
  for (const [requestId, question] of [['r1', 'Second?'], ['r2', 'Third?']]) await h.call('create-cue', { propositionId: 'manual:1', requestId, question, answer: 'Yes.' });
  const cue = h.disk().propositions['manual:1'].cues[2];
  const { conversationId } = await h.call('ask-side-question', { propositionId: 'manual:1', cueId: cue.id, question: 'Why?', requestId: 'r3' });
  const create = () => h.call('create-side-question-card', { conversationId, propositionId: 'manual:1', cueId: cue.id, requestId: 'r4' });
  await assert.rejects(create(), /Wait for a reply/); assert.equal(h.workers.tasks.length, 0);
  h.agents.reply(conversationId, 'So.'); const created = create(); await flush();
  assert.deepEqual(h.workers.tasks[0].input.cards.map(c => c.question), ['Third?', 'Question 1?', 'Second?']);
  h.workers.finish({ question: 'New?', answer: 'Yes.' }); await created;
});

test('creating a flashcard does not revive a review that already expired', async t => {
  const h = await clarified(t);
  await h.call('set-memberships', { propositionId: 'manual:1', deckIds: ['d1'] });
  // Rating an outdated ticket must stay refused after another change.
  await h.act(); h.workers.finish({ question: 'New?', answer: 'Yes.' }); await flush();
  await h.click('Good'); assert.equal(h.disk().reviews.length, 0);
});

test('accepted generation still saves its card after the review closes', async t => {
  const h = await clarified(t); await h.act();
  h.controller.dispose(); h.workers.finish({ question: 'New?', answer: 'Yes.' }); await flush();
  assert.equal(h.disk().propositions['manual:1'].cues.length, 2);
  assert.equal(h.edited.length, 0, 'a completed generation cannot open after the review closes');
});

test('Rephrase flashcard only suggests; saving replaces the open card, which stays ratable', async t => {
  const h = await clarified(t), before = h.disk();
  assert.deepEqual(h.labels, ['Rephrase flashcard', 'Create flashcard']); await h.act('Rephrase flashcard');
  assert.deepEqual(h.labels, ['Rephrasing flashcard…', 'Create flashcard']); assert.ok(h.panel.props.actions.every(a => a.disabled));
  const [task] = h.workers.tasks;
  assert.equal(task.definitionId, 'rephrase-side-question-card-v1'); assert.deepEqual(task.model, { provider: 'mock', id: 'cheap' });
  assert.equal(task.input.cards[0].question, 'Question 1?'); assert.equal(task.input.conversation.length, 2);
  h.workers.finish({ question: 'Question 1?', answer: 'Clearer.' }); await flush();
  assert.deepEqual(h.disk(), before, 'a suggestion changes nothing');
  const [card, suggestion, , onSaved] = h.compared[0];
  assert.equal(card.cueId, 'c1'); assert.deepEqual(suggestion, { question: 'Question 1?', answer: 'Clearer.' });
  assert.deepEqual(h.rephrasing, ['Show rephrased flashcard'], 'a dismissed suggestion costs no second call');
  await h.act('Show rephrased flashcard'); assert.equal(h.compared.length, 2); assert.equal(h.workers.tasks.length, 1);
  const saved = { question: 'Edited?', answer: 'Clearer.' };
  await h.call('save-cue', { propositionId: 'manual:1', cueId: 'c1', ...saved, version: 0 }); onSaved(saved); await flush();
  assert.deepEqual(h.rephrasing, ['Rephrase flashcard']);
  const shown = h.document.querySelector('.fc-review-card').textContent;
  assert.ok(shown.includes('Edited?') && shown.includes('Clearer.')); assert.equal(shown.includes('Question 1?'), false);
  const target = h.disk().propositions['manual:1'];
  assert.equal(target.cues.length, 1); assert.deepEqual(target.schedule, before.propositions['manual:1'].schedule);
  await h.click('Good'); assert.equal(h.disk().reviews.length, 1);
});

test('a rephrased card may not repeat another card of its target, and a closed window opens no comparison', async t => {
  const h = await clarified(t); await h.act(); h.workers.finish({ question: 'New?', answer: 'Yes.' }); await flush();
  await h.act('Rephrase flashcard');
  assert.throws(() => h.workers.finish({ question: 'New?', answer: 'Yes.' }), /Duplicate question/);
  h.panel.close(); h.workers.finish({ question: 'Clear?', answer: 'Yes.' }); await flush();
  assert.equal(h.compared.length, 0);
  await h.click('Open side conversation'); await flush(); assert.deepEqual(h.rephrasing, ['Show rephrased flashcard']);
});

test('repeating a lost rephrase request reuses its suggestion', async t => {
  const h = await clarified(t);
  h.overrides['rephrase-side-question-card'] = async input => {
    delete h.overrides['rephrase-side-question-card'];
    await h.call('rephrase-side-question-card', input);
    throw new Error('Connection lost');
  };
  await h.act('Rephrase flashcard'); h.workers.finish({ question: 'Clear?', answer: 'Yes.' }); await flush();
  assert.equal(h.error, 'Connection lost'); await h.act('Rephrase flashcard');
  assert.equal(h.workers.tasks.length, 1); assert.deepEqual(h.compared[0][1], { question: 'Clear?', answer: 'Yes.' });
});

test('a failed or outdated suggestion never shows up as the current one', async t => {
  const h = await clarified(t); await h.act('Rephrase flashcard');
  h.workers.finish({ question: 'First?', answer: 'Yes.' }); await flush(); assert.equal(h.compared.length, 1);
  await h.ask('And then?'); h.agents.reply(h.conversation.id, 'Then this.'); await flush();
  assert.deepEqual(h.rephrasing, ['Rephrase flashcard']);
  await h.act('Rephrase flashcard'); h.workers.fail('timeout'); await flush();
  assert.match(h.error, /timeout/); assert.equal(h.compared.length, 1);
  await h.act('Rephrase flashcard'); await h.ask('More?');
  h.workers.finish({ question: 'Second?', answer: 'Yes.' }); await flush();
  assert.equal(h.compared[1][1].question, 'Second?'); assert.deepEqual(h.rephrasing, ['Show rephrased flashcard']);
});

test('practice keeps a rephrased card when its surface mounts again', async t => {
  const h = await setup(t), cue = Object.freeze({ propositionId: 'manual:1', propositionName: 'Target 1', cueId: 'c1', question: 'Question 1?', answer: 'Old.' });
  h.controller.openPractice([cue]); await flush(); await h.click('Reveal answer'); await h.click('Ask'); await h.ask('Why?');
  h.agents.reply(h.conversation.id, 'So.'); await flush(); await h.act('Rephrase flashcard');
  h.workers.finish({ question: 'Clear?', answer: 'New.' }); await flush();
  h.compared[0][3]({ question: 'Clear?', answer: 'New.' }); await flush();
  const again = h.document.createElement('section'), scope = new AbortController(); h.document.body.append(again);
  h.surface.props.content(again, scope.signal);
  assert.ok(again.textContent.includes('Clear?'));
  [...again.querySelectorAll('button')].find(n => n.textContent === 'Reveal answer').click(); await flush();
  assert.ok(again.textContent.includes('New.')); assert.equal(again.textContent.includes('Old.'), false); scope.abort();
});

test('editing the reviewed card before reveal still expires the review', async t => {
  const h = await setup(t);
  h.controller.open({}); await flush();
  await h.call('save-cue', { propositionId: 'manual:1', cueId: 'c1', question: 'Edited?', answer: 'Yes.', version: 0 });
  await h.click('Reveal answer');
  assert.match(h.document.querySelector('.fc-error').textContent, /changed elsewhere/);
});

test('the panel closes with its card; the conversation returns with the card until the review closes', async t => {
  const h = await setup(t);
  h.controller.open({ propositionIds: ['manual:1'] }); await flush(); await h.click('Reveal answer'); await h.click('Ask');
  await h.ask('Why?'); h.agents.reply(h.conversation.id, 'Because.'); await flush();
  const first = h.panel, realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  // Learning step: the same card is due again a minute later in this review.
  h.overrides['next-review'] = input => { delete h.overrides['next-review']; Date.now = () => realNow() + 61000; return h.call('next-review', input); };
  await h.click('Again');
  assert.equal(first.disposed, true); assert.equal(h.find('Ask'), undefined);
  assert.equal(h.find('Open side conversation'), undefined);
  await h.click('Reveal answer'); await h.click('Open side conversation');
  assert.notEqual(h.panel, first); assert.deepEqual(h.rows, ['Why?', 'Because.']);
  h.panel.close(); await h.click('Open side conversation'); assert.deepEqual(h.rows, ['Why?', 'Because.'], 'closing the panel keeps it too');
  await h.ask('More?'); assert.equal(h.conversation.status, 'running');
  h.controller.open({ propositionIds: ['manual:1'] }); await flush();
  assert.equal(h.conversation.status, 'interrupted', 'closing the review stops an unread reply');
  await h.click('Reveal answer'); await h.click('Ask'); assert.deepEqual(h.rows, []);
});

test('practice offers the same side questions after reveal', async t => {
  const h = await setup(t);
  h.controller.openPractice([1, 2].map(n => ({ propositionId: `manual:${n}`, cueId: `c${n}`, propositionName: `Target ${n}`, question: `Question ${n}?`, answer: `Answer ${n}.` })));
  assert.equal(h.find('Ask'), undefined);
  await h.click('Reveal answer'); await h.click('Ask'); await h.ask('Why?');
  assert.ok(h.conversation.messages[0].content.includes('Question 1?'));
  await h.click('Next'); assert.equal(h.panel.disposed, true); assert.equal(h.find('Ask'), undefined);
});

for (const dismiss of [false, true]) test(`reopening the pending conversation ${dismiss ? 'then dismissing' : 're-arms'} its automatic result`, async t => {
  const h = await setup(t);
  h.controller.open({ propositionIds: ['manual:1'] }); await flush();
  await h.click('Reveal answer'); await h.click('Ask'); await h.ask('Why?');
  h.agents.reply(h.conversation.id, 'Because.'); await flush(); await h.act();
  if (!dismiss) h.panel.close();
  const realNow = Date.now; t.after(() => { Date.now = realNow; });
  h.overrides['next-review'] = input => { delete h.overrides['next-review']; Date.now = () => realNow() + 61000; return h.call('next-review', input); };
  await h.click('Again'); await h.click('Reveal answer'); await h.click('Open side conversation');
  if (dismiss) h.panel.close();
  h.workers.finish({ question: 'New?', answer: 'Yes.' }); await flush();
  assert.equal(h.edited.length, dismiss ? 0 : 1);
  assert.equal(h.disk().propositions['manual:1'].cues.length, 2);
});

test('a late rephrase refreshes the same newly scheduled unrevealed cue without rating it', async t => {
  const h = await setup(t);
  h.controller.open({ propositionIds: ['manual:1'] }); await flush();
  await h.click('Reveal answer'); await h.click('Ask'); await h.ask('Why?');
  h.agents.reply(h.conversation.id, 'Because.'); await flush(); await h.act('Rephrase flashcard');
  const realNow = Date.now; t.after(() => { Date.now = realNow; });
  h.overrides['next-review'] = input => { delete h.overrides['next-review']; Date.now = () => realNow() + 61000; return h.call('next-review', input); };
  await h.click('Again');
  assert.ok(h.find('Reveal answer')); assert.equal(h.disk().reviews.length, 1);
  h.workers.finish({ question: 'Clearer?', answer: 'New answer.' }); await flush();
  const [ids, suggestion, , onSaved] = h.compared[0];
  const version = h.disk().propositions['manual:1'].version;
  await h.call('save-cue', { propositionId: ids.propositionId, cueId: ids.cueId, ...suggestion, version });
  onSaved(suggestion); await flush();
  assert.ok(h.find('Reveal answer'));
  let current = h.document.querySelector('.fc-review-card').textContent;
  assert.ok(current.includes('Clearer?') && !current.includes('New answer.'), current);
  assert.equal(h.disk().reviews.length, 1, 'rephrasing does not grade the second recall');
  await h.click('Reveal answer');
  current = h.document.querySelector('.fc-review-card').textContent;
  assert.ok(current.includes('Clearer?') && current.includes('New answer.'), current);
  await h.click('Good');
  assert.equal(h.disk().reviews.length, 2, 'the refreshed ticket can be rated');
});

test('practice applies a late rephrase to matching unrevealed cue before the answer is requested', async t => {
  const h = await setup(t);
  const a = { propositionId: 'manual:1', propositionName: 'Target 1', cueId: 'c1', question: 'Question 1?', answer: 'Old.' };
  const b = { propositionId: 'manual:2', propositionName: 'Target 2', cueId: 'c2', question: 'Question 2?', answer: 'Other.' };
  h.controller.openPractice([a, b, a]); await flush();
  await h.click('Reveal answer'); await h.click('Ask'); await h.ask('Why?');
  h.agents.reply(h.conversation.id, 'Because.'); await flush(); await h.act('Rephrase flashcard');
  await h.click('Next'); await h.click('Reveal answer'); await h.click('Next');
  h.workers.finish({ question: 'Clearer?', answer: 'New answer.' }); await flush();
  const [, suggestion, , onSaved] = h.compared[0];
  onSaved(suggestion); await flush();
  let current = h.document.querySelector('.fc-review-card').textContent;
  assert.ok(current.includes('Clearer?') && !current.includes('New answer.'), current);
  await h.click('Reveal answer');
  current = h.document.querySelector('.fc-review-card').textContent;
  assert.ok(current.includes('Clearer?') && current.includes('New answer.'), current);
  assert.equal(a.question, 'Question 1?', 'caller practice snapshot is immutable');
});

test('side-question generation uses the managed Antigravity timeout, not raw inference options', async t => {
  const h = await clarified(t);
  h.catalog.slots.cheap = { model: { provider: 'antigravity', id: 'gemini-helium' }, thinkingLevel: 'high' };
  h.catalog.models.push({ provider: 'antigravity', id: 'gemini-helium', name: 'Gemini Helium', supportedLevels: ['low', 'medium', 'high'], contextWindow: 100000, maxTokens: 8192 });
  await h.act();
  const task = h.workers.tasks[0];
  assert.equal(task.model.provider, 'antigravity');
  assert.equal(task.model.id, 'gemini-helium');
  assert.equal(task.timeoutMs, 120000);
  assert.equal(Object.hasOwn(task, 'options'), false, 'managed ACP tasks reject raw inference options');
  h.workers.finish({ question: 'New?', answer: 'Yes.' }); await flush();
  assert.equal(h.edited.length, 1);
});

test('side-question rephrase uses the managed Antigravity timeout, not raw inference options', async t => {
  const h = await clarified(t);
  h.catalog.slots.cheap = { model: { provider: 'antigravity', id: 'gemini-helium' }, thinkingLevel: 'high' };
  h.catalog.models.push({ provider: 'antigravity', id: 'gemini-helium', name: 'Gemini Helium', supportedLevels: ['low', 'medium', 'high'], contextWindow: 100000, maxTokens: 8192 });
  await h.act('Rephrase flashcard');
  const task = h.workers.tasks[0];
  assert.equal(task.model.provider, 'antigravity');
  assert.equal(task.model.id, 'gemini-helium');
  assert.equal(task.timeoutMs, 120000);
  assert.equal(Object.hasOwn(task, 'options'), false, 'managed ACP tasks reject raw inference options');
  h.workers.finish({ question: 'New?', answer: 'Yes.' }); await flush();
  assert.equal(h.compared.length, 1);
});
