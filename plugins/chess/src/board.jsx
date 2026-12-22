import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  ArrowUpRight,
  Square,
  X,
  Eraser,
  FlipVertical2,
  MousePointer2,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Undo2,
} from 'lucide';
import { Chess, squares, names, de, uci, markLabel } from './chess.js';
import { annotation, arrowPath, center, motion, squareAt, toggleMark } from './board-geometry.js';

export function Icon({ i, size = 17 }) {
  return (
    <svg
      width={size}
      height={size}
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      {i.map(([Tag, p], n) => (
        <Tag key={n} {...p} />
      ))}
    </svg>
  );
}
export function Tool({ i, label, active, ...rest }) {
  return (
    <button type="button" class={'ico' + (active ? ' active' : '')} aria-label={label} title={label} {...rest}>
      <Icon i={i} />
    </button>
  );
}
export function Piece({ piece }) {
  if (!piece) return null;
  // Only build-time bundled, licensed SVGs. Never accept SVG from the model.
  const html = CHESS_PIECES[piece.color + piece.type.toUpperCase()];
  return <svg class="piece" viewBox="0 0 45 45" aria-hidden="true" dangerouslySetInnerHTML={{ __html: html }} />;
}
function Arrow({ mark, flip }) {
  const [coords, color] = mark.split(':');
  if (coords.length !== 4) return null;
  const path = arrowPath(coords, flip);
  if (!path) return null;
  return (
    <g class={'annotation ' + (color || '')} data-mark={mark}>
      <path
        d={path.stem}
        stroke="currentColor"
        stroke-width=".19"
        stroke-linecap="round"
        stroke-linejoin="round"
        fill="none"
      />
      <path d={path.head} fill="currentColor" />
    </g>
  );
}
function markedSquares(marks) {
  const highlights = new Map();
  for (const mark of marks) {
    const [coords, color] = mark.split(':');
    if (coords.length === 2) highlights.set(coords, { color, mark });
  }
  return highlights;
}
function Promotion({ options, flip, play, cancel }) {
  const picker = useRef();
  const [x, y] = center(options[0].to, flip);
  const items = ['q', 'n', 'r', 'b'].map((type) => options.find((m) => m.promotion === type));
  useLayoutEffect(() => {
    picker.current?.querySelector('button').focus({ preventScroll: true });
  }, []);
  return (
    <div
      class="promotionShade"
      onClick={(e) => {
        if (e.target === e.currentTarget) cancel();
      }}
    >
      <div
        class={'promotionChoices' + (y > 4 ? ' upwards' : '')}
        role="group"
        aria-label="Bauer umwandeln"
        ref={picker}
        style={{ left: (x - 0.5) * 12.5 + '%' }}
      >
        {items.map((m) => (
          <button
            key={m.promotion}
            title={names[m.promotion]}
            aria-label={names[m.promotion]}
            onClick={() => play(m)}
          >
            <Piece piece={{ color: m.color, type: m.promotion }} />
          </button>
        ))}
        <Tool i={X} label="Abbrechen" onClick={cancel} />
      </div>
    </div>
  );
}
// Moves triggered by clicks and history controls travel from square to square.
// A dropped piece settles from the pointer, without retracing the entire drag.
function slide(board, from, to, flip, pointer) {
  if (!board || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const piece = board.querySelector('[data-sq="' + to + '"] .piece');
  if (!piece?.animate) return;
  const rect = board.getBoundingClientRect();
  const [x, y] = center(from, flip),
    [tx, ty] = center(to, flip);
  const dx = (pointer?.x ?? (x * rect.width) / 8) - (tx * rect.width) / 8;
  const dy = (pointer?.y ?? (y * rect.height) / 8) - (ty * rect.height) / 8;
  if (Math.hypot(dx, dy) < 1) return;
  const duration = pointer ? (from === to ? 150 : 70) : Math.min(215, 105 + Math.hypot(tx - x, ty - y) * 20);
  piece.getAnimations().forEach((animation) => animation.cancel());
  piece.animate(
    [
      { transform: 'translate(' + dx + 'px,' + dy + 'px)', zIndex: 4 },
      { transform: 'translate(0,0)', zIndex: 4 },
    ],
    { duration, easing: 'cubic-bezier(.22,.62,.34,1)' }
  );
}
export function Pager({ num, max, jump }) {
  return (
    <div class="pager">
      <Tool i={ChevronFirst} label="Zum Anfang" disabled={!num} onClick={() => jump(0)} />
      <Tool i={ChevronLeft} label="Zurück" disabled={!num} onClick={() => jump(num - 1)} />
      <span>
        {num} / {max}
      </span>
      <Tool i={ChevronRight} label="Weiter" disabled={num === max} onClick={() => jump(num + 1)} />
      <Tool i={ChevronLast} label="Zum Ende" disabled={num === max} onClick={() => jump(max)} />
    </div>
  );
}
export function Board({
  fen,
  move,
  onMove,
  own = [],
  draw,
  teacher = [],
  last,
  flip,
  rotate,
  focus,
  pager,
  undo,
  readonly = false,
  playing = false,
  pendingMove = false,
}) {
  const [mode, setMode] = useState('move');
  const [sel, select] = useState(null);
  const [drag, setDrag] = useState(null);
  const [promote, choose] = useState(null);
  const [warn, error] = useState('');
  const [preview, setPreview] = useState(null);
  const board = useRef(),
    gesture = useRef(),
    emptyTaps = useRef([]),
    ghost = useRef(),
    previous = useRef(),
    drop = useRef();
  const base = useMemo(() => new Chess(fen), [fen]);
  const proposed = useMemo(
    () => move && base.moves({ square: move.slice(0, 2), verbose: true }).find((m) => uci(m) === move),
    [base, move]
  );
  const submitted = playing && preview?.fen === fen ? preview.pieceMove : null;
  const show = proposed || submitted || last;
  const shownFen = (proposed || submitted)?.after || fen;
  const c = useMemo(() => (shownFen === fen ? base : new Chess(shownFen)), [base, shownFen]);
  const canDraw = !!draw && !submitted;
  const movable = !!onMove && !readonly && !submitted;
  const available = movable && mode === 'move';
  const source = (sq) => (proposed && sq === proposed.to ? proposed.from : sq);
  function canLift(sq) {
    return available && c.get(sq)?.color === base.turn() && base.get(source(sq))?.color === base.turn();
  }
  const from = sel && available ? source(sel) : null;
  const targets = useMemo(
    () =>
      new Map(
        from
          ? base
              .moves({ square: from, verbose: true })
              .filter((m) => m.to !== sel)
              .map((m) => [m.to, m])
          : []
      ),
    [from, base, sel]
  );
  const ownSquares = markedSquares(own),
    teacherSquares = markedSquares(teacher);
  const { inCheck, over } = useMemo(() => ({ inCheck: c.isCheck(), over: c.isGameOver() }), [c]);
  function cancelGesture() {
    const current = gesture.current;
    gesture.current = null;
    if (current && board.current?.hasPointerCapture(current.id)) board.current.releasePointerCapture(current.id);
    setDrag(null);
  }
  function reset() {
    cancelGesture();
    emptyTaps.current = [];
    select(null);
    choose(null);
    error('');
    setMode('move');
  }
  useLayoutEffect(reset, [shownFen, flip, readonly]);
  useLayoutEffect(() => {
    if (!preview) return;
    if (!playing || preview.fen !== fen || (!pendingMove && preview.acknowledged)) setPreview(null);
  }, [playing, preview, fen, pendingMove]);
  useLayoutEffect(() => {
    const next = { fen: shownFen, base: fen, flip, last: show, proposed: !!proposed };
    const pointer = drop.current;
    for (const { from, to } of motion(previous.current, next)) {
      slide(board.current, from, to, flip, pointer?.to === to ? pointer : null);
    }
    drop.current = null;
    previous.current = next;
  }, [shownFen, flip, move]);

  function highlight(mark) {
    if (!canDraw) return;
    const updated = toggleMark(own, mark);
    if (updated === own) error('Höchstens 32 Markierungen pro Stellung.');
    else draw(updated);
  }
  function clearMarks() {
    if (!canDraw || !own.length) return;
    draw([]);
    reset();
  }
  function commit(pieceMove, pointer) {
    if (!movable) return;
    choose(null);
    select(null);
    if (pointer) drop.current = { ...pointer, to: pieceMove.to };
    if (!playing) {
      onMove(uci(pieceMove));
      return;
    }
    // Render the verified local move while Stockfish/teacher checks the reply.
    // After acceptance the server owns the position, including a failed turn.
    const request = { fen, pieceMove };
    setPreview(request);
    Promise.resolve(onMove(uci(pieceMove))).then(
      (accepted) =>
        setPreview((p) => (p !== request ? p : accepted === false ? null : { ...request, acknowledged: true })),
      () => setPreview((p) => (p === request ? null : p))
    );
  }
  function attempt(sq, to, pointer) {
    if (!available) return;
    const origin = source(sq);
    if (proposed && sq === proposed.to && to === proposed.from) {
      if (pointer) drop.current = { ...pointer, to };
      undo();
      return;
    }
    const choices = base.moves({ square: origin, verbose: true }).filter((m) => m.to === to);
    if (choices.length > 1) {
      choose(choices);
      return;
    }
    if (choices.length) {
      commit(choices[0], pointer);
      return;
    }
    if (pointer) slide(board.current, sq, sq, flip, pointer);
    if (pointer) select(null);
    error('Dieser Zug ist nicht möglich.');
  }
  function tap(s, keys, selection, arrowHit) {
    if (mode === 'spot' && canDraw) {
      highlight(annotation(s, s, keys));
      return;
    }
    if (mode === 'arrow' && canDraw) {
      if (!selection) select(s);
      else {
        highlight(annotation(selection, s, keys));
        select(null);
      }
      return;
    }
    // A legal destination completes a click move, even on a highlighted square.
    // Erase only on a completed tap so that dragging never changes the drawing.
    const hit = arrowHit || ownSquares.get(s)?.mark;
    if (mode === 'move' && canDraw && hit && !targets.has(s)) {
      select(selection);
      highlight(hit);
      return;
    }
    if (!available) return;
    if (selection === s) select(null);
    else if (selection && targets.has(s)) attempt(selection, s);
    else if (canLift(s)) select(s);
    else if (selection) attempt(selection, s);
  }
  function down(e) {
    if ((e.button !== 0 && e.button !== 2) || gesture.current || promote) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const arrowHit = e.target.closest('.marks.student .annotation')?.dataset.mark;
    const sq = arrowHit ? squareAt(e.clientX, e.clientY, rect, flip) : e.target.closest('[data-sq]')?.dataset.sq;
    if (!sq) return;
    const secondary = e.button === 2;
    if (secondary && !canDraw) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    error('');
    const arrow = secondary || mode === 'arrow';
    const lift = !arrow && canLift(sq);
    gesture.current = {
      sq,
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      arrow,
      secondary,
      lift,
      selection: sel,
      rect,
      arrowHit,
    };
    if (lift) select(sq);
  }
  function positionGhost(g) {
    if (ghost.current && g?.pointer)
      ghost.current.style.transform =
        'translate3d(' + g.pointer.x + 'px,' + g.pointer.y + 'px,0) translate(-50%, -50%)';
  }
  function moving(e) {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId || (!g.pointer && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 4)) return;
    const to = squareAt(e.clientX, e.clientY, g.rect, flip);
    g.pointer = { x: e.clientX - g.rect.left, y: e.clientY - g.rect.top };
    if (g.arrow && canDraw) {
      const arrow = to && to !== g.sq ? annotation(g.sq, to, e) : null;
      if (g.arrowMark !== arrow) {
        g.arrowMark = arrow;
        setDrag({ arrow });
      }
      return;
    }
    if (!g.lift) return;
    // Keep pointer motion independent of Preact reconciliation and move generation.
    positionGhost(g);
    if (g.hover !== to) {
      g.hover = to;
      setDrag({ sq: g.sq, to });
    }
  }
  function up(e) {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    gesture.current = null;
    setDrag(null);
    const to = squareAt(e.clientX, e.clientY, g.rect, flip);
    // Pointer capture sends dblclick to the board. Both clicks must have
    // landed on empty space, even if the first one erased a mark.
    const empty =
      mode === 'move' &&
      canDraw &&
      !g.secondary &&
      !g.pointer &&
      to === g.sq &&
      !g.arrowHit &&
      !c.get(to) &&
      !ownSquares.has(to) &&
      !teacherSquares.has(to) &&
      !targets.has(to);
    emptyTaps.current = [emptyTaps.current[1], empty ? to : null];
    if (!to) {
      if (g.lift && g.pointer) slide(board.current, g.sq, g.sq, flip, g.pointer);
      select(null);
      return;
    }
    if (g.arrow && canDraw && (to !== g.sq || g.secondary)) {
      highlight(annotation(g.sq, to, e));
      select(null);
      return;
    }
    if (to === g.sq) {
      if (g.lift && g.pointer) {
        slide(board.current, g.sq, g.sq, flip, g.pointer);
        select(g.sq);
      } else if (!g.pointer) tap(to, e, g.selection, g.arrowHit);
    } else if (g.lift) attempt(g.sq, to, g.pointer);
  }
  const order = flip ? [...squares].reverse() : squares;
  const helper =
    mode === 'arrow'
      ? 'Start und Ziel markieren'
      : mode === 'spot'
        ? 'Felder zum Markieren anklicken'
        : sel
          ? 'Wähle ein Zielfeld'
          : available
            ? 'Figur ziehen oder zwei Felder anklicken'
            : '';
  return (
    <section class="boardunit">
      <div class="tools">
        <div class="turn">
          <i class={c.turn() === 'b' ? 'black' : ''} />
          {proposed
            ? 'Dein Vorschlag · ' + de(proposed.san)
            : over
              ? 'Partieende'
              : (c.turn() === 'w' ? 'Weiß' : 'Schwarz') + ' am Zug' + (inCheck ? ' · Schach' : '')}
        </div>
        <div class="spacer" />
        {canDraw && (
          <>
            {[
              [MousePointer2, 'move', 'Figur ziehen'],
              [ArrowUpRight, 'arrow', 'Pfeil zeichnen'],
              [Square, 'spot', 'Feld markieren'],
            ].map(([i, key, label]) => (
              <Tool
                key={key}
                i={i}
                label={label}
                active={key === mode}
                aria-pressed={key === mode}
                onClick={() => {
                  setMode(mode === key ? 'move' : key);
                  select(null);
                  error('');
                }}
              />
            ))}
            <Tool i={Eraser} label="Eigene Markierungen entfernen" disabled={!own.length} onClick={clearMarks} />
            <b class="vsep" />
          </>
        )}
        <Tool i={FlipVertical2} label="Brett drehen" onClick={rotate} />
      </div>
      <div
        ref={board}
        class={'board ' + mode + (drag?.sq ? ' grabbing' : '')}
        aria-label="Schachbrett"
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={down}
        onPointerMove={moving}
        onPointerUp={up}
        onDblClick={(e) => {
          const [first, second] = emptyTaps.current;
          if (e.button === 0 && first && first === second) clearMarks();
        }}
        onPointerCancel={reset}
        onLostPointerCapture={(e) => {
          if (gesture.current?.id === e.pointerId) reset();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && (promote || sel || gesture.current || mode !== 'move')) {
            e.preventDefault();
            e.stopPropagation();
            reset();
          }
        }}
      >
        {order.map((s, i) => {
          const p = c.get(s);
          const target = targets.get(s);
          const ownSquare = ownSquares.get(s),
            teacherSquare = teacherSquares.get(s);
          const state = [
            (Math.floor(i / 8) + i) % 2 ? 'pine' : 'cream',
            s === sel ? 'selected' : '',
            s === show?.from || s === show?.to ? 'moved' : '',
            s === focus ? 'focused' : '',
            canLift(s) ? 'liftable' : '',
            inCheck && p?.type === 'k' && p.color === c.turn() ? 'checked' : '',
            target ? (target.captured ? 'capture' : 'legal') : '',
            drag?.sq === s ? 'dragging' : '',
            drag?.to === s && drag?.sq !== s ? 'landing' : '',
          ].join(' ');
          return (
            <button
              type="button"
              key={s}
              data-sq={s}
              class={'cell ' + state}
              aria-pressed={s === sel}
              disabled={!!promote}
              aria-label={
                s +
                ' · ' +
                (p ? (p.color === 'w' ? 'Weiß' : 'Schwarz') + ' · ' + names[p.type] : 'leer') +
                (target ? (target.captured ? ' · Schlagzug' : ' · möglicher Zug') : '') +
                (ownSquare ? ' · markiert ' + markLabel(ownSquare.mark) : '')
              }
              onClick={(e) => {
                if (!e.detail) tap(s, e, sel);
              }}
            >
              {teacherSquare && (
                <span class={'tint teacher ' + (teacherSquare.color || '')} data-mark={teacherSquare.mark} />
              )}
              {ownSquare && <span class={'tint student ' + (ownSquare.color || '')} data-mark={ownSquare.mark} />}
              {i % 8 === 0 && <span class="rank">{s[1]}</span>}
              {i > 55 && <span class="file">{s[0]}</span>}
              <Piece piece={p} />
            </button>
          );
        })}
        <svg class="marks teacher" viewBox="0 0 8 8" aria-hidden="true">
          {teacher.map((m, i) => (
            <Arrow key={i} mark={m} flip={flip} />
          ))}
        </svg>
        <svg class="marks student" viewBox="0 0 8 8" aria-hidden="true">
          {own.map((m) => (
            <Arrow key={m} mark={m} flip={flip} />
          ))}
          {drag?.arrow && <Arrow mark={drag.arrow} flip={flip} />}
        </svg>
        {drag?.sq && (
          <div
            class="ghost"
            ref={(el) => {
              ghost.current = el;
              positionGhost(gesture.current);
            }}
          >
            <Piece piece={c.get(drag.sq)} />
          </div>
        )}
        {promote && <Promotion options={promote} flip={flip} play={commit} cancel={reset} />}
      </div>
      <div class="bbar">
        {pager ||
          (proposed && movable ? (
            <button class="undobutton" onClick={() => undo()}>
              <Icon i={Undo2} size={15} /> Zug ändern
            </button>
          ) : (
            <span role="status">{warn || helper}</span>
          ))}
        {own.length > 0 && <span class="marked">{own.length} markiert</span>}
      </div>
    </section>
  );
}
