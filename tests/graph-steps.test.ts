import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { coverageSlots, type CoverageEntry } from "../src/core/coverage.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { ChatRecord, PlanTree } from "../src/core/contracts.ts";
import type { ChatStore, GraphStore } from "../src/core/ports.ts";
import type { ExtractionPipeline } from "../src/agent/subagents/extraction.ts";
import * as turnService from "../src/server/turn-service.ts";
import { triggerCheckExtraction, triggerLessonSwitchExtraction } from "../src/server/turn-service.ts";
import { FACTORY_SETTINGS, sanitizeUserSettings } from "../src/core/settings.ts";

const TREE: PlanTree = { nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }], edges: [{ from: "a", to: "b" }], version: 1 };

const prose = (id: string, text: string, call?: { id: string; name: string; arguments: unknown }) =>
	({ id, role: "assistant", stopReason: "toolUse", content: [{ type: "text", text }, ...(call ? [{ type: "toolCall", ...call }] : [])] }) as unknown as LhMessage;
const check = (id: string, text: string, callId: string, nodeId: string) =>
	prose(id, text, { id: callId, name: "quiz", arguments: { type: "check", nodeId } });
const answer = (id: string, callId: string, correct: boolean) =>
	({ id, role: "toolResult", toolCallId: callId, toolName: "quiz", content: [], details: { kind: "quiz", correct }, isError: false }) as unknown as LhMessage;
const planned = (): LhMessage[] => [
	prose("m-probe", "Probe talk"),
	prose("m-plan", "Here is the map", { id: "p1", name: "plan_init", arguments: { mermaid: "graph TD" } }),
	{ id: "m-plan-r", role: "toolResult", toolCallId: "p1", toolName: "plan_init", content: [], details: { ok: true, tree: TREE }, isError: false } as unknown as LhMessage,
];

function world(chats: ChatRecord[]) {
	const coverage: CoverageEntry[] = [];
	const calls: { chatId: string; ids: string[] }[] = [];
	const chatStore = {
		getChat: (id: string) => chats.find((c) => c.id === id) ?? null,
		listChats: () => [...chats].sort((x, y) => y.updatedAt.localeCompare(x.updatedAt)),
	} as unknown as ChatStore;
	const graphStore = { readCoverage: () => coverage } as unknown as GraphStore;
	const extraction: ExtractionPipeline = {
		async runExtraction(chatId, scope) {
			const ids = [...(scope?.messageIds ?? [])];
			calls.push({ chatId, ids });
			for (const slot of coverageSlots(chatStore.getChat(chatId)!.messages)) {
				if (ids.includes(slot.message.id)) coverage.push({ chatId, fp: slot.fp, tokens: slot.tokens, foldedAt: "t" });
			}
			return { nodes: 0, chains: 0 };
		},
		importNotes: async () => ({ nodes: 0, chains: 0 }),
	};
	return { deps: { chatStore, graphStore }, extraction, calls };
}
const chat = (id: string, messages: LhMessage[], updatedAt = "2026-11-30T00:00:00Z"): ChatRecord =>
	({ id, title: id, createdAt: updatedAt, updatedAt, kind: "teach", messages, tree: TREE }) as ChatRecord;
const settle = () => new Promise((r) => setImmediate(r));

