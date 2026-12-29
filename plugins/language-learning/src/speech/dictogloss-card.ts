/** The dictogloss card. A first line and a note that the notes go in the app's
 * "Your thinking" box below (a plugin cannot relabel it); a small player that plays the passage twice, each
 * listen spent in the backend when it starts so a reload gives no extra listen, with Play and Pause
 * only (no Stop, no 0.75×, no Regenerate) and Retry and Continue another way when the audio fails; the rebuild
 * box, which opens after the second listen, with "I don't know" beside it; and "Show text", which ends the passage. The
 * passage is never on the page before "Show text". The submitted card starts with the rebuild, then the check's status,
 * the passage and, once saved, each judged word's result, with no replay. */
import type { JsonValue, PluginProblemEditorHandle, PluginSelectedProblemEditorProps, PluginSelectedProblemRenderer, PluginProblemSubmissionState, PluginQuestionEditorKey } from "learnharness-plugin-api";
import { element, idOf } from "./dom.ts";
import { mountTypedDontKnow, DONT_KNOW_LABEL } from "./dont-know.ts";
import { failed, type PlaybackStore } from "./playback-state.ts";
import { createSpeechPlayer, readableError, type LoadedAudio, type LoadOptions, type PlayerState } from "./player.ts";
import { combine, mountBadge, type Ui } from "./views.ts";
import { DICTOGLOSS_LISTENS, DICTOGLOSS_LISTEN_PLAY_BY_MS, DICTOGLOSS_NO_LISTEN_LEFT, DICTOGLOSS_TYPE_ID, type DictoglossPayload, type DictoglossSubmission } from "../repository/questions/dictogloss.ts";
import { RESULT_LINES, RESULT_TEXT, comesBackLater, mountResult, sameValue, watchResults, type ResultEvents } from "../repository/cards/result-view.ts";
import { RESULTS, type Result } from "../repository/results/results.ts";
import type { AnswerResult, WordOutcome } from "../repository/results/practice-results.ts";
import type { TextSpan } from "../repository/words/word-match.ts";
import { inLanguage, ownDirection } from "../repository/page/words-nodes.ts";
import { editorEntry, editorKeys } from "./editor-keys.ts";

import { browserEnvironment, type PlayerEnvironment } from "./audio-control.ts";
import { drawPlayButton, statusLine, waveformTransport } from "./audio-control-parts.ts";
import { INITIAL_CONTROL, playButtonView, preparingAudio } from "./audio-control-state.ts";
import { mountWaveform } from "./waveform-view.ts";

/** The card's text. */
export const DICTOGLOSS_CARD_TEXT = {
  intro: "You will hear a short passage twice, with no text. Then the audio locks and you write it down from memory.",
  notes: "Take notes in Your thinking below while you listen. Notes are never judged. Once your rebuild is written, Enter there sends it: use Shift+Enter for a new line.",
  player: "Listen",
  play: "Play",
  playAgain: "Play again",
  pause: "Pause",
  resume: "Resume",
  count: (n: number) => `Listen ${n} of 2`,
  loading: "Preparing audio…",
  ready: "Ready. The passage plays twice.",
  playing: (n: number) => `Playing listen ${n} of 2.`,
  paused: "Paused. Resume to finish this listen.",
  between: "Listen 1 done. One more listen, then the audio locks.",
  locked: "Audio locked. The passage will not play again.",
  noListenLeft: DICTOGLOSS_NO_LISTEN_LEFT,
  listenFailed: "The listen could not be started. Press Play to try again.",
  otherStarting: "A listen started elsewhere is still loading.",
  showFailed: "The text could not be shown. Press Show text to try again.",
  progress: "How far the passage has played",
  boxLabel: "Your rebuild",
  placeholder: "Write the whole passage from memory",
  boxClosed: "The box opens after the second listen.",
  showText: "Show text",
  showTextHint: "Ends this passage. Nothing is saved.",
  passageHeading: "The passage",
  shownHint: "Submit to go on. Nothing is saved.",
  dontKnow: DONT_KNOW_LABEL,
  retry: "Retry",
  continueAnotherWay: "Continue another way",
  unavailable: "Audio is unavailable. Submit to go on. Nothing is saved.",
  textShownBadge: "text shown",
  textShownNote: "The text was shown. Nothing was saved.",
  unavailableBadge: "audio unavailable",
  unavailableNote: "Audio was unavailable. Nothing was saved.",
  /** The submitted card's headings and the counts of each result that occurs, in the order they are listed. */
  rebuildHeading: "Your rebuild",
  wordsHeading: "The judged words",
  counts: (counts: Record<Result, number>) => RESULTS.filter(result => counts[result] > 0).map(result => {
    const n = counts[result];
    return result === "right" ? `${n} right` : result === "helped" ? `${n} right, with help` : result === "miss" ? `${n} ${n === 1 ? "miss" : "misses"}`
      : result === "saidAnotherWay" ? `${n} said another way` : `${n} didn't know`;
  }).join(" · "),
} as const;

