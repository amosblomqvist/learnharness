import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeDefaults, claudeRank } from "../components/claude-defaults.ts";
import type { ModelCatalogEntry } from "../src/core/index.ts";

const m = (provider: string, id: string, image = true) => ({ provider, id, name: id, input: image ? ["text", "image"] : ["text"] }) as unknown as ModelCatalogEntry;
const pick = (d: ReturnType<typeof claudeDefaults>) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, `${v!.provider}:${v!.id}`]));

test("Anthropic API: the newest Opus, Haiku and Sonnet, never a dated snapshot", () => {
	const models = ["claude-opus-4-8", "claude-opus-5-5", "claude-opus-5", "claude-haiku-4-5-20251001", "claude-haiku-5-5", "claude-sonnet-5-5", "claude-sonnet-4-6"].map((id) => m("anthropic", id));
	models.push(m("deepseek", "deepseek-chat"));
	assert.deepEqual(pick(claudeDefaults(models)), { strong: "anthropic:claude-opus-5-5", cheap: "anthropic:claude-haiku-5-5", vision: "anthropic:claude-sonnet-5-5" });
});

test("Claude Code wins over the API when both are there", () => {
	const models = [m("anthropic", "claude-opus-5-5"), m("claude-code", "opus"), m("claude-code", "haiku"), m("claude-code", "sonnet"), m("claude-code", "fable")];
	assert.deepEqual(pick(claudeDefaults(models)), { strong: "claude-code:opus", cheap: "claude-code:haiku", vision: "claude-code:sonnet" });
});

test("no Claude provider, no defaults; vision needs image input", () => {
	assert.deepEqual(claudeDefaults([m("openai", "gpt-5")]), {});
	assert.deepEqual(pick(claudeDefaults([m("anthropic", "claude-sonnet-5-5", false)])), {});
});

test("Claude providers rank first", () => {
	assert.ok(claudeRank("claude-code") < claudeRank("anthropic"));
	assert.ok(claudeRank("anthropic") < claudeRank("deepseek"));
});
