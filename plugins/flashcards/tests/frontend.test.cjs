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
  const kind = key.startsWith('folder:') ? 'Folder' : key.includes(':cue:') ? 'Cue' : key.includes(':p:') ? 'Proposition' : 'Deck';
  click(h, `${kind} actions`, rowNode(h, key)); return document.querySelector('[role=menu]');
}
function closeSurface(h) { const surface = h.handles.findLast(handle => handle.kind === 'surface' && !handle.disposed); assert.ok(surface); click(h, 'Close', surface.container); }
const surfaceRoot = h => h.handles.findLast(handle => handle.kind === 'surface' && !handle.disposed).container;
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
function settingsRow(h, key) {
  const handle = h.handles.find(handle => handle.kind === 'rows' && !handle.disposed && handle.props.rows.some(row => row.key === key));
  assert.ok(handle, `Missing settings row: ${key}`);
  return handle.props.rows.find(row => row.key === key);
}
const picker = (h, kind) => h.handles.findLast(handle => handle.kind === kind && !handle.disposed);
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
function assertModelRows(h, hidden) {
  const overrides = h.settings.querySelector('.fc-model-overrides'); assert.ok(overrides); assert.equal(overrides.hidden, hidden);
  for (const name of ['fc-model-row', 'fc-thinking-row']) {
    const row = h.settings.querySelector(`.${name}`); assert.ok(row, `Missing ${name}`); assert.equal(row.hidden, hidden);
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
    assert.deepEqual([...dialog.querySelectorAll('.fc-label')].map(node => node.textContent), ['Name', 'Question (Markdown)', 'Answer (Markdown)']);
    assert.equal(dialog.querySelectorAll('textarea.fc-input').length, 2); assert.ok(!dialog.querySelector('select'));
    const [name, question, answer] = dialog.querySelectorAll('.fc-field .fc-input');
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
    assert.deepEqual([...dialog.querySelectorAll('.fc-label')].map(node => node.textContent), ['Question (Markdown)', 'Answer (Markdown)']);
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
    const fields = [...dialog.querySelectorAll('.fc-input')]; change(fields[0], 'Keep my draft');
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
    const fields = [...dialog.querySelectorAll('.fc-input')]; ['Target', 'Question', 'Answer'].forEach((value, i) => change(fields[i], value));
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
    assert.deepEqual([...deckToolbar.querySelectorAll('button')].map(button => button.textContent), ['Create deck', 'New folder', 'Import cards…']);
    assert.ok(panel.contains(h.app.querySelector('.fc-selection-actions')));
    assert.ok(panel.contains(tree(h).container));
    assert.equal(panel.contains(toolbar), false);
  } finally { h.dispose(); }
});

test('file chooser is independent of graph selection, multi-file unrestricted and cancellation never starts conversion', async () => {
  const h = await setup();
  try {
    const button = buttonNamed(h.app, fileButtonLabel); assert.ok(button); assert.equal(button.disabled, false);
    assert.equal(buttonNamed(h.app, 'Generate').disabled, true);
    const input = fileInput(h); assert.ok(input.hidden || input.closest('[hidden]'));
    assert.equal(input.hasAttribute('multiple'), true); assert.equal(input.getAttribute('accept') || '', '');
    assert.equal(input.getAttribute('aria-label'), 'Choose one or more files for flashcards');
    let openings = 0; input.addEventListener('click', () => openings++);
    click(h, fileButtonLabel); assert.equal(openings, 1);
    input.dispatchEvent(new document.defaultView.Event('cancel')); chooseFiles(h, []); await flush();
    assert.equal(h.conversions.length, 0); assert.equal(operationCalls(h, 'preflight-file').length, 0);
    assert.equal(operationCalls(h, 'preflight-files').length, 0);
    assert.equal(operationCalls(h, 'start-generation').length, 0); assert.equal(button.disabled, false);
    click(h, fileButtonLabel); assert.equal(openings, 2, 'cancelled chooser can be reopened immediately');
  } finally { h.dispose(); }
});