type Load = (text: string, language: string, options?: LoadOptions) => Promise<LoadedAudio>;
/** What the card needs: the host's badge, the speech loader, the activation's playback slot (one clip at a time, and the
 * failures that offer Continue another way), the backend for the listens, and the media (a browser's by default). */
export type DictoglossDeps = {
  ui: Ui;
  load: Load;
  store: PlaybackStore;
  call(operation: string, input?: unknown): Promise<unknown>;
  media?: Pick<PlayerEnvironment, "audio" | "createURL" | "revokeURL"> & Partial<Pick<PlayerEnvironment, "decode" | "watch">>;
} & Partial<ResultEvents>;

/** The editor's draft: the rebuild box's text, the press of "I don't know" and of "Show text". */
export type DictoglossDraft = { rebuild: string; dontKnow?: true; textShown?: true };
/** Where the audio stands: the listens spent, whether the audio is locked (both spent and none playing), and whether
 * the learner chose Continue another way. */
export type DictoglossAudio = { listens: number; locked: boolean; unavailable: boolean };

/** No audio is audio_unavailable; "Show text" is the text shown with the listens used, at any time;
 * the rebuild and "I don't know" only once the audio is locked, each with the listens used. */
export function dictoglossState(draft: DictoglossDraft, audio: DictoglossAudio): PluginProblemSubmissionState {
  if (audio.unavailable) return { status: "ready", value: { status: "audio_unavailable" } };
  if (draft.textShown) return { status: "ready", value: { status: "text_shown", listens: audio.listens } };
  if (!audio.locked) return { status: "empty" };
  if (draft.dontKnow) return { status: "ready", value: { status: "answered", dontKnow: true, listens: audio.listens } };
  if (draft.rebuild === "") return { status: "empty" };
  return { status: /\S/.test(draft.rebuild) ? "ready" : "unready", value: { status: "answered", rebuild: draft.rebuild, listens: audio.listens } };
}

/** Adopt the host's value when it carries a rebuild, the press of "I don't know" or the text shown; its echo of audio
 * unavailable keeps the draft. */
export function readDictoglossDraft(submission: PluginProblemSubmissionState, current: DictoglossDraft): DictoglossDraft {
  if (submission.status === "empty" || !submission.value || typeof submission.value !== "object" || Array.isArray(submission.value)) return current;
  const value = submission.value as Record<string, JsonValue>;
  if (value.status === "text_shown") return { rebuild: current.rebuild, textShown: true };
  if (typeof value.rebuild === "string") return { rebuild: value.rebuild };
  if (value.dontKnow === true) return { rebuild: current.rebuild, dontKnow: true };
  return current;
}

const busy = (phase: PlayerState["phase"]) => phase === "loading" || phase === "playing" || phase === "paused";

