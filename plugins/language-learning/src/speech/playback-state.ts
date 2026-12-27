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
  /** The speed switch; absent is 1×. */
  readonly speed?: PlaybackRate;
}
/** What is kept of a question's playback across reloads: its speed, and the speeds it was heard at, so that slow
 * playback still counts as help. The full-playback gate is not kept. */
export type SavedPlayback = Pick<PlaybackRecord, "rates" | "lineReplays"> & { readonly speed: PlaybackRate };
/** Where `SavedPlayback` is kept. */
export interface PlaybackSaver {
  load(questionId: string, chatId: string): Promise<SavedPlayback | null>;
  /** `speed` is sent only when it was chosen here, so listening in another window never undoes a choice. */
  save(questionId: string, chatId: string, saved: Omit<SavedPlayback, "speed"> & { readonly speed?: PlaybackRate }): Promise<unknown>;
}
export interface LineReplayRecord { readonly line: number; readonly count: number; readonly rates: readonly PlaybackRate[] }

/** Open cards whose clip is kept at once. A chat waits on one question at a time, so this covers moving between a
 * few chats; a clip let go is asked for again when its card shows, which the speech cache answers without a new
 * generation. */
export const KEPT_CLIPS = 4;

const EMPTY: PlaybackRecord = { completed: false, listenedOnce: false, rates: [], failures: 0, audioUnavailable: false, lineReplays: [] };

/**
 * In memory, keyed by question ID. The question mount (audio) and the answer editor mount
 * separately, so they share state here. It survives remounts while this activation lives;
 * after a reload, `open` brings back what `SavedPlayback` keeps. It also holds the one active
 * player of this activation.
 */
