import { baseLanguage } from "./provider.ts";

export type ExpectedSpeechSettings = { provider: string; modelId: string; voiceId: string };
export const SPEECH_SETTINGS_CHANGED = "The audio settings just changed. Try again.";

/** A language's own voice, or the listening voice if none is set for its base code. */
export function effectiveSpeechVoice(language: string | undefined, defaultVoiceId: string, languageVoices?: Record<string, { voiceId: string }>): string {
  const base = language === undefined ? undefined : baseLanguage(language);
  return base !== undefined && languageVoices && Object.hasOwn(languageVoices, base) ? languageVoices[base]!.voiceId : defaultVoiceId;
}
