'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { activate } = require('../src/backend.cjs');
const directImport = require('../src/direct-import.cjs');

const card = (n, prefix) => [`### ${prefix} ${n}`, `**Question:** ${prefix} question ${n}?`, `**Answer:** ${prefix} answer ${n}.`, '---', ''];
const cards = (count, prefix) => Array.from({ length: count }, (_, i) => card(i + 1, prefix)).flat();
// Units of the given sizes, each starting with its own `# Title`.
const units = specs => specs.flatMap(([title, count]) => [`# ${title}`, '', ...cards(count, title)]).join('\n');
const parse = (name, text) => directImport.parseImportFile(name, text);
const shape = plan => plan.decks.map(d => [d.name, d.cards.length]);

test('titles: 3 # sections (26/40/43) -> 3 decks with exact sizes, in order', () => {
  const file = parse('pack.md', units([['Unit A', 26], ['Unit B', 40], ['Unit C', 43]]));
  assert.deepEqual(file.titleSections.map(s => [s.title, s.cards.length]), [['Unit A', 26], ['Unit B', 40], ['Unit C', 43]]);
  const plan = directImport.planImportDecks([file], { splitMode: 'titles' });
  assert.equal(plan.splitMode, 'titles');
  assert.deepEqual(shape(plan), [['Unit A', 26], ['Unit B', 40], ['Unit C', 43]]);
  assert.equal(plan.totalCards, 109);
  assert.equal(plan.deckCount, 3);
  assert.deepEqual(plan.decks[2].cards.map(c => c.name).slice(0, 2), ['Unit C 1', 'Unit C 2']);
});

test('titles: ## sub-sections stay inside their # unit; ### cards under ## are attributed correctly', () => {
  const text = [
    '# One', '## Part 1', ...cards(2, 'a'), '## Part 2', ...cards(2, 'b'),
    '# Two', ...cards(3, 'c'),
    '# Three', '## Part X', ...cards(1, 'd'),
  ].join('\n');
  const plan = directImport.planImportDecks([parse('x.md', text)]);
  assert.equal(plan.splitMode, 'titles');
  assert.deepEqual(shape(plan), [['One', 4], ['Two', 3], ['Three', 1]]);
});

test('titles: cards before the first # go to a deck named from the filename; none -> no extra deck', () => {
  const pre = cards(3, 'pre').join('\n');
  const file = parse('Loose_notes.md', `${pre}\n${units([['A', 2], ['B', 2]])}`);
  assert.deepEqual(shape(directImport.planImportDecks([file], { splitMode: 'titles' })), [['Loose_notes', 3], ['A', 2], ['B', 2]]);
  const clean = parse('Loose_notes.md', units([['A', 2], ['B', 2]]));
  assert.deepEqual(shape(directImport.planImportDecks([clean], { splitMode: 'titles' })), [['A', 2], ['B', 2]]);
});

test('titles: a 45-card section stays ONE deck (no auto-split)', () => {
  const plan = directImport.planImportDecks([parse('big.md', units([['Huge', 45], ['Tiny', 2]]))]);
  assert.deepEqual(shape(plan), [['Huge', 45], ['Tiny', 2]]);
});

test('titles: empty # section is skipped', () => {
  const text = `# Has cards\n${cards(2, 'a').join('\n')}\n# Only prose\n\nNothing here.\n\n# Also cards\n${cards(1, 'b').join('\n')}`;
  const file = parse('e.md', text);
  assert.equal(file.titleSections.length, 2);
  assert.deepEqual(shape(directImport.planImportDecks([file], { splitMode: 'titles' })), [['Has cards', 2], ['Also cards', 1]]);
});

test('titles: "# comment" inside a code fence is NOT a heading', () => {
  const fenced = ['### Fenced', '**Question:** What does this print?', '**Answer:**', '```python', '# not a heading', 'print(1)', '```', '---', ''].join('\n');
  const file = parse('f.md', `# Real A\n${fenced}\n${cards(1, 'a').join('\n')}\n# Real B\n${cards(1, 'b').join('\n')}`);
  assert.deepEqual(file.titleSections.map(s => s.title), ['Real A', 'Real B']);
  assert.deepEqual(shape(directImport.planImportDecks([file], { splitMode: 'titles' })), [['Real A', 2], ['Real B', 1]]);
  const tilde = parse('t.md', `# T1\n### C\n**Question:** q?\n**Answer:**\n~~~\n# nope\n~~~\n# T2\n${cards(1, 'z').join('\n')}`);
  assert.deepEqual(tilde.titleSections.map(s => s.title), ['T1', 'T2']);
});