export function createPlaybackStore(saver?: PlaybackSaver) {
  const records = new Map<string, PlaybackRecord>();
  /** Open cards' clips by question ID: a remount of the same card plays what was already asked for. At most
   * `KEPT_CLIPS`, least recently used out. A kind lets a group of them go at once (dialogue clips, when the pause
   * between lines changes). Only the clip's data is kept here: each mounted player makes its own object URL and
   * decodes its own waveform, and lets both go when it unmounts. */
  const clips = new Map<string, { clip: Promise<LoadedAudio>; kind?: string }>();
  const listeners = new Map<string, Set<(record: PlaybackRecord) => void>>();
  /** Mounted players of open cards, told when their question gets a new take. */
  const takeListeners = new Map<string, Set<(take: LoadedAudio) => void>>();
  const answered = new Set<string>();
  /** Dictogloss listens the backend is being asked for or given back, by question. */
  const unsettled = new Map<string, Promise<unknown>>();
  const listensSettled = (questionId: string): Promise<unknown> => {
    const waiting = unsettled.get(questionId);
    // Another may have been sent while these were waited for: the refund of a listen that was still being asked for.
    return waiting ? waiting.then(() => unsettled.get(questionId) === waiting ? undefined : listensSettled(questionId)) : Promise.resolve();
  };
  const keep = (questionId: string, entry: { clip: Promise<LoadedAudio>; kind?: string }) => {
    clips.delete(questionId);
    clips.set(questionId, entry);
    while (clips.size > KEPT_CLIPS) clips.delete(clips.keys().next().value!);
  };
  let stopActive: (() => boolean) | undefined;
  const stopPlayback = () => stopActive?.() ?? false;
  /** Opened questions: their chat, what is on disk, and the load or save under way. */
  const opened = new Map<string, { chatId: string; written: string; chose: boolean; queue: Promise<void> }>();
  const set = (questionId: string, next: PlaybackRecord) => {
    records.set(questionId, next);
    for (const listener of [...(listeners.get(questionId) ?? [])]) listener(next);
  };
  /** Saves after whatever is under way, so a save never overtakes the load it would overwrite. */
  const persist = (questionId: string) => {
    const entry = opened.get(questionId);
    if (!saver || !entry) return;
    entry.queue = entry.queue.then(async () => {
      if (opened.get(questionId) !== entry) return;
      const saved = savedPart(records.get(questionId) ?? EMPTY);
      const text = JSON.stringify(saved);
      const chose = entry.chose;
      if (text === entry.written && !chose) return;
      entry.chose = false;
      const { speed, ...heard } = saved;
      try { await saver.save(questionId, entry.chatId, chose ? { speed, ...heard } : heard); }
      catch (error) { entry.chose ||= chose; throw error; }
      entry.written = text;
    }).catch(error => console.warn("Language Learning couldn't save the audio speed.", error));
  };
  return {
    get(questionId: string): PlaybackRecord { return records.get(questionId) ?? EMPTY; },
    update(questionId: string, change: (record: PlaybackRecord) => PlaybackRecord): void {
      set(questionId, change(records.get(questionId) ?? EMPTY));
      persist(questionId);
    },
    /** The learner picked a speed on this card. Across windows, the pick that is saved last stays. */
    choose(questionId: string, speed: PlaybackRate): void {
      const record = records.get(questionId) ?? EMPTY;
      const entry = opened.get(questionId);
      if (entry) entry.chose = true;
      set(questionId, { ...record, speed });
      persist(questionId);
    },
    /** A card with audio is shown: bring back its saved playback, once. Nothing is saved for a question whose
     * saved playback couldn't be read, so it is never overwritten; the next card tries again. */
    open(questionId: string, chatId: string): void {
      if (!saver || opened.has(questionId)) return;
      const entry = { chatId, written: JSON.stringify(savedPart(EMPTY)), chose: false, queue: Promise.resolve() };
      opened.set(questionId, entry);
      entry.queue = saver.load(questionId, chatId).then(saved => {
        if (!saved || opened.get(questionId) !== entry) return;
        entry.written = JSON.stringify(saved);
        set(questionId, restored(records.get(questionId) ?? EMPTY, saved));
      }).catch(error => {
        if (opened.get(questionId) === entry) opened.delete(questionId);
        console.warn("Language Learning couldn't read the saved audio speed.", error);
      });
    },
    /** Another window saved this question's playback: add what it heard to this card. */
    refresh(questionId: string): void {
      const entry = opened.get(questionId);
      if (!saver || !entry) return;
      entry.queue = entry.queue.then(async () => {
        const saved = await saver.load(questionId, entry.chatId);
        if (!saved || opened.get(questionId) !== entry) return;
        const record = records.get(questionId) ?? EMPTY;
        const next = heardElsewhere(record, saved);
        entry.written = JSON.stringify(saved);
        if (JSON.stringify(savedPart(next)) !== JSON.stringify(savedPart(record))) set(questionId, next);
      }).catch(error => console.warn("Language Learning couldn't read the saved audio speed.", error));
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
        keep(questionId, known);
        return known.clip;
      }
      const pending = load();
      const entry = { clip: pending, ...(kind ? { kind } : {}) };
      keep(questionId, entry);
      pending.catch(() => { if (clips.get(questionId) === entry) clips.delete(questionId); });
      return pending;
    },
    /** A new take replaces the question's clip, and is handed to every card showing it. It is kept even when the clip
     * was let go while it was made, since the speech cache may have failed to save it. Not after an answer. */
    keepClip(questionId: string, clip: LoadedAudio, kind?: string): void {
      if (!answered.has(questionId)) keep(questionId, { clip: Promise.resolve(clip), ...(kind ? { kind } : {}) });
      for (const listener of [...takeListeners.get(questionId) ?? []]) listener(clip);
    },
    onNewTake(questionId: string, listener: (take: LoadedAudio) => void): () => void {
      const set = takeListeners.get(questionId) ?? new Set();
      set.add(listener);
      takeListeners.set(questionId, set);
      return () => { set.delete(listener); if (set.size === 0) takeListeners.delete(questionId); };
    },
    /** A listen being asked for or given back: a card asks for the count only once it has settled, mounted again or
     * not. */
    listenSent(questionId: string, sent: Promise<unknown>): void {
      unsettled.set(questionId, Promise.all([unsettled.get(questionId), sent.catch(() => {})]));
    },
    listensSettled,
    /** The card is answered: its replay loads on Play, so the open card's clip is let go. */
    forgetClip(questionId: string): void { answered.add(questionId); clips.delete(questionId); },
    /** Lets go of every kept clip of one kind; the next load asks again. */
    forgetClips(kind: string): void { for (const [questionId, entry] of [...clips]) if (entry.kind === kind) clips.delete(questionId); },
    clear(): void { stopPlayback(); stopActive = undefined; records.clear(); listeners.clear(); takeListeners.clear(); answered.clear(); unsettled.clear(); clips.clear(); opened.clear(); },
  };
}
export type PlaybackStore = ReturnType<typeof createPlaybackStore>;

