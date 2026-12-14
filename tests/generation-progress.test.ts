import { test } from "node:test";
import assert from "node:assert/strict";
import type { LhMessage } from "../src/core/index.ts";
import { generationStage, interruptedCodexTurn } from "../components/generation-progress.tsx";

test("progress follows actual preview results and stops at the next learner turn", () => {
	const user = { role: "user", content: "Make a game" } as LhMessage;
	const preview = { role: "assistant", content: [{ type: "toolCall", name: "experience_preview" }] } as LhMessage;
	const result = { role: "toolResult", toolName: "experience_preview", isError: false } as LhMessage;
	assert.match(generationStage([user, preview])!, /Testing/);
	assert.match(generationStage([preview, result])!, /ready/);
	assert.match(generationStage([preview, { ...result, isError: true } as LhMessage])!, /failed/);
	assert.equal(generationStage([preview, result, user]), undefined);
	assert.equal(generationStage([{ role: "assistant", content: [{ type: "text", text: "Here" }] } as LhMessage]), null);
});

test("show an interruption for a silent Codex stop until the next message", () => {
	const stopped = { role: "assistant", provider: "codex-cli", stopReason: "aborted", content: [] } as unknown as LhMessage;
	assert.ok(interruptedCodexTurn([stopped]));
	assert.ok(!interruptedCodexTurn([stopped, { role: "user" } as LhMessage]));
	assert.ok(!interruptedCodexTurn([{ ...stopped, stopReason: "error" } as LhMessage]));
});
