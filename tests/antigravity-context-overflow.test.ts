import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImageContent, Message, UserMessage } from "@earendil-works/pi-ai";
import {
	ANTIGRAVITY_CONTEXT_READ_TOOL_NAME,
	ANTIGRAVITY_CONTEXT_SEARCH_TOOL_NAME,
	planAntigravityPromptContext,
} from "../src/agent/antigravity/context-overflow.ts";
import { ANTIGRAVITY_MAX_PROMPT_BYTES, antigravityPromptBytes, assertAntigravityPromptFits } from "../src/agent/antigravity/prompt-budget.ts";
import { toAntigravityPromptBlocks } from "../src/agent/antigravity/transcript.ts";

function user(content: UserMessage["content"], timestamp = 1): UserMessage {
	return { role: "user", content, timestamp };
}

function assistant(text: string, timestamp = 2): Message {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "antigravity-acp",
		provider: "antigravity",
		model: "gemini-3-flash",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp,
	};
}

test("fitting prompt passes through untouched without registering extra tools", () => {
	const messages: Message[] = [user("Short opening question"), assistant("Brief answer", 2), user("Follow-up", 3)];
	const delta = [messages[2]!];
	const plan = planAntigravityPromptContext(messages, delta);
	assert.equal(plan.overflowed, false);
	assert.equal(plan.hasContextStore, false);
	assert.deepEqual(plan.inlineTools, []);
	assert.deepEqual(plan.prompt, toAntigravityPromptBlocks(delta));
});

test("resumed fitting prompt with prior context store keeps mounting deterministic read-only store", async () => {
	const oldBody = `Archived sentence with UNIQUE_OLD_TOKEN. ${"x".repeat(12_000)}`;
	const messages: Message[] = [user(oldBody), assistant("Okay.", 2), user("Small follow-up", 3)];
	const delta = [messages[2]!];
	const plan = planAntigravityPromptContext(messages, delta, { mountStoreForResume: true });
	assert.equal(plan.overflowed, false);
	assert.equal(plan.hasContextStore, true);
	assert.deepEqual(plan.prompt, toAntigravityPromptBlocks(delta));
	const search = plan.inlineTools.find((t) => t.tool.name === ANTIGRAVITY_CONTEXT_SEARCH_TOOL_NAME);
	const read = plan.inlineTools.find((t) => t.tool.name === ANTIGRAVITY_CONTEXT_READ_TOOL_NAME);
	assert.ok(search && read);
	const searchRes = await search.execute({ query: "unique_old_token" });
	const parsed = JSON.parse((searchRes.content[0] as { type: "text"; text: string }).text);
	assert.equal(parsed.totalMatches, 1);
	assert.equal(parsed.matches[0].id, "entry-0");
	const readRes = await read.execute({ id: "entry-0", offsetBytes: 0, maxBytes: 120 });
	const text = (readRes.content[0] as { type: "text"; text: string }).text;
	assert.ok(text.includes("UNIQUE_OLD_TOKEN"));
});

