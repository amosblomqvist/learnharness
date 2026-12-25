const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { buildSync } = require('esbuild');
const { fixture, flush, createDocument } = require('./ui-fixture.cjs');
const source = buildSync({ entryPoints: [path.join(__dirname, '../src/main.js')], bundle: true, platform: 'browser', format: 'esm', write: false }).outputFiles[0].text;
const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
async function setup(configure) {
  const document = createDocument();
  const { activate } = await import(moduleUrl);
  const h = fixture(document); configure?.(h); activate(h.ctx); h.mount(); await flush(); return h;
}
const label = button => button.getAttribute('aria-label') || button.textContent;
const buttonNamed = (root, name) => [...root.querySelectorAll('button')].find(b => label(b) === name);
function click(h, name, root = h.app) {
  const b = buttonNamed(root, name);
  assert.ok(b, `Missing button: ${name}`); assert.equal(b.disabled, false, `Disabled button: ${name}`); b.click();
}
const tree = h => h.handles.find(handle => handle.kind === 'tree' && !handle.disposed);
const allRows = rows => rows.flatMap(r => [r, ...allRows(r.children || [])]);
const row = (h, key) => { const v = allRows(tree(h).props.rows).find(r => r.key === key); assert.ok(v, `Missing row: ${key}`); return v; };
const rowNode = (h, key) => { const n = [...h.app.querySelectorAll('[data-fixture-row]')].find(n => n.dataset.fixtureRow === key); assert.ok(n, `Row not mounted: ${key}`); return n; };
const content = (h, key) => rowNode(h, key).querySelector('.fc-tree-row-content');
const select = (h, key, checked = true) => row(h, key).selection.onChange(checked);
const dialogEl = () => document.querySelector('[role=dialog]');
const calls = (h, op) => h.calls.filter(([name]) => name === op);
function change(input, value) { input.value = value; input.dispatchEvent(new document.defaultView.Event('input')); }
function openAll(h) { for (const item of allRows(tree(h).props.rows)) if (item.disclosure && !item.disclosure.expanded) item.disclosure.onChange(true); }
function menu(h, key) {
  click(h, key.startsWith('folder:') ? 'Folder actions' : 'Deck actions', rowNode(h, key)); return document.querySelector('[role=menu]');
}
function makeDt() {
  const data = {};
  return { types: [], data, dropEffect: '', effectAllowed: '', setData(k, v) { data[k] = v; if (!this.types.includes(k)) this.types.push(k); }, getData: k => data[k] ?? '' };
}
function dnd(target, type, dt) {
  const event = new document.defaultView.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: dt });
  target.dispatchEvent(event); return event;
}
const decks = () => [
  { id: 'd1', name: 'Cells', folder: 'Biology', newLimit: 20, newToday: 0, due: 1, propositionIds: ['p1'] },
  { id: 'd2', name: 'Genetics', folder: 'Biology', newLimit: 20, newToday: 0, due: 0, propositionIds: [] },
  { id: 'd3', name: 'Loose', newLimit: 20, newToday: 0, due: 0, propositionIds: [] },
  { id: 'd4', name: 'Other', newLimit: 20, newToday: 0, due: 0, propositionIds: [] },
];
const seed = h => { h.state.decks = decks(); h.state.propositions[0].memberships = ['d1']; };
const topKeys = h => tree(h).props.rows.map(r => r.key);
const folderOf = (h, id) => h.state.decks.find(d => d.id === id).folder;

