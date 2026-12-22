import { Chess, squares, uci } from './chess.js';

export function center(square, flip) {
  const index = squares.indexOf(square);
  const i = flip ? 63 - index : index;
  return [(i % 8) + 0.5, Math.floor(i / 8) + 0.5];
}

// Pointer capture retargets events to the board. Map by coordinates even if
// a piece or a mark is under the pointer. Reject drops beyond the outer edge.
export function squareAt(x, y, rect, flip) {
  const file = Math.floor(((x - rect.left) * 8) / rect.width);
  const row = Math.floor(((y - rect.top) * 8) / rect.height);
  if (file < 0 || file > 7 || row < 0 || row > 7) return null;
  const i = row * 8 + file;
  return squares[flip ? 63 - i : i];
}
export function annotation(from, to, keys) {
  const arrow = from !== to;
  const shape = arrow ? from + to : from;
  if (keys.shiftKey) return shape + ':green';
  if (keys.altKey) return shape + ':blue';
  if (keys.metaKey || keys.ctrlKey) return shape + (arrow ? ':red' : ':orange');
  return shape;
}
export function toggleMark(marks, mark) {
  const [shape] = mark.split(':');
  const index = marks.findIndex((m) => m.split(':')[0] === shape);
  if (index < 0) return marks.length < 32 ? [...marks, mark] : marks;
  return marks[index] === mark
    ? marks.filter((_, i) => i !== index)
    : marks.map((m, i) => (i === index ? mark : m));
}

// Coordinates in squares keep the arrow proportions independent of zoom.
// A knight travels the long leg first, then turns toward its landing square.
export function arrowPath(coords, flip) {
  const [x, y] = center(coords.slice(0, 2), flip),
    [tx, ty] = center(coords.slice(2), flip);
  const dx = tx - x,
    dy = ty - y;
  if (!dx && !dy) return null;
  const bent = Math.abs(dx * dy) === 2;
  const cornerX = bent && Math.abs(dx) === 2 ? tx : x;
  const cornerY = bent && Math.abs(dy) === 2 ? ty : y;
  const length = Math.hypot(tx - cornerX, ty - cornerY);
  const ux = (tx - cornerX) / length,
    uy = (ty - cornerY) / length;
  const headX = tx - 0.42 * ux,
    headY = ty - 0.42 * uy;
  const stem = 'M' + x + ' ' + y + (bent ? ' L' + cornerX + ' ' + cornerY : '') + ' L' + headX + ' ' + headY;
  const head =
    'M' +
    tx +
    ' ' +
    ty +
    ' L' +
    (headX - 0.3 * uy) +
    ' ' +
    (headY + 0.3 * ux) +
    ' L' +
    (headX + 0.3 * uy) +
    ' ' +
    (headY - 0.3 * ux) +
    ' Z';
  return { stem, head };
}

// Animate only adjacent *verified* positions. Never slide arbitrary pieces
// across the board when a lesson changes position or a user jumps many plies.
function step(fen, next, last) {
  if (!last) return null;
  const board = new Chess(fen);
  const candidate = last.uci || uci(last);
  const m = board.moves({ square: last.from, verbose: true }).find((m) => uci(m) === candidate);
  if (!m || m.after !== next) return null;
  const travels = [{ from: m.from, to: m.to }];
  if (m.isKingsideCastle() || m.isQueensideCastle()) {
    const rank = m.from[1],
      short = m.isKingsideCastle();
    travels.push({ from: (short ? 'h' : 'a') + rank, to: (short ? 'f' : 'd') + rank });
  }
  return travels;
}
export function motion(before, after) {
  if (!before || before.flip !== after.flip || before.fen === after.fen) return [];
  const forward = step(before.fen, after.fen, after.last);
  if (forward) return forward;
  const reverse = step(after.fen, before.fen, before.last);
  if (reverse) return reverse.map(({ from, to }) => ({ from: to, to: from }));
  // A draft can be redirected without first clearing the old proposal.
  if (
    before.base === after.base &&
    before.proposed &&
    after.proposed &&
    before.last.from === after.last.from &&
    before.last.to !== after.last.to
  ) {
    return [{ from: before.last.to, to: after.last.to }];
  }
  return [];
}
