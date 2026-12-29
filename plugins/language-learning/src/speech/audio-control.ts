/** The player of the listening, dialogue and drill cards and of the lesson summary: `mountAudioControl` wires its
 * parts. The control's pure state is in `audio-control-state.ts`, its DOM parts in `audio-control-parts.ts` and the
 * waveform in `waveform-view.ts`; the speech player (`player.ts`) plays. */
import { decodeInBrowser, type PcmAudio } from "./dialogue-audio.ts";
import { createSpeechPlayer, type LineRange, type LoadedAudio, type LoadOptions, type PlaybackSlot, type PlayerMedia } from "./player.ts";
import type { PlaybackRate } from "./engine/limits.ts";
import type { SpeedMemory } from "./playback-state.ts";
import type { AudioWork } from "./audio-work.ts";
import { changesSpeedNow, INITIAL_CONTROL, isNewFailure, LOCKED_TEXT, playerChanged, playerStatus, playPressed, preparingAudio, rateChosen, regenerateStarted, shownRate, takeAfter, type ControlMode, type ControlSubject } from "./audio-control-state.ts";
import { compactButtons, fullPlayer, lineRows, statusLine } from "./audio-control-parts.ts";
import { mountWaveform } from "./waveform-view.ts";

/** Single-line replay for dialogues. Buttons name the line and speaker, never its words. */
export interface LineControls {
  /** "Line 1 · Waiter", one per line. */
  labels: string[];
  /** Each line's speaker name, the end of its label, drawn in a span of its own with `lang`
   * when the name is written in the language's script. The label reads the same. */
  speakers?: readonly { name: string; lang?: string }[];
  /** Whether line buttons are offered right now (after one full playback while pending). */
  available(): boolean;
  /** Where the line sits in `clip`, the audio being played. */
  range(line: number, clip: LoadedAudio): LineRange | undefined;
  onLineStarted?(line: number, rate: PlaybackRate): void;
  /** Pending dialogues mark who is speaking: each line's speaker (its place in speakers) for
   * the row's colour, and every change of the line being heard or of Pause. The playing row
   * gets data-speaking; whether it shows is up to the page's CSS ("Show who's speaking"). */
  speaking?: {
    speakers: readonly (number | undefined)[];
    changed(line: number | undefined, paused: boolean): void;
  };
}

export interface AudioControlOptions {
  load(options?: LoadOptions, knownSaved?: boolean): Promise<LoadedAudio>;
  signal: AbortSignal;
  slot: PlaybackSlot;
  subject?: ControlSubject;
  lines?: LineControls;
  mode: ControlMode;
  /** The name of already visible audio, for the Play/Pause/Resume labels (the word page). */
  audioName?: string;
  completed?(): boolean;
  /** Where the speed switch is kept; without it the card starts at 1× each time. */
  speed?: SpeedMemory;
  /** The learner chose Continue another way. */
  unavailable?(): boolean;
  /** The status while Submit waits for one full playback; the default is about a single clip. */
  lockedText?: string;
  /** Ask for the clip before Play, quietly: at once (true), or when the given function calls back (an open card, once
   * the learner has it open). */
  preload?: boolean | ((run: () => void) => void);
  /** Near the screen, look only for an already saved clip. A miss is quiet and never generates audio. */
  loadCached?(): Promise<LoadedAudio | undefined>;
  /** In place of the large Play, the waveform, the time and the speed switch: the small Play and Slower buttons of a
   * dialogue's line rows, which play the whole clip (the lesson summary's rows). */
  compact?: boolean;
  /** The page's audio, object URLs, decoder and frame timer; the browser's by default. */
  environment?: PlayerEnvironment;
  /** A whole playback ran at this speed: at its start, a resume, or a switch while it played. */
  onStarted?(rate: PlaybackRate): void;
  onEnded?(rate: PlaybackRate): void;
  onFailed?(): void;
  /** A new take is ready; pending questions reset the full-playback gate. */
  onRegenerated?(): void;
  /** Outstanding requests for this audio, shared with the other mounts of this player. */
  work?: AudioWork;
  /** Shown after two failed plays, while playing still fails. */
  continueAnotherWay?: { available(): boolean; run(): void };
}

/** What the player needs from the page; tests give fakes. */
export interface PlayerEnvironment {
  audio(): PlayerMedia;
  createURL(blob: Blob): string;
  revokeURL(url: string): void;
  /** Decodes a clip for its waveform; undefined (or a throw) where the browser can't. */
  decode(blob: Blob): Promise<PcmAudio | undefined>;
  /** Calls `tick` often while audio plays, for the waveform's fill; returns a cancel function. */
  watch(tick: () => void): () => void;
  /** Reports when the player nears the visible area. Omit if visibility can't be observed. */
  observeNear?(element: HTMLElement, near: () => void): () => void;
  /** Reports the waveform's width as its container changes. */
  observeWidth?(element: HTMLElement, resized: (width: number) => void): () => void;
}

