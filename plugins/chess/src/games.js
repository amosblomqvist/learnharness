import { Chess, DEFAULT_POSITION, at, play, replay, result } from './chess.js';
import { rating, describe } from './engine.js';

export function newGame({ side, level, mode }) {
  if (
    !['w', 'b'].includes(side) ||
    !['guided', 'free'].includes(mode) ||
    !Number.isInteger(level) ||
    level < 0 ||
    level > 20
  )
    throw Error('Farbe, Modus und Spielstärke prüfen.');
  return {
    start: DEFAULT_POSITION,
    side,
    level,
    mode,
    moves: [],
    help: [],
    training: [],
    moments: [],
    stars: [],
    white: side === 'w' ? 'Du' : 'Stockfish',
    black: side === 'b' ? 'Du' : 'Stockfish',
    result: '',
  };
}
export function gameMove(game, move) {
  const c = replay(game);
  if (game.result || c.isGameOver()) throw Error('Die Partie ist beendet.');
  const played = play(c, move);
  game.moves.push(played);
  game.result = result(c);
  return played;
}
export async function opponent(fish, game, signal) {
  if (game.result || replay(game).turn() === game.side) throw Error('Du bist am Zug.');
  const depth = game.level < 4 ? 5 : game.level < 9 ? 8 : game.level < 15 ? 10 : 13;
  const r = await fish.search(at(game), { skill: game.level, count: 1, depth, abort: signal });
  return r.best;
}
const isPlayer = (g, m) => m.color === g.side;
const cpLoss = (before, after, color) => (before - after) * (color === 'w' ? 1 : -1);
function motifs(c, move) {
  const piece = c.get(move.to);
  const pieces = c
    .board()
    .flat()
    .filter((p) => p && p.type !== 'p');
  const attacks = pieces.filter(
    (p) => p.color !== piece.color && c.attackers(p.square, piece.color).includes(move.to)
  );
  const enemy = c.turn();
  const exposed = pieces.filter(
    (p) =>
      p.color === piece.color &&
      p.type !== 'k' &&
      c.isAttacked(p.square, enemy) &&
      !c.isAttacked(p.square, piece.color)
  );
  return {
    exposed: exposed.map((p) => p.square),
    doubleAttack: attacks.length >= 2,
    check: c.inCheck(),
    capture: !!move.capture,
    targets: attacks.map((p) => p.square),
  };
}
export async function makeTurn(s, move, fish, consult, signal) {
  const g = s.game;
  if (g.mode === 'import' || g.result || g.hold || replay(g).turn() !== g.side)
    throw Error('Aktuell kein eigener Zug möglich.');
  const before = at(g);
  const turn = gameMove(g, move);
  const ply = g.moves.length;
  if (g.result) return;
  let reply = await opponent(fish, g, signal);
  let guidance = null;
  if (g.mode === 'guided') {
    const a = await fish.search(before, { depth: 10, count: 3, abort: signal });
    const b = await fish.search(turn.fen, { depth: 10, count: 7, abort: signal });
    const loss = cpLoss(rating(before, a), rating(turn.fen, b), turn.color);
    const signals = motifs(new Chess(turn.fen), turn);
    const choice = b.rows.map((row) => row.moves[0]);
    const good = a.rows[0].moves[0] === move && a.rows[0].score - a.rows[1]?.score > 100;
    const prior = g.training.at(-1)?.ply ?? -5;
    // Look for tactics, quiet planning checkpoints and explicit follow-up positions.
    if (
      loss >= 100 ||
      signals.doubleAttack ||
      good ||
      ply >= prior + 8 ||
      ((signals.check || signals.capture || signals.exposed.length) && ply >= prior + 4)
    ) {
      const candidates = [...new Set([reply, ...choice])];
      try {
        const r = await consult({
          ply,
          candidates,
          fen: turn.fen,
          turn,
          signals,
          loss,
          before: describe(before, a),
          after: describe(turn.fen, b),
          regularReply: reply,
        });
        if (r.reply && candidates.includes(r.reply)) reply = r.reply;
        const timing = r.timing || 'silent';
        g.training.push({ ply, timing, reply, topic: s.topic, selected: !!r.reply });
        if (timing !== 'silent') {
          guidance = r;
          g.hold = { ply, reply, timing };
          g.help.push({ ply, kind: 'training', detail: r.text });
        }
      } catch (e) {
        signal.throwIfAborted();
        s.warning = 'Lehrer nicht verfügbar. Die Engine spielt weiter. ' + e.message;
      }
    }
  }
  if (g.hold?.timing !== 'before') gameMove(g, reply);
  if (g.result) delete g.hold;
  return guidance;
}
export function decide(g, undo) {
  const { ply, reply, timing } = g.hold;
  delete g.hold;
  if (undo) {
    g.moves.splice(ply - 1);
    g.stars = g.stars.filter((i) => i < ply);
    g.help.push({ ply, kind: 'rethink', detail: 'Zug nach Rückfrage neu überlegt' });
  } else if (timing === 'before') gameMove(g, reply);
}
export async function keyPositions(game, fish, signal, onProgress) {
  const moments = [];
  let before = await fish.search(game.start, { depth: 8, count: 2, abort: signal });
  for (let i = 0; i < game.moves.length; i++) {
    signal.throwIfAborted();
    const m = game.moves[i];
    const after = await fish.search(m.fen, { depth: 8, count: 2, abort: signal });
    const diff = cpLoss(rating(at(game, i), before), rating(m.fen, after), m.color);
    const best = before.rows[0];
    const accurate = best?.moves[0] === m.uci || diff < 20;
    const gap = (best?.score ?? 0) - (before.rows[1]?.score ?? best?.score ?? 0);
    const important =
      game.stars.includes(i) || game.stars.includes(i + 1) || game.help.some((h) => h.ply === i + 1);
    const annotation = {
      ply: i + 1,
      san: m.san,
      byLearner: isPlayer(game, m),
      loss: diff,
      accurate,
      onlyGood: gap > 90,
      important,
      fen: at(game, i),
      played: m.uci,
      preferred: best?.moves.slice(0, 5) || [],
    };
    moments.push(annotation);
    before = after;
    if (i % 8 === 0) onProgress(i + 1, game.moves.length);
  }
  const own = moments.filter((m) => m.byLearner);
  const pool = own.length ? own : moments;
  const losses = [...pool].sort((a, b) => b.loss - a.loss).slice(0, 5);
  const positives = pool
    .filter((x) => x.accurate)
    .sort((a, b) => Number(b.onlyGood) - Number(a.onlyGood))
    .slice(0, 5);
  return [
    ...new Set([...losses, ...positives, ...moments.filter((m) => m.important).slice(-10), moments.at(-1)]),
  ].sort((a, b) => a.ply - b.ply);
}