export function mountDictoglossEditor(container: HTMLElement, props: PluginSelectedProblemEditorProps<DictoglossPayload>, deps: DictoglossDeps): PluginProblemEditorHandle {
  const document = container.ownerDocument;
  const { passage } = props.input.payload;
  const root = element(document, "div", "lh-listening-editor lh-dictogloss");
  container.append(root);
  const cleanups: (() => void)[] = [() => root.remove()];
  const release = combine(cleanups);
  let disposed = false;
  let active = props.active;
  let draft = readDictoglossDraft(props.submission, { rebuild: "" });
  /** The listens spent, as the backend counts them; null until it answers. */
  let listens: number | null = null;
  /** The backend said how many, so the passage may be prepared. */
  let counted = false;
  /** The backend refused a listen: both were spent elsewhere. */
  let refused = false;
  /** The last press the backend did not answer, said in the status line until the next press. */
  let failedPress: string | undefined;
  /** "Show text" waits for the backend to keep the press. */
  let showing = false;
  let state: PlayerState = { phase: "idle" };
  let reachedEnd = false;
  /** The audio prepared once the learner has the card open, while a listen is left and the text is not shown.
   * "none" until then (or when nothing is prepared); the first Play takes the prepared load; a failed one is the first
   * failure, and Retry loads again. */
  let prepared: { status: "none" | "loading" | "ready" | "failed"; message?: string } = { status: "none" };
  let preload: Promise<LoadedAudio> | undefined;
  const record = () => deps.store.get(props.problemId);
  /** A listen asked for that may still come back. */
  let pending = false;
  let asking: ReturnType<typeof setTimeout> | undefined;

  root.append(element(document, "p", "lh-dictogloss__intro", DICTOGLOSS_CARD_TEXT.intro), element(document, "p", "lh-listening-note lh-dictogloss__notes", DICTOGLOSS_CARD_TEXT.notes));

  // Same transport as the other speech cards, without seeking, speed or a new take: each listen is counted.
  const player = element(document, "div", "lh-player lh-dictogloss__player");
  player.setAttribute("role", "group");
  player.setAttribute("aria-label", DICTOGLOSS_CARD_TEXT.player);
  const { element: transport, play, wave, row, time } = waveformTransport(document);
  play.classList.add("lh-dictogloss__play");
  const count = element(document, "span", "lh-player__listen-count lh-dictogloss__count");
  wave.classList.add("lh-dictogloss__progress");
  wave.removeAttribute("aria-hidden");
  wave.setAttribute("role", "progressbar");
  wave.setAttribute("aria-label", DICTOGLOSS_CARD_TEXT.progress);
  const status = statusLine(document, { continueAnotherWay: () => {
    deps.store.update(props.problemId, current => ({ ...current, audioUnavailable: true }));
    apply();
    publish();
  } });
  status.element.querySelector('[role="status"]')?.classList.add("lh-dictogloss__status");
  row.append(count, status.element);
  player.append(transport);
  root.append(player);
  const env = { ...browserEnvironment(document.defaultView), ...deps.media };
  const waveform = mountWaveform(document, wave, time, {
    decode: env.decode, watch: env.watch, observeWidth: env.observeWidth, position: () => speech.position(), rate: () => 1,
    progress: fraction => wave.setAttribute("aria-valuenow", String(reachedEnd ? 100 : Math.round(fraction * 100))),
  });
  const button = (text: string, className: string) => { const b = element(document, "button", `lh-listening-button ${className}`, text); b.type = "button"; return b; };

  // The rebuild box, closed until the second listen ends.
  const box = document.createElement("textarea");
  box.className = "lh-listening-recall lh-dictogloss__box";
  box.id = idOf("lh-dictogloss-box", props.problemId);
  box.rows = 4;
  box.placeholder = DICTOGLOSS_CARD_TEXT.placeholder;
  // The rebuild is written in the language being learned.
  inLanguage(box, passage.language);
  const boxLabel = element(document, "label", "lh-dictogloss__label", DICTOGLOSS_CARD_TEXT.boxLabel);
  boxLabel.setAttribute("for", box.id);
  const closed = element(document, "p", "lh-listening-editor__hint lh-dictogloss__closed", DICTOGLOSS_CARD_TEXT.boxClosed);
  closed.id = idOf("lh-dictogloss-closed", props.problemId);
  box.value = draft.rebuild;
  box.addEventListener("input", () => { if (active && !draft.dontKnow && !draft.textShown) { draft = { rebuild: box.value }; publish(); } });
  const rebuild = element(document, "div", "lh-dictogloss__rebuild");
  rebuild.append(boxLabel, box, closed);
  root.append(rebuild);

  // "I don't know" beside Submit; "Show text" and its hint stay with the box.
  const dontKnow = mountTypedDontKnow(root, box, props.submitRowContainer, () => {
    if (!active || !locked() || draft.textShown || record().audioUnavailable) return;
    draft = draft.dontKnow ? { rebuild: draft.rebuild } : { rebuild: draft.rebuild, dontKnow: true };
    apply();
    publish();
  });
  cleanups.push(dontKnow.dispose);
  const show = button(DICTOGLOSS_CARD_TEXT.showText, "lh-dictogloss__show");
  const showHint = element(document, "span", "lh-listening-editor__hint lh-dictogloss__show-hint", DICTOGLOSS_CARD_TEXT.showTextHint);
  showHint.id = idOf("lh-dictogloss-show", props.problemId);
  show.setAttribute("aria-describedby", showHint.id);
  const actions = element(document, "div", "lh-dictogloss__actions");
  actions.append(show, showHint);
  root.append(actions);

  // The passage, only after "Show text"; the hint for audio that is unavailable.
  const shown = element(document, "section", "lh-dictogloss__shown");
  shown.hidden = true;
  const unavailableHint = element(document, "p", "lh-listening-editor__hint lh-dictogloss__unavailable", DICTOGLOSS_CARD_TEXT.unavailable);
  unavailableHint.setAttribute("role", "status");
  root.append(shown, unavailableHint);

  const publish = () => {
    if (disposed || props.signal.aborted) return;
    props.onChange(dictoglossState(draft, { listens: listens ?? 0, locked: locked(), unavailable: record().audioUnavailable }));
  };
  /** Both listens are used, none is playing and none may come back: the audio is locked and the box opens. */
  const locked = () => (listens ?? 0) >= DICTOGLOSS_LISTENS && !busy(state.phase) && !pending;
  const playable = () => listens !== null && listens < DICTOGLOSS_LISTENS && !refused && !draft.textShown && !busy(state.phase) && prepared.status !== "loading";
  /** The player failed, or the audio prepared at open failed and nothing has been played since. */
  const errored = () => state.phase === "error" || (state.phase === "idle" && prepared.status === "failed");

  /** The listens this card has asked for. */
  let presses = 0;
  const giveBack = (listen: unknown) => {
    listens = Math.max(0, (listens ?? 1) - 1);
    deps.store.giveBack(props.problemId, deps.call("dictogloss-unlisten", { problemId: props.problemId, listen }));
  };
  const speech = createSpeechPlayer({
    load: options => {
      const ready = preload;
      preload = undefined;
      return ready ?? deps.load(passage.text, passage.language, options);
    },
    audio: env.audio, createURL: env.createURL, revokeURL: env.revokeURL,
    loaded: clip => waveform.clipLoaded(clip.blob),
    slot: deps.store,
    changed: next => {
      if (next.phase === "error" && state.phase !== "error") deps.store.update(props.problemId, failed);
      state = next;
      waveform.follow(next.phase === "playing");
      apply();
      publish();
    },
    // A listen is spent in the backend before it plays, so nothing is heard that the backend did not count.
    permit: async () => {
      const refuse = () => { refused = true; listens = DICTOGLOSS_LISTENS; return false as const; };
      let press: number | undefined;
      try {
        // Asked any sooner, a quick Retry is told both listens are used.
        await deps.store.givenBack(props.problemId);
        press = ++presses;
        const asked = Date.now();
        const read = (await deps.call("dictogloss-listen", { chatId: props.chatId, problemId: props.problemId }) ?? {}) as { listens?: unknown; listen?: unknown; refused?: unknown; shown?: unknown; pending?: unknown };
        // The answer to an earlier press changes nothing here; a listen it brings is the player's to give back.
        const stale = press !== presses;
        if (stale && (read.shown === true || typeof read.refused === "string")) return false;
        if (read.shown === true) {
          // Shown since this card was mounted: it shows the passage here too.
          listens = typeof read.listens === "number" ? read.listens : listens;
          draft = { rebuild: draft.rebuild, textShown: true };
          return false;
        }
        if (read.refused === DICTOGLOSS_NO_LISTEN_LEFT) {
          if (read.pending !== true) return refuse();
          // Another card's listen may yet come back.
          take({ listens: DICTOGLOSS_LISTENS, pending: true });
          return false;
        }
        if (!stale) listens = typeof read.listens === "number" ? read.listens : (listens ?? 0) + 1;
        const { listen } = read;
        return {
          // Well before the backend releases it.
          startBy: asked + DICTOGLOSS_LISTEN_PLAY_BY_MS,
          // Until the backend hears this, the listen opens no rebuild.
          started: () => deps.call("dictogloss-started", { problemId: props.problemId, listen })
            .then(reply => (reply as { started?: unknown } | null)?.started !== false, () => false),
          unheard: () => giveBack(listen),
        };
      } catch (error) {
        if (press !== undefined && press !== presses) return false;
        if (error instanceof Error && error.message === DICTOGLOSS_NO_LISTEN_LEFT) return refuse();
        failedPress = DICTOGLOSS_CARD_TEXT.listenFailed;
        return false;
      }
    },
    started: () => {
      reachedEnd = false;
      if (record().audioUnavailable) deps.store.update(props.problemId, current => ({ ...current, audioUnavailable: false }));
    },
    ended: () => { reachedEnd = true; apply(); publish(); },
  });
  const preparing = preparingAudio(() => apply());
  cleanups.push(() => { preparing.dispose(); waveform.dispose(); speech.dispose(); });

  play.addEventListener("click", () => {
    if (state.phase === "playing") { speech.pause(); return; }
    if (state.phase === "paused") { void speech.resume(); return; }
    if (!playable() || record().audioUnavailable || showing) return;
    failedPress = undefined;
    if (prepared.status === "failed") prepared = { status: "none" };
    void speech.play(1);
  });
  show.addEventListener("click", () => {
    if (!active || draft.textShown || showing || listens === null || record().audioUnavailable) return;
    speech.stop();
    showing = true;
    failedPress = undefined;
    apply();
    // The passage shows once the backend has kept the press, so a reload that loses this draft cannot take a rebuild.
    deps.call("dictogloss-show", { problemId: props.problemId })
      .then(() => { draft = { rebuild: draft.rebuild, textShown: true }; }, () => { failedPress = DICTOGLOSS_CARD_TEXT.showFailed; })
      .then(() => { showing = false; if (!disposed) { apply(); publish(); } });
  });

  const startingElsewhere = () => pending && (listens ?? 0) >= DICTOGLOSS_LISTENS;
  const settledStatus = (): string | undefined => {
    // The card's authoritative state wins over any earlier request for audio.
    if (record().audioUnavailable) return "";
    if (draft.textShown) return DICTOGLOSS_CARD_TEXT.locked;
    if (state.phase === "playing") return DICTOGLOSS_CARD_TEXT.playing(Math.max(1, listens ?? 1));
    if (state.phase === "paused") return DICTOGLOSS_CARD_TEXT.paused;
    if (refused) return DICTOGLOSS_CARD_TEXT.noListenLeft;
    if (startingElsewhere()) return DICTOGLOSS_CARD_TEXT.otherStarting;
    if (locked()) return DICTOGLOSS_CARD_TEXT.locked;
    if (failedPress) return failedPress;
    if (state.phase === "error") return state.message ?? "";
    if (errored()) return prepared.message ?? "";
    return undefined;
  };

  const apply = () => {
    if (disposed) return;
    const unavailable = record().audioUnavailable;
    const open = locked() && !draft.textShown && !unavailable;
    const error = errored();
    const playerState = error ? { ...state, phase: "error" as const } : state;
    const view = playButtonView({ ...INITIAL_CONTROL, player: playerState });
    const label = view.label === "Play" && (listens ?? 0) >= 1 && (listens ?? 0) < DICTOGLOSS_LISTENS ? DICTOGLOSS_CARD_TEXT.playAgain : view.label;
    drawPlayButton(play, playerState.phase, view, label);
    play.disabled = !busy(state.phase) && (!playable() || unavailable);
    count.textContent = DICTOGLOSS_CARD_TEXT.count(Math.min(DICTOGLOSS_LISTENS, Math.max(1, listens ?? 1)));
    const settled = settledStatus();
    const loading = prepared.status === "loading" || state.phase === "loading";
    const showPreparing = preparing.update(settled === undefined && active && !showing && (listens ?? 0) < DICTOGLOSS_LISTENS
      && loading && prepared.status !== "ready");
    const text = settled ?? (loading ? (showPreparing ? DICTOGLOSS_CARD_TEXT.loading : "")
      : listens === null ? "" : listens === 1 ? DICTOGLOSS_CARD_TEXT.between : DICTOGLOSS_CARD_TEXT.ready);
    const showError = error && !unavailable && !draft.textShown && !locked() && !refused && !startingElsewhere();
    status.render({ text, error: showError, offerContinue: showError && record().failures >= 2, offerRegenerate: false });
    waveform.draw();
    if (!draft.dontKnow && !draft.textShown && box.value !== draft.rebuild) box.value = draft.rebuild;
    box.disabled = !active || !open || !!draft.dontKnow;
    closed.hidden = locked() || !!draft.textShown || unavailable;
    // The box points to the line about when it opens only while that line shows; a box that never opens asks for nothing.
    if (closed.hidden) box.removeAttribute("aria-describedby"); else box.setAttribute("aria-describedby", closed.id);
    box.placeholder = draft.textShown || unavailable ? "" : DICTOGLOSS_CARD_TEXT.placeholder;
    dontKnow.set(!!draft.dontKnow, !active || !open);
    show.disabled = !active || !!draft.textShown || listens === null || unavailable || prepared.status === "loading";
    // The greyed, locked look once both listens are spent.
    if (locked()) player.setAttribute("data-locked", "true"); else player.removeAttribute("data-locked");
    if (draft.textShown && shown.hidden) {
      shown.replaceChildren(element(document, "h3", "lh-dictogloss__heading", DICTOGLOSS_CARD_TEXT.passageHeading),
        inLanguage(element(document, "p", "lh-dictogloss__passage", passage.text), passage.language), element(document, "p", "lh-listening-editor__hint", DICTOGLOSS_CARD_TEXT.shownHint));
      shown.hidden = false;
    }
    unavailableHint.hidden = !unavailable;
  };
  cleanups.push(deps.store.subscribe(props.problemId, () => { apply(); publish(); }));
  apply();

  /** Takes over what the backend counts, all of it before anything is drawn. */
  function take(read: { listens?: unknown; pending?: unknown; shown?: unknown }) {
    if (disposed) return;
    listens = typeof read.listens === "number" ? read.listens : (listens ?? 0);
    pending = read.pending === true;
    if (listens < DICTOGLOSS_LISTENS) refused = false;
    if (read.shown === true && !draft.textShown) { speech.stop(); draft = { rebuild: draft.rebuild, textShown: true }; }
    // A listen that never starts is released with no word of it, so ask again while one is starting.
    clearTimeout(asking);
    if (pending) askLater();
    prepare();
    apply();
    publish();
  }
  function askLater() {
    asking = setTimeout(readListens, 5000);
    (asking as { unref?: () => void }).unref?.();
  }
  let reads = 0;
  /** Reads the listens used on this passage from the backend: a reload gives none extra, and the press of "Show text"
   * keeps the passage shown. Only the newest read counts. */
  function readListens() {
    const read = ++reads;
    deps.store.givenBack(props.problemId).then(() => deps.call("dictogloss-listens", { problemId: props.problemId })).then(result => {
      if (disposed || read !== reads) return;
      counted = true;
      take((result ?? {}) as { listens?: unknown; pending?: unknown; shown?: unknown });
    }, () => {
      if (disposed || read !== reads) return;
      // Unread at mount: Play is offered, and the backend refuses a listen that is not there.
      listens ??= 0;
      if (pending) askLater();
      apply();
      publish();
    });
  }
  // Every change to a passage's listens is announced, so this card follows what other cards on it do.
  const offListens = deps.onNotification?.(event => {
    if (event.topic === "dictogloss-listens" && (event.data as { problemId?: unknown } | undefined)?.problemId === props.problemId) readListens();
  });
  const offResync = deps.onResync?.(readListens);
  cleanups.push(() => { offListens?.(); offResync?.(); clearTimeout(asking); });
  readListens();

  /** Load the audio now, while the card is open, the backend said a listen is left, the text is not shown and the audio is not given up.
   * A card that is collapsed, or before its reveal, is not open: nothing is sent to Text-to-speech from there. */
  function prepare() {
    if (!active || !counted || prepared.status !== "none" || state.phase !== "idle" || (listens ?? 0) >= DICTOGLOSS_LISTENS || refused || draft.textShown || record().audioUnavailable) return;
    prepared = { status: "loading" };
    const loading = deps.load(passage.text, passage.language);
    preload = loading;
    loading.then(clip => {
      prepared = { status: "ready" };
      if (!disposed) waveform.clipLoaded(clip.blob);
    }, error => {
      if (preload === loading) preload = undefined;
      prepared = { status: "failed", message: readableError(error) };
      if (!disposed) deps.store.update(props.problemId, failed);
    }).then(() => { if (!disposed) { apply(); publish(); } });
  }

  // Space on the card's buttons is theirs. Enter is the host's to route, so a clicked button isn't pressed by it.
  root.addEventListener("keydown", event => { if (event.target !== box && event.key === " ") event.stopPropagation(); });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    props.signal.removeEventListener("abort", dispose);
    release();
  };
  if (props.signal.aborted) dispose();
  else { props.signal.addEventListener("abort", dispose, { once: true }); publish(); }

  return {
    update(next) {
      if (disposed) return;
      active = next.active;
      draft = readDictoglossDraft(next.submission, draft);
      prepare();
      apply();
    },
    focus() {
      if (disposed || !active) return;
      editorEntry(root, draft.dontKnow ? dontKnow.button : box, [], dontKnow.button)?.focus();
    },
    handleKeyDown: editorKeys(root, () => draft.dontKnow ? dontKnow.button : box, [], dontKnow.button),
    dispose,
  };
}

