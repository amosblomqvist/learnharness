import assert from "node:assert/strict";
import { test } from "node:test";
import type { AcpPromptBlock } from "../src/agent/antigravity/acp-client.ts";
import { ANTIGRAVITY_MAX_PROMPT_BYTES, antigravityPromptBytes } from "../src/agent/antigravity/prompt-budget.ts";
import {
	ANTIGRAVITY_CONTEXT_CHUNK_PREFIX,
	ANTIGRAVITY_CONTEXT_CHUNK_SUFFIX,
	planAntigravityPromptTransfer,
} from "../src/agent/antigravity/prompt-transfer.ts";

const image: AcpPromptBlock = { type: "image", data: "aW1hZ2U=", mimeType: "image/png" };

function assertBoundedTransfer(blocks: AcpPromptBlock[]): AcpPromptBlock[] {
	const { preload, prompt } = planAntigravityPromptTransfer(blocks);
	assert.ok(preload.length > 1);
	for (const part of [...preload, prompt]) {
		assert.ok(antigravityPromptBytes(part) <= ANTIGRAVITY_MAX_PROMPT_BYTES);
	}
	assert.equal(prompt.length, 1);
	assert.equal(prompt[0]?.type, "text");
	return preload.flatMap((part) => {
		assert.deepEqual(part[0], { type: "text", text: ANTIGRAVITY_CONTEXT_CHUNK_PREFIX });
		assert.deepEqual(part.at(-1), { type: "text", text: ANTIGRAVITY_CONTEXT_CHUNK_SUFFIX });
		return part.slice(1, -1);
	});
}

function joinAdjacentText(blocks: AcpPromptBlock[]): AcpPromptBlock[] {
	const joined: AcpPromptBlock[] = [];
	for (const block of blocks) {
		const last = joined.at(-1);
		if (last?.type === "text" && block.type === "text") last.text += block.text;
		else joined.push({ ...block });
	}
	return joined;
}

test("a prompt at the ACP byte limit keeps its original block sequence", () => {
	const blocks: AcpPromptBlock[] = [
		{ type: "text", text: "ä".repeat((ANTIGRAVITY_MAX_PROMPT_BYTES - antigravityPromptBytes([image])) / 2) },
		image,
	];
	assert.equal(antigravityPromptBytes(blocks), ANTIGRAVITY_MAX_PROMPT_BYTES);
	assert.deepEqual(planAntigravityPromptTransfer(blocks), { preload: [], prompt: blocks });
});

test("an oversized prompt preserves UTF-8 code points and image order across bounded parts", () => {
	const framing = Buffer.byteLength(ANTIGRAVITY_CONTEXT_CHUNK_PREFIX + ANTIGRAVITY_CONTEXT_CHUNK_SUFFIX);
	const blocks: AcpPromptBlock[] = [
		{ type: "text", text: "x".repeat(ANTIGRAVITY_MAX_PROMPT_BYTES - framing - 3) + "😀" },
		{ type: "text", text: "ä終".repeat(50_000) },
		image,
		{ type: "text", text: "\r\nLast part\n" },
		{ type: "image", data: "b3RoZXI=", mimeType: "image/jpeg" },
		{ type: "text", text: "Done." },
	];
	const transferred = assertBoundedTransfer(blocks);
	assert.deepEqual(joinAdjacentText(transferred), joinAdjacentText(blocks));
});

test("image references alone can require multiple bounded parts", () => {
	const blocks = Array.from({
		length: Math.floor(ANTIGRAVITY_MAX_PROMPT_BYTES / antigravityPromptBytes([image])) + 1,
	}, (_, index): AcpPromptBlock => ({
		type: "image",
		data: Buffer.from(`image-${index}`).toString("base64"),
		mimeType: "image/png",
	}));
	assert.deepEqual(assertBoundedTransfer(blocks), blocks);
});
