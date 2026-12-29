/** Text-to-speech provider seam. Only ElevenLabs ships; others plug in here. */

export interface SpeechAudio {
  audio: Uint8Array;
  mimeType: string;
}

/** What the plugin remembers about a model, so startup and validation need no network. */
export interface ModelInfo {
  id: string;
  label: string;
  /** Longest spoken text the model accepts per request, in characters. */
  maxTextLength: number;
  /** Lowercase base language codes the model speaks, such as "en" or "zh". */
  languages: string[];
}

/** A voice the learner chose, with the details the voices API returned when it could be read. */
export interface VoiceRef {
  voiceId: string;
  name?: string;
  /** Descriptive labels such as gender, age, accent, language or use_case. */
  labels?: Record<string, string>;
}

/** Provider-relevant settings. The key is passed separately and never leaves the backend. */
export interface ProviderSettings {
  voiceId: string;
  modelId: string;
  model?: ModelInfo;
}

/** Where one dialogue line sits in the dialogue audio, in seconds. */
export interface LineTiming {
  start: number;
  end: number;
}

/** One entry per line, in line order. null: the provider gave no usable timing for that line,
 * so it can't be replayed on its own (the whole dialogue still plays). */
export type LineTimings = (LineTiming | null)[];

export interface DialogueAudio extends SpeechAudio {
  segments: LineTimings;
}

export interface DialogueRequest {
  lines: { text: string; voiceId: string }[];
  language: string;
  model: ModelInfo;
  apiKey: string;
  /** Ends with the plugin; a request still running is cancelled. */
  lifetime?: AbortSignal;
}

export interface SynthesisRequest {
  text: string;
  /** Missing: the provider detects the language (Read aloud). */
  language?: string;
  voiceId: string;
  model: ModelInfo;
  apiKey: string;
  /** Ends with the plugin; a request still running is cancelled. */
  lifetime?: AbortSignal;
}

export interface TtsProvider {
  readonly id: string;
  readonly label: string;
  readonly preferredDefaultModel: string;
  /** Live list of models usable for speech with this key. */
  listModels(apiKey: string, lifetime?: AbortSignal): Promise<ModelInfo[]>;
  /** The account's voices, including the provider's default voices, sorted by name. */
  listVoices(apiKey: string, lifetime?: AbortSignal): Promise<VoiceRef[]>;
  /** One voice by ID, to check a pasted Voice ID and read its name and labels. */
  getVoice(apiKey: string, voiceId: string, lifetime?: AbortSignal): Promise<VoiceRef>;
  /** Models that can voice a dialogue between several speakers. */
  isDialogueModel(model: ModelInfo): boolean;
  readonly preferredDialogueModel: string;
  /** Everything needed to synthesize, apart from the key. */
  isReady(settings: ProviderSettings, hasKey: boolean): boolean;
  /** Format check only; the key is never tested against the provider on save. */
  validateKeyShape(key: string): string | undefined;
  synthesize(request: SynthesisRequest): Promise<SpeechAudio>;
  /** All lines in one request, so timing and turn-taking sound natural. */
  synthesizeDialogue(request: DialogueRequest): Promise<DialogueAudio>;
}

/** Default rule: the provider's preferred model when listed, otherwise the first. */
export function chooseModel(models: readonly ModelInfo[], savedId: string, preferredId: string): ModelInfo | undefined {
  return models.find(model => model.id === savedId) ?? models.find(model => model.id === preferredId) ?? models[0];
}

/** "pt-BR" → "pt". */
export function baseLanguage(code: string): string {
  return code.split("-")[0]!.toLowerCase();
}
