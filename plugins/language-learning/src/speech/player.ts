import type { PlaybackRate } from "./engine/limits.ts";

export type PlayerPhase = "idle" | "loading" | "playing" | "paused" | "ready" | "error";
/** `line` is set while a single dialogue line plays (1-based). `preload` marks a load nobody is waiting for yet. */
export type PlayerState = { phase: PlayerPhase; rate?: PlaybackRate; line?: number; message?: string; preload?: true };
export type PlayerMedia = Pick<HTMLAudioElement, "play" | "pause" | "currentTime" | "onended" | "onerror" | "src" | "load" | "playbackRate" | "preservesPitch">;
export interface LineRange { start: number; end: number }
export interface LoadedAudio {
  blob: Blob;
  warning?: string;
  /** Dialogue clips: where each line starts and ends (null: no usable timing). */
  segments?: readonly (LineRange | null)[];
}
export interface LoadOptions {
  /** Ask for a new take instead of the saved clip (Regenerate audio). */
  regenerate?: boolean;
}
/** How a regenerate ended. Superseded: disposal came first, or a new take was already being made, and nothing changed. */
export type RegenerateOutcome = { outcome: "ready" } | { outcome: "failed"; message: string } | { outcome: "superseded" };

/** A load error the learner can read; anything else gets the generic message. */
export function readableError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Text-to-speech is unavailable. Try again.";
}

/**
 * The 1-based line playing at `time`: the line whose range holds it (start inclusive, end
 * exclusive). In the gap between two timed lines the preceding line holds, even if a seek
 * jumped there. An untimed line clears that mark because we cannot place its words. Before
 * the first line there is none. Ranges are in order.
 */
export function lineAt(time: number, ranges: readonly (LineRange | null | undefined)[]): number | undefined {
  let previous: number | undefined;
  for (const [index, range] of ranges.entries()) {
    if (!range) { previous = undefined; continue; }
    if (time < range.start) return previous;
    if (time < range.end) return index + 1;
    previous = index + 1;
  }
  return previous;
}

/** One activation plays one clip at a time: starting playback stops whichever player claimed the slot before. */
export interface PlaybackSlot {
  claimPlayback(stop: () => boolean): void;
  releasePlayback(stop: () => boolean): void;
}

/** One playback that `permit` allowed. */
export type PlaybackAttempt = {
  /** It has to start by this time (`Date.now()`), else it is given up. */
  startBy: number;
  /** It started. False: that came too late to count, so it stops. */
  started(): Promise<boolean>;
  /** It was never heard: it did not start, or it failed. */
  unheard(): void;
};

/** The preview need only remember a digest, not a second copy of the playable audio. An unsupported or failed
 * digest never prevents playback; it just means a preview seek can't be carried over. */
async function fingerprint(blob: Blob): Promise<string | undefined> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return undefined;
    const digest = new Uint8Array(await subtle.digest("SHA-256", await blob.arrayBuffer()));
    return `${blob.type}:${Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("")}`;
  } catch { return undefined; }
}

/**
 * Plays one spoken text. Play starts from the beginning unless an explicit seek picked its
 * starting point. Pause keeps the position and attempt, so a resumed playback can end naturally.
 * A token fences stale network responses, play() promises and end/error events.
 *
 * A dialogue player can also play one line: it seeks to the line's start and stops at its
 * end. A line playback never counts as a full playback, even for the last line.
 */
