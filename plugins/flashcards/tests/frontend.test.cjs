const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { File } = require('node:buffer');
const { buildSync } = require('esbuild');
const { fixture, flush, deferred, createDocument } = require('./ui-fixture.cjs');
const source = buildSync({ entryPoints: [path.join(__dirname, '../src/main.js')], bundle: true, platform: 'browser', format: 'esm', write: false }).outputFiles[0].text;
const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
async function setup(configure) {
  const document = createDocument();
  const { activate } = await import(moduleUrl);
  const h = fixture(document); configure?.(h); activate(h.ctx); h.mount(); await flush(); return h;
}
function click(h, name, root = h.app) {
  const button = [...root.querySelectorAll('button')].find(button => (button.getAttribute('aria-label') || button.textContent) === name);
  assert.ok(button, `Missing button: ${name}`); assert.equal(button.disabled, false, `Disabled button: ${name}`); button.click();
}
const tree = h => h.handles.find(handle => handle.kind === 'tree' && !handle.disposed);
function allRows(rows) { return rows.flatMap(row => [row, ...allRows(row.children || [])]); }
function row(h, key) { const value = allRows(tree(h).props.rows).find(row => row.key === key); assert.ok(value, `Missing row: ${key}`); return value; }
function rowNode(h, key) { const node = [...h.app.querySelectorAll('[data-fixture-row]')].find(node => node.dataset.fixtureRow === key); assert.ok(node, `Row not mounted: ${key}`); return node; }
function openAll(h) { for (const item of allRows(tree(h).props.rows)) if (item.disclosure && !item.disclosure.expanded) item.disclosure.onChange(true); }
function select(h, key, checked = true) { row(h, key).selection.onChange(checked); }
function menu(h, key) {
  const kind = key.includes(':cue:') ? 'Cue' : key.includes(':p:') ? 'Proposition' : 'Deck';
  click(h, `${kind} actions`, rowNode(h, key)); return document.querySelector('[role=menu]');
}
function closeSurface(h) { const surface = h.handles.findLast(handle => handle.kind === 'surface' && !handle.disposed); assert.ok(surface); click(h, 'Close', surface.container); }
const surfaceRoot = h => h.handles.findLast(handle => handle.kind === 'surface' && !handle.disposed).container;
const cardFields = dialog => [...dialog.querySelectorAll('.fc-field input, .fc-field textarea')];
function change(input, value) { input.value = value; input.dispatchEvent(new document.defaultView.Event('input')); }
function key(target, value, options = {}) {
  const event = new document.defaultView.Event('keydown', { bubbles: true, cancelable: true });
  for (const [name, property] of Object.entries({ key: value, ...options })) Object.defineProperty(event, name, { value: property });
  target.dispatchEvent(event); return event;
}
function assertInitialRegion(stage, label) {
  assert.ok(stage); assert.equal(stage.tabIndex, -1); assert.equal(stage.getAttribute('role'), 'group');
  assert.equal(stage.getAttribute('aria-label'), label); assert.ok(stage.hasAttribute('data-plugin-initial-focus'));
  assert.equal(stage.closest('[hidden]'), null, 'initial focus marker belongs to visible content');
  assert.equal(stage.querySelector('[data-plugin-initial-focus]'), null, 'no hidden heading or child steals the initial marker');
}
function settingsRowsHandle(h, key) {
  const handle = h.handles.find(handle => handle.kind === 'rows' && !handle.disposed && handle.props.rows.some(row => row.key === key));
  assert.ok(handle, `Missing settings row: ${key}`);
  return handle;
}
const settingsRow = (h, key) => settingsRowsHandle(h, key).props.rows.find(row => row.key === key);
const modelSettingsArea = (h, key = 'followCheapSlot') => settingsRowsHandle(h, key).container.parentElement;
const picker = (h, kind, key) => {
  const area = ['model', 'thinking'].includes(kind) ? modelSettingsArea(h, key) : null;
  return h.handles.findLast(handle => handle.kind === kind && !handle.disposed && (!area || area.contains(handle.container)));
};
const savedSettings = h => h.calls.filter(([operation]) => operation === 'save-settings');
const fileButtonLabel = 'Generate from file…';
const buttonNamed = (root, label) => [...root.querySelectorAll('button')].find(button => (button.getAttribute('aria-label') || button.textContent) === label);
function fileInput(h) { const input = h.app.querySelector('input[type=file]'); assert.ok(input, 'library owns a file chooser'); return input; }
function chooseFiles(h, files) {
  const input = fileInput(h);
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  input.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
}
const uploadedFile = (name = 'Lecture.pdf') => new File(['test document'], name, { type: 'application/pdf' });
const operationCalls = (h, operation) => h.calls.filter(([name]) => name === operation);
function fileBatch(h, patch = {}) {
  h.state.batch = { id: 'file-batch', kind: 'file', sourceId: 'file-source', deckId: 'file-deck', name: 'Lecture.pdf', status: 'completed', chunks: [{ id: 'file-chunk', status: 'applied' }], added: 0, completed: 1, total: 1, failedChunkIds: [], ...patch };
  h.state.revision++; h.notify();
}
function assertModelRows(h, hidden, key) {
  const area = modelSettingsArea(h, key);
  const overrides = area.querySelector('.fc-model-overrides'); assert.ok(overrides); assert.equal(overrides.hidden, hidden);
  for (const name of ['fc-model-row', 'fc-thinking-row']) {
    const row = area.querySelector(`.${name}`); assert.ok(row, `Missing ${name}`); assert.equal(row.hidden, hidden);
    assert.equal(row.parentElement, overrides, 'model and thinking controls share one overrides row');
    assert.equal(row.querySelector('label,.fc-label'), null, 'picker rows add no duplicate labels');
  }
}
function assertPreview(preview) {
  assert.equal(preview.getAttribute('aria-label'), 'Fact one');
  assert.deepEqual([...preview.querySelectorAll('h2')].map(node => node.textContent), ['Fact one']);
  assert.equal(preview.querySelector('h3,.fc-label,.fc-muted'), null, 'no Question/Answer captions or duplicate muted proposition name');
  const card = preview.querySelector('.fc-review-card.fc-preview-card'); assert.ok(card);
  assert.equal(card.children[0].className, 'fc-markdown'); assert.equal(card.children[0].textContent, 'Question **one**?');
  assert.equal(card.children[1].className, 'fc-answer'); assert.equal(card.children[1].querySelector('.fc-markdown').textContent, 'SECRET ANSWER');
  assert.equal(card.children.length, 2);
  assert.equal(card.querySelector('h2,button,[role=alert]'), null);
  assert.equal(preview.querySelector('.fc-review-surface,.fc-review-stage,[data-plugin-initial-focus]'), null, 'preview is not a review surface and owns no initial-focus marker');
  return card;
}
function sharedCards(h) {
  h.state.propositions[0].cues.push({ id: 'c2', question: 'Second cue', answer: 'Second answer' });
  h.state.propositions[0].memberships.push('d2'); h.state.decks[1].propositionIds = ['p1'];
  h.state.revision++; h.notify();
}

test('manual creation uses icon-only plus controls directly left of deck and active-target gears, never cue or archive rows', async () => {
  const h = await setup();
  try {
    openAll(h);
    for (const [id, labels] of [['deck:d1', ['Create card', 'Deck actions']], ['deck:d2', ['Create card', 'Deck actions']], ['deck:d1:p:p1', ['Add cue', 'Proposition actions']], ['deck:d1:p:p1:cue:c1', ['Cue actions']]]) {
      const buttons = [...rowNode(h, id).querySelectorAll('.fc-tree-more button')];
      assert.deepEqual(buttons.map(button => button.getAttribute('aria-label')), labels);
      for (const button of buttons) {
        const handle = h.handles.find(handle => handle.kind === 'button' && !handle.disposed && handle.container.contains(button));
        assert.equal(handle.props.iconOnly, true); assert.equal(handle.props.variant, 'ghost'); assert.equal(handle.props.size, 'icon-sm');
        assert.ok(button.querySelector('svg'), 'creation and settings controls use real icons');
      }
    }
    h.state.propositions[0].archived = true; h.state.revision++; h.notify(); await flush(); openAll(h);
    const archived = rowNode(h, 'archive:p:p1');
    assert.ok(!archived.querySelector('.fc-tree-more'), 'archived targets have neither creation controls nor gears');
  } finally { h.dispose(); }
});

test('deck plus creates a named target and first cue together using the existing Markdown editor layout and reveals the saved card', async () => {
  const h = await setup();
  try {
    click(h, 'Create card', rowNode(h, 'deck:d2'));
    const dialog = document.querySelector('[role=dialog]'); assert.equal(dialog.getAttribute('aria-label'), 'Create card');
    assert.deepEqual([...dialog.querySelectorAll('.fc-label')].map(node => node.textContent), ['Name', 'Question', 'Answer']);
    assert.deepEqual([...dialog.querySelectorAll('.fc-editor textarea')].map(node => node.getAttribute('aria-label')), ['Question', 'Answer']); assert.ok(!dialog.querySelector('select'));
    const [name, question, answer] = cardFields(dialog);
    change(name, 'My handwritten target'); change(question, 'A **question**?'); change(answer, '$x=1$');
    assert.equal(operationCalls(h, 'create-card').length, 0);
    click(h, 'Save', dialog); await flush();
    assert.ok(!document.querySelector('[role=dialog]'));
    const input = operationCalls(h, 'create-card')[0][1];
    assert.equal(input.deckId, 'd2'); assert.equal(input.name, 'My handwritten target'); assert.equal(input.question, 'A **question**?'); assert.equal(input.answer, '$x=1$'); assert.ok(input.requestId);
    const p = h.state.propositions.find(p => p.origin === 'manual'); assert.ok(p);
    assert.ok(row(h, 'deck:d2').disclosure.expanded); assert.ok(row(h, `deck:d2:p:${p.id}`).disclosure.expanded);
    assert.ok(rowNode(h, `deck:d2:p:${p.id}:cue:${p.cues[0].id}`));
    assert.equal(operationCalls(h, 'preflight').length, 0); assert.equal(operationCalls(h, 'start-generation').length, 0); assert.equal(h.conversions.length, 0);
    select(h, `deck:d2:p:${p.id}:cue:${p.cues[0].id}`); click(h, 'Practice selected'); await flush();
    assert.ok(surfaceRoot(h).querySelector('.fc-review-card').textContent.includes('A **question**?'));
    click(h, 'Reveal answer', surfaceRoot(h)); await flush();
    assert.ok(surfaceRoot(h).querySelector('.fc-answer').textContent.includes('$x=1$'));
  } finally { h.dispose(); }
});

test('target plus adds only a question and answer, preserving the target and showing shared cues in both memberships', async () => {
  const h = await setup();
  try {
    sharedCards(h); await flush(); openAll(h);
    const before = structuredClone(h.state.propositions[0]);
    click(h, 'Add cue', rowNode(h, 'deck:d2:p:p1'));
    const dialog = document.querySelector('[role=dialog]'); assert.equal(dialog.getAttribute('aria-label'), 'Add cue');
    assert.deepEqual([...dialog.querySelectorAll('.fc-label')].map(node => node.textContent), ['Question', 'Answer']);
    const [question, answer] = dialog.querySelectorAll('textarea'); change(question, 'Another question'); change(answer, 'Another answer');
    click(h, 'Save', dialog); await flush();
    const input = operationCalls(h, 'create-cue')[0][1]; assert.equal(input.propositionId, 'p1'); assert.equal(input.name, undefined); assert.ok(input.requestId);
    const p = h.state.propositions[0]; assert.equal(p.cues.length, before.cues.length + 1);
    for (const key of ['id', 'name', 'memberships', 'schedule']) assert.deepEqual(p[key], before[key]);
    for (const deck of ['d1', 'd2']) assert.ok(rowNode(h, `deck:${deck}:p:p1:cue:${p.cues.at(-1).id}`));
  } finally { h.dispose(); }
});

test('manual editor cancellation creates nothing and rejected blank saves retain editable fields', async () => {
  const h = await setup();
  try {
    click(h, 'Create card', rowNode(h, 'deck:d2')); let dialog = document.querySelector('[role=dialog]');
    click(h, 'Cancel', dialog); await flush(); assert.equal(operationCalls(h, 'create-card').length, 0);
    click(h, 'Create card', rowNode(h, 'deck:d2')); dialog = document.querySelector('[role=dialog]');
    const fields = cardFields(dialog); change(fields[0], 'Keep my draft');
    click(h, 'Save', dialog); await flush();
    assert.ok(dialog.querySelector('[role=alert]').textContent.includes('blank')); assert.equal(fields[0].value, 'Keep my draft');
    assert.equal(h.state.propositions.length, 1); assert.equal(h.state.decks[1].propositionIds.length, 0);
    change(fields[1], 'Question'); change(fields[2], 'Answer'); click(h, 'Save', dialog); await flush();
    assert.equal(h.state.propositions.length, 2); assert.ok(!document.querySelector('[role=dialog]'));
  } finally { h.dispose(); }
});

test('manual save retries reuse their request ID after a lost accepted response and create only one target', async () => {
  const h = await setup();
  try {
    const call = h.ctx.call; let loseResponse = true;
    h.ctx.call = async (operation, input) => {
      const result = await call(operation, input);
      if (operation === 'create-card' && loseResponse) { loseResponse = false; throw new Error('Synthetic lost response'); }
      return result;
    };
    click(h, 'Create card', rowNode(h, 'deck:d2')); const dialog = document.querySelector('[role=dialog]');
    const fields = cardFields(dialog); ['Target', 'Question', 'Answer'].forEach((value, i) => change(fields[i], value));
    click(h, 'Save', dialog); await flush();
    assert.equal(h.state.propositions.length, 2); assert.equal(fields[1].value, 'Question'); assert.ok(dialog.querySelector('[role=alert]').textContent.includes('lost response'));
    click(h, 'Save', dialog); await flush();
    const calls = operationCalls(h, 'create-card'); assert.equal(calls.length, 2); assert.equal(calls[0][1].requestId, calls[1][1].requestId);
    assert.equal(h.state.propositions.length, 2); assert.ok(!document.querySelector('[role=dialog]'));
  } finally { h.dispose(); }
});

test('late manual-save responses do not close a newer editor or navigate after their dialog is dismissed', async () => {
  const h = await setup();
  try {
    openAll(h); const pending = deferred(); h.overrides['create-cue'] = () => pending.promise;
    click(h, 'Add cue', rowNode(h, 'deck:d1:p:p1')); const old = document.querySelector('[role=dialog]');
    const [question, answer] = old.querySelectorAll('textarea'); change(question, 'Question'); change(answer, 'Answer'); click(h, 'Save', old); await flush();
    click(h, 'Cancel', old); click(h, 'Create card', rowNode(h, 'deck:d2')); const newer = document.querySelector('[role=dialog]');
    const search = h.app.querySelector('input[type=search]'); search.value = 'preserve search';
    pending.resolve({ state: structuredClone(h.state), propositionId: 'p1', cueId: 'late' }); await flush();
    assert.equal(document.querySelector('[role=dialog]'), newer); assert.equal(newer.getAttribute('aria-label'), 'Create card'); assert.equal(search.value, 'preserve search');
  } finally { h.dispose(); }
});