test('Move to folder button follows deck selection and the dialog moves all selected decks in one call', async () => {
  const h = await setup(seed);
  try {
    const move = buttonNamed(h.app.querySelector('.fc-selection-actions'), 'Move to folder…');
    assert.ok(move); assert.equal(move.disabled, true);
    const labels = [...h.app.querySelectorAll('.fc-scope-actions button')].map(label);
    assert.deepEqual(labels.slice(0, 3), ['Review all', 'Practice all', 'Move to folder…']);
    select(h, 'deck:d3'); select(h, 'deck:d4');
    assert.equal(move.disabled, false);
    click(h, 'Move to folder…');
    const dlg = dialogEl(); assert.equal(dlg.getAttribute('aria-label'), 'Move to folder');
    assert.ok(dlg.textContent.includes('2 decks will be moved.'));
    const radios = [...dlg.querySelectorAll('input[type=radio]')];
    assert.deepEqual([...dlg.querySelectorAll('.fc-check')].map(l => l.textContent), ['Biology (2 decks)', 'New folder…', 'No folder (ungroup)']);
    click(h, 'Move', dlg); await flush();
    assert.ok(dlg.querySelector('.fc-error').textContent.includes('Choose a destination'));
    assert.equal(calls(h, 'move-decks').length, 0);
    radios[0].checked = true; click(h, 'Move', dlg); await flush();
    assert.deepEqual(calls(h, 'move-decks').at(-1)[1], { deckIds: ['d3', 'd4'], folder: 'Biology' });
    assert.equal(calls(h, 'move-decks').length, 1);
    assert.equal(dlg.isConnected, false);
    assert.deepEqual(row(h, 'folder:biology').children.map(r => r.key), ['deck:d1', 'deck:d2', 'deck:d3', 'deck:d4']);
  } finally { h.dispose(); }
});

test('Move to folder dialog supports a new folder name, validates it, and supports ungroup', async () => {
  const h = await setup(seed);
  try {
    select(h, 'deck:d3'); click(h, 'Move to folder…');
    let dlg = dialogEl();
    const nameInput = dlg.querySelector('.fc-move-new-name');
    click(h, 'Move', dlg); await flush();
    change(nameInput, '   ');
    assert.equal(dlg.querySelectorAll('input[type=radio]')[1].checked, true);
    click(h, 'Move', dlg); await flush();
    assert.ok(dlg.querySelector('.fc-error').textContent.includes('Enter a folder name'));
    change(nameInput, '  Chem  '); click(h, 'Move', dlg); await flush();
    assert.deepEqual(calls(h, 'move-decks').at(-1)[1], { deckIds: ['d3'], folder: 'Chem' });
    assert.equal(folderOf(h, 'd3'), 'Chem');

    click(h, 'Clear'); select(h, 'deck:d1'); click(h, 'Move to folder…');
    dlg = dialogEl();
    [...dlg.querySelectorAll('input[type=radio]')].at(-1).checked = true;
    click(h, 'Move', dlg); await flush();
    assert.deepEqual(calls(h, 'move-decks').at(-1)[1], { deckIds: ['d1'], folder: null });
    assert.equal(folderOf(h, 'd1'), undefined);
  } finally { h.dispose(); }
});

test('Deck actions menu offers Move to folder… after Deck settings and Deck settings still works', async () => {
  const h = await setup(seed);
  try {
    const items = [...menu(h, 'deck:d3').querySelectorAll('[role=menuitem]')].map(b => b.textContent);
    assert.deepEqual(items.slice(0, 2), ['Deck settings', 'Move to folder…']);
    document.querySelector('[role=menu]').remove(); await flush();
    click(h, 'Move to folder…', menu(h, 'deck:d3'));
    const dlg = dialogEl(); assert.ok(dlg.textContent.includes('1 deck will be moved.'));
    dlg.querySelectorAll('input[type=radio]')[0].checked = true; click(h, 'Move', dlg); await flush();
    assert.deepEqual(calls(h, 'move-decks').at(-1)[1], { deckIds: ['d3'], folder: 'Biology' });
    openAll(h); await flush();
    click(h, 'Deck settings', menu(h, 'deck:d4'));
    assert.equal(dialogEl().getAttribute('aria-label'), 'Deck settings');
  } finally { h.dispose(); }
});

