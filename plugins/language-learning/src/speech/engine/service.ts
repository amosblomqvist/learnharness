import { createHash } from "node:crypto";
import type { SpeechCache } from "./cache.ts";
import { codePointLength, dialogueLength, dialogueLimit, isLanguageTag, MAX_CONCURRENT_GENERATIONS, MAX_DIALOGUE_LINES, normalizeSpokenText, SpeechError, spokenTextProblem } from "./limits.ts";
import { voiceIdProblem } from "../settings-shape.ts";
import { baseLanguage, type DialogueAudio, type ModelInfo, type SpeechAudio, type TtsProvider } from "./provider.ts";

export type SpeechResult = SpeechAudio & { cache: "hit" | "miss"; warning?: string };
export type DialogueResult = DialogueAudio & { cache: "hit" | "miss"; warning?: string };
export interface SpeechSelection {
  provider: TtsProvider;
  voiceId: string;
  modelId: string;
  model?: ModelInfo;
  /** The voice per base language code; a language without one takes `voiceId`. */
  languageVoices?: Record<string, { voiceId: string }>;
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

/** The cache marker for a request without a language (Read aloud). No language tag can be
 * "auto" (base codes have 2–3 letters), so these clips never collide with any language's. */
const AUTO_LANGUAGE = "auto";

/** Any change of provider, model, voice, language or text produces different audio. */
export function speechCacheKey(identity: { provider: string; modelId: string; voiceId: string; language?: string; text: string }): string {
  return createHash("sha256").update(canonical({ ...identity, language: identity.language ?? AUTO_LANGUAGE, normalization: 1 })).digest("hex");
}

/** `regenerate: true` asks for a new take of the same audio; it is either true or absent. */
function readRegenerate(value: unknown): { regenerate?: true } | undefined {
  if (value === undefined) return {};
  return value === true ? { regenerate: true } : undefined;
}

/** A regenerate request never joins a normal one, which could hand back the old clip. Two
 * regenerate requests for the same audio still share one generation. */
const joinIdentity = (identity: string, regenerate: true | undefined) => regenerate ? `${identity}:regenerate` : identity;

/**
 * A regenerate and a normal generation of the same audio can run at once. The new take must
 * win the cache, so a normal generation skips its save if a regenerate saved a newer take
 * after it began. A normal save that comes while a regenerate's save is still being written
 * waits for that write first, so it can't land last. A regenerate that failed (or whose save
 * failed) costs the normal save nothing; one still generating wins by writing last. One count
 * per regenerated key, kept while the plugin runs (one small number per saved take).
 */
function createTakeLedger() {
  const saved = new Map<string, number>();
  /** A regenerate's save being written, with its count update. */
  const writing = new Map<string, Promise<void>>();
  const count = (identity: string) => saved.get(identity) ?? 0;
  return {
    /** Call as generation begins; returns how to save its result. */
    begin(identity: string, regenerate: true | undefined): (put: () => Promise<void>) => Promise<void> {
      const seen = count(identity);
      return async put => {
        if (regenerate) {
          const write = put().then(() => { saved.set(identity, count(identity) + 1); });
          writing.set(identity, write);
          try { await write; }
          finally { if (writing.get(identity) === write) writing.delete(identity); }
          return;
        }
        await writing.get(identity)?.catch(() => {});
        if (count(identity) !== seen) return;
        await put();
      };
    },
  };
}

/** `language` is optional: Read aloud sends none, and the provider then detects it. `voiceId` is optional too: the
 * correction scene's reply is spoken in the learner's voice of that scene; without it the listening voice speaks. */
export function parseSpeechRequest(input: unknown): { text: string; language?: string; voiceId?: string; regenerate?: true } {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new SpeechError("invalid_request", "The audio request was invalid.");
  const { text, language, voiceId, regenerate } = input as Record<string, unknown>;
  const flag = readRegenerate(regenerate);
  if (typeof text !== "string" || (language !== undefined && (typeof language !== "string" || !isLanguageTag(language))) || (voiceId !== undefined && voiceIdProblem(voiceId)) || !flag) {
    throw new SpeechError("invalid_request", "The audio request was invalid.");
  }
  const problem = spokenTextProblem(text);
  if (problem) throw new SpeechError("invalid_request", problem);
  // Providers take the base code ("pt" for "pt-BR"); the same code also keys the cache.
  return { text: normalizeSpokenText(text), ...(language === undefined ? {} : { language: baseLanguage(language) }), ...(voiceId === undefined ? {} : { voiceId: (voiceId as string).trim() }), ...flag };
}

/**
 * Joins identical requests and bounds distinct generations. One runner is shared by the
 * listening and dialogue services, so the concurrency limit covers both kinds of audio.
 */
export function createGenerationRunner(maxConcurrent = MAX_CONCURRENT_GENERATIONS) {
  const pending = new Map<string, Promise<unknown>>();
  let generating = 0;
  return {
    /** Callers with the same identity share one result. */
    join<T>(identity: string, work: () => Promise<T>): Promise<T> {
      const existing = pending.get(identity);
      if (existing) return existing as Promise<T>;
      // Defer work so the map owns the request before any await completes.
      const request = Promise.resolve().then(work);
      pending.set(identity, request);
      const settle = () => { if (pending.get(identity) === request) pending.delete(identity); };
      request.then(settle, settle);
      return request;
    },
    /** Runs one provider generation, or refuses when the limit is reached. */
    async generate<T>(work: () => Promise<T>): Promise<T> {
      if (generating >= maxConcurrent) throw new SpeechError("busy", "Speech generation is busy. Try again shortly.");
      generating++;
      try { return await work(); }
      finally { generating--; }
    },
  };
}
export type GenerationRunner = ReturnType<typeof createGenerationRunner>;

/** Cached audio plays without a key; generation is deduplicated and bounded. A regenerate
 * request skips the cache and saves its new take under the same key, replacing the old one.
 * A normal request that started before that save may still return the old clip, but never
 * saves over the new take. */
export function createSpeechService({ cache, selection, key, maxConcurrent = MAX_CONCURRENT_GENERATIONS, runner = createGenerationRunner(maxConcurrent), lifetime }: {
  cache: SpeechCache;
  selection: () => SpeechSelection;
  key: (providerId: string) => string | undefined;
  maxConcurrent?: number;
  runner?: GenerationRunner;
  /** Ends with the plugin; generation still running is cancelled. */
  lifetime?: AbortSignal;
}) {
  const takes = createTakeLedger();
  async function speech(input: unknown): Promise<SpeechResult>;
  async function speech(input: unknown, peek: true): Promise<SpeechResult | null>;
  async function speech(input: unknown, peek = false): Promise<SpeechResult | null> {
    const request = parseSpeechRequest(input);
    const { text, language, regenerate } = request;
    const { provider, modelId, model, languageVoices, ...selected } = selection();
    // A voice named in the request wins (a scene's reply), then the language's own voice, then the listening voice.
    const voiceId = request.voiceId ?? (language !== undefined && languageVoices && Object.hasOwn(languageVoices, language) ? languageVoices[language]!.voiceId : undefined) ?? selected.voiceId;
    if (!voiceId.trim() || !model || model.id !== modelId) throw new SpeechError("not_ready", "Text-to-speech is not set up yet. Choose a voice and model in Language Learning settings.");
    if (codePointLength(text) > model.maxTextLength) throw new SpeechError("text_too_long", `The spoken text is longer than ${model.label} accepts (${model.maxTextLength.toLocaleString("en-US")} characters).`);
    const identity = speechCacheKey({ provider: provider.id, modelId, voiceId, language, text });
    // Never enter the generation runner for a preview, even if a generation is already in flight for this key.
    if (peek) {
      const saved = await cache.get(identity, { peek: true });
      return saved ? { ...saved, cache: "hit" } : null;
    }
    return runner.join(joinIdentity(identity, regenerate), async (): Promise<SpeechResult> => {
      let warning: string | undefined;
      if (!regenerate) {
        try { const saved = await cache.get(identity); if (saved) return { ...saved, cache: "hit" }; }
        catch { warning = "Audio cache is unavailable; replay in this window still works."; }
      }
      // Same rule as pose-time validation; it sits after the cache so saved audio still plays.
      // Without a language (Read aloud) there is nothing to check.
      if (language !== undefined && !model.languages.includes(language)) throw new SpeechError("unsupported_language", `${model.label} doesn't support this language (${language}). Choose another model in Language Learning settings.`);
      const apiKey = key(provider.id);
      if (!apiKey) throw new SpeechError("key_missing", `Add your ${provider.label} API key in Language Learning settings.`);
      const save = takes.begin(identity, regenerate);
      const result = await runner.generate(() => provider.synthesize({ text, ...(language === undefined ? {} : { language }), voiceId, model, apiKey, ...(lifetime ? { lifetime } : {}) }));
      try { await save(() => cache.put(identity, result.audio, result.mimeType)); }
      catch { warning = "Audio could not be saved; replay in this window still works."; }
      return { ...result, cache: "miss", ...(warning ? { warning } : {}) };
    });
  }
  return speech;
}

export interface DialogueSelection {
  provider: TtsProvider;
  /** The dialogue model; it must be an Eleven v3 or v4 model with a matching snapshot. */
  modelId: string;
  model?: ModelInfo;
}
export type DialogueLines = { text: string; voiceId: string }[];

/** Dialogue keys carry a kind, so they never collide with single-voice keys (which stay as in v0.1.0). */
export function dialogueCacheKey(identity: { provider: string; modelId: string; language: string; lines: DialogueLines }): string {
  return createHash("sha256").update(canonical({ kind: "dialogue", ...identity, normalization: 1 })).digest("hex");
}

export function parseDialogueRequest(input: unknown): { lines: DialogueLines; language: string; regenerate?: true } {
  const invalid = () => new SpeechError("invalid_request", "The dialogue audio request was invalid.");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid();
  const { lines, language, regenerate } = input as Record<string, unknown>;
  const flag = readRegenerate(regenerate);
  if (!flag || typeof language !== "string" || !isLanguageTag(language) || !Array.isArray(lines) || lines.length < 2 || lines.length > MAX_DIALOGUE_LINES) throw invalid();
  const parsed = lines.map(line => {
    if (!line || typeof line !== "object") throw invalid();
    const { text, voiceId } = line as Record<string, unknown>;
    if (typeof text !== "string" || voiceIdProblem(voiceId)) throw invalid();
    const problem = spokenTextProblem(text);
    if (problem) throw new SpeechError("invalid_request", problem);
    return { text: normalizeSpokenText(text), voiceId: (voiceId as string).trim() };
  });
  return { lines: parsed, language: baseLanguage(language), ...flag };
}

/** Like the single-voice service: cached dialogues play without a key; generation is deduplicated
 * and bounded, and a regenerate request replaces the saved clip and its line timings. Voices come
 * from the request (they are saved in the question), not from settings. */
export function createDialogueService({ cache, selection, key, maxConcurrent = MAX_CONCURRENT_GENERATIONS, runner = createGenerationRunner(maxConcurrent), lifetime }: {
  cache: SpeechCache;
  selection: () => DialogueSelection;
  key: (providerId: string) => string | undefined;
  maxConcurrent?: number;
  runner?: GenerationRunner;
  /** Ends with the plugin; generation still running is cancelled. */
  lifetime?: AbortSignal;
}) {
  const takes = createTakeLedger();
  async function dialogue(input: unknown): Promise<DialogueResult>;
  async function dialogue(input: unknown, peek: true): Promise<DialogueResult | null>;
  async function dialogue(input: unknown, peek = false): Promise<DialogueResult | null> {
    const { lines, language, regenerate } = parseDialogueRequest(input);
    const { provider, modelId, model } = selection();
    if (!model || model.id !== modelId || !provider.isDialogueModel(model)) throw new SpeechError("not_ready", "Dialogue questions are not set up yet. Choose an Eleven v3 or v4 model in Language Learning settings.");
    const length = dialogueLength(lines);
    const limit = dialogueLimit(model);
    if (length > limit) throw new SpeechError("text_too_long", `The dialogue is longer than ${model.label} accepts in one request (${limit.toLocaleString("en-US")} characters).`);
    const identity = dialogueCacheKey({ provider: provider.id, modelId, language, lines });
    const read = async (options?: { peek: true }): Promise<DialogueResult | null> => {
      const saved = await cache.get(identity, options);
      // A clip without matching line timings can't replay single lines; treat it as missing.
      return saved?.segments?.length === lines.length ? { audio: saved.audio, mimeType: saved.mimeType, segments: saved.segments, cache: "hit" } : null;
    };
    if (peek) return read({ peek: true });
    return runner.join(joinIdentity(identity, regenerate), async (): Promise<DialogueResult> => {
      let warning: string | undefined;
      if (!regenerate) {
        try { const saved = await read(); if (saved) return saved; }
        catch { warning = "Audio cache is unavailable; replay in this window still works."; }
      }
      // Same rule as pose-time validation; it sits after the cache so saved dialogues still play.
      if (!model.languages.includes(language)) throw new SpeechError("unsupported_language", `${model.label} doesn't support this language (${language}). Choose another dialogue model in Language Learning settings.`);
      const apiKey = key(provider.id);
      if (!apiKey) throw new SpeechError("key_missing", `Add your ${provider.label} API key in Language Learning settings.`);
      const save = takes.begin(identity, regenerate);
      const result = await runner.generate(() => provider.synthesizeDialogue({ lines, language, model, apiKey, ...(lifetime ? { lifetime } : {}) }));
      try { await save(() => cache.put(identity, result.audio, result.mimeType, result.segments)); }
      catch { warning = "Audio could not be saved; replay in this window still works."; }
      return { ...result, cache: "miss", ...(warning ? { warning } : {}) };
    });
  }
  return dialogue;
}
