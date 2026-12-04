/**
 * Claude Code provider catalog (src/agent/claude-code/provider.ts).
 *
 * Registered on a fresh pi model collection with a stub stream function, so
 * only the catalog and auth surface are under test here.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { clampThinkingLevel, createAssistantMessageEventStream, createModels, getSupportedThinkingLevels } from "@earendil-works/pi-ai";

import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";

import { CLAUDE_CODE_PROVIDER } from "../src/agent/claude-code/constants.ts";
import { createClaudeCodeProvider } from "../src/agent/claude-code/provider.ts";
import { CLAUDE_CODE_ROUTED_PROVIDER } from "../src/core/contracts/claude-code.ts";

function createCollection() {
	const collection = createModels();
	collection.setProvider(createClaudeCodeProvider(() => createAssistantMessageEventStream()));
	return collection;
}

// Claude Code serves the Anthropic catalog's exact models under the same ids
// and names (the CLI gets `--model <id>`); the old CLI aliases are gone.
test("lists the Anthropic catalog's exact models under the same ids and names, no CLI aliases", () => {
	const models = createCollection().getModels(CLAUDE_CODE_PROVIDER);
	const anthropic = getBuiltinModels(CLAUDE_CODE_ROUTED_PROVIDER);
	const byId = (list: readonly { id: string; name: string }[]) => list.map((m) => [m.id, m.name]).sort();
	assert.deepEqual(byId(models), byId(anthropic));
	assert.ok(models.some((m) => m.id === "claude-opus-5-5" && m.name === "Claude Opus 5.5"));
	for (const alias of ["opus", "sonnet", "haiku", "fable"]) assert.ok(!models.some((m) => m.id === alias), alias);
});

test("supports low through max thinking and clamps off to low", () => {
	for (const model of createCollection().getModels(CLAUDE_CODE_PROVIDER)) {
		assert.deepEqual(getSupportedThinkingLevels(model), ["low", "medium", "high", "xhigh", "max"]);
		assert.equal(clampThinkingLevel(model, "off"), "low");
		assert.equal(clampThinkingLevel(model, "minimal"), "low");
	}
});

test("accepts text and image input", () => {
	for (const model of createCollection().getModels(CLAUDE_CODE_PROVIDER)) {
		assert.deepEqual(model.input, ["text", "image"]);
	}
});

test("every cost field is zero", () => {
	for (const model of createCollection().getModels(CLAUDE_CODE_PROVIDER)) {
		assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
	}
});

test("auth resolves as configured without any key", async () => {
	const collection = createCollection();
	assert.ok(await collection.checkAuth(CLAUDE_CODE_PROVIDER));
	assert.equal((await collection.getAvailable(CLAUDE_CODE_PROVIDER)).length, getBuiltinModels(CLAUDE_CODE_ROUTED_PROVIDER).length);
});
