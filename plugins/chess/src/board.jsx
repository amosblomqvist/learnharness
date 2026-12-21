import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  ArrowUpRight,
  Circle,
  Eraser,
  FlipVertical2,
  MousePointer2,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Undo2,
} from 'lucide';
import { Chess, squares, names, de, uci } from './chess.js';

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
function Mark({ mark, flip }) {
  const pos = (s) => {
    const idx = squares.indexOf(s),
      i = flip ? 63 - idx : idx;
    return [(i % 8) + 0.5, Math.floor(i / 8) + 0.5];
  };
  const [x, y] = pos(mark.slice(0, 2));
  if (mark.length === 2)
    return <circle cx={x} cy={y} r=".42" stroke="currentColor" stroke-width=".08" fill="none" />;
  const [a, b] = pos(mark.slice(2)),
    angle = (Math.atan2(b - y, a - x) * 180) / Math.PI,
    len = Math.hypot(a - x, b - y) - 0.13;
  return (
    <g transform={'translate(' + x + ' ' + y + ') rotate(' + angle + ')'}>
      <path d={'M.12 0H' + (len - 0.24)} stroke="currentColor" stroke-width=".115" stroke-linecap="round" />
      <path d={'M' + len + ' 0l-.38 -.23v.46z'} fill="currentColor" />
    </g>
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
}) {
  const [mode, setMode] = useState('move'),
    [sel, select] = useState(null),
    [drag, setDrag] = useState(null),
    [promote, choose] = useState(null),
    [warn, error] = useState('');
  const ref = useRef(null);
  const base = new Chess(fen),
    proposed = move && base.moves({ verbose: true }).find((m) => uci(m) === move);
  const c = proposed ? new Chess(proposed.after) : base;
  const show = proposed || last;
  const targets = sel && mode === 'move' ? base.moves({ square: sel, verbose: true }).map((m) => m.to) : [];
  const canDraw = !!draw;
  useLayoutEffect(() => {
    select(null);
    choose(null);
    setMode('move');
    error('');
    setDrag(null);
    ref.current = null;
  }, [fen, move, readonly]);
  function highlight(mark) {
    if (!canDraw) return;
    if (own.includes(mark)) draw(own.filter((m) => m !== mark));
    else if (own.length < 32) draw([...own, mark]);
  }
  function tryMove(from, to) {
    if (!onMove || readonly) return;
    const opts = base.moves({ square: from, verbose: true }).filter((m) => m.to === to);
    if (opts.length > 1) {
      choose(opts);
      return;
    }
    if (opts.length) {
      select(null);
      onMove(uci(opts[0]));
      return;
    }
    if (base.get(to)?.color === base.turn()) select(to);
    else error('Dieser Zug ist nicht möglich.');
  }
  function tap(s) {
    error('');
    if (mode === 'spot' && canDraw) {
      highlight(s);
      return;
    }
    if (mode === 'arrow' && canDraw) {
      if (!sel) select(s);
      else {
        highlight(sel === s ? s : sel + s);
        select(null);
      }
      return;
    }
    if (readonly || !onMove) return;
    if (proposed) {
      undo();
      return;
    }
    if (sel === s) select(null);
    else if (sel) tryMove(sel, s);
    else if (base.get(s)?.color === c.turn()) select(s);
  }
  const cellAt = (e) => document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-sq]')?.dataset.sq;
  function down(e) {
    if (e.button === 1 || ref.current) return;
    const sq = e.target.closest('[data-sq]')?.dataset.sq;
    if (!sq) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    ref.current = { sq, id: e.pointerId, x: e.clientX, y: e.clientY, arrow: e.button === 2 || mode === 'arrow' };
  }
  function moving(e) {
    const g = ref.current;
    if (!g || g.id !== e.pointerId || Math.hypot(e.clientX - g.x, e.clientY - g.y) < 5) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const to = cellAt(e);
    if (g.arrow && canDraw) {
      setDrag({ arrow: to && to !== g.sq ? g.sq + to : null });
      return;
    }
    if (
      !onMove ||
      readonly ||
      mode !== 'move' ||
      (proposed ? proposed.to !== g.sq : c.get(g.sq)?.color !== c.turn())
    )
      return;
    setDrag({ sq: g.sq, x: e.clientX - rect.left, y: e.clientY - rect.top });
  }
  function up(e) {
    const g = ref.current;
    if (!g || g.id !== e.pointerId) return;
    ref.current = null;
    setDrag(null);
    error('');
    const to = cellAt(e);
    if (!to) return;
    if (g.arrow && canDraw && (to !== g.sq || e.button === 2)) {
      highlight(to === g.sq ? to : g.sq + to);
      select(null);
      return;
    }
    if (to === g.sq) {
      tap(to);
      return;
    }
    if (!onMove || readonly || mode !== 'move') return;
    if (proposed && proposed.to === g.sq && to === proposed.from) undo();
    else if (!proposed || proposed.to === g.sq) tryMove(proposed?.from || g.sq, to);
  }
  const order = flip ? [...squares].reverse() : squares;
  const helper =
    mode === 'arrow'
      ? 'Start und Ziel markieren'
      : mode === 'spot'
        ? 'Felder zum Markieren anklicken'
        : sel
          ? 'Wähle ein Zielfeld'
          : onMove && !readonly
            ? 'Figur ziehen oder zwei Felder anklicken'
            : '';
  return (
    <section class="boardunit">
      <div class="tools">
        <div class="turn">
          <i class={c.turn() === 'b' ? 'black' : ''} />
          {proposed
            ? 'Dein Vorschlag · ' + de(proposed.san)
            : c.isGameOver()
              ? 'Partieende'
              : (c.turn() === 'w' ? 'Weiß' : 'Schwarz') + ' am Zug' + (c.isCheck() ? ' · Schach' : '')}
        </div>
        <div class="spacer" />
        {canDraw && (
          <>
            {[
              [MousePointer2, 'move', 'Figur ziehen'],
              [ArrowUpRight, 'arrow', 'Pfeil zeichnen'],
              [Circle, 'spot', 'Feld markieren'],
            ].map(([i, key, label]) => (
              <Tool
                key={key}
                i={i}
                label={label}
                active={key === mode}
                onClick={() => {
                  setMode(mode === key ? 'move' : key);
                  select(null);
                  error('');
                }}
              />
            ))}
            <Tool
              i={Eraser}
              label="Eigene Markierungen entfernen"
              disabled={!own.length}
              onClick={() => {
                draw([]);
                select(null);
                setMode('move');
              }}
            />
            <b class="vsep" />
          </>
        )}
        <Tool i={FlipVertical2} label="Brett drehen" onClick={rotate} />
      </div>
      <div
        class={'board ' + mode}
        aria-label="Schachbrett"
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={down}
        onPointerMove={moving}
        onPointerUp={up}
        onPointerCancel={() => {
          setDrag(null);
          ref.current = null;
        }}
      >
        {order.map((s, i) => {
          const p = c.get(s);
          const state = [
            (Math.floor(i / 8) + i) % 2 ? 'pine' : 'cream',
            s === sel ? 'selected' : '',
            s === show?.from || s === show?.to ? 'moved' : '',
            s === focus ? 'focused' : '',
            targets.includes(s) ? (p ? 'capture' : 'legal') : '',
            drag?.sq === s ? 'dragging' : '',
          ].join(' ');
          return (
            <button
              key={s}
              data-sq={s}
              class={'cell ' + state}
              aria-label={
                s + ' · ' + (p ? (p.color === 'w' ? 'Weiß' : 'Schwarz') + ' · ' + names[p.type] : 'leer')
              }
              onClick={(e) => {
                if (!e.detail) tap(s);
              }}
            >
              {i % 8 === 0 && <span class="rank">{s[1]}</span>}
              {i > 55 && <span class="file">{s[0]}</span>}
              <Piece piece={p} />
            </button>
          );
        })}
        <svg class="marks teacher" viewBox="0 0 8 8" aria-hidden="true">
          {teacher.map((m, i) => (
            <Mark key={i} mark={m} flip={flip} />
          ))}
        </svg>
        <svg class="marks student" viewBox="0 0 8 8" aria-hidden="true">
          {own.map((m) => (
            <Mark key={m} mark={m} flip={flip} />
          ))}
          {drag?.arrow && <Mark mark={drag.arrow} flip={flip} />}
        </svg>
        {drag?.sq && (
          <div class="ghost" style={{ left: drag.x, top: drag.y }}>
            <Piece piece={c.get(drag.sq)} />
          </div>
        )}
      </div>
      {promote && (
        <div class="helpbar">
          {promote.map((m) => (
            <button
              key={m.promotion}
              class="soft sm"
              onClick={() => {
                choose(null);
                onMove(uci(m));
              }}
            >
              {names[m.promotion]}
            </button>
          ))}
          <button class="soft sm" onClick={() => choose(null)}>
            Abbrechen
          </button>
        </div>
      )}
      <div class="bbar">
        {pager ||
          (proposed ? (
            <button class="undobutton" onClick={undo}>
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