test('native library, host placements, explicit preflight and no navigation cancellation', async () => {
  const h = await setup();
  try {
    const placement = h.registrations.find(r => r.id === 'open-sidebar');
    assert.equal(placement.location, 'sidebar');
    assert.equal(h.registrations.some(r => r.location === 'graph' || r.id === 'open-graph'), false);
    const action = h.registrations.find(r => r.id === placement.actionId);
    const icon = document.createElement('div'); icon.innerHTML = action.icon;
    assert.ok(icon.querySelector('svg'), 'sidebar action supplies SVG card artwork');
    assert.ok(icon.querySelector('svg path, svg rect, svg polyline'), 'sidebar icon is not an empty SVG');
    for (const id of ['d1', 'd2']) {
      const artwork = rowNode(h, `deck:${id}`).querySelector('.fc-tree-icon path').getAttribute('d');
      assert.ok(artwork.startsWith('M7 4h12'), 'deck rows use the stacked-card back outline, not the old folder');
      assert.ok(artwork.includes('M5 8'), 'deck rows include a separate front card');
    }
    assert.equal(tree(h).props.label, 'Flashcards library');
    assert.equal(tree(h).props.header, 'Name');
    assert.deepEqual(tree(h).props.columns.map(column => column.header), ['Propositions', 'Due', 'New today']);
    assert.deepEqual(row(h, 'deck:d1').cells, { propositions: '1', due: '1', new: '0 / 20' });
    assert.ok(h.app.textContent.includes('Notes'));
    assert.equal(h.markdowns.length, 0, 'collapsed library mounts no card content');
    click(h, 'Pick nodes'); click(h, 'Generate'); await flush();
    assert.equal(h.calls.filter(([op]) => op === 'start-generation').length, 0);
    const confirmation = document.querySelector('[role=dialog]');
    const summary = confirmation.querySelector('.fc-muted');
    assert.equal(summary.textContent, '1 propositions (approximately 123 input tokens)');
    assert.deepEqual([...confirmation.querySelectorAll('.fc-dialog > p:not(.fc-error)')].map(p => p.textContent), [summary.textContent], 'one muted summary paragraph, no separate token or cost-warning line');
    assert.equal(/chunks?|Test model|preserving|Work continues|may incur costs| · /i.test(confirmation.textContent), false);
    click(h, 'Start', confirmation); await flush();
    assert.equal(h.calls.filter(([op]) => op === 'start-generation').length, 1);
    h.unmount(); h.notify(); h.resync(); await flush();
    assert.equal(h.calls.filter(([op]) => op === 'cancel-generation').length, 0);
    const reads = h.calls.filter(([op]) => op === 'get-state').length;
    h.notify(); await flush(); assert.equal(h.calls.filter(([op]) => op === 'get-state').length, reads);
  } finally { h.dispose(); }
});

test('deck panel groups search, Create deck, selection and tree separately from generation', async () => {
  const h = await setup();
  try {
    const toolbar = h.app.querySelector('.fc-toolbar'), panel = h.app.querySelector('section.fc-deck-panel');
    assert.ok(panel);
    assert.deepEqual([...toolbar.querySelectorAll('button')].map(button => button.textContent).sort(), ['Pick nodes', 'Generate', fileButtonLabel].sort());
    assert.equal(toolbar.querySelector('input[type=search]'), null);
    const deckToolbar = panel.querySelector('.fc-deck-toolbar'); assert.ok(deckToolbar);
    assert.equal(deckToolbar.querySelector('input[type=search]'), h.app.querySelector('input[type=search]'));
    assert.deepEqual([...deckToolbar.querySelectorAll('button')].map(button => button.textContent), ['Create deck']);
    assert.ok(panel.contains(h.app.querySelector('.fc-selection-actions')));
    assert.ok(panel.contains(tree(h).container));
    assert.equal(panel.contains(toolbar), false);
  } finally { h.dispose(); }
});

test('file chooser is independent of graph selection, single-file unrestricted and cancellation never starts conversion', async () => {
  const h = await setup();
  try {
    const button = buttonNamed(h.app, fileButtonLabel); assert.ok(button); assert.equal(button.disabled, false);
    assert.equal(buttonNamed(h.app, 'Generate').disabled, true);
    const input = fileInput(h); assert.ok(input.hidden || input.closest('[hidden]'));
    assert.equal(input.hasAttribute('multiple'), false); assert.equal(input.getAttribute('accept') || '', '');
    let openings = 0; input.addEventListener('click', () => openings++);
    click(h, fileButtonLabel); assert.equal(openings, 1);
    input.dispatchEvent(new document.defaultView.Event('cancel')); chooseFiles(h, []); await flush();
    assert.equal(h.conversions.length, 0); assert.equal(operationCalls(h, 'preflight-file').length, 0);
    assert.equal(operationCalls(h, 'start-generation').length, 0); assert.equal(button.disabled, false);
    click(h, fileButtonLabel); assert.equal(openings, 2, 'cancelled chooser can be reopened immediately');
  } finally { h.dispose(); }
});

test('older hosts without file conversion or side questions still support graph generation and ratings', async () => {
  const h = await setup(h => { delete h.ctx.documents; delete h.ctx.ui.openSideQuestion; });
  try {
    const fileButton = buttonNamed(h.app, fileButtonLabel); assert.ok(fileButton); assert.ok(fileButton.disabled);
    assert.match(`${fileButton.title} ${h.app.textContent}`, /update LearnHarness/i);
    click(h, 'Pick nodes'); click(h, 'Generate'); await flush();
    assert.equal(operationCalls(h, 'preflight').length, 1); assert.equal(operationCalls(h, 'preflight-file').length, 0);
    click(h, 'Cancel', document.querySelector('[role=dialog]'));
    click(h, 'Review', rowNode(h, 'deck:d1')); await flush();
    assert.equal(operationCalls(h, 'next-review').length, 1);
    const surface = surfaceRoot(h);
    click(h, 'Reveal answer', surface); await flush();
    assert.equal(buttonNamed(surface, 'Ask a side question'), undefined);
    key(surface.querySelector('.fc-review-surface'), '3'); await flush();
    assert.equal(operationCalls(h, 'rate-review').length, 1);
  } finally { h.dispose(); }
});

test('the Library history dialog offers keyboard access to question buttons and hands a deleted card off to a page-owned window', async () => {
  const h = await setup(h => {
    h.overrides['list-side-question-history'] = () => [
      { conversationId: 'recent', target: 'Current card', question: 'How?', createdAt: '2027-01-02T10:00:00Z' },
      { conversationId: 'old', target: 'Former card', question: 'Why?', createdAt: '2027-01-01T10:00:00Z', cardDeleted: true },
    ];
    h.overrides['open-side-question-history'] = () => ({ ok: true });
    h.overrides['get-side-question'] = ({ conversationId }) => ({ conversationId, messages: [{ role: 'user', text: 'Why?' }, { role: 'assistant', text: 'Because.' }] });
    const open = h.ctx.ui.openSideQuestion;
    h.ctx.ui.openSideQuestion = (anchor, ...args) => {
      assert.equal(document.querySelector('[role=dialog]'), null, 'the modal has fully closed before opening the window');
      return Object.assign(open(anchor, ...args), { anchor, dockable: args[1].dockable });
    };
  });
  try {
    const footer = h.app.querySelector('footer.fc-side-history');
    assert.equal(footer.previousElementSibling.className, 'fc-dashboard-slot');
    assert.equal(footer.textContent, 'Side question history');
    assert.equal(document.querySelector('[role=dialog]'), null);
    assert.equal(operationCalls(h, 'list-side-question-history').length, 0);
    click(h, 'Side question history', footer); await flush();
    const dialog = document.querySelector('[role=dialog]');
    assert.equal(dialog.getAttribute('aria-label'), 'Side question history');
    const history = picker(h, 'tree').props;
    assert.equal(history.header, 'Question');
    assert.deepEqual(history.columns.map(column => column.header), ['Date']);
    assert.deepEqual(history.rows.map(row => row.key), ['recent', 'old']);
    assert.ok(history.rows.every(row => !row.selection && !row.disclosure && row.cells.date));
    assert.match(dialog.textContent, /Former card · Card deleted/);
    const heading = dialog.querySelector('h2'), questions = [...dialog.querySelectorAll('button.fc-tree-label')];
    let focused = heading;
    for (const question of questions) question.focus = () => { focused = question; };
    assert.equal(key(focused, 'ArrowDown').defaultPrevented, true);
    assert.equal(focused.textContent, 'How?', 'Down from the modal heading focuses the first question button');
    assert.equal(key(focused, 'ArrowDown').defaultPrevented, true);
    assert.equal(focused.textContent, 'Why?', 'Down in the list focuses the next button, not its row wrapper');
    assert.equal(key(focused, 'Home').defaultPrevented, true);
    assert.equal(focused.textContent, 'How?');
    assert.equal(key(focused, 'End').defaultPrevented, true);
    assert.equal(focused.textContent, 'Why?');
    for (const nativeKey of ['Enter', ' ', 'Escape']) assert.equal(key(focused, nativeKey).defaultPrevented, false);
    // Linkedom doesn't synthesize a click for native keyboard activation.
    // The host can dispose the content before the page regains eligibility.
    h.app.setAttribute('aria-hidden', 'true');
    focused.click(); await flush();
    assert.equal(document.querySelector('[role=dialog]'), null);
    assert.equal(operationCalls(h, 'open-side-question-history').length, 0);
    h.app.removeAttribute('aria-hidden'); await flush();
    const window = picker(h, 'side-question');
    assert.equal(window.anchor, footer);
    assert.equal(window.dockable, true);
    assert.deepEqual(window.props.messages.map(message => message.text), ['Why?', 'Because.']);
    const [[, opening]] = operationCalls(h, 'open-side-question-history');
    assert.equal(opening.conversationId, 'old');
    assert.deepEqual(operationCalls(h, 'get-side-question'), [['get-side-question', opening]]);
    assert.equal(window.props.readOnlyReason, undefined);
    assert.equal(operationCalls(h, 'ask-side-question').length, 0, 'opening history never sends a question');
    h.unmount();
    assert.equal(window.disposed, true, 'the window is owned by the Library, not the dismissed dialog');
  } finally { h.dispose(); }
});

test('file loading disables both generation routes through refreshes, then recovers from conversion errors without agent work', async () => {
  const wait = deferred(), h = await setup(h => { h.overrides.toMarkdown = () => wait.promise; });
  try {
    const file = uploadedFile(); chooseFiles(h, [file]); await flush();
    assert.equal(h.conversions.length, 1); assert.equal(h.conversions[0].file, file);
    assert.ok(h.conversions[0].signal instanceof AbortSignal); assert.equal(h.conversions[0].signal.aborted, false);
    click(h, 'Pick nodes'); h.notify(); await flush();
    assert.ok(buttonNamed(h.app, fileButtonLabel).disabled); assert.ok(buttonNamed(h.app, 'Generate').disabled);
    wait.reject(new Error('This document format is not supported')); await flush();
    assert.ok(h.app.querySelector('[role=alert]').textContent.includes('This document format is not supported'));
    assert.equal(buttonNamed(h.app, fileButtonLabel).disabled, false); assert.equal(buttonNamed(h.app, 'Generate').disabled, false);
    assert.equal(operationCalls(h, 'preflight-file').length, 0); assert.equal(operationCalls(h, 'start-generation').length, 0);
    assert.equal(document.querySelector('[role=dialog]'), null);
  } finally { h.dispose(); }
});

test('file conversion rejects multiple files before host conversion and remains reusable', async () => {
  const h = await setup();
  try {
    chooseFiles(h, [uploadedFile('One.pdf'), uploadedFile('Two.pdf')]); await flush();
    assert.equal(h.conversions.length, 0); assert.equal(operationCalls(h, 'preflight-file').length, 0);
    assert.match(h.app.querySelector('[role=alert]').textContent, /one|single|1.*file/i);
    assert.equal(buttonNamed(h.app, fileButtonLabel).disabled, false);
    chooseFiles(h, [uploadedFile()]); await flush(); assert.equal(h.conversions.length, 1);
  } finally { h.dispose(); }
});

test('file confirmation uses exact converted Markdown, filename, notices and tokens; generation starts only after explicit confirmation', async () => {
  const markdown = '# Exact converted Markdown\r\n\r\nA local fact.\n';
  const notices = ['Some images could not be extracted.', '<img src=x onerror=alert(1)>'];
  const h = await setup(h => { h.overrides.toMarkdown = async file => ({ name: file.name, markdown, notices }); });
  try {
    const file = uploadedFile(); chooseFiles(h, [file]); await flush();
    assert.deepEqual(operationCalls(h, 'preflight-file').map(([, input]) => input), [{ name: file.name, markdown }]);
    assert.equal(operationCalls(h, 'preflight').length, 0); assert.equal(operationCalls(h, 'start-generation').length, 0);
    const confirmation = document.querySelector('[role=dialog]'); assert.ok(confirmation);
    assert.equal(confirmation.getAttribute('aria-label'), 'Generate flashcards');
    const summary = confirmation.querySelector('.fc-file-name');
    assert.equal(summary.textContent, `${file.name} (approximately 321 input tokens)`);
    assert.ok(summary.classList.contains('fc-muted'), 'file summary uses the same muted body style as graph generation');
    const paragraphs = [...confirmation.querySelectorAll('.fc-dialog > p:not(.fc-error)')];
    assert.deepEqual(paragraphs.map(p => p.textContent), [summary.textContent, ...notices], 'filename and tokens share one paragraph; notices remain below it');
    assert.ok(paragraphs.every(p => p.classList.contains('fc-muted')));
    assert.equal(confirmation.querySelector('img'), null, 'conversion notices are plain text');
    assert.equal(/propositions|chunks|Test file model|may incur costs/.test(confirmation.textContent), false);
    click(h, 'Start', confirmation); await flush();
    const starts = operationCalls(h, 'start-generation'); assert.equal(starts.length, 1);
    assert.equal(starts[0][1].preflightId, 'pf-file'); assert.match(starts[0][1].requestId, /\S+/);
    assert.equal(Object.keys(starts[0][1]).sort().join(','), 'preflightId,requestId');
    assert.ok(h.app.textContent.includes('Lecture.pdf'), 'accepted file deck is published even before workers produce cards');
    assert.equal(h.conversions.length, 1);
  } finally { h.dispose(); }
});

test('cancelled file confirmation performs no generation and permits selecting the same file again', async () => {
  const h = await setup();
  try {
    const file = uploadedFile(); chooseFiles(h, [file]); await flush();
    click(h, 'Cancel', document.querySelector('[role=dialog]')); await flush();
    assert.equal(operationCalls(h, 'start-generation').length, 0);
    assert.equal(fileInput(h).value, '');
    chooseFiles(h, [file]); await flush();
    assert.equal(h.conversions.length, 2); assert.equal(operationCalls(h, 'preflight-file').length, 2);
    assert.ok(document.querySelector('[role=dialog]'));
  } finally { h.dispose(); }
});

test('duplicate files reopen and reveal the existing deck, clearing search without confirmation or regeneration', async () => {
  const h = await setup(h => {
    Object.assign(h.state.decks[1], { sourceId: 'file-source', name: 'Lecture.pdf', propositionIds: ['p1'] });
    h.state.propositions[0].memberships.push('d2');
    h.overrides['preflight-file'] = async () => ({ existingSourceId: 'file-source', name: 'Lecture.pdf' });
  });
  try {
    const search = h.app.querySelector('input[type=search]'); change(search, 'No matching deck');
    chooseFiles(h, [uploadedFile()]); await flush();
    assert.deepEqual(operationCalls(h, 'open-file-deck').map(([, input]) => input), [{ sourceId: 'file-source' }]);
    assert.equal(search.value, ''); assert.equal(row(h, 'deck:d2').disclosure.expanded, true);
    assert.ok(rowNode(h, 'deck:d2:p:p1'));
    assert.equal(operationCalls(h, 'start-generation').length, 0); assert.equal(document.querySelector('[role=dialog]'), null);
  } finally { h.dispose(); }
});

