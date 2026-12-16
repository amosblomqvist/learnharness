export const DICTATION_ENGINES = [
	{ id: "deepgram", label: "Deepgram", keyId: "DEEPGRAM_API_KEY" },
	{ id: "parakeet", label: "Parakeet (on-device)" },
	{ id: "custom", label: "Custom transcription server" },
	{ id: "openai", label: "OpenAI", keyId: "OPENAI_API_KEY" },
	{ id: "groq", label: "Groq", keyId: "GROQ_API_KEY" },
] as const;
export type DictationEngineId = (typeof DICTATION_ENGINES)[number]["id"];
export function isDictationEngineId(value: unknown): value is DictationEngineId {
	return DICTATION_ENGINES.some(engine => engine.id === value);
}
export const GROQ_DICTATION_MODELS = ["whisper-large-v3-turbo", "whisper-large-v3"] as const;
export type GroqDictationModel = (typeof GROQ_DICTATION_MODELS)[number];
export function isGroqDictationModel(value: unknown): value is GroqDictationModel {
	return GROQ_DICTATION_MODELS.some(model => model === value);
}
export const DICTATION_SAMPLE_RATE = 16000;
/** Batch engines buffer at most ten minutes of mono s16le audio. */
export const DICTATION_MAX_PCM_BYTES = 10 * 60 * DICTATION_SAMPLE_RATE * 2;

/** Preserve configured legacy Deepgram setups without picking a cloud
 * engine for a new learner. Other API keys never select dictation. */
export function selectedDictationEngine(engine: DictationEngine | undefined, deepgramKeyPresent: boolean): DictationEngine | null {
	return engine ?? (deepgramKeyPresent ? "deepgram" : null);
}

/** Nova-3 monolingual language codes, including documented locale aliases.
 * Source: https://developers.deepgram.com/docs/models-languages-overview
 * Multilingual is a separate mode; its supported language set differs.
 */
const NOVA_3_LANGUAGES = [
	["Afrikaans", ["af", "af-ZA"]],
	["Arabic", ["ar", "ar-AE", "ar-SA", "ar-QA", "ar-KW", "ar-SY", "ar-LB", "ar-PS", "ar-JO", "ar-EG", "ar-SD", "ar-TD", "ar-MA", "ar-DZ", "ar-TN", "ar-IQ", "ar-IR"]],
	["Armenian", ["hy"]],
	["Assamese", ["as", "as-IN"]],
	["Belarusian", ["be"]],
	["Bengali", ["bn"]],
	["Bosnian", ["bs"]],
	["Bulgarian", ["bg"]],
	["Catalan", ["ca"]],
	["Chinese (Cantonese, Traditional)", ["zh-HK"]],
	["Chinese (Mandarin, Simplified)", ["zh", "zh-CN", "zh-Hans"]],
	["Chinese (Mandarin, Traditional)", ["zh-TW", "zh-Hant"]],
	["Croatian", ["hr"]],
	["Czech", ["cs", "cs-CZ"]],
	["Danish", ["da", "da-DK"]],
	["Dutch", ["nl"]],
	["English", ["en", "en-US", "en-AU", "en-GB", "en-IN", "en-NZ"]],
	["Estonian", ["et"]],
	["Finnish", ["fi"]],
	["Flemish", ["nl-BE"]],
	["French", ["fr", "fr-CA"]],
	["Georgian", ["ka", "ka-GE"]],
	["German", ["de"]],
	["German (Switzerland)", ["de-CH"]],
	["Greek", ["el"]],
	["Gujarati", ["gu", "gu-IN"]],
	["Hebrew", ["he"]],
	["Hindi", ["hi"]],
	["Hungarian", ["hu"]],
	["Indonesian", ["id"]],
	["Italian", ["it"]],
	["Japanese", ["ja"]],
	["Kannada", ["kn"]],
	["Kazakh", ["kk", "kk-KZ"]],
	["Korean", ["ko", "ko-KR"]],
	["Latvian", ["lv"]],
	["Lithuanian", ["lt"]],
	["Macedonian", ["mk"]],
	["Malay", ["ms"]],
	["Marathi", ["mr"]],
	["Mongolian", ["mn"]],
	["Nepali", ["ne"]],
	["Norwegian", ["no"]],
	["Pashto", ["ps", "ps-AF"]],
	["Persian", ["fa"]],
	["Polish", ["pl"]],
	["Portuguese", ["pt", "pt-BR", "pt-PT"]],
	["Punjabi", ["pa", "pa-IN"]],
	["Romanian", ["ro"]],
	["Russian", ["ru"]],
	["Serbian", ["sr"]],
	["Slovak", ["sk"]],
	["Slovenian", ["sl"]],
	["Spanish", ["es", "es-419"]],
	["Swedish", ["sv", "sv-SE"]],
	["Tagalog", ["tl"]],
	["Tamil", ["ta"]],
	["Telugu", ["te"]],
	["Thai", ["th", "th-TH"]],
	["Turkish", ["tr", "tr-TR"]],
	["Ukrainian", ["uk"]],
	["Urdu", ["ur"]],
	["Vietnamese", ["vi"]],
] as const;

