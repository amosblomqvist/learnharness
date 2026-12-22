import { useEffect, useRef, useState } from 'preact/hooks';
import {
  ArrowRight,
  BookOpen,
  Target,
  ChessKnight,
  ChessPawn,
  ChevronRight,
  Upload,
  Plus,
  Clock3,
  Check,
  Compass,
  ScanEye,
  BookMarked,
} from 'lucide';
import { Icon, Piece } from './board.jsx';
import art from './art.svg';
import { dateKey } from './chess.js';

export function Mic({ ctx, onText, mic, disabled = false }) {
  const ref = useRef(),
    listener = useRef();
  listener.current = onText;
  useEffect(() => {
    const ctrl = new AbortController();
    const h = ctx.ui.mountDictation(
      ref.current,
      { disabled, onTranscript: (t) => listener.current(t) },
      { signal: ctrl.signal }
    );
    mic.current = h;
    return () => {
      ctrl.abort();
      mic.current = null;
      h.dispose();
    };
  }, [ctx]);
  useEffect(() => {
    mic.current?.update({ disabled });
  }, [disabled]);
  return <span class="speech" ref={ref} />;
}
export function Dashboard({ state, go, create, popup }) {
  const { memory: m, list } = state;
  const welcome = !m.stages.length;
  const next = list.find((s) => !s.closed && ['lesson', 'welcome'].includes(s.type));
  const due = m.reviews.filter((r) => r.date <= dateKey());
  const games = list.filter((s) => s.type === 'game' && !s.result);
  const archive = list.filter((s) => s.id !== next?.id && !games.includes(s));
  const label = next
    ? next.busy
      ? 'In Vorbereitung'
      : next.error
        ? 'Stunde prüfen'
        : 'Stunde fortsetzen'
    : welcome
      ? 'Kennenlernen'
      : 'Nächste Stunde';
  const start = () => (next ? go(next.id) : welcome ? popup('welcome') : create({ type: 'lesson' }));
  const preparatory = list.find((s) => s.busy && s.id !== next?.id);
  return (
    <div class="start">
      <div class="greeting">
        <h1>{welcome ? 'Willkommen am Brett.' : 'Willkommen zurück.'}</h1>
        <p>
          <Icon i={Target} />
          <span>
            Dein Lernziel <b>{m.goal}</b>
          </span>
        </p>
      </div>
      <section class="feature">
        <div dangerouslySetInnerHTML={{ __html: art }} />
        <div class="copy">
          <div class="overline">
            <Icon i={BookOpen} size={16} />
            {label}
          </div>
          <h2>{next?.title || m.title}</h2>
          <p>{m.why}</p>
          <button class="primary open" onClick={start}>
            {next ? 'Stunde fortsetzen' : welcome ? 'Erste Stunde starten' : 'Stunde öffnen'}
            <Icon i={ArrowRight} />
          </button>
        </div>
      </section>
      {preparatory && (
        <button class="inlineNotice" onClick={() => go(preparatory.id)}>
          In Bearbeitung · {preparatory.title} <Icon i={ChevronRight} />
        </button>
      )}
      <div class="quick">
        <button class="soft" onClick={() => popup('game')}>
          <Icon i={Plus} />
          Partie spielen
        </button>
        <button class="soft" onClick={() => popup('import')}>
          <Icon i={Upload} />
          Partie importieren
        </button>
        <button class="soft" onClick={() => popup('archive')}>
          <Icon i={Clock3} />
          Verlauf
        </button>
      </div>
      <div class="sect">
        <h2>Wiederholungen</h2>
        <span>{due.length || 'Keine'} fällig</span>
      </div>
      {due.map((item) => {
        const resumed = list.find((s) => s.type === 'review' && !s.closed && s.topic === item.topic);
        return (
          <Row
            key={item.id}
            icon={BookMarked}
            title={item.topic}
            description={item.why}
            action={resumed ? 'Fortsetzen' : 'Üben'}
            onClick={() => (resumed ? go(resumed.id) : create({ type: 'review', reviewId: item.id }))}
          />
        );
      })}
      {!due.length && (
        <div class="empty">
          <Icon i={Check} />
          {m.reviews[0]
            ? 'Nächster Termin am ' + formatDate(m.reviews[0].date)
            : 'Heute sind keine Wiederholungen offen.'}
        </div>
      )}
      <section class="games">
        <div class="sect">
          <h2>Offene Partien</h2>
        </div>
        {games.map((s) => (
          <SessionRow key={s.id} s={s} go={go} />
        ))}
        {!games.length && (
          <div class="empty">
            <Icon i={ChessPawn} />
            Du hast gerade keine laufende Partie.
          </div>
        )}
      </section>
      {!!archive.length && (
        <>
          <div class="sect">
            <h2>Zuletzt geöffnet</h2>
          </div>
          {archive.slice(0, 3).map((s) => (
            <SessionRow key={s.id} s={s} go={go} />
          ))}
        </>
      )}
      <button class="licenceLink" onClick={() => popup('info')}>
        Brettsteuerung und Quellen
      </button>
    </div>
  );
}
function formatDate(str) {
  return new Date(str + 'T12:00:00').toLocaleDateString('de-DE');
}
function Row({ icon, title, description, action, onClick }) {
  return (
    <button class="row" onClick={onClick}>
      <span class="tile">
        <Icon i={icon} size={23} />
      </span>
      <span class="topic">
        {title}
        <small>{description}</small>
      </span>
      <span class="rowaction">
        {action}
        <Icon i={ChevronRight} size={16} />
      </span>
    </button>
  );
}
function SessionRow({ s, go }) {
  return (
    <Row
      icon={s.type === 'game' ? ChessKnight : s.type === 'analysis' ? ScanEye : BookOpen}
      title={s.title}
      description={[
        new Date(s.updated).toLocaleDateString('de-DE'),
        s.ply != null && Math.ceil(s.ply / 2) + ' Züge',
        s.result,
        s.closed && 'Abgeschlossen',
        s.error && 'Prüfen',
        s.busy && 'In Arbeit',
      ]
        .filter(Boolean)
        .join(' · ')}
      action={s.closed ? 'Ansehen' : 'Öffnen'}
      onClick={() => go(s.id)}
    />
  );
}
export function Sheet({ kind, state, ctx, go, create, action, report }) {
  const m = state.memory;
  const [text, change] = useState(''),
    [mode, setMode] = useState('guided'),
    [side, setSide] = useState('w'),
    [level, setLevel] = useState(m.level);
  const mic = useRef(),
    intro = useRef();
  if (kind === 'welcome')
    return (
      <>
        <h2>Wie spielst du bisher?</h2>
        <p>
          Womit hast du schon geübt? Erzähl mir, wann dir eine Zugidee fehlt und was du gern verstehen möchtest.
          Danach schauen wir uns gemeinsam eine Stellung an.
        </p>
        <textarea
          class="field"
          ref={intro}
          rows="5"
          maxLength="12000"
          placeholder="Ich spiele seit …"
          value={text}
          onInput={(e) => change(e.target.value)}
        />
        <div class="sendline">
          <Mic ctx={ctx} mic={mic} onText={(t) => change((v) => (v + ' ' + t).trim())} />
          <div class="spacer" />
          <button
            class="primary"
            onClick={async () => {
              try {
                await mic.current?.finish();
                const value = intro.current?.value ?? text;
                if (!value.trim()) throw Error('Schreib oder diktiere zuerst ein paar Worte.');
                create({ type: 'welcome', text: value });
              } catch (e) {
                report(e);
              }
            }}
          >
            Zum Brett <Icon i={ArrowRight} />
          </button>
        </div>
        <p class="fine">
          Der Lehrer nutzt dein konfiguriertes Modell. Nach jeder abgeschlossenen Einheit aktualisiert es deinen
          Lernplan. Die Anfragen können je nach Anbieter Kosten verursachen.
        </p>
      </>
    );
  if (kind === 'game' || kind === 'import')
    return (
      <>
        <h2>{kind === 'game' ? 'Neue Partie' : 'Partie analysieren'}</h2>
        {kind === 'import' ? (
          <>
            <p>
              Füge einen öffentlichen Partielink von Lichess oder Chess.com ein oder lade eine einzelne Partie als
              PGN.
            </p>
            <textarea
              class="field"
              rows="4"
              placeholder="https://lichess.org/… oder PGN"
              value={text}
              onInput={(e) => change(e.target.value)}
              maxLength="500000"
            />
            <input
              class="filepick"
              aria-label="PGN-Datei"
              type="file"
              accept=".pgn,.txt,application/x-chess-pgn"
              onChange={async (e) => {
                try {
                  const file = e.target.files[0];
                  if (!file) return;
                  if (file.size > 500000) throw Error('Bitte eine einzelne PGN bis 500 KB wählen.');
                  change(await file.text());
                } catch (e) {
                  report(e);
                }
              }}
            />
            <p class="fine">
              Bei Links wird die Partie direkt vom Schachanbieter abgerufen. Besprochen wird sie mit deinem
              Lehrmodell.
            </p>
          </>
        ) : (
          <>
            <div class="switch">
              {[
                ['guided', 'Geführt'],
                ['free', 'Frei'],
              ].map(([key, title]) => (
                <button key={key} class={mode === key ? 'picked' : ''} onClick={() => setMode(key)}>
                  {title}
                </button>
              ))}
            </div>
            <p>
              {mode === 'free'
                ? 'Du spielst ohne Unterbrechungen. Der Lehrer hilft dir nur, wenn du fragst.'
                : 'Der Lehrer begleitet die Partie, kann gezielt Situationen herbeiführen und bei wichtigen Entscheidungen pausieren. Dabei können Modellaufrufe entstehen.'}
            </p>
            <h3>Spielstärke · {level}</h3>
            <input
              type="range"
              min="0"
              max="20"
              value={level}
              aria-label="Spielstärke"
              onInput={(e) => setLevel(+e.target.value)}
            />
            <small>
              {m.stages.length ? 'Empfehlung des Lehrers' : 'Einstieg ohne bisherige Spielanalyse'} · Stufe{' '}
              {m.level} von 20
            </small>
          </>
        )}
        <h3>Deine Farbe</h3>
        <div class="switch">
          {['w', 'b'].map((c) => (
            <button key={c} class={side === c ? 'picked' : ''} onClick={() => setSide(c)}>
              <Piece piece={{ type: 'k', color: c }} />
              {c === 'w' ? 'Weiß' : 'Schwarz'}
            </button>
          ))}
        </div>
        <button
          class="primary wide"
          disabled={kind === 'import' && !text.trim()}
          onClick={() =>
            create(kind === 'import' ? { type: kind, source: text, side } : { type: kind, mode, side, level })
          }
        >
          {kind === 'import' ? 'Importieren und analysieren' : 'Partie starten'}
          <Icon i={ArrowRight} />
        </button>
      </>
    );
  if (kind === 'plan')
    return (
      <>
        <h2>Dein Lernplan</h2>
        <p>{m.goal}</p>
        <div class="plan">
          {m.stages.map((s, i) => (
            <div key={s + i}>
              <Icon i={i < m.current ? Check : i === m.current ? Target : Compass} />
              <div>
                {s}
                <small>{i < m.current ? 'Erarbeitet' : i === m.current ? 'Aktuelle Etappe' : 'Ausblick'}</small>
              </div>
            </div>
          ))}
        </div>
        <h3>{m.title}</h3>
        <p>{m.why}</p>
        {!!m.reviews.length && (
          <>
            <h3>Wiedervorlage</h3>
            {m.reviews.map((r) => (
              <p key={r.id}>
                {formatDate(r.date)} · {r.topic}
              </p>
            ))}
          </>
        )}
      </>
    );
  if (kind === 'profile')
    return (
      <>
        <h2>Dein Lernprofil</h2>
        <h3>Das gelingt dir</h3>
        {m.strengths.map((x) => (
          <p key={x}>{x}</p>
        ))}
        {!m.strengths.length && <p>Noch keine gesicherten Beobachtungen.</p>}
        <h3>Daran arbeitest du</h3>
        {m.difficulties.map((x) => (
          <p key={x}>{x}</p>
        ))}
        {!m.difficulties.length && <p>Wir prüfen das gemeinsam am Brett.</p>}
        <p class="fine">Einzelheiten und mögliche Ursachen kannst du jederzeit mit dem Lehrer besprechen.</p>
      </>
    );
  if (kind === 'archive')
    return (
      <>
        <h2>Verlauf</h2>
        {!state.list.length && <p>Hier erscheinen deine Stunden und Partien.</p>}
        {state.list.map((s) => (
          <SessionRow key={s.id} s={s} go={go} />
        ))}
      </>
    );
  if (kind === 'finish' || kind === 'resign')
    return (
      <>
        <h2>{kind === 'finish' ? 'Einheit abschließen?' : 'Partie aufgeben?'}</h2>
        <p>
          {kind === 'finish'
            ? 'Der Lehrer wertet deine Überlegungen aus und plant deine nächste Stunde und anstehende Wiederholungen. Über den Verlauf bleibt diese Einheit lesbar.'
            : 'Die Partie wird als Niederlage gewertet. Danach kannst du sie Zug für Zug besprechen.'}
        </p>
        <button class="primary wide" onClick={() => action(kind)}>
          {kind === 'finish' ? 'Abschließen und nachbereiten' : 'Aufgeben'}
        </button>
      </>
    );
  return (
    <>
      <h2>Am Brett</h2>
      <p>
        Klicke Start und Ziel an oder ziehe eine Figur. In Aufgaben bleibt dein Zug ein Vorschlag. In Partien zählt
        er sofort.
      </p>
      <p>
        Rechtsklick färbt ein Feld rot, Rechtsziehen zeichnet einen orangefarbenen Pfeil. Halte ⇧ für Grün, Option
        (Alt) für Blau oder ⌘ (Strg) für rote Pfeile und orangefarbene Felder. Auf dem Trackpad kannst du auch die
        Werkzeuge über dem Brett verwenden.
      </p>
      <p>
        Im Zugmodus entfernt ein Linksklick auf einen eigenen Pfeil oder ein markiertes Feld nur diese Markierung.
        Ein Doppelklick auf ein leeres Feld oder ein Klick auf den Radierer löscht alle eigenen Markierungen. Beim
        Ziehen und bei Rückfragen bleiben sie sichtbar. Der Lehrer erhält sie mit deiner Nachricht. Seine Hinweise
        sind violett.
      </p>
      <p>In Varianten navigierst du mit ← und →. Escape bringt dich zum Entwurf zurück.</p>
      <h3>Technik</h3>
      <p>
        Stockfish 19 Lite rechnet lokal. Positionen und Erklärungen entstehen mit deinem gewählten Modell.
        Engine-Ergebnisse sind Suchergebnisse und KI-Erklärungen können Fehler enthalten.
      </p>
      <p class="fine">
        Figuren von Cburnett, Wikimedia Commons, CC BY-SA 3.0, Farben angepasst. Weitere Lizenzen im Schachpaket.
      </p>
    </>
  );
}