test('older hosts disable file conversion with an update hint but keep graph generation and review available', async () => {
  const h = await setup(h => { delete h.ctx.documents; });
  try {
    const fileButton = buttonNamed(h.app, fileButtonLabel); assert.ok(fileButton); assert.ok(fileButton.disabled);
    assert.match(`${fileButton.title} ${h.app.textContent}`, /update LearnHarness/i);
    click(h, 'Pick nodes'); click(h, 'Generate'); await flush();
    assert.equal(operationCalls(h, 'preflight').length, 1); assert.equal(operationCalls(h, 'preflight-file').length, 0);
    click(h, 'Cancel', document.querySelector('[role=dialog]'));
    click(h, 'Review', rowNode(h, 'deck:d1')); await flush();
    assert.equal(operationCalls(h, 'next-review').length, 1);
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

test('file conversion rejects more than 20 files before host conversion and remains reusable', async () => {
  const h = await setup();
  try {
    const tooMany = Array.from({ length: 21 }, (_, i) => uploadedFile(`File-${i + 1}.pdf`));
    chooseFiles(h, tooMany); await flush();
    assert.equal(h.conversions.length, 0);
    assert.equal(operationCalls(h, 'preflight-file').length, 0);
    assert.equal(operationCalls(h, 'preflight-files').length, 0);
    assert.equal(h.app.querySelector('[role=alert]').textContent, 'Choose at most 20 files at a time.');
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
    assert.equal(controls.length, 4, 'two context actions, Move to folder and Clear');
    const [review, practice, move, clear] = controls;
    const labels = () => [...actions.querySelectorAll('button')].map(button => button.getAttribute('aria-label') || button.textContent);
    const assertStable = () => {
      assert.equal(actions.hidden, false); assert.ok(actions.isConnected);
      assert.deepEqual(h.handles.filter(handle => handle.kind === 'button' && handle.props.label !== 'Delete selected' && actions.contains(handle.container)), controls);
      assert.ok(controls.every(handle => !handle.disposed));
    };
    assertStable(); assert.deepEqual(labels(), ['Review all', 'Practice all', 'Move to folder…', 'Clear']);
    assert.equal(move.props.disabled, true);
    assert.equal(review.props.disabled, false); assert.equal(practice.props.disabled, false); assert.equal(clear.props.disabled, true);
    const count = [...actions.querySelectorAll('span')].find(node => node.textContent === '0 selected'); assert.ok(count);
    assert.equal(count.parentElement, clear.container.parentElement, 'count and Clear share a right-hand group');
    assert.equal(count.parentElement, actions.querySelector('.fc-selection-summary'));
    const scopeActions = actions.querySelector('.fc-scope-actions');
    assert.ok(scopeActions.contains(review.container)); assert.ok(scopeActions.contains(practice.container));
    assert.equal(scopeActions.compareDocumentPosition(count.parentElement) & 4, 4);
    assert.notEqual(count.parentElement, actions); assert.equal(count.parentElement.contains(review.container), false);
    select(h, 'deck:d1');
    assertStable(); assert.deepEqual(labels(), ['Review selected', 'Practice selected', 'Move to folder…', 'Delete selected', 'Clear']);
    assert.equal(move.props.disabled, false);
    assert.equal(count.textContent, '1 selected'); assert.equal(clear.props.disabled, false);
    assert.equal(review.props.disabled, false); assert.equal(practice.props.disabled, false);
    assert.equal([...actions.querySelectorAll('button')].some(node => /^(Review|Practice) all$/.test(node.textContent)), false);
    h.state.revision++; h.notify(); await flush(); assertStable();
    change(h.app.querySelector('input[type=search]'), 'does not match anything'); assertStable();
    assert.equal(count.textContent, '1 selected', 'search does not discard hidden selections');
    click(h, 'Clear'); await flush(); assertStable(); assert.deepEqual(labels(), ['Review all', 'Practice all', 'Move to folder…', 'Clear']);
    assert.equal(move.props.disabled, true);
    assert.equal(count.textContent, '0 selected'); assert.equal(clear.props.disabled, true);
    change(h.app.querySelector('input[type=search]'), '');
    select(h, 'deck:d2'); assertStable(); assert.deepEqual(labels(), ['Review selected', 'Practice selected', 'Move to folder…', 'Delete selected', 'Clear']);
    assert.equal(move.props.disabled, false);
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
    assert.ok(card.textContent.includes('SECRET ANSWER')); assert.equal(card.querySelector('button'), null);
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
    assert.equal(card.querySelector('button, [role=alert]'), null);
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

test('cue menu editor retains failed drafts and sends version; preview and Archive stay distinct', async () => {
  const h = await setup();
  try {
    openAll(h); click(h, 'Edit', menu(h, 'deck:d1:p:p1:cue:c1'));
    const dialog = document.querySelector('[role=dialog]');
    const question = dialog.querySelector('textarea'); question.value = 'Edited draft';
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
    assert.deepEqual(controls.map(b => b.getAttribute('aria-label') || b.textContent), ['Review selected', 'Practice selected', 'Move to folder…', 'Delete selected']);
    assert.ok(controls[3].querySelector('svg')); assert.equal(controls[3].textContent, '');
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
    assert.equal(h.settings.querySelector('.fc-model-settings button'), null, 'no reset/default-thinking buttons remain');
    await picker(h, 'thinking').props.onChange('high');
    assert.equal(h.state.settings.thinkingOverride, 'high');
    await toggle().onChange(true);
    assert.deepEqual(savedSettings(h).at(-1)[1], { modelOverride: null, thinkingOverride: null });
    assert.equal(toggle().value, true); assertModelRows(h, true);
    assert.equal(h.state.settings.modelOverride, null); assert.equal(h.state.settings.thinkingOverride ?? null, null);
    assert.equal(Object.hasOwn(h.state.settings, 'followCheapSlot'), false, 'UI mode is not a new backend setting');
  } finally { h.dispose(); }
});

test('Model settings delegate the full label/toggle row to native rows and keep only a sibling picker row', async () => {
  const h = await setup();
  try {
    h.mountSettings(); await flush();
    const area = h.settings.querySelector('.fc-model-settings'), follow = area.querySelector('.fc-follow-cheap-row');
    assert.ok(follow); assert.equal(follow.parentElement, area, 'the native settings row slot is a direct full-width child');
    assert.equal(area.querySelector('.fc-model-setting,.fc-label'), null, 'no plugin-owned Model label or label wrapper remains');
    assert.equal([...area.children].some(node => node.tagName === 'SPAN'), false);
    const toggle = h.handles.find(handle => handle.kind === 'rows' && !handle.disposed && handle.props.rows.some(row => row.key === 'followCheapSlot'));
    assert.equal(toggle.container, follow);
    assert.deepEqual(toggle.props.rows.map(({ key, label, description, type }) => ({ key, label, description, type })), [{ key: 'followCheapSlot', label: 'Model', description: 'Follow cheap slot', type: 'toggle' }]);
    assert.equal(Object.hasOwn(settingsRow(h, 'followCheapSlot'), 'controlLabel'), false, 'uses the existing native description field, not a caption API');
    assert.equal(follow.getAttribute('style'), null, 'the native row slot adds no inline font or alignment overrides');
    assert.ok(follow.textContent.includes('Model')); assert.ok(follow.textContent.includes('Follow cheap slot'));
    assert.equal(area.querySelector('p'), null, 'the plugin-owned explanatory paragraph is removed');
    assert.equal(area.querySelector('button'), null, 'there are no standalone follow/reset/default-thinking buttons');
    assertModelRows(h, true);
    await settingsRow(h, 'followCheapSlot').onChange(false);
    assert.equal(settingsRow(h, 'followCheapSlot').label, 'Model');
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
    assert.equal(h.settings.querySelector('.fc-model-settings button'), null, 'busy state does not recreate a reset control');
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

test('folders group decks defensively with aggregated cells, leaf-only selection, inline Review/plus, and gear actions without Practice folder', async () => {
  const h = await setup(h => {
    h.state.decks = [
      { id: 'd1', name: 'Cells', folder: 'Biology', newLimit: 20, newToday: 3, due: 2, propositionIds: ['p1'] },
      { id: 'd2', name: 'Genetics', folder: 'biology', newLimit: 10, newToday: 1, due: 4, propositionIds: ['p1', 'p2'] },
      { id: 'd3', name: 'EmptyBio', folder: 'BIOLOGY', newLimit: 5, newToday: 0, due: 0, propositionIds: [] },
      { id: 'd4', name: 'Loose', newLimit: 20, newToday: 0, due: 0, propositionIds: [] },
    ];
    h.state.propositions = [
      { id: 'p1', name: 'ATP', statement: 'Energy molecule', memberships: ['d1', 'd2'], cues: [{ id: 'c1', question: 'What is ATP?', answer: 'Energy.' }], schedule: {}, archived: false, version: 1 },
      { id: 'p2', name: 'DNA', statement: 'Genetic code', memberships: ['d2'], cues: [{ id: 'c2', question: 'What is DNA?', answer: 'Polymer.' }], schedule: {}, archived: false, version: 1 },
    ];
  });
  try {
    // Defensive grouping merges Biology / biology / BIOLOGY into one folder row with first deck's casing and zero duplicate keys.
    assert.deepEqual(tree(h).props.rows.map(r => r.key), ['folder:biology', 'deck:d4']);
    const folderRow = row(h, 'folder:biology');
    assert.deepEqual(folderRow.cells, { propositions: '2', due: '6', new: '4 / 35' });

    const folderDom = rowNode(h, 'folder:biology');
    assert.equal(folderDom.querySelector('.fc-tree-folder-label').textContent, 'Biology');
    assert.equal(folderDom.querySelector('.fc-tree-metadata').textContent, '3 decks');
    assert.ok(folderDom.querySelector('svg.fc-tree-icon'));

    // Folder inline controls: Review + icon-only Create deck in folder + Folder actions gear.
    const moreButtons = [...folderDom.querySelectorAll('.fc-tree-more button')];
    assert.deepEqual(moreButtons.map(b => b.getAttribute('aria-label')), ['Create deck in folder', 'Folder actions']);
    click(h, 'Review', folderDom); await flush();
    assert.deepEqual(operationCalls(h, 'next-review').at(-1)[1], { deckIds: ['d1', 'd2', 'd3'] });
    closeSurface(h);

    // Folder gear menu items (no Practice folder!).
    const folderMenu = menu(h, 'folder:biology');
    assert.deepEqual(
      [...folderMenu.querySelectorAll('[role=menuitem]')].map(b => b.textContent),
      ['Rename folder…', 'Ungroup folder', 'Move up', 'Move down']
    );
    assert.equal(folderMenu.textContent.includes('Practice'), false);
    assert.equal(buttonNamed(folderMenu, 'Move up').disabled, true);
    assert.equal(buttonNamed(folderMenu, 'Move down').disabled, true);
    folderMenu.remove();

    // Leaf-only selection: selecting folder selects child leaf tokens (c1, c2, empty deck d3) and never adds folder:* to selection.
    select(h, 'folder:biology', true);
    assert.equal(row(h, 'folder:biology').selection.checked, true);
    assert.equal(row(h, 'folder:biology').selection.indeterminate, false);
    assert.equal(h.app.querySelector('.fc-selection-summary .fc-muted').textContent, '3 selected');

    // Unselecting one child cue makes folder indeterminate.
    openAll(h);
    select(h, 'deck:d2:p:p2:cue:c2', false);
    assert.equal(row(h, 'folder:biology').selection.checked, false);
    assert.equal(row(h, 'folder:biology').selection.indeterminate, true);

    // Deck Move up / Move down are scoped to the deck's folder.
    const d1Menu = menu(h, 'deck:d1');
    assert.equal(buttonNamed(d1Menu, 'Move up').disabled, true);
    assert.equal(buttonNamed(d1Menu, 'Move down').disabled, false);
    d1Menu.remove();
    const d3Menu = menu(h, 'deck:d3');
    assert.equal(buttonNamed(d3Menu, 'Move up').disabled, false);
    assert.equal(buttonNamed(d3Menu, 'Move down').disabled, true);
    d3Menu.remove();
    const d4Menu = menu(h, 'deck:d4');
    assert.equal(buttonNamed(d4Menu, 'Move up').disabled, true);
    assert.equal(buttonNamed(d4Menu, 'Move down').disabled, true);
    d4Menu.remove();
  } finally { h.dispose(); }
});

test('folder search, revealDeck auto-expansion, folder reorder, Create deck in folder, Deck settings, Rename and Ungroup dialogs work end to end', async () => {
  const h = await setup(h => {
    h.state.decks = [
      { id: 'd1', name: 'Cells', folder: 'Caf\u00E9 Bio', newLimit: 20, newToday: 0, due: 1, propositionIds: ['p1'] },
      { id: 'd2', name: 'Genetics', folder: 'Caf\u00E9 Bio', newLimit: 20, newToday: 0, due: 0, propositionIds: [] },
      { id: 'd3', name: 'Organic', folder: 'Chemistry', newLimit: 20, newToday: 0, due: 0, propositionIds: [] },
    ];
  });
  try {
    const chemMenu = menu(h, 'folder:chemistry');
    assert.equal(buttonNamed(chemMenu, 'Move up').disabled, false);
    assert.equal(buttonNamed(chemMenu, 'Move down').disabled, true);
    // Reorder Chemistry up.
    click(h, 'Move up', chemMenu); await flush();
    assert.deepEqual(operationCalls(h, 'reorder').at(-1)[1], { kind: 'folder', id: 'Chemistry', direction: -1 });
    assert.deepEqual(tree(h).props.rows.map(r => r.key), ['folder:chemistry', 'folder:caf\u00e9 bio']);

    // Search matching folder name (via NFD) shows all child decks of that folder and hides non-matching folders.
    const search = h.app.querySelector('input[type=search]');
    change(search, 'cafe\u0301');
    assert.deepEqual(tree(h).props.rows.map(r => r.key), ['folder:caf\u00e9 bio']);
    assert.deepEqual(row(h, 'folder:caf\u00e9 bio').children.map(r => r.key), ['deck:d1', 'deck:d2']);
    // Folder reorder disabled during search.
    const searchMenu = menu(h, 'folder:caf\u00e9 bio');
    assert.equal(buttonNamed(searchMenu, 'Move up').disabled, true);
    assert.equal(buttonNamed(searchMenu, 'Move down').disabled, true);
    searchMenu.remove();

    // Search matching a single child deck shows only that child inside its folder.
    change(search, 'Genetics');
    assert.deepEqual(tree(h).props.rows.map(r => r.key), ['folder:caf\u00e9 bio']);
    assert.deepEqual(row(h, 'folder:caf\u00e9 bio').children.map(r => r.key), ['deck:d2']);

    // Search with no match hides folders.
    change(search, 'nonexistent');
    assert.deepEqual(tree(h).props.rows, []);
    change(search, '');

    // Folder plus button opens Create deck prefilled with the folder name and datalist options.
    click(h, 'Create deck in folder', rowNode(h, 'folder:chemistry'));
    const createDlg = document.querySelector('[role=dialog]');
    assert.equal(createDlg.getAttribute('aria-label'), 'Create deck');
    const [nameInput, folderInput] = createDlg.querySelectorAll('.fc-field .fc-input');
    assert.equal(folderInput.value, 'Chemistry');
    const listId = folderInput.getAttribute('list');
    assert.ok(listId);
    assert.deepEqual([...createDlg.querySelectorAll(`datalist#${listId} option`)].map(o => o.value), ['Chemistry', 'Caf\u00E9 Bio']);
    change(nameInput, 'Inorganic');
    click(h, 'Create', createDlg); await flush();
    assert.deepEqual(operationCalls(h, 'create-deck').at(-1)[1], { name: 'Inorganic', folder: 'Chemistry' });

    // Rename folder dialog.
    click(h, 'Rename folder…', menu(h, 'folder:chemistry'));
    const renameDlg = document.querySelector('[role=dialog]');
    assert.equal(renameDlg.getAttribute('aria-label'), 'Rename folder');
    change(renameDlg.querySelector('.fc-folder-input'), 'Organic Chemistry');
    click(h, 'Save', renameDlg); await flush();
    assert.deepEqual(operationCalls(h, 'rename-folder').at(-1)[1], { from: 'Chemistry', to: 'Organic Chemistry' });
    assert.ok(row(h, 'folder:organic chemistry'));

    // Ungroup folder dialog shows exact confirmation wording and moves decks to top level.
    click(h, 'Ungroup folder', menu(h, 'folder:organic chemistry'));
    const ungroupDlg = document.querySelector('[role=dialog]');
    assert.equal(ungroupDlg.getAttribute('aria-label'), 'Ungroup folder?');
    assert.ok(ungroupDlg.textContent.includes("Decks in 'Organic Chemistry' will move to the top level. No decks or cards will be deleted."));
    click(h, 'Ungroup', ungroupDlg); await flush();
    assert.deepEqual(operationCalls(h, 'ungroup-folder').at(-1)[1], { folder: 'Organic Chemistry' });
    assert.deepEqual(tree(h).props.rows.map(r => r.key), ['folder:caf\u00e9 bio', 'deck:d3', 'deck:d4']);

    // revealDeck auto-expands parent folder when opening an existing file deck inside a collapsed folder.
    h.state.decks.find(d => d.id === 'd1').sourceId = 'file-src-1';
    h.overrides['preflight-file'] = async () => ({ existingSourceId: 'file-src-1', name: 'Cells' });
    assert.equal(row(h, 'folder:caf\u00e9 bio').disclosure.expanded, false);
    chooseFiles(h, [uploadedFile('Cells.pdf')]); await flush();
    assert.equal(row(h, 'folder:caf\u00e9 bio').disclosure.expanded, true);
    assert.equal(row(h, 'deck:d1').disclosure.expanded, true);
    assert.ok(rowNode(h, 'deck:d1'));

    // Deck settings can assign and clear a deck's folder.
    click(h, 'Deck settings', menu(h, 'deck:d3'));
    const settingsDlg = document.querySelector('[role=dialog]');
    assert.equal(settingsDlg.getAttribute('aria-label'), 'Deck settings');
    change(settingsDlg.querySelector('.fc-folder-input'), 'Caf\u00E9 Bio');
    click(h, 'Save', settingsDlg); await flush();
    assert.deepEqual(operationCalls(h, 'save-deck').at(-1)[1], { id: 'd3', name: 'Organic', newLimit: 20, folder: 'Caf\u00E9 Bio' });
    assert.equal(row(h, 'folder:caf\u00e9 bio').children.map(r => r.key).includes('deck:d3'), true);

    click(h, 'Deck settings', menu(h, 'deck:d3'));
    const clearDlg = document.querySelector('[role=dialog]');
    change(clearDlg.querySelector('.fc-folder-input'), '');
    click(h, 'Save', clearDlg); await flush();
    assert.deepEqual(operationCalls(h, 'save-deck').at(-1)[1], { id: 'd3', name: 'Organic', newLimit: 20, folder: null });
    assert.equal(tree(h).props.rows.map(r => r.key).includes('deck:d3'), true);
  } finally { h.dispose(); }
});

test('file generation confirmation sends optional folder on new uploads only, omits folder on retry, and handles 80-char accented folder names', async () => {
  const longAccented = `${'Caf\u00E9-'.repeat(16)}`; // 80 chars
  assert.equal(longAccented.length, 80);
  const h = await setup();
  try {
    // New file upload shows folder input and sends folder when populated.
    chooseFiles(h, [uploadedFile('Bio.pdf')]); await flush();
    const dlg = document.querySelector('[role=dialog]');
    const folderInput = dlg.querySelector('.fc-folder-input');
    assert.ok(folderInput, 'new file upload renders optional folder field');
    assert.equal(folderInput.maxLength, 80);
    change(folderInput, longAccented);
    click(h, 'Start', dlg); await flush();
    const startCall = operationCalls(h, 'start-generation').at(-1)[1];
    assert.equal(startCall.folder, longAccented);
    assert.equal(rowNode(h, `folder:${longAccented.toLowerCase()}`).querySelector('.fc-tree-folder-label').textContent, longAccented);

    // File retry confirmation omits folder input completely.
    fileBatch(h, { status: 'partial', failedChunkIds: ['file-chunk'], chunks: [{ id: 'file-chunk', status: 'failed' }] });
    await flush();
    click(h, 'Retry failed…'); await flush();
    const retryDlg = document.querySelector('[role=dialog]');
    assert.equal(retryDlg.querySelector('.fc-folder-input'), null, 'retry confirmation must not show folder field');
    click(h, 'Start', retryDlg); await flush();
    const retryStart = operationCalls(h, 'start-generation').at(-1)[1];
    assert.equal(Object.hasOwn(retryStart, 'folder'), false);
  } finally { h.dispose(); }
});

test('multi-file conversion runs strictly serially (maxInFlight=1), renders plain-text notices and optional folder, and reveals first created deck', async () => {
  let inFlight = 0, maxInFlight = 0;
  const gates = [deferred(), deferred()];
  let callIndex = 0;
  const h = await setup(h => {
    h.overrides.toMarkdown = async file => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const idx = callIndex++;
      await gates[idx].promise;
      inFlight--;
      return {
        name: file.name,
        markdown: `# ${file.name}\n\nFact from ${file.name}.`,
        notices: idx === 0 ? ['<img src=x onerror=alert(1)>'] : [],
      };
    };
  });
  try {
    chooseFiles(h, [uploadedFile('Alpha.pdf'), uploadedFile('Beta.pdf')]); await flush();
    assert.equal(h.conversions.length, 1, 'second conversion waits until first finishes');
    assert.match(h.app.querySelector('.fc-file-status').textContent, /Converting file 1 of 2 \(Alpha\.pdf\)/);
    gates[0].resolve(); await flush();
    assert.equal(h.conversions.length, 2);
    assert.match(h.app.querySelector('.fc-file-status').textContent, /Converting file 2 of 2 \(Beta\.pdf\)/);
    gates[1].resolve(); await flush();
    assert.equal(maxInFlight, 1, 'conversions never overlap');
    assert.equal(operationCalls(h, 'preflight-file').length, 0);
    assert.equal(operationCalls(h, 'preflight-files').length, 1);
    const dlg = document.querySelector('[role=dialog]');
    assert.ok(dlg);
    const list = dlg.querySelector('.fc-batch-file-list');
    assert.ok(list, 'renders scrollable file list');
    assert.equal(dlg.querySelector('img'), null, 'notices stay plain text');
    assert.ok(list.textContent.includes('<img src=x onerror=alert(1)>'));
    assert.ok(list.textContent.includes('Alpha.pdf'));
    assert.ok(list.textContent.includes('Beta.pdf'));
    change(dlg.querySelector('.fc-folder-input'), 'Anatomy');
    click(h, 'Start', dlg); await flush();
    const startInput = operationCalls(h, 'start-generation').at(-1)[1];
    assert.equal(startInput.folder, 'Anatomy');
    assert.equal(row(h, 'folder:anatomy').disclosure.expanded, true);
    assert.ok(rowNode(h, 'deck:file-deck-1'));
    assert.ok(rowNode(h, 'deck:file-deck-2'));
  } finally { h.dispose(); }
});

test('multi-file conversion retries busy 409 errors and succeeds without losing the file', async () => {
  let attempts = 0;
  const h = await setup(h => {
    h.overrides.toMarkdown = async file => {
      if (file.name === 'Busy.pdf' && attempts === 0) {
        attempts++;
        throw new Error('Document conversion is busy. Try again.');
      }
      return { name: file.name, markdown: `# ${file.name}\n\nContent.`, notices: [] };
    };
  });
  try {
    chooseFiles(h, [uploadedFile('First.pdf'), uploadedFile('Busy.pdf')]);
    await new Promise(resolve => setTimeout(resolve, 350));
    await flush();
    assert.equal(attempts, 1);
    assert.equal(operationCalls(h, 'preflight-files').length, 1);
    assert.deepEqual(operationCalls(h, 'preflight-files')[0][1].files.map(f => f.name), ['First.pdf', 'Busy.pdf']);
    assert.ok(document.querySelector('[role=dialog]'));
  } finally { h.dispose(); }
});

test('inline Cancel aborts multi-file conversion cleanly with zero errors and zero preflight-files calls', async () => {
  const gate = deferred();
  const h = await setup(h => {
    h.overrides.toMarkdown = (file, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      gate.promise.then(resolve, reject);
    });
  });
  try {
    chooseFiles(h, [uploadedFile('One.pdf'), uploadedFile('Two.pdf')]); await flush();
    const cancelBtn = buttonNamed(h.app.querySelector('.fc-file-status-row'), 'Cancel');
    assert.ok(cancelBtn, 'inline Cancel button appears during multi-file conversion');
    cancelBtn.click(); await flush();
    assert.equal(h.conversions[0].signal.aborted, true);
    assert.equal(h.app.querySelector('[role=alert]').textContent, '');
    assert.equal(operationCalls(h, 'preflight-files').length, 0);
    assert.equal(document.querySelector('[role=dialog]'), null);
    assert.equal(buttonNamed(h.app, fileButtonLabel).disabled, false);
  } finally { h.dispose(); }
});

test('multi-file partial conversion failure continues remaining files and all-existing batch opens first deck with status', async () => {
  const h = await setup(h => {
    h.overrides.toMarkdown = async file => {
      if (file.name === 'Broken.bin') throw new Error('Unsupported format');
      return { name: file.name, markdown: `# ${file.name}\n\nBody.`, notices: [] };
    };
  });
  try {
    chooseFiles(h, [uploadedFile('Good.pdf'), uploadedFile('Broken.bin')]); await flush();
    assert.equal(operationCalls(h, 'preflight-files').length, 1);
    const dlg = document.querySelector('[role=dialog]');
    assert.ok(dlg);
    assert.ok(dlg.querySelector('.fc-batch-file-list').textContent.includes('Broken.bin'));
    assert.ok(dlg.querySelector('.fc-batch-file-list').textContent.includes('Unsupported format'));
    click(h, 'Cancel', dlg); await flush();

    // All files already in library -> opens first existing deck and sets status without confirmation dialog.
    Object.assign(h.state.decks[1], { sourceId: 'src-existing-1', name: 'Existing1.pdf', propositionIds: ['p1'] });
    h.state.propositions[0].memberships.push('d2');
    h.overrides['preflight-files'] = async () => ({
      id: null,
      kind: 'files',
      files: [],
      existingFiles: [{ name: 'Existing1.pdf', existingSourceId: 'src-existing-1', deckId: 'd2' }],
      skippedDuplicates: [],
      chunkCount: 0,
      estimatedTokens: 0,
    });
    chooseFiles(h, [uploadedFile('Existing1.pdf'), uploadedFile('Existing2.pdf')]); await flush();
    assert.equal(document.querySelector('[role=dialog]'), null);
    assert.deepEqual(operationCalls(h, 'open-file-deck').at(-1)[1], { sourceId: 'src-existing-1' });
    assert.equal(h.app.querySelector('.fc-file-status').textContent, 'All selected files are already in your library.');
  } finally { h.dispose(); }
});

test('removing a file in bulk confirmation triggers guarded re-preflight and disables Remove on last remaining file', async () => {
  const re1 = deferred(), re2 = deferred();
  let pfCalls = 0;
  const h = await setup(h => {
    const baseCall = h.ctx.call;
    h.overrides['preflight-files'] = async input => {
      pfCalls++;
      if (pfCalls === 1) {
        return {
          id: 'pf-init', kind: 'files',
          files: input.files.map(f => ({ name: f.name, chunkCount: 1, estimatedTokens: 100 })),
          existingFiles: [], skippedDuplicates: [], chunkCount: input.files.length, estimatedTokens: input.files.length * 100,
          modelLabel: 'Test file model',
        };
      }
      if (pfCalls === 2) return re1.promise;
      if (pfCalls === 3) return re2.promise;
      return baseCall('preflight-files', input);
    };
  });
  try {
    chooseFiles(h, [uploadedFile('A.pdf'), uploadedFile('B.pdf'), uploadedFile('C.pdf')]); await flush();
    const dlg = document.querySelector('[role=dialog]');
    const removeButtons = [...dlg.querySelectorAll('.fc-batch-file-row button')];
    assert.equal(removeButtons.length, 3);
    removeButtons[0].click(); await flush();
    assert.equal(buttonNamed(dlg, 'Start').disabled, true, 'Start disabled while re-preflight is pending');

    re1.resolve({
      id: 'pf-two', kind: 'files',
      files: [{ name: 'B.pdf', chunkCount: 1, estimatedTokens: 100 }, { name: 'C.pdf', chunkCount: 1, estimatedTokens: 100 }],
      existingFiles: [], skippedDuplicates: [], chunkCount: 2, estimatedTokens: 200,
      modelLabel: 'Test file model',
    });
    await flush();
    const twoButtons = [...dlg.querySelectorAll('.fc-batch-file-row button')];
    assert.equal(twoButtons.length, 2);
    assert.equal(twoButtons[0].disabled, false);

    twoButtons[1].click(); await flush();
    re2.resolve({
      id: 'pf-one', kind: 'files',
      files: [{ name: 'B.pdf', chunkCount: 1, estimatedTokens: 90 }],
      existingFiles: [], skippedDuplicates: [], chunkCount: 1, estimatedTokens: 90,
      modelLabel: 'Test file model',
    });
    await flush();

    const remainingRemove = [...dlg.querySelectorAll('.fc-batch-file-row button')];
    assert.equal(remainingRemove.length, 1);
    assert.equal(remainingRemove[0].disabled, true, 'Remove disabled when only 1 ready file remains');
    assert.match(dlg.querySelector('.fc-muted').textContent, /1 file \(approximately 90 input tokens\)/);
  } finally { h.dispose(); }
});

test('renderBatch shows multi-file header, per-file chunk errors, and retries without folder input', async () => {
  const h = await setup();
  try {
    h.state.batch = {
      id: 'multi-batch',
      kind: 'files',
      files: [{ sourceId: 's1', deckId: 'd1', name: 'Lec1.pdf' }, { sourceId: 's2', deckId: 'd2', name: 'Lec2.pdf' }],
      status: 'partial',
      chunks: [
        { id: 'c1', sourceId: 's1', deckId: 'd1', fileName: 'Lec1.pdf', status: 'applied', added: 2 },
        { id: 'c2', sourceId: 's2', deckId: 'd2', fileName: 'Lec2.pdf', status: 'failed', error: 'Worker timeout' },
      ],
      added: 2, completed: 2, total: 2, failedChunkIds: ['c2'],
    };
    h.state.revision++; h.notify(); await flush();
    const panel = h.app.querySelector('.fc-batch');
    assert.ok(panel);
    assert.equal(panel.querySelector('.fc-file-name').textContent, '2 files (Lec1.pdf, Lec2.pdf)');
    assert.equal(panel.querySelector('.fc-error').textContent, 'Lec2.pdf: Worker timeout');
    click(h, 'Retry failed…', panel); await flush();
    assert.deepEqual(operationCalls(h, 'preflight-file-retry').at(-1)[1], { batchId: 'multi-batch' });
    const retryDlg = document.querySelector('[role=dialog]');
    assert.equal(retryDlg.querySelector('.fc-folder-input'), null);
  } finally { h.dispose(); }
});

test('manual Save & Add another rotates requestId only after success, preserves idempotency on retry, locks both buttons in flight, and reveals once on close', async () => {
  const h = await setup();
  try {
    // 1. Create card mode: Save & Add another + failed retry idempotency + inFlight lock + close reveals last card once.
    let failNext = false;
    const inflightGate = deferred();
    let holdNext = false;
    const baseCall = h.ctx.call;
    h.ctx.call = async (op, input) => {
      if (op === 'create-card' && holdNext) { holdNext = false; await inflightGate.promise; }
      const res = await baseCall(op, input);
      if (op === 'create-card' && failNext) { failNext = false; throw new Error('Lost response'); }
      return res;
    };

    click(h, 'Create card', rowNode(h, 'deck:d2'));
    const dlg = document.querySelector('[role=dialog]');
    assert.deepEqual([...dlg.querySelectorAll('.fc-label')].map(n => n.textContent), ['Name', 'Question (Markdown)', 'Answer (Markdown)']);
    const [name, question, answer] = dlg.querySelectorAll('.fc-field .fc-input');
    const status = dlg.querySelector('.fc-create-status');
    assert.ok(status && status.getAttribute('role') === 'status');

    // First save succeeds via Save & Add another
    change(name, 'Card One'); change(question, 'Q1?'); change(answer, 'A1');
    click(h, 'Save & Add another', dlg); await flush();
    assert.equal(document.querySelector('[role=dialog]'), dlg, 'dialog remains open');
    assert.equal(status.textContent, 'Saved (1)');
    assert.equal(name.value, ''); assert.equal(question.value, ''); assert.equal(answer.value, '');
    const firstReqId = operationCalls(h, 'create-card')[0][1].requestId;

    // Second save fails -> requestId MUST NOT rotate, draft retained, error shown
    failNext = true;
    change(name, 'Card Two'); change(question, 'Q2?'); change(answer, 'A2');
    click(h, 'Save & Add another', dlg); await flush();
    assert.ok(dlg.querySelector('[role=alert]').textContent.includes('Lost response'));
    assert.equal(name.value, 'Card Two');
    const failedReqId = operationCalls(h, 'create-card')[1][1].requestId;
    assert.notEqual(failedReqId, firstReqId, 'requestId rotated after first success');

    // Retry second save -> same requestId, error cleared, count increments to Saved (2)
    click(h, 'Save & Add another', dlg); await flush();
    assert.equal(operationCalls(h, 'create-card')[2][1].requestId, failedReqId, 'retry reuses exact same requestId');
    assert.equal(dlg.querySelector('[role=alert]').textContent, '');
    assert.equal(status.textContent, 'Saved (2)');

    // Third save held in flight -> BOTH Save and Save & Add another disabled
    holdNext = true;
    change(name, 'Card Three'); change(question, 'Q3?'); change(answer, 'A3');
    click(h, 'Save & Add another', dlg); await flush();
    assert.equal(buttonNamed(dlg, 'Save').disabled, true);
    assert.equal(buttonNamed(dlg, 'Save & Add another').disabled, true);
    inflightGate.resolve(); await flush();
    assert.equal(status.textContent, 'Saved (3)');
    assert.equal(buttonNamed(dlg, 'Save').disabled, false);
    assert.equal(buttonNamed(dlg, 'Save & Add another').disabled, false);

    // Close dialog via Cancel -> reveals last created card in deck d2
    const search = h.app.querySelector('input[type=search]');
    change(search, 'hide');
    click(h, 'Cancel', dlg); await flush();
    assert.equal(search.value, '', 'closing after Save & Add another reveals last created card');
    assert.equal(row(h, 'deck:d2').disclosure.expanded, true);

    // 2. Add cue mode also supports Save & Add another without breaking label assertions or double-revealing on Save.
    openAll(h);
    click(h, 'Add cue', rowNode(h, 'deck:d1:p:p1'));
    const cueDlg = document.querySelector('[role=dialog]');
    assert.deepEqual([...cueDlg.querySelectorAll('.fc-label')].map(n => n.textContent), ['Question (Markdown)', 'Answer (Markdown)']);
    const [cq, ca] = cueDlg.querySelectorAll('textarea.fc-input');
    change(cq, 'Extra cue 1'); change(ca, 'Extra answer 1');
    click(h, 'Save & Add another', cueDlg); await flush();
    assert.equal(cueDlg.querySelector('.fc-create-status').textContent, 'Saved (1)');
    change(cq, 'Extra cue 2'); change(ca, 'Extra answer 2');
    click(h, 'Save', cueDlg); await flush();
    assert.equal(document.querySelector('[role=dialog]'), null);
    assert.equal(operationCalls(h, 'create-cue').length, 2);
    assert.notEqual(operationCalls(h, 'create-cue')[0][1].requestId, operationCalls(h, 'create-cue')[1][1].requestId);
  } finally { h.dispose(); }
});

test('unmounting library while Create card dialog had Save & Add another does not reveal after unmount', async () => {
  const h = await setup();
  try {
    click(h, 'Create card', rowNode(h, 'deck:d2'));
    const dlg = document.querySelector('[role=dialog]');
    const [name, question, answer] = dlg.querySelectorAll('.fc-field .fc-input');
    change(name, 'Before unmount'); change(question, 'Q?'); change(answer, 'A');
    click(h, 'Save & Add another', dlg); await flush();
    assert.doesNotThrow(() => h.unmount());
  } finally { h.dispose(); }
});

test('direct import keeps AI file chooser first in DOM, defaults 6-heading 60-card MD to ONE deck (never balanced), live-previews switches, and reveals first imported deck', async () => {
  const h = await setup();
  const selectOption = (selectEl, value) => {
    for (const opt of selectEl.querySelectorAll('option')) {
      opt.removeAttribute('selected');
      opt.selected = false;
    }
    const matched = [...selectEl.querySelectorAll('option')].find(opt => opt.value === value);
    if (matched) {
      matched.setAttribute('selected', '');
      matched.selected = true;
    }
    selectEl.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
  };
  const chooseImport = files => {
    const input = h.app.querySelector('.fc-import-file-input');
    assert.ok(input, 'deck toolbar owns .fc-import-file-input');
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
  };
  try {
    // Guardrail #2: first input[type=file] remains .fc-toolbar single-file AI chooser.
    const firstInput = h.app.querySelector('input[type=file]');
    const importInput = h.app.querySelector('.fc-import-file-input');
    assert.notEqual(firstInput, importInput);
    assert.equal(h.app.querySelector('.fc-deck-toolbar').contains(importInput), true);
    assert.equal(importInput.multiple, true);
    assert.match(importInput.accept, /\.md/);
    assert.match(importInput.accept, /\.json/);

    // 6 ## headings, 60 cards total -> MUST default to ONE deck: never balanced, never 6 heading decks.
    const lines = ['# Biophysics', ''];
    let idx = 1;
    for (let s = 1; s <= 6; s++) {
      lines.push(`## Section ${s}`);
      for (let c = 1; c <= 10; c++) {
        lines.push(`### Card ${idx}`, `**Question:** Q${idx}?`, `**Answer:** A${idx}.`, '---');
        idx++;
      }
    }
    chooseImport([new File([lines.join('\n')], 'biophysics.md', { type: 'text/markdown' })]);
    await flush();

    // Zero LLM / document conversion calls.
    assert.equal(h.conversions.length, 0);
    assert.equal(operationCalls(h, 'preflight-file').length, 0);

    const dlg = document.querySelector('[role=dialog]');
    assert.ok(dlg);
    assert.equal(dlg.getAttribute('aria-label'), 'Import flashcards');
    const previewTexts = () => [...dlg.querySelectorAll('.fc-import-preview-item')].map(n => n.textContent);
    assert.deepEqual(previewTexts(), ['Biophysics · 60 cards']);
    const splitSelect = dlg.querySelector('.fc-import-split-select');
    assert.equal(splitSelect.value, 'single');

    // Balanced size splitting stays available as an explicit manual choice.
    selectOption(splitSelect, 'size:30');
    assert.deepEqual(previewTexts(), ['Biophysics (1/2) · 30 cards', 'Biophysics (2/2) · 30 cards']);

    // Switching to manual ## headings live-updates preview to 6 heading decks.
    selectOption(splitSelect, 'headings');
    assert.equal(previewTexts().length, 6);
    assert.equal(previewTexts()[0], 'Section 1 · 10 cards');

    // Switching to balanced max 20 live-updates preview to 3x20.
    selectOption(splitSelect, 'size:20');
    assert.deepEqual(previewTexts(), [
      'Biophysics (1/3) · 20 cards',
      'Biophysics (2/3) · 20 cards',
      'Biophysics (3/3) · 20 cards',
    ]);

    change(dlg.querySelector('.fc-folder-input'), 'Science');
    click(h, 'Import', dlg);
    await flush();

    assert.equal(document.querySelector('[role=dialog]'), null, 'dialog closes after import');
    const importCalls = operationCalls(h, 'import-cards');
    assert.equal(importCalls.length, 1);
    assert.equal(importCalls[0][1].folder, 'Science');
    assert.equal(importCalls[0][1].decks.length, 3);
    assert.equal(row(h, 'folder:science').disclosure.expanded, true, 'revealDeck expands imported folder');
  } finally { h.dispose(); }
});

test('direct import defaults 3-heading 25-card MD to single deck and JSON decks[] to json-decks, and preserves/rotates requestId', async () => {
  const h = await setup();
  const chooseImport = files => {
    const input = h.app.querySelector('.fc-import-file-input');
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
  };
  try {
    // 3 ## headings, 25 cards -> default is single deck (no (1/1) suffix).
    const md25 = [
      '# Anatomy',
      '## Upper Limb',
      ...Array.from({ length: 10 }, (_, i) => `### U${i}\n**Question:** UQ${i}\n**Answer:** UA${i}`),
      '## Lower Limb',
      ...Array.from({ length: 10 }, (_, i) => `### L${i}\n**Question:** LQ${i}\n**Answer:** LA${i}`),
      '## Thorax',
      ...Array.from({ length: 5 }, (_, i) => `### T${i}\n**Question:** TQ${i}\n**Answer:** TA${i}`),
    ].join('\n');
    chooseImport([new File([md25], 'anatomy.md', { type: 'text/markdown' })]);
    await flush();
    let dlg = document.querySelector('[role=dialog]');
    assert.deepEqual([...dlg.querySelectorAll('.fc-import-preview-item')].map(n => n.textContent), ['Anatomy · 25 cards']);
    click(h, 'Cancel', dlg);

    // JSON decks[] -> default is json-decks (2 decks).
    const jsonMulti = JSON.stringify({
      decks: [
        { name: 'Deck Alpha', cards: [{ question: 'AQ1', answer: 'AA1' }] },
        { name: 'Deck Beta', cards: [{ question: 'BQ1', answer: 'BA1' }, { question: 'BQ2', answer: 'BA2' }] },
      ],
    });
    chooseImport([new File([jsonMulti], 'pack.json', { type: 'application/json' })]);
    await flush();
    dlg = document.querySelector('[role=dialog]');
    assert.deepEqual([...dlg.querySelectorAll('.fc-import-preview-item')].map(n => n.textContent), [
      'Deck Alpha · 1 card',
      'Deck Beta · 2 cards',
    ]);

    // Fail first import call once -> retry preserves requestId; changing option rotates requestId.
    let failOnce = true;
    const seenRequestIds = [];
    h.overrides['import-cards'] = input => {
      seenRequestIds.push(input.requestId);
      if (failOnce) { failOnce = false; throw new Error('Transient network glitch'); }
      return { state: structuredClone(h.state), deckIds: ['d1'], addedCount: 3, skippedDuplicateCount: 0 };
    };
    click(h, 'Import', dlg); await flush();
    assert.match(dlg.textContent, /Transient network glitch/);
    click(h, 'Import', dlg); await flush();
    assert.equal(seenRequestIds.length, 2);
    assert.equal(seenRequestIds[0], seenRequestIds[1], 'unchanged retry preserves requestId');

    // Reopen and verify changing an option rotates requestId.
    failOnce = true;
    chooseImport([new File([md25], 'anatomy.md', { type: 'text/markdown' })]);
    await flush();
    dlg = document.querySelector('[role=dialog]');
    click(h, 'Import', dlg); await flush();
    change(dlg.querySelector('.fc-import-deck-name-input'), 'Anatomy Renamed');
    click(h, 'Import', dlg); await flush();
    assert.notEqual(seenRequestIds[2], seenRequestIds[3], 'editing an option rotates requestId');
  } finally { h.dispose(); }
});

test('direct import pre-filters PDFs before file.text(), rejects >500 cards, handles 0 cards and 2-field bold labels', async () => {
  const h = await setup();
  const chooseImport = files => {
    const input = h.app.querySelector('.fc-import-file-input');
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
  };
  try {
    // Renamed %PDF- file must be rejected BEFORE file.text() is invoked (Guardrail #3).
    let textCalled = false;
    const fakePdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
    const disguisedPdf = {
      name: 'disguised.md',
      size: fakePdfBytes.length,
      type: 'text/markdown',
      slice: () => ({ arrayBuffer: async () => fakePdfBytes.buffer }),
      text: async () => { textCalled = true; return '%PDF-1.7'; },
    };
    chooseImport([disguisedPdf]);
    await flush();
    assert.equal(textCalled, false, 'file.text() must not run on %PDF- header');
    assert.match(h.app.querySelector('.fc-error').textContent, /Use 'Generate from file…' for PDFs\./);
    assert.equal(document.querySelector('[role=dialog]'), null);

    // 0 structured Q/A cards -> clear message, no dialog.
    chooseImport([new File(['# Just prose\n\nNothing structured here.'], 'prose.md', { type: 'text/markdown' })]);
    await flush();
    assert.match(h.app.querySelector('.fc-error').textContent, /No structured Q\/A cards found — use 'Generate from file…' for AI card generation\./);
    assert.equal(document.querySelector('[role=dialog]'), null);

    // >500 cards -> opens preview with disabled Import button and limit error.
    const hugeCards = JSON.stringify(Array.from({ length: 501 }, (_, i) => ({ question: `Q${i}`, answer: `A${i}` })));
    chooseImport([new File([hugeCards], 'huge.json', { type: 'application/json' })]);
    await flush();
    let dlg = document.querySelector('[role=dialog]');
    assert.ok(dlg);
    assert.match(dlg.querySelector('.fc-import-limit-error').textContent, /Maximum is 500 cards/i);
    assert.equal(buttonNamed(dlg, 'Import').disabled, true);
    click(h, 'Cancel', dlg);

    // 2-field non-English bold labels with sub-labels + fenced code block inside answer.
    const lQ = 'Frage';
    const lA = 'Antwort';
    const localizedMd = [
      '# Localized',
      '### Membrane',
      `**${lQ}:** What is the lipid bilayer?`,
      `**${lA}:** Amphipathic phospholipid sheet.`,
      '**Detail:** Hydrophobic tails face inward.',
      '```txt',
      '### Not another card',
      '```',
    ].join('\n');
    chooseImport([new File([localizedMd], 'de.md', { type: 'text/markdown' })]);
    await flush();
    dlg = document.querySelector('[role=dialog]');
    assert.deepEqual([...dlg.querySelectorAll('.fc-import-preview-item')].map(n => n.textContent), ['Localized · 1 card']);
    click(h, 'Import', dlg);
    await flush();
    const sent = operationCalls(h, 'import-cards').at(-1)[1];
    assert.match(sent.decks[0].cards[0].answer, /\*\*Detail:\*\* Hydrophobic tails face inward\./);
    assert.match(sent.decks[0].cards[0].answer, /### Not another card/);
  } finally { h.dispose(); }
});

if (process.env.FLASHCARDS_BROWSER_FIXTURE) {
  const html = '<!doctype html><html><head><meta charset="utf-8"><style>' + fs.readFileSync(path.join(__dirname, '../src/styles.css'), 'utf8') + '</style></head><body><script type="module">' + source + '\nwindow.h = (' + fixture.toString() + ')(document); activate(window.h.ctx); window.h.mount();</script></body></html>';
  fs.writeFileSync(process.env.FLASHCARDS_BROWSER_FIXTURE, html);
}

test('direct import: multiple files default to One deck per file, preview lists per-file decks, folder applies to all', async () => {
  const h = await setup();
  const chooseImport = files => {
    const input = h.app.querySelector('.fc-import-file-input');
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
  };
  const md = (title, count, prefix) => [
    `# ${title}`, '## Part',
    ...Array.from({ length: count }, (_, i) => `### C${i}\n**Question:** ${prefix}Q${i}?\n**Answer:** ${prefix}A${i}.\n---`),
  ].join('\n');
  try {
    chooseImport([
      new File([md('Block 01', 45, 'x')], 'Block_01.md', { type: 'text/markdown' }),
      new File([md('Block 02', 3, 'y')], 'Block_02.md', { type: 'text/markdown' }),
    ]);
    await flush();
    let dlg = document.querySelector('[role=dialog]');
    const select = dlg.querySelector('.fc-import-split-select');
    assert.equal(select.value, 'files');
    assert.ok([...select.options].some(o => o.value === 'files' && o.textContent === 'One deck per file'));
    assert.notEqual(select.value, 'headings');
    assert.deepEqual([...dlg.querySelectorAll('.fc-import-preview-item')].map(n => n.textContent), [
      'Block 01 · 45 cards', 'Block 02 · 3 cards',
    ]);
    assert.equal(dlg.querySelector('.fc-import-deck-name-field').hidden, true);

    change(dlg.querySelector('.fc-folder-input'), 'Biophysics');
    click(h, 'Import', dlg);
    await flush();
    const calls = operationCalls(h, 'import-cards');
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].folder, 'Biophysics');
    assert.deepEqual(calls[0][1].decks.map(d => [d.name, d.cards.length]), [['Block 01', 45], ['Block 02', 3]]);

    // A single file keeps its previous default (single deck here, not files).
    chooseImport([new File([md('Solo', 5, 's')], 'solo.md', { type: 'text/markdown' })]);
    await flush();
    dlg = document.querySelector('[role=dialog]');
    assert.equal(dlg.querySelector('.fc-import-split-select').value, 'single');
    assert.ok(![...dlg.querySelector('.fc-import-split-select').options].some(o => o.value === 'files'));
  } finally { h.dispose(); }
});

test('direct import: a file with several # titles defaults to By # titles, previews each unit, hides deck name, folder applies to all', async () => {
  const h = await setup();
  const chooseImport = files => {
    const input = h.app.querySelector('.fc-import-file-input');
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
  };
  const unit = (title, count, prefix) => [`# ${title}`, ...Array.from({ length: count }, (_, i) => `### C${i}\n**Question:** ${prefix}Q${i}?\n**Answer:** ${prefix}A${i}.\n---`)].join('\n');
  try {
    chooseImport([new File([[unit('Unit A', 26, 'a'), unit('Unit B', 43, 'b'), unit('Unit C', 2, 'c')].join('\n')], 'pack.md', { type: 'text/markdown' })]);
    await flush();
    let dlg = document.querySelector('[role=dialog]');
    const select = dlg.querySelector('.fc-import-split-select');
    assert.equal(select.value, 'titles');
    assert.ok([...select.options].some(o => o.value === 'titles' && o.textContent === 'By # titles (manual author sections)'));
    assert.deepEqual([...dlg.querySelectorAll('.fc-import-preview-item')].map(n => n.textContent), ['Unit A · 26 cards', 'Unit B · 43 cards', 'Unit C · 2 cards']);
    assert.equal(dlg.querySelector('.fc-import-deck-name-field').hidden, true);
    change(dlg.querySelector('.fc-folder-input'), 'Biophysics');
    click(h, 'Import', dlg);
    await flush();
    const calls = operationCalls(h, 'import-cards');
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].folder, 'Biophysics');
    assert.deepEqual(calls[0][1].decks.map(d => [d.name, d.cards.length]), [['Unit A', 26], ['Unit B', 43], ['Unit C', 2]]);

    // Exactly one # title: option is not offered and the old default stays.
    chooseImport([new File([unit('Solo', 5, 's')], 'solo.md', { type: 'text/markdown' })]);
    await flush();
    dlg = document.querySelector('[role=dialog]');
    assert.equal(dlg.querySelector('.fc-import-split-select').value, 'single');
    assert.ok(![...dlg.querySelector('.fc-import-split-select').options].some(o => o.value === 'titles'));
  } finally { h.dispose(); }
});

test('direct import: two files offer One deck per file (default) and Merge into one deck, never a size default', async () => {
  const h = await setup();
  const chooseImport = files => {
    const input = h.app.querySelector('.fc-import-file-input');
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
  };
  const md = (title, count, prefix) => [`# ${title}`, ...Array.from({ length: count }, (_, i) => `### C${i}\n**Question:** ${prefix}Q${i}?\n**Answer:** ${prefix}A${i}.\n---`)].join('\n');
  try {
    chooseImport([new File([md('Big', 100, 'x')], 'big.md', { type: 'text/markdown' }), new File([md('Small', 3, 'y')], 'small.md', { type: 'text/markdown' })]);
    await flush();
    const dlg = document.querySelector('[role=dialog]');
    const select = dlg.querySelector('.fc-import-split-select');
    assert.equal(select.value, 'files');
    const labels = Object.fromEntries([...select.options].map(o => [o.value, o.textContent]));
    assert.equal(labels.files, 'One deck per file');
    assert.equal(labels.single, 'Merge into one deck');
    const previews = () => [...dlg.querySelectorAll('.fc-import-preview-item')].map(n => n.textContent);
    assert.deepEqual(previews(), ['Big · 100 cards', 'Small · 3 cards']);
    for (const opt of select.options) { opt.removeAttribute('selected'); opt.selected = false; }
    const merge = [...select.options].find(o => o.value === 'single'); merge.setAttribute('selected', ''); merge.selected = true;
    select.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    assert.deepEqual(previews(), ['Big · 103 cards']);
    assert.equal(dlg.querySelector('.fc-import-deck-name-field').hidden, false);
  } finally { h.dispose(); }
});
test('library tree and preview dialog mount rich LaTeX/Markdown labels via ctx.ui.mountMarkdown and dispose cleanly', async () => {
  const h = await setup();
  try {
    h.state.propositions[0].name = 'Euler formula $e^{i\\pi}+1=0$';
    h.state.propositions[0].cues[0].question = 'Evaluate $\\int_0^1 x^2\\,dx$?';
    h.state.revision++;
    h.notify(); await flush();

    // Collapsed library still mounts zero markdown handles.
    assert.equal(h.markdowns.length, 0);

    // Expanding deck and proposition mounts markdown for rich proposition & cue labels without duplicating on re-render.
    openAll(h);
    const propHandles = h.handles.filter(item => item.kind === 'markdown' && item.props.text === 'Euler formula $e^{i\\pi}+1=0$');
    const cueHandles = h.handles.filter(item => item.kind === 'markdown' && item.props.text === 'Evaluate $\\int_0^1 x^2\\,dx$?');
    assert.equal(propHandles.length, 1, 'rich proposition label mounts once');
    assert.equal(cueHandles.length, 1, 'rich cue label mounts once');
    assert.equal(propHandles[0].disposed, false);
    assert.equal(cueHandles[0].disposed, false);

    // Unchanged state refresh must not remount markdown handles.
    h.state.revision++;
    h.notify(); await flush();
    assert.equal(h.handles.filter(item => item.kind === 'markdown' && item.props.text === 'Euler formula $e^{i\\pi}+1=0$').length, 1);

    // Clicking the cue opens preview dialog whose heading also mounts markdown and disposes on close.
    const cueLabel = rowNode(h, 'deck:d1:p:p1:cue:c1').querySelector('.fc-tree-label');
    cueLabel.click(); await flush();
    const dlg = document.querySelector('[role=dialog]');
    assert.ok(dlg);
    const headingHandles = h.handles.filter(item => item.kind === 'markdown' && item.props.text === 'Euler formula $e^{i\\pi}+1=0$' && dlg.contains(item.container));
    assert.equal(headingHandles.length, 1, 'preview dialog heading mounts rich proposition name via mountMarkdown');
    assert.equal(headingHandles[0].disposed, false);
    click(h, 'Close', dlg); await flush();
    assert.equal(headingHandles[0].disposed, true, 'preview dialog heading markdown disposes on close');

    // Collapsing the deck disposes both tree row markdown handles.
    row(h, 'deck:d1').disclosure.onChange(false);
    assert.equal(propHandles[0].disposed, true, 'proposition row markdown disposes on collapse');
    assert.equal(cueHandles[0].disposed, true, 'cue row markdown disposes on collapse');
  } finally { h.dispose(); }
});