/** A text with each span marked by its result (or neutral while there is none). Where spans overlap, a right word's
 * span wins, so a word the learner got right never shows another word's miss; otherwise the earlier span wins and the
 * rest are left out. */
function markText(node: HTMLElement, text: string, marks: { span: TextSpan; result: WordOutcome }[]): void {
  const document = node.ownerDocument;
  const valid = marks.filter(m => Number.isInteger(m.span.start) && Number.isInteger(m.span.end) && m.span.start >= 0 && m.span.end <= text.length && m.span.start < m.span.end);
  const byPlace = (a: { span: TextSpan }, b: { span: TextSpan }) => a.span.start - b.span.start || b.span.end - a.span.end;
  const rank = (m: { result: WordOutcome }) => (m.result === "right" ? 0 : 1);
  const kept: typeof valid = [];
  for (const m of [...valid].sort((a, b) => rank(a) - rank(b) || byPlace(a, b))) {
    if (!kept.some(k => m.span.start < k.span.end && k.span.start < m.span.end)) kept.push(m);
  }
  const parts: (HTMLElement | string)[] = [];
  let at = 0;
  for (const { span, result } of kept.sort(byPlace)) {
    if (span.start > at) parts.push(text.slice(at, span.start));
    const mark = element(document, "span", "lh-dictogloss__mark", text.slice(span.start, span.end));
    mark.setAttribute("data-result", result);
    parts.push(mark);
    at = span.end;
  }
  if (at < text.length) parts.push(text.slice(at));
  node.replaceChildren(...parts);
}