test('New folder toolbar button creates a folder from checked decks with search filtering', async () => {
  const h = await setup(seed);
  try {
    const toolbar = h.app.querySelector('.fc-deck-toolbar');
    const names = [...toolbar.querySelectorAll('button')].map(label);
    assert.deepEqual(names.slice(0, 2), ['Create deck', 'New folder']);
    click(h, 'New folder', toolbar);
    const dlg = dialogEl(); assert.equal(dlg.getAttribute('aria-label'), 'New folder');
    const [name, search] = dlg.querySelectorAll('.fc-field .fc-input');
    const checks = [...dlg.querySelectorAll('.fc-folder-deck-list .fc-check')];
    assert.equal(checks.length, 4);
    click(h, 'Create folder', dlg); await flush();
    assert.ok(dlg.querySelector('.fc-error').textContent.includes('Enter a folder name'));
    change(name, 'Chem');
    click(h, 'Create folder', dlg); await flush();
    assert.ok(dlg.querySelector('.fc-error').textContent.includes('Choose at least one deck'));
    change(search, 'loo');
    assert.deepEqual(checks.map(c => c.hidden), [true, true, false, true]);
    checks[2].querySelector('input').checked = true; checks[3].querySelector('input').checked = true;
    change(search, '');
    click(h, 'Create folder', dlg); await flush();
    assert.deepEqual(calls(h, 'move-decks').at(-1)[1], { deckIds: ['d3', 'd4'], folder: 'Chem' });
    assert.deepEqual(topKeys(h), ['folder:biology', 'folder:chem']);
    assert.equal(calls(h, 'create-deck').length, 0);
  } finally { h.dispose(); }
});

test('rows are draggable only for decks and keep existing controls', async () => {
  const h = await setup(seed);
  try {
    assert.equal(content(h, 'deck:d3').getAttribute('draggable'), 'true');
    assert.equal(content(h, 'folder:biology').hasAttribute('draggable'), false);
    assert.deepEqual(topKeys(h), ['folder:biology', 'deck:d3', 'deck:d4']);
    assert.ok(buttonNamed(rowNode(h, 'deck:d3'), 'Review'));
    assert.ok(buttonNamed(rowNode(h, 'deck:d3'), 'Create card'));
    const zone = h.app.querySelector('.fc-tree-ungroup-zone');
    assert.equal(zone.textContent, 'Drop here to remove from folder'); assert.equal(zone.hidden, true);
    click(h, 'Review', rowNode(h, 'deck:d3')); await flush();
    assert.equal(calls(h, 'next-review').length, 1);
  } finally { h.dispose(); }
});

test('dropping a deck on a folder row moves it; the highlight shows during dragover and clears on drop', async () => {
  const h = await setup(seed);
  try {
    const dt = makeDt();
    dnd(content(h, 'deck:d3'), 'dragstart', dt);
    assert.deepEqual(JSON.parse(dt.data['application/x-flashcards-deck']), ['d3']);
    const target = content(h, 'folder:biology');
    assert.equal(dnd(target, 'dragover', dt).defaultPrevented, true);
    assert.equal(target.classList.contains('fc-drop-active'), true);
    dnd(target, 'drop', dt); await flush();
    assert.equal(target.classList.contains('fc-drop-active'), false);
    assert.deepEqual(calls(h, 'move-decks').at(-1)[1], { deckIds: ['d3'], folder: 'Biology' });
    assert.equal(folderOf(h, 'd3'), 'Biology');
  } finally { h.dispose(); }
});

test('dragging a selected deck moves the whole multi-selection; an unselected deck moves alone', async () => {
  const h = await setup(seed);
  try {
    openAll(h); await flush();
    select(h, 'deck:d3'); select(h, 'deck:d4');
    let dt = makeDt();
    dnd(content(h, 'deck:d3'), 'dragstart', dt);
    dnd(content(h, 'deck:d2'), 'dragover', dt);
    dnd(content(h, 'deck:d2'), 'drop', dt); await flush();
    assert.deepEqual(calls(h, 'move-decks').at(-1)[1], { deckIds: ['d3', 'd4'], folder: 'Biology' });
    openAll(h);
    select(h, 'deck:d3', false); select(h, 'deck:d4', false);
    select(h, 'deck:d1');
    dt = makeDt();
    dnd(content(h, 'deck:d2'), 'dragstart', dt);
    assert.deepEqual(JSON.parse(dt.data['application/x-flashcards-deck']), ['d2']);
    dnd(content(h, 'deck:d2'), 'dragend', dt);
  } finally { h.dispose(); }
});

