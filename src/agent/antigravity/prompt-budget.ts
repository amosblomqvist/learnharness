import type { AcpPromptBlock } from "./acp-client.ts";

// Verified with agy 1.5.20 / gemini-4-neon: the assembled USER_REQUEST is
// clipped at 192,000 UTF-8 bytes, independently of the model's token window.
// Its observed framing is 417–420 bytes; reserve 1 KiB for tags/settings.
// This is an application safety budget, not the model's context capacity.
export const ANTIGRAVITY_MAX_PROMPT_BYTES = 192_000 - 1_024;

// Images travel separately, but their generated file references also appear
// in USER_REQUEST. Allow 512 bytes each (observed: about 187 plus a shared
// 114-byte header in our profile), without counting image base64 as text.
const IMAGE_REFERENCE_RESERVE_BYTES = 512;

export function isAntigravityPromptBudgetError(error: string | undefined): boolean {
	return typeof error === "string" && /^Antigravity context is too large to transfer safely \(\d+ UTF-8 bytes; safe limit \d+\)\. The request was not sent\. Retry after context compaction, reduce the new input, or switch models\.$/.test(error);
}

/** Budget the text replay and image references in USER_REQUEST. ACP joins
 * text blocks without adding separators. session/new sends systemPromptAppend
 * separately: it belongs in the model token budget, never this byte budget. */
export function antigravityPromptBytes(blocks: readonly AcpPromptBlock[]): number {
	return blocks.reduce((bytes, block) => bytes + (block.type === "text"
		? Buffer.byteLength(block.text, "utf8") : IMAGE_REFERENCE_RESERVE_BYTES), 0);
}

export function assertAntigravityPromptFits(blocks: readonly AcpPromptBlock[]): void {
	assertAntigravityPromptByteCountFits(antigravityPromptBytes(blocks));
}

export function assertAntigravityPromptByteCountFits(bytes: number): void {
	if (bytes > ANTIGRAVITY_MAX_PROMPT_BYTES) {
		throw new Error(`Antigravity context is too large to transfer safely (${bytes} UTF-8 bytes; safe limit ${ANTIGRAVITY_MAX_PROMPT_BYTES}). The request was not sent. Retry after context compaction, reduce the new input, or switch models.`);
	}
}
