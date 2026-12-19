'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { activate } = require('../src/backend.cjs');
const directImport = require('../src/direct-import.cjs');

const node = (id, source = 'source') => ({ id, name: `Fact ${id}`, statement: `Statement ${id}`, provenance: [{ chatId: source }] });
const graph = (...ids) => ({ propositions: ids.map(id => node(id)), chains: [], sessions: { source: 'Source lesson' }, fileSources: {} });

function backendHarness(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flashcards-import-'));
  let workerStarts = 0;
  const h = {
    graph: graph('p1'),
    directory,
    get workerStarts() { return workerStarts; },
    catalog: {
      slots: { cheap: { model: { provider: 'mock', id: 'cheap' }, thinkingLevel: 'off' } },
      models: [{ provider: 'mock', id: 'cheap', name: 'Mock cheap', supportedLevels: ['off', 'low'], contextWindow: 100000, maxTokens: 8192 }],
    },
  };
  let handlers, controller, cleanups = [];
  h.dispose = () => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); controller?.abort(); };
  h.activate = () => {
    h.dispose();
    handlers = new Map();
    controller = new AbortController();
    activate({
      dataDirectory: directory,
      signal: controller.signal,
      workers: {
        register: () => () => {},
        start() { workerStarts++; throw new Error('Direct import must never start LLM workers'); },
        list: () => [],
        get: () => null,
        subscribe: () => () => {},
        wait: async () => {},
        cancel() {},
      },
      learning: { graph: () => structuredClone(h.graph) },
      inference: { catalog: async () => structuredClone(h.catalog) },
      events: { emit() {} },
      handle: (name, handler) => handlers.set(name, handler),
      cleanup: fn => cleanups.push(fn),
    });
  };
  h.call = async (name, input = {}) => { assert.ok(handlers.has(name), name); return handlers.get(name)(input); };
  h.state = () => handlers.get('get-state')({});
  h.disk = () => JSON.parse(fs.readFileSync(path.join(directory, 'flashcards.json'), 'utf8'));
  h.activate();
  t.after(() => { h.dispose(); fs.rmSync(directory, { recursive: true, force: true }); });
  return h;
}

function makeHeadingMarkdown(sections, cardsPerSection) {
  const lines = ['# Biophysics Master Deck', ''];
  let n = 1;
  for (let s = 1; s <= sections; s++) {
    lines.push(`## Topic ${s}`, '');
    for (let c = 1; c <= cardsPerSection; c++) {
      lines.push(`### Concept ${n}`);
      lines.push(`**Question:** What is concept ${n}?`);
      lines.push(`**Answer:** Definition of concept ${n}.`);
      lines.push('---', '');
      n++;
    }
  }
  return lines.join('\n');
}

test('markdown parser supports all explicit English markers, BOM, CRLF, and strips trailing ---', () => {
  const md = [
    '\uFEFF# Cell Biology',
    '',
    '### Card 1',
    '**Question:** What is ATP?',
    '**Answer:** Adenosine triphosphate.',
    '---',
    '### Card 2',
    '**Question**: What is DNA?',
    '**Answer**: Deoxyribonucleic acid.',
    '---',
    '### Card 3',
    '**Front:**',
    'Powerhouse of the cell?',
    '**Back:**',
    'Mitochondrion.',
    '### Card 4',
    '**Q:** Symbol for sodium?',
    '**A:** Na',
    '### Card 5',
    'Question: Freezing point of water?',
    'Answer: 0 C',
    '### Card 6',
    'Front: Boiling point of water?',
    'Back: 100 C',
    '### Card 7',
    'Q: Speed of light symbol?',
    'A: c',
  ].join('\r\n');

  const parsed = directImport.parseImportFile('bio.md', md);
  assert.equal(parsed.deckName, 'Cell Biology');
  assert.equal(parsed.cards.length, 7);
  assert.equal(parsed.skippedInvalidCount, 0);
  assert.equal(parsed.cards[0].name, 'Card 1');
  assert.equal(parsed.cards[0].question, 'What is ATP?');
  assert.equal(parsed.cards[0].answer, 'Adenosine triphosphate.');
  assert.equal(parsed.cards[2].question, 'Powerhouse of the cell?');
  assert.equal(parsed.cards[2].answer, 'Mitochondrion.');
  assert.equal(parsed.cards[6].answer, 'c');
});