/** Mount the rebuild, feedback and passage once. Updating the check only changes the marks and the result below the
 * rebuild, not the rebuild's position. */
function mountResultParts(body: HTMLElement, card: { submission: Extract<DictoglossSubmission, { status: "answered" }>; passage: string; learned<T extends HTMLElement>(node: T): T }) {
  const document = body.ownerDocument;
  const { submission, passage, learned } = card;
  const dontKnow = "dontKnow" in submission;
  const side = (kind: string, heading: string, text: HTMLElement) => {
    const node = element(document, "section", `lh-dictogloss__side lh-dictogloss__side--${kind}`);
    node.append(element(document, "h3", "lh-dictogloss__heading", heading), text);
    return node;
  };
  const rebuildText = "rebuild" in submission ? learned(element(document, "p", "lh-dictogloss__text", submission.rebuild))
    : element(document, "p", "lh-dictogloss__text lh-typed-dont-know", DONT_KNOW_LABEL);
  const feedback = element(document, "div", "lh-dictogloss__feedback");
  const passageText = learned(element(document, "p", "lh-dictogloss__text", passage));
  body.append(side("rebuild", DICTOGLOSS_CARD_TEXT.rebuildHeading, rebuildText), feedback, side("passage", DICTOGLOSS_CARD_TEXT.passageHeading, passageText));
  const list = element(document, "section", "lh-dictogloss__words");
  const rows = element(document, "ul", "lh-dictogloss__rows");
  list.append(element(document, "h3", "lh-dictogloss__heading", DICTOGLOSS_CARD_TEXT.wordsHeading), rows);
  let rebuildMarked = false;
  return (answer: AnswerResult | null) => {
    const checked = answer?.state === "checked";
    const waiting: WordOutcome = dontKnow ? "didntKnow" : answer?.state === "not_checked" ? "not_checked" : "checking";
    const words = answer?.words ?? [];
    const marks = (spans: AnswerResult["passageSpans"], neutral: WordOutcome | undefined) => (spans ?? []).flatMap((parts, i) => {
      const word = words[i];
      return word && parts ? parts.map(span => ({ span, result: neutral ?? word.result })) : [];
    });
    markText(passageText, passage, marks(answer?.passageSpans, checked ? undefined : waiting));
    if ("rebuild" in submission && (checked || rebuildMarked)) {
      const rebuildMarks = checked ? marks(answer?.rebuildSpans, undefined) : [];
      rebuildMarked = rebuildMarks.length > 0;
      markText(rebuildText, submission.rebuild, rebuildMarks);
    }
    if (!checked) {
      const line = element(document, "p", "lh-dictogloss__state");
      mountResult(line, waiting);
      feedback.replaceChildren(line);
      list.remove();
      return;
    }
    const counts = Object.fromEntries(RESULTS.map(result => [result, 0])) as Record<Result, number>;
    for (const w of words) if ((RESULTS as readonly string[]).includes(w.result)) counts[w.result as Result]++;
    const legend = element(document, "div", "lh-dictogloss__legend");
    for (const result of RESULTS) {
      const key = element(document, "span", "lh-dictogloss__key");
      const swatch = element(document, "span", "lh-dictogloss__swatch");
      swatch.setAttribute("data-result", result);
      swatch.setAttribute("aria-hidden", "true");
      key.append(swatch, RESULT_TEXT[result]);
      legend.append(key);
    }
    feedback.replaceChildren(element(document, "p", "lh-dictogloss__counts", DICTOGLOSS_CARD_TEXT.counts(counts)), legend);
    if (!words.length) { list.remove(); return; }
    rows.replaceChildren(...words.map(w => {
      const row = element(document, "li", "lh-dictogloss__word");
      row.append(learned(element(document, "span", "lh-dictogloss__wordline", RESULT_LINES.wordLine(w.form, w.pronunciation, w.meaning))));
      mountResult(row, w.result);
      if (w.owes) comesBackLater(row, w.form);
      return row;
    }));
    if (!list.parentNode) body.append(list);
  };
}