test('file chunk failures use file retry preflight, with zero-card feedback distinct from successful and graph completions', async () => {
  const h = await setup();
  try {
    fileBatch(h, { status: 'partial', chunks: [{ id: 'file-chunk', status: 'failed', error: 'Chunk failed' }], failedChunkIds: ['file-chunk'] }); await flush();
    click(h, 'Retry failed…'); await flush();
    assert.deepEqual(operationCalls(h, 'preflight-file-retry').map(([, input]) => input), [{ batchId: 'file-batch' }]);
    assert.equal(operationCalls(h, 'preflight').length, 0); assert.equal(h.conversions.length, 0);
    const confirmation = document.querySelector('[role=dialog]'); assert.ok(confirmation.textContent.includes('Lecture.pdf'));
    click(h, 'Start', confirmation); await flush();
    assert.equal(operationCalls(h, 'start-generation').at(-1)[1].preflightId, 'pf-file-retry');
    fileBatch(h); await flush();
    const zero = h.app.querySelector('.fc-batch'); assert.ok(zero, 'completed zero-card file keeps a clear result panel');
    assert.match(zero.textContent, /no (?:new )?(?:flashcards|cards|cues)|(?:zero|0) (?:flashcards|cards|cues) (?:were )?generated/i);
    assert.ok(h.app.textContent.includes('Lecture.pdf'));
    fileBatch(h, { added: 2 }); await flush(); assert.equal(h.app.querySelector('.fc-batch'), null);
    fileBatch(h, { kind: 'graph', failedTargetIds: [] }); await flush(); assert.equal(h.app.querySelector('.fc-batch'), null);
  } finally { h.dispose(); }
});

test('file lifecycle aborts conversion and suppresses late conversion/preflight/start results without cancelling accepted work', async () => {
  for (const boundary of ['conversion', 'preflight', 'start']) {
    const wait = deferred();
    const h = await setup(h => {
      if (boundary === 'conversion') h.overrides.toMarkdown = () => wait.promise;
      else h.overrides[boundary === 'preflight' ? 'preflight-file' : 'start-generation'] = () => wait.promise;
    });
    try {
      chooseFiles(h, [uploadedFile()]); await flush();
      if (boundary === 'start') { click(h, 'Start', document.querySelector('[role=dialog]')); await flush(); }
      const conversionSignal = h.conversions[0].signal; h.unmount(); assert.equal(conversionSignal.aborted, true);
      if (boundary === 'conversion') wait.resolve({ name: 'Late.pdf', markdown: 'LATE MARKDOWN', notices: [] });
      else if (boundary === 'preflight') wait.resolve({ id: 'late-pf', kind: 'file', name: 'Late.pdf', estimatedTokens: 999 });
      else { const late = structuredClone(h.state); late.revision += 100; late.decks[0].name = 'LATE ACCEPTED'; wait.resolve(late); }
      await flush();
      assert.equal(document.querySelector('[role=dialog]'), null); assert.equal(h.app.querySelector('input[type=file]'), null);
      assert.equal(operationCalls(h, 'cancel-generation').length, 0);
      if (boundary === 'conversion') assert.equal(operationCalls(h, 'preflight-file').length, 0);
      if (boundary !== 'start') assert.equal(operationCalls(h, 'start-generation').length, 0);
      h.mount(); await flush(); assert.equal(h.app.textContent.includes('LATE ACCEPTED'), false);
    } finally { h.dispose(); }
  }
});

test('context actions stay visible with stable handles, switch between all/selected, and group count plus Clear on the right', async () => {
  const h = await setup();
  try {
    const actions = h.app.querySelector('.fc-selection-actions');
    const controls = h.handles.filter(handle => handle.kind === 'button' && actions.contains(handle.container));
    assert.equal(controls.length, 3, 'exactly two context actions and Clear');
    const [review, practice, clear] = controls;
    const labels = () => [...actions.querySelectorAll('button')].map(button => button.getAttribute('aria-label') || button.textContent);
    const assertStable = () => {
      assert.equal(actions.hidden, false); assert.ok(actions.isConnected);
      assert.deepEqual(h.handles.filter(handle => handle.kind === 'button' && handle.props.label !== 'Delete selected' && actions.contains(handle.container)), controls);
      assert.ok(controls.every(handle => !handle.disposed));
    };
    assertStable(); assert.deepEqual(labels(), ['Review all', 'Practice all', 'Clear']);
    assert.equal(review.props.disabled, false); assert.equal(practice.props.disabled, false); assert.equal(clear.props.disabled, true);
    const count = [...actions.querySelectorAll('span')].find(node => node.textContent === '0 selected'); assert.ok(count);
    assert.equal(count.parentElement, clear.container.parentElement, 'count and Clear share a right-hand group');
    assert.equal(count.parentElement, actions.querySelector('.fc-selection-summary'));
    const scopeActions = actions.querySelector('.fc-scope-actions');
    assert.ok(scopeActions.contains(review.container)); assert.ok(scopeActions.contains(practice.container));
    assert.equal(scopeActions.compareDocumentPosition(count.parentElement) & 4, 4);
    assert.notEqual(count.parentElement, actions); assert.equal(count.parentElement.contains(review.container), false);
    select(h, 'deck:d1');
    assertStable(); assert.deepEqual(labels(), ['Review selected', 'Practice selected', 'Delete selected', 'Clear']);
    assert.equal(count.textContent, '1 selected'); assert.equal(clear.props.disabled, false);
    assert.equal(review.props.disabled, false); assert.equal(practice.props.disabled, false);
    assert.equal([...actions.querySelectorAll('button')].some(node => /^(Review|Practice) all$/.test(node.textContent)), false);
    h.state.revision++; h.notify(); await flush(); assertStable();
    change(h.app.querySelector('input[type=search]'), 'does not match anything'); assertStable();
    assert.equal(count.textContent, '1 selected', 'search does not discard hidden selections');
    click(h, 'Clear'); await flush(); assertStable(); assert.deepEqual(labels(), ['Review all', 'Practice all', 'Clear']);
    assert.equal(count.textContent, '0 selected'); assert.equal(clear.props.disabled, true);
    change(h.app.querySelector('input[type=search]'), '');
    select(h, 'deck:d2'); assertStable(); assert.deepEqual(labels(), ['Review selected', 'Practice selected', 'Delete selected', 'Clear']);
    assert.equal(count.textContent, '1 selected'); assert.equal(review.props.disabled, true); assert.equal(practice.props.disabled, true);
    assert.equal(clear.props.disabled, false);
    const calls = h.calls.length; actions.querySelectorAll('button')[0].click(); actions.querySelectorAll('button')[1].click(); await flush();
    assert.equal(h.calls.length, calls, 'empty selected branches never widen to all');
    click(h, 'Clear'); assertStable(); assert.equal(review.props.disabled, false); assert.equal(practice.props.disabled, false);
  } finally { h.dispose(); }
});

test('empty or archived-only libraries disable Practice all but leave Review all and the visible empty selection row available', async () => {
  const h = await setup();
  try {
    h.state.propositions[0].archived = true; h.state.revision++; h.notify(); await flush();
    const actions = h.app.querySelector('.fc-selection-actions');
    const find = label => [...actions.querySelectorAll('button')].find(node => node.textContent === label);
    assert.equal(actions.hidden, false); assert.equal(find('Review all').disabled, false); assert.equal(find('Practice all').disabled, true); assert.equal(find('Clear').disabled, true);
    h.state.propositions = []; h.state.revision++; h.notify(); await flush();
    assert.equal(find('Practice all').disabled, true); assert.equal(find('Review all').disabled, false);
    h.overrides['next-review'] = async () => ({ ticket: null, remaining: 0 });
    click(h, 'Review all'); await flush();
    assert.deepEqual(h.calls.findLast(([op]) => op === 'next-review')[1], {});
    assert.ok(surfaceRoot(h).textContent.includes('No cards due in this selection.'));
    closeSurface(h); select(h, 'deck:d1');
    assert.equal(find('Review selected').disabled, true); assert.equal(find('Practice selected').disabled, true);
    click(h, 'Clear'); assert.equal(find('Practice all').disabled, true);
  } finally { h.dispose(); }
});

test('library-wide dashboard follows the deck panel and updates independently of tree search and selection', async () => {
  const h = await setup();
  try {
    const panel = h.app.querySelector('.fc-deck-panel'), dashboard = h.app.querySelector('.fc-dashboard');
    assert.ok(dashboard); assert.equal(panel.contains(dashboard), false);
    assert.equal(panel.compareDocumentPosition(dashboard) & 4, 4);
    assert.equal(dashboard.getAttribute('aria-label'), 'Spaced repetition');
    assert.equal(dashboard.querySelector('[data-state=review] strong').textContent, '1');
    assert.equal(dashboard.querySelectorAll('svg[role=img]').length, 2);
    const before = dashboard.textContent;
    change(h.app.querySelector('input[type=search]'), 'No matching cards');
    assert.equal(dashboard.textContent, before, 'tree search does not scope the dashboard');
    h.state.statistics.states.new = 3; h.state.statistics.activity.at(-1).count = 5; h.state.revision++; h.notify(); await flush();
    assert.equal(h.app.querySelector('.fc-dashboard'), dashboard);
    assert.equal(dashboard.querySelector('[data-state=new] strong').textContent, '3');
    assert.ok(dashboard.querySelectorAll('svg')[1].getAttribute('aria-label').includes('Today: 5'));
    h.unmount(); assert.equal(dashboard.isConnected, false);
  } finally { h.dispose(); }
});

test('deck practice is a once-through read-only snapshot with reveal gating and no review RPCs', async () => {
  const h = await setup();
  try {
    sharedCards(h); await flush();
    const before = JSON.stringify(h.state), calls = h.calls.length;
    menu(h, 'deck:d1');
    assert.equal(document.querySelector('[role=menu]').textContent.includes('Practice anytime'), false, 'practice belongs in the scope toolbar, not the gear menu');
    document.querySelector('[role=menu]').remove();
    select(h, 'deck:d1'); click(h, 'Practice selected'); await flush();
    const stage = surfaceRoot(h).querySelector('.fc-review-stage');
    assertInitialRegion(stage, 'Flashcard practice');
    const title = stage.querySelector('h2'), footer = stage.querySelector('.fc-review-footer'), bottom = stage.querySelector('.fc-review-bottom');
    assert.equal(title.textContent, ''); assert.equal(title.hidden, true);
    assert.equal(bottom.previousElementSibling, stage.querySelector('.fc-review-card')); assert.equal(bottom.nextElementSibling, footer);
    const note = surfaceRoot(h).querySelector('.fc-practice-note');
    assert.equal(note.textContent, 'Practice mode does not change your review schedule.');
    assert.equal(stage.contains(note), false); assert.equal(bottom.contains(note), false);
    assert.equal(note.previousElementSibling, stage);
    assert.equal(bottom.querySelector('.fc-review-remaining').textContent, '1 card remaining');
    assert.equal(footer.querySelector('.fc-practice-note, .fc-review-remaining'), null);
    const reveal = h.handles.findLast(handle => handle.kind === 'button' && !handle.disposed && handle.props.label === 'Reveal answer');
    assert.equal(reveal.props.variant, 'outline');
    assert.deepEqual([...footer.querySelectorAll('.fc-shortcut')].map(node => node.textContent), ['Space']);
    assert.equal(stage.querySelector('.fc-review-card').textContent, 'Question **one**?');
    assert.equal(stage.querySelector('.fc-answer').textContent, '');
    assert.ok(stage.textContent.includes('1 card remaining'));
    assert.equal(stage.textContent.includes('Practice mode does not change your review schedule.'), false);
    assert.equal([...stage.querySelectorAll('button')].some(b => b.textContent === 'Next'), false);
    click(h, 'Reveal answer', surfaceRoot(h)); await flush();
    assert.equal(stage.querySelector('.fc-answer').textContent, 'SECRET ANSWER');
    assert.equal(stage.querySelector('h2'), title); assert.equal(title.textContent, 'Fact one'); assert.equal(title.hidden, false);
    const next = h.handles.findLast(handle => handle.kind === 'button' && !handle.disposed && handle.props.label === 'Next');
    assert.equal(next.props.variant, 'outline');
    assert.deepEqual([...footer.querySelectorAll('.fc-shortcut')].map(node => node.textContent), ['Space']);
    assert.equal(key(stage, ' ', { code: 'Space' }).defaultPrevented, true); await flush();
    assert.equal(stage.querySelector('h2'), title); assert.equal(title.textContent, ''); assert.equal(title.hidden, true);
    assert.equal(stage.querySelector('.fc-review-card').textContent, 'Second cue');
    assert.ok(stage.textContent.includes('0 cards remaining'));
    click(h, 'Reveal answer', surfaceRoot(h)); click(h, 'Next', surfaceRoot(h)); await flush();
    assert.ok(stage.textContent.includes('Practice complete.'));
    assert.equal(title.textContent, ''); assert.equal(title.hidden, true);
    assert.equal(surfaceRoot(h).querySelector('.fc-practice-note'), note);
    assert.equal(note.textContent, 'Practice mode does not change your review schedule.');
    assert.equal(stage.contains(note), false);
    assert.equal(footer.querySelector('.fc-practice-note'), null);
    assert.equal(h.calls.length, calls, 'practice makes no backend calls, even for reveal/completion');
    assert.equal(JSON.stringify(h.state), before, 'no schedules, history or daily counts change');
  } finally { h.dispose(); }
});

test('Practice selected uses exactly selected cues; Practice all deduplicates shared cues and ignores archived/deleted ones', async () => {
  const h = await setup();
  try {
    sharedCards(h);
    h.state.propositions[0].cues.push({ id: 'deleted', question: 'Deleted cue', answer: 'Deleted answer', deleted: true });
    h.state.propositions.push({ id: 'archived', name: 'Old', archived: true, cues: [{ id: 'old', question: 'Archived cue', answer: 'Old answer' }] });
    h.state.decks[0].propositionIds.push('archived'); h.state.revision++; h.notify(); await flush(); openAll(h);
    select(h, 'deck:d1:p:p1:cue:c2'); const calls = h.calls.length;
    click(h, 'Practice selected'); await flush();
    assert.equal(surfaceRoot(h).querySelector('.fc-review-card').textContent, 'Second cue');
    assert.ok(surfaceRoot(h).textContent.includes('0 cards remaining'));
    closeSurface(h);
    assert.equal([...h.app.querySelectorAll('button')].some(button => button.textContent === 'Practice all'), false);
    click(h, 'Clear'); click(h, 'Practice all'); await flush();
    assert.equal(surfaceRoot(h).querySelector('.fc-review-card').textContent, 'Question **one**?');
    assert.ok(surfaceRoot(h).textContent.includes('1 card remaining'), 'shared cues appear only once');
    assert.equal(h.calls.length, calls);
    closeSurface(h);
    select(h, 'deck:d2'); click(h, 'Practice selected'); await flush();
    assert.ok(surfaceRoot(h).textContent.includes('1 card remaining'), 'deck selection uses its own membership scope');
  } finally { h.dispose(); }
});

test('practice keeps its opening snapshot across library updates; empty practice scopes remain disabled', async () => {
  const h = await setup();
  try {
    select(h, 'deck:d2');
    const selected = [...h.app.querySelectorAll('button')].find(b => b.textContent === 'Practice selected'); assert.ok(selected.disabled);
    menu(h, 'deck:d2'); assert.equal(document.querySelector('[role=menu]').textContent.includes('Practice anytime'), false);
    document.querySelector('[role=menu]').remove();
    click(h, 'Clear'); select(h, 'deck:d1'); click(h, 'Practice selected'); await flush();
    h.state.propositions[0].cues[0].answer = 'CHANGED AFTER OPEN'; h.state.revision++; h.notify(); await flush();
    click(h, 'Reveal answer', surfaceRoot(h)); await flush();
    assert.equal(surfaceRoot(h).querySelector('.fc-answer').textContent, 'SECRET ANSWER');
    closeSurface(h); click(h, 'Practice selected'); click(h, 'Reveal answer', surfaceRoot(h)); await flush();
    assert.equal(surfaceRoot(h).querySelector('.fc-answer').textContent, 'CHANGED AFTER OPEN');
  } finally { h.dispose(); }
});

