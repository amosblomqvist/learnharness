import { generationTimeoutMs, isLanguageTag, maxAudioBytes, SpeechError } from "./limits.ts";
import { isIdToken } from "../settings-shape.ts";
import { baseLanguage, type DialogueAudio, type DialogueRequest, type LineTiming, type LineTimings, type ModelInfo, type ProviderSettings, type SpeechAudio, type SynthesisRequest, type TtsProvider, type VoiceRef } from "./provider.ts";

const ROOT = "https://api.elevenlabs.io";
const API = `${ROOT}/v1`;
/** Voice list pages of 100; at most 3 pages are read, so the picker shows up to 300 voices. */
const VOICE_PAGE_SIZE = 100;
const MAX_VOICE_PAGES = 3;
/** The dialogue endpoint takes Eleven v3 and v4 models only. */
const DIALOGUE_MODEL_PREFIXES = ["eleven_v4", "eleven_v3"];
const OUTPUT_FORMAT = "mp3_44100_128";
const TIMEOUT_LIST_MS = 15_000;
/** ElevenLabs ignores language_code on this model and rejects it on some requests. */
const NO_LANGUAGE_CODE_MODELS = new Set(["eleven_multilingual_v2"]);

/** Bounded binary reader: do not trust Content-Length alone. */
async function readBody(response: Response, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  if (!response.body) throw new SpeechError("invalid_audio", "The speech service returned no audio. Try again.");
  const tooLarge = () => new SpeechError("invalid_audio", "The generated audio is too large.");
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body.cancel().catch(() => {});
    throw tooLarge();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw tooLarge();
      chunks.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return body;
}

/** MP3 starts with an ID3 tag or an MPEG frame header. This also catches an
 * upstream JSON/HTML error mislabeled as audio/mpeg. */
function checkMp3(audio: Uint8Array): Uint8Array {
  const id3 = audio.byteLength >= 10 && audio[0] === 0x49 && audio[1] === 0x44 && audio[2] === 0x33;
  const frame = audio.byteLength >= 4 && audio[0] === 0xff && (audio[1]! & 0xe0) === 0xe0;
  if (!id3 && !frame) throw new SpeechError("invalid_audio", "The speech service returned unusable audio. Try again.");
  return audio;
}

async function readAudio(response: Response, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  return checkMp3(await readBody(response, limit, signal));
}

/** Error replies are about 300 bytes; past this the status is not read and the HTTP code decides. */
const ERROR_REPLY_LIMIT = 64 * 1024;
/** Lists and lookups: the model list is about 50 KB. */
const JSON_REPLY_LIMIT = 2 * 1024 * 1024;

/** Bounded JSON reader: `unreadable` is thrown for a reply that is missing, too large or not JSON.
 * Cancellation (the signal) is rethrown as it is. */
async function readJson(response: Response, limit: number, signal: AbortSignal, unreadable: string): Promise<unknown> {
  let bytes: Uint8Array;
  try { bytes = await readBody(response, limit, signal); }
  catch (error) {
    if (signal.aborted) throw error;
    throw new SpeechError("provider_failed", unreadable);
  }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new SpeechError("provider_failed", unreadable); }
}

/** One timing per line: the earliest start and latest end of the segments ElevenLabs reports
 * for that line. A line with no usable segment gets null: the audio is still fine, only that
 * line can't be replayed on its own. A line never starts before the previous one. */
export function readLineTimings(segments: unknown, lineCount: number): LineTimings {
  const timings: (LineTiming | null)[] = Array.from({ length: lineCount }, () => null);
  const broken = new Set<number>();
  for (const item of Array.isArray(segments) ? segments : []) {
    if (!item || typeof item !== "object") continue;
    const segment = item as Record<string, unknown>;
    const index = segment.dialogue_input_index, start = segment.start_time_seconds, end = segment.end_time_seconds;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= lineCount) continue;
    if (typeof start !== "number" || typeof end !== "number" || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start) { broken.add(index); continue; }
    const known = timings[index];
    timings[index] = known ? { start: Math.min(known.start, start), end: Math.max(known.end, end) } : { start, end };
  }
  let previous = 0;
  return timings.map((timing, index) => {
    if (!timing || broken.has(index)) return null;
    // Lines can overlap slightly; a line never starts before the previous one.
    const start = Math.max(timing.start, previous);
    if (timing.end <= start) return null;
    previous = start;
    return { start, end: timing.end };
  });
}

/** The permission each call needs on a restricted ElevenLabs key, as the ElevenLabs dashboard names it. */
type KeyPermission = "Models: Read" | "Text to Speech" | "Voices: Read";

