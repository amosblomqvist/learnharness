import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LINE_PAUSE, MAX_DIALOGUE_VOICES, readLinePause, SHOW_QUESTIONS, SHOW_SPEAKER_DEFAULT, voiceIdProblem, type ShowQuestions } from "./settings-shape.ts";
import type { ModelInfo, VoiceRef } from "./engine/provider.ts";

export interface DialogueSettings {
  modelId: string;
  /** Snapshot of the selected dialogue model, saved whenever the model list loads. */
  model?: ModelInfo;
  /** 0–3 voices with distinct IDs. */
  voices: VoiceRef[];
  /** When a pending dialogue question shows its questions. */
  showQuestions: ShowQuestions;
  /** Seconds of silence added between lines when the dialogue audio is played. */
  pauseSeconds: number;
  /** "Show who's speaking": mark the talking speaker on pending dialogue cards. */
  showSpeaker: boolean;
}

export interface ListeningSettings {
  provider: string;
  /** The voice for listening questions. */
  voiceId: string;
  /** Display details for voiceId, when the voices API could read them. */
  voice?: VoiceRef;
  modelId: string;
  /** Snapshot of the selected model, refreshed whenever the model list loads. */
  model?: ModelInfo;
  dialogue: DialogueSettings;
  /** A voice per base language code. A language without one is spoken by the listening voice. Added
   * without a version change: a file without it reads as no language voices. */
  languageVoices?: Record<string, VoiceRef>;
}

/** A key of `languageVoices`: a base language code, as the repository's languages list holds them. */
export const isBaseCode = (value: unknown): value is string => typeof value === "string" && /^[a-z]{2,3}$/.test(value);

function readLanguageVoices(value: unknown): Record<string, VoiceRef> | undefined {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value).flatMap(([code, item]) => {
    const voice = isBaseCode(code) ? readVoiceRef(item) : undefined;
    return voice ? [[code, voice] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

const DEFAULT_DIALOGUE_SETTINGS: DialogueSettings = { modelId: "eleven_v4", voices: [], showQuestions: "start", pauseSeconds: LINE_PAUSE.default, showSpeaker: SHOW_SPEAKER_DEFAULT };
export const DEFAULT_SETTINGS: ListeningSettings = { provider: "elevenlabs", voiceId: "", modelId: "eleven_flash_v2_5", dialogue: DEFAULT_DIALOGUE_SETTINGS };

const MAX_LABELS = 20;
const MAX_LABEL_LENGTH = 200;

/** Keeps only string labels, bounded so the file and the agent instructions stay small. */
export function readVoiceRef(value: unknown): VoiceRef | undefined {
  if (!isRecord(value) || voiceIdProblem(value.voiceId)) return undefined;
  const voice: VoiceRef = { voiceId: (value.voiceId as string).trim() };
  if (typeof value.name === "string" && value.name.trim()) voice.name = value.name.trim().slice(0, MAX_LABEL_LENGTH);
  if (isRecord(value.labels)) {
    const labels = Object.entries(value.labels)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[0].length <= 40 && entry[1].trim() !== "")
      .slice(0, MAX_LABELS)
      .map(([key, label]) => [key, label.trim().slice(0, MAX_LABEL_LENGTH)] as const);
    if (labels.length) voice.labels = Object.fromEntries(labels);
  }
  return voice;
}

function readDialogue(value: unknown): DialogueSettings {
  if (!isRecord(value)) return structuredClone(DEFAULT_DIALOGUE_SETTINGS);
  const voices: VoiceRef[] = [];
  if (Array.isArray(value.voices)) {
    for (const item of value.voices) {
      const voice = readVoiceRef(item);
      if (voice && !voices.some(existing => existing.voiceId === voice.voiceId) && voices.length < MAX_DIALOGUE_VOICES) voices.push(voice);
    }
  }
  const dialogue: DialogueSettings = {
    modelId: typeof value.modelId === "string" && value.modelId ? value.modelId : DEFAULT_DIALOGUE_SETTINGS.modelId,
    voices,
    showQuestions: SHOW_QUESTIONS.includes(value.showQuestions as ShowQuestions) ? value.showQuestions as ShowQuestions : DEFAULT_DIALOGUE_SETTINGS.showQuestions,
    pauseSeconds: readLinePause(value.pauseSeconds) ?? DEFAULT_DIALOGUE_SETTINGS.pauseSeconds,
    // Added in v0.2.0 without a version change: a file without it reads as the default.
    showSpeaker: typeof value.showSpeaker === "boolean" ? value.showSpeaker : DEFAULT_DIALOGUE_SETTINGS.showSpeaker,
  };
  const model = readModelInfo(value.model);
  return model ? { ...dialogue, model } : dialogue;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readModelInfo(value: unknown): ModelInfo | undefined {
  if (!isRecord(value)) return undefined;
  const { id, label, maxTextLength, languages } = value;
  if (typeof id !== "string" || !id || typeof label !== "string" || typeof maxTextLength !== "number" || !Number.isSafeInteger(maxTextLength) || maxTextLength < 1) return undefined;
  if (!Array.isArray(languages) || !languages.every(language => typeof language === "string")) return undefined;
  return { id, label, maxTextLength, languages: [...languages] };
}

function readSettings(value: unknown): ListeningSettings {
  if (!isRecord(value) || value.version !== 1) throw new Error("Text-to-speech settings are unreadable.");
  const settings: ListeningSettings = {
    provider: typeof value.provider === "string" && value.provider ? value.provider : DEFAULT_SETTINGS.provider,
    voiceId: typeof value.voiceId === "string" ? value.voiceId : DEFAULT_SETTINGS.voiceId,
    modelId: typeof value.modelId === "string" && value.modelId ? value.modelId : DEFAULT_SETTINGS.modelId,
    // A v0.1.0 file has no dialogue settings; it loads with the defaults.
    dialogue: readDialogue(value.dialogue),
  };
  const voice = readVoiceRef(value.voice);
  if (voice && voice.voiceId === settings.voiceId) settings.voice = voice;
  const languageVoices = readLanguageVoices(value.languageVoices);
  if (languageVoices) settings.languageVoices = languageVoices;
  const model = readModelInfo(value.model);
  return model ? { ...settings, model } : settings;
}

function readKeys(value: unknown): Record<string, string> {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.keys)) throw new Error("Text-to-speech credentials are unreadable.");
  return Object.fromEntries(Object.entries(value.keys).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""));
}