export function browserEnvironment(view: (Window & typeof globalThis) | null): PlayerEnvironment {
  const Observer = view?.IntersectionObserver;
  const Resize = view?.ResizeObserver;
  return {
    ...(Resize ? { observeWidth(element: HTMLElement, resized: (width: number) => void) {
      const observer = new Resize(entries => { for (const entry of entries) resized(entry.contentRect.width); });
      observer.observe(element);
      return () => observer.disconnect();
    } } : {}),
    audio: () => new Audio(),
    createURL: blob => URL.createObjectURL(blob),
    revokeURL: url => URL.revokeObjectURL(url),
    decode: decodeInBrowser,
    ...(Observer && view ? { observeNear(element: HTMLElement, near: () => void) {
      // Match the native answered card's margin and nearest scrolling ancestor.
      let root = element.parentElement;
      while (root && !/(auto|scroll)/.test(view.getComputedStyle(root).overflowY)) root = root.parentElement;
      const observer = new Observer(entries => {
        if (entries.some(entry => entry.isIntersecting)) near();
      }, { root, rootMargin: "100% 0px" });
      observer.observe(element);
      return () => observer.disconnect();
    } } : {}),
    watch: tick => {
      if (view?.requestAnimationFrame) {
        let frame = 0;
        const loop = () => { tick(); frame = view.requestAnimationFrame(loop); };
        frame = view.requestAnimationFrame(loop);
        return () => view.cancelAnimationFrame(frame);
      }
      const timer = setInterval(tick, 50);
      (timer as { unref?: () => void }).unref?.();
      return () => clearInterval(timer);
    },
  };
}