test('strict 3-state language-agnostic bold-label fallback preserves sub-labels, bullets, quotes, and fenced code inside answer', () => {
  const labelQ = 'K\\u00e9rd\\u00e9s'.replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  const labelA = 'V\\u00e1lasz'.replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  const md = [
    '# Physiology Notes',
    '',
    '## Membrane Transport',
    '',
    '### Sodium-Potassium Pump',
    '- **Ignored bullet before Q:** must not open question',
    '> **Ignored quote before Q:** must not open question',
    `**${labelQ}:** How does the Na+/K+-ATPase work?`,
    '- Mention stoichiometry',
    '',
    `**${labelA}:** It pumps 3 Na+ out and 2 K+ in per ATP.`,
    '',
    '**Mechanism:** Phosphorylation triggers conformational switch.',
    '- **Subpoint:** Electrogenic pump',
    '',
    '**Clinical Trap:** Inhibited by cardiac glycosides.',
    '',
    '```python',
    '### Not a new card heading',
    '## Not a new section',
    '**NotALabel:** inside backtick fence',
    '```',
    '',
    '~~~~',
    '### Still inside tilde fence',
    '```',
    '~~~~',
    '---',
  ].join('\n');

  const parsed = directImport.parseImportFile('phys.md', md);
  assert.equal(parsed.cards.length, 1);
  assert.equal(parsed.skippedInvalidCount, 0);
  const card = parsed.cards[0];
  assert.equal(card.name, 'Sodium-Potassium Pump');
  assert.equal(card.question, 'How does the Na+/K+-ATPase work?\n- Mention stoichiometry');
  assert.match(card.answer, /It pumps 3 Na\+ out and 2 K\+ in per ATP\./);
  assert.match(card.answer, /\*\*Mechanism:\*\* Phosphorylation triggers conformational switch\./);
  assert.match(card.answer, /\*\*Clinical Trap:\*\* Inhibited by cardiac glycosides\./);
  assert.match(card.answer, /### Not a new card heading/);
  assert.match(card.answer, /### Still inside tilde fence/);
  assert.equal(card.answer.endsWith('---'), false);
});

test('markdown parser handles direct ## Q/A blocks, skips invalid/mirror cards without failing valid ones, and ignores [TOC]', () => {
  const md = [
    '[TOC]',
    '',
    '## Overview',
    'Just prose with no cards here.',
    '',
    '## Direct H2 Card',
    '**Question:** Direct question?',
    '**Answer:** Direct answer.',
    '',
    '## Section With Mixed Cards',
    '### Valid Card',
    '**Question:** Valid Q?',
    '**Answer:** Valid A.',
    '### Mirror Card',
    '**Question:** Same text',
    '**Answer:**   Same   text  ',
    '### Incomplete Card',
    '**Question:** Missing answer only',
  ].join('\n');

  const parsed = directImport.parseImportFile('notes.md', md);
  assert.equal(parsed.format, 'markdown');
  assert.equal(parsed.deckName, 'notes');
  assert.equal(parsed.cards.length, 2);
  assert.equal(parsed.cards[0].name, 'Direct H2 Card');
  assert.equal(parsed.cards[1].name, 'Valid Card');
  assert.equal(parsed.skippedInvalidCount, 2);
});

test('balancedSplit produces exact balanced bucket sizes and never appends (1/1) for single bucket', () => {
  const make = n => Array.from({ length: n }, (_, i) => ({ name: `C${i + 1}`, statement: '', question: `Q${i + 1}`, answer: `A${i + 1}` }));

  assert.deepEqual(directImport.balancedSplit(make(150), 30).map(b => b.length), [30, 30, 30, 30, 30]);
  assert.deepEqual(directImport.balancedSplit(make(100), 35).map(b => b.length), [34, 33, 33]);
  assert.deepEqual(directImport.balancedSplit(make(41), 40).map(b => b.length), [21, 20]);
  assert.deepEqual(directImport.balancedSplit(make(25), 30).map(b => b.length), [25]);
  assert.deepEqual(directImport.balancedSplit(make(40), 40).map(b => b.length), [40]);

  const parsed25 = directImport.parseImportFile('short.md', makeHeadingMarkdown(1, 25));
  const plan25 = directImport.planImportDecks([parsed25], { splitMode: 'size', maxCardsPerDeck: 30 });
  assert.equal(plan25.decks.length, 1);
  assert.equal(plan25.decks[0].name, 'Biophysics Master Deck');
});

test('defaultSplitMode NEVER auto-splits by ## headings or by size (60 cards @ 6 headings -> 1 deck; explicit size:30 -> 2x30; 25 cards @ 3 headings -> 1 deck)', () => {
  const md60 = makeHeadingMarkdown(6, 10);
  const parsed60 = directImport.parseImportFile('bio60.md', md60);
  assert.equal(parsed60.hasHeadingSections, true);
  assert.equal(parsed60.headingSections.length, 6);
  assert.equal(directImport.defaultSplitMode([parsed60]), 'single');
  const defaultPlan60 = directImport.planImportDecks([parsed60]);
  assert.equal(defaultPlan60.splitMode, 'single');
  assert.deepEqual(defaultPlan60.decks.map(d => [d.name, d.cards.length]), [['Biophysics Master Deck', 60]]);
  const sizePlan60 = directImport.planImportDecks([parsed60], { splitMode: 'size', maxCardsPerDeck: 30 });
  assert.deepEqual(sizePlan60.decks.map(d => [d.name, d.cards.length]), [
    ['Biophysics Master Deck (1/2)', 30],
    ['Biophysics Master Deck (2/2)', 30],
  ]);

  const manualHeadingPlan60 = directImport.planImportDecks([parsed60], { splitMode: 'headings' });
  assert.equal(manualHeadingPlan60.decks.length, 6);
  assert.equal(manualHeadingPlan60.decks[0].name, 'Topic 1');

  const md25 = [
    '# Short Course',
    '## Part A',
    ...Array.from({ length: 10 }, (_, i) => `### A${i}\n**Question:** AQ${i}\n**Answer:** AA${i}`),
    '## Part B',
    ...Array.from({ length: 10 }, (_, i) => `### B${i}\n**Question:** BQ${i}\n**Answer:** BA${i}`),
    '## Part C',
    ...Array.from({ length: 5 }, (_, i) => `### C${i}\n**Question:** CQ${i}\n**Answer:** CA${i}`),
  ].join('\n');
  const parsed25 = directImport.parseImportFile('short25.md', md25);
  assert.equal(parsed25.hasHeadingSections, true);
  assert.equal(directImport.defaultSplitMode([parsed25]), 'single');
  const defaultPlan25 = directImport.planImportDecks([parsed25]);
  assert.equal(defaultPlan25.decks.length, 1);
  assert.equal(defaultPlan25.decks[0].name, 'Short Course');
  assert.equal(defaultPlan25.decks[0].cards.length, 25);
});

test('JSON parser supports explicit decks[], single deck object, and flat card array with aliases', () => {
  const multiJson = JSON.stringify({
    folder: 'Physics',
    decks: [
      { name: 'Optics', cards: [{ prompt: 'Snell law?', back: 'n1 sin(a1) = n2 sin(a2)', concept: 'Snell' }] },
      { name: 'Acoustics', cards: [{ front: 'Speed of sound?', answer: '343 m/s', title: 'Sound speed', statement: 'At 20 C in air.' }] },
    ],
  });
  const parsedMulti = directImport.parseImportFile('pack.json', multiJson);
  assert.equal(parsedMulti.hasExplicitDecks, true);
  assert.equal(directImport.defaultSplitMode([parsedMulti]), 'json-decks');
  const plan = directImport.planImportDecks([parsedMulti]);
  assert.equal(plan.splitMode, 'json-decks');
  assert.deepEqual(plan.decks.map(d => [d.name, d.folder, d.cards.length]), [
    ['Optics', 'Physics', 1],
    ['Acoustics', 'Physics', 1],
  ]);
  assert.equal(plan.decks[1].cards[0].statement, 'At 20 C in air.');

  const flatArray = JSON.stringify([{ question: 'Q1', answer: 'A1' }, { question: 'Mirror', answer: 'Mirror' }]);
  const parsedFlat = directImport.parseImportFile('flat.json', flatArray);
  assert.equal(parsedFlat.hasExplicitDecks, false);
  assert.equal(parsedFlat.cards.length, 1);
  assert.equal(parsedFlat.skippedInvalidCount, 1);
  assert.equal(parsedFlat.deckName, 'flat');

  assert.throws(() => directImport.parseImportFile('broken.json', '{bad json'), /Invalid JSON/i);
});

test('binary and PDF pre-filters reject PDFs, NUL bytes, >20 files, and >2 MiB files', () => {
  assert.match(
    directImport.detectBinaryHeader(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]), 'renamed.md', 'text/markdown'),
    /Use 'Generate from file…' for PDFs\./,
  );
  assert.match(
    directImport.detectBinaryHeader(new Uint8Array([0x41, 0x00, 0x42]), 'weird.txt', 'text/plain'),
    /Binary files cannot be imported directly/,
  );
  assert.match(
    directImport.validateImportFilesMeta([{ name: 'lecture.pdf', size: 100, type: 'application/pdf' }]),
    /Use 'Generate from file…' for PDFs\./,
  );
  assert.match(
    directImport.validateImportFilesMeta(Array.from({ length: 21 }, (_, i) => ({ name: `f${i}.md`, size: 10 }))),
    /at most 20 files/i,
  );
  assert.match(
    directImport.validateImportFilesMeta([{ name: 'huge.md', size: directImport.MAX_IMPORT_FILE_BYTES + 1 }]),
    /2 MiB/i,
  );
});