test('successful generation clears its banner while active progress, cancellation and failures remain', async () => {
  const h = await setup();
  try {
    const batch = { id: 'b1', status: 'completed', chunks: [{ id: 'chunk1', status: 'applied', targetIds: ['p1'] }], completed: 1, total: 1, added: 2, failedTargetIds: [] };
    const publishBatch = async value => { h.state.batch = value; h.state.revision++; h.notify(); await flush(); };
    await publishBatch(batch);
    assert.equal(h.app.querySelector('.fc-batch'), null, 'successful completed batch has no banner');
    for (const status of ['running', 'pending', 'queued', 'cancelling']) {
      await publishBatch({ ...batch, status, completed: 0, chunks: [{ ...batch.chunks[0], status: 'running' }] });
      const panel = h.app.querySelector('.fc-batch'); assert.ok(panel);
      assert.ok(panel.textContent.includes(status)); assert.ok(panel.textContent.includes('0/1'));
      assert.ok([...panel.querySelectorAll('button')].some(button => button.textContent === 'Cancel generation'));
    }
    await publishBatch({ ...batch, status: 'partial', failedTargetIds: ['p1'], chunks: [{ ...batch.chunks[0], status: 'failed', error: 'Worker failed' }] });
    let panel = h.app.querySelector('.fc-batch'); assert.ok(panel.textContent.includes('Worker failed'));
    assert.ok([...panel.querySelectorAll('button')].some(button => button.textContent === 'Retry failed…'));
    await publishBatch({ ...batch, error: 'Disk write failed' });
    panel = h.app.querySelector('.fc-batch'); assert.ok(panel.textContent.includes('Disk write failed'));
    assert.ok([...panel.querySelectorAll('button')].some(button => button.textContent === 'Retry saving'));
    await publishBatch({ ...batch, chunks: [{ ...batch.chunks[0], error: 'Unresolved chunk error' }] });
    assert.ok(h.app.querySelector('.fc-batch').textContent.includes('Unresolved chunk error'));
    await publishBatch(batch); assert.equal(h.app.querySelector('.fc-batch'), null);
  } finally { h.dispose(); }
});

test('selection cascades to leaves, synchronizes shared cues and produces exact review scope', async () => {
  const h = await setup();
  try {
    sharedCards(h); await flush(); openAll(h);
    const actions = h.app.querySelector('.fc-selection-actions'); assert.equal(actions.hidden, false);
    assert.equal(actions.compareDocumentPosition(tree(h).container) & 4, 4, 'selection actions precede the tree');
    select(h, 'deck:d1:p:p1:cue:c1');
    assert.equal(actions.hidden, false);
    for (const deck of ['d1', 'd2']) {
      assert.equal(row(h, `deck:${deck}:p:p1:cue:c1`).selection.checked, true);
      assert.equal(row(h, `deck:${deck}:p:p1:cue:c2`).selection.checked, false);
      assert.equal(row(h, `deck:${deck}:p:p1`).selection.indeterminate, true);
      assert.equal(row(h, `deck:${deck}`).selection.indeterminate, true);
      assert.equal(rowNode(h, `deck:${deck}:p:p1:cue:c1`).querySelector('input[type=checkbox]').checked, true);
    }
    click(h, 'Review selected'); await flush();
    assert.deepEqual(h.calls.findLast(([op]) => op === 'next-review')[1], { propositionIds: ['p1'], cueIds: ['c1'] });
    closeSurface(h);
    select(h, 'deck:d2:p:p1');
    assert.equal(row(h, 'deck:d1').selection.checked, true);
    assert.equal(row(h, 'deck:d1').selection.indeterminate, false);
    select(h, 'deck:d1', false);
    assert.equal(row(h, 'deck:d2:p:p1:cue:c2').selection.checked, false);
    assert.equal(actions.hidden, false);
    select(h, 'deck:d1'); click(h, 'Clear'); await flush(); assert.equal(actions.hidden, false);
    assert.equal(row(h, 'deck:d2').selection.checked, false);
    select(h, 'deck:d1'); click(h, 'Clear'); click(h, 'Review all'); await flush();
    assert.deepEqual(h.calls.findLast(([op]) => op === 'next-review')[1], {});
  } finally { h.dispose(); }
});

test('empty branches can be selected but cannot start a selected-cue review', async () => {
  const h = await setup();
  try {
    select(h, 'deck:d2');
    assert.equal(h.app.querySelector('.fc-selection-actions').hidden, false);
    const review = [...h.app.querySelectorAll('button')].find(button => button.textContent === 'Review selected');
    assert.ok(review.disabled); assert.equal(h.calls.some(([op]) => op === 'next-review'), false);
    click(h, 'Clear'); assert.equal(h.app.querySelector('.fc-selection-actions').hidden, false);
  } finally { h.dispose(); }
});

test('scheduled review marks visible content before its RPC and keeps its heading empty until answer reveal', async () => {
  const h = await setup();
  try {
    const next = deferred(); let called = false;
    h.overrides['next-review'] = () => {
      called = true;
      const stage = surfaceRoot(h).querySelector('.fc-review-stage');
      assertInitialRegion(stage, 'Flashcard review');
      assert.equal(stage.querySelector('h2').textContent, ''); assert.equal(stage.querySelector('h2').hidden, true);
      return next.promise;
    };
    click(h, 'Review', rowNode(h, 'deck:d1')); assert.equal(called, true);
    const stage = surfaceRoot(h).querySelector('.fc-review-stage'), title = stage.querySelector('h2');
    assert.ok(stage.textContent.includes('Loading next card…'));
    next.resolve({ ticket: { id: 't1', question: 'Question **one**?', propositionName: 'Fact one' }, remaining: 1 }); await flush();
    assert.equal(stage.querySelector('h2'), title); assert.equal(title.textContent, ''); assert.equal(title.hidden, true);
    const reveal = deferred(); h.overrides['reveal-review'] = () => reveal.promise;
    click(h, 'Reveal answer', surfaceRoot(h)); await flush();
    assert.equal(title.textContent, ''); assert.equal(title.hidden, true, 'pending reveal does not expose the proposition');
    reveal.resolve({ answer: 'SECRET ANSWER', intervals: { 1: 60000, 2: 300000, 3: 600000, 4: 86400000 } }); await flush();
    assert.equal(stage.querySelector('h2'), title); assert.equal(title.textContent, 'Fact one'); assert.equal(title.hidden, false);
  } finally { h.dispose(); }
});

test('outlined deck Review keeps QA separate from controls and bottom counts; ratings use four custom color palettes', async () => {
  const h = await setup();
  try {
    const inline = h.handles.find(handle => handle.kind === 'button' && handle.props.label === 'Review');
    click(h, 'Review', rowNode(h, 'deck:d1')); await flush();
    assert.deepEqual(h.calls.find(([op]) => op === 'next-review')[1], { deckIds: ['d1'] });
    assert.equal(h.handles.filter(handle => handle.kind === 'surface').length, 1);
    const stage = surfaceRoot(h).querySelector('.fc-review-stage'), title = stage.querySelector('h2'), card = stage.querySelector('.fc-review-card');
    assertInitialRegion(stage, 'Flashcard review');
    assert.equal(title.textContent, ''); assert.equal(title.hidden, true);
    const footer = stage.querySelector('.fc-review-footer'), bottom = stage.querySelector('.fc-review-bottom');
    assert.equal(bottom.previousElementSibling, card); assert.equal(bottom.nextElementSibling, footer);
    assert.equal(footer.contains(bottom), false);
    assert.equal(bottom.querySelector('.fc-review-remaining').textContent, '1 ready');
    assert.equal(footer.querySelector('.fc-review-remaining'), null);
    const reveal = h.handles.findLast(handle => handle.kind === 'button' && !handle.disposed && handle.props.label === 'Reveal answer');
    assert.equal(reveal.props.variant, 'outline');
    assert.deepEqual([...footer.querySelectorAll('.fc-shortcut')].map(node => node.textContent), ['Space']);
    assert.equal(card.contains(title), false); assert.equal(card.querySelector('button, [role=alert], h2'), null);
    assert.equal(card.textContent, 'Question **one**?');
    assert.ok(stage.textContent.includes('1 ready')); assert.equal(card.textContent.includes('ready'), false);
    assert.ok(stage.textContent.includes('Space')); assert.equal(card.textContent.includes('Space'), false);
    assert.equal(h.markdowns.some(item => item.text === 'SECRET ANSWER'), false);
    assert.equal([...surfaceRoot(h).querySelectorAll('button')].some(button => button.textContent === 'End review'), false);
    click(h, 'Reveal answer', surfaceRoot(h)); await flush();
    assert.equal(stage.querySelector('h2'), title); assert.equal(title.textContent, 'Fact one'); assert.equal(title.hidden, false);
    assert.equal(h.markdowns.filter(item => item.text === 'SECRET ANSWER').length, 1);
    assert.ok(card.textContent.includes('SECRET ANSWER')); assert.equal(card.querySelectorAll('button').length, 1, 'only the side-question icon');
    const ratings = h.handles.filter(handle => handle.kind === 'button' && /^(Again|Hard|Good|Easy) · /.test(handle.props.label));
    assert.deepEqual(ratings.map(handle => handle.props.label), ['Again · 1m', 'Hard · 5m', 'Good · 10m', 'Easy · 1d']);
    for (const [index, label] of ['Again', 'Hard', 'Good', 'Easy'].entries()) {
      const color = `var(--fc-rating-${label.toLowerCase()})`, tint = percent => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
      assert.equal(ratings[index].props.variant, 'custom');
      assert.deepEqual(ratings[index].props.colors, {
        background: tint(12), text: color, border: tint(55),
        hover: { background: tint(20), border: tint(75) },
        active: { background: tint(28), border: color },
        focusVisible: { border: color, ring: tint(50) },
      });
    }
    assert.equal(new Set(ratings.map(handle => handle.props.colors.text)).size, 4);
    assert.deepEqual([...footer.querySelectorAll('.fc-shortcut')].map(node => node.textContent), ['1', '2', '3', '4']);
    assert.equal(stage.textContent.includes('Space rates Good'), false);
    h.overrides['rate-review'] = async () => { throw new Error('Save unavailable'); };
    click(h, 'Good · 10m', surfaceRoot(h)); await flush();
    assert.ok(stage.textContent.includes('Save unavailable')); assert.equal(card.textContent.includes('Save unavailable'), false);
    assert.equal(card.querySelector('[role=alert]'), null);
    h.overrides['rate-review'] = async () => ({ ok: true });
    click(h, 'Good · 10m', surfaceRoot(h)); await flush();
    const rates = h.calls.filter(([op]) => op === 'rate-review');
    assert.equal(rates.length, 2); assert.equal(rates[0][1].requestId, rates[1][1].requestId);
    assert.equal(stage.querySelector('h2'), title); assert.equal(title.textContent, ''); assert.equal(title.hidden, true);
    assert.equal(surfaceRoot(h).textContent.includes('SECRET ANSWER'), false);
    assert.equal(inline.props.variant, 'outline');
  } finally { h.dispose(); }
});

test('scheduled Space reveals but never rates, suppressing native rating-button Space while numeric grading remains', async () => {
  const h = await setup();
  try {
    click(h, 'Review', rowNode(h, 'deck:d1')); await flush();
    const stage = surfaceRoot(h).querySelector('.fc-review-stage');
    assert.equal(key(stage, ' ', { code: 'Space' }).defaultPrevented, true); await flush();
    assert.equal(h.calls.filter(([op]) => op === 'reveal-review').length, 1);
    assert.ok(stage.querySelector('.fc-answer').textContent.includes('SECRET ANSWER'));
    const good = [...stage.querySelectorAll('button')].find(button => button.textContent === 'Good · 10m');
    for (const target of [stage, good]) for (const repeat of [false, true]) {
      const event = key(target, ' ', { code: 'Space', repeat });
      assert.equal(event.defaultPrevented, true, 'scheduled revealed Space cannot activate a native rating button');
    }
    await flush(); assert.equal(h.calls.some(([op]) => op === 'rate-review'), false);
    assert.equal(key(stage, '3').defaultPrevented, true); await flush();
    assert.equal(h.calls.filter(([op]) => op === 'rate-review').length, 1);
    assert.equal(h.calls.find(([op]) => op === 'rate-review')[1].rating, 3);
    assert.equal(stage.querySelector('h2').textContent, ''); assert.equal(stage.querySelector('h2').hidden, true);
  } finally { h.dispose(); }
});

test('host surface close blocks late reveal and next-card responses', async () => {
  const h = await setup();
  try {
    click(h, 'Review', rowNode(h, 'deck:d1')); await flush();
    const wait = deferred(); h.overrides['reveal-review'] = () => wait.promise;
    click(h, 'Reveal answer', surfaceRoot(h)); closeSurface(h);
    wait.resolve({ answer: 'LATE SECRET', intervals: {} }); await flush();
    assert.equal(h.markdowns.some(item => item.text === 'LATE SECRET'), false);
    const next = deferred(); h.overrides['next-review'] = () => next.promise;
    click(h, 'Review', rowNode(h, 'deck:d1')); closeSurface(h);
    next.resolve({ ticket: { id: 'late', question: 'LATE QUESTION' } }); await flush();
    assert.equal(document.body.textContent.includes('LATE QUESTION'), false);
  } finally { h.dispose(); }
});

test('review Edit saves the current card, keeps failed drafts, and stays on the card for rating', async () => {
  const h = await setup();
  try {
    click(h, 'Review all'); await flush();
    const surface = surfaceRoot(h);
    click(h, 'Reveal answer', surface); await flush();
    h.state.propositions[0].version++;
    click(h, 'Edit', surface); await flush();
    const dialog = [...document.querySelectorAll('[role=dialog]')].at(-1);
    assert.equal(dialog.getAttribute('aria-label'), 'Edit cue');
    const [question, answer] = dialog.querySelectorAll('textarea');
    assert.deepEqual([question.value, answer.value], ['Question **one**?', 'SECRET ANSWER']);
    const card = dialog.querySelector('.fc-review-card');
    assert.ok(card.contains(question) && card.querySelector('.fc-answer').contains(answer) && !card.querySelector('.fc-answer').contains(question), 'editing uses the review card layout');
    assert.ok(card.closest('.fc-cue-dialog'), 'the dialog is widened to the review width');
    dialog.querySelectorAll('.fc-label')[1].click();
    assert.deepEqual([question.dataset.focused, answer.dataset.focused], [undefined, 'true'], 'a label focuses its own editor');
    change(question, 'Clear question'); change(answer, 'Clear answer');
    h.overrides['save-cue'] = async () => { throw new Error('Load the next card.'); };
    click(h, 'Save', dialog); await flush();
    assert.ok(dialog.isConnected && dialog.textContent.includes('Load the next card.')); assert.equal(question.value, 'Clear question');
    delete h.overrides['save-cue'];
    click(h, 'Save', dialog); await flush();
    assert.equal(dialog.isConnected, false);
    assert.deepEqual(operationCalls(h, 'save-cue').at(-1)[1], { propositionId: 'p1', cueId: 'c1', question: 'Clear question', answer: 'Clear answer', version: 2 });
    assert.ok(surface.textContent.includes('Clear question') && surface.textContent.includes('Clear answer'));
    assert.equal(operationCalls(h, 'next-review').length, 1);
    key(surface.querySelector('.fc-review-surface'), '3'); await flush();
    assert.equal(operationCalls(h, 'rate-review').length, 1);
  } finally { h.dispose(); }
});

test('cue editors save untouched Markdown exactly and are released with their dialog', async () => {
  const h = await setup();
  try {
    const stored = { question: 'Line one  \r\n\r\n* item\n', answer: '\\[ x \\]\n\n```js\nf()\n```\n' };
    Object.assign(h.state.propositions[0].cues[0], stored); h.state.revision++; h.notify(); await flush(); openAll(h);
    click(h, 'Edit', menu(h, 'deck:d1:p:p1:cue:c1'));
    let dialog = document.querySelector('[role=dialog]'), editors = [...dialog.querySelectorAll('.fc-editor textarea')];
    click(h, 'Save', dialog); await flush();
    const { question, answer } = operationCalls(h, 'save-cue').at(-1)[1];
    assert.deepEqual({ question, answer }, stored);
    assert.deepEqual(editors.map(node => node.dataset.disposed), ['1', '1']);
    click(h, 'Edit', menu(h, 'deck:d1:p:p1:cue:c1'));
    dialog = document.querySelector('[role=dialog]'); editors = [...dialog.querySelectorAll('.fc-editor textarea')];
    change(editors[0], 'Discarded'); click(h, 'Cancel', dialog); await flush();
    assert.equal(operationCalls(h, 'save-cue').length, 1);
    assert.deepEqual(editors.map(node => node.dataset.disposed), ['1', '1']);
  } finally { h.dispose(); }
});

