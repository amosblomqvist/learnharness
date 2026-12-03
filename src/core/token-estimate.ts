/**
 * The CJK-aware token estimate: a CJK character counts as one token;
 * everything else as a quarter of a token per character. A flat ÷ 4
 * undercounts Chinese text two- to fourfold.
 *
 * Two families share it: personal memory (memoryTokens — every memory
 * limit and the worker's chunk budget) and extraction coverage (viewTokens
 * — the ring, the trigger's threshold check and the run batcher). The
 * owner moved coverage onto it on 2026-12-01 and no further: notes
 * chunking, compaction, the side chat and the system-prompt estimates
 * keep their flat chars/4. Pure: no IO.
 */

/** Han, kana and Hangul, plus CJK and fullwidth punctuation. */
const CJK_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/gu;

/** Estimated tokens of `text` (see the module comment). Not compaction's
 *  estimateTokens, which sizes whole messages. */
export function estimateTextTokens(text: string): number {
	let cjk = 0;
	let cjkUnits = 0;
	for (const match of text.matchAll(CJK_CHARACTER)) {
		cjk++;
		cjkUnits += match[0].length; // 2 for a character outside the BMP
	}
	return cjk + Math.ceil((text.length - cjkUnits) / 4);
}