test('ungroup zone appears for foldered drags, accepts drops, and empty tree space ungroups too', async () => {
  const h = await setup(seed);
  try {
    const zone = h.app.querySelector('.fc-tree-ungroup-zone');
    let dt = makeDt();
    dnd(content(h, 'deck:d3'), 'dragstart', dt);
    assert.equal(zone.hidden, true, 'loose-only drag does not need the zone');
    dnd(content(h, 'deck:d3'), 'dragend', dt);
    openAll(h); await flush();
    dt = makeDt();
    dnd(content(h, 'deck:d1'), 'dragstart', dt);
    assert.equal(zone.hidden, false);
    assert.equal(dnd(zone, 'dragover', dt).defaultPrevented, true);
    assert.equal(zone.classList.contains('fc-drop-active'), true);
    dnd(zone, 'drop', dt); await flush();
    assert.deepEqual(calls(h, 'move-decks').at(-1)[1], { deckIds: ['d1'], folder: null });
    assert.equal(zone.hidden, true);
    assert.equal(folderOf(h, 'd1'), undefined);
    // Empty tree space.
    dt = makeDt();
    dnd(content(h, 'deck:d2'), 'dragstart', dt);
    const viewport = h.app.querySelector('.fc-tree-viewport');
    dnd(viewport, 'drop', dt); await flush();
    assert.deepEqual(calls(h, 'move-decks').at(-1)[1], { deckIds: ['d2'], folder: null });
  } finally { h.dispose(); }
});

test('dropping on a loose deck opens New folder pre-populated with both decks; dropping on itself does nothing', async () => {
  const h = await setup(seed);
  try {
    const dt = makeDt();
    dnd(content(h, 'deck:d3'), 'dragstart', dt);
    assert.equal(dnd(content(h, 'deck:d3'), 'dragover', dt).defaultPrevented, false);
    dnd(content(h, 'deck:d3'), 'drop', dt);
    assert.equal(dialogEl(), null);
    assert.equal(dnd(content(h, 'deck:d4'), 'dragover', dt).defaultPrevented, true);
    dnd(content(h, 'deck:d4'), 'drop', dt); await flush();
    const dlg = dialogEl(); assert.equal(dlg.getAttribute('aria-label'), 'New folder');
    const checked = [...dlg.querySelectorAll('.fc-folder-deck-list .fc-check')].filter(l => l.querySelector('input').checked).map(l => l.textContent);
    assert.deepEqual(checked, ['Loose', 'Other']);
    assert.equal(calls(h, 'move-decks').length, 0);
    change(dlg.querySelector('.fc-field .fc-input'), 'Pair');
    click(h, 'Create folder', dlg); await flush();
    assert.deepEqual(calls(h, 'move-decks').at(-1)[1], { deckIds: ['d3', 'd4'], folder: 'Pair' });
  } finally { h.dispose(); }
});

test('drops that change nothing or carry foreign payloads make no backend call', async () => {
  const h = await setup(seed);
  try {
    openAll(h); await flush();
    let dt = makeDt();
    dnd(content(h, 'deck:d2'), 'dragstart', dt);
    dnd(content(h, 'folder:biology'), 'dragover', dt);
    dnd(content(h, 'folder:biology'), 'drop', dt); await flush();
    assert.equal(calls(h, 'move-decks').length, 0);
    dnd(content(h, 'deck:d2'), 'dragend', dt);
    const foreign = makeDt(); foreign.setData('text/plain', 'x');
    assert.equal(dnd(content(h, 'folder:biology'), 'dragover', foreign).defaultPrevented, false);
    dnd(content(h, 'folder:biology'), 'drop', foreign); await flush();
    assert.equal(calls(h, 'move-decks').length, 0);
  } finally { h.dispose(); }
});

test('drag-and-drop errors surface in the library error region', async () => {
  const h = await setup(seed);
  try {
    h.overrides['move-decks'] = async () => { throw new Error('Deck not found.'); };
    const dt = makeDt();
    dnd(content(h, 'deck:d3'), 'dragstart', dt);
    dnd(content(h, 'folder:biology'), 'drop', dt); await flush();
    assert.equal(h.app.querySelector('.fc-library > .fc-error').textContent, 'Deck not found.');
  } finally { h.dispose(); }
});

