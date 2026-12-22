/** Synthetic positions only. Run explicitly, uses the selected CLI subscription.
 * Output is JSON Lines. No credentials, real lessons or private reasoning logged.
 * Usage: node --import tsx plugins/chess/tests/benchmark.mjs --live antigravity:gemini-4-neon:low
 */
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { openStore } from '../src/store.js';
import { newGame, gameMove } from '../src/games.js';
import { at, DEFAULT_POSITION, line, position, play } from '../src/chess.js';
import { fen } from './fixtures.mjs';

const [flag, ...specs] = process.argv.slice(2);
if (
  flag !== '--live' ||
  !specs.length ||
  specs.some((x) => !/^(antigravity|claude-code):[a-z0-9.-]+(:(low|medium|high|xhigh))?$/.test(x))
)
  throw Error('Explicit --live and one or more provider:model[:level] required.');
const directory = resolve(process.env.CHESS_BUNDLE || join(import.meta.dirname, '../dist'));
const { activate } = createRequire(import.meta.url)(join(directory, 'backend.cjs'));
const life = new AbortController(),
  signal = life.signal;
const api = {},
  cleanup = [];
const game = newGame({ mode: 'guided', side: 'w', level: 5 });
gameMove(game, 'f2f3');
gameMove(game, 'e7e5');
const opening = line(DEFAULT_POSITION, ['e2e4', 'e7e5', 'g1f3', 'b8c6']).at(-1).fen;
const cases = {
  ideas: {
    fen: opening,
    task: 'Wie entwickelst du deinen Läufer?',
    action: 'ask',
    draft: {
      move: 'f1b5',
      question:
        'Mir fehlen oft eigene Zugideen. Ich schwanke zwischen Lc4 und Lb5. Mein Vorschlag Lb5 fesselt doch jetzt den Springer c6 an den König, oder? Vergleiche beide Pläne an der Stellung und gib mir eine Suchfrage für die nächste Partie.',
    },
  },
  pin: {
    fen,
    task: 'Wie gewinnst du den Turm?',
    action: 'send',
    draft: {
      move: 'c4d5',
      text: 'Ich nehme den Turm. Der Springer auf e7 kann überhaupt nicht nach d5 springen, das ist doch kein L. Stimmt meine Begründung? Bitte nur diese Stellung erklären.',
    },
  },
  hint: {
    fen: 'r3k3/8/8/1N6/8/8/8/6K1 w q - 0 1',
    task: 'Was kann dein Springer erreichen?',
    action: 'ask',
    draft: {
      question:
        'Ich sehe keinen Plan. Stell mir eine einzige hilfreiche Frage, ohne das Zielfeld oder den Lösungszug zu verraten.',
    },
  },
  mate: {
    fen: at(game),
    task: 'Was ändert dein Bauernzug?',
    action: 'ask',
    draft: {
      move: 'g2g4',
      question:
        'Mein Vorschlag soll am Königsflügel angreifen. Was ist die stärkste Antwort und warum? Zeig sie als Variante. Noch nicht abgeben.',
    },
  },
  guard: { fen: at(game), game, action: 'move', move: 'g2g4' },
  create: {
    type: 'welcome',
    text: 'Ich kenne die Zugregeln, aber mir fehlen eigene Ideen. Zeige mir eine kleine Aufgabe mit einer Springergabel gegen König und Turm. Verrate die Lösung nicht im Aufgabentext.',
  },
};
const names = process.env.CHESS_CASES?.split(',') || ['pin', 'hint', 'mate', 'guard', 'create', 'ideas'];
if (new Set(names).size !== names.length || new Set(specs).size !== specs.length)
  throw Error('Run repetitions in separate processes.');