export function createSpeechPlayer(deps: {
  load(options?: LoadOptions): Promise<LoadedAudio>;
  audio(): PlayerMedia;
  createURL(blob: Blob): string;
  revokeURL(url: string): void;
  changed(state: PlayerState): void;
  /** Shared by every player of one activation. */
  slot: PlaybackSlot;
  /** Asked before a playback starts from the beginning; false plays nothing and leaves the clip ready. */
  permit?(): Promise<PlaybackAttempt | false>;
  /** Playback actually started at this rate (not merely requested). */
  started?(rate: PlaybackRate): void;
  /** A whole playback actually ran at this rate: at its start, at a resume, or when the speed changed while it played. */
  rateUsed?(rate: PlaybackRate): void;
  /** A clip was loaded (by Play, a preload or a ready new take), for drawing its waveform. */
  loaded?(clip: LoadedAudio): void;
  /** Enables waveform seeks. False allows only already heard positions; omit to disable all seeks. */
  seekUnrestricted?(): boolean;
  /** A full playback reached its natural end. */
  ended?(rate: PlaybackRate): void;
  /** Where a line sits in `clip`, the audio being played (timings may come with it). */
  lineRange?(line: number, clip: LoadedAudio): LineRange | undefined;
  /** A line playback actually started at this rate. */
  lineStarted?(line: number, rate: PlaybackRate): void;
  /** How many lines the dialogue has, for whole-playback speaker changes. */
  lineCount?: number;
  /** The line being heard changed (undefined: none). Pause keeps it; stop, end and errors clear it. */
  speakingChanged?(line: number | undefined): void;
  /** Checks the position while a line plays (or a whole dialogue, for speakingChanged); returns a cancel function. */
  watch?(tick: () => void): () => void;
  /** Shown when play() is refused; the default asks the learner to press Play again. */
  startFailedMessage?: string;
  /** Shown when a line has no timing to play it alone; the default is about a dialogue. */
  lineUnavailableMessage?: string;
  /** Shown when the audio could not be loaded, in place of the load's own error. */
  loadFailedMessage?: string;
}) {
  const watch = deps.watch ?? (tick => { const timer = setInterval(tick, 40); return () => clearInterval(timer); });
  /** The line being played, for the current token only. */
  let line: { line: number; range: LineRange } | undefined;
  let requestedLine: number | undefined;
  let unwatch: (() => void) | undefined;
  let speaking: number | undefined;
  const speak = (next: number | undefined) => { if (next === speaking) return; speaking = next; deps.speakingChanged?.(next); };
  const stopWatching = () => { unwatch?.(); unwatch = undefined; };
  let token = 0, disposed = false;
  let requestedRate: PlaybackRate = 1;
  /** The load in flight should play when it arrives: a Play started it, or was pressed during a preload. */
  let autoplay = false;
  let media: PlayerMedia | undefined, url: string | undefined;
  /** The contiguous prefix heard in the current whole-clip play; every new play starts it again, a resumed one keeps
   * it. A seek never extends it, nor does playing a single line. */
  let heardThrough = 0;
  /** A waveform click before an unrestricted play sets the starting position of the next whole play. */
  let seekOnPlay: number | undefined;
  /** The display-only preview's identity. It never becomes the playable clip. */
  let previewDigest: Promise<string | undefined> | undefined;
  /** The audio behind media: line ranges come from it, never from a discarded load. */
  let clip: LoadedAudio | undefined;
  /** A new take that hasn't started playing yet. It survives a failed start, so Retry plays it. */
  let fresh: LoadedAudio | undefined;
  /** A new take is being made; Stop and other players don't end it, disposal does. */
  let regenerating = false;
  /** The attempt `permit` allowed, until its playback ends. */
  let attempt: { allowed: PlaybackAttempt; heard: boolean } | undefined;
  const unheard = () => { const given = attempt; attempt = undefined; given?.allowed.unheard(); };
  let state: PlayerState = { phase: "idle" };
  const update = (next: PlayerState) => { state = next; if (!disposed) deps.changed(next); };
  const speakingRanges = (audio: LoadedAudio) => Array.from({ length: deps.lineCount ?? 0 }, (_, index) => deps.lineRange?.(index + 1, audio));
  function observePlayback() {
    if (state.phase === "playing" && !line && media) heardThrough = Math.max(heardThrough, media.currentTime);
  }
  function release() {
    heardThrough = 0;
    seekOnPlay = undefined;
    previewDigest = undefined;
    if (media) { media.pause(); media.onended = null; media.onerror = null; media.src = ""; media.load(); }
    media = undefined;
    clip = undefined;
    if (url) deps.revokeURL(url);
    url = undefined;
  }
  function stop(): boolean {
    const active = state.phase === "loading" || state.phase === "playing" || state.phase === "paused";
    const hadCursor = seekOnPlay !== undefined;
    seekOnPlay = undefined;
    if (attempt && !attempt.heard) unheard();
    attempt = undefined;
    observePlayback();
    token++;
    stopWatching();
    line = undefined;
    media?.pause();
    speak(undefined);
    if (active) update({ phase: media ? "ready" : "idle", ...(state.rate ? { rate: state.rate } : {}) });
    else if (hadCursor) update(state);
    return active;
  }
  /** Loads a new take of the same audio and keeps it for the next play; it never plays by
   * itself. Playback stops when the take is asked for, but the old clip stays loaded until the
   * new take is ready: a failed or superseded regenerate leaves it in place (not an audio
   * error), so Play replays it with no load. */
  async function regenerate(join?: Promise<LoadedAudio>): Promise<RegenerateOutcome> {
    if (disposed || regenerating) return { outcome: "superseded" };
    stop();
    regenerating = true;
    try {
      const loaded = await (join ?? deps.load({ regenerate: true }));
      if (disposed) return { outcome: "superseded" };
      swap(loaded);
      return { outcome: "ready" };
    } catch (error) {
      if (disposed) return { outcome: "superseded" };
      return { outcome: "failed", message: readableError(error) };
    } finally {
      regenerating = false;
    }
  }
  function fail(message: string) { unheard(); stopWatching(); line = undefined; speak(undefined); release(); update({ phase: "error", message }); }
  /** The line reached its end: stop there. Never a full playback. */
  function finishLine(current: number, rate: PlaybackRate) {
    if (disposed || current !== token) return;
    token++;
    stopWatching();
    line = undefined;
    media?.pause();
    speak(undefined);
    update({ phase: "ready", rate });
  }
  async function begin(current: number, rate: PlaybackRate, fromStart: boolean) {
    const target = media, audio = clip;
    if (!target || !audio || disposed || current !== token) return;
    if (fromStart) {
      line = undefined;
      speak(undefined);
      if (requestedLine !== undefined) {
        const range = deps.lineRange?.(requestedLine, audio);
        if (!range) { update({ phase: "ready", rate, message: deps.lineUnavailableMessage ?? "This line can't be replayed on its own. Play the whole dialogue instead." }); return; }
        line = { line: requestedLine, range };
      }
      target.currentTime = line ? line.range.start : seekOnPlay ?? 0;
      heardThrough = 0;
      seekOnPlay = undefined;
    }
    const playing = line;
    target.playbackRate = rate;
    target.preservesPitch = true;
    // Pending play() permission counts as active, so Stop can still cancel it.
    if (fromStart) update({ phase: "loading", rate, ...(playing ? { line: playing.line } : {}) });
    target.onended = () => {
      if (disposed || current !== token) return;
      if (playing) { finishLine(current, rate); return; }
      attempt = undefined;
      stopWatching();
      speak(undefined);
      update({ phase: "ready", rate });
      deps.ended?.(rate);
    };
    target.onerror = () => {
      if (disposed || current !== token) return;
      // A decoder error can also reject play(); invalidate it so one attempt reports one error.
      token++;
      fail("Audio could not be played. Press Play to try again.");
    };
    if (fromStart && deps.permit) {
      const allowed = await deps.permit();
      if (disposed || current !== token) { if (allowed) allowed.unheard(); return; }
      if (!allowed) { update({ phase: "ready", rate }); return; }
      attempt = { allowed, heard: false };
    }
    const waiting = attempt && !attempt.heard ? attempt : undefined;
    const startFailed = () => { token++; fail(deps.startFailedMessage ?? "Audio could not start. Press Play to try again."); };
    const late = () => !!waiting && Date.now() >= waiting.allowed.startBy;
    if (late()) { startFailed(); return; }
    // A start that takes too long is given up, so nothing plays that may no longer count.
    const deadline = waiting && setTimeout(() => { if (!disposed && current === token) startFailed(); }, waiting.allowed.startBy - Date.now());
    try {
      await target.play();
      if (disposed || current !== token) {
        // A superseded play() can settle after a newer one on the same element; never pause the newer one.
        if (disposed || target !== media) target.pause();
        return;
      }
      if (late()) { startFailed(); return; }
      if (waiting) {
        waiting.heard = true;
        void waiting.allowed.started().then(counted => { if (!counted && !disposed && attempt === waiting) startFailed(); });
      }
      if (fresh === audio) fresh = undefined;
      // A speed chosen while play() was pending is the one playing now.
      const now = state.rate ?? rate;
      update({ phase: "playing", rate: now, ...(playing ? { line: playing.line } : {}) });
      stopWatching();
      if (playing) {
        speak(playing.line);
        unwatch = watch(() => { if (current === token && state.phase === "playing" && target.currentTime >= playing.range.end) finishLine(current, rate); });
        if (fromStart) deps.lineStarted?.(playing.line, rate);
      } else {
        if (deps.speakingChanged && deps.lineCount) {
          const ranges = speakingRanges(audio);
          const tick = () => { if (current === token && state.phase === "playing") speak(lineAt(target.currentTime, ranges)); };
          unwatch = watch(tick);
          tick();
        }
        if (fromStart) deps.started?.(now);
        deps.rateUsed?.(now);
      }
    } catch {
      if (current === token && !disposed) fail(deps.startFailedMessage ?? "Audio could not start. Press Play to try again.");
    } finally {
      clearTimeout(deadline);
    }
  }
  /** Plays the whole clip, or one line when `lineNumber` is given. */
  async function play(rate: PlaybackRate = 1, lineNumber?: number, join?: Promise<LoadedAudio>, retainClip = false) {
    // While a new take is being made, nothing plays the old one.
    if (disposed || regenerating) return;
    requestedRate = rate;
    requestedLine = lineNumber;
    if (state.phase === "loading" && !media) {
      // Choose the eventual speed without fetching the same audio twice; a preload now plays when it arrives.
      if (!autoplay) { autoplay = true; deps.slot.claimPlayback(stop); }
      update({ phase: "loading", rate });
      return;
    }
    deps.slot.claimPlayback(stop);
    observePlayback();
    stopWatching();
    media?.pause();
    const current = ++token;
    if (join && !retainClip && (media || fresh)) { fresh = undefined; release(); }
    if (media && !join) { await begin(current, rate, true); return; }
    autoplay = true;
    update({ phase: "loading", rate });
    await fetchClip(current, join, retainClip);
  }
  /** Loads the clip for `current`; plays it when someone is waiting for it, else leaves it ready. A failure nobody
   * waited for (a preload) is quiet: the player goes back to idle and the next Play asks again. */
  async function fetchClip(current: number, join?: Promise<LoadedAudio>, retainClip = false) {
    const reference = previewDigest;
    try {
      // A directly joined request takes precedence over any clip already held by this player.
      const take = join ? undefined : fresh;
      const loaded = take ?? await (join ?? deps.load());
      if (disposed || current !== token) return;
      if (reference && seekOnPlay !== undefined && requestedLine === undefined) {
        const expected = await reference;
        if (disposed || current !== token) return;
        const actual = expected && await fingerprint(loaded.blob);
        if (disposed || current !== token) return;
        if (!expected || actual !== expected) seekOnPlay = undefined;
      }
      if (retainClip && (media || fresh)) { fresh = undefined; release(); }
      previewDigest = undefined;
      clip = loaded;
      url = deps.createURL(loaded.blob);
      media = deps.audio();
      media.src = url;
      if (loaded !== take) deps.loaded?.(loaded);
      update({ phase: "ready", rate: requestedRate, ...(loaded.warning ? { message: loaded.warning } : {}) });
      if (!autoplay) return;
      autoplay = false;
      await begin(current, requestedRate, true);
    } catch (error) {
      if (current !== token || disposed) return;
      seekOnPlay = undefined;
      if (autoplay) { autoplay = false; update({ phase: "error", message: deps.loadFailedMessage ?? readableError(error) }); }
      else update({ phase: "idle" });
    }
  }
  /** Draws a saved waveform without changing the player state or creating media. Play always loads afresh;
   * if it starts while this lookup is in flight, the eventual lookup result is ignored. */
  async function preview(load: () => Promise<LoadedAudio | undefined>, paint: (blob: Blob) => void) {
    if (disposed || regenerating || state.phase !== "idle") return;
    const current = token;
    try {
      const saved = await load();
      if (!saved || disposed || current !== token) return;
      if (globalThis.crypto?.subtle) previewDigest = fingerprint(saved.blob);
      paint(saved.blob);
    } catch { /* A preview is optional; a failure is as quiet as a miss. */ }
  }
  /** Loads the clip ahead of the first Play, without playing it or claiming the slot. Only from an idle player
   * that has nothing loaded; while it runs, Play waits for it instead of asking again. */
  async function preload(join?: Promise<LoadedAudio>) {
    if (disposed || regenerating || media || fresh || state.phase !== "idle") return;
    const current = ++token;
    autoplay = false;
    update({ phase: "loading", rate: requestedRate, preload: true });
    await fetchClip(current, join);
  }
  /** Puts a new take in place of whatever is loaded or loading, which must not count as heard; it never plays by
   * itself. */
  function swap(take: LoadedAudio) {
    token++;
    stopWatching();
    line = undefined;
    speak(undefined);
    release();
    fresh = take;
    deps.loaded?.(take);
    update({ phase: "ready", ...(take.warning ? { message: take.warning } : {}) });
  }
  /** Replace the clip with a take requested by another player, without playing it. */
  function replaced(take: LoadedAudio) {
    if (disposed || regenerating) return;
    stop();
    swap(take);
  }
  /** A new speed for what plays now, a pause resumed and every later play. */
  function setRate(rate: PlaybackRate) {
    if (disposed) return;
    requestedRate = rate;
    if (media && (state.phase === "playing" || state.phase === "paused" || state.phase === "loading")) media.playbackRate = rate;
    if (state.phase === "playing" || state.phase === "paused" || state.phase === "loading") update({ ...state, rate });
    if (state.phase === "playing" && state.line === undefined) deps.rateUsed?.(rate);
  }
  /** Where playback is in the loaded clip, in seconds of audio; the length is undefined until the media knows it. */
  function position(): { time: number; duration: number | undefined } | undefined {
    if (!media && seekOnPlay === undefined) return undefined;
    const duration = (media as Partial<HTMLAudioElement> | undefined)?.duration;
    return { time: seekOnPlay ?? media?.currentTime ?? 0, duration: typeof duration === "number" && Number.isFinite(duration) && duration > 0 ? duration : undefined };
  }
  function canSeek() {
    if (disposed || regenerating || !deps.seekUnrestricted || line) return false;
    if (state.phase === "playing" || state.phase === "paused") return !!media;
    return deps.seekUnrestricted() && ((state.phase === "ready" && !!(media || fresh))
      || (state.phase === "idle" && previewDigest !== undefined));
  }
  function seek(seconds: number, duration: number) {
    if (!canSeek() || !Number.isFinite(seconds)) return;
    observePlayback();
    const limit = deps.seekUnrestricted?.() ? duration : heardThrough;
    const target = Math.max(0, Math.min(seconds, duration, limit));
    if (state.phase === "ready" || state.phase === "idle") seekOnPlay = target;
    else if (media) {
      media.currentTime = target;
      if (clip && deps.speakingChanged) speak(lineAt(target, speakingRanges(clip)));
    }
  }
  function pause() {
    if (disposed || state.phase !== "playing" || !media) return;
    observePlayback();
    stopWatching();
    media.pause();
    update({ ...state, phase: "paused" });
  }
  async function resume() {
    if (disposed || state.phase !== "paused" || !media) return;
    deps.slot.claimPlayback(stop);
    await begin(token, state.rate ?? 1, false);
  }
  return {
    play, preview, preload, pause, resume, stop, regenerate, replaced, setRate, position, canSeek, seek,
    /** A tile's explicit Play can wait for the panel's request without losing an earlier clip on failure. */
    playJoined: (request: Promise<LoadedAudio>) => play(1, undefined, request, true),
    /** Includes a replacement waiting for its first Play, which does not have a position yet. */
    hasClip: () => !!(clip || fresh),
    state: () => state,
    dispose() { stop(); disposed = true; fresh = undefined; release(); deps.slot.releasePlayback(stop); },
  };
}
export type SpeechPlayer = ReturnType<typeof createSpeechPlayer>;