test("multi-turn >190 KB cold start keeps newest turns verbatim and reconstructs multibyte UTF-8 losslessly", async () => {
	const oldSentinel = "HEAD_SENTINEL_REGEX[.*+?]_991";
	const hugeUtf8Body = `${oldSentinel}\n${"ä😀終".repeat(32_000)}\nTAIL_OF_ENTRY_0`;
	const messages: Message[] = [
		user(hugeUtf8Body, 1),
		assistant("Middle reply verbatim.", 2),
		user("Newest learner question verbatim?", 3),
	];
	const plan = planAntigravityPromptContext(messages, messages);
	assert.equal(plan.overflowed, true);
	assert.equal(plan.hasContextStore, true);
	assertAntigravityPromptFits(plan.prompt);
	assert.ok(antigravityPromptBytes(plan.prompt) <= ANTIGRAVITY_MAX_PROMPT_BYTES);

	const combinedPrompt = plan.prompt
		.filter((b): b is { type: "text"; text: string } => b.type === "text")
		.map((b) => b.text)
		.join("\n");
	assert.ok(combinedPrompt.includes("Middle reply verbatim."));
	assert.ok(combinedPrompt.includes("Newest learner question verbatim?"));
	assert.ok(!combinedPrompt.includes("TAIL_OF_ENTRY_0"));

	const search = plan.inlineTools.find((t) => t.tool.name === ANTIGRAVITY_CONTEXT_SEARCH_TOOL_NAME)!;
	const read = plan.inlineTools.find((t) => t.tool.name === ANTIGRAVITY_CONTEXT_READ_TOOL_NAME)!;

	// Case-insensitive literal substring containing regex metacharacters.
	const searchRes = await search.execute({ query: "head_sentinel_regex[.*+?]_991" });
	const parsed = JSON.parse((searchRes.content[0] as { type: "text"; text: string }).text);
	assert.equal(parsed.totalMatches, 1);
	assert.equal(parsed.matches[0].id, "entry-0");
	assert.equal(parsed.matches[0].offsetBytes, 0);

	// Reassemble entry-0 byte-for-byte across multiple UTF-8 reads with an awkward maxBytes boundary.
	let offset = 0;
	let reconstructed = "";
	for (;;) {
		const res = await read.execute({ id: "entry-0", offsetBytes: offset, maxBytes: 11_111 });
		const raw = (res.content[0] as { type: "text"; text: string }).text;
		const nl = raw.indexOf("\n");
		const meta = JSON.parse(raw.slice(0, nl)) as { nextOffsetBytes: number; hasMore: boolean };
		const slice = raw.slice(nl + 1);
		assert.equal(slice.includes("\uFFFD"), false, "no broken UTF-8 codepoints");
		reconstructed += slice;
		offset = meta.nextOffsetBytes;
		if (!meta.hasMore) break;
	}
	assert.equal(reconstructed, hugeUtf8Body);
});

test("single >200 KB Side-Chat prompt preserves the trailing Side question verbatim while indexing full lesson", async () => {
	const lessonText =
		`<lesson>\nFIRST_LINE_SENTINEL\n${"Lesson body paragraph. ".repeat(11_000)}\n</lesson>\n` +
		`<passage>\nSelected passage sentence.\n</passage>\nSide question: Explain this exact concept.`;
	assert.ok(Buffer.byteLength(lessonText, "utf8") > ANTIGRAVITY_MAX_PROMPT_BYTES);

	const messages: Message[] = [user(lessonText, 1)];
	const plan = planAntigravityPromptContext(messages, messages);
	assert.equal(plan.overflowed, true);
	assertAntigravityPromptFits(plan.prompt);
	const combined = plan.prompt
		.filter((b): b is { type: "text"; text: string } => b.type === "text")
		.map((b) => b.text)
		.join("\n");
	assert.ok(combined.includes("FIRST_LINE_SENTINEL"));
	assert.ok(combined.includes("Side question: Explain this exact concept."));

	const read = plan.inlineTools.find((t) => t.tool.name === ANTIGRAVITY_CONTEXT_READ_TOOL_NAME)!;
	const res = await read.execute({ id: "entry-0", offsetBytes: 0, maxBytes: 65_536 });
	const raw = (res.content[0] as { type: "text"; text: string }).text;
	assert.ok(raw.includes("FIRST_LINE_SENTINEL"));
});

test(">370 images overflow cleanly, keeping newest images inline and serving older images via MCP image blocks", async () => {
	const imageCount = 390;
	const blocks: ImageContent[] = Array.from({ length: imageCount }, (_, i) => ({
		type: "image",
		data: Buffer.from(`img-${i}`).toString("base64"),
		mimeType: "image/png",
	}));
	const messages: Message[] = [user(blocks, 1)];
	const plan = planAntigravityPromptContext(messages, messages);
	assert.equal(plan.overflowed, true);
	assertAntigravityPromptFits(plan.prompt);

	const inlineImages = plan.prompt.filter((b) => b.type === "image");
	assert.ok(inlineImages.length > 0 && inlineImages.length < imageCount);
	assert.equal(inlineImages.at(-1)?.type === "image" && inlineImages.at(-1)?.data, blocks.at(-1)?.data);

	const read = plan.inlineTools.find((t) => t.tool.name === ANTIGRAVITY_CONTEXT_READ_TOOL_NAME)!;
	const olderImageRes = await read.execute({ id: "entry-0" });
	assert.equal(olderImageRes.isError, undefined);
	assert.equal(olderImageRes.content[1]?.type, "image");
	assert.equal(
		olderImageRes.content[1]?.type === "image" ? olderImageRes.content[1].data : null,
		blocks[0]!.data,
	);
});

