import assert from 'node:assert/strict';
import test from 'node:test';
import { join, resolve } from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import {
  Chess,
  DEFAULT_POSITION,
  absolutePins,
  position,
  marks,
  line,
  parsePgn,
  at,
  replay,
  de,
  dateKey,
} from '../src/chess.js';
import { createEngine, describe } from '../src/engine.js';
import { newGame, gameMove, opponent, makeTurn, decide, keyPositions } from '../src/games.js';
import { importGame } from '../src/import.js';
import {
  registerTeacher,
  materialize,
  modelFor,
  contextFor,
  promptContext,
  lessonMessages,
} from '../src/teacher.js';
import { openStore, updateProfile } from '../src/store.js';
import { fen, task, explanation, alternative, plan, pgn } from './fixtures.mjs';

const directory = resolve(import.meta.dirname, '../dist');
const { activate } = createRequire(import.meta.url)(join(directory, 'backend.cjs'));
const signal = new AbortController().signal;
const game = (mode = 'guided', side = 'w') => newGame({ mode, side, level: 2 });
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lh-schach-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function engine(t) {
  const fish = createEngine(directory, signal);
  t.after(fish.close);
  return fish;
}

test('German notation, castling, promotion choice, en passant and mate', () => {
  assert.deepEqual(['Nf3', 'Qxd4+', 'Rae1', 'Bxf7#', 'O-O', 'e8=N'].map(de), [
    'Sf3',
    'Dxd4+',
    'Tae1',
    'Lxf7#',
    'O-O',
    'e8=S',
  ]);
  assert.equal(line('7k/P7/8/8/8/8/8/K7 w - - 0 1', ['a7a8r'])[0].san, 'a8=T+');
  assert.equal(line(DEFAULT_POSITION, ['e2e4', 'a7a6', 'e4e5', 'd7d5', 'e5d6']).at(-1).capture, 'p');
  assert.equal(line('4k3/8/8/8/8/8/8/4K2R w K - 0 1', ['e1g1'])[0].san, 'O-O');
  const g = parsePgn(pgn);
  assert.equal(g.moves.at(-1).san, 'Dh4#');
  assert.ok(replay(g).isCheckmate());
  assert.equal(at(g, 0), DEFAULT_POSITION);
});
test('refuses illegal moves, unsafe FEN, wrong castling, extra material, impossible marks and multiple games', () => {
  for (const bad of ['e2e5', 'e2e4q', 'e7e5', 'xxxx', 'd2d4\nquit'])
    assert.throws(() => line(DEFAULT_POSITION, [bad]));
  for (const bad of [
    '8/8/8/8/8/8/8/8 w - - 0 1',
    '4k3/8/8/8/8/8/8/4R1K1 w - - 0 1',
    '4k3/8/8/8/8/8/8/4K3 w K - 0 1',
    '4k3/8/8/8/8/8/PPPPPPPP/Q2QK3 w - - 0 1',
    '4k3/8/8/8/8/8/8/4K3 w - a6 0 1',
    fen + '\ngo',
  ])
    assert.throws(() => position(bad));
  for (const mark of [['a9'], ['<img>'], ['f3g4b5'], Array(33).fill('e7')]) assert.throws(() => marks(mark));
  assert.throws(() => parsePgn('[Event "A"]\n' + pgn + '\n[Event "B"]\n' + pgn));
  assert.throws(() => parsePgn('[Variant "Crazyhouse"]\n' + pgn));
  assert.throws(() => parsePgn('1. e8=Q'));
  assert.throws(() => newGame({ mode: 'free', side: 'b', level: 21 }));
});
test('replay retains threefold repetition and cannot play past the result', () => {
  const g = game('free');
  for (let i = 0; i < 2; i++) for (const u of ['g1f3', 'g8f6', 'f3g1', 'f6g8']) gameMove(g, u);
  assert.ok(replay(g).isThreefoldRepetition());
  assert.equal(g.result, '1/2-1/2');
  assert.throws(() => gameMove(g, 'e2e4'));
});
test('public import reconstructs approved URLs, strips private suffixes, uses only the matching monthly game', async (t) => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push(url);
    assert.equal(init.redirect, 'error');
    if (url.includes('lichess.org')) return new Response(pgn);
    if (url.includes('callback/'))
      return Response.json({ game: { pgnHeaders: { Date: '2025.10.17', White: 'Ada', Black: 'Max' } } });
    return Response.json({
      games: [
        { url: 'https://www.chess.com/game/live/98764', pgn: 'wrong game' },
        { url: 'https://www.chess.com/game/live/12345', pgn },
      ],
    });
  });
  const li = await importGame('https://lichess.org/aB1cD2eFpriv/black#15', signal);
  const cc = await importGame('https://www.chess.com/analysis/game/live/12345/analysis?x=1', signal);
  assert.deepEqual(li, cc);
  assert.equal(li.moves.length, 4);
  assert.deepEqual(seen, [
    'https://lichess.org/game/export/aB1cD2eF?evals=false&clocks=false&opening=false',
    'https://www.chess.com/callback/live/game/12345',
    'https://api.chess.com/pub/player/ada/games/2025/10',
  ]);
  for (const url of [
    'https://lichess.org@localhost/abcdefgh',
    'https://lichess.org.example.com/abcdefgh',
    'http://lichess.org/abcdefgh',
    'https://chess.com:8888/game/live/12345',
    'https://chess.com/player/ada',
  ])
    await assert.rejects(importGame(url, signal));
  assert.equal(seen.length, 3);
});
test('bundled WASM handles queued searches, calibrated play, scoring, legal lines and game termination', async (t) => {
  const fish = engine(t),
    g = parsePgn(pgn);
  const [a, b, c] = await Promise.all([
    fish.search(fen),
    fish.search(DEFAULT_POSITION, { skill: 0, depth: 5, count: 1 }),
    fish.search(at(g)),
  ]);
  assert.equal(a.best, 'c4d5');
  assert.equal(describe(fen, a).suggestions[0].notation[0], 'Lxd5');
  assert.equal(line(DEFAULT_POSITION, [b.best]).length, 1);
  assert.equal(describe(at(g), c).whiteCentipawns, -100000);
  const processed = await keyPositions({ ...g, side: 'w', stars: [], help: [] }, fish, signal, () => {});
  assert.ok(processed.some((m) => m.ply === 3 && m.loss > 90000));
  assert.ok(processed.some((m) => m.ply === 4));
});
test('free play is independent of the teacher, keeps the selected level and supports Black', async (t) => {
  const fish = engine(t),
    g = game('free', 'b');
  gameMove(g, await opponent(fish, g, signal));
  const userMove = replay(g).moves({ verbose: true })[0];
  let calls = 0;
  await makeTurn({ game: g }, userMove.from + userMove.to, fish, () => calls++, signal);
  assert.equal(calls, 0);
  assert.equal(g.moves.length, 3);
  assert.equal(g.level, 2);
  assert.equal(replay(g).turn(), 'b');
});
for (const timing of ['before', 'after', 'silent'])
  test('guided game validates the candidate and respects ' + timing, async (t) => {
    const g = game(),
      fish = engine(t);
    gameMove(g, 'f2f3');
    gameMove(g, 'e7e5');
    const consult = async (info) => {
      assert.ok(info.loss > 100);
      assert.ok(info.candidates.includes('d8h4'));
      const reply = info.candidates.find((m) => m !== 'd8h4');
      return { timing, text: timing === 'silent' ? '' : 'Schau noch einmal.', reply };
    };
    await makeTurn({ game: g, topic: 'Königssicherheit' }, 'g2g4', fish, consult, signal);
    assert.equal(g.training[0].timing, timing);
    assert.equal(g.moves.length, timing === 'before' ? 3 : 4);
    if (timing === 'silent') {
      assert.equal(g.hold, undefined);
      assert.equal(g.help.length, 0);
      return;
    }
    assert.equal(g.help.length, 1);
    const rollback = structuredClone(g);
    decide(rollback, true);
    assert.equal(rollback.moves.length, 2);
    assert.equal(replay(rollback).turn(), 'w');
    decide(g, false);
    assert.equal(g.moves.length, 4);
    assert.equal(g.hold, undefined);
  });

