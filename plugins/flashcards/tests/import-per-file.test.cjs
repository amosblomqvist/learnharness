'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { activate } = require('../src/backend.cjs');
const directImport = require('../src/direct-import.cjs');

function mdFile(title, count, prefix) {
  const lines = title ? [`# ${title}`, ''] : [];
  for (let s = 0; s < Math.ceil(count / 5); s++) {
    lines.push(`## Section ${s + 1}`, '');
    for (let c = 0; c < 5 && s * 5 + c < count; c++) {
      const n = s * 5 + c + 1;
      lines.push(`### Card ${n}`, `**Question:** ${prefix} question ${n}?`, `**Answer:** ${prefix} answer ${n}.`, '---', '');
    }
  }
  return lines.join('\n');
}

const parse = (name, text) => directImport.parseImportFile(name, text);

test('planner: 3 files -> 3 decks named by H1 with per-file counts in file order', () => {
  const files = [
    parse('b1.md', mdFile('Block One', 7, 'a')),
    parse('b2.md', mdFile('Block Two', 3, 'b')),
    parse('b3.md', mdFile('Block Three', 12, 'c')),
  ];
  const plan = directImport.planImportDecks(files, { splitMode: 'files' });
  assert.equal(plan.splitMode, 'files');
  assert.deepEqual(plan.decks.map(d => [d.name, d.cards.length]), [['Block One', 7], ['Block Two', 3], ['Block Three', 12]]);
  assert.equal(plan.totalCards, 22);
  assert.equal(plan.deckCount, 3);
  assert.deepEqual(plan.decks[0].cards.map(c => c.name), Array.from({ length: 7 }, (_, i) => `Card ${i + 1}`));
});

test('planner: deck name falls back to filename without extension when there is no H1', () => {
  const files = [parse('notes_one.md', mdFile('', 2, 'a')), parse('dir/notes_two.txt', mdFile('', 2, 'b'))];
  const plan = directImport.planImportDecks(files, { splitMode: 'files' });
  assert.deepEqual(plan.decks.map(d => d.name), ['notes_one', 'notes_two']);
});

test('planner: a 45-card file stays ONE deck in files mode (no auto-split)', () => {
  const files = [parse('big.md', mdFile('Big', 45, 'big')), parse('small.md', mdFile('Small', 4, 's'))];
  const plan = directImport.planImportDecks(files);
  assert.equal(plan.splitMode, 'files');
  assert.deepEqual(plan.decks.map(d => [d.name, d.cards.length]), [['Big', 45], ['Small', 4]]);
});

test('planner: empty files are skipped and reported', () => {
  const files = [parse('a.md', mdFile('A', 3, 'a')), parse('empty.md', '# Empty\n\nJust prose.'), parse('c.md', mdFile('C', 2, 'c'))];
  const plan = directImport.planImportDecks(files, { splitMode: 'files' });
  assert.deepEqual(plan.decks.map(d => d.name), ['A', 'C']);
  assert.deepEqual(plan.skippedEmptyFiles, ['empty.md']);
});

test('planner: duplicate deck names in one batch get a (2) suffix and stay separate decks', () => {
  const files = [parse('x.md', mdFile('Same', 2, 'x')), parse('y.md', mdFile('same', 3, 'y')), parse('z.md', mdFile('Same', 1, 'z'))];
  const plan = directImport.planImportDecks(files, { splitMode: 'files' });
  assert.deepEqual(plan.decks.map(d => [d.name, d.cards.length]), [['Same', 2], ['same (2)', 3], ['Same (3)', 1]]);
});

test('defaultSplitMode: 1 file unchanged, >=2 files with cards -> files, json-decks wins, headings never default, size never default', () => {
  const one = parse('one.md', mdFile('One', 6, 'o'));
  const two = parse('two.md', mdFile('Two', 6, 't'));
  const big = parse('big.md', mdFile('Big', 60, 'g'));
  const empty = parse('empty.md', '# Nothing');
  assert.equal(directImport.defaultSplitMode([one]), 'single');
  assert.equal(directImport.defaultSplitMode([big]), 'single');
  assert.equal(directImport.defaultSplitMode([one, two]), 'files');
  assert.equal(directImport.defaultSplitMode([big, two]), 'files');
  assert.equal(directImport.defaultSplitMode([one, empty]), 'single');
  const json = parse('pack.json', JSON.stringify({ decks: [
    { name: 'J1', cards: [{ question: 'q1', answer: 'a1' }] },
    { name: 'J2', cards: [{ question: 'q2', answer: 'a2' }] },
  ] }));
  assert.equal(directImport.defaultSplitMode([one, two, json]), 'json-decks');
  assert.notEqual(directImport.defaultSplitMode([one, two]), 'headings');
  // Explicit modes still work with multiple files.
  assert.equal(directImport.planImportDecks([one, two], { splitMode: 'single', deckName: 'Merged' }).decks.length, 1);
  assert.equal(directImport.planImportDecks([one, two], { splitMode: 'headings' }).splitMode, 'headings');
  // files mode with a single non-empty file falls back to the normal default.
  assert.equal(directImport.planImportDecks([one, empty], { splitMode: 'files' }).splitMode, 'single');
});

