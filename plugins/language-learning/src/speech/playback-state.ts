import type { LoadedAudio, LoadOptions } from "./player.ts";
import type { PlaybackRate } from "./engine/limits.ts";

/** What happened to one pending question's audio in this window. */
export interface PlaybackRecord {
  /** At least one full playback of the current take ended naturally. */
  readonly completed: boolean;
  /** A full playback ended at least once, of any take. Regenerate keeps it, so dialogue
   * questions already shown stay shown. */
  readonly listenedOnce: boolean;
  /** Speeds at which playback started, in order of first use. */
  readonly rates: readonly PlaybackRate[];
  /** Failed audio attempts; Continue another way appears after two. */
  readonly failures: number;
  /** The learner chose Continue another way. */
  readonly audioUnavailable: boolean;
  /** Dialogue lines played on their own, by 1-based line number, in order of first replay. */
  readonly lineReplays: readonly LineReplayRecord[];
}
export interface LineReplayRecord { readonly line: number; readonly count: number; readonly rates: readonly PlaybackRate[] }

/** Open cards whose clip is kept at once. A chat waits on one question at a time, so this covers moving between a
 * few chats; a clip let go is asked for again when its card shows, which the speech cache answers without a new
 * generation. */
export const KEPT_CLIPS = 4;

const EMPTY: PlaybackRecord = { completed: false, listenedOnce: false, rates: [], failures: 0, audioUnavailable: false, lineReplays: [] };

/**
 * In-memory, keyed by question ID. The question mount (audio) and the answer editor mount
 * separately, so they share state here. It survives remounts while this activation lives,
 * not reloads; nothing is persisted. It also holds the one active player of this activation.
 */
export function createPlaybackStore() {
  const records = new Map<string, PlaybackRecord>();
  /** Open cards' clips by question ID: a remount of the same card plays what was already asked for. At most
   * `KEPT_CLIPS`, least recently used out. A kind lets a group of them go at once (dialogue clips, when the pause
   * between lines changes). Only the clip's data is kept here: each mounted player makes its own object URL and
   * decodes its own waveform, and lets both go when it unmounts. */
  const clips = new Map<string, { clip: Promise<LoadedAudio>; kind?: string }>();
  const listeners = new Map<string, Set<(record: PlaybackRecord) => void>>();
  let stopActive: (() => boolean) | undefined;
  const stopPlayback = () => stopActive?.() ?? false;
  return {
    get(questionId: string): PlaybackRecord { return records.get(questionId) ?? EMPTY; },
    update(questionId: string, change: (record: PlaybackRecord) => PlaybackRecord): void {
      const next = change(records.get(questionId) ?? EMPTY);
      records.set(questionId, next);
      for (const listener of [...(listeners.get(questionId) ?? [])]) listener(next);
    },
    subscribe(questionId: string, listener: (record: PlaybackRecord) => void): () => void {
      const set = listeners.get(questionId) ?? new Set();
      set.add(listener);
      listeners.set(questionId, set);
      return () => { set.delete(listener); if (set.size === 0) listeners.delete(questionId); };
    },
    /** One activation plays one clip at a time: a player claims the slot when it starts. */
    claimPlayback(stop: () => boolean): void { if (stopActive !== stop) stopActive?.(); stopActive = stop; },
    releasePlayback(stop: () => boolean): void { if (stopActive === stop) stopActive = undefined; },
    /** Stops the active player; true when one was playing, loading or paused. */
    stopPlayback,
    /** The open card's clip, asked for once while it stays kept. A failed request is forgotten, so the next try asks
     * again. */
    clip(questionId: string, load: () => Promise<LoadedAudio>, kind?: string): Promise<LoadedAudio> {
      const known = clips.get(questionId);
      if (known) {
        // Most recently used last, so the first entry is the one to let go.
        clips.delete(questionId);
        clips.set(questionId, known);
        return known.clip;
      }
      const pending = load();
      const entry = { clip: pending, ...(kind ? { kind } : {}) };
      clips.set(questionId, entry);
      while (clips.size > KEPT_CLIPS) clips.delete(clips.keys().next().value!);
      pending.catch(() => { if (clips.get(questionId) === entry) clips.delete(questionId); });
      return pending;
    },
    /** A new take replaces the kept clip. Only a kept clip is replaced: after an answer, or once the clip was let go,
     * nothing is kept again (the speech cache already holds the new take). */
    keepClip(questionId: string, clip: LoadedAudio): void {
      const known = clips.get(questionId);
      if (known) clips.set(questionId, { ...known, clip: Promise.resolve(clip) });
    },
    /** The card is answered: its replay loads on Play, so the open card's clip is let go. */
    forgetClip(questionId: string): void { clips.delete(questionId); },
    /** Lets go of every kept clip of one kind; the next load asks again. */
    forgetClips(kind: string): void { for (const [questionId, entry] of [...clips]) if (entry.kind === kind) clips.delete(questionId); },
    clear(): void { stopPlayback(); stopActive = undefined; records.clear(); listeners.clear(); clips.clear(); },
  };
}
export type PlaybackStore = ReturnType<typeof createPlaybackStore>;

/** The kind of the open dialogue cards' clips: they are spaced with the pause between lines, so a new pause lets them go. */
export const DIALOGUE_CLIPS = "dialogue";

/** An open card's loader: its clip is asked for once (see `clip`), and a new take replaces it. The new take resets the
 * full-playback gate here, so the gate follows the kept clip even when the card closed before the take arrived. */
export function cardLoader(store: PlaybackStore, questionId: string, load: (options?: LoadOptions) => Promise<LoadedAudio>, kind?: string): (options?: LoadOptions) => Promise<LoadedAudio> {
  return options => options?.regenerate
    ? load(options).then(clip => { store.keepClip(questionId, clip); store.update(questionId, regenerated); return clip; })
    : store.clip(questionId, () => load(), kind);
}

export function startedAt(record: PlaybackRecord, rate: PlaybackRate): PlaybackRecord {
  return record.rates.includes(rate) ? record : { ...record, rates: [...record.rates, rate] };
}
/** A finished playback also clears an earlier Continue another way: the audio works after all. */
export function finished(record: PlaybackRecord): PlaybackRecord {
  return { ...record, completed: true, listenedOnce: true, audioUnavailable: false };
}
/** A new take (Regenerate audio) needs its own full playback before submitting. Speeds and
 * line replays stay: they describe how the learner listened, whatever the take. */
export function regenerated(record: PlaybackRecord): PlaybackRecord {
  return { ...record, completed: false };
}
/** Each start of a single line counts once; its speed is added on first use. */
export function lineStarted(record: PlaybackRecord, line: number, rate: PlaybackRate): PlaybackRecord {
  const existing = record.lineReplays.find(replay => replay.line === line);
  const next = existing
    ? { line, count: existing.count + 1, rates: existing.rates.includes(rate) ? existing.rates : [...existing.rates, rate] }
    : { line, count: 1, rates: [rate] };
  return { ...record, lineReplays: existing ? record.lineReplays.map(replay => replay.line === line ? next : replay) : [...record.lineReplays, next] };
}
export function failed(record: PlaybackRecord): PlaybackRecord {
  return { ...record, failures: record.failures + 1 };
}