test('FC-5: unmounting a dragged deck row mid-drag clears dragging and hides ungroupZone (live delete, folder collapse, and search filter)', async () => {
  const h = await setup(seed);
  try {
    const zone = h.app.querySelector('.fc-tree-ungroup-zone');
    openAll(h); await flush();

    // 1. Live update deletes the dragged deck mid-drag.
    const dt1 = makeDt();
    dnd(content(h, 'deck:d1'), 'dragstart', dt1);
    assert.equal(zone.hidden, false);
    assert.equal(content(h, 'deck:d1').classList.contains('fc-dragging'), true);
    dnd(content(h, 'folder:biology'), 'dragover', dt1);
    assert.equal(content(h, 'folder:biology').classList.contains('fc-drop-active'), true);
    h.state.decks = h.state.decks.filter(d => d.id !== 'd1');
    h.state.revision++;
    h.notify(); await flush();
    assert.equal(zone.hidden, true, 'ungroupZone must hide when dragged deck disappears');
    assert.equal(h.app.querySelectorAll('.fc-dragging, .fc-drop-active').length, 0);
    assert.equal(dnd(zone, 'dragover', makeDt()).defaultPrevented, false, 'stale dragging state must not accept drops');
    dnd(zone, 'drop', makeDt()); await flush();
    assert.equal(calls(h, 'move-decks').length, 0);

    // 2. Collapsing the parent folder unmounts the dragged deck row even though the deck remains in state.
    const dt2 = makeDt();
    dnd(content(h, 'deck:d2'), 'dragstart', dt2);
    assert.equal(zone.hidden, false);
    row(h, 'folder:biology').disclosure.onChange(false); await flush();
    assert.ok(h.state.decks.some(d => d.id === 'd2'), 'deck still exists in state');
    assert.equal(zone.hidden, true, 'row unmount cleanup must hide ungroupZone on folder collapse');
    assert.equal(h.app.querySelectorAll('.fc-dragging, .fc-drop-active').length, 0);
    assert.equal(dnd(zone, 'dragover', makeDt()).defaultPrevented, false);
    dnd(zone, 'drop', makeDt()); await flush();
    assert.equal(calls(h, 'move-decks').length, 0);
  } finally { h.dispose(); }

  // 3. Multi-drag where a non-primary dragged deck row is unmounted by a search filter.
  const h2 = await setup(seed);
  try {
    const zone = h2.app.querySelector('.fc-tree-ungroup-zone');
    openAll(h2); await flush();
    select(h2, 'deck:d1'); select(h2, 'deck:d2');
    const dt = makeDt();
    dnd(content(h2, 'deck:d1'), 'dragstart', dt);
    assert.deepEqual(JSON.parse(dt.data['application/x-flashcards-deck']), ['d1', 'd2']);
    assert.equal(zone.hidden, false);
    const search = h2.app.querySelector('input[type=search]');
    change(search, 'Cells'); await flush();
    assert.equal(zone.hidden, true, 'unmounting any deck in dragging clears dragging state');
    assert.equal(content(h2, 'deck:d1').classList.contains('fc-dragging'), false);
    assert.equal(dnd(zone, 'dragover', makeDt()).defaultPrevented, false);
  } finally { h2.dispose(); }
});

