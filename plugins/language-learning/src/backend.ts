/** Backend entry: one activation for the speech part and the repository part. */
import type { PluginBackendContext } from "learnharness-plugin-api";
import { activate as activateRepository, type RepositoryConnection } from "./repository/backend.ts";
import { HEAR_DRILL_UNAVAILABLE } from "./repository/questions/drill.ts";
import { lessonKindId, practiceKindId } from "./repository/sessions/kinds.ts";
import { createPlaybackFiles } from "./speech/playback-files.ts";
import { activate as activateSpeech, type AudioField, type ListeningBackendOptions, type SessionKindId, type SessionKindScope, type SpeechConnection } from "./speech/backend.ts";

/** The language session kinds, kept in step with the repository's languages list. */
function languageScope(pluginId: string) {
  let kinds: SessionKindId[] = [];
  const listeners = new Set<() => void>();
  const scope: SessionKindScope = {
    current: () => kinds,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const set = (languages: string[]) => {
    kinds = languages.flatMap(code => [`${pluginId}:${lessonKindId(code)}` as const, `${pluginId}:${practiceKindId(code)}` as const]);
    for (const listener of [...listeners]) listener();
  };
  return { scope, set };
}

export async function activate(ctx: PluginBackendContext, options: Omit<ListeningBackendOptions, "sessionKinds" | "targetProblems" | "removing" | "connect"> = {}): Promise<() => void> {
  // Listening questions and their instructions apply in the language kinds only.
  const languages = languageScope(ctx.manifest.id);
  let connection: RepositoryConnection | undefined;
  // A drill's audio is checked by the speech part, which activates after the repository.
  let speechConnection: SpeechConnection | undefined;
  const drillAudio = {
    audioProblems: (audio: Parameters<SpeechConnection["audioProblems"]>[0], as?: AudioField) => speechConnection?.audioProblems(audio, as) ?? [as?.unavailable ?? HEAR_DRILL_UNAVAILABLE],
    dialogueProblems: (dialogue: Parameters<SpeechConnection["dialogueProblems"]>[0]) => speechConnection?.dialogueProblems(dialogue) ?? [HEAR_DRILL_UNAVAILABLE],
    // Asked on each due_items call, so next_heard follows the speech settings as they are now.
    ready: (language: string) => speechConnection?.ready(language) ?? false,
  };
  // A correction scene's voices are checked by the speech part too; without it the scene is checked as text only.
  const sceneAudio = { problems: (payload: Parameters<SpeechConnection["sceneProblems"]>[0]) => speechConnection?.sceneProblems(payload) ?? [] };
  const playback = createPlaybackFiles(ctx.dataDirectory);
  const repository = await activateRepository(ctx, { languagesChanged: languages.set, connect: value => { connection = value; }, drillAudio, sceneAudio,
    purged: playback.purge, heardSlow: playback.heardSlow });
  let speech: () => void;
  // Listening poses declare their items in payload.target, checked like the host question tools' target.
  const targetProblems = (chatId: string, target: unknown) => connection?.targetProblems(chatId, target) ?? [];
  const removing = (chatId: string) => connection?.removing(chatId) ?? false;
  try { speech = activateSpeech(ctx, { ...options, sessionKinds: languages.scope, targetProblems, removing, connect: value => { speechConnection = value; } }); }
  catch (error) { repository(); throw error; }
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    try { speech(); } finally { repository(); }
  };
}
