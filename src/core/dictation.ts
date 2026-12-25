export const DICTATION_ENGINES = [
	{ id: "deepgram", label: "Deepgram", keyId: "DEEPGRAM_API_KEY" },
	{ id: "parakeet", label: "Parakeet (on-device)" },
	{ id: "apple", label: "Apple Speech (on-device)" },
	{ id: "custom", label: "Custom transcription server" },
	{ id: "openai", label: "OpenAI", keyId: "OPENAI_API_KEY" },
	{ id: "groq", label: "Groq", keyId: "GROQ_API_KEY" },
] as const;
export type DictationEngineId = (typeof DICTATION_ENGINES)[number]["id"];
export function isDictationEngineId(value: unknown): value is DictationEngineId {
	return DICTATION_ENGINES.some(engine => engine.id === value);
}
/** A language Apple's on-device recognizer (macOS 26+) supports on this Mac.
 * `id` is Apple's locale identifier (en_US); `installed` means macOS has its model. */
export interface AppleSpeechLocale {
	id: string;
	label: string;
	installed: boolean;
}

/** The chosen language's model, which macOS downloads and owns. */
export type AppleSpeechModelState =
	| { state: "missing"; error?: string }
	| { state: "downloading"; fraction: number }
	| { state: "ready" };

/** GET /api/stt/apple. Unavailable where the server can't run Apple's
 * recognizer (not macOS 26+, or no helper); otherwise the language in use
 * (the saved one, else the Mac's) and its model. */
export type AppleSpeechStatus =
	| { available: false }
	| (AppleSpeechModelState & { available: true; locale: string; label: string; locales: AppleSpeechLocale[] });

/** Apple locale identifiers: letters, digits, "_" and "-" (en_US, zh-Hant_TW). */
export function isAppleLocaleId(value: unknown): value is string {
	return typeof value === "string" && /^[A-Za-z]{2,3}(?:[_-][A-Za-z0-9]{2,8}){0,3}$/.test(value);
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
export function selectedDictationEngine(engine: DictationEngineId | undefined, deepgramKeyPresent: boolean): DictationEngineId | null {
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