function backendHarness(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flashcards-perfile-'));
  const handlers = new Map();
  const controller = new AbortController();
  const cleanups = [];
  activate({
    dataDirectory: directory,
    signal: controller.signal,
    workers: {
      register: () => () => {},
      start() { throw new Error('Direct import must never start LLM workers'); },
      list: () => [], get: () => null, subscribe: () => () => {}, wait: async () => {}, cancel() {},
    },
    learning: { graph: () => ({ propositions: [], chains: [], sessions: {}, fileSources: {} }) },
    inference: { catalog: async () => ({ slots: {}, models: [] }) },
    events: { emit() {} },
    handle: (name, handler) => handlers.set(name, handler),
    cleanup: fn => cleanups.push(fn),
  });
  t.after(() => { for (const c of cleanups.reverse()) c(); controller.abort(); fs.rmSync(directory, { recursive: true, force: true }); });
  return {
    call: async (name, input = {}) => handlers.get(name)(input),
    disk: () => JSON.parse(fs.readFileSync(path.join(directory, 'flashcards.json'), 'utf8')),
  };
}

const payloadFrom = (plan, extra = {}) => ({
  requestId: randomUUID(),
  decks: plan.decks.map(d => ({ name: d.name, cards: d.cards.map(({ name, statement, question, answer }) => ({ name, statement, question, answer })) })),
  ...extra,
});

test('backend import-cards with files-mode plan: one deck per file in folder, manual origin, idempotent, dedup, atomic', async t => {
  const h = backendHarness(t);
  const files = [parse('b1.md', mdFile('Block One', 45, 'a')), parse('b2.md', mdFile('Block Two', 3, 'b')), parse('b3.md', mdFile('Block Three', 2, 'c'))];
  const plan = directImport.planImportDecks(files);
  assert.equal(plan.splitMode, 'files');
  const payload = payloadFrom(plan, { folder: 'Biophysics' });

  const res = await h.call('import-cards', payload);
  assert.equal(res.addedCount, 50);
  assert.equal(res.skippedDuplicateCount, 0);
  assert.equal(res.deckIds.length, 3);
  const disk = h.disk();
  assert.deepEqual(disk.decks.map(d => [d.name, d.folder, d.propositionIds.length]), [
    ['Block One', 'Biophysics', 45], ['Block Two', 'Biophysics', 3], ['Block Three', 'Biophysics', 2],
  ]);
  assert.ok(Object.values(disk.propositions).every(p => p.origin === 'manual'));

  // Same requestId -> receipt replay, no new work.
  const retry = await h.call('import-cards', payload);
  assert.deepEqual(retry.deckIds, res.deckIds);
  assert.equal(retry.addedCount, 50);
  assert.equal(Object.keys(h.disk().propositions).length, 50);

  // New requestId, same content -> everything deduped into the same decks.
  const again = await h.call('import-cards', { ...payload, requestId: randomUUID() });
  assert.equal(again.addedCount, 0);
  assert.equal(again.skippedDuplicateCount, 50);
  assert.equal(h.disk().decks.length, 3);

  // Atomic: a bad card in the last deck persists nothing from earlier decks.
  const bad = payloadFrom(directImport.planImportDecks([parse('n1.md', mdFile('New One', 2, 'n')), parse('n2.md', mdFile('New Two', 2, 'm'))]));
  bad.decks[1].cards[0].answer = bad.decks[1].cards[0].question;
  await assert.rejects(() => h.call('import-cards', bad));
  assert.equal(h.disk().decks.length, 3);
  assert.equal(Object.keys(h.disk().propositions).length, 50);
});