/** A missing file is the default. One that can't be read or parsed is also treated as the
 * default, so the plugin still activates and the settings page can write a fresh file over it.
 * Limit: if the file was only locked for a moment (antivirus, sync tool), the learner's next
 * save overwrites it with the defaults plus that change. */
function readJson<T>(file: string, parse: (value: unknown) => T, fallback: T): { value: T; unreadable: boolean } {
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (error) {
    return { value: fallback, unreadable: (error as NodeJS.ErrnoException).code !== "ENOENT" };
  }
  try { return { value: parse(JSON.parse(text)), unreadable: false }; }
  catch { return { value: fallback, unreadable: true }; }
}

/** Owner-only atomic write: a crash leaves either the old or the new file. */
export function writeJson(directory: string, file: string, value: unknown): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.${path.basename(file)}-${randomUUID()}.tmp`);
  try {
    // Flushed before the rename, so a crash can't leave a renamed but empty key or settings file.
    const fd = fs.openSync(temporary, "wx", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(value) + "\n"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}

/** Plugin-owned settings and API keys. Keys never leave the backend. */
export function createSettingsStore(directory: string) {
  const settingsFile = path.join(directory, "settings.json");
  const credentialsFile = path.join(directory, "credentials.json");
  const savedSettings = readJson(settingsFile, readSettings, structuredClone(DEFAULT_SETTINGS));
  const savedKeys = readJson<Record<string, string>>(credentialsFile, readKeys, {});
  let settings = savedSettings.value;
  let keys = savedKeys.value;
  // Each flag clears once the learner saves that file again.
  let settingsReset = savedSettings.unreadable;
  let keysReset = savedKeys.unreadable;
  const writeSettings = (next: ListeningSettings) => {
    const value = structuredClone(next);
    writeJson(directory, settingsFile, { version: 1, ...value });
    settings = value;
    return structuredClone(settings);
  };
  return {
    /** Set while a file that could not be read at startup is unsaved; memory holds the defaults. */
    get notice(): string | undefined {
      const reset = [settingsReset && "settings", keysReset && "API key"].filter(Boolean);
      return reset.length ? `The saved speech ${reset.join(" and ")} file could not be read, so it was reset. Enter your settings again.` : undefined;
    },
    settings(): ListeningSettings { return structuredClone(settings); },
    key(provider: string): string | undefined { return keys[provider]; },
    hasKey(provider: string): boolean { return keys[provider] !== undefined; },
    saveSettings(next: ListeningSettings): ListeningSettings {
      const saved = writeSettings(next);
      settingsReset = false;
      return saved;
    },
    /** Refreshes the model snapshot. Not the learner re-entering settings, so the notice stays.
     * While the file is reset, the snapshot stays in memory and the file on disk stays
     * untouched until the learner's next save. */
    saveModelSnapshot(next: ListeningSettings): void {
      if (settingsReset) settings = structuredClone(next);
      else writeSettings(next);
    },
    saveKey(provider: string, apiKey: string): void {
      const next = { ...keys, [provider]: apiKey };
      writeJson(directory, credentialsFile, { version: 1, keys: next });
      keys = next;
      keysReset = false;
    },
    removeKey(provider: string): void {
      const next = { ...keys };
      delete next[provider];
      writeJson(directory, credentialsFile, { version: 1, keys: next });
      keys = next;
      keysReset = false;
    },
  };
}