test('cue menu editor retains failed drafts and sends version; preview and Archive stay distinct', async () => {
  const h = await setup();
  try {
    openAll(h); click(h, 'Edit', menu(h, 'deck:d1:p:p1:cue:c1'));
    const dialog = document.querySelector('[role=dialog]');
    const question = dialog.querySelector('textarea'); change(question, 'Edited draft');
    h.overrides['save-cue'] = async () => { throw new Error('Version conflict'); };
    click(h, 'Save', dialog); await flush();
    assert.equal(question.value, 'Edited draft'); assert.ok(dialog.textContent.includes('Version conflict'));
    assert.equal(h.calls.find(([op]) => op === 'save-cue')[1].version, 1);
    click(h, 'Cancel', dialog);
    click(h, 'Question **one**?', rowNode(h, 'deck:d1:p:p1:cue:c1'));
    let preview = document.querySelector('[role=dialog]');
    const card = assertPreview(preview);
    assert.ok([...preview.querySelectorAll('button')].some(button => button.textContent === 'Edit'));
    const deletion = h.handles.findLast(handle => handle.kind === 'button' && !handle.disposed && preview.contains(handle.container) && handle.props.label === 'Delete');
    assert.equal(deletion.props.variant, 'destructive');
    const calls = h.calls.length;
    assert.equal(key(card, ' ', { code: 'Space' }).defaultPrevented, false); key(card, '3'); await flush();
    assert.equal(h.calls.length, calls, 'preview installs no review keyboard behavior');
    click(h, 'Edit', preview);
    assert.equal(preview.isConnected, false);
    const editor = document.querySelector('[role=dialog]'); assert.equal(editor.getAttribute('aria-label'), 'Edit cue');
    assert.equal(editor.querySelector('textarea').value, 'Question **one**?');
    click(h, 'Cancel', editor);
    click(h, 'Question **one**?', rowNode(h, 'deck:d1:p:p1:cue:c1'));
    preview = document.querySelector('[role=dialog]'); assertPreview(preview); click(h, 'Close', preview);
    h.state.propositions[0].archived = true; h.state.revision++; h.notify(); await flush(); openAll(h);
    assert.ok(h.app.textContent.includes('Archive'));
    assert.equal(row(h, 'archive:p:p1:cue:c1').selection, undefined);
    assert.equal(rowNode(h, 'archive:p:p1:cue:c1').querySelector('button[title="Cue actions"]'), null);
    click(h, 'Question **one**?', rowNode(h, 'archive:p:p1:cue:c1'));
    preview = document.querySelector('[role=dialog]'); assertPreview(preview);
    assert.equal([...preview.querySelectorAll('button')].some(button => ['Edit', 'Delete'].includes(button.textContent)), false);
  } finally { h.dispose(); }
});

test('Delete selected is an icon-only trash control right of Review/Practice, visible only with selection, with cancellable checked cleanup', async () => {
  const h = await setup();
  try {
    assert.equal(h.app.querySelector('[aria-label="Delete selected"]'), null);
    select(h, 'deck:d1');
    const actions = h.app.querySelector('.fc-scope-actions'), controls = [...actions.querySelectorAll('button')];
    assert.deepEqual(controls.map(b => b.getAttribute('aria-label') || b.textContent), ['Review selected', 'Practice selected', 'Delete selected']);
    assert.ok(controls[2].querySelector('svg')); assert.equal(controls[2].textContent, '');
    click(h, 'Delete selected');
    const confirmation = document.querySelector('[role=dialog]');
    assert.equal(confirmation.getAttribute('aria-label'), 'Delete flashcards?');
    assert.equal(confirmation.querySelector('input[type=checkbox]').checked, true);
    assert.ok(confirmation.textContent.includes('Delete empty decks too'));
    assert.ok(confirmation.querySelector('.fc-delete-description.fc-muted .fc-markdown'));
    click(h, 'Cancel', confirmation); assert.equal(h.calls.some(([op]) => op === 'delete-content'), false);
    click(h, 'Clear'); assert.equal(h.app.querySelector('[aria-label="Delete selected"]'), null);
  } finally { h.dispose(); }
});

test('bulk deletion deduplicates shared content and removes only affected empty decks by default, or preserves them when unchecked', async () => {
  for (const cleanup of [true, false]) {
    const h = await setup();
    try {
      sharedCards(h); h.state.decks.push({ id: 'untouched', name: 'Unrelated empty', propositionIds: [], newLimit: 20, newToday: 0, due: 0 });
      h.state.revision++; h.notify(); await flush(); select(h, 'deck:d1'); select(h, 'deck:d2');
      click(h, 'Delete selected'); const confirmation = document.querySelector('[role=dialog]');
      assert.ok(confirmation.textContent.includes('2 cues will be deleted'));
      confirmation.querySelector('input[type=checkbox]').checked = cleanup;
      click(h, 'Delete', confirmation); await flush();
      const input = h.calls.findLast(([op]) => op === 'delete-content')[1];
      assert.deepEqual(input.cueIds, ['c1', 'c2']); assert.equal(input.deleteEmptyDecks, cleanup);
      assert.equal(h.state.propositions.length, 0);
      assert.deepEqual(h.state.decks.map(d => d.id), cleanup ? ['untouched'] : ['d1', 'd2', 'untouched']);
      assert.equal(confirmation.isConnected, false); assert.equal(h.app.querySelector('[aria-label="Delete selected"]'), null);
    } finally { h.dispose(); }
  }
});

test('deletion keeps the confirmed selection frozen and supports deleting an explicitly selected empty deck', async () => {
  const h = await setup();
  try {
    sharedCards(h); await flush(); openAll(h); select(h, 'deck:d1:p:p1:cue:c1');
    click(h, 'Delete selected'); const confirmation = document.querySelector('[role=dialog]');
    click(h, 'Clear'); select(h, 'deck:d1:p:p1:cue:c2');
    click(h, 'Delete', confirmation); await flush();
    assert.deepEqual(h.calls.findLast(([op]) => op === 'delete-content')[1].cueIds, ['c1']);
    assert.deepEqual(h.state.propositions[0].cues.map(c => c.id), ['c2']);
    click(h, 'Clear'); h.state.decks.push({ id: 'empty', name: 'Empty', propositionIds: [], newLimit: 20, newToday: 0, due: 0 });
    h.state.revision++; h.notify(); await flush(); select(h, 'deck:empty'); click(h, 'Delete selected');
    const empty = document.querySelector('[role=dialog]'); click(h, 'Delete', empty); await flush();
    assert.deepEqual(h.calls.findLast(([op]) => op === 'delete-content')[1].deckIds, ['empty']);
    assert.equal(h.state.decks.some(d => d.id === 'empty'), false); assert.equal(h.state.propositions[0].cues.length, 1);
  } finally { h.dispose(); }
});

test('deletion lost-response retries reuse the accepted request and options without affecting a newer dialog', async () => {
  const h = await setup();
  try {
    let first = true;
    h.overrides['delete-content'] = async input => {
      delete h.overrides['delete-content']; const value = await h.ctx.call('delete-content', input);
      if (first) { first = false; throw new Error('Response lost'); } return value;
    };
    select(h, 'deck:d1'); click(h, 'Delete selected'); const confirmation = document.querySelector('[role=dialog]');
    const checkbox = confirmation.querySelector('input[type=checkbox]'); click(h, 'Delete', confirmation); await flush();
    assert.ok(confirmation.textContent.includes('Response lost')); assert.equal(checkbox.disabled, true);
    const firstInput = h.calls.find(([op]) => op === 'delete-content')[1];
    click(h, 'Delete', confirmation); await flush();
    assert.deepEqual(h.calls.findLast(([op]) => op === 'delete-content')[1], firstInput);
    assert.equal(h.state.propositions.length, 0); assert.equal(confirmation.isConnected, false);
    select(h, 'deck:d2'); click(h, 'Delete selected'); const old = document.querySelector('[role=dialog]'), pending = deferred();
    h.overrides['delete-content'] = () => pending.promise; click(h, 'Delete', old); click(h, 'Cancel', old);
    click(h, 'Create deck'); const newer = document.querySelector('[role=dialog]'); pending.resolve(structuredClone(h.state)); await flush();
    assert.equal(newer.isConnected, true); assert.equal(newer.getAttribute('aria-label'), 'Create deck');
  } finally { h.dispose(); }
});

test('active generation disables deletion in the toolbar, cue menu, preview, deck settings and an already open confirmation', async () => {
  const h = await setup();
  try {
    openAll(h); select(h, 'deck:d1'); click(h, 'Delete selected'); const confirmation = document.querySelector('[role=dialog]');
    h.state.batch = { id: 'running', status: 'running', chunks: [], completed: 0, total: 1, added: 0 }; h.state.revision++; h.notify(); await flush();
    const deletion = [...confirmation.querySelectorAll('button')].find(b => b.textContent === 'Delete');
    assert.equal(deletion.disabled, true); assert.ok(confirmation.textContent.includes('Wait for generation to finish or cancel'));
    click(h, 'Cancel', confirmation);
    assert.equal(h.app.querySelector('[aria-label="Delete selected"]').disabled, true);
    const items = menu(h, 'deck:d1:p:p1:cue:c1'); assert.equal([...items.querySelectorAll('button')].find(b => b.textContent === 'Delete').disabled, true);
    h.handles.findLast(handle => handle.kind === 'menu').dispose();
    click(h, 'Question **one**?', rowNode(h, 'deck:d1:p:p1:cue:c1'));
    const preview = document.querySelector('[role=dialog]'); assert.equal([...preview.querySelectorAll('button')].find(b => b.textContent === 'Delete').disabled, true);
    click(h, 'Close', preview); click(h, 'Deck settings', menu(h, 'deck:d1'));
    const settings = document.querySelector('[role=dialog]'); assert.equal([...settings.querySelectorAll('button')].find(b => b.textContent === 'Delete deck…').disabled, true);
    assert.equal(h.calls.some(([op]) => op === 'delete-content'), false);
  } finally { h.dispose(); }
});

test('stale deletion confirmation retains its error and never deletes content added after confirmation', async () => {
  const h = await setup();
  try {
    select(h, 'deck:d1'); click(h, 'Delete selected'); const confirmation = document.querySelector('[role=dialog]');
    h.state.propositions[0].cues.push({ id: 'later', question: 'Added later', answer: 'Later answer' }); h.state.revision++; h.notify(); await flush();
    click(h, 'Delete', confirmation); await flush();
    assert.ok(confirmation.textContent.includes('The library changed'));
    assert.equal(confirmation.isConnected, true); assert.deepEqual(h.state.propositions[0].cues.map(c => c.id), ['c1', 'later']);
    click(h, 'Cancel', confirmation);
  } finally { h.dispose(); }
});

test('pending source-cleanup errors surface in the library and clear when recovery is acknowledged', async () => {
  const h = await setup();
  try {
    h.state.cleanupError = 'Content was deleted, but saved-file cleanup is pending.'; h.notify(); await flush();
    assert.ok(h.app.querySelector('.fc-error').textContent.includes('cleanup is pending'));
    delete h.state.cleanupError; h.state.revision++; h.notify(); await flush();
    assert.equal(h.app.querySelector('.fc-error').textContent, '');
  } finally { h.dispose(); }
});

test('preview Delete is destructive but only the explicit confirmation deletes a cue', async () => {
  const h = await setup();
  try {
    openAll(h);
    const openPreview = () => { click(h, 'Question **one**?', rowNode(h, 'deck:d1:p:p1:cue:c1')); return document.querySelector('[role=dialog]'); };
    const before = JSON.stringify(h.state), mutations = () => h.calls.filter(([op]) => op === 'delete-content');
    let preview = openPreview(); assertPreview(preview);
    const deletion = h.handles.findLast(handle => handle.kind === 'button' && !handle.disposed && preview.contains(handle.container) && handle.props.label === 'Delete');
    assert.equal(deletion.props.variant, 'destructive');
    click(h, 'Delete', preview);
    assert.equal(preview.isConnected, false);
    let confirmation = document.querySelector('[role=dialog]'); assert.equal(confirmation.getAttribute('aria-label'), 'Delete flashcards?');
    assert.ok(confirmation.textContent.includes('Past review statistics are kept'));
    assert.equal(mutations().length, 0); assert.equal(JSON.stringify(h.state), before);
    click(h, 'Cancel', confirmation); assert.equal(mutations().length, 0); assert.equal(JSON.stringify(h.state), before);
    preview = openPreview(); click(h, 'Delete', preview);
    confirmation = document.querySelector('[role=dialog]'); assert.equal(mutations().length, 0);
    const confirmButton = h.handles.findLast(handle => handle.kind === 'button' && !handle.disposed && confirmation.contains(handle.container) && handle.props.label === 'Delete');
    assert.equal(confirmButton.props.variant, 'destructive');
    click(h, 'Delete', confirmation); await flush();
    assert.equal(mutations().length, 1);
    assert.deepEqual(mutations()[0][1].cueIds, ['c1']); assert.equal(mutations()[0][1].deleteEmptyDecks, true);
    assert.equal(h.state.propositions.length, 0); assert.deepEqual(h.state.decks.map(d => d.id), ['d2']);
    assert.equal(confirmation.isConnected, false);
    assert.equal(h.calls.some(([op]) => ['rate-review', 'reveal-review'].includes(op)), false);
  } finally { h.dispose(); }
});

test('inline rename commits PATCH on Enter/blur, cancels on Escape and retains failed drafts across updates', async () => {
  const h = await setup();
  try {
    const deck = rowNode(h, 'deck:d1'); click(h, 'Notes', deck);
    let input = deck.querySelector('input[aria-label="Deck name"]'); change(input, 'Renamed'); key(input, 'Enter'); await flush();
    assert.deepEqual(h.calls.findLast(([op]) => op === 'save-deck')[1], { id: 'd1', name: 'Renamed' });
    click(h, 'Renamed', deck); input = deck.querySelector('input[aria-label="Deck name"]'); change(input, 'Cancel me'); key(input, 'Escape');
    assert.equal(deck.querySelector('input[aria-label="Deck name"]'), null);
    assert.equal(h.calls.filter(([op]) => op === 'save-deck').length, 1);
    click(h, 'Renamed', deck); input = deck.querySelector('input[aria-label="Deck name"]'); change(input, 'Blur saved'); input.dispatchEvent(new document.defaultView.Event('blur')); await flush();
    assert.deepEqual(h.calls.findLast(([op]) => op === 'save-deck')[1], { id: 'd1', name: 'Blur saved' });
    h.overrides['save-deck'] = async () => { throw new Error('Rename failed'); };
    click(h, 'Blur saved', deck); input = deck.querySelector('input[aria-label="Deck name"]'); change(input, 'Keep draft'); key(input, 'Enter'); await flush();
    assert.equal(input.value, 'Keep draft'); assert.ok(deck.textContent.includes('Rename failed'));
    const content = row(h, 'deck:d1').content; h.state.revision++; h.notify(); await flush();
    assert.equal(row(h, 'deck:d1').content, content, 'row content factory identity stays stable');
    assert.equal(deck.querySelector('input[aria-label="Deck name"]'), input, 'controlled updates preserve mounted drafts');
    assert.equal(input.value, 'Keep draft'); assert.ok(deck.textContent.includes('Rename failed'));
  } finally { h.dispose(); }
});

