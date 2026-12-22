import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_POSITION, line, markLabel, marks, squares } from '../src/chess.js';
import { annotation, arrowPath, center, motion, squareAt, toggleMark } from '../src/board-geometry.js';

test('pointer mapping covers both orientations and ignores off-board drops', () => {
  const rect = { left: 121.7, top: 69.5, width: 441.1, height: 441.1 };
  for (const flip of [true, false]) {
    for (const s of squares) {
      const [x, y] = center(s, flip);
      assert.equal(squareAt(rect.left + (x * rect.width) / 8, rect.top + (y * rect.height) / 8, rect, flip), s);
    }
    assert.equal(squareAt(rect.left - 0.1, rect.top, rect, flip), null);
    assert.equal(squareAt(rect.left + rect.width + 0.1, rect.top, rect, flip), null);
    assert.equal(squareAt(rect.left, rect.top + rect.height + 0.1, rect, flip), null);
  }
});
test('marking the same coordinates toggles or recolors, preserving the original default format', () => {
  const arrow = annotation('e1', 'e8', {}),
    square = annotation('e7', 'e7', {});
  assert.deepEqual(marks([arrow, square]), ['e1e8', 'e7']);
  const recolored = toggleMark([arrow, square], annotation('e1', 'e8', { shiftKey: true }));
  assert.deepEqual(marks(recolored), ['e1e8:green', 'e7']);
  assert.deepEqual(toggleMark(recolored, 'e1e8:green'), ['e7']);
  assert.equal(markLabel(recolored[0]), 'e1 → e8 (grün)');
  assert.equal(markLabel(annotation('h4', 'h4', { altKey: true })), 'h4 (blau)');
  assert.equal(annotation('a1', 'a2', { ctrlKey: true }), 'a1a2:red');
  assert.equal(annotation('a1', 'a1', { metaKey: true }), 'a1:orange');
  assert.equal(toggleMark(squares.slice(0, 32), 'a1').length, 32);
  for (const bad of ['a9:red', 'g1f3:<svg>', 'h4:yellow', 'a1:', 'a1:blue:red']) assert.throws(() => marks([bad]));
});
test('knight arrows take their long leg first, including on a flipped board', () => {
  assert.match(arrowPath('g1f3', false).stem, /^M6\.5 7\.5 L6\.5 5\.5 L/);
  assert.match(arrowPath('g1f3', true).stem, /^M1\.5 0\.5 L1\.5 2\.5 L/);
  assert.match(arrowPath('a1c2', false).stem, /^M0\.5 7\.5 L2\.5 7\.5 L/);
  assert.equal(arrowPath('a1h8', true).stem.match(/ L/g).length, 1);
  assert.equal(arrowPath('g1g1', false), null);
});
test('only adjacent verified plies travel, in either direction', () => {
  const [first, second] = line(DEFAULT_POSITION, ['e2e4', 'd7d5']);
  const start = { fen: DEFAULT_POSITION },
    e4 = { fen: first.fen, last: first },
    d5 = { fen: second.fen, last: second };
  assert.deepEqual(motion(start, e4), [{ from: 'e2', to: 'e4' }]);
  assert.deepEqual(motion(d5, e4), [{ from: 'd5', to: 'd7' }]);
  assert.deepEqual(motion(start, d5), []);
  assert.deepEqual(motion(e4, { ...d5, flip: true }), []);
  assert.deepEqual(motion(e4, { ...d5, last: first }), []);
});
test('castling moves both pieces, underpromotion and en passant use the actual square', () => {
  for (const [fen, move, expected] of [
    ['4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1', 'e1g1', ['e1g1', 'h1f1']],
    ['r3k3/8/8/8/8/8/8/4K3 b q - 0 1', 'e8c8', ['e8c8', 'a8d8']],
    ['4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2', 'e5d6', ['e5d6']],
    ['4k3/P7/8/8/8/8/8/4K3 w - - 0 1', 'a7a8n', ['a7a8']],
  ]) {
    const [last] = line(fen, [move]);
    const start = { fen },
      after = { fen: last.fen, last };
    const plan = motion(start, after);
    assert.deepEqual(
      plan.map((m) => m.from + m.to),
      expected
    );
    assert.deepEqual(
      motion(after, start),
      plan.map(({ from, to }) => ({ from: to, to: from }))
    );
  }
});
test('redirecting a draft travels between the two displayed target squares', () => {
  const move = (uci) => {
    const [last] = line(DEFAULT_POSITION, [uci]);
    return { fen: last.fen, base: DEFAULT_POSITION, last, proposed: true };
  };
  assert.deepEqual(motion(move('e2e4'), move('e2e3')), [{ from: 'e4', to: 'e3' }]);
  assert.deepEqual(motion(move('e2e4'), move('d2d4')), []);
});