function teaching(t) {
  const defs = {},
    fish = engine(t);
  registerTeacher(
    {
      cleanup() {},
      workers: {
        register(d) {
          defs[d.id] = d;
          return () => {};
        },
      },
    },
    fish
  );
  return { defs, dialog: defs['schach-unterricht'], planner: defs['schach-plan'] };
}
test('new positions are engine-checked even without a separate model inspection', async (t) => {
  const { dialog, defs } = teaching(t);
  for (const id of ['schach-aufgabe', 'schach-hinweis']) {
    assert.equal(defs[id].resultSchema.properties.variation, undefined);
    assert.equal(defs[id].resultSchema.additionalProperties, false);
  }
  assert.ok(defs['schach-frage'].resultSchema.properties.variation);
  const ctx = {
    taskId: 'lesson',
    signal,
    input: { fen: DEFAULT_POSITION, canChange: true, needsBoard: true, total: 0 },
  };
  await dialog.validateResult(task, ctx);
  const mistake = { ...task, solution: 'e1a1' };
  await assert.rejects(dialog.validateResult(mistake, ctx), /verliert gegenüber/);
  const fork = {
    ...task,
    board: 'r3k3/5ppp/8/3N4/8/8/5PPP/6K1 w - - 0 1',
    solution: 'd5c7',
    forkTargets: ['a8', 'e8'],
  };
  await defs['schach-aufgabe'].validateResult(fork, ctx);
  const falseFork = {
    ...task,
    board: '2r1k3/8/8/3N4/8/8/6PP/6K1 w - - 0 1',
    solution: 'd5b6',
    forkTargets: ['c8', 'e8'],
  };
  await assert.rejects(defs['schach-aufgabe'].validateResult(falseFork, ctx), /Keine Gabel/);
  const [inspect] = dialog.tools(ctx);
  const inspected = await inspect.execute('id', { fen, moves: ['c4d5'] });
  assert.equal(JSON.parse(inspected.content[0].text).sequence[0].san, 'Lxd5');
  await dialog.validateResult(task, ctx);
  await dialog.validateResult(task, { ...ctx, taskId: 'other' });
  await assert.rejects(dialog.validateResult({ ...task, solution: '' }, ctx), /Lösungskandidaten/);
  await assert.rejects(dialog.validateResult({ ...task, ...explanation }, ctx), /Keine Lösung/);
  await assert.rejects(dialog.validateResult({ ...task, marks: ['c4d5'] }, ctx), /Keine Lösung/);
  const later = { ...ctx, input: { ...ctx.input, needsBoard: false } };
  await dialog.validateResult({ ...task, ...explanation, theory: true }, later);
  await assert.rejects(dialog.validateResult({ ...task, ...explanation }, later), /Keine Lösung/);
  const question = { ...ctx, input: { fen, provisional: true, canChange: false } };
  await defs['schach-frage'].validateResult(explanation, question);
  await assert.rejects(
    defs['schach-hinweis'].validateResult(explanation, { ...ctx, input: { fen, hintOnly: true } }),
    /Hinweis/
  );
  await assert.rejects(
    dialog.validateResult(
      { ...explanation, variation: [explanation.variation[0], { move: 'e7d5', explain: 'illegal' }] },
      question
    )
  );
  await assert.rejects(dialog.validateResult(task, { ...ctx, input: { ...ctx.input, canChange: false } }));
  await assert.rejects(
    dialog.validateResult({ text: 'caption', moments: [] }, { ...ctx, input: { fen, total: 2, kind: 'recap' } }),
    /Schlüsselmoment/
  );
  const draftFen = line(fen, ['c4d5'])[0].fen;
  assert.equal(materialize(alternative, { fen, draftFen }).steps[0].san, 'Kf8');
  assert.equal(
    materialize({ ...alternative, origin: 'previous' }, { fen, previousFen: draftFen }).start,
    draftFen
  );
});
test('planning accepts only observed positions, real dates and unassisted game evidence for review credit', (t) => {
  const { planner } = teaching(t);
  const ctx = { input: { positions: [fen], today: dateKey(), total: 2, unassisted: [2], due: ['fesselungen'] } };
  planner.validateResult(plan, ctx);
  assert.throws(() => planner.validateResult({ ...plan, evidence: [{ fen: DEFAULT_POSITION, ply: 1 }] }, ctx));
  assert.throws(() => planner.validateResult({ ...plan, reviews: [{ topic: 'x', date: '2099-02-31' }] }, ctx));
  const change = { ...plan, reviews: [{ ...plan.reviews[0], date: '2099-12-30', recognizedAt: 1 }] };
  assert.throws(() => planner.validateResult(change, ctx), /ohne Hilfe/);
  change.reviews[0].recognizedAt = 2;
  change.evidence = [{ ...plan.evidence[0], ply: 2 }];
  planner.validateResult(change, ctx);
});
test('storage survives restart, retains unaddressed reviews and flags interrupted work for manual retry', (t) => {
  const dir = scratch(t),
    store = openStore(dir, signal);
  store.change((state) => {
    state.sessions.a = { id: 'a', pending: { action: 'finish' } };
    state.memory = updateProfile(state.memory, plan, state.sessions.a);
  });
  const recovered = openStore(dir, signal).get();
  assert.equal(recovered.sessions.a.retry.action, 'finish');
  assert.equal(recovered.sessions.a.pending, undefined);
  const again = updateProfile(recovered.memory, { ...plan, reviews: [], evidence: [] }, { id: 'b' });
  assert.equal(again.reviews.length, 1);
  assert.equal(again.evidence[0].session, 'a');
  const body = contextFor({ type: 'review', topic: 'Fesselungen', chat: [], fen }, again).body;
  assert.equal(body.topic, 'Fesselungen');
  assert.deepEqual(body.profile.hypotheses, plan.hypotheses);
  const file = join(dir, 'schach-v1.json');
  writeFileSync(file, 'broken');
  assert.throws(() => openStore(dir, signal));
  assert.equal(readFileSync(file, 'utf8'), 'broken');
});
test('model settings follow the host and permit role-specific overrides', () => {
  const coach = { model: { provider: 'fixture', id: 'teacher' } },
    cheap = { model: { provider: 'fixture', id: 'small' }, thinkingLevel: 'low' };
  const catalog = { defaults: coach, slots: { cheap } };
  assert.deepEqual(modelFor(catalog, {}, 'coach'), coach.model);
  assert.deepEqual(modelFor(catalog, {}, 'plan'), { ...cheap.model, thinkingLevel: 'low' });
  assert.deepEqual(modelFor(catalog, { plan: coach }, 'plan'), coach.model);
  assert.throws(() => modelFor({ defaults: null }, {}, 'coach'), /Modell/);
});
test('real bundled backend keeps drafts, cancellation and retry safe and loads the dashboard offline', async (t) => {
  const dir = scratch(t),
    life = new AbortController(),
    cleanup = [],
    api = {},
    jobs = [];
  let enabled = false;
  const selected = { model: { provider: 'fixture', id: 'teacher' } };
  activate({
    signal: life.signal,
    directory,
    dataDirectory: dir,
    handle: (n, f) => (api[n] = f),
    cleanup: (f) => cleanup.push(f),
    events: { emit() {} },
    inference: { catalog: async () => ({ models: [selected.model], defaults: enabled ? selected : null }) },
    workers: {
      register: () => () => {},
      start: (_, params) => {
        jobs.push(params);
        return { id: String(jobs.length) };
      },
      cancel() {},
      wait: (id, signal) =>
        id === '1'
          ? Promise.resolve({ status: 'succeeded', result: task })
          : new Promise((_, no) => signal.addEventListener('abort', () => no(Error('stop')))),
    },
  });
  t.after(() => {
    life.abort();
    for (const f of cleanup.reverse()) f();
  });
  assert.equal(api.snapshot().list.length, 0);
  assert.equal(jobs.length, 0);
  const { id } = await api.create({ type: 'welcome', text: 'Ich möchte Züge begründen.' });
  const current = () => api.snapshot({ id }).current;
  const until = async (condition) => {
    for (let n = 0; n < 200; n++) {
      if (condition()) return;
      await delay(20);
    }
    throw Error('timeout ' + JSON.stringify(current()));
  };
  await until(() => !current().busy);
  assert.match(current().error, /Modell/);
  enabled = true;
  api.action({ id, action: 'retry', rev: 0 });
  await until(() => !current().busy);
  assert.equal(current().rev, 1);
  assert.deepEqual(current().chat.at(-1).steps, []);
  assert.equal(current().chat.at(-1).solution, undefined);
  assert.equal(current().chat.at(-1).timing.id, 'teacher');
  const value = {
    text: 'Darf der Springer ziehen?',
    move: 'c4d5',
    marks: ['e7', 'e1e8'],
    question: 'Was passiert?',
  };
  api.draft({ id, rev: 1, value });
  api.draft({ id, rev: 0, value: {} });
  assert.equal(current().draft.move, 'c4d5');
  value.text += ' Letzte Eingabe vor dem Absenden.';
  value.marks.push('d5:blue');
  api.action({ id, rev: 1, action: 'ask', draft: value });
  await until(() => jobs.length === 2);
  assert.equal(jobs[1].input.provisional, true);
  assert.ok(!jobs[1].prompt.includes('workerMs'));
  assert.deepEqual(jobs[1].input.marks, value.marks);
  assert.throws(() => api.action({ id, rev: 1, action: 'send', draft: value }), /geändert/);
  api.action({ id, action: 'cancel' });
  await until(() => !current().busy);
  assert.equal(current().draft.text, value.text);
  assert.equal(current().rev, 1);
  assert.match(current().error, /abgebrochen/);
  await api.settings({ role: 'coach', value: selected });
  assert.deepEqual(api.snapshot().settings.coach, selected);
  await api.settings({ role: 'coach', value: null });
  assert.equal(api.snapshot().settings.coach, null);
  assert.equal(jobs.length, 2);
});