/** The part of a record that is saved, in a fixed key order so two can be compared as text. */
function savedPart(record: PlaybackRecord): SavedPlayback {
  return { speed: record.speed ?? 1, rates: record.rates, lineReplays: record.lineReplays };
}
/** The saved playback joined with what happened since the card was shown. A speed chosen meanwhile wins. */
function restored(record: PlaybackRecord, saved: SavedPlayback): PlaybackRecord {
  const joined = (first: readonly PlaybackRate[], second: readonly PlaybackRate[]) => [...new Set([...first, ...second])];
  const lineReplays = [...saved.lineReplays];
  for (const replay of record.lineReplays) {
    const at = lineReplays.findIndex(kept => kept.line === replay.line);
    if (at < 0) lineReplays.push(replay);
    else lineReplays[at] = { line: replay.line, count: lineReplays[at]!.count + replay.count, rates: joined(lineReplays[at]!.rates, replay.rates) };
  }
  return { ...record, speed: record.speed ?? saved.speed, rates: joined(saved.rates, record.rates), lineReplays };
}

/** This card joined with a later save. Unlike `restored`, the save may already count this card's own replays. */
function heardElsewhere(record: PlaybackRecord, saved: SavedPlayback): PlaybackRecord {
  const union = (first: readonly PlaybackRate[], second: readonly PlaybackRate[]) => [...new Set([...first, ...second])];
  const lineReplays = [...record.lineReplays];
  for (const replay of saved.lineReplays) {
    const at = lineReplays.findIndex(kept => kept.line === replay.line);
    if (at < 0) lineReplays.push(replay);
    else lineReplays[at] = { line: replay.line, count: Math.max(lineReplays[at]!.count, replay.count), rates: union(lineReplays[at]!.rates, replay.rates) };
  }
  return { ...record, rates: union(record.rates, saved.rates), lineReplays };
}

/** A card's speed switch, kept with its question. */
export interface SpeedMemory {
  current(): PlaybackRate;
  choose(rate: PlaybackRate): void;
  subscribe(listener: () => void): () => void;
}
export function speedMemory(store: PlaybackStore, questionId: string, chatId: string): SpeedMemory {
  store.open(questionId, chatId);
  return {
    current: () => store.get(questionId).speed ?? 1,
    choose: speed => store.choose(questionId, speed),
    subscribe: listener => store.subscribe(questionId, () => listener()),
  };
}

/** The kind of the open dialogue cards' clips: they are spaced with the pause between lines, so a new pause lets them go. */
export const DIALOGUE_CLIPS = "dialogue";

/** An open card's loader: its clip is asked for once (see `clip`), and a new take replaces it. The new take resets the
 * full-playback gate here, so the gate follows the kept clip even when the card closed before the take arrived. The
 * gate is reset first: the cards handed the take draw from it. */
export function cardLoader(store: PlaybackStore, questionId: string, load: (options?: LoadOptions) => Promise<LoadedAudio>, kind?: string): (options?: LoadOptions) => Promise<LoadedAudio> {
  return options => options?.regenerate
    ? load(options).then(clip => { store.update(questionId, regenerated); store.keepClip(questionId, clip, kind); return clip; })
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