const MISSING_PERMISSION: Record<KeyPermission, string> = {
  "Models: Read": "This API key can't read your ElevenLabs model list. Edit the key in ElevenLabs and turn on \"Models: Read\", or create a new key with it.",
  "Text to Speech": "This API key can't generate speech. Edit the key in ElevenLabs and turn on \"Text to Speech\", or create a new key with it.",
  "Voices: Read": "This API key can't read your ElevenLabs voices. Edit the key in ElevenLabs and turn on \"Voices: Read\", or create a new key with it.",
};

/** The `detail.status` of an ElevenLabs JSON error reply, such as "quota_exceeded". */
async function replyStatus(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.headers.get("content-type")?.includes("json")) {
    void response.body?.cancel().catch(() => {});
    return undefined;
  }
  let body: unknown;
  try { body = await readJson(response, ERROR_REPLY_LIMIT, signal, "unreadable"); }
  catch (error) {
    if (signal.aborted) throw error;
    return undefined;
  }
  const detail = body && typeof body === "object" ? (body as Record<string, unknown>).detail : undefined;
  return detail && typeof detail === "object" ? (detail as Record<string, unknown>).status : undefined;
}

/** Reads the failure reply only for its status, because ElevenLabs reports a wrong key, a
 * missing key permission, a used-up quota and an unknown model as 400 or 401. The reply text is never shown. */
async function failure(response: Response, permission: KeyPermission, signal: AbortSignal): Promise<SpeechError> {
  let status: unknown;
  if (response.status === 400 || response.status === 401 || response.status === 403) status = await replyStatus(response, signal);
  else void response.body?.cancel().catch(() => {});
  return failureFor(response.status, status, permission);
}

/** Maps an HTTP status and the reply's `detail.status` to a readable error. */
function failureFor(httpStatus: number, status: unknown, permission: KeyPermission): SpeechError {
  if (status === "missing_permissions") return new SpeechError("auth_failed", MISSING_PERMISSION[permission], { missingPermission: permission });
  if (status === "quota_exceeded") return new SpeechError("quota_exceeded", "Your ElevenLabs credits are used up. Add credits or wait for your quota to reset, then try again.");
  if (status === "invalid_api_key") return statusError(401);
  // The saved model was withdrawn or renamed; the snapshot still names it.
  if (status === "model_not_found") return new SpeechError("model_unavailable", "ElevenLabs no longer offers the saved model. Open Language Learning settings, reload the model list and choose a model again.");
  return statusError(httpStatus);
}

function statusError(status: number): SpeechError {
  if (status === 402) return new SpeechError("payment_required", "ElevenLabs requires a paid plan for this voice or request. Use a voice available on your plan, or update your ElevenLabs subscription.");
  if (status === 401 || status === 403) return new SpeechError("auth_failed", "ElevenLabs rejected the API key. Check the key in Language Learning settings.");
  if (status === 404) return new SpeechError("voice_unavailable", "The ElevenLabs voice is unavailable. Check the Voice ID in Language Learning settings.");
  if (status === 429) return new SpeechError("rate_limited", "ElevenLabs is rate-limiting requests. Wait a moment and try again.");
  return new SpeechError("provider_failed", "ElevenLabs could not generate this audio. Check your account or try again.");
}

function readModels(value: unknown): ModelInfo[] {
  if (!Array.isArray(value)) throw new SpeechError("provider_failed", "ElevenLabs returned an unreadable model list.");
  const models: ModelInfo[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const model = item as Record<string, unknown>;
    if (model.can_do_text_to_speech !== true || model.requires_alpha_access === true) continue;
    if (!isIdToken(model.model_id)) continue;
    const maxTextLength = model.maximum_text_length_per_request;
    if (typeof maxTextLength !== "number" || !Number.isSafeInteger(maxTextLength) || maxTextLength < 1) continue;
    const languages = Array.isArray(model.languages)
      ? [...new Set(model.languages.flatMap(language => {
        const id = language && typeof language === "object" ? (language as Record<string, unknown>).language_id : undefined;
        return typeof id === "string" && isLanguageTag(id) ? [baseLanguage(id)] : [];
      }))].sort()
      : [];
    models.push({ id: model.model_id, label: typeof model.name === "string" && model.name.trim() ? model.name : model.model_id, maxTextLength, languages });
  }
  return models;
}

function readVoice(value: unknown): VoiceRef | undefined {
  if (!value || typeof value !== "object") return undefined;
  const voice = value as Record<string, unknown>;
  if (typeof voice.voice_id !== "string" || !isIdToken(voice.voice_id.trim())) return undefined;
  const ref: VoiceRef = { voiceId: voice.voice_id.trim() };
  if (typeof voice.name === "string" && voice.name.trim()) ref.name = voice.name.trim();
  if (voice.labels && typeof voice.labels === "object" && !Array.isArray(voice.labels)) {
    const labels = Object.entries(voice.labels as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "");
    if (labels.length) ref.labels = Object.fromEntries(labels);
  }
  return ref;
}

