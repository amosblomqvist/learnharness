import type { PluginFrontendContext } from "learnharness-plugin-api";
import { createAudioWork, type AudioWork } from "../../speech/audio-work.ts";
import type { ListeningStatus } from "../../speech/backend.ts";
import { effectiveSpeechVoice, SPEECH_SETTINGS_CHANGED, type ExpectedSpeechSettings } from "../../speech/engine/identity.ts";
import { normalizeSpokenText } from "../../speech/engine/limits.ts";
import { baseLanguage } from "../../speech/engine/provider.ts";
import type { LoadedAudio, LoadOptions } from "../../speech/player.ts";
import type { WordSound } from "./word-sound.ts";

type Snapshot = Pick<ListeningStatus, "provider" | "modelId" | "voiceId" | "languageVoices" | "model" | "ready">;
type Voice = ExpectedSpeechSettings | null | undefined; // undefined: still reading; null: not ready.
type Changed = (changed: (language: string) => boolean) => void;

function voiceOf(snapshot: Snapshot | null | undefined, language: string): Voice {
  const base = baseLanguage(language);
  if (snapshot === undefined) return undefined;
  if (!snapshot?.ready || !snapshot.model?.languages.includes(base)) return null;
  const { provider, modelId, voiceId, languageVoices } = snapshot;
  return { provider, modelId, voiceId: effectiveSpeechVoice(base, voiceId, languageVoices) };
}

export interface WordClip {
  key: string;
  work: AudioWork;
  load(options?: LoadOptions): Promise<LoadedAudio>;
  loadCached(): Promise<LoadedAudio | undefined>;
}

/** A single ordered status snapshot and request registry for Words, including when its view is closed. */
export function createWordSpeech(sound: WordSound, ctx: Pick<PluginFrontendContext, "call" | "onNotification" | "onResync">) {
  const requests = createAudioWork();
  const listeners = new Set<Changed>();
  let snapshot: Snapshot | null | undefined;
  let sequence = 0;
  let disposed = false;
  const apply = (next: Snapshot | null) => {
    const prior = snapshot;
    snapshot = next;
    const changed = (language: string) => JSON.stringify(voiceOf(prior, language)) !== JSON.stringify(voiceOf(next, language));
    for (const listener of [...listeners]) listener(changed);
  };
  const refresh = async () => {
    const number = ++sequence;
    const next = await ctx.call<Snapshot>("get-status").catch(() => undefined);
    if (disposed || number !== sequence) return;
    if (next) apply(next);
    else if (snapshot === undefined) apply(null);
  };
  const offStatus = ctx.onNotification(event => {
    if (event.topic !== "status-changed") return;
    sequence++;
    if (event.data && typeof event.data === "object") apply(event.data as Snapshot);
  });
  const offResync = ctx.onResync(() => { void refresh(); });
  void refresh();
  return {
    voice: (language: string) => voiceOf(snapshot, language),
    subscribe(listener: Changed) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    clip(text: string, language: string, expected: ExpectedSpeechSettings): WordClip {
      const { provider, modelId, voiceId } = expected;
      const key = JSON.stringify([provider, modelId, voiceId, baseLanguage(language), normalizeSpokenText(text)]);
      return {
        key, work: requests("word", key),
        async load(options) {
          try { return await sound.load(text, language, options, expected); }
          catch (error) {
            if (error instanceof Error && error.message === SPEECH_SETTINGS_CHANGED && !disposed) await refresh();
            throw error;
          }
        },
        loadCached: () => sound.loadCached(text, language, expected),
      };
    },
    dispose() { disposed = true; offStatus(); offResync(); listeners.clear(); },
  };
}

export type WordSpeech = ReturnType<typeof createWordSpeech>;