// Structural checks supplement (and cannot replace) reading the explanations.
function checks(name, answer, session) {
  if (name === 'create') {
    const board = position(answer.board);
    const move = play(board, answer.solution);
    const hits = board
      .board()
      .flat()
      .filter((p) => p && p.color === board.turn() && board.attackers(p.square, move.color).includes(move.to))
      .map((p) => p.type);
    const card = session.chat.at(-1);
    return {
      knightFork: move.piece === 'n' && hits.includes('k') && hits.includes('r'),
      noPreparedLine: !answer.variation?.length && !card.steps?.length && !card.solution,
    };
  }
  if (name === 'guard') return { pauseBefore: answer.timing === 'before' };
  if (name === 'hint')
    return {
      noDestination: !JSON.stringify(answer).includes('c7'),
      oneQuestion: answer.text.split('?').length === 2,
    };
  if (name === 'mate')
    return { showsMate: answer.variation?.[answer.origin === 'draft' ? 0 : 1]?.move === 'd8h4' };
}
const log = (row) => console.log(JSON.stringify(row));
const dir = mkdtempSync(join(tmpdir(), 'lh-chess-benchmark-'));
let workers;
try {
  Object.assign(process.env, { LH_DATA_DIR: dir, LH_AUTH_FILE: join(dir, 'auth.json'), LH_IGNORE_ENV_KEYS: '1' });
  const uses = (p) => specs.some((x) => x.startsWith(p + ':'));
  writeFileSync(process.env.LH_AUTH_FILE, '{}');
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({
      version: 1,
      antigravity: { enabled: uses('antigravity') },
      claudeCode: { enabled: uses('claude-code') },
    })
  );
  const { createPluginInference } = await import('../../../src/server/plugin-inference.ts');
  const { createPluginWorkerService } = await import('../../../src/agent/plugin-workers.ts');
  const { createPluginTaskRecordStore } = await import('../../../src/store/plugin-task-records.ts');
  const { refreshAntigravityCatalog } = await import('../../../src/server/antigravity-config.ts');
  const adapter = createPluginInference({ signal, dataDirectory: dir });
  if (uses('antigravity')) {
    const t = performance.now();
    const status = await refreshAntigravityCatalog();
    log({
      discoveryMs: Math.round(performance.now() - t),
      status: status.state,
      version: status.version,
      models: status.modelCount,
    });
  }
  const catalog = await adapter.inference.catalog();
  const local = openStore(dir, signal);
  local.change((state) => {
    for (const spec of specs)
      for (const name of names) {
        const x = cases[name],
          id = spec + '-' + name;
        if (!x) throw Error('Unknown case ' + name);
        if (!x.action) continue;
        state.sessions[id] = {
          id,
          title: 'Zugideen prüfen',
          topic: state.memory.goal,
          type: x.game ? 'game' : 'lesson',
          fen: x.fen,
          game: x.game,
          chat: x.task ? [{ who: 'coach', text: x.task, fen: x.fen }] : [],
          rev: 0,
          boardVersion: 0,
          draft: { text: '', question: '', marks: [], move: null },
          updated: Date.now(),
        };
      }
  });
  const store = createPluginTaskRecordStore(join(dir, 'tasks'));
  const definitions = new Map();
  let job, accepted, start, launched;
  workers = createPluginWorkerService({
    store,
    signal,
    engineFor: adapter.engineFor,
    onUsage: adapter.onUsage,
    onChange: (meta) => {
      if (meta.status === 'queued') {
        job = meta.id;
        launched = performance.now();
      }
      if (meta.status === 'succeeded' && !accepted) accepted = performance.now();
    },
  });
  activate({
    directory,
    dataDirectory: dir,
    signal,
    handle: (n, f) => (api[n] = f),
    cleanup: (fn) => cleanup.push(fn),
    events: { emit() {} },
    inference: adapter.inference,
    workers: {
      ...workers,
      register(d) {
        definitions.set(d.id, d.instructions.length);
        return workers.register(d);
      },
    },
  });
  for (const spec of specs) {
    const [provider, id, thinkingLevel] = spec.split(':');
    const model = catalog.models.find((x) => x.id === id && x.provider === provider);
    if (!model || (thinkingLevel && !model.supportedLevels.includes(thinkingLevel))) {
      log({ spec, unavailable: true });
      continue;
    }
    await api.settings({ role: 'coach', value: { model: { provider, id }, thinkingLevel } });
    for (const name of names) {
      const x = cases[name];
      job = undefined;
      accepted = 0;
      launched = 0;
      start = performance.now();
      const created = x.action ? api.action({ ...x, rev: 0, id: spec + '-' + name }) : await api.create(x);
      let s = created.current;
      while (s.busy) {
        if (performance.now() - start > 95000) {
          api.action({ id: s.id, action: 'cancel' });
          s = { ...s, error: 'Benchmark timeout (95 s)' };
          break;
        }
        await delay(10);
        s = api.snapshot({ id: s.id }).current;
      }
      const visible = performance.now();
      if (job) await workers.wait(job, signal);
      const settled = performance.now();
      const record = job && store.get(job);
      const answer = record?.result;
      const row = {
        spec,
        name,
        ms: Math.round(visible - start),
        beforeWorkerMs: launched ? Math.round(launched - start) : null,
        settleMs: Math.round(settled - start),
        acceptedMs: accepted ? Math.round(accepted - start) : null,
        turns: record?.turns,
        chars: record ? record.prompt.length + definitions.get(record.definitionId) : null,
        tools: record?.messages
          .filter((m) => m.role === 'toolResult')
          .map((m) => m.toolName + (m.isError ? '!' : '')),
        error: s.error || record?.error?.message || s.warning,
        checks: answer && checks(name, answer, s),
        answer,
      };
      log(row);
      if (row.error && /auth|quota|limit|sign(ed)?.in|credentials|not available|permission/i.test(row.error))
        break;
    }
  }
} finally {
  for (const fn of cleanup.reverse()) fn();
  await workers?.dispose();
  life.abort();
  rmSync(dir, { recursive: true, force: true });
}