test('titles: duplicate names get (2) suffix; titles are trimmed and NFC-normalized', () => {
  const decomposed = 'Cafe\u0301';
  const text = units([['Same', 2], ['same', 1], [decomposed, 1], ['Caf\u00e9', 1]]);
  const plan = directImport.planImportDecks([parse('d.md', text)], { splitMode: 'titles' });
  assert.deepEqual(plan.decks.map(d => d.name), ['Same', 'same (2)', 'Caf\u00e9', 'Caf\u00e9 (2)']);
  const spaced = parse('s.md', `#    Padded title   \n${cards(1, 'p').join('\n')}\n# Other\n${cards(1, 'o').join('\n')}`);
  assert.equal(directImport.planImportDecks([spaced], { splitMode: 'titles' }).decks[0].name, 'Padded title');
});

test('titles: multi-file keeps per-file sections in file order; names unique across files', () => {
  const f1 = parse('b1.md', units([['Shared', 2], ['B1 Second', 3]]));
  const f2 = parse('b2.md', units([['Shared', 4], ['B2 Second', 1]]));
  const plan = directImport.planImportDecks([f1, f2], { splitMode: 'titles' });
  assert.deepEqual(shape(plan), [['Shared', 2], ['B1 Second', 3], ['Shared (2)', 4], ['B2 Second', 1]]);
});

test('titles: separator-style cards (no ###) are split per # section', () => {
  const sep = (n, p) => `**Question:** ${p}${n}?\n**Answer:** ${p}${n}.\n\n---\n`;
  const text = `# U1\n${sep(1, 'a')}${sep(2, 'a')}# U2\n${sep(1, 'b')}`;
  const file = parse('sep.md', text);
  assert.deepEqual(file.titleSections.map(s => [s.title, s.cards.length]), [['U1', 2], ['U2', 1]]);
});

test('defaultSplitMode precedence: json-decks > titles > files > single (never size); ## never default', () => {
  const two = parse('two.md', units([['A', 3], ['B', 3]]));
  const oneTitle = parse('one.md', units([['Only', 6]]));
  const oneTitleBig = parse('big.md', units([['Only', 60]]));
  const other = parse('other.md', units([['Only 2', 6]]));
  assert.equal(directImport.defaultSplitMode([two]), 'titles');
  assert.equal(directImport.defaultSplitMode([two, other]), 'titles');
  assert.equal(directImport.defaultSplitMode([oneTitle]), 'single');
  assert.equal(directImport.defaultSplitMode([oneTitleBig]), 'single');
  assert.equal(directImport.defaultSplitMode([oneTitle, other]), 'files');
  const json = parse('pack.json', JSON.stringify({ decks: [
    { name: 'J1', cards: [{ question: 'q1', answer: 'a1' }] },
    { name: 'J2', cards: [{ question: 'q2', answer: 'a2' }] },
  ] }));
  assert.equal(directImport.defaultSplitMode([two, json]), 'json-decks');
  const headingsOnly = parse('h.md', ['# T', '## S1', ...cards(2, 'a'), '## S2', ...cards(2, 'b')].join('\n'));
  assert.equal(headingsOnly.hasHeadingSections, true);
  assert.equal(directImport.defaultSplitMode([headingsOnly]), 'single');
  // A single-# file is unchanged: explicit titles mode yields one deck named after the title.
  assert.deepEqual(shape(directImport.planImportDecks([oneTitle], { splitMode: 'titles' })), [['Only', 6]]);
  // titles requested but nothing detected -> falls back to single.
  const plain = parse('p.md', cards(3, 'p').join('\n'));
  assert.equal(directImport.planImportDecks([plain], { splitMode: 'titles' }).splitMode, 'single');
});