test('live prompts preserve the current question, draft and position while planning retains the history', () => {
  const chat = Array.from({ length: 18 }, (_, i) => ({
    who: 'user',
    text: String(i),
    fen,
    help: true,
    marks: ['e7:green'],
  }));
  const body = contextFor({ type: 'lesson', fen, chat }, plan).body;
  const input = {
    kind: 'dialog',
    fen,
    previousFen: DEFAULT_POSITION,
    draftFen: line(fen, ['c4d5'])[0].fen,
    provisional: true,
    afterMove: {
      fen: line(fen, ['c4d5'])[0].fen,
      whiteCentipawns: 300,
      suggestions: [{ scoreForMover: -300, moves: ['e8f8'] }],
    },
  };
  const live = promptContext(body, input);
  assert.equal(live.previousFen, DEFAULT_POSITION);
  assert.equal(live.draftFen, input.draftFen);
  assert.equal(live.afterMove.suggestions[0].cp, 300);
  assert.equal(live.history.at(-1).text, '17');
  assert.equal(live.history.at(-1).help, true);
  assert.deepEqual(live.history.at(-1).marks, ['e7:green']);
  assert.equal(live.history.length, 12);
  assert.equal(live.profile.stage, plan.stages[0]);
  assert.equal(promptContext(body, { kind: 'plan' }).history.length, 18);
  const guard = promptContext(body, {
    kind: 'guard',
    fen: input.draftFen,
    before: { fen, suggestions: [] },
    after: input.afterMove,
  });
  assert.equal(guard.before.fen, fen);
  assert.equal(guard.fen, input.draftFen);
  assert.equal(guard.history.length, 3);
});

test('legacy automatic solutions stay hidden, requested variations remain available', () => {
  const old = { who: 'coach', ...materialize(explanation, { fen }) };
  const session = { chat: [old, { who: 'user', fen, help: true }, old] };
  const chat = lessonMessages(session);
  assert.deepEqual(chat[0].steps, []);
  assert.equal(chat[2].steps.length, 3);
  assert.equal(session.chat[0].steps.length, 3);
});

test('absolute pins distinguish a real pin from an extra blocker on the diagonal', () => {
  assert.deepEqual(absolutePins(fen), [{ square: 'e7', king: 'e8', attacker: 'e1' }]);
  const spanish = line(DEFAULT_POSITION, ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'd7d6']);
  assert.deepEqual(absolutePins(spanish[4].fen), []);
  assert.deepEqual(absolutePins(spanish[5].fen), [{ square: 'c6', king: 'e8', attacker: 'b5' }]);
  assert.deepEqual(absolutePins('4k3/8/8/8/8/8/4R3/4K3 b - - 0 1'), []);
});
