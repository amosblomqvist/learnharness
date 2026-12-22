import { Chess, DEFAULT_POSITION } from 'chess.js';
export { Chess, DEFAULT_POSITION };
export const files = 'abcdefgh';
export const squares = Array.from({ length: 64 }, (_, i) => files[i % 8] + (8 - Math.floor(i / 8)));
export const names = { p: 'Bauer', r: 'Turm', b: 'Läufer', n: 'Springer', q: 'Dame', k: 'König' };
export const de = (s) =>
  s.replace(/^[KQBNR]|(?<==)[QRBN]/g, (x) => ({ K: 'K', Q: 'D', B: 'L', N: 'S', R: 'T' })[x]);
export const uci = (m) => m.from + m.to + (m.promotion || '');
export const validMove = (s) => typeof s === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(s);
export function play(board, move) {
  if (!validMove(move)) throw Error('Zug in UCI-Notation erwartet, z. B. g1f3.');
  if (move.length === 5 && board.get(move.slice(0, 2))?.type !== 'p')
    throw Error('Umwandlung nur für Bauern möglich.');
  if (move.length === 5 && !['1', '8'].includes(move[3])) throw Error('Ungültiges Umwandlungsfeld.');
  const m = board.move({ from: move.slice(0, 2), to: move.slice(2, 4), promotion: move[4] });
  return {
    uci: move,
    san: de(m.san),
    from: m.from,
    to: m.to,
    fen: board.fen(),
    color: m.color,
    piece: m.piece,
    capture: m.captured || null,
  };
}
export function line(fen, moves) {
  const board = new Chess(fen);
  return moves.map((m) => play(board, m));
}
export function position(fen) {
  if (typeof fen !== 'string' || fen.length > 128 || fen.split(' ').length !== 6)
    throw Error('Vollständige FEN mit sechs Feldern angeben.');
  if (
    !/^([prnbqkPRNBQK1-8]+\/){7}[prnbqkPRNBQK1-8]+ [wb] (?:-|K?Q?k?q?) (?:-|[a-h][36]) \d{1,5} [1-9]\d{0,4}$/.test(
      fen
    )
  )
    throw Error('Ungültige FEN.');
  const c = new Chess(fen);
  for (const color of ['w', 'b']) {
    const count = (p) => c.findPiece({ color, type: p }).length;
    const pawns = count('p');
    const extra = ['q', 'r', 'n', 'b'].reduce((n, p) => n + Math.max(0, count(p) - (p === 'q' ? 1 : 2)), 0);
    if (count('k') !== 1 || pawns + extra > 8) throw Error('Unmögliche Figurenzahl');
    const own = c.findPiece({ color, type: 'k' })[0];
    if (color !== c.turn() && c.isAttacked(own, c.turn()))
      throw Error('Der nicht ziehende König steht im Schach.');
    const rank = color === 'w' ? 1 : 8;
    const rights = c.getCastlingRights(color);
    for (const [side, file] of [
      ['k', 'h'],
      ['q', 'a'],
    ]) {
      const rook = c.get(file + rank);
      if (rights[side] && (own !== 'e' + rank || rook?.type !== 'r' || rook?.color !== color))
        throw Error('Die Rochaderechte passen nicht zu den Figuren.');
    }
  }
  const ep = fen.split(' ')[3];
  if (ep !== '-') {
    const p = c.get(ep[0] + (c.turn() === 'w' ? '5' : '4'));
    if (c.get(ep) || c.get(ep[0] + (c.turn() === 'w' ? '7' : '2')) || p?.type !== 'p' || p.color === c.turn())
      throw Error('Ungültiges en-passant-Feld');
  }
  return c;
}
// A pin to the king exists only if removing this friendly piece reveals
// a new attacker. Merely lining up with a king is insufficient.
export function absolutePins(fen) {
  const c = new Chess(fen);
  const pins = [];
  for (const color of ['w', 'b']) {
    const enemy = color === 'w' ? 'b' : 'w';
    const [king] = c.findPiece({ color, type: 'k' });
    const baseline = c.attackers(king, enemy);
    for (const piece of c.board().flat()) {
      if (piece?.color !== color || piece.type === 'k') continue;
      const square = piece.square;
      c.remove(square);
      for (const attacker of c.attackers(king, enemy)) {
        if (!baseline.includes(attacker)) pins.push({ square, king, attacker });
      }
      c.put(piece, square);
    }
  }
  return pins;
}
export function result(c) {
  if (c.isCheckmate()) return c.turn() === 'w' ? '0-1' : '1-0';
  if (c.isDraw()) return '1/2-1/2';
  return '';
}
// Unmodified marks retain the original coordinate format used by the teacher.
const markPattern = /^([a-h][1-8])([a-h][1-8])?(?::(green|blue|red|orange))?$/;
const markColors = { green: 'grün', blue: 'blau', red: 'rot', orange: 'orange' };
export function markLabel(mark) {
  const [coords, color] = mark.split(':');
  const label = coords.length === 4 ? coords.slice(0, 2) + ' → ' + coords.slice(2) : coords;
  return color ? label + ' (' + markColors[color] + ')' : label;
}
export function marks(xs = []) {
  if (!Array.isArray(xs) || xs.length > 32 || xs.some((s) => typeof s !== 'string' || !markPattern.test(s)))
    throw Error('Ungültige Brettmarkierung.');
  return xs;
}
export function dateKey(d = new Date()) {
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join(
    '-'
  );
}
export const at = (game, ply = game.moves.length) => (ply ? game.moves[ply - 1].fen : game.start);
export function replay(game) {
  const c = new Chess(game.start);
  for (const m of game.moves) play(c, m.uci);
  return c;
}
export function gameTitle(game) {
  return game.white + ' – ' + game.black;
}
export function parsePgn(pgn) {
  if (typeof pgn !== 'string' || !pgn.trim() || pgn.length > 500000)
    throw Error('Eine PGN-Partie bis 500.000 Zeichen auswählen.');
  if ((pgn.match(/^\s*\[Event\s/gm) || []).length > 1) throw Error('Bitte nur eine Partie importieren.');
  const c = new Chess();
  try {
    c.loadPgn(pgn.trim().replace(/^\uFEFF/, ''));
  } catch (e) {
    throw Error('PGN konnte nicht gelesen werden. ' + e.message);
  }
  const h = c.getHeaders(),
    history = c.history({ verbose: true });
  if (!history.length || history.length > 800)
    throw Error('Eine einzelne Partie mit 1 bis 800 Halbzügen wird benötigt.');
  if (h.Variant && !/^(standard|chess|normal)$/i.test(h.Variant))
    throw Error('Nur normales Schach wird unterstützt.');
  const start = position(history[0].before).fen();
  const who = (name, fallback) => (!name || name === '?' ? fallback : name.slice(0, 80));
  return {
    start,
    moves: line(start, history.map(uci)),
    white: who(h.White, 'Weiß'),
    black: who(h.Black, 'Schwarz'),
    result: h.Result || '*',
  };
}