describe("the graph follows plan steps", () => {
	it("a passed check extracts its step's prose", async () => {
		const w = world([chat("c", [...planned(), check("m-a", "Teach A", "q1", "a"), answer("r1", "q1", true)])]);
		triggerCheckExtraction(w.deps, w.extraction, "c");
		await settle();
		assert.deepEqual(w.calls, [{ chatId: "c", ids: ["m-a"] }]);
	});

	it("a wrong answer adds nothing", async () => {
		const w = world([chat("c", [...planned(), check("m-a", "Teach A", "q1", "a"), answer("r1", "q1", false)])]);
		triggerCheckExtraction(w.deps, w.extraction, "c");
		await settle();
		assert.deepEqual(w.calls, []);
	});

	it("a step passed twice is extracted once", async () => {
		const record = chat("c", [...planned(), check("m-a", "Teach A", "q1", "a"), answer("r1", "q1", true)]);
		const w = world([record]);
		triggerCheckExtraction(w.deps, w.extraction, "c");
		await settle();
		record.messages.push(prose("m-again", "", { id: "q2", name: "quiz", arguments: { type: "check", nodeId: "a" } }), answer("r2", "q2", true));
		triggerCheckExtraction(w.deps, w.extraction, "c");
		await settle();
		assert.equal(w.calls.length, 1);
	});

	it("passing the goal step extracts the lesson's leftovers", async () => {
		const w = world([chat("c", [
			...planned(),
			check("m-a", "Teach A", "q1", "a"), answer("r1", "q1", true),
			check("m-b", "Teach B", "q2", "b"), answer("r2", "q2", true),
		])]);
		triggerCheckExtraction(w.deps, w.extraction, "c");
		await settle();
		assert.deepEqual(w.calls.flatMap((c) => c.ids).sort(), ["m-a", "m-b", "m-plan", "m-probe"]);
	});

	it("an explain check counts only once the teacher passes it", async () => {
		const explained = (): LhMessage[] => [
			...planned(),
			prose("m-a", "Teach A", { id: "e1", name: "explain", arguments: { type: "check", nodeId: "a" } }),
			{ id: "r1", role: "toolResult", toolCallId: "e1", toolName: "explain", content: [], details: { kind: "explain", text: "because" }, isError: false } as unknown as LhMessage,
		];
		const unjudged = world([chat("c", explained())]);
		triggerCheckExtraction(unjudged.deps, unjudged.extraction, "c");
		const judged = world([chat("c", [
			...explained(),
			prose("m-yes", "Exactly right.", { id: "s1", name: "pass_step", arguments: { nodeId: "a" } }),
			{ id: "r-s1", role: "toolResult", toolCallId: "s1", toolName: "pass_step", content: [], details: { ok: true, nodeId: "a" }, isError: false } as unknown as LhMessage,
		])]);
		triggerCheckExtraction(judged.deps, judged.extraction, "c");
		await settle();
		assert.deepEqual(unjudged.calls, []);
		assert.deepEqual(judged.calls, [{ chatId: "c", ids: ["m-a"] }]);
	});

	it("a wrong answer after the goal adds nothing", async () => {
		const record = chat("c", [
			...planned(),
			check("m-a", "Teach A", "q1", "a"), answer("r1", "q1", true),
			check("m-b", "Teach B", "q2", "b"), answer("r2", "q2", true),
		]);
		const w = world([record]);
		triggerCheckExtraction(w.deps, w.extraction, "c");
		await settle();
		const before = w.calls.length;
		record.messages.push(check("m-more", "One more on B", "q3", "b"), answer("r3", "q3", false));
		triggerCheckExtraction(w.deps, w.extraction, "c", record.messages.length - 1);
		await settle();
		assert.equal(w.calls.length, before);
	});

	it("starting another lesson extracts the previous lesson's leftovers once", async () => {
		const w = world([
			chat("old", [...planned(), prose("m-left", "Unchecked teaching")], "2026-11-30T01:00:00Z"),
			chat("new", [], "2026-11-30T00:00:00Z"),
		]);
		triggerLessonSwitchExtraction(w.deps, w.extraction, "new");
		triggerLessonSwitchExtraction(w.deps, w.extraction, "new");
		await settle();
		assert.deepEqual(w.calls, [{ chatId: "old", ids: ["m-probe", "m-plan", "m-left"] }]);
	});

	it("no token-threshold trigger or setting remains (old settings files still read)", () => {
		assert.equal((turnService as Record<string, unknown>).triggerExtraction, undefined);
		assert.equal("extractionChunkTokens" in FACTORY_SETTINGS.graph, false);
		assert.deepEqual(sanitizeUserSettings({ version: 1, graph: { enabled: true, extractionChunkTokens: 2048 } })?.graph, { enabled: true });
	});
});
