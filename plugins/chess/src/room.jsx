import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Lightbulb,
  Play,
  MessageCircleQuestionMark,
  GraduationCap,
  X,
  Star,
  Eye,
  EyeOff,
  Check,
} from 'lucide';
import { Chess, at, de, line, uci, names, markLabel } from './chess.js';
import { Board, Icon, Piece, Tool, Pager } from './board.jsx';
import { Mic } from './dashboard.jsx';

const blank = () => ({ move: null, marks: [], text: '', question: '' });
const number = (fen, color) => fen.split(' ')[5] + (color === 'w' ? '. ' : '… ');
function ResponseTime({ timing }) {
  const [open, toggle] = useState(false);
  const seconds = (ms) => (ms / 1000).toFixed(1).replace('.', ',') + ' s';
  return (
    <>
      <button
        class="responseTime"
        aria-expanded={open}
        aria-label={'Antwortzeit ' + seconds(timing.totalMs) + ', Details'}
        onClick={() => toggle(!open)}
      >
        {seconds(timing.totalMs)}
      </button>
      {open && (
        <div class="timingDetail">
          {timing.provider} · {timing.id} · {timing.thinkingLevel || 'Standard'}
          <br />
          Modellauftrag inkl. Werkzeugen und Prüfung {seconds(timing.workerMs)} · Sonstige Verarbeitung{' '}
          {timing.totalMs - timing.workerMs} ms
        </div>
      )}
    </>
  );
}
function variantTitle(m) {
  if (!m) return 'Ausgangsstellung';
  if (m.san.startsWith('O-O')) return m.san.startsWith('O-O-O') ? 'Lange Rochade' : 'Kurze Rochade';
  return names[m.piece] + ' ' + m.from + ' → ' + m.to;
}
function Variation({ v, step, jump, back, ctx, report, onQuestion, analysis, lesson }) {
  const [question, set] = useState(''),
    [writing, write] = useState(false);
  const mic = useRef(),
    box = useRef();
  const exit = analysis ? 'Zur Analyse' : lesson ? 'Zum Entwurf' : 'Zur Partie';
  async function ask() {
    try {
      await mic.current?.finish();
      const text = (box.current?.value || question).trim();
      if (text) onQuestion(text);
    } catch (e) {
      report(e);
    }
  }
  const m = v.steps[step - 1];
  return (
    <div class="variant">
      <div class="vhead">
        <button class="soft" onClick={back}>
          <Icon i={ArrowLeft} />
          {exit}
        </button>
        <span>Variante</span>
      </div>
      <div class="vbody">
        <div class="overline">{step ? 'Schritt ' + step + ' von ' + v.steps.length : 'Vor der Zugfolge'}</div>
        <h2>{variantTitle(m)}</h2>
        <p>{m?.explain || v.intro || 'Gehe die Variante Zug für Zug durch.'}</p>
        <div class="movecard">
          {v.steps.map((x, i) => (
            <button key={i} class={'notation ' + (i === step - 1 ? 'here' : '')} onClick={() => jump(i + 1)}>
              {x.san}
            </button>
          ))}
        </div>
      </div>
      {onQuestion &&
        (writing ? (
          <div class="compose">
            <textarea
              ref={box}
              autoFocus
              rows="2"
              maxLength="12000"
              value={question}
              onInput={(e) => set(e.target.value)}
              aria-label="Frage zur Variante"
              placeholder="Was wäre, wenn …"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  ask();
                }
              }}
            />
            <div class="sendline">
              <Mic ctx={ctx} mic={mic} onText={(t) => set((q) => (q + ' ' + t).trim())} />
              <div class="spacer" />
              <button class="primary send" disabled={!question.trim()} onClick={ask}>
                Fragen
                <Icon i={ArrowUp} size={16} />
              </button>
            </div>
          </div>
        ) : (
          <button class="soft sm" onClick={() => write(true)}>
            <Icon i={MessageCircleQuestionMark} />
            Zur Variante fragen
          </button>
        ))}
      <div class="vcontrols">
        <button class="soft" disabled={!step} onClick={() => jump(step - 1)}>
          <Icon i={ArrowLeft} />
          Zurück
        </button>
        {step < v.steps.length ? (
          <button class="primary" onClick={() => jump(step + 1)}>
            Weiter
            <Icon i={ArrowRight} />
          </button>
        ) : (
          <button class="primary" onClick={back}>
            {exit}
            <Icon i={Check} />
          </button>
        )}
      </div>
    </div>
  );
}
function Prose({ m, show, highlight }) {
  const text = m.text || '';
  const parts = text.split(
    /(\((?:[KDTLS]?[a-h1-8]?x?[a-h][1-8](?:=[DSLT])?[+#]?|[0O]-[0O](?:-[0O])?[+#]?)\)|\b[a-h][1-8]\b)/g
  );
  return (
    <p>
      {parts.map((p, i) => {
        if (i % 2 === 0) return p;
        if (p.length === 2)
          return (
            <button key={i} class="word" onClick={() => highlight(p)}>
              {p}
            </button>
          );
        const san = p.slice(1, -1).replaceAll('0', 'O').replace(/[+#]/g, '');
        const idx = m.steps?.findIndex((step) => step.san.replace(/[+#]/g, '') === san) ?? -1;
        if (idx >= 0)
          return (
            <button key={i} class="word" onClick={() => show(m, idx + 1)}>
              {p}
            </button>
          );
        const candidate = new Chess(m.fen)
          .moves({ verbose: true })
          .find((x) => de(x.san).replace(/[+#]/g, '') === san);
        if (!candidate) return p;
        return (
          <button
            key={i}
            class="word"
            onClick={() =>
              show(
                { fen: m.fen, start: m.fen, steps: [{ ...line(m.fen, [uci(candidate)])[0], explain: text }] },
                1
              )
            }
          >
            {p}
          </button>
        );
      })}
    </p>
  );
}
function EnginePanel({ ctx, fen, show }) {
  const [value, set] = useState(null);
  useEffect(() => {
    let active = true;
    set(null);
    ctx
      .call('evaluate', { fen })
      .then((r) => {
        if (active) set(r);
      })
      .catch((e) => {
        if (active) set({ error: e.message });
      });
    return () => {
      active = false;
    };
  }, [fen]);
  if (!value || value.error) return <small>{value?.error || 'Stockfish rechnet …'}</small>;
  const cp = value.whiteCentipawns;
  const score =
    Math.abs(cp) > 99000
      ? cp > 0
        ? 'Matt für Weiß'
        : 'Matt für Schwarz'
      : (cp > 0 ? '+' : '') + (cp / 100).toFixed(2);
  return (
    <div class="engine">
      <b>Stockfish · {score}</b>
      <small>Aus weißer Sicht</small>
      {value.suggestions.map((r, i) => (
        <button
          key={i}
          class="engineRow"
          onClick={() => {
            const steps = line(fen, r.moves).map((m) => ({
              ...m,
              explain: 'Stockfish · ' + (m.color === 'w' ? 'Weiß' : 'Schwarz') + ' spielt ' + m.san + '.',
            }));
            show({ start: fen, steps }, 1);
          }}
        >
          <Icon i={Play} size={14} />
          {r.notation.slice(0, 5).join(' ')}
        </button>
      ))}
    </div>
  );
}

export function Room({ ctx, s, action, report, storeDraft }) {
  const g = s.game,
    analysis = s.type === 'analysis',
    lesson = !g;
  const [ply, setPly] = useState(s.selected ?? g?.moves.length ?? 0);
  const index = analysis ? Math.min(ply, g.moves.length) : g?.moves.length;
  const fen = g ? at(g, index) : s.fen;
  const [d, setDraft] = useState(s.draft || blank()),
    [asking, ask] = useState(!lesson);
  const [flip, rotate] = useState(g?.side === 'b' || (!g && new Chess(s.fen).turn() === 'b'));
  const [focus, highlight] = useState(''),
    [v, setV] = useState(null),
    [step, jump] = useState(0);
  const [branchMarks, drawBranch] = useState([]);
  const [engine, reveal] = useState(analysis && s.reveal === index),
    [tab, setTab] = useState(analysis ? 'moves' : 'chat');
  const thread = useRef(),
    mic = useRef(),
    input = useRef(),
    prev = useRef(s.rev),
    lastType = useRef(s.type),
    pending = useRef(null);
  const last = s.chat.findLast((m) => m.who === 'coach');
  const paused = g?.hold,
    busy = !!s.busy;
  const roomLocked = busy || s.closed;
  const pos = v && step ? v.steps[step - 1] : null;
  const selected = g?.moves[index - 1];
  const canMove =
    !roomLocked && (g ? s.type === 'game' && !g.result && !paused && new Chess(fen).turn() === g.side : !!last);
  function update(p) {
    const next = { ...d, ...p };
    setDraft(next);
    if (lesson && !roomLocked) storeDraft(s, next);
  }
  function show(card, n = 0) {
    if (lesson && !roomLocked && card.steps.length && card.fen === fen && !d.viewed) update({ viewed: true });
    setV(card);
    jump(n);
    highlight('');
  }
  useLayoutEffect(() => {
    drawBranch([]);
  }, [v, step]);
  function goto(i) {
    setPly(i);
    highlight('');
    reveal(false);
    setDraft(blank());
  }
  useLayoutEffect(() => {
    if (s.rev !== prev.current) {
      prev.current = s.rev;
      if (lesson) {
        setDraft(s.draft);
        if (pending.current === 'send' || pending.current === 'start' || !pending.current)
          rotate(new Chess(s.fen).turn() === 'b');
      } else if (
        ['ask', 'hint', 'branch'].includes(pending.current) ||
        (pending.current === 'move' && paused?.timing === 'before')
      ) {
        setDraft((current) => ({ ...blank(), marks: current.marks }));
      } else if (pending.current !== 'star') setDraft(blank());
      if (s.type !== lastType.current || (s.selected !== undefined && pending.current === 'recap')) {
        setPly(s.selected || 0);
        setTab('moves');
      }
      if (pending.current === 'ask' || pending.current === 'hint') {
        setTab('chat');
        if (lesson) ask(false);
      }
      if (analysis && last?.engine && s.reveal === index && pending.current === 'ask') reveal(true);
      if (last?.who === 'coach' && last.ply === g?.moves.length && !analysis) setTab('chat');
      lastType.current = s.type;
      pending.current = null;
      highlight('');
    }
  }, [s.rev]);
  useEffect(() => {
    if (!thread.current) return;
    if (tab === 'chat') thread.current.scrollTop = thread.current.scrollHeight;
    else if (analysis) thread.current.scrollTop = 0;
    else thread.current.scrollTop = thread.current.scrollHeight;
  }, [s.chat.length, tab, s.busy, !!v]);
  useEffect(() => {
    if (!v) return;
    function key(e) {
      if (e.defaultPrevented || document.querySelector('[role=dialog]')) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        setV(null);
      } else if (e.target.matches?.('textarea,input,[contenteditable=true]')) return;
      else if (['ArrowRight', 'ArrowLeft'].includes(e.key)) {
        e.preventDefault();
        jump((n) => Math.max(0, Math.min(v.steps.length, n + (e.key === 'ArrowRight' ? 1 : -1))));
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [v]);
  async function send(kind) {
    try {
      await mic.current?.finish();
      const value = { ...d, [asking ? 'question' : 'text']: input.current?.value ?? '' };
      pending.current = kind;
      await action(kind, { draft: value, ply: index });
    } catch (e) {
      report(e);
    }
  }
  function command(kind, extra) {
    pending.current = kind;
    return action(kind, extra);
  }
  const timedOut = !s.chat.length && lesson;
  const isClosed = s.closed;
  function submitted(m) {
    const steps = line(m.fen, [m.uci]).map((step) => ({
      ...step,
      marks: m.marks,
      explain: m.text || 'Dein Zug · ' + m.move,
    }));
    show({ start: m.fen, steps }, 1);
  }
  // Keep the annotated variation on the board while the chat waits for the answer.
  const sent = !v && s.pendingBranch;
  const sentStep = sent?.step ? line(sent.start, sent.moves)[sent.step - 1] : null;
  const currentBoard = v ? pos?.fen || v.start : sent ? sentStep?.fen || sent.start : fen;
  const own = v ? branchMarks : sent ? sent.marks : d.marks;
  const teacher = v ? pos?.marks || [] : sent ? sent.teacherMarks : last?.fen === fen ? last.marks || [] : [];
  function askBranch(question) {
    const branch = {
      start: v.start,
      moves: v.steps.map((m) => m.uci),
      step,
      marks: branchMarks,
      teacherMarks: teacher,
      question,
    };
    setV(null);
    setTab('chat');
    command('branch', { branch, ply: index });
  }
  const pager = v ? (
    <Pager num={step} max={v.steps.length} jump={jump} />
  ) : analysis ? (
    <Pager num={index} max={g.moves.length} jump={goto} />
  ) : null;
  const viewOnly = !!v || !canMove;
  const submitDisabled = roomLocked || (asking ? !d.question.trim() : !d.move && !d.text.trim());
  return (
    <div class="lesson">
      <div class="room">
        <Board
          fen={currentBoard}
          playing={s.type === 'game' && !v}
          pendingMove={s.busy === 'move'}
          flip={flip}
          rotate={() => rotate(!flip)}
          move={v || sent ? null : d.move}
          undo={() => update({ move: null })}
          last={v ? pos : sent ? sentStep : selected}
          focus={focus}
          readonly={viewOnly}
          teacher={teacher}
          own={own}
          draw={roomLocked ? null : v ? drawBranch : (marks) => update({ marks })}
          onMove={viewOnly ? null : (move) => (lesson ? update({ move }) : command('move', { move, marks: own }))}
          pager={sent ? null : pager}
        />
        <section class="conversation">
          {v ? (
            <Variation
              {...{ v, step, jump, ctx, report, analysis, lesson }}
              back={() => setV(null)}
              onQuestion={roomLocked ? null : askBranch}
            />
          ) : (
            <div class="talk">
              {g && (
                <div class="typebar">
                  <button class={tab === 'chat' ? 'picked' : ''} onClick={() => setTab('chat')}>
                    Gespräch
                  </button>
                  <button class={tab === 'moves' ? 'picked' : ''} onClick={() => setTab('moves')}>
                    {analysis ? 'Analyse' : 'Züge'}
                  </button>
                  <div class="spacer" />
                  {analysis ? (
                    <Tool
                      i={engine ? EyeOff : Eye}
                      label={engine ? 'Engine ausblenden' : 'Engine anzeigen'}
                      onClick={() => {
                        reveal(!engine);
                        setTab('moves');
                      }}
                    />
                  ) : (
                    <small>Stufe {g.level}</small>
                  )}
                </div>
              )}
              <div ref={thread} class="thread" aria-live="polite">
                {tab === 'moves' && g ? (
                  <>
                    {analysis && (
                      <>
                        <div class="sectionLine">
                          <h3>Schlüsselmomente</h3>
                          <Tool
                            label="Stellung merken"
                            i={Star}
                            active={g.stars.includes(index)}
                            disabled={roomLocked}
                            onClick={() => command('star', { ply: index })}
                          />
                        </div>
                        {(g.moments || []).map(({ ply, reason }) => (
                          <button
                            key={ply}
                            class={'moment ' + (index === ply - 1 ? 'here' : '')}
                            onClick={() => goto(ply - 1)}
                          >
                            <b>
                              {number(at(g, ply - 1), g.moves[ply - 1].color)}
                              {g.moves[ply - 1].san}
                            </b>
                            {reason}
                          </button>
                        ))}
                        {!!g.stars.length && (
                          <div class="movelist">
                            {g.stars.map((i) => (
                              <button key={i} class="notation" onClick={() => goto(i)}>
                                ★ {i ? g.moves[i - 1].san : 'Start'}
                              </button>
                            ))}
                          </div>
                        )}
                        {engine && <EnginePanel ctx={ctx} key={fen} fen={fen} show={show} />}
                      </>
                    )}
                    <h3>Partieverlauf</h3>
                    <div class="movelist">
                      {g.moves.map((m, i) => (
                        <button
                          disabled={!analysis}
                          key={i}
                          onClick={() => goto(i + 1)}
                          class={'notation ' + (index === i + 1 ? 'here' : '')}
                        >
                          {number(at(g, i), m.color)}
                          {m.san}
                        </button>
                      ))}
                    </div>
                    {!!g.help.length && (
                      <p class="fine">
                        Hilfe erhalten bei {g.help.map((h) => Math.ceil(h.ply / 2) + '. Zug').join(', ')}
                      </p>
                    )}
                    {analysis && (
                      <button class="soft sm" onClick={() => setTab('chat')}>
                        Diese Stellung besprechen
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    {g && !s.chat.length && (
                      <>
                        <div class="voice">
                          <Icon i={GraduationCap} />
                          Schachlehrer
                        </div>
                        <h2>
                          {analysis
                            ? 'Deine Partie'
                            : g.mode === 'guided'
                              ? 'Wir spielen gemeinsam'
                              : 'Deine freie Partie'}
                        </h2>
                        <p>
                          {analysis
                            ? 'Wähle in der Analyse einen Zug und frag mich zur Stellung.'
                            : g.mode === 'guided'
                              ? 'Spiel deinen Zug. Bei wichtigen Entscheidungen schauen wir gemeinsam genauer hin.'
                              : 'Spiel in Ruhe. Wenn du Hilfe möchtest, frag mich zur Stellung. Ich merke mir, wo ich geholfen habe.'}
                        </p>
                      </>
                    )}
                    {s.chat.map((m, i) =>
                      m.who === 'user' ? (
                        <div class="mine" key={i}>
                          {m.move && (
                            <>
                              <button class="word" onClick={() => submitted(m)}>
                                {m.move}
                              </button>{' '}
                            </>
                          )}
                          {m.text}
                          {m.marks?.length > 0 && <small>Markiert · {m.marks.map(markLabel).join(', ')}</small>}
                        </div>
                      ) : (
                        <div class="answer" key={i}>
                          <div class="voice">
                            <span>
                              <Icon i={GraduationCap} />
                            </span>
                            Schachlehrer
                            {m.timing && <ResponseTime timing={m.timing} />}
                          </div>
                          {i === s.chat.findIndex((msg) => msg.who === 'coach') && lesson && <h2>{s.title}</h2>}
                          <Prose
                            m={m}
                            show={show}
                            highlight={(field) => {
                              if (m.fen !== fen) show({ start: m.fen, steps: [], intro: m.text });
                              highlight(field);
                            }}
                          />
                          {analysis && m === last && m.engine && engine && m.ply === index && (
                            <EnginePanel ctx={ctx} key={fen} fen={fen} show={show} />
                          )}
                          <div class="helpbar">
                            {m.steps?.length > 0 && (
                              <button class="soft sm" onClick={() => show(m)}>
                                <Icon i={Play} size={14} />
                                Variante ansehen
                              </button>
                            )}
                            {m.fen !== fen && (
                              <button
                                class="soft sm"
                                onClick={() => show({ start: m.fen, steps: [], intro: m.text })}
                              >
                                Stellung zeigen
                              </button>
                            )}
                          </div>
                        </div>
                      )
                    )}
                    {s.pendingText && <div class="mine">{s.pendingText}</div>}
                    {s.warning && <p class="warning">{s.warning}</p>}
                  </>
                )}
              </div>
              {s.error && (
                <div class="problem" role="alert">
                  <div>{s.error}</div>
                  <div class="helpbar">
                    {s.retry && (
                      <button class="soft sm" onClick={() => action('retry')}>
                        Wiederholen
                      </button>
                    )}
                    <button class="soft sm" onClick={() => ctx.app.openSettings()}>
                      Modelle
                    </button>
                  </div>
                </div>
              )}
              {busy ? (
                <div class="pending">
                  <span>
                    {s.progress ||
                      (s.busy === 'move'
                        ? 'Am Zug …'
                        : s.busy === 'finish'
                          ? 'Nachbereitung …'
                          : 'Dein Lehrer denkt nach …')}
                  </span>
                  <button class="soft sm" onClick={() => action('cancel')}>
                    Stopp
                  </button>
                </div>
              ) : isClosed ? (
                <small>Abgeschlossen · Im Verlauf gespeichert</small>
              ) : g?.result && !analysis ? (
                <>
                  <p>Ergebnis · {g.result}</p>
                  {!!g.moves.length && (
                    <button class="primary" onClick={() => command('recap')}>
                      Gemeinsam analysieren
                    </button>
                  )}
                </>
              ) : (
                !timedOut && (
                  <div class="dock">
                    {paused && (
                      <div class="continue">
                        <button class="soft sm" onClick={() => action('undo')}>
                          Zug überdenken
                        </button>
                        <button class="primary" onClick={() => action('resume')}>
                          Weiterspielen
                        </button>
                      </div>
                    )}
                    {lesson ? (
                      <div class="typebar">
                        <button class={!asking ? 'picked' : ''} onClick={() => ask(false)}>
                          Antwort
                        </button>
                        <button class={asking ? 'picked' : ''} onClick={() => ask(true)}>
                          <Icon i={MessageCircleQuestionMark} size={15} />
                          Zwischenfrage
                        </button>
                        <div class="spacer" />
                        <Tool i={Lightbulb} label="Hinweis" onClick={() => send('hint')} />
                      </div>
                    ) : (
                      <small>{analysis ? 'Frage zur angezeigten Stellung' : 'Frage an den Lehrer'}</small>
                    )}
                    <div class="compose">
                      {d.move && (
                        <div class="draftmove">
                          <Piece piece={new Chess(fen).get(d.move.slice(0, 2))} />
                          <b>{line(fen, [d.move])[0].san}</b>
                          <span>
                            {d.move.slice(0, 2)} → {d.move.slice(2, 4)}
                          </span>
                          <div class="spacer" />
                          <Tool i={X} label="Vorschlag zurücknehmen" onClick={() => update({ move: null })} />
                        </div>
                      )}
                      <textarea
                        rows={2}
                        ref={input}
                        aria-label={asking ? 'Frage' : 'Gedankengang'}
                        maxLength={12000}
                        value={asking ? d.question : d.text}
                        placeholder={asking ? 'Was möchtest du wissen?' : 'Dein Gedankengang …'}
                        onInput={(e) => update({ [asking ? 'question' : 'text']: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !submitDisabled) {
                            e.preventDefault();
                            send(asking ? 'ask' : 'send');
                          }
                        }}
                      />
                      <div class="sendline">
                        <Mic
                          ctx={ctx}
                          mic={mic}
                          onText={(t) => {
                            const key = asking ? 'question' : 'text';
                            update({ [key]: (d[key] + ' ' + t).trim() });
                          }}
                        />
                        <div class="spacer" />
                        <button
                          class="primary send"
                          disabled={submitDisabled}
                          onClick={() => send(asking ? 'ask' : 'send')}
                        >
                          {asking ? 'Fragen' : 'Abschicken'}
                          <Icon i={ArrowUp} size={16} />
                        </button>
                      </div>
                    </div>
                  </div>
                )
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