test('settings parse minutes/hours, retain failed drafts and use acknowledged values', async () => {
  const h = await setup();
  try {
    h.mountSettings(); await flush();
    const rows = h.handles.find(handle => handle.kind === 'rows');
    assert.equal(rows.props.rows.some(row => row.key === 'fuzz'), false);
    const find = key => rows.props.rows.find(row => row.key === key);
    await find('learningSteps').onChange('1m, 1h');
    assert.deepEqual(h.calls.find(([op]) => op === 'save-settings')[1].learningSteps, [1, 60]);
    assert.equal(find('learningSteps').value, '1m 60m');
    await find('retention').onChange(95); assert.equal(h.state.settings.retention, .95);
    const before = h.calls.filter(([op]) => op === 'save-settings').length;
    await assert.rejects(find('learningSteps').onChange('10m 1m'), /increasing/);
    assert.equal(h.calls.filter(([op]) => op === 'save-settings').length, before);
    h.overrides['save-settings'] = async () => { throw new Error('Disk full'); };
    await assert.rejects(find('dayStart').onChange(7), /Disk full/);
    assert.ok(h.settings.textContent.includes('Disk full'));
    h.notify(); await flush(); assert.ok(h.settings.textContent.includes('Disk full'));
  } finally { h.dispose(); }
});

test('Follow cheap slot has its own toggle row; OFF pins current slot atomically and ON clears both overrides', async () => {
  const h = await setup();
  try {
    h.mountSettings(); await flush();
    const general = h.handles.find(handle => handle.kind === 'rows');
    assert.ok(general.props.rows.some(row => row.key === 'retention'));
    assert.equal(general.props.rows.some(row => row.key === 'followCheapSlot'), false);
    const toggle = () => settingsRow(h, 'followCheapSlot');
    assert.equal(toggle().type, 'toggle'); assert.equal(toggle().value, true); assertModelRows(h, true);
    assert.equal([...h.settings.querySelectorAll('button')].some(node => node.textContent === 'Follow cheap slot'), false);
    assert.equal(savedSettings(h).length, 0, 'opening settings never pins the slot');
    await toggle().onChange(false);
    assert.deepEqual(savedSettings(h).at(-1)[1], { modelOverride: { provider: 'test', id: 'cheap' }, thinkingOverride: 'low' });
    assert.equal(toggle().value, false); assertModelRows(h, false);
    assert.deepEqual(picker(h, 'model').props.value, { provider: 'test', id: 'cheap' });
    assert.deepEqual(picker(h, 'thinking').props.model, { provider: 'test', id: 'cheap' });
    assert.equal(picker(h, 'thinking').props.value, 'low'); assert.equal(picker(h, 'thinking').props.disabled, false);
    assert.equal(modelSettingsArea(h).querySelector('button'), null, 'no reset/default-thinking buttons remain');
    await picker(h, 'thinking').props.onChange('high');
    assert.equal(h.state.settings.thinkingOverride, 'high');
    await toggle().onChange(true);
    assert.deepEqual(savedSettings(h).at(-1)[1], { modelOverride: null, thinkingOverride: null });
    assert.equal(toggle().value, true); assertModelRows(h, true);
    assert.equal(h.state.settings.modelOverride, null); assert.equal(h.state.settings.thinkingOverride ?? null, null);
    assert.equal(Object.hasOwn(h.state.settings, 'followCheapSlot'), false, 'UI mode is not a new backend setting');
  } finally { h.dispose(); }
});

test('Card generation delegates the full label/toggle row to native rows and keeps a sibling picker row', async () => {
  const h = await setup();
  try {
    h.mountSettings(); await flush();
    const area = modelSettingsArea(h), follow = area.querySelector('.fc-follow-cheap-row');
    assert.ok(follow); assert.equal(follow.parentElement, area, 'the native settings row slot is a direct full-width child');
    assert.equal(area.querySelector('.fc-model-setting,.fc-label'), null, 'no plugin-owned Model label or label wrapper remains');
    assert.equal([...area.children].some(node => node.tagName === 'SPAN'), false);
    const toggle = h.handles.find(handle => handle.kind === 'rows' && !handle.disposed && handle.props.rows.some(row => row.key === 'followCheapSlot'));
    assert.equal(toggle.container, follow);
    assert.deepEqual(toggle.props.rows.map(({ key, label, description, type }) => ({ key, label, description, type })), [{ key: 'followCheapSlot', label: 'Card generation', description: 'Follow cheap slot', type: 'toggle' }]);
    assert.equal(Object.hasOwn(settingsRow(h, 'followCheapSlot'), 'controlLabel'), false, 'uses the existing native description field, not a caption API');
    assert.equal(follow.getAttribute('style'), null, 'the native row slot adds no inline font or alignment overrides');
    assert.ok(follow.textContent.includes('Card generation')); assert.ok(follow.textContent.includes('Follow cheap slot'));
    assert.equal(area.querySelector('p:not(.fc-error)'), null, 'there is no plugin-owned explanatory paragraph');
    assert.equal(area.querySelector('button'), null, 'there are no standalone follow/reset/default-thinking buttons');
    assertModelRows(h, true);
    await settingsRow(h, 'followCheapSlot').onChange(false);
    assert.equal(settingsRow(h, 'followCheapSlot').label, 'Card generation');
    assert.equal(settingsRow(h, 'followCheapSlot').description, 'Follow cheap slot');
    const overrides = area.querySelector('.fc-model-overrides');
    assert.equal(overrides.parentElement, area); assert.equal(overrides.previousElementSibling, follow);
    assertModelRows(h, false); assert.equal(overrides.children.length, 2);
    assert.ok(overrides.children[0].classList.contains('fc-model-row')); assert.ok(overrides.children[1].classList.contains('fc-thinking-row'));
    assert.ok(overrides.children[0].contains(picker(h, 'model').container));
    assert.ok(overrides.children[1].contains(picker(h, 'thinking').container));
    assert.equal(overrides.querySelector('label,.fc-label,p,button'), null, 'only native picker mounts remain, with no duplicate labels or controls');
    assert.equal(area.querySelector('button'), null);
    await settingsRow(h, 'followCheapSlot').onChange(true); assertModelRows(h, true);
    assert.equal(settingsRow(h, 'followCheapSlot').description, 'Follow cheap slot');
  } finally { h.dispose(); }
});

test('turning Follow cheap slot OFF without a slot thinking level pins null rather than inventing a level', async () => {
  const h = await setup(h => { delete h.catalog.slots.cheap.thinkingLevel; });
  try {
    h.mountSettings(); await flush();
    await settingsRow(h, 'followCheapSlot').onChange(false);
    assert.deepEqual(savedSettings(h).at(-1)[1], { modelOverride: { provider: 'test', id: 'cheap' }, thinkingOverride: null });
    assert.equal(settingsRow(h, 'followCheapSlot').value, false); assertModelRows(h, false);
  } finally { h.dispose(); }
});

test('thinking-only overrides stay OFF and resolve the current cheap model without autosaving or migrating settings', async () => {
  const pending = deferred();
  const h = await setup(h => { h.state.settings.thinkingOverride = 'high'; h.overrides['get-catalog'] = () => pending.promise; });
  try {
    h.mountSettings(); await flush();
    assert.equal(settingsRow(h, 'followCheapSlot').value, false); assertModelRows(h, false);
    assert.equal(picker(h, 'thinking').props.disabled, true, 'catalog has not supplied an effective model yet');
    const before = JSON.stringify(h.state.settings);
    const effective = { provider: 'test', id: 'updated-cheap' };
    pending.resolve({ slots: { cheap: { model: effective, thinkingLevel: 'low' } } }); await flush();
    assert.equal(settingsRow(h, 'followCheapSlot').value, false);
    assert.deepEqual(picker(h, 'model').props.value, effective);
    assert.deepEqual(picker(h, 'thinking').props.model, effective);
    assert.equal(picker(h, 'thinking').props.value, 'high'); assert.equal(picker(h, 'thinking').props.disabled, false);
    assert.equal(savedSettings(h).length, 0); assert.equal(JSON.stringify(h.state.settings), before);
  } finally { h.dispose(); }
});

test('delayed catalog updates the effective slot while following and OFF explicitly pins the newly received model only on request', async () => {
  const pending = deferred();
  const h = await setup(h => { h.overrides['get-catalog'] = () => pending.promise; });
  try {
    h.mountSettings(); await flush();
    assert.equal(settingsRow(h, 'followCheapSlot').value, true); assertModelRows(h, true);
    const effective = { provider: 'test', id: 'new-cheap' };
    pending.resolve({ slots: { cheap: { model: effective, thinkingLevel: 'medium' } } }); await flush();
    assert.equal(savedSettings(h).length, 0); assert.equal(settingsRow(h, 'followCheapSlot').value, true); assertModelRows(h, true);
    await settingsRow(h, 'followCheapSlot').onChange(false);
    assert.deepEqual(savedSettings(h).at(-1)[1], { modelOverride: effective, thinkingOverride: 'medium' });
  } finally { h.dispose(); }
});

test('OFF without a cheap model is a local draft; selecting a model persists it and reopening restores acknowledged overrides', async () => {
  const h = await setup(h => { h.catalog.slots = {}; });
  try {
    h.mountSettings(); await flush();
    await settingsRow(h, 'followCheapSlot').onChange(false);
    assert.equal(settingsRow(h, 'followCheapSlot').value, false); assertModelRows(h, false);
    assert.equal(picker(h, 'model').props.value, undefined); assert.equal(picker(h, 'thinking').props.disabled, true);
    assert.equal(savedSettings(h).length, 0); assert.equal(h.state.settings.modelOverride, null);
    h.state.revision++; h.notify(); await flush();
    assert.equal(settingsRow(h, 'followCheapSlot').value, false, 'unrelated acknowledgements do not erase an unsaved OFF draft');
    const model = { provider: 'test', id: 'chosen' };
    await picker(h, 'model').props.onChange(model);
    assert.deepEqual(savedSettings(h).at(-1)[1], { modelOverride: model, thinkingOverride: null });
    assert.equal(settingsRow(h, 'followCheapSlot').value, false); assert.equal(picker(h, 'thinking').props.disabled, false);
    await picker(h, 'thinking').props.onChange('high');
    const saves = savedSettings(h).length;
    h.unmountSettings(); h.mountSettings(); await flush();
    assert.equal(savedSettings(h).length, saves, 'reopening does not rewrite persisted overrides');
    assert.equal(settingsRow(h, 'followCheapSlot').value, false); assertModelRows(h, false);
    assert.deepEqual(picker(h, 'model').props.value, model); assert.equal(picker(h, 'thinking').props.value, 'high');
  } finally { h.dispose(); }
});

test('OFF draft survives a late catalog without auto-saving, including after a failed attempt to turn following back ON', async () => {
  const pending = deferred();
  const h = await setup(h => { h.overrides['get-catalog'] = () => pending.promise; });
  try {
    h.mountSettings(); await flush();
    await settingsRow(h, 'followCheapSlot').onChange(false);
    assert.equal(settingsRow(h, 'followCheapSlot').value, false); assert.equal(savedSettings(h).length, 0);
    h.overrides['save-settings'] = async () => { throw new Error('Cannot clear overrides'); };
    await Promise.resolve(settingsRow(h, 'followCheapSlot').onChange(true)).catch(() => {});
    assert.ok(h.settings.textContent.includes('Cannot clear overrides'));
    assert.equal(settingsRow(h, 'followCheapSlot').value, false); assertModelRows(h, false);
    const model = { provider: 'test', id: 'late-cheap' };
    pending.resolve({ slots: { cheap: { model, thinkingLevel: 'low' } } }); await flush();
    assert.equal(savedSettings(h).length, 1, 'catalog arrival must not trigger a second save');
    assert.equal(settingsRow(h, 'followCheapSlot').value, false); assertModelRows(h, false);
    assert.deepEqual(picker(h, 'model').props.value, model); assert.equal(picker(h, 'thinking').props.disabled, false);
    assert.equal(h.state.settings.modelOverride, null);
    delete h.overrides['save-settings'];
    await settingsRow(h, 'followCheapSlot').onChange(true);
    assert.equal(settingsRow(h, 'followCheapSlot').value, true); assertModelRows(h, true);
  } finally { h.dispose(); }
});

test('pending model saves disable toggle and pickers; failures restore acknowledged modes and values with visible errors', async () => {
  const h = await setup();
  try {
    h.mountSettings(); await flush();
    const failed = deferred(); h.overrides['save-settings'] = () => failed.promise;
    const turningOff = Promise.resolve(settingsRow(h, 'followCheapSlot').onChange(false)).catch(() => {});
    assert.equal(settingsRow(h, 'followCheapSlot').disabled, true);
    assert.equal(picker(h, 'model').props.disabled, true); assert.equal(picker(h, 'thinking').props.disabled, true);
    failed.reject(new Error('Pin unavailable')); await turningOff; await flush();
    assert.ok(h.settings.textContent.includes('Pin unavailable'));
    assert.equal(settingsRow(h, 'followCheapSlot').value, true); assert.equal(settingsRow(h, 'followCheapSlot').disabled, false); assertModelRows(h, true);
    assert.equal(h.state.settings.modelOverride, null);
    delete h.overrides['save-settings']; await settingsRow(h, 'followCheapSlot').onChange(false);
    const acknowledged = JSON.stringify(h.state.settings);
    h.overrides['save-settings'] = async () => { throw new Error('Clear unavailable'); };
    await Promise.resolve(settingsRow(h, 'followCheapSlot').onChange(true)).catch(() => {});
    assert.ok(h.settings.textContent.includes('Clear unavailable'));
    assert.equal(settingsRow(h, 'followCheapSlot').value, false); assertModelRows(h, false);
    assert.deepEqual(picker(h, 'model').props.value, { provider: 'test', id: 'cheap' });
    assert.equal(picker(h, 'thinking').props.value, 'low');
    assert.equal(JSON.stringify(h.state.settings), acknowledged);
  } finally { h.dispose(); }
});

test('failed model and thinking edits retain the acknowledged override values and OFF mode', async () => {
  const original = { provider: 'test', id: 'original' };
  const h = await setup(h => { h.state.settings.modelOverride = original; h.state.settings.thinkingOverride = 'high'; });
  try {
    h.mountSettings(); await flush();
    const before = JSON.stringify(h.state.settings), pending = deferred();
    h.overrides['save-settings'] = () => pending.promise;
    const changing = Promise.resolve(picker(h, 'model').props.onChange({ provider: 'test', id: 'replacement' })).catch(() => {});
    assert.equal(settingsRow(h, 'followCheapSlot').disabled, true);
    assert.equal(picker(h, 'model').props.disabled, true); assert.equal(picker(h, 'thinking').props.disabled, true);
    assert.equal(modelSettingsArea(h).querySelector('button'), null, 'busy state does not recreate a reset control');
    pending.reject(new Error('Model update failed')); await changing; await flush();
    assert.ok(h.settings.textContent.includes('Model update failed'));
    assert.deepEqual(picker(h, 'model').props.value, original); assert.equal(picker(h, 'thinking').props.value, 'high');
    assert.equal(settingsRow(h, 'followCheapSlot').value, false); assertModelRows(h, false);
    assert.equal(JSON.stringify(h.state.settings), before);
    h.overrides['save-settings'] = async () => { throw new Error('Thinking update failed'); };
    await Promise.resolve(picker(h, 'thinking').props.onChange('low')).catch(() => {});
    assert.ok(h.settings.textContent.includes('Thinking update failed'));
    assert.equal(picker(h, 'thinking').props.value, 'high'); assert.equal(settingsRow(h, 'followCheapSlot').value, false);
    assert.equal(JSON.stringify(h.state.settings), before);
  } finally { h.dispose(); }
});