/** The rebuild (or "I don't know") first, then "Checking…" and the passage until the
 * background check has saved the result; then the counts, the legend, the judged words coloured in both, and a row per
 * judged word with its pronunciation, meaning, result and "comes back later". "Not checked." with no colours for a
 * skipped batch. "I don't know" is Didn't know at once. The text shown and audio
 * unavailable stay a badge and a note. The card looks once when it mounts and again by watchResults, and
 * ignores a reply older than its latest look. */
export function mountDictoglossSubmitted(container: HTMLElement, props: Parameters<NonNullable<PluginSelectedProblemRenderer<DictoglossPayload, DictoglossSubmission>["mountSubmitted"]>>[1], deps: DictoglossDeps): () => void {
  if (props.signal.aborted) return () => {};
  const document = container.ownerDocument;
  const { submission, signal } = props;
  const cleanups: (() => void)[] = [];
  const dispose = combine(cleanups);
  try {
    const body = element(document, "div", "lh-listening-answered");
    container.append(body);
    cleanups.push(() => body.remove());
    if (submission.status === "audio_unavailable") {
      cleanups.push(mountBadge(props.headerContainer ?? container, deps.ui, DICTOGLOSS_CARD_TEXT.unavailableBadge, undefined, signal));
      body.append(element(document, "p", "lh-listening-note", DICTOGLOSS_CARD_TEXT.unavailableNote));
      return dispose;
    }
    if (submission.status === "text_shown") {
      cleanups.push(mountBadge(props.headerContainer ?? container, deps.ui, DICTOGLOSS_CARD_TEXT.textShownBadge, undefined, signal));
      body.append(element(document, "p", "lh-listening-note", DICTOGLOSS_CARD_TEXT.textShownNote));
      return dispose;
    }
    body.classList.add("lh-dictogloss-result");
    const passage = typeof props.input.payload?.passage?.text === "string" ? props.input.payload.passage.text : "";
    const language = typeof props.input.payload?.passage?.language === "string" ? props.input.payload.passage.language : "";
    /** Text in the language being learned, with its language when the passage names one. */
    const learned = <T extends HTMLElement>(node: T): T => (language ? inLanguage(node, language) : ownDirection(node));
    let gone = false;
    cleanups.push(() => { gone = true; });

    const render = mountResultParts(body, { submission, passage, learned });
    render(null);

    // A reply older than one already shown is ignored; a look that fails changes nothing.
    let latest = 0, shown = 0;
    let stop: () => void = () => {};
    const look = () => {
      const call = ++latest;
      deps.call("practice-results", { chatId: props.chatId, problemId: props.problemId }).then(reply => {
        if (gone || call < shown) return;
        const answers = (reply as { answers?: unknown } | null)?.answers;
        const answer = Array.isArray(answers) ? (answers as AnswerResult[]).find(a => a && sameValue(a.submission, submission)) : undefined;
        if (!answer || !Array.isArray(answer.words)) return;
        shown = call;
        render(answer);
        // A checked answer does not change again.
        if (answer.state === "checked") stop();
      }, () => {});
    };
    stop = watchResults({ chatId: props.chatId, signal, onNotification: deps.onNotification, onAppEvent: deps.onAppEvent, onResync: deps.onResync }, look);
    cleanups.push(() => stop());
    look();
  } catch (error) { dispose(); throw error; }
  return dispose;
}

export function dictoglossRenderer(deps: DictoglossDeps): PluginSelectedProblemRenderer<DictoglossPayload, DictoglossSubmission> {
  return {
    id: DICTOGLOSS_TYPE_ID,
    supportedContractVersions: [1],
    availability: "selected",
    mountSubmissionEditor: (container, props) => mountDictoglossEditor(container, props, deps),
    mountSubmitted: (container, props) => mountDictoglossSubmitted(container, props, deps),
  };
}
