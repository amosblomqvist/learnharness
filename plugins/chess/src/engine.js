import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { position, line, validMove } from './chess.js';

// One UCI command stream. No untrusted text crosses the boundary as a command.
export function createEngine(directory, signal) {
  let worker,
    active,
    closed = false,
    tail = Promise.resolve();
  const cache = new Map();
  function stop(err) {
    const w = worker;
    worker = null;
    if (w) void w.terminate();
    active?.reject(err);
    active = null;
  }
  function boot() {
    const w = new Worker(join(directory, 'engine/worker.cjs'));
    worker = w;
    w.on('error', (e) => {
      if (worker === w) stop(e);
    });
    w.on('exit', () => {
      if (worker === w) stop(Error('Stockfish beendet.'));
    });
    w.on('message', (msg) => {
      if (!active || worker !== w) return;
      const pv = /\bmultipv (\d+) score (cp|mate) (-?\d+).*?\bpv (.+)$/.exec(msg);
      if (pv) {
        const n = Number(pv[3]),
          score = pv[2] === 'mate' ? Math.sign(n) * (100000 - Math.abs(n)) : n;
        active.pvs.set(+pv[1], {
          score,
          mate: pv[2] === 'mate' ? n : null,
          moves: pv[4].trim().split(/\s+/).slice(0, 10),
        });
      }
      if (msg.startsWith('bestmove ')) {
        const best = msg.split(' ')[1];
        const rows = [...active.pvs.values()].sort((a, b) => b.score - a.score);
        if (!validMove(best) || !rows.length)
          active.reject(Error('Stockfish konnte diese Stellung nicht bewerten.'));
        else active.resolve({ best, rows });
        active = null;
      }
    });
    w.postMessage(['uci', 'setoption name Hash value 16', 'isready']);
  }
  function close() {
    closed = true;
    stop(Error('Schachengine gestoppt.'));
  }
  signal?.addEventListener('abort', close, { once: true });
  async function search(fen, { depth = 11, count = 3, skill = 20, abort } = {}) {
    const c = position(fen);
    if (c.isGameOver()) return { best: null, rows: [], end: true };
    const key = [c.fen(), depth, count, skill].join('|');
    if (skill === 20 && cache.has(key)) return cache.get(key);
    const run = tail.then(async () => {
      if (closed || signal?.aborted || abort?.aborted) throw Error('Analyse abgebrochen.');
      if (!worker) boot();
      const query = [
        'ucinewgame',
        'setoption name MultiPV value ' + Math.max(1, Math.min(10, count | 0)),
        'setoption name Skill Level value ' + Math.max(0, Math.min(20, skill | 0)),
        'position fen ' + c.fen(),
        'go depth ' + Math.max(1, Math.min(16, depth | 0)),
      ];
      const timer = setTimeout(() => stop(Error('Zeitüberschreitung bei Stockfish.')), 20000);
      try {
        const result = await new Promise((resolve, reject) => {
          active = { resolve, reject, pvs: new Map() };
          worker.postMessage(query);
        });
        line(fen, [result.best]);
        for (const row of result.rows) line(fen, row.moves);
        if (skill === 20) {
          cache.set(key, result);
          if (cache.size > 384) cache.delete(cache.keys().next().value);
        }
        return result;
      } finally {
        clearTimeout(timer);
      }
    });
    tail = run.catch(() => {});
    return run;
  }
  return { search, close };
}
export function rating(fen, analysis) {
  const c = position(fen),
    sign = c.turn() === 'w' ? 1 : -1;
  if (c.isCheckmate()) return -sign * 100000;
  return sign * (analysis.rows[0]?.score || 0);
}
export function describe(fen, analysis) {
  return {
    fen,
    whiteCentipawns: rating(fen, analysis),
    suggestions: analysis.rows.map(({ score, mate, moves }) => ({
      scoreForMover: score,
      mate,
      moves,
      notation: line(fen, moves).map((m) => m.san),
    })),
  };
}