test('late catalog resolution after Settings unmount cannot remount controls, save settings, or affect a fresh reopen', async () => {
  const pending = deferred();
  const h = await setup(h => { h.overrides['get-catalog'] = () => pending.promise; });
  try {
    h.mountSettings(); await flush();
    const oldModel = picker(h, 'model'), oldThinking = picker(h, 'thinking');
    h.unmountSettings(); const handles = h.handles.length, calls = h.calls.length;
    pending.resolve({ slots: { cheap: { model: { provider: 'test', id: 'stale-cheap' }, thinkingLevel: 'high' } } }); await flush();
    assert.equal(oldModel.disposed, true); assert.equal(oldThinking.disposed, true);
    assert.equal(h.settings.children.length, 0); assert.equal(h.handles.length, handles); assert.equal(h.calls.length, calls);
    delete h.overrides['get-catalog'];
    h.catalog.slots.cheap.model.id = 'fresh-cheap'; h.catalog.slots.cheap.thinkingLevel = 'medium';
    h.mountSettings(); await flush();
    assert.notEqual(picker(h, 'model'), oldModel); assert.equal(settingsRow(h, 'followCheapSlot').value, true);
    await settingsRow(h, 'followCheapSlot').onChange(false);
    assert.deepEqual(savedSettings(h).at(-1)[1], { modelOverride: { provider: 'test', id: 'fresh-cheap' }, thinkingOverride: 'medium' });
  } finally { h.dispose(); }
});

test('Side conversation and Card generation keep independent Follow Cheap drafts, saves and errors', async () => {
  const catalog = deferred(), sideKey = 'followSideCheapSlot';
  const h = await setup(h => { h.overrides['get-catalog'] = () => catalog.promise; });
  try {
    h.mountSettings(); await flush();
    const generation = () => settingsRow(h, 'followCheapSlot'), side = () => settingsRow(h, sideKey);
    assert.equal(side().label, 'Side conversation'); assert.equal(side().description, generation().description);
    assert.equal(generation().value, true); assert.equal(side().value, true);
    assertModelRows(h, true); assertModelRows(h, true, sideKey);
    await side().onChange(false);
    assert.equal(savedSettings(h).length, 0, 'OFF without a Cheap model stays local');
    assert.equal(generation().value, true); assert.equal(side().value, false); assertModelRows(h, false, sideKey);
    assert.equal(picker(h, 'thinking', sideKey).props.disabled, true);

    catalog.resolve(h.catalog); await flush();
    await generation().onChange(false);
    const cheap = h.catalog.slots.cheap.model;
    assert.deepEqual(savedSettings(h).map(([, patch]) => patch), [{ modelOverride: cheap, thinkingOverride: 'low' }]);
    assert.equal(side().value, false, 'a successful generation save must not discard the side OFF draft');
    assert.deepEqual(picker(h, 'model', sideKey).props.value, cheap);

    const failed = deferred(), sideModel = { provider: 'test', id: 'side' };
    h.overrides['save-settings'] = () => failed.promise;
    const chooseSide = () => picker(h, 'model', sideKey).props.onChange(sideModel);
    const pending = chooseSide();
    assert.equal(side().disabled, true); assert.equal(picker(h, 'thinking', sideKey).props.disabled, true);
    assert.equal(generation().disabled, false); assert.equal(picker(h, 'thinking').props.disabled, false);
    failed.reject(new Error('Side model unavailable')); await pending;
    assert.equal(side().disabled, false); assert.equal(side().value, false);
    assert.deepEqual(picker(h, 'model', sideKey).props.value, cheap);
    assert.ok(modelSettingsArea(h, sideKey).textContent.includes('Side model unavailable'));
    delete h.overrides['save-settings'];
    await picker(h, 'thinking').props.onChange('high');
    assert.deepEqual(savedSettings(h).at(-1)[1], { thinkingOverride: 'high' });
    assert.ok(modelSettingsArea(h, sideKey).textContent.includes('Side model unavailable'), 'generation save must not clear a side error');
    await chooseSide();
    assert.deepEqual(savedSettings(h).at(-1)[1], { sideModelOverride: sideModel, sideThinkingOverride: null });
    assert.ok(!modelSettingsArea(h, sideKey).textContent.includes('Side model unavailable'));
    await picker(h, 'thinking', sideKey).props.onChange('medium');
    assert.deepEqual(savedSettings(h).at(-1)[1], { sideThinkingOverride: 'medium' });
    assert.equal(picker(h, 'thinking').props.value, 'high');
    await generation().onChange(true);
    assert.deepEqual(savedSettings(h).at(-1)[1], { modelOverride: null, thinkingOverride: null });

    h.unmountSettings(); h.mountSettings(); await flush();
    assert.equal(generation().value, true); assertModelRows(h, true);
    assert.equal(side().value, false); assertModelRows(h, false, sideKey);
    assert.deepEqual(picker(h, 'model', sideKey).props.value, sideModel);
    assert.equal(picker(h, 'thinking', sideKey).props.value, 'medium');
    await side().onChange(true);
    assert.deepEqual(savedSettings(h).at(-1)[1], { sideModelOverride: null, sideThinkingOverride: null });
    assert.equal(side().value, true); assertModelRows(h, true, sideKey);
    assert.equal(Object.hasOwn(h.state.settings, sideKey), false, 'the side toggle key is not a saved setting');
  } finally { h.dispose(); }
});

test('snapshot revisions prevent rollback and failed generation retry requires confirmation', async () => {
  const h = await setup();
  try {
    const old = JSON.parse(JSON.stringify(h.state));
    h.state.revision = 3; h.state.decks[0].name = 'New name'; h.notify(); await flush();
    h.overrides['get-state'] = async () => old; h.notify(); await flush();
    assert.ok(h.app.textContent.includes('New name'));
    delete h.overrides['get-state'];
    h.state.batch = { id: 'b', status: 'partial', chunks: [{ id: 'ch', status: 'failed', targetIds: ['p1'], error: 'Worker failed' }], added: 2, completed: 1, total: 1, failedTargetIds: ['p1'], error: 'Disk write failed' };
    h.state.revision++; h.notify(); await flush();
    click(h, 'Retry failed…'); await flush();
    assert.deepEqual(h.calls.findLast(([op]) => op === 'preflight')[1].propositionIds, ['p1']);
    assert.equal(h.calls.filter(([op]) => op === 'start-generation').length, 0);
    click(h, 'Cancel', document.querySelector('[role=dialog]'));
    click(h, 'Retry saving'); await flush();
    assert.equal(h.calls.filter(([op]) => op === 'resume-results').length, 1);
  } finally { h.dispose(); }
});

test('native row menus preserve deck, proposition and cue reorder scopes', async () => {
  const h = await setup();
  try {
    h.state.propositions.push({ ...JSON.parse(JSON.stringify(h.state.propositions[0])), id: 'p2', name: 'Fact two', cues: [{ id: 'c2', question: 'Second cue', answer: 'Second answer' }] });
    h.state.decks[0].propositionIds = ['p2', 'p1'];
    h.state.propositions[0].cues.push({ id: 'c3', question: 'Third cue', answer: 'Third answer' });
    h.state.revision++; h.notify(); await flush(); openAll(h);
    assert.deepEqual(row(h, 'deck:d1').children.map(row => row.selection.label), ['Select Fact two', 'Select Fact one']);
    assert.equal(rowNode(h, 'deck:d1').querySelector('button[title="Deck actions"]').getAttribute('aria-label'), 'Deck actions');
    click(h, 'Move down', menu(h, 'deck:d1')); await flush();
    assert.deepEqual(h.calls.findLast(([op]) => op === 'reorder')[1], { kind: 'deck', id: 'd1', direction: 1 });
    assert.deepEqual(tree(h).props.rows.map(row => row.key), ['deck:d2', 'deck:d1']);
    click(h, 'Move up', menu(h, 'deck:d1:p:p1')); await flush();
    assert.deepEqual(h.calls.findLast(([op]) => op === 'reorder')[1], { kind: 'proposition', id: 'p1', deckId: 'd1', direction: -1 });
    click(h, 'Move down', menu(h, 'deck:d1:p:p1:cue:c1')); await flush();
    assert.deepEqual(h.calls.findLast(([op]) => op === 'reorder')[1], { kind: 'cue', id: 'c1', propositionId: 'p1', direction: 1 });
  } finally { h.dispose(); }
});

test('every row menu uses an accessible icon-only gear with explicit icon geometry, never an ellipsis', async () => {
  const h = await setup();
  try {
    openAll(h);
    const occurrences = [['deck:d1', 'Deck actions'], ['deck:d2', 'Deck actions'], ['deck:d1:p:p1', 'Proposition actions'], ['deck:d1:p:p1:cue:c1', 'Cue actions']];
    for (const [key, label] of occurrences) {
      const node = rowNode(h, key);
      const gear = h.handles.find(handle => handle.kind === 'button' && !handle.disposed && node.contains(handle.container) && handle.props.label === label);
      assert.ok(gear); assert.equal(gear.props.iconOnly, true);
      assert.ok(gear.container.closest('.fc-tree-more'), 'gear remains in its own muted actions wrapper');
      assert.equal(gear.props.size, 'icon-sm'); assert.equal(gear.props.variant, 'ghost');
      assert.equal(gear.props.title, label); assert.ok(gear.props.icon.trim());
      const artwork = document.createElement('div'); artwork.innerHTML = gear.props.icon;
      assert.ok(artwork.querySelector('svg polygon').getAttribute('points').trim());
      assert.ok(Number(artwork.querySelector('svg circle').getAttribute('r')) > 0);
      const button = gear.container.querySelector('button');
      assert.equal(button.getAttribute('aria-label'), label);
      assert.equal(button.textContent.includes(label), false, 'accessible label is not rendered visibly');
      assert.ok(button.querySelector('[aria-hidden=true] svg'));
      const popup = menu(h, key); assert.equal(popup.getAttribute('aria-label'), label);
      h.handles.findLast(handle => handle.kind === 'menu').dispose();
      gear.update({ disabled: true });
      assert.ok(button.disabled); assert.equal(button.getAttribute('aria-label'), label); assert.ok(button.querySelector('svg'));
      gear.update({ disabled: false });
    }
    assert.equal(h.app.textContent.includes('⋯'), false);
    assert.equal(h.handles.some(handle => handle.kind === 'button' && handle.props.label === '⋯'), false);
  } finally { h.dispose(); }
});

test('memberships require one deck; deck deletion uses the shared content confirmation without replacement', async () => {
  const h = await setup();
  try {
    openAll(h); click(h, 'Decks…', menu(h, 'deck:d1:p:p1'));
    const dialog = document.querySelector('[role=dialog]');
    const checkboxes = [...dialog.querySelectorAll('input')]; checkboxes.forEach(input => { input.checked = false; });
    click(h, 'Save memberships', dialog); await flush();
    assert.ok(dialog.textContent.includes('Choose at least one deck'));
    assert.equal(h.calls.some(([op]) => op === 'set-memberships'), false);
    click(h, 'Cancel', dialog);
    click(h, 'Deck settings', menu(h, 'deck:d1')); click(h, 'Delete deck…', document.querySelector('[role=dialog]'));
    const deletion = [...document.querySelectorAll('[role=dialog]')].at(-1);
    assert.equal(document.querySelectorAll('[role=dialog]').length, 1, 'settings is replaced by one confirmation');
    assert.equal(deletion.getAttribute('aria-label'), 'Delete flashcards?'); assert.equal(deletion.querySelector('select'), null);
    assert.equal(deletion.querySelector('input[type=checkbox]').checked, true);
    assert.ok(deletion.querySelector('.fc-delete-description.fc-muted .fc-markdown'), 'explanation uses muted rendered body text');
    click(h, 'Delete', deletion); await flush();
    assert.deepEqual(h.calls.findLast(([op]) => op === 'delete-content')[1].deckIds, ['d1']);
    assert.equal(h.state.propositions.length, 0); assert.deepEqual(h.state.decks.map(d => d.id), ['d2']);
  } finally { h.dispose(); }
});

test('core source/extraction events refresh Archive only while mounted and dispose the native tree', async () => {
  const h = await setup();
  try {
    const nativeTree = tree(h);
    h.state.propositions[0].archived = true; h.state.revision++;
    h.appEvent('sources-changed'); await flush(); assert.ok(h.app.textContent.includes('Archive'));
    h.state.propositions[0].archived = false; h.state.revision++;
    h.appEvent('activity-changed'); await flush(); assert.equal(h.app.textContent.includes('Archive'), false);
    h.unmount(); assert.equal(nativeTree.disposed, true); const count = h.calls.length;
    h.appEvent('activity-changed'); h.appEvent('sources-changed'); await flush(); assert.equal(h.calls.length, count);
  } finally { h.dispose(); }
});

test('visible waiting review owns exactly one timer and clears it on host close or unmount', async () => {
  const h = await setup();
  const realSet = global.setTimeout, realClear = global.clearTimeout;
  const timers = new Map(); let timerId = 0;
  global.setTimeout = (callback, delay) => { timers.set(++timerId, { callback, delay }); return timerId; };
  global.clearTimeout = id => timers.delete(id);
  try {
    h.overrides['next-review'] = async () => ({ ticket: null, nextDue: Date.now() + 60000 });
    click(h, 'Review', rowNode(h, 'deck:d1')); await flush(); assert.equal(timers.size, 1);
    h.notify(); await flush(); assert.equal(timers.size, 1);
    closeSurface(h); assert.equal(timers.size, 0);
    click(h, 'Review', rowNode(h, 'deck:d1')); await flush(); assert.equal(timers.size, 1);
    h.unmount(); assert.equal(timers.size, 0);
  } finally { global.setTimeout = realSet; global.clearTimeout = realClear; h.dispose(); }
});

test('search keeps native hierarchy and disables ordering through menu items', async () => {
  const h = await setup();
  try {
    const search = h.app.querySelector('input[type=search]'); change(search, 'Fact');
    for (const id of ['deck:d1', 'deck:d1:p:p1', 'deck:d1:p:p1:cue:c1']) {
      const popup = menu(h, id); const controls = [...popup.querySelectorAll('button')].filter(button => /^Move (up|down)$/.test(button.textContent));
      assert.equal(controls.length, 2); assert.ok(controls.every(button => button.disabled));
      h.handles.findLast(handle => handle.kind === 'menu').dispose();
    }
    assert.equal(h.calls.some(([op]) => op === 'reorder'), false);
  } finally { h.dispose(); }
});

test('activation reports missing public host capabilities clearly', async () => {
  const { activate } = await import(moduleUrl);
  const methods = ['mountMarkdown', 'mountKnowledgePicker', 'mountTree', 'openSurface', 'openMenu'];
  for (const missing of methods) {
    const ui = Object.fromEntries(methods.filter(method => method !== missing).map(method => [method, () => {}]));
    assert.throws(() => activate({ ui }), error => error instanceof Error && !(error instanceof TypeError) && error.message.includes(missing) && error.message.includes('update LearnHarness'));
  }
});

if (process.env.FLASHCARDS_BROWSER_FIXTURE) {
  const html = '<!doctype html><html><head><meta charset="utf-8"><style>' + fs.readFileSync(path.join(__dirname, '../src/styles.css'), 'utf8') + '</style></head><body><script type="module">' + source + '\nwindow.h = (' + fixture.toString() + ')(document); activate(window.h.ctx); window.h.mount();</script></body></html>';
  fs.writeFileSync(process.env.FLASHCARDS_BROWSER_FIXTURE, html);
}