test("inline context tools validate inputs, clamp bounds, and summarize very long indices safely", async () => {
	const messages: Message[] = Array.from({ length: 420 }, (_, i) =>
		user(`Turn ${i}: ${"z".repeat(700)}`, i + 1),
	);
	const plan = planAntigravityPromptContext(messages, messages);
	assert.equal(plan.overflowed, true);
	assertAntigravityPromptFits(plan.prompt);

	const read = plan.inlineTools.find((t) => t.tool.name === ANTIGRAVITY_CONTEXT_READ_TOOL_NAME)!;
	const search = plan.inlineTools.find((t) => t.tool.name === ANTIGRAVITY_CONTEXT_SEARCH_TOOL_NAME)!;

	const unknown = await read.execute({ id: "../etc/passwd" });
	assert.equal(unknown.isError, true);

	const emptyQuery = await search.execute({ query: "   " });
	assert.equal(emptyQuery.isError, true);

	const clampedMatches = await search.execute({ query: "Turn", maxMatches: 999 });
	const matchesBody = JSON.parse((clampedMatches.content[0] as { type: "text"; text: string }).text);
	assert.equal(matchesBody.matches.length, 20);

	const pastEof = await read.execute({ id: "entry-0", offsetBytes: 999_999, maxBytes: 100_000 });
	const raw = (pastEof.content[0] as { type: "text"; text: string }).text;
	const meta = JSON.parse(raw.slice(0, raw.indexOf("\n"))) as { returnedBytes: number; hasMore: boolean };
	assert.equal(meta.returnedBytes, 0);
	assert.equal(meta.hasMore, false);
});

test("an overflowing replay fills the header reserve the offloaded-entry index leaves free", () => {
	const messages: Message[] = [];
	for (let i = 0; i < 30; i++) {
		messages.push(user(`question ${i} ${"q".repeat(1_500)}`, i * 2));
		messages.push(assistant(`answer ${i} ${"a".repeat(4_000)}`, i * 2 + 1));
	}
	const plan = planAntigravityPromptContext(messages, messages, { maxPromptBytes: 48_000 });
	assert.equal(plan.overflowed, true);
	const bytes = antigravityPromptBytes(plan.prompt);
	// The index needs about 7 KB of its 16 KB reserve; the kept turns use the rest.
	assert.ok(bytes <= 48_000);
	assert.ok(bytes > 48_000 - 5_600, `only ${bytes} of 48000 bytes used`);
});

test("a full replay pins the compaction summary and the bridge summary ahead of the newest turns", () => {
	const summary = user(`[SESSION HISTORY COMPACTED] summary\n\n${"s".repeat(2_000)} COMPACTION_SUMMARY_SENTINEL`, 0);
	const messages: Message[] = [summary];
	for (let i = 0; i < 60; i++) {
		messages.push(user(`question ${i} ${"q".repeat(1_500)}`, i * 2 + 1));
		messages.push(assistant(`answer ${i} ${"a".repeat(4_000)}`, i * 2 + 2));
	}
	const text = (plan: ReturnType<typeof planAntigravityPromptContext>) =>
		plan.prompt.filter((b): b is { type: "text"; text: string } => b.type === "text").map((b) => b.text).join("");

	const unpinned = planAntigravityPromptContext(messages, messages, { maxPromptBytes: 48_000 });
	assert.equal(text(unpinned).includes("COMPACTION_SUMMARY_SENTINEL"), false, "without pinning the oldest message is offloaded first");

	const pinned = planAntigravityPromptContext(messages, messages, { maxPromptBytes: 48_000, pinFirstMessage: true, bridge: "BRIDGE_SENTINEL" });
	assert.equal(pinned.overflowed, true);
	assert.equal(pinned.pinnedFirstMessage, true);
	assert.ok(antigravityPromptBytes(pinned.prompt) <= 48_000);
	const pinnedText = text(pinned);
	const at = (needle: string) => pinnedText.indexOf(needle);
	assert.ok(at("COMPACTION_SUMMARY_SENTINEL") > 0);
	assert.ok(at("COMPACTION_SUMMARY_SENTINEL") < at("BRIDGE_SENTINEL"), "the compaction summary precedes the bridge");
	assert.ok(at("BRIDGE_SENTINEL") < at("answer 59"), "the bridge precedes the newest turns");
	assert.ok(pinned.firstKeptMessageIndex! > 1);
	assert.ok(!/entry-0 \(/.test(pinnedText), "the pinned summary is not listed as offloaded");
});
