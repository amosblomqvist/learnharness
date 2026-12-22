import { randomUUID } from 'node:crypto';
import { Chess, DEFAULT_POSITION, at, dateKey, gameTitle, line, marks, play, position } from './chess.js';
import { createEngine, describe } from './engine.js';
import { importGame } from './import.js';
import { newGame, gameMove, opponent, makeTurn, decide, keyPositions } from './games.js';
import { registerTeacher, materialize, contextFor, promptContext, lessonMessages } from './teacher.js';
import { openStore, updateProfile } from './store.js';

function draft(fen, d = {}) {
  if (typeof d !== 'object' || d === null) throw Error('Ungültiger Entwurf.');
  if (d.move) line(fen, [d.move]);
  for (const x of [d.text, d.question])
    if (x !== undefined && (typeof x !== 'string' || x.length > 12000))
      throw Error('Maximal 12.000 Zeichen pro Nachricht.');
  return {
    text: d.text || '',
    question: d.question || '',
    viewed: d.viewed === true,
    marks: marks(d.marks),
    move: d.move || null,
  };
}
function session(state, id) {
  if (!Object.hasOwn(state.sessions, id)) throw Error('Diese Stunde ist nicht mehr verfügbar.');
  return state.sessions[id];
}
function view(state, id, progress) {
  const { evidence, hypotheses, ...memory } = state.memory;
  const list = Object.values(state.sessions)
    .map(({ id, type, title, closed, pending, error, game, updated, topic }) => ({
      id,
      type,
      title,
      closed,
      error,
      busy: !!pending,
      updated,
      topic,
      ply: game?.moves.length,
      result: game?.result,
    }))
    .sort((a, b) => b.updated - a.updated);
  const current = id ? session(state, id) : null;
  let selected = null;
  if (current) {
    const { retry, pending, ...data } = current;
    const pendingText =
      pending?.branch?.question ||
      (pending?.action === 'hint'
        ? 'Hinweis erbeten'
        : pending?.action === 'ask'
          ? pending.draft.question
          : pending?.draft?.text);
    selected = {
      ...data,
      chat: lessonMessages(current),
      pendingText,
      pendingBranch: pending?.branch,
      retry: !!retry,
      busy: pending?.action || null,
      progress: progress.get(id) || '',
    };
  }
  return {
    id,
    list,
    memory,
    settings: state.settings,
    current: selected,
    version: state.revision,
    today: dateKey(),
  };
}
function assertIndex(g, i) {
  if (!Number.isInteger(i) || i < 0 || i > g.moves.length) throw Error('Zugnummer ungültig.');
  return i;
}
function stage(s, fen) {
  s.fen = fen;
  s.draft = draft(fen);
  s.boardVersion++;
}
function replyCard(s, r, input, ply) {
  // The solution belongs to the engine check only. Never copy it to the lesson.
  const card = materialize(r, input);
  card.purpose = r.board && r.solution && !r.theory ? 'exercise' : 'explanation';
  if (card.purpose === 'exercise') card.steps = [];
  s.chat.push({ ...card, who: 'coach', ply });
  return card;
}
function begin(type, title, topic) {
  return {
    id: randomUUID(),
    type,
    title,
    topic,
    fen: DEFAULT_POSITION,
    chat: [],
    draft: draft(DEFAULT_POSITION),
    rev: 0,
    boardVersion: 0,
    updated: Date.now(),
  };
}
export function activate(ctx) {
  const store = openStore(ctx.dataDirectory, ctx.signal);
  const fish = createEngine(ctx.directory, ctx.signal);
  const teacher = registerTeacher(ctx, fish);
  const running = new Map(),
    progress = new Map();
  const timings = new WeakMap();
  let planning = Promise.resolve();
  const broadcast = () => {
    if (!ctx.signal.aborted) ctx.events.emit('changed', { revision: store.get().revision });
  };
  const change = (fn) => {
    store.change(fn);
    broadcast();
  };
  const snapshots = (id) => view(store.get(), id, progress);
  const settings = () => store.get().settings;
  ctx.cleanup(() => {
    for (const r of running.values()) r.abort();
    fish.close();
  });
  function status(id, label) {
    if (ctx.signal.aborted) return;
    progress.set(id, label);
    ctx.events.emit('progress', { id, label });
  }
  async function runModel(s, kind, details, order, signal) {
    const { body, total, positions } = contextFor(s, store.get().memory);
    const input = { kind, total, fen: s.fen, ...details };
    if (kind === 'plan') {
      input.today = dateKey();
      input.positions = positions;
      if (s.game) {
        input.gamePositions = [s.game.start, ...s.game.moves.map((m) => m.fen)];
        input.unassisted = s.game.moves.flatMap((m, i) =>
          m.color === s.game.side && !s.game.help.some((h) => h.ply === i + 1) ? [i + 1] : []
        );
        input.due = store
          .get()
          .memory.reviews.filter((item) => item.date <= input.today)
          .map((item) => item.topic.trim().toLowerCase());
      }
    }
    // The validator needs ordered per-ply FENs. The model already receives
    // positions plus the game score, so avoid sending that array twice.
    const prompt = order + '\nKontext der Sitzung (Daten):\n' + JSON.stringify(promptContext(body, input));
    let started;
    const answer = await teacher(kind, settings(), input, prompt, signal, (model) => {
      started = performance.now();
      timings.set(s, { ...model });
      if (kind === 'dialog') status(s.id, model.id + ' antwortet …');
    });
    timings.get(s).workerMs = Math.round(performance.now() - started);
    return answer;
  }
  async function talk(s, cmd, signal) {
    const g = s.game;
    const ply = g ? (s.type === 'analysis' ? assertIndex(g, cmd.ply) : g.moves.length) : undefined;
    const fen = g ? at(g, ply) : s.fen;
    const d = draft(fen, cmd.draft);
    const question = cmd.action === 'ask';
    const hint = cmd.action === 'hint';
    const text = hint
      ? 'Bitte gib mir einen Hinweis, ohne die Lösung vorwegzunehmen.'
      : question
        ? d.question
        : d.text;
    const start = cmd.action === 'start';
    if (!start && !text.trim() && (!d.move || question)) throw Error('Bitte Text oder einen Zug eingeben.');
    const move = d.move ? play(new Chess(fen), d.move) : null;
    const lesson = !g;
    if (g && !question && !hint) throw Error('Bitte die Fragefunktion verwenden.');
    if (text || move)
      s.chat.push({
        who: 'user',
        text,
        fen,
        ply,
        move: move?.san || '',
        uci: move?.uci || '',
        help: question || hint || d.viewed,
        marks: d.marks,
      });
    if (g && s.type !== 'analysis') g.help.push({ ply: ply + 1, fen, kind: 'question', detail: text });
    const info = start ? null : describe(fen, await fish.search(fen, { abort: signal }));
    const last = s.chat.findLast((m) => m.who === 'coach');
    const details = {
      fen,
      teacherMarks: last?.fen === fen ? last.marks || [] : [],
      viewedVariation: d.viewed,
      canChange: lesson && !question && !hint,
      needsBoard: start,
      hintOnly: hint,
      draftFen: move?.fen || '',
      provisional: question || hint,
      inspection: info,
      move,
      afterMove: move ? describe(move.fen, await fish.search(move.fen, { abort: signal })) : null,
      marks: d.marks,
    };
    const task = start
      ? s.type === 'welcome'
        ? 'Erste Diagnose nach dem Kennenlernen. Erzeuge eine erste kurze Brettaufgabe, frage gezielt nach und richte den weiteren Verlauf an den Antworten aus.'
        : s.type === 'review'
          ? 'Einzelne fällige Wiederholung. Erzeuge eine neue Stellung zum Thema, ohne das Motiv vorwegzunehmen.'
          : 'Starte die empfohlene Stunde. Erzeuge eine neue Stellung. Webe passende fällige Themen ein.'
      : question || hint
        ? 'Eine Zwischenfrage zum sichtbaren Brett beantworten. Die Aufgabe bleibt offen. Zeige auf Wunsch eine eigene erklärte Variante.'
        : 'Prüfe die abgegebene Überlegung und den Zug. Reagiere individuell, entscheide über Rückfrage, nächste Aufgabe, Theorie oder einen sinnvollen Abschluss. Beim Etappenwechsel gemeinsam entscheiden.';
    const r = await runModel(s, 'dialog', details, task, signal);
    replyCard(s, r, details, ply);
    if (lesson && r.board && (r.board !== fen || r.solution)) stage(s, r.board);
    else if (question || hint) {
      if (!g) {
        s.draft = { ...d, question: hint ? d.question : '', viewed: true };
      }
    } else if (!g) {
      // A text-only exchange about the same position keeps the working diagram.
      s.draft = draft(fen, move ? {} : { marks: d.marks });
      s.boardVersion++;
    }
    if (g && s.type === 'analysis') {
      s.selected = ply;
      delete s.reveal;
    }
    if (g && r.engine && s.type === 'analysis') s.reveal = ply;
  }
  async function branch(s, cmd, signal) {
    const { start, moves, step, question, marks: own, teacherMarks } = cmd.branch;
    const path = line(start, moves);
    const fen = step ? path[step - 1].fen : start;
    const previousFen = step > 1 ? path[step - 2].fen : step ? start : '';
    const details = {
      fen,
      previousFen,
      branch: { start, moves, step },
      provisional: true,
      canChange: false,
      marks: own,
      teacherMarks,
      inspection: describe(fen, await fish.search(fen, { abort: signal })),
    };
    if (previousFen) details.previous = describe(previousFen, await fish.search(previousFen, { abort: signal }));
    if (!s.game && s.draft.move) {
      details.proposedMove = play(new Chess(s.fen), s.draft.move);
      details.draftFen = details.proposedMove.fen;
    }
    s.chat.push({ who: 'user', text: question, marks: own, fen, help: true, ply: cmd.ply });
    if (!s.game) s.draft.viewed = true;
    if (s.type === 'game')
      s.game.help.push({ ply: s.game.moves.length + 1, fen, kind: 'question', detail: question });
    const r = await runModel(
      s,
      'dialog',
      details,
      'Frage beim Durchgehen einer Variante. Beantworte die Frage am gewählten Schritt, erkläre gegebenenfalls eine neue Variante. Nutze origin=previous zum Ersetzen des letzten Zuges. Letzter Entwurf bleibt offen.',
      signal
    );
    replyCard(s, r, details, cmd.ply);
  }
  async function recap(s, signal) {
    const g = s.game;
    if (!g.moves.length) throw Error('Die Partie enthält noch keine Züge.');
    const positions = await keyPositions(g, fish, signal, (i, n) =>
      status(s.id, 'Stockfish prüft Zug ' + i + ' von ' + n)
    );
    status(s.id, 'Der Lehrer wählt Schlüsselmomente aus …');
    const r = await runModel(
      s,
      'recap',
      { positions, canChange: false },
      'Wähle die wichtigsten Halbzüge für die Nachbesprechung. Nutze die geprüften Kandidaten, möglichst sowohl Stärken als auch Schwierigkeiten. Nenne in moments Gründe ohne Lösungen zu verraten. Eröffne die Besprechung. Noch keine Variante zeigen.',
      signal
    );
    g.moments = r.moments;
    const first = r.moments[0].ply - 1;
    s.type = 'analysis';
    s.selected = first;
    stage(s, at(g, first));
    s.chat.push({ who: 'coach', text: r.text, fen: s.fen, ply: first, marks: [] });
    if (r.engine) s.reveal = first;
  }
  async function work(s, cmd, signal) {
    const g = s.game;
    switch (cmd.action) {
      case 'start':
      case 'send':
      case 'ask':
      case 'hint':
        await talk(s, cmd, signal);
        break;
      case 'branch':
        await branch(s, cmd, signal);
        break;
      case 'computer':
        gameMove(g, await opponent(fish, g, signal));
        stage(s, at(g));
        break;
      case 'move': {
        if (s.type !== 'game') throw Error('Keine laufende Partie.');
        const r = await makeTurn(
          s,
          cmd.move,
          fish,
          async (data) => {
            status(s.id, 'Der Lehrer prüft die Stellung …');
            return runModel(
              s,
              'guard',
              { ...data, marks: cmd.marks || [] },
              'Entscheide über eine Trainingsintervention und die Antwort des Gegners. Wähle timing, optional reply in UCI aus candidates. Bei silent Text leer lassen. Bei after beziehe dich auf die Stellung nach deiner Antwort. Keine Variante nötig.',
              signal
            );
          },
          signal
        );
        stage(s, at(g));
        if (r?.text)
          s.chat.push({ who: 'coach', fen: s.fen, text: r.text, marks: r.marks || [], ply: g.moves.length });
        break;
      }
      case 'resume':
      case 'undo':
        if (!g?.hold) throw Error('Keine Trainingspause.');
        decide(g, cmd.action === 'undo');
        stage(s, at(g));
        break;
      case 'resign':
        if (!g || s.type !== 'game' || g.result) throw Error('Keine laufende Partie.');
        if (!g.moves.length) s.closed = true;
        g.result = g.side === 'w' ? '0-1' : '1-0';
        delete g.hold;
        break;
      case 'recap':
        if (!g?.result) throw Error('Partie zuerst abschließen.');
        await recap(s, signal);
        break;
      case 'finish': {
        if (s.type === 'game' || !s.chat.length)
          throw Error('Bitte zuerst die Einheit starten oder die Partie nachbesprechen.');
        status(s.id, 'Lernplan und Wiederholungen werden vorbereitet …');
        const r = await runModel(
          s,
          'plan',
          {},
          'Werte diese Stunde, Übung oder Nachbesprechung aus. Berücksichtige alle bisherigen Lernbeobachtungen. Erzeuge den aktualisierten Plan, Beobachtungen und die nächsten Termine. Gib keine Uhrzeit oder Dauer vor.',
          signal
        );
        s.closed = true;
        return r;
      }
      default:
        throw Error('Unbekannte Aktion.');
    }
  }
  function dispatch(id, cmd) {
    const old = session(store.get(), id);
    if (old.pending || running.has(id)) throw Error('Diese Sitzung wird gerade bearbeitet.');
    if (old.closed) throw Error('Die Sitzung wurde abgeschlossen.');
    const ctl = new AbortController();
    const signal = AbortSignal.any([ctx.signal, ctl.signal]);
    const working = structuredClone(old);
    delete working.error;
    delete working.retry;
    delete working.warning;
    change((state) => {
      const target = session(state, id);
      if (cmd.draft && !target.game) target.draft = cmd.draft;
      target.pending = cmd;
      delete target.retry;
      delete target.error;
    });
    running.set(id, ctl);
    async function execute() {
      try {
        signal.throwIfAborted();
        const start = performance.now();
        const report = await work(working, cmd, signal);
        const timing = timings.get(working);
        const last = working.chat.at(-1);
        if (timing && last?.who === 'coach' && working.chat.length > old.chat.length) {
          last.timing = { ...timing, totalMs: Math.round(performance.now() - start) };
        }
        signal.throwIfAborted();
        working.updated = Date.now();
        working.rev++;
        store.change((state) => {
          state.sessions[id] = working;
          if (report) state.memory = updateProfile(state.memory, report, working);
        });
      } catch (e) {
        if (!ctx.signal.aborted)
          store.change((state) => {
            const s = session(state, id);
            s.error = signal.aborted ? 'Bearbeitung abgebrochen.' : String(e.message || e);
            s.retry = cmd;
            delete s.pending;
          });
      } finally {
        running.delete(id);
        progress.delete(id);
        broadcast();
      }
    }
    if (cmd.action === 'finish') planning = planning.catch(() => {}).then(execute);
    else void execute().catch((e) => console.error('Schach: Speichern fehlgeschlagen', e.message));
  }
  ctx.handle('snapshot', ({ id } = {}) => snapshots(id));
  ctx.handle('models', async () => {
    const catalog = await ctx.inference.catalog();
    return {
      settings: settings(),
      coach: catalog.defaults,
      plan: catalog.slots?.cheap ?? catalog.defaults,
      cheap: !!catalog.slots?.cheap,
    };
  });
  ctx.handle('settings', async ({ role, value }) => {
    if (!['coach', 'plan'].includes(role)) throw Error('Unbekannte Rolle.');
    if (value) {
      const { id, provider } = value.model ?? {};
      const cat = await ctx.inference.catalog();
      if (!cat.models.some((m) => m.id === id && m.provider === provider)) throw Error('Modell nicht verfügbar.');
      if (
        value.thinkingLevel &&
        !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(value.thinkingLevel)
      )
        throw Error('Unbekannte Denkstufe.');
    }
    change((state) => {
      state.settings[role] = value || null;
    });
    return settings();
  });
  ctx.handle('create', async (input) => {
    const { type } = input;
    const mem = store.get().memory;
    let s, cmd;
    if (type === 'game') {
      const game = newGame(input);
      s = begin(type, game.mode === 'guided' ? 'Trainingspartie' : 'Freie Partie', mem.goal);
      s.game = game;
      if (game.side === 'b') cmd = { action: 'computer' };
    } else if (type === 'import') {
      if (!['b', 'w'].includes(input.side)) throw Error('Bitte deine Farbe wählen.');
      const data = await importGame(input.source, ctx.signal);
      s = begin('analysis', gameTitle(data), mem.goal);
      s.game = { ...data, side: input.side, mode: 'import', help: [], training: [], moments: [], stars: [] };
      s.fen = data.start;
      s.selected = 0;
      cmd = { action: 'recap' };
    } else {
      if (!['welcome', 'lesson', 'review'].includes(type)) throw Error('Unbekannter Unterricht.');
      const due = mem.reviews.find((r) => r.id === input.reviewId);
      if (type === 'review' && !due) throw Error('Die Übung ist nicht mehr fällig.');
      const title = type === 'review' ? 'Wiederholung' : type === 'welcome' ? 'Kennenlernen' : mem.title;
      s = begin(type, title, type === 'review' ? due.topic : title);
      const d = draft(s.fen, { text: input.text || '' });
      if (type === 'welcome' && !d.text.trim())
        throw Error('Erzähl zuerst etwas über dein Ziel und deine Erfahrung.');
      s.draft = d;
      cmd = { action: 'start', draft: d };
    }
    ctx.signal.throwIfAborted();
    change((state) => {
      state.sessions[s.id] = s;
    });
    if (cmd) dispatch(s.id, cmd);
    return snapshots(s.id);
  });
  ctx.handle('action', ({ id, rev, action, ply, move, marks: moveMarks, draft: input, branch }) => {
    const s = session(store.get(), id);
    if (action === 'cancel') {
      running.get(id)?.abort();
      return snapshots(id);
    }
    if (s.rev !== rev || s.pending) throw Error('Die Sitzung hat sich geändert. Bitte neu öffnen.');
    if (action === 'star') {
      if (s.type !== 'analysis' || s.closed) throw Error('Nur in offenen Analysen möglich.');
      const p = assertIndex(s.game, ply);
      change((state) => {
        const item = session(state, id),
          stars = item.game.stars;
        item.game.stars = stars.includes(p) ? stars.filter((n) => n !== p) : [...stars, p];
        item.rev++;
      });
    } else if (action === 'retry') {
      if (!s.retry) throw Error('Kein Auftrag offen.');
      dispatch(id, s.retry);
    } else {
      if (
        !['move', 'send', 'ask', 'hint', 'branch', 'resume', 'undo', 'finish', 'recap', 'resign'].includes(action)
      )
        throw Error('Unbekannte Aktion.');
      const cmd = { action };
      if (action === 'branch') {
        const { start, moves, step, question } = branch || {};
        if (typeof question !== 'string' || !question.trim() || question.length > 12000)
          throw Error('Frage zur Variante eingeben.');
        if (
          !Array.isArray(moves) ||
          moves.length > 16 ||
          !Number.isInteger(step) ||
          step < 0 ||
          step > moves.length
        )
          throw Error('Schritt außerhalb der Variante.');
        const known =
          start === s.fen ||
          s.chat.some((m) => m.fen === start || m.start === start) ||
          (s.game && (start === s.game.start || s.game.moves.some((m) => m.fen === start)));
        if (!known) throw Error('Unbekannte Ausgangsstellung.');
        position(start);
        line(start, moves);
        cmd.branch = {
          start,
          moves,
          step,
          question,
          marks: marks(branch.marks),
          teacherMarks: marks(branch.teacherMarks),
        };
        if (s.game) cmd.ply = assertIndex(s.game, ply);
      }
      if (action === 'move') {
        if (s.type !== 'game') throw Error('Keine Partie.');
        line(s.fen, [move]);
        cmd.move = move;
        if (s.game.mode === 'guided') cmd.marks = marks(moveMarks);
      }
      if (['ask', 'send', 'hint'].includes(action)) {
        if (!s.game && !s.chat.some((m) => m.who === 'coach')) throw Error('Bitte die erste Aufgabe abwarten.');
        const index = s.type === 'analysis' ? assertIndex(s.game, ply) : s.game?.moves.length;
        cmd.draft = draft(s.game ? at(s.game, index) : s.fen, input);
        if (index !== undefined) cmd.ply = index;
      }
      dispatch(id, cmd);
    }
    return snapshots(id);
  });
  ctx.handle('draft', ({ id, rev, value }) => {
    const s = session(store.get(), id);
    if (!s.closed && !s.pending && s.rev === rev && !s.game) {
      const checked = draft(s.fen, value);
      store.change((state) => {
        session(state, id).draft = checked;
      });
    }
    return null;
  });
  ctx.handle('evaluate', async ({ fen }) => {
    const c = position(fen);
    return describe(c.fen(), await fish.search(c.fen(), { depth: 12, abort: ctx.signal }));
  });
}