test('FC-5: document/window dragend fallback clears dragging and detaches cleanly on unmount', async () => {
  const docAdds = [], docRemoves = [], winAdds = [], winRemoves = [];
  const h = await setup(seed);
  try {
    // Remount with spies on document and window (document.defaultView) to verify signal-scoped registration & removal.
    h.unmount();
    const origDocAdd = document.addEventListener.bind(document);
    const origDocRemove = document.removeEventListener.bind(document);
    const origWinAdd = document.defaultView.addEventListener.bind(document.defaultView);
    const origWinRemove = document.defaultView.removeEventListener.bind(document.defaultView);
    document.addEventListener = (type, fn, opts) => { if (type === 'dragend') docAdds.push({ fn, opts }); return origDocAdd(type, fn, opts); };
    document.removeEventListener = (type, fn, opts) => { if (type === 'dragend') docRemoves.push(fn); return origDocRemove(type, fn, opts); };
    document.defaultView.addEventListener = (type, fn, opts) => { if (type === 'dragend') winAdds.push({ fn, opts }); return origWinAdd(type, fn, opts); };
    document.defaultView.removeEventListener = (type, fn, opts) => { if (type === 'dragend') winRemoves.push(fn); return origWinRemove(type, fn, opts); };
    try {
      h.mount(); await flush();
      assert.equal(docAdds.length, 1);
      assert.equal(winAdds.length, 1);
      assert.ok(docAdds[0].opts?.signal instanceof AbortSignal, 'document dragend fallback must be signal-scoped');
      assert.ok(winAdds[0].opts?.signal instanceof AbortSignal, 'window dragend fallback must be signal-scoped');

      const zone = h.app.querySelector('.fc-tree-ungroup-zone');
      openAll(h); await flush();

      // Fallback on document.
      dnd(content(h, 'deck:d1'), 'dragstart', makeDt());
      assert.equal(zone.hidden, false);
      document.dispatchEvent(new document.defaultView.Event('dragend'));
      assert.equal(zone.hidden, true);
      assert.equal(h.app.querySelectorAll('.fc-dragging, .fc-drop-active').length, 0);
      assert.equal(dnd(zone, 'dragover', makeDt()).defaultPrevented, false);

      // Fallback on window (document.defaultView).
      dnd(content(h, 'deck:d1'), 'dragstart', makeDt());
      assert.equal(zone.hidden, false);
      document.defaultView.dispatchEvent(new document.defaultView.Event('dragend'));
      assert.equal(zone.hidden, true);
      assert.equal(h.app.querySelectorAll('.fc-dragging, .fc-drop-active').length, 0);
      assert.equal(dnd(zone, 'dragover', makeDt()).defaultPrevented, false);

      // Unmount aborts the signal, detaches fallback listeners, and clears active drag state.
      dnd(content(h, 'deck:d1'), 'dragstart', makeDt());
      assert.equal(zone.hidden, false);
      h.unmount();
      assert.equal(zone.hidden, true);
      assert.equal(docAdds[0].opts.signal.aborted, true);
      assert.equal(winAdds[0].opts.signal.aborted, true);
      assert.deepEqual(docRemoves, [docAdds[0].fn]);
      assert.deepEqual(winRemoves, [winAdds[0].fn]);
      assert.doesNotThrow(() => {
        document.dispatchEvent(new document.defaultView.Event('dragend'));
        document.defaultView.dispatchEvent(new document.defaultView.Event('dragend'));
      });
    } finally {
      document.addEventListener = origDocAdd;
      document.removeEventListener = origDocRemove;
      document.defaultView.addEventListener = origWinAdd;
      document.defaultView.removeEventListener = origWinRemove;
    }
  } finally { h.dispose(); }
});

test('FC-5: unmounting an unrelated deck row mid-drag does not cancel an active drag', async () => {
  const h = await setup(seed);
  try {
    const zone = h.app.querySelector('.fc-tree-ungroup-zone');
    openAll(h); await flush();
    const dt = makeDt();
    dnd(content(h, 'deck:d1'), 'dragstart', dt);
    assert.equal(zone.hidden, false);
    h.state.decks = h.state.decks.filter(d => d.id !== 'd4');
    h.state.revision++;
    h.notify(); await flush();
    assert.equal(zone.hidden, false, 'unrelated deck removal must not cancel active drag');
    assert.equal(dnd(zone, 'dragover', dt).defaultPrevented, true);
    dnd(zone, 'drop', dt); await flush();
    assert.deepEqual(calls(h, 'move-decks').at(-1)[1], { deckIds: ['d1'], folder: null });
    assert.equal(zone.hidden, true);
  } finally { h.dispose(); }
});
