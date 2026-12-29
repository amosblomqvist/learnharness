import type { LoadedAudio, LoadOptions } from "./player.ts";

export interface AudioRequest {
  readonly regenerate: boolean;
  readonly knownSaved: boolean;
  readonly result: Promise<LoadedAudio>;
}

type Loader = (options?: LoadOptions) => Promise<LoadedAudio>;
type Listener = (request: AudioRequest) => void;

/** A card or word can outlive its player. Share only outstanding requests, not another cache of audio. */
export function createAudioWork() {
  const pending = new Map<string, AudioRequest>();
  const listeners = new Map<string, Set<Listener>>();
  return (scope: "card" | "word", id: string) => {
    const key = JSON.stringify([scope, id]);
    return {
      current: () => pending.get(key),
      load(load: Loader, options?: LoadOptions, knownSaved = false): Promise<LoadedAudio> {
        const existing = pending.get(key);
        if (existing) return existing.result;
        let settle!: (result: Promise<LoadedAudio>) => void;
        const result = new Promise<LoadedAudio>(resolve => { settle = resolve; });
        const request: AudioRequest = { regenerate: options?.regenerate === true, knownSaved, result };
        pending.set(key, request);
        const clear = () => { if (pending.get(key) === request) pending.delete(key); };
        void result.then(clear, clear);
        // Call the loader immediately; a sync throw and a rejected promise both clear the entry.
        settle((async () => load(options))());
        for (const listener of [...(listeners.get(key) ?? [])]) listener(request);
        return result;
      },
      subscribe(listener: Listener): () => void {
        const set = listeners.get(key) ?? new Set<Listener>();
        set.add(listener);
        listeners.set(key, set);
        const request = pending.get(key);
        if (request) listener(request);
        return () => { set.delete(listener); if (!set.size) listeners.delete(key); };
      },
    };
  };
}

export type AudioWork = ReturnType<ReturnType<typeof createAudioWork>>;
