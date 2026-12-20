import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ASR_NORMALIZERS, normalizeTranscript } from "../src/core/asr-text.ts";

function table(title: string, cases: readonly (readonly [input: string, expected: string])[]) {
	describe(title, () => {
		for (const [input, expected] of cases) {
			it(JSON.stringify(input), () => {
				const actual = normalizeTranscript(input);
				assert.equal(actual, expected);
				assert.equal(normalizeTranscript(actual), actual, "normalization is idempotent");
			});
		}
	});
}

table("ordinary text stays byte for byte", [
	["", ""],
	["Hello, world.", "Hello, world."],
	["The word <asr_text> is a delimiter.", "The word <asr_text> is a delimiter."],
	["I said <asr_text> out loud.", "I said <asr_text> out loud."],
	["language is a wonderful thing", "language is a wonderful thing"],
	["language English is spoken widely", "language English is spoken widely"],
	["(music)", "(music)"],
	["[Music]", "[Music]"],
	["(music) [BLANK_AUDIO]", "(music) [BLANK_AUDIO]"],
	["the <|notarealtoken|> stays", "the <|notarealtoken|> stays"],
	["a<|en|>b", "a<|en|>b"],
]);

table("strips the complete Qwen3-ASR wrapper", [
	["language English<asr_text>Hello", "Hello"],
	[" language English<asr_text>Hello", "Hello"],
	["language English<asr_text> Hello ", "Hello"],
	["language English<asr_text>\nHello", "Hello"],
	["language Chinese\n<asr_text>你好", "你好"],
	["language English\nmodel qwen3-asr\n<asr_text>Hello", "Hello"],
]);

table("keeps a partial prefix", [
	["language English", "language English"],
	["language English\n<asr_text", "language English\n<asr_text"],
	["Language English<asr_text>Hello", "Language English<asr_text>Hello"],
	["language   <asr_text>Hello", "language   <asr_text>Hello"],
]);

table("empty audio marker", [
	["language None<asr_text>", ""],
	["language None<asr_text>   ", ""],
	["language None<asr_text>Hello", "Hello"],
]);

table("splits on the first tag only", [
	["language English<asr_text>Hello<asr_text>world", "Hello<asr_text>world"],
]);

table("metadata stays bounded", [
	[`language English\n${"x".repeat(81)}\n<asr_text>Hello`, `language English\n${"x".repeat(81)}\n<asr_text>Hello`],
	[`language English\n${"x".repeat(201)}<asr_text>Hello`, `language English\n${"x".repeat(201)}<asr_text>Hello`],
]);

table("strips Whisper control tokens at token boundaries", [
	["<|startoftranscript|><|ru|><|transcribe|><|notimestamps|>Привет<|endoftext|>", "Привет"],
	["<|en|>Hello", "Hello"],
	["Hello <|en|>", "Hello"],
	["  <|en|>  ", ""],
	["<|en|><|ru|>Hi", "Hi"],
	["[BLANK_AUDIO]", ""],
	[" [BLANK_AUDIO] ", ""],
]);

table("registry rules compose", [
	["language English<asr_text><|en|>Hi<|endoftext|>", "Hi"],
]);

describe("registry", () => {
	it("has unique ids and runs every normalizer in order", () => {
		const ids = ASR_NORMALIZERS.map(normalizer => normalizer.id);
		assert.equal(new Set(ids).size, ids.length);
		assert.ok(ASR_NORMALIZERS.every(normalizer => normalizer.description.length > 0));
		assert.deepEqual(ids, ["qwen3-asr", "whisper"]);
	});
});
