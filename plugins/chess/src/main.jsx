import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ArrowLeft, ChessKnight, Map, UserRound, CircleHelp, X } from 'lucide';
import { Icon, Tool } from './board.jsx';
import { Dashboard, Sheet } from './dashboard.jsx';
import { Room } from './room.jsx';

const titles = {
  welcome: 'Kennenlernen',
  game: 'Neue Partie',
  import: 'Partie importieren',
  plan: 'Lernplan',
  profile: 'Lernprofil',
  archive: 'Verlauf',
  finish: 'Abschließen',
  resign: 'Aufgeben',
  info: 'Am Brett',
};
const message = (e) => e?.message || String(e);

function Dialog(props) {
  const [pending, setPending] = useState(false),
    [error, showError] = useState('');
  const report = (e) => showError(message(e));
  function guarded(fn) {
    return async (value) => {
      if (pending) return;
      showError('');
      setPending(true);
      try {
        await fn(value);
        props.close();
      } catch (e) {
        report(e);
        setPending(false);
      }
    };
  }
  return (
    <div class="lh-schach">
      <div class="modal">
        <fieldset disabled={pending}>
          <Sheet
            {...props}
            report={report}
            create={guarded(props.create)}
            action={guarded(props.action)}
            go={guarded(props.go)}
          />
        </fieldset>
        {pending && <p role="status">Wird vorbereitet …</p>}
        {error && (
          <p class="problem" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

function App({ ctx, signal }) {
  const [state, set] = useState(null),
    [error, showError] = useState('');
  const ref = useRef({ id: null, version: -1, alive: true, saving: Promise.resolve() }).current;
  const report = (e) => {
    if (ref.alive) showError(message(e));
  };
  function accept(data) {
    if (!ref.alive || ref.id !== (data.id || null) || data.version < ref.version) return;
    ref.version = data.version;
    if (data.current?.closed && ref.finishing === ref.id) {
      ref.finishing = null;
      ref.id = null;
      set({ ...data, id: null, current: null });
    } else set(data);
  }
  async function refresh() {
    const data = await ctx.call('snapshot', ref.id ? { id: ref.id } : {});
    accept(data);
  }
  function flush() {
    clearTimeout(ref.timer);
    const item = ref.draft;
    if (item) {
      ref.draft = null;
      ref.saving = ref.saving.then(() => ctx.call('draft', item)).catch(report);
    }
    return ref.saving;
  }
  function storeDraft({ id, rev }, value) {
    ref.draft = { id, rev, value };
    clearTimeout(ref.timer);
    ref.timer = setTimeout(flush, 250);
  }
  async function navigate(id) {
    showError('');
    await flush();
    if (!ref.alive) return;
    ref.id = id || null;
    ref.finishing = null;
    await refresh();
  }
  async function create(input) {
    if (ref.creating) return;
    ref.creating = true;
    let data;
    try {
      data = await ctx.call('create', input);
    } finally {
      ref.creating = false;
    }
    if (!ref.alive) return;
    ref.id = data.id;
    ref.finishing = null;
    accept(data);
    await refresh();
  }
  async function action(kind, options = {}) {
    const { id, rev } = state.current;
    if (options.draft && ref.draft?.id === id && ref.draft.rev === rev) {
      // The action persists the entire draft with the pending job.
      clearTimeout(ref.timer);
      ref.draft = null;
      await ref.saving;
    } else await flush();
    if (!ref.alive || ref.id !== id) return false;
    if (kind === 'finish' || (kind === 'resign' && !state.current.game.moves.length)) ref.finishing = id;
    try {
      const data = await ctx.call('action', { id, rev, action: kind, ...options });
      accept(data);
      return true;
    } catch (e) {
      if (options.draft && !state.current.game && ref.alive && ref.id === id && !ref.draft)
        storeDraft({ id, rev }, options.draft);
      throw e;
    }
  }
  function popup(kind) {
    const handle = ctx.ui.openDialog(
      {
        title: titles[kind],
        content(container) {
          render(
            <Dialog {...{ kind, state, ctx, create, action, go: navigate }} close={() => handle.dispose()} />,
            container
          );
          return () => render(null, container);
        },
      },
      { signal }
    );
  }
  useEffect(() => {
    const sync = () => refresh().catch(report);
    const off = ctx.onNotification((e) => {
      if (e.pluginId !== ctx.manifest.id) return;
      if (e.topic === 'changed') sync();
      if (e.topic === 'progress' && e.data.id === ref.id)
        set((old) =>
          old?.current?.id === e.data.id ? { ...old, current: { ...old.current, progress: e.data.label } } : old
        );
    });
    const resync = ctx.onResync(sync);
    window.addEventListener('focus', sync);
    window.addEventListener('pagehide', flush);
    sync();
    return () => {
      ref.alive = false;
      off();
      resync();
      flush();
      window.removeEventListener('focus', sync);
      window.removeEventListener('pagehide', flush);
    };
  }, []);
  useEffect(() => {
    // Recover the result even if the notification stream disconnected during a turn.
    if (!state?.list.some((s) => s.busy)) return;
    const poll = setInterval(() => refresh().catch(report), 4000);
    return () => clearInterval(poll);
  }, [state?.version]);
  const s = state?.current;
  // Starting a different exercise resets the composer before rendering the new
  // position. An intermediate question must leave the current draft mounted.
  const roomKey = s && (s.type === 'game' ? s.id : s.id + '-' + s.boardVersion);
  const go = (id) => navigate(id).catch(report);
  return (
    <div class="lh-schach chessview">
      <div class="stage">
        <div class="main">
          <header>
            <button class="brandname" onClick={() => go()}>
              {s ? <Icon i={ArrowLeft} /> : <Icon i={ChessKnight} size={23} />}Übersicht
            </button>
            {s && <span class="crumb">{s.title}</span>}
            <div class="spacer" />
            {state && !s && (
              <>
                <button class="topbtn" onClick={() => popup('plan')}>
                  <Icon i={Map} />
                  Lernplan
                </button>
                <button class="topbtn" onClick={() => popup('profile')}>
                  <Icon i={UserRound} />
                  Lernprofil
                </button>
              </>
            )}
            {s &&
              !s.closed &&
              (s.type === 'game' ? (
                !s.game.result && (
                  <button class="topbtn" disabled={s.busy} onClick={() => popup('resign')}>
                    Aufgeben
                  </button>
                )
              ) : (
                <button class="soft sm" disabled={!!s.busy || !s.chat.length} onClick={() => popup('finish')}>
                  Abschließen
                </button>
              ))}
            {state && <Tool i={CircleHelp} label="Brettsteuerung und Quellen" onClick={() => popup('info')} />}
          </header>
          {state ? (
            s ? (
              <Room
                key={roomKey}
                {...{ s, ctx, report, storeDraft }}
                action={(...args) =>
                  action(...args).catch((e) => {
                    report(e);
                    return false;
                  })
                }
              />
            ) : (
              <div class="home">
                <Dashboard {...{ state, go, popup }} create={(input) => create(input).catch(report)} />
              </div>
            )
          ) : (
            <div class="start">
              {error ? (
                <button class="soft" onClick={() => go()}>
                  Erneut laden
                </button>
              ) : (
                'Schach wird geöffnet …'
              )}
            </div>
          )}
          {error && (
            <div class="toast" role="alert">
              {error}
              <Tool i={X} label="Schließen" onClick={() => showError('')} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ModelRow({ ctx, role, title, data, signal }) {
  const mount = useRef();
  const [value, setValue] = useState(data.settings[role]),
    [busy, lock] = useState(false),
    [err, report] = useState('');
  const chosen = value || data[role];
  const model = chosen?.model;
  const widgets = useRef({});
  async function save(next) {
    if (busy) return;
    lock(true);
    report('');
    try {
      const settings = await ctx.call('settings', { role, value: next });
      setValue(settings[role]);
    } catch (e) {
      report(message(e));
    } finally {
      lock(false);
    }
  }
  const actions = useRef({});
  actions.current = {
    model: (m) => save(m ? { model: m } : null),
    thinking: (t) => save({ model, thinkingLevel: t }),
  };
  useEffect(() => {
    const [a, b] = mount.current.children;
    const pick = ctx.ui.mountModelPicker(
      a,
      { value: model, onChange: (v) => actions.current.model(v) },
      { signal }
    );
    const think = ctx.ui.mountThinkingPicker(
      b,
      { model, value: chosen?.thinkingLevel, onChange: (v) => actions.current.thinking(v) },
      { signal }
    );
    widgets.current = { pick, think };
    return () => {
      think.dispose();
      pick.dispose();
    };
  }, []);
  useEffect(() => {
    widgets.current.pick.update({ value: model, disabled: busy });
    widgets.current.think.update({ model, value: chosen?.thinkingLevel, disabled: busy || !model });
  }, [chosen, busy]);
  return (
    <section>
      <strong>{title}</strong>
      <div ref={mount}>
        <div />
        <div />
      </div>
      <button disabled={!value || busy} onClick={() => save(null)}>
        {value
          ? 'Learn-Harness-Vorgabe übernehmen'
          : 'Folgt Learn Harness' + (role === 'plan' && data.cheap ? ' · günstiges Modell' : '')}
      </button>
      {err && <p role="alert">{err}</p>}
    </section>
  );
}
function Models({ ctx, signal }) {
  const [data, set] = useState(null),
    [err, report] = useState('');
  useEffect(() => {
    ctx
      .call('models', {})
      .then(set)
      .catch((e) => report(message(e)));
  }, []);
  return (
    <div class="lh-schach-settings">
      {err || !data ? (
        err || 'Modelle werden geladen …'
      ) : (
        <>
          <ModelRow {...{ ctx, data, signal }} role="coach" title="Unterricht und Partieanalyse" />
          <ModelRow {...{ ctx, data, signal }} role="plan" title="Nachbereitung und Lernplan" />
          <p>
            Stockfish läuft lokal. Der jeweilige Modellanbieter erhält die relevanten Züge, Nachrichten,
            Markierungen und Lernbeobachtungen.
          </p>
        </>
      )}
    </div>
  );
}

export function activate(ctx) {
  function mount(Component) {
    return (container, signal) => {
      render(<Component ctx={ctx} signal={signal} />, container);
      return () => render(null, container);
    };
  }
  const disposers = [
    ctx.registerView({ id: 'board', name: 'Schach', mount: mount(App) }),
    ctx.registerAction({ id: 'open', name: 'Schach', run: () => ctx.app.openView('board') }),
    ctx.placeAction({ id: 'open-sidebar', actionId: 'open', location: 'sidebar' }),
    ctx.registerSettings(mount(Models)),
  ];
  const dispose = () => {
    for (const cleanup of disposers.splice(0).reverse()) cleanup();
  };
  ctx.cleanup(dispose);
  return dispose;
}