/** No automatic retries: a failed connection may already have been billed. */
export function createElevenLabsProvider(options: { fetch?: typeof fetch; timeoutMs?: (text: string) => number } = {}): TtsProvider {
  const fetcher = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const timeoutFor = options.timeoutMs ?? generationTimeoutMs;

  /** `outer` is the plugin's lifetime: when it ends, the request is cancelled and its reason rethrown. */
  async function withTimeout<T>(ms: number, work: (signal: AbortSignal) => Promise<T>, outer?: AbortSignal): Promise<T> {
    outer?.throwIfAborted();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel: (() => void) | undefined;
    const stopped = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new SpeechError("timeout", "Speech generation took too long. Try again."));
      }, ms);
      if (outer) {
        cancel = () => { controller.abort(outer.reason); reject(outer.reason); };
        outer.addEventListener("abort", cancel, { once: true });
      }
    });
    try {
      return await Promise.race([work(controller.signal), stopped]);
    } catch (error) {
      if (outer?.aborted) throw outer.reason;
      if (error instanceof SpeechError) throw error;
      if (controller.signal.aborted) throw new SpeechError("timeout", "Speech generation took too long. Try again.");
      throw new SpeechError("provider_failed", "Could not reach ElevenLabs. Check your connection and try again.");
    } finally {
      clearTimeout(timer);
      if (cancel) outer?.removeEventListener("abort", cancel);
    }
  }

  return {
    id: "elevenlabs",
    label: "ElevenLabs",
    preferredDefaultModel: "eleven_flash_v2_5",
    preferredDialogueModel: "eleven_v4",
    isDialogueModel(model: ModelInfo) {
      // The dialogue endpoint rejects eleven_v3_conversational (400 invalid_argument, checked live),
      // so conversational variants are not offered for dialogues.
      if (model.id.split("_").includes("conversational")) return false;
      return DIALOGUE_MODEL_PREFIXES.some(prefix => model.id === prefix || model.id.startsWith(`${prefix}_`));
    },
    isReady(settings: ProviderSettings, hasKey: boolean) {
      return hasKey && settings.voiceId.trim() !== "" && settings.model?.id === settings.modelId;
    },
    validateKeyShape(key: string) {
      if (!key) return "Enter an API key.";
      if (/\s/.test(key)) return "API keys contain no spaces or line breaks.";
      if (!/^[\x21-\x7e]+$/.test(key)) return "API keys contain only plain letters, digits and symbols.";
      if (key.length < 20 || key.length > 200) return "That does not look like an ElevenLabs API key.";
      return undefined;
    },
    listModels(apiKey: string, lifetime?: AbortSignal) {
      return withTimeout(TIMEOUT_LIST_MS, async signal => {
        const response = await fetcher(`${API}/models`, { headers: { "xi-api-key": apiKey, Accept: "application/json" }, signal, redirect: "error" });
        if (!response.ok) throw await failure(response, "Models: Read", signal);
        return readModels(await readJson(response, JSON_REPLY_LIMIT, signal, "ElevenLabs returned an unreadable model list."));
      }, lifetime);
    },
    listVoices(apiKey: string, lifetime?: AbortSignal) {
      return withTimeout(TIMEOUT_LIST_MS * MAX_VOICE_PAGES, async signal => {
        const voices: VoiceRef[] = [];
        let token: string | undefined;
        for (let page = 0; page < MAX_VOICE_PAGES; page++) {
          const query = new URLSearchParams({ page_size: String(VOICE_PAGE_SIZE), ...(token ? { next_page_token: token } : {}) });
          const response = await fetcher(`${ROOT}/v2/voices?${query}`, { headers: { "xi-api-key": apiKey, Accept: "application/json" }, signal, redirect: "error" });
          if (!response.ok) throw await failure(response, "Voices: Read", signal);
          const body = await readJson(response, JSON_REPLY_LIMIT, signal, "ElevenLabs returned an unreadable voice list.");
          const record = body && typeof body === "object" ? body as Record<string, unknown> : {};
          if (!Array.isArray(record.voices)) throw new SpeechError("provider_failed", "ElevenLabs returned an unreadable voice list.");
          for (const item of record.voices) {
            const voice = readVoice(item);
            if (voice && !voices.some(existing => existing.voiceId === voice.voiceId)) voices.push(voice);
          }
          token = record.has_more === true && typeof record.next_page_token === "string" && record.next_page_token ? record.next_page_token : undefined;
          if (!token) break;
        }
        return voices.sort((a, b) => (a.name ?? a.voiceId).localeCompare(b.name ?? b.voiceId));
      }, lifetime);
    },
    getVoice(apiKey: string, voiceId: string, lifetime?: AbortSignal) {
      return withTimeout(TIMEOUT_LIST_MS, async signal => {
        const response = await fetcher(`${API}/voices/${encodeURIComponent(voiceId)}`, { headers: { "xi-api-key": apiKey, Accept: "application/json" }, signal, redirect: "error" });
        if (response.status === 404 || response.status === 400) {
          // An unknown voice comes back as 400 or 404; a 400 can also be a wrong key or a used-up quota.
          const status = await replyStatus(response, signal);
          // A typo and a Voice Library voice not yet in My Voices get the same 400 reply; speech with
          // the library voice still works, so the message covers both.
          if (response.status === 404 || status === "voice_not_found") throw new SpeechError("voice_not_found", "ElevenLabs can't find this voice in your account. If it's from the Voice Library, add it to My Voices in ElevenLabs first, then paste the ID again. Otherwise, check that you copied the whole Voice ID.");
          throw failureFor(response.status, status, "Voices: Read");
        }
        if (!response.ok) throw await failure(response, "Voices: Read", signal);
        const voice = readVoice(await readJson(response, JSON_REPLY_LIMIT, signal, "ElevenLabs returned unreadable voice details."));
        if (!voice) throw new SpeechError("provider_failed", "ElevenLabs returned unreadable voice details.");
        return voice;
      }, lifetime);
    },
    synthesize({ text, language, voiceId, model, apiKey, lifetime }: SynthesisRequest): Promise<SpeechAudio> {
      return withTimeout(timeoutFor(text), async signal => {
        const response = await fetcher(`${API}/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${OUTPUT_FORMAT}`, {
          method: "POST",
          headers: { "xi-api-key": apiKey, "Content-Type": "application/json", Accept: "audio/mpeg" },
          body: JSON.stringify({ text, model_id: model.id, ...(language === undefined || NO_LANGUAGE_CODE_MODELS.has(model.id) ? {} : { language_code: language }) }),
          signal,
          redirect: "error",
        });
        if (!response.ok) throw await failure(response, "Text to Speech", signal);
        const mimeType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
        if (mimeType !== "audio/mpeg" && mimeType !== "audio/mp3") {
          void response.body?.cancel().catch(() => {});
          throw new SpeechError("invalid_audio", "The speech service returned an unsupported audio format.");
        }
        return { audio: await readAudio(response, maxAudioBytes(text), signal), mimeType: "audio/mpeg" };
      }, lifetime);
    },
    synthesizeDialogue({ lines, language, model, apiKey, lifetime }: DialogueRequest): Promise<DialogueAudio> {
      const text = lines.map(line => line.text).join("\n");
      return withTimeout(timeoutFor(text), async signal => {
        const response = await fetcher(`${API}/text-to-dialogue/with-timestamps?output_format=${OUTPUT_FORMAT}`, {
          method: "POST",
          headers: { "xi-api-key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ inputs: lines.map(line => ({ text: line.text, voice_id: line.voiceId })), model_id: model.id, language_code: language }),
          signal,
          redirect: "error",
        });
        if (!response.ok) {
          const error = await failure(response, "Text to Speech", signal);
          throw error.code === "voice_unavailable"
            ? new SpeechError("voice_unavailable", "One of the dialogue voices is unavailable. Check the voices in Language Learning settings.")
            : error;
        }
        const limit = maxAudioBytes(text);
        // Base64 audio plus per-character timings; the JSON is bounded before it is parsed.
        const body = await readBody(response, Math.ceil(limit * 4 / 3) + 2 * 1024 * 1024, signal);
        let parsed: unknown;
        try { parsed = JSON.parse(new TextDecoder().decode(body)); }
        catch { throw new SpeechError("invalid_audio", "The speech service returned unusable audio. Try again."); }
        const record = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
        if (typeof record.audio_base64 !== "string" || !record.audio_base64) throw new SpeechError("invalid_audio", "The speech service returned no audio. Try again.");
        const audio = new Uint8Array(Buffer.from(record.audio_base64, "base64"));
        if (audio.byteLength > limit) throw new SpeechError("invalid_audio", "The generated audio is too large.");
        return { audio: checkMp3(audio), mimeType: "audio/mpeg", segments: readLineTimings(record.voice_segments, lines.length) };
      }, lifetime);
    },
  };
}