/** Intentionally never renders the spoken text: it is a post-answer transcript. */
export function mountAudioControl(container: HTMLElement, options: AudioControlOptions): () => void {
  const document = container.ownerDocument;
  const view = document.defaultView;
  const env = options.environment ?? browserEnvironment(view);
  let control = rateChosen(INITIAL_CONTROL, options.speed?.current() ?? INITIAL_CONTROL.chosen);
  let disposed = false;
  let previewDone = false;
  let savedPreviewFound = false;
  const preparing = preparingAudio(() => render());
  let unobserve: (() => void) | undefined;
  const skipPreview = () => {
    previewDone = true;
    unobserve?.();
    unobserve = undefined;
  };
  const startPlayback = (rate: PlaybackRate, line?: number) => {
    const request = options.work?.current();
    if (request?.regenerate) return;
    skipPreview();
    void player.play(rate, line, request?.result);
  };
  /** The dialogue line being heard, as the speech player last said. */
  let speakingLine: number | undefined;

  const pressPlay = () => {
    const press = playPressed(control);
    if (press === "pause") player.pause();
    else if (press === "resume") void player.resume();
    else if (press === "play") startPlayback(control.chosen);
  };
  const applyRate = (rate: PlaybackRate) => {
    control = rateChosen(control, rate);
    if (changesSpeedNow(control.player)) player.setRate(rate);
    render();
  };
  /** A press of a speed button: kept even when that speed already shows. */
  const choose = (rate: PlaybackRate) => {
    applyRate(rate);
    options.speed?.choose(rate);
  };
  // A new take of the same text. It never plays on its own: the learner presses Play.
  const makeTake = (join?: Promise<LoadedAudio>) => {
    const started = disposed || options.unavailable?.() ? undefined
      : join ? { ...control, take: { phase: "loading" as const } }
      : regenerateStarted(control);
    if (!started) return;
    skipPreview();
    control = started;
    render();
    void player.regenerate(join).then(result => {
      if (disposed) return;
      const take = takeAfter(result, options.onRegenerated);
      control = { ...control, take };
      render();
    });
  };

  const root = document.createElement("div");
  root.className = `lh-player${options.compact ? " lh-player--compact" : options.mode === "pending" ? "" : " lh-player--small"}`;
  root.dataset.testid = "listening-audio";
  const status = statusLine(document, {
    continueAnotherWay: () => { options.continueAnotherWay?.run(); render(); },
    regenerate: () => { if (!options.work?.current()) makeTake(); },
  }, !!options.compact);
  const full = options.compact ? undefined : fullPlayer(document, status.element, { play: pressPlay, choose }, options.audioName);
  const compact = options.compact ? compactButtons(document, startPlayback) : undefined;
  if (full) root.append(full.element);
  else root.append(compact!.element, status.element);
  const hint = options.mode === "pending" ? document.createElement("p") : undefined;
  if (hint) { hint.className = "lh-player__hint"; hint.setAttribute("role", "status"); root.append(hint); }
  const rows = options.lines ? lineRows(document, options.lines, startPlayback) : undefined;
  if (rows) root.append(rows.element);
  container.append(root);
  // The compact buttons draw no waveform, so nothing is decoded.
  const wave = full && mountWaveform(document, full.wave, full.time, {
    decode: blob => env.decode(blob),
    watch: tick => env.watch(tick),
    observeWidth: env.observeWidth,
    position: () => player.position(),
    rate: () => shownRate(control),
    seek: {
      available: () => control.take.phase !== "loading" && player.canSeek(),
      to: (seconds, duration) => player.seek(seconds, duration),
    },
  });
  const markSpeaking = () => rows?.markSpeaking(speakingLine, control.player.phase === "paused");

  const render = () => {
    if (disposed) return;
    const request = options.work?.current();
    const loading = request && !request.regenerate && (control.player.phase === "idle" || control.player.phase === "ready")
      ? { phase: "loading", preload: true } as const
      : control.player;
    const display = playerStatus({
      take: control.take, mode: options.mode, subject: options.subject, state: loading,
      completed: options.completed?.() ?? false,
      unavailable: options.unavailable?.() ?? false,
      continueAvailable: options.continueAnotherWay?.available() ?? false,
      preparing: preparing.update(loading.phase === "loading" && !savedPreviewFound && !player.position() && control.take.phase !== "loading"),
      compact: options.compact, loadedOnce: control.loadedOnce, lockedText: options.lockedText,
    });
    full?.render(control);
    status.render(request ? { ...display, blockRegenerate: true } : display);
    if (hint) {
      hint.toggleAttribute("data-reserved", !display.hint);
      const text = display.hint || options.lockedText || LOCKED_TEXT;
      if (hint.textContent !== text) hint.textContent = text;
    }
    rows?.render(control, options.lines!.available());
    compact?.render(control);
    wave?.draw();
    wave?.follow(control.player.phase === "playing");
  };
  const player = createSpeechPlayer({
    load: request => options.load(request, savedPreviewFound),
    lineRange: (line, clip) => options.lines?.range(line, clip),
    lineStarted: (line, rate) => options.lines?.onLineStarted?.(line, rate),
    ...(options.lines?.speaking ? {
      lineCount: options.lines.labels.length,
      speakingChanged: (line: number | undefined) => { speakingLine = line; markSpeaking(); },
    } : {}),
    audio: () => env.audio(),
    createURL: blob => env.createURL(blob),
    revokeURL: url => env.revokeURL(url),
    slot: options.slot,
    loaded: clip => wave?.clipLoaded(clip.blob),
    ...(full ? { seekUnrestricted: () => options.mode === "replay" || options.completed?.() === true } : {}),
    changed: next => {
      if (isNewFailure(control.player, next)) options.onFailed?.();
      control = playerChanged(control, next);
      render();
      markSpeaking();
    },
    rateUsed: rate => options.onStarted?.(rate),
    ended: rate => { options.onEnded?.(rate); render(); },
  });
  // The saved speed arrives after the card is shown.
  const unsubscribeSpeed = options.speed?.subscribe(() => {
    const rate = options.speed!.current();
    if (rate !== control.chosen) applyRate(rate);
  });
  let unsubscribeWork: (() => void) | undefined;
  // Space presses these buttons, so it stays with them. Enter follows the host: it presses a button the keyboard
  // focused, and after a click it does what the page's Enter does.
  root.addEventListener("keydown", event => { if (event.key === " ") event.stopPropagation(); });
  const onPageHide = () => { player.stop(); };
  view?.addEventListener("pagehide", onPageHide);
  render();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    options.signal.removeEventListener("abort", dispose);
    skipPreview();
    preparing.dispose();
    view?.removeEventListener("pagehide", onPageHide);
    unsubscribeSpeed?.();
    unsubscribeWork?.();
    wave?.dispose();
    player.dispose();
    root.remove();
  };
  if (options.signal.aborted) dispose();
  else {
    options.signal.addEventListener("abort", dispose, { once: true });
    unsubscribeWork = options.work?.subscribe(request => {
      skipPreview();
      if (request.regenerate) {
        if (control.take.phase !== "loading") makeTake(request.result);
      } else {
        // Observe the existing result without making another request. A press can play it when it arrives.
        savedPreviewFound ||= request.knownSaved;
        void player.preload(request.result);
        render();
        void request.result.then(render, render);
      }
    });
    const loadCached = options.loadCached;
    if (options.work?.current()) return dispose;
    if (loadCached && wave) {
      const near = () => {
        if (previewDone || disposed || options.signal.aborted) return;
        skipPreview();
        void player.preview(loadCached, blob => {
          savedPreviewFound = true;
          wave.clipLoaded(blob);
        });
      };
      const stop = env.observeNear?.(root, near);
      if (!stop) near();
      else if (previewDone) stop(); // A reporting seam may call back before returning.
      else unobserve = stop;
    } else {
      // An open card asks for its clip before Play, so Play starts without a wait. A failure here is quiet.
      const preload = () => { if (!disposed && !options.signal.aborted && !options.work?.current()) void player.preload(); };
      if (typeof options.preload === "function") options.preload(preload);
      else if (options.preload) preload();
    }
  }
  return dispose;
}
