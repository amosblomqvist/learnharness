/** Normalizers for text returned by speech-to-text endpoints.
 *
 * Some model families prepend metadata wrappers to the transcript. Every rule
 * is applied, in registry order, but each one is deliberately conservative:
 * only a complete anchored wrapper or a recognized control token is removed,
 * so ordinary prose is returned byte for byte.
 */

export interface ASRNormalizer {
	readonly id: string;
	readonly description: string;
	normalize(text: string): string;
}

const ASR_TEXT_TAG = "<asr_text>";
/** The official parser trims the metadata around the tag, so bound how much
 * wrapper-like text may precede it before we stop calling it a wrapper. */
const QWEN3_METADATA_LIMIT = 200;
const QWEN3_EXTRA_LINES = 4;
const QWEN3_EXTRA_LINE_LIMIT = 80;
/** One bounded language token: Qwen3-ASR emits a single word such as
 * `English` or `None`. */
const QWEN3_LANGUAGE_LINE = /^language[ \t]+([A-Za-z]{1,20})$/;

/** Strip one leading Qwen3-ASR wrapper, or return undefined when the text does
 * not start with a complete one. Follows qwen_asr/inference/utils.py
 * `parse_asr_output`: split on the FIRST `<asr_text>` tag, tolerate metadata
 * lines, and keep a nonempty remainder even for `language None<asr_text>`
 * (which is otherwise the empty-audio marker). */
function qwen3Wrapper(text: string): string | undefined {
	const start = text.length - text.trimStart().length;
	const view = text.slice(start);
	const tag = view.indexOf(ASR_TEXT_TAG);
	if (tag < 0 || tag > QWEN3_METADATA_LIMIT) return;
	const lines = view.slice(0, tag).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
	if (!QWEN3_LANGUAGE_LINE.test(lines[0] ?? "")) return;
	const extra = lines.slice(1);
	if (extra.length > QWEN3_EXTRA_LINES || extra.some(line => line.length > QWEN3_EXTRA_LINE_LIMIT)) return;
	return view.slice(tag + ASR_TEXT_TAG.length).trim();
}

function stripQwen3AsrWrapper(text: string): string {
	let value = text;
	// Each strip removes a nonempty prefix, so this reaches a fixed point; that
	// also keeps the normalizer idempotent for nested wrappers.
	for (let next = qwen3Wrapper(value); next !== undefined; next = qwen3Wrapper(value)) value = next;
	return value;
}

const WHISPER_SPECIAL_TOKENS = new Set([
	"startoftranscript", "endoftext", "startoflm", "startofprev", "nospeech", "notimestamps", "transcribe", "translate",
]);
/** Only these exact token names are control tokens; arbitrary `<...>` text is
 * never touched. Two- and three-letter names are Whisper language codes. */
const WHISPER_TOKEN = /<\|([a-z]{2,3}|startoftranscript|endoftext|startoflm|startofprev|nospeech|notimestamps|transcribe|translate)\|>/g;

function whitespace(character: string | undefined): boolean {
	return character !== undefined && /\s/.test(character);
}

/** Whisper decoders may emit control tokens and the `[BLANK_AUDIO]` marker.
 * Tokens are removed only at a real token boundary, never out of a word, and
 * annotations such as `(music)` or `[Music]` are always kept. */
function stripWhisperControlTokens(text: string): string {
	// Only a whole marker means silence; the result becomes empty.
	if (text.trim() === "[BLANK_AUDIO]") return "";
	const matches = [...text.matchAll(WHISPER_TOKEN)];
	const stripped = new Set<number>();
	for (let first = 0; first < matches.length;) {
		// Consecutive tokens form one control run: `<|startoftranscript|><|ru|>`.
		let last = first;
		while (last + 1 < matches.length && matches[last + 1]!.index === matches[last]!.index! + matches[last]![0].length) last++;
		const start = matches[first]!.index!;
		const end = matches[last]!.index! + matches[last]![0].length;
		// A run is real control text only at an edge or next to whitespace; a
		// token glued inside a word (`a<|en|>b`) is left alone.
		if (start === 0 || end === text.length || whitespace(text[start - 1]) || whitespace(text[end])) {
			for (let index = first; index <= last; index++) stripped.add(index);
		}
		first = last + 1;
	}
	if (!stripped.size) return text;
	let kept = "";
	let last = 0;
	matches.forEach((match, index) => {
		if (!stripped.has(index)) return;
		kept += text.slice(last, match.index);
		last = match.index! + match[0].length;
	});
	// Without a match this is the original string, never a trimmed rewrite.
	return (kept + text.slice(last)).trim();
}

/** Ordered registry. Every normalizer runs. */
export const ASR_NORMALIZERS: readonly ASRNormalizer[] = [
	{
		id: "qwen3-asr",
		description: "Removes the leading `language <label><asr_text>` metadata wrapper emitted by Qwen3-ASR.",
		normalize: stripQwen3AsrWrapper,
	},
	{
		id: "whisper",
		description: "Removes Whisper control tokens at token boundaries and a whole-text `[BLANK_AUDIO]` marker.",
		normalize: stripWhisperControlTokens,
	},
	// Extension points (no rule: no established, safe-to-strip wrapper in
	// endpoint output): Voxtral, Canary, Parakeet, Granite, Moonshine, Kyutai,
	// SeamlessM4T. Their tokenizers may contain prompt/special tokens, but
	// there is no evidence they leak into the returned transcript, so stripping
	// them automatically would risk rewriting real speech.
];

export function normalizeTranscript(text: string): string {
	return ASR_NORMALIZERS.reduce((value, normalizer) => normalizer.normalize(value), text);
}