test('Rephrase flashcard shows the current and the rephrased card once each, edited in place and saved to the reviewed card', async () => {
  const h = await setup(h => {
    Object.assign(h.overrides, {
      'ask-side-question': () => ({ conversationId: 's1' }),
      'get-side-question': ({ conversationId }) => conversationId ? { conversationId, messages: [{ role: 'user', text: 'Why?' }, { role: 'assistant', text: 'So.' }], answering: false } : null,
      'rephrase-side-question-card': () => ({ card: { question: 'Clearer?', answer: 'Yes.' } }),
    });
  });
  try {
    click(h, 'Review', rowNode(h, 'deck:d1')); await flush(); click(h, 'Reveal answer', surfaceRoot(h)); await flush();
    click(h, 'Ask a side question', surfaceRoot(h));
    const panel = h.handles.findLast(handle => handle.kind === 'side-question');
    await panel.props.onAsk('Why?'); await flush();
    const rephrase = async () => { await panel.props.actions.find(action => /^(Rephrase|Show)/.test(action.label)).onSelect(); await flush(); return h.handles.findLast(handle => handle.kind === 'dialog').container; };
    let dialog = await rephrase();
    assert.equal(dialog.getAttribute('aria-label'), 'Rephrase flashcard');
    const [current, editor, ...others] = dialog.querySelectorAll('.fc-review-card');
    assert.equal(current.textContent, 'Question **one**?SECRET ANSWER'); assert.equal(current.querySelector('textarea'), null);
    assert.deepEqual([...editor.querySelectorAll('textarea')].map(node => node.value), ['Clearer?', 'Yes.']);
    assert.equal(editor.querySelector('.fc-markdown'), null); assert.equal(others.length, 0);
    click(h, 'Cancel', dialog); assert.equal(operationCalls(h, 'save-cue').length, 0);
    dialog = await rephrase(); assert.equal(operationCalls(h, 'rephrase-side-question-card').length, 1);
    change(dialog.querySelectorAll('textarea')[1], 'Yes, always.');
    click(h, 'Replace card', dialog); await flush();
    assert.deepEqual(operationCalls(h, 'save-cue')[0][1], { propositionId: 'p1', cueId: 'c1', question: 'Clearer?', answer: 'Yes, always.', version: 1 });
    assert.equal(dialog.isConnected, false);
    const card = surfaceRoot(h).querySelector('.fc-review-card').textContent;
    assert.ok(card.includes('Clearer?') && card.includes('Yes, always.')); assert.equal(card.includes('SECRET ANSWER'), false);
  } finally { h.dispose(); }
});

test('Edit new flashcard opens the created card, not the reviewed one', async () => {
  const h = await setup(h => {
    Object.assign(h.overrides, {
      'ask-side-question': () => ({ conversationId: 's1' }),
      'get-side-question': ({ conversationId }) => conversationId ? { conversationId, messages: [{ role: 'user', text: 'Why?' }, { role: 'assistant', text: 'So.' }], answering: false } : null,
      'create-side-question-card': async () => { const { propositionId, cueId } = await h.ctx.call('create-cue', { propositionId: 'p1', question: 'New?', answer: 'Yes.', requestId: 'r1' }); return { propositionId, cueId }; },
    });
  });
  try {
    click(h, 'Review', rowNode(h, 'deck:d1')); await flush(); click(h, 'Reveal answer', surfaceRoot(h)); await flush();
    click(h, 'Ask a side question', surfaceRoot(h));
    const panel = h.handles.findLast(handle => handle.kind === 'side-question');
    await panel.props.onAsk('Why?'); await flush();
    const act = async label => { await panel.props.actions.find(action => action.label === label).onSelect(); await flush(); };
    await act('Create flashcard');
    let dialog = h.handles.findLast(handle => handle.kind === 'dialog' && !handle.disposed).container;
    assert.equal(dialog.getAttribute('aria-label'), 'Edit cue'); assert.equal(dialog.querySelector('textarea').value, 'New?');
    assert.equal(h.handles.filter(handle => handle.kind === 'dialog' && !handle.disposed).length, 1);
    click(h, 'Cancel', dialog); await flush();
    await act('Edit new flashcard');
    dialog = h.handles.findLast(handle => handle.kind === 'dialog' && !handle.disposed).container;
    assert.equal(dialog.getAttribute('aria-label'), 'Edit cue'); assert.equal(dialog.querySelector('textarea').value, 'New?');
    assert.equal(operationCalls(h, 'create-side-question-card').length, 1, 'reopening needs no new generation');
  } finally { h.dispose(); }
});

const pendingCardOperations = {
  create: { label: 'Create flashcard', rpc: 'create-side-question-card', title: 'Edit cue', save: 'Save' },
  rephrase: { label: 'Rephrase flashcard', rpc: 'rephrase-side-question-card', title: 'Rephrase flashcard', save: 'Replace card' },
};
const liveCardDialogs = h => h.handles.filter(handle => handle.kind === 'dialog' && !handle.disposed);

// All tickets, cues and targets are distinct. The generic fixture's default
// save-cue writes its first cue regardless of the requested IDs; override it
// here so accidentally editing the current review card can never pass.
async function pendingSideReview() {
  const waiting = new Map(), letters = ['A', 'B', 'C', 'D'];
  const h = await setup(h => {
    h.state.propositions = letters.map(letter => ({
      id: 'target-' + letter, name: 'Target ' + letter, statement: 'Statement ' + letter,
      memberships: ['d1'], cues: [{ id: 'cue-' + letter, question: 'Question ' + letter + '?', answer: 'Answer ' + letter }],
      schedule: { state: 2, due: '2026-01-01' }, archived: false, version: 1,
    }));
    h.state.decks[0].propositionIds = h.state.propositions.map(p => p.id);
    h.state.decks[0].due = letters.length;
    h.state.statistics.states.review = letters.length;
    let index = 0;
    const letterFromTicket = ticketId => ticketId.slice('ticket-'.length);
    Object.assign(h.overrides, {
      'next-review': () => {
        const letter = letters[index++];
        return { ticket: letter ? { id: 'ticket-' + letter, propositionId: 'target-' + letter, cueId: 'cue-' + letter,
          question: 'Question ' + letter + '?', propositionName: 'Target ' + letter } : null,
          remaining: Math.max(0, letters.length - index) };
      },
      'reveal-review': ({ ticketId }) => ({ answer: 'Answer ' + letterFromTicket(ticketId), intervals: { 1: 60000, 2: 300000, 3: 600000, 4: 86400000 } }),
      'rate-review': ({ ticketId }) => {
        const proposition = h.state.propositions.find(p => p.id === 'target-' + letterFromTicket(ticketId));
        assert.ok(proposition, 'rating uses a known ticket'); proposition.version++; h.state.revision++;
        return { ok: true };
      },
      'ask-side-question': ({ cueId }) => ({ conversationId: 'side-' + cueId }),
      'get-side-question': ({ conversationId }) => conversationId ? { conversationId, messages: [{ role: 'user', text: 'Why?' }, { role: 'assistant', text: 'Because.' }], answering: false } : null,
      'save-cue': input => {
        const p = h.state.propositions.find(p => p.id === input.propositionId);
        assert.ok(p, 'save targets an existing proposition');
        const cue = p.cues.find(c => c.id === input.cueId);
        assert.ok(cue, 'save targets an existing cue on that proposition');
        assert.equal(input.version, p.version, 'uses latest loaded proposition version');
        Object.assign(cue, { question: input.question, answer: input.answer }); p.version++; h.state.revision++;
        return structuredClone(h.state);
      },
      'create-side-question-card': async input => {
        const job = deferred(); waiting.set('create:' + input.cueId, job);
        await job.promise;
        const { propositionId, cueId } = await h.ctx.call('create-cue', { propositionId: input.propositionId,
          question: 'Generated from ' + input.cueId, answer: 'Generated answer', requestId: input.requestId });
        return { propositionId, cueId };
      },
      'rephrase-side-question-card': async input => {
        const job = deferred(); waiting.set('rephrase:' + input.cueId, job);
        await job.promise;
        return { card: { question: 'Rephrased ' + input.cueId, answer: 'Rephrased answer' } };
      },
    });
  });
  const reveal = async () => { click(h, 'Reveal answer', surfaceRoot(h)); await flush(); };
  const advance = async () => { click(h, 'Good · 10m', surfaceRoot(h)); await flush(); };
  const begin = async (kind, letter) => {
    const operation = pendingCardOperations[kind];
    click(h, 'Ask a side question', surfaceRoot(h));
    const panel = h.handles.findLast(handle => handle.kind === 'side-question' && !handle.disposed);
    await panel.props.onAsk('Why?'); await flush();
    const action = panel.props.actions.find(action => action.label === operation.label);
    assert.ok(action && !action.disabled);
    const running = Promise.resolve(action.onSelect()); await flush();
    const job = waiting.get(kind + ':cue-' + letter);
    assert.ok(job, 'generation was started on the expected cue before advancing');
    const request = operationCalls(h, operation.rpc).at(-1)[1];
    assert.deepEqual([request.propositionId, request.cueId], ['target-' + letter, 'cue-' + letter]);
    return { panel, job, running };
  };
  click(h, 'Review', rowNode(h, 'deck:d1')); await flush(); await reveal();
  return { h, reveal, advance, begin };
}

for (const kind of Object.keys(pendingCardOperations)) {
  test(kind + ' completes on its original flashcard after three review advances', async () => {
    const { h, reveal, advance, begin } = await pendingSideReview();
    try {
      const request = await begin(kind, 'A');
      for (const letter of ['B', 'C', 'D']) {
        await advance(); await reveal();
        assert.match(surfaceRoot(h).querySelector('.fc-review-card').textContent, new RegExp('Question ' + letter + '\\?'));
      }
      assert.equal(request.panel.disposed, true, 'card advance closes only the old side window');
      assert.deepEqual(operationCalls(h, 'rate-review').map(([, input]) => input.ticketId), ['ticket-A', 'ticket-B', 'ticket-C']);
      assert.equal(operationCalls(h, 'next-review').length, 4);
      assert.equal(liveCardDialogs(h).length, 0);
      const review = surfaceRoot(h);
      const current = review.querySelector('.fc-review-card').textContent;
      const progress = review.querySelector('.fc-review-remaining').textContent;
      const untouched = structuredClone(h.state.propositions.slice(1));
      const schedule = structuredClone(h.state.propositions[0].schedule);
      request.job.resolve(); await flush(); await flush();
      const dialogs = liveCardDialogs(h);
      assert.equal(dialogs.length, 1, 'completion opens one editor without navigating away');
      const dialog = dialogs[0].container, operation = pendingCardOperations[kind];
      assert.equal(dialog.getAttribute('aria-label'), operation.title);
      const [question, answer] = dialog.querySelectorAll('textarea');
      assert.equal(question.value, kind === 'create' ? 'Generated from cue-A' : 'Rephrased cue-A');
      if (kind === 'rephrase') assert.equal(dialog.querySelector('.fc-review-card').textContent, 'Question A?Answer A');
      assert.ok(!dialog.textContent.includes('Question D?'), 'current review is not the dialog target');
      const origin = h.state.propositions[0];
      const cue = kind === 'create' ? origin.cues.find(cue => cue.id !== 'cue-A') : origin.cues[0];
      assert.ok(cue);
      const version = origin.version;
      change(answer, 'Edited ' + kind + ' result');
      click(h, operation.save, dialog); await flush(); await request.running; await flush();
      assert.equal(liveCardDialogs(h).length, 0);
      assert.deepEqual(operationCalls(h, 'save-cue').map(([, input]) => input), [{
        propositionId: 'target-A', cueId: cue.id, question: question.value, answer: 'Edited ' + kind + ' result', version,
      }]);
      assert.equal(cue.answer, 'Edited ' + kind + ' result');
      assert.deepEqual(origin.schedule, schedule);
      assert.deepEqual(h.state.propositions.slice(1), untouched);
      assert.equal(surfaceRoot(h), review, 'same review surface survives the editor');
      assert.equal(review.querySelector('.fc-review-card').textContent, current);
      assert.equal(review.querySelector('.fc-review-remaining').textContent, progress);
      assert.equal(operationCalls(h, pendingCardOperations[kind].rpc).length, 1);
      assert.equal(operationCalls(h, 'next-review').length, 4);
      await advance();
      assert.deepEqual(operationCalls(h, 'rate-review').map(([, input]) => input.ticketId), ['ticket-A', 'ticket-B', 'ticket-C', 'ticket-D']);
      assert.equal(operationCalls(h, 'next-review').length, 5);
    } finally { h.dispose(); }
  });

  test(kind + ' completion respects explicitly closing its side question before advancing', async () => {
    const { h, reveal, advance, begin } = await pendingSideReview();
    try {
      const request = await begin(kind, 'A');
      request.panel.props.onClose();
      assert.equal(request.panel.disposed, true);
      await advance(); await reveal();
      request.job.resolve(); await request.running; await flush();
      assert.equal(liveCardDialogs(h).length, 0, 'explicit close cancels the unsolicited popup, not accepted work');
      assert.match(surfaceRoot(h).querySelector('.fc-review-card').textContent, /Question B\?/);
      assert.equal(operationCalls(h, 'save-cue').length, 0);
      assert.equal(h.state.propositions[0].cues.length, kind === 'create' ? 2 : 1);
    } finally { h.dispose(); }
  });

  test(kind + ' completion does not open into a replacement review', async () => {
    const { h, reveal, advance, begin } = await pendingSideReview();
    try {
      const request = await begin(kind, 'A');
      await advance(); closeSurface(h); await flush();
      click(h, 'Review', rowNode(h, 'deck:d1')); await flush(); await reveal();
      const current = surfaceRoot(h).querySelector('.fc-review-card').textContent;
      request.job.resolve(); await request.running; await flush();
      assert.equal(liveCardDialogs(h).length, 0);
      assert.equal(surfaceRoot(h).querySelector('.fc-review-card').textContent, current);
      assert.equal(operationCalls(h, 'save-cue').length, 0);
    } finally { h.dispose(); }
  });

  test(kind + ' failure after advancing cannot open an editor or change review progress', async () => {
    const { h, reveal, advance, begin } = await pendingSideReview();
    try {
      const request = await begin(kind, 'A');
      await advance(); await reveal();
      request.job.reject(new Error('Synthetic generation failed')); await request.running; await flush();
      assert.equal(liveCardDialogs(h).length, 0);
      assert.match(surfaceRoot(h).querySelector('.fc-review-card').textContent, /Question B\?/);
      assert.deepEqual(operationCalls(h, 'rate-review').map(([, input]) => input.ticketId), ['ticket-A']);
      assert.equal(operationCalls(h, 'save-cue').length, 0);
      assert.equal(h.state.propositions[0].cues.length, 1);
    } finally { h.dispose(); }
  });
}

test('overlapping side-question completions queue one editor at a time in completion order', async () => {
  const { h, reveal, advance, begin } = await pendingSideReview();
  try {
    const a = await begin('create', 'A');
    await advance(); await reveal();
    const b = await begin('rephrase', 'B');
    await advance(); await reveal();
    const current = surfaceRoot(h).querySelector('.fc-review-card').textContent;
    b.job.resolve(); await flush(); await flush();
    let dialogs = liveCardDialogs(h);
    assert.equal(dialogs.length, 1);
    const bDialog = dialogs[0].container;
    assert.equal(bDialog.getAttribute('aria-label'), 'Rephrase flashcard');
    assert.equal(bDialog.querySelector('textarea').value, 'Rephrased cue-B');
    a.job.resolve(); await flush(); await flush();
    assert.deepEqual(liveCardDialogs(h), dialogs, 'second completion cannot steal or stack over the first dialog');
    click(h, 'Replace card', bDialog); await flush(); await b.running; await flush();
    dialogs = liveCardDialogs(h); assert.equal(dialogs.length, 1);
    const aDialog = dialogs[0].container;
    assert.equal(aDialog.getAttribute('aria-label'), 'Edit cue');
    assert.equal(aDialog.querySelector('textarea').value, 'Generated from cue-A');
    const created = h.state.propositions[0].cues.find(c => c.id !== 'cue-A');
    click(h, 'Save', aDialog); await flush(); await a.running; await flush();
    assert.equal(liveCardDialogs(h).length, 0);
    assert.deepEqual(operationCalls(h, 'save-cue').map(([, input]) => [input.propositionId, input.cueId]), [['target-B', 'cue-B'], ['target-A', created.id]]);
    assert.equal(surfaceRoot(h).querySelector('.fc-review-card').textContent, current);
    assert.deepEqual(operationCalls(h, 'rate-review').map(([, input]) => input.ticketId), ['ticket-A', 'ticket-B']);
  } finally { h.dispose(); }
});