test('backend import-cards with a titles-mode plan: one deck per unit, folder, atomic', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flashcards-titles-'));
  const handlers = new Map();
  const controller = new AbortController();
  const cleanups = [];
  activate({
    dataDirectory: directory,
    signal: controller.signal,
    workers: { register: () => () => {}, start() { throw new Error('no workers'); }, list: () => [], get: () => null, subscribe: () => () => {}, wait: async () => {}, cancel() {} },
    learning: { graph: () => ({ propositions: [], chains: [], sessions: {}, fileSources: {} }) },
    inference: { catalog: async () => ({ slots: {}, models: [] }) },
    events: { emit() {} },
    handle: (name, handler) => handlers.set(name, handler),
    cleanup: fn => cleanups.push(fn),
  });
  t.after(() => { for (const c of cleanups.reverse()) c(); controller.abort(); fs.rmSync(directory, { recursive: true, force: true }); });
  const disk = () => JSON.parse(fs.readFileSync(path.join(directory, 'flashcards.json'), 'utf8'));
  const plan = directImport.planImportDecks([parse('pack.md', units([['Unit A', 26], ['Unit B', 40], ['Unit C', 43]]))]);
  assert.equal(plan.splitMode, 'titles');
  const toPayload = p => ({ requestId: randomUUID(), folder: 'Biophysics', decks: p.decks.map(d => ({ name: d.name, cards: d.cards.map(({ name, statement, question, answer }) => ({ name, statement, question, answer })) })) });
  const res = await handlers.get('import-cards')(toPayload(plan));
  assert.equal(res.addedCount, 109);
  assert.equal(res.deckIds.length, 3);
  assert.deepEqual(disk().decks.map(d => [d.name, d.folder, d.propositionIds.length]), [
    ['Unit A', 'Biophysics', 26], ['Unit B', 'Biophysics', 40], ['Unit C', 'Biophysics', 43],
  ]);
  const bad = toPayload(directImport.planImportDecks([parse('n.md', units([['N1', 2], ['N2', 2]]))]));
  bad.decks[1].cards[0].answer = bad.decks[1].cards[0].question;
  await assert.rejects(async () => handlers.get('import-cards')(bad));
  assert.equal(disk().decks.length, 3);
});

test('defaults never balance by size: 100- and 160-card single files stay ONE deck; 2 files -> files, merge available', () => {
  const hundred = parse('h.md', `# Huge\n${cards(100, 'h').join('\n')}`);
  assert.equal(directImport.defaultSplitMode([hundred]), 'single');
  assert.deepEqual(shape(directImport.planImportDecks([hundred])), [['Huge', 100]]);
  const flat = parse('flat.md', cards(160, 'f').join('\n'));
  assert.equal(directImport.defaultSplitMode([flat]), 'single');
  assert.deepEqual(shape(directImport.planImportDecks([flat])), [['flat', 160]]);
  const a = parse('a.md', `# A\n${cards(70, 'a').join('\n')}`);
  const b = parse('b.md', `# B\n${cards(5, 'b').join('\n')}`);
  assert.equal(directImport.defaultSplitMode([a, b]), 'files');
  assert.deepEqual(shape(directImport.planImportDecks([a, b])), [['A', 70], ['B', 5]]);
  assert.deepEqual(shape(directImport.planImportDecks([a, b], { splitMode: 'single', deckName: 'Merged' })), [['Merged', 75]]);
  // Size stays an explicit manual choice.
  assert.deepEqual(shape(directImport.planImportDecks([hundred], { splitMode: 'size', maxCardsPerDeck: 40 })), [['Huge (1/3)', 34], ['Huge (2/3)', 33], ['Huge (3/3)', 33]]);
});

test('titles default only with >=2 # sections that hold cards', () => {
  const oneWithCards = parse('o.md', `# A\n${cards(50, 'a').join('\n')}\n# Prose only\n\nNo cards.`);
  assert.equal(oneWithCards.titleSections.length, 1);
  assert.equal(directImport.defaultSplitMode([oneWithCards]), 'single');
  assert.equal(directImport.hasMultipleTitleSections([oneWithCards]), false);
});