test('backend import-cards persists manual cards atomically with 0 LLM calls, idempotency, dedup, and canonical folders', async t => {
  const h = backendHarness(t);
  await h.call('create-deck', { name: 'Biophysics (1/2)', folder: 'Medical Prep' });
  const initialRevision = h.state().revision;

  const req1 = randomUUID();
  const payload = {
    requestId: req1,
    folder: 'medical prep',
    decks: [
      {
        name: 'biophysics (1/2)',
        cards: [
          { name: 'Osmosis', statement: 'Water crosses semipermeable membrane.', question: 'Define osmosis.', answer: 'Net diffusion of water down its chemical potential.' },
          { name: 'Osmosis dup', question: '  Define   osmosis. ', answer: 'Net diffusion of water down its chemical potential.' },
        ],
      },
      {
        name: 'Biophysics (2/2)',
        cards: [
          { name: 'Fick Law', question: 'State Fick first law.', answer: 'J = -D * dc/dx' },
        ],
      },
      {
        name: 'BIOPHYSICS (2/2)',
        cards: [
          { name: 'Fick Law dup', question: 'State Fick first law.', answer: 'J = -D * dc/dx' },
          { name: 'Diffusion', question: 'What drives diffusion?', answer: 'Thermal motion down concentration gradient.' },
        ],
      },
    ],
  };

  const res = await h.call('import-cards', payload);
  assert.equal(h.workerStarts, 0);
  assert.equal(res.state.revision, initialRevision + 1, 'single atomic change() commit');
  assert.equal(res.addedCount, 3);
  assert.equal(res.skippedDuplicateCount, 2);
  assert.equal(res.deckIds.length, 2, 'duplicate deck names in batch merged into 2 target decks');

  const d1 = res.state.decks.find(d => d.id === res.deckIds[0]);
  const d2 = res.state.decks.find(d => d.id === res.deckIds[1]);
  assert.equal(d1.name, 'Biophysics (1/2)');
  assert.equal(d1.folder, 'Medical Prep', 'canonical existing folder casing reused');
  assert.equal(d2.folder, 'Medical Prep');
  assert.equal(d1.propositionIds.length, 1);
  assert.equal(d2.propositionIds.length, 2);

  const disk = h.disk();
  const importedProps = Object.values(disk.propositions).filter(p => p.id.startsWith('manual:'));
  assert.equal(importedProps.length, 3);
  for (const p of importedProps) {
    assert.equal(p.origin, 'manual');
    assert.equal(p.firstReviewedAt, null);
    assert.equal(p.learningCueId, null);
    assert.equal(p.version, 0);
    assert.equal(p.schedule.state, 0);
  }
  assert.equal(res.state.statistics.states.new, 3, 'counted in statistics LOCAL_ORIGINS');

  // Text-free creationReceipt check
  const receipt = disk.creationReceipts.find(r => r.requestId === req1);
  assert.ok(receipt);
  assert.equal(receipt.kind, 'import-cards');
  assert.equal(JSON.stringify(receipt).includes('osmosis'), false);

  // Idempotent retry returns exact cached result with no duplicate cards or revision bump
  const retry = await h.call('import-cards', payload);
  assert.equal(retry.state.revision, res.state.revision);
  assert.deepEqual(retry.deckIds, res.deckIds);
  assert.equal(retry.addedCount, 3);
  assert.equal(retry.skippedDuplicateCount, 2);

  // Reusing same requestId for different payload fails
  await assert.rejects(
    () => h.call('import-cards', { ...payload, folder: 'Other Folder' }),
    /request ID was already used/i,
  );

  // Importing again with a NEW requestId skips already-existing cards in the target deck
  const res2 = await h.call('import-cards', {
    requestId: randomUUID(),
    folder: 'Medical Prep',
    decks: [{
      name: 'Biophysics (1/2)',
      cards: [{ question: 'Define osmosis.', answer: 'Net diffusion of water down its chemical potential.' }],
    }],
  });
  assert.equal(res2.addedCount, 0);
  assert.equal(res2.skippedDuplicateCount, 1);

  // Same deck name in a DIFFERENT folder creates a separate deck
  const res3 = await h.call('import-cards', {
    requestId: randomUUID(),
    folder: 'Different Folder',
    decks: [{
      name: 'Biophysics (1/2)',
      cards: [{ question: 'Define osmosis.', answer: 'Net diffusion of water down its chemical potential.' }],
    }],
  });
  assert.equal(res3.addedCount, 1);
  assert.notEqual(res3.deckIds[0], d1.id);
});