export type DictationLanguage = "multi" | (typeof NOVA_3_LANGUAGES)[number][1][number];

export const DICTATION_LANGUAGES: readonly { code: DictationLanguage; label: string }[] = [
	{ code: "multi", label: "Multilingual" },
	...NOVA_3_LANGUAGES.flatMap(([name, codes]) =>
		codes.map((code, i) => ({ code, label: i === 0 ? name : `${name} (${code})` })),
	).sort((a, b) => a.label.localeCompare(b.label, "en")),
];

/** Batch HTTP engines send a single ISO 639-1 hint, or omit the hint for
 * automatic detection. Regional language/script choices are Deepgram-only;
 * these are generic hints, not a guarantee of every model's capabilities.
 * https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create
 * https://console.groq.com/docs/api-reference
 *
 * Keep the persisted language vocabulary unchanged: choosing another engine
 * must not rewrite a saved Deepgram locale. The picker and HTTP request
 * instead use the same projection into the effective hint. */
export function batchDictationLanguageHint(language: DictationLanguage): DictationLanguage | undefined {
	if (language === "multi") return undefined;
	// Every saved locale alias has its base language in the shared catalog.
	return language.split("-")[0] as DictationLanguage;
}

export const BATCH_DICTATION_LANGUAGES: typeof DICTATION_LANGUAGES = [
	{ code: "multi", label: "Automatic (detect language)" },
	...DICTATION_LANGUAGES.filter(({ code }) => code !== "multi" && code === batchDictationLanguageHint(code))
		.map((item) => item.code === "zh" ? { ...item, label: "Chinese" } : item)
		.sort((a, b) => a.label.localeCompare(b.label, "en")),
];

export function isDictationLanguage(value: unknown): value is DictationLanguage {
	return DICTATION_LANGUAGES.some(({ code }) => code === value);
}

/** Only language varies. Keep the owner's tuned streaming parameters. */
export function deepgramListenUrl(language: DictationLanguage): string {
	return "wss://api.deepgram.com/v1/listen" +
		"?model=nova-3&encoding=linear16&sample_rate=16000&channels=1" +
		"&smart_format=true&punctuate=true&endpointing=300" +
		`&language=${encodeURIComponent(language)}`;
}

/** A plugin-supplied capture engine, selectable in place of the built-in cloud
 * engine. The host owns the microphone, the meter, the deferred transcript
 * buffer and the settings preference; the engine owns exactly the transport
 * from prepared PCM to committed text. */
export interface PluginDictationEngine {
	/** Stable id stored in DictationSettings.engine; must not collide with
	 * "deepgram" or with another registered engine. */
	id: string;
	/** Selection label in Settings. */
	label: string;
	/** Dictation language codes this engine can transcribe. A language outside
	 * this set cannot select the engine; the host refuses before capture. */
	languages: readonly string[];
	/** Whether this language can start right now, awaited before the
	 * microphone opens. Missing preparation belongs here: download a model,
	 * then resolve `ready: true`. Resolve `ready: false` only for a condition
	 * a retry cannot clear, because the host refuses the recording and shows
	 * `detail`. Abort `signal` when the learner cancels the start. Absent
	 * means always ready. */
	ready?(language: string, options: { signal: AbortSignal }): Promise<{ ready: true } | { ready: false; detail: string }>;
	/** Open one streaming session. Rejects to surface a start failure; the
	 * host treats a rejected open like a failed connection. */
	open(options: PluginDictationOpenOptions): Promise<PluginDictationSession>;
}

export interface PluginDictationOpenOptions {
	language: string;
	/** Committed transcript text, in order. The host buffers it and flushes
	 * once when the dictation ends; the engine never writes to an input. */
	onTranscript(text: string): void;
	/** Terminal transport failure. The host keeps the current run alive only
	 * until finish()/cancel() settles. */
	onError(error: Error): void;
	/** The transport closed on its own after the last commit. */
	onClose(): void;
	/** Aborted when the host tears the run down; the engine must release
	 * everything it opened and stop calling the callbacks. */
	signal: AbortSignal;
}

export interface PluginDictationSession {
	/** One capture frame: linear16 mono 16 kHz, exactly as the capture worklet
	 * emits it. The engine converts to its own sample format. */
	push(frame: ArrayBuffer): void;
	/** Stop accepting audio, flush the tail, and resolve when no further
	 * onTranscript can arrive. */
	finish(): Promise<void>;
	/** Abort and discard buffered speech. */
	cancel(): void;
}

/** "deepgram" is the built-in cloud engine; any other value names a
 * frontend-registered plugin engine. Kept as an open string rather than a
 * fixed union so a record written by an installed plugin survives a downgrade
 * and a plugin id needs no app release to exist. */
export type DictationEngine = "deepgram" | (string & {});

/** The built-in cloud engine's id. Every other engine id belongs to a plugin. */
export const BUILTIN_DICTATION_ENGINE = "deepgram";

/** Engine ids are stored in settings and compared across app versions, so the
 * shape is constrained rather than free text. */
export function isDictationEngine(value: unknown): value is DictationEngine {
	return typeof value === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}