test('backend import-cards enforces limits, mirror rejection, and Unicode validation', async t => {
  const h = backendHarness(t);

  await assert.rejects(
    () => h.call('import-cards', { requestId: '', decks: [{ name: 'A', cards: [{ question: 'Q', answer: 'A' }] }] }),
    /Request ID/i,
  );
  await assert.rejects(
    () => h.call('import-cards', { requestId: randomUUID(), decks: [] }),
    /at least one deck/i,
  );
  await assert.rejects(
    () => h.call('import-cards', {
      requestId: randomUUID(),
      decks: Array.from({ length: 21 }, (_, i) => ({ name: `D${i}`, cards: [{ question: `Q${i}`, answer: `A${i}` }] })),
    }),
    /at most 20 decks/i,
  );
  await assert.rejects(
    () => h.call('import-cards', {
      requestId: randomUUID(),
      decks: [{ name: 'Huge', cards: Array.from({ length: 501 }, (_, i) => ({ question: `Q${i}`, answer: `A${i}` })) }],
    }),
    /at most 500 cards/i,
  );
  await assert.rejects(
    () => h.call('import-cards', {
      requestId: randomUUID(),
      decks: [{ name: 'Mirror', cards: [{ question: 'Same', answer: 'Same' }] }],
    }),
    /must not repeat the question/i,
  );
  await assert.rejects(
    () => h.call('import-cards', {
      requestId: randomUUID(),
      decks: [{ name: 'BadUni', cards: [{ question: 'Bad \uD800 surrogate', answer: 'Ok' }] }],
    }),
    /valid Unicode/i,
  );
});
