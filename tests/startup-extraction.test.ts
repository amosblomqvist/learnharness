import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";
import {
	clearExtractionError,
	createExtractionPipeline,
	extractionError,
	ExtractionStageUnavailableError,
	type StartChatExtractionResult,
} from "../src/agent/subagents/extraction.ts";
import type { PiEngine } from "../src/agent/models.ts";
import type {
	ChatRecord,
	ChatSummary,
	CoverageEntry,
	ExtractionRunUsage,
	GraphChain,
	GraphNode,
	NotesSource,
	SessionCheckpoint,
} from "../src/core/contracts.ts";
import { coverageOf, coverageSlots } from "../src/core/coverage.ts";
import { deleteChatTraces } from "../src/core/graph-deletion.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { ChatStore, GraphStore } from "../src/core/ports.ts";
import { ModelsNotConfiguredError, ProviderKeyMissingError } from "../src/core/settings.ts";
import {
	catchUpExtraction,
	findPendingStartupChatIds,
	isEligibleForStartupExtraction,
	MAX_STARTUP_EXTRACTION_FAILURES,
	trailingFailedExtractions,
	type StartupExtractionDeps,
} from "../src/server/startup-extraction.ts";

const createdChatIds: string[] = [];

afterEach(() => {
	while (createdChatIds.length > 0) {
		clearExtractionError(createdChatIds.pop()!);
	}
});

function userMessage(id: string, text: string): LhMessage {
	return { id, role: "user", content: text, timestamp: 1 } as unknown as LhMessage;
}

function teacherMessage(id: string, text: string): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-completions",
		provider: "openrouter",
		model: "test",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		stopReason: "stop",
		timestamp: 2,
	} as unknown as LhMessage;
}

function usageEntry(startedAt: number, stats?: ExtractionRunUsage["stats"]): ExtractionRunUsage {
	return {
		startedAt,
		at: new Date(startedAt).toISOString(),
		durationMs: 100,
		...(stats ? { stats } : {}),
		stages: {
			extractor: { model: "faux:faux-1", steps: [] },
			auditor: { model: "faux:faux-1", steps: [] },
		},
	};
}

function memoryChatStore(): ChatStore {
	const records = new Map<string, ChatRecord>();
	let seq = 0;
	return {
		createChat(title, kind) {
			const now = new Date(1_700_000_000_000 + seq * 1000).toISOString();
			const record: ChatRecord = {
				id: `chat_startup_${++seq}`,
				title,
				createdAt: now,
				updatedAt: now,
				messages: [],
				...(kind === "practice" ? { kind: "practice" as const } : {}),
			};
			records.set(record.id, record);
			createdChatIds.push(record.id);
			return structuredClone(record);
		},
		getChat(id) {
			const record = records.get(id);
			return record ? structuredClone(record) : null;
		},
		listChats() {
			return [...records.values()]
				.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
				.map(
					(record): ChatSummary => ({
						id: record.id,
						title: record.title,
						createdAt: record.createdAt,
						updatedAt: record.updatedAt,
						kind: record.kind ?? "teach",
						messageCount: record.messages.length,
						phase: "teach",
						pendingQuestion: false,
						pendingProblem: false,
						...(record.settings ? { settings: record.settings } : {}),
					}),
				);
		},
		saveMessages(id, messages) {
			const record = records.get(id);
			if (!record) throw new Error(`Chat not found: ${id}`);
			record.messages = structuredClone(messages);
			record.updatedAt = new Date().toISOString();
		},
		saveImageSnapshot() {},
		saveTree(id, tree) {
			const record = records.get(id);
			if (!record) throw new Error(`Chat not found: ${id}`);
			record.tree = structuredClone(tree);
		},
		appendTurnUsage(id, entry) {
			const record = records.get(id);
			if (!record) throw new Error(`Chat not found: ${id}`);
			if (!record.turns?.some((t) => t.id === entry.id)) {
				record.turns = [...(record.turns ?? []), structuredClone(entry)];
			}
		},
		appendExtractionUsage(id, entry) {
			const record = records.get(id);
			if (!record) throw new Error(`Chat not found: ${id}`);
			if (!record.extractions?.some((r) => r.startedAt === entry.startedAt)) {
				record.extractions = [...(record.extractions ?? []), structuredClone(entry)];
			}
		},
		saveSettings(id, settings) {
			const record = records.get(id);
			if (!record) throw new Error(`Chat not found: ${id}`);
			record.settings = structuredClone(settings);
		},
		renameChat(id, title) {
			const record = records.get(id);
			if (!record) throw new Error(`Chat not found: ${id}`);
			record.title = title;
			return structuredClone(record);
		},
		deleteChat(id) {
			return records.delete(id);
		},
		updateSideChats() {
			return null;
		},
	};
}

function memoryGraphStore(): GraphStore {
	const nodes: GraphNode[] = [];
	const chains: GraphChain[] = [];
	const checkpoints: SessionCheckpoint[] = [];
	const coverage: CoverageEntry[] = [];
	const sources = new Map<string, NotesSource>();
	const positions = new Map<string, { x: number; y: number }>();
	return {
		appendNode: (n) => void nodes.push(structuredClone(n)),
		readNodes: () => nodes.map((n) => structuredClone(n)),
		appendChain: (c) => void chains.push(structuredClone(c)),
		readChains: () => chains.map((c) => structuredClone(c)),
		appendCheckpoint: (c) => void checkpoints.push(structuredClone(c)),
		readCheckpoints: () => checkpoints.map((c) => structuredClone(c)),
		appendCoverage: (e) => void coverage.push({ ...e }),
		readCoverage: () => coverage.map((e) => ({ ...e })),
		upsertSource: (s) => {
			const prev = sources.get(s.id);
			sources.set(s.id, { ...s, extractions: [...(prev?.extractions ?? [])] });
		},
		readSources: () => [...sources.values()].map((s) => structuredClone(s)),
		deleteSources: (ids) => [...ids].reduce((count, id) => count + Number(sources.delete(id)), 0),
		appendSourceUsage: (id, entry) => {
			const source = sources.get(id);
			if (!source) return;
			if (!source.extractions?.some((r) => r.startedAt === entry.startedAt)) {
				source.extractions = [...(source.extractions ?? []), structuredClone(entry)];
			}
		},
		readPositions: () => Object.fromEntries([...positions].map(([id, p]) => [id, { ...p }])),
		writePositions: (next) => {
			positions.clear();
			for (const [id, p] of Object.entries(next)) positions.set(id, { x: p.x, y: p.y });
		},
		rewriteLedgers: (next) => {
			if (next.nodes) nodes.splice(0, nodes.length, ...next.nodes.map((n) => structuredClone(n)));
			if (next.chains) chains.splice(0, chains.length, ...next.chains.map((c) => structuredClone(c)));
			if (next.coverage) coverage.splice(0, coverage.length, ...next.coverage.map((c) => ({ ...c })));
			if (next.checkpoints) checkpoints.splice(0, checkpoints.length, ...next.checkpoints.map((c) => ({ ...c })));
		},
	};
}

function fauxEngine(steps: FauxResponseStep[]): PiEngine {
	const faux = createFauxCore({});
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

function submitModel(name: string, input: unknown, onCall?: () => void): PiEngine {
	return fauxEngine([
		() => {
			onCall?.();
			return fauxAssistantMessage(
				[fauxToolCall(name, input as ToolCall["arguments"], { id: `${name}-call` })],
				{ stopReason: "toolUse" },
			);
		},
	]);
}

function coverageRowFor(chatId: string, messages: LhMessage[], messageId: string): CoverageEntry {
	const slot = coverageSlots(messages).find((entry) => entry.message.id === messageId);
	assert.ok(slot, `missing coverage slot for ${messageId}`);
	return {
		chatId,
		fp: slot.fp,
		tokens: slot.tokens,
		foldedAt: "2026-12-01T00:00:00.000Z",
	};
}

const base = () => {
	const calls: string[] = [];
	const deps: StartupExtractionDeps = {
		enabled: () => true,
		pendingChatIds: () => ["a", "b", "c"],
		isTurnRunning: () => false,
		startExtraction: async (id: string): Promise<StartChatExtractionResult> => {
			calls.push(id);
			return { status: "started", done: Promise.resolve({ nodes: 0, chains: 0 }) };
		},
	};
	return { calls, deps };
};

describe("trailingFailedExtractions", () => {
	it("counts consecutive trailing runs without stats and resets after any merge", () => {
		assert.equal(trailingFailedExtractions(undefined), 0);
		assert.equal(trailingFailedExtractions([]), 0);
		assert.equal(trailingFailedExtractions([usageEntry(1, { nodes: 1, chains: 0 })]), 0);
		assert.equal(
			trailingFailedExtractions([usageEntry(1, { nodes: 1, chains: 0 }), usageEntry(2), usageEntry(3)]),
			2,
		);
		assert.equal(
			trailingFailedExtractions([usageEntry(1), usageEntry(2), usageEntry(3, { nodes: 0, chains: 0 })]),
			0,
		);
	});
});

describe("isEligibleForStartupExtraction & findPendingStartupChatIds", () => {
	it("requires at least one coverage row and uncovered tokens >= threshold", () => {
		const chatStore = memoryChatStore();
		const graphStore = memoryGraphStore();

		// Exact 500-token threshold boundary for "TEACHER [a2] " (13 chars): 1987 -> 500, 1983 -> 499.
		const atThresholdChat = chatStore.createChat("At threshold");
		const atThresholdMsgs = [
			userMessage("u1", "start"),
			teacherMessage("a1", "Intro already extracted."),
			userMessage("u2", "more"),
			teacherMessage("a2", "a".repeat(1987)),
		];
		chatStore.saveMessages(atThresholdChat.id, atThresholdMsgs);
		graphStore.appendCoverage(coverageRowFor(atThresholdChat.id, atThresholdMsgs, "a1"));
		assert.equal(
			coverageOf(atThresholdMsgs, graphStore.readCoverage(), atThresholdChat.id).uncoveredTokens,
			500,
		);

		const belowThresholdChat = chatStore.createChat("Below threshold");
		const belowThresholdMsgs = [
			userMessage("u1", "start"),
			teacherMessage("a1", "Intro already extracted."),
			userMessage("u2", "more"),
			teacherMessage("a2", "b".repeat(1983)),
		];
		chatStore.saveMessages(belowThresholdChat.id, belowThresholdMsgs);
		graphStore.appendCoverage(coverageRowFor(belowThresholdChat.id, belowThresholdMsgs, "a1"));
		assert.equal(
			coverageOf(belowThresholdMsgs, graphStore.readCoverage(), belowThresholdChat.id).uncoveredTokens,
			499,
		);

		const neverExtractedChat = chatStore.createChat("Never extracted");
		chatStore.saveMessages(neverExtractedChat.id, [
			userMessage("u1", "start"),
			teacherMessage("a1", "c".repeat(2200)),
		]);

		const practiceChat = chatStore.createChat("Practice", "practice");
		const practiceMsgs = [teacherMessage("a1", "Intro"), teacherMessage("a2", "d".repeat(2200))];
		chatStore.saveMessages(practiceChat.id, practiceMsgs);
		graphStore.appendCoverage(coverageRowFor(practiceChat.id, practiceMsgs, "a1"));

		assert.deepEqual(findPendingStartupChatIds({ chatStore, graphStore }, 500), [atThresholdChat.id]);
		assert.deepEqual(findPendingStartupChatIds({ chatStore, graphStore }, 4096), []);
	});

	it("allows one trailing failure and stops after reaching the consecutive failure cap", () => {
		const chatStore = memoryChatStore();
		const graphStore = memoryGraphStore();
		const chat = chatStore.createChat("Flaky session");
		const msgs = [
			teacherMessage("a1", "Initial coverage."),
			userMessage("u2", "continue"),
			teacherMessage("a2", "x".repeat(2000)),
		];
		chatStore.saveMessages(chat.id, msgs);
		graphStore.appendCoverage(coverageRowFor(chat.id, msgs, "a1"));

		assert.equal(
			isEligibleForStartupExtraction({
				record: chatStore.getChat(chat.id)!,
				coverage: graphStore.readCoverage(),
				thresholdTokens: 500,
			}),
			true,
		);

		chatStore.appendExtractionUsage(chat.id, usageEntry(100));
		assert.deepEqual(findPendingStartupChatIds({ chatStore, graphStore }, 500), [chat.id]);

		chatStore.appendExtractionUsage(chat.id, usageEntry(200));
		assert.equal(MAX_STARTUP_EXTRACTION_FAILURES, 2);
		assert.deepEqual(findPendingStartupChatIds({ chatStore, graphStore }, 500), []);

		// A later successful merge resets the trailing failure count.
		chatStore.appendExtractionUsage(chat.id, usageEntry(300, { nodes: 1, chains: 0 }));
		assert.deepEqual(findPendingStartupChatIds({ chatStore, graphStore }, 500), [chat.id]);
	});
});

describe("catchUpExtraction", () => {
	it("resumes every pending session, one at a time", async () => {
		const { calls, deps } = base();
		let active = 0;
		let peak = 0;
		const start = deps.startExtraction;
		deps.startExtraction = async (id) => {
			active++;
			peak = Math.max(peak, active);
			const res = await start(id);
			await new Promise((r) => setImmediate(r));
			active--;
			return res;
		};
		assert.deepEqual(await catchUpExtraction(deps), ["a", "b", "c"]);
		assert.deepEqual(calls, ["a", "b", "c"]);
		assert.equal(peak, 1);
	});

	it("does nothing when the graph is off and stops mid-sweep if disabled", async () => {
		const off = base();
		assert.deepEqual(await catchUpExtraction({ ...off.deps, enabled: () => false }), []);
		assert.deepEqual(off.calls, []);

		const { calls, deps } = base();
		let isEnabled = true;
		const ran = await catchUpExtraction({
			...deps,
			enabled: () => isEnabled,
			startExtraction: async (id) => {
				calls.push(id);
				isEnabled = false;
				return { status: "started", done: Promise.resolve({ nodes: 0, chains: 0 }) };
			},
		});
		assert.deepEqual(ran, ["a"]);
		assert.deepEqual(calls, ["a"]);
	});

	it("skips sessions with a running turn", async () => {
		const { calls, deps } = base();
		assert.deepEqual(await catchUpExtraction({ ...deps, isTurnRunning: (id) => id === "b" }), ["a", "c"]);
		assert.deepEqual(calls, ["a", "c"]);
	});

	it("skips non-started statuses without logging failure or counting them as run", async () => {
		const { deps } = base();
		const logged: string[] = [];
		const statuses: Record<string, StartChatExtractionResult> = {
			a: { status: "already_running" },
			b: { status: "nothing_uncovered" },
			c: { status: "cancelled" },
			d: { status: "not_found" },
			e: { status: "started", done: Promise.resolve({ nodes: 1, chains: 0 }) },
		};
		const ran = await catchUpExtraction({
			...deps,
			pendingChatIds: () => ["a", "b", "c", "d", "e"],
			startExtraction: async (id) => statuses[id]!,
			log: (m) => logged.push(m),
		});
		assert.deepEqual(ran, ["e"]);
		assert.deepEqual(logged, []);
	});

	it("logs isolated batch errors caught inside executeChatBatches and continues", async () => {
		const { calls, deps } = base();
		const logged: Array<{ message: string; error: unknown }> = [];
		const ran = await catchUpExtraction({
			...deps,
			startExtraction: async (id) => {
				calls.push(id);
				return { status: "started", done: Promise.resolve({ nodes: 0, chains: 0 }) };
			},
			extractionError: (id) => (id === "a" ? "The extractor did not submit findings. Try running extraction again." : null),
			log: (message, error) => logged.push({ message, error }),
		});
		assert.deepEqual(calls, ["a", "b", "c"]);
		assert.deepEqual(ran, ["b", "c"]);
		assert.deepEqual(logged, [
			{
				message: "startup extraction failed for a",
				error: "The extractor did not submit findings. Try running extraction again.",
			},
		]);
	});

	it("continues after one session throws unexpectedly", async () => {
		const { calls, deps } = base();
		const logged: string[] = [];
		const ran = await catchUpExtraction({
			...deps,
			startExtraction: async (id) => {
				calls.push(id);
				if (id === "a") throw new Error("boom");
				return { status: "started", done: Promise.resolve({ nodes: 0, chains: 0 }) };
			},
			log: (m) => logged.push(m),
		});
		assert.deepEqual(calls, ["a", "b", "c"]);
		assert.deepEqual(ran, ["b", "c"]);
		assert.equal(logged.length, 1);
	});

	it("stops when providers are unconfigured, missing a key, or unavailable", async () => {
		for (const err of [
			new ModelsNotConfiguredError(["cheap"]),
			new ProviderKeyMissingError("openai", ["cheap"]),
			new ExtractionStageUnavailableError("extractor", "openai"),
		]) {
			const { calls, deps } = base();
			const logged: string[] = [];
			const ran = await catchUpExtraction({
				...deps,
				startExtraction: async (id) => {
					calls.push(id);
					throw err;
				},
				log: (message) => logged.push(message),
			});
			assert.deepEqual(ran, []);
			assert.deepEqual(calls, ["a"]);
			assert.equal(logged.length, 1);
			assert.match(logged[0]!, /^startup extraction skipped:/);
		}
	});

	it("never throws when listing sessions fails", async () => {
		const { deps } = base();
		assert.deepEqual(
			await catchUpExtraction({
				...deps,
				pendingChatIds: () => {
					throw new Error("disk");
				},
			}),
			[],
		);
	});
});

describe("startup extraction pipeline integration", () => {
	it("resumes a partly extracted session above threshold and leaves a second launch idle", async () => {
		const chatStore = memoryChatStore();
		const graphStore = memoryGraphStore();
		const chat = chatStore.createChat("Interrupted extraction");
		const messages = [
			userMessage("u1", "teach me limits"),
			teacherMessage("a1", "Limits describe nearby function values."),
			userMessage("u2", "keep going"),
			teacherMessage("a2", "Epsilon-delta captures closeness cleanly. ".repeat(55)),
		];
		chatStore.saveMessages(chat.id, messages);
		graphStore.appendCoverage(coverageRowFor(chat.id, messages, "a1"));

		let extractorCalls = 0;
		const pipeline = createExtractionPipeline({
			chatStore,
			graphStore,
			getChunkTokens: () => 500,
			extractor: submitModel(
				"submit_findings",
				{
					propositions: [
						{
							id: "p1",
							name: "Epsilon-delta limit",
							statement: "Limits formalize closeness via epsilon and delta bounds.",
							aliases: [],
							messageId: "a2",
						},
					],
					chains: [],
				},
				() => extractorCalls++,
			),
			auditor: submitModel("submit_review", { links: [] }),
		});

		const runSweep = () =>
			catchUpExtraction({
				enabled: () => true,
				pendingChatIds: () => findPendingStartupChatIds({ chatStore, graphStore }, 500),
				isTurnRunning: () => false,
				startExtraction: (id) => pipeline.startExtraction(id),
				extractionError,
			});

		assert.deepEqual(await runSweep(), [chat.id]);
		assert.equal(extractorCalls, 1);
		assert.equal(coverageOf(messages, graphStore.readCoverage(), chat.id).uncoveredCount, 0);
		assert.equal(graphStore.readNodes().length, 1);

		assert.deepEqual(await runSweep(), []);
		assert.equal(extractorCalls, 1);
	});

	it("leaves short tails and sessions removed from the graph untouched", async () => {
		const chatStore = memoryChatStore();
		const graphStore = memoryGraphStore();

		const shortTail = chatStore.createChat("Short tail");
		const shortMsgs = [
			teacherMessage("a1", "Covered part."),
			userMessage("u2", "thanks"),
			teacherMessage("a2", "Short closing thought."),
		];
		chatStore.saveMessages(shortTail.id, shortMsgs);
		graphStore.appendCoverage(coverageRowFor(shortTail.id, shortMsgs, "a1"));

		for (const mode of ["delete-nodes", "preserve-graph"] as const) {
			const purged = chatStore.createChat(`Purged (${mode})`);
			const purgedMsgs = [
				teacherMessage("a1", "Covered intro."),
				userMessage("u2", "next"),
				teacherMessage("a2", "Long uncovered remainder. ".repeat(90)),
			];
			chatStore.saveMessages(purged.id, purgedMsgs);
			graphStore.appendCoverage(coverageRowFor(purged.id, purgedMsgs, "a1"));
			graphStore.appendNode({
				id: `n_${mode}`,
				name: "Intro",
				statement: "Covered intro",
				aliases: [],
				createdAt: "2026-12-01T00:00:00.000Z",
				provenance: [{ chatId: purged.id, messageId: "a1" }],
			});

			deleteChatTraces(graphStore, purged.id, mode);
			assert.ok(chatStore.getChat(purged.id), "chat record itself stays intact");
		}

		let extractorCalls = 0;
		const pipeline = createExtractionPipeline({
			chatStore,
			graphStore,
			getChunkTokens: () => 500,
			extractor: submitModel("submit_findings", { propositions: [], chains: [] }, () => extractorCalls++),
			auditor: submitModel("submit_review", { links: [] }),
		});

		const ran = await catchUpExtraction({
			enabled: () => true,
			pendingChatIds: () => findPendingStartupChatIds({ chatStore, graphStore }, 500),
			isTurnRunning: () => false,
			startExtraction: (id) => pipeline.startExtraction(id),
			extractionError,
		});

		assert.deepEqual(ran, []);
		assert.equal(extractorCalls, 0);
	});

	it("logs batch failures from executeChatBatches and stops retrying after repeated failures", async () => {
		const chatStore = memoryChatStore();
		const graphStore = memoryGraphStore();
		const chat = chatStore.createChat("Repeated batch failure");
		const messages = [
			teacherMessage("a1", "Initial covered part."),
			userMessage("u2", "continue"),
			teacherMessage("a2", "k".repeat(1987)),
		];
		chatStore.saveMessages(chat.id, messages);
		graphStore.appendCoverage(coverageRowFor(chat.id, messages, "a1"));

		let extractorCalls = 0;
		const failingExtractor = fauxEngine([
			() => {
				extractorCalls++;
				return fauxAssistantMessage("cannot extract right now");
			},
			() => {
				extractorCalls++;
				return fauxAssistantMessage("still cannot extract");
			},
			() => {
				extractorCalls++;
				return fauxAssistantMessage("should never reach launch 3");
			},
		]);

		const pipeline = createExtractionPipeline({
			chatStore,
			graphStore,
			getChunkTokens: () => 500,
			extractor: failingExtractor,
			auditor: submitModel("submit_review", { links: [] }),
		});

		const logs: Array<{ message: string; error: unknown }> = [];
		const runLaunch = () =>
			catchUpExtraction({
				enabled: () => true,
				pendingChatIds: () => findPendingStartupChatIds({ chatStore, graphStore }, 500),
				isTurnRunning: () => false,
				startExtraction: (id) => pipeline.startExtraction(id),
				extractionError,
				log: (message, error) => logs.push({ message, error }),
			});

		// Launch 1: real batch failure is caught inside executeChatBatches, surfaced via extractionError.
		assert.deepEqual(await runLaunch(), []);
		assert.equal(extractorCalls, 1);
		assert.equal(logs.length, 1);
		assert.equal(logs[0]!.message, `startup extraction failed for ${chat.id}`);
		assert.equal(logs[0]!.error, "The extractor did not submit findings. Try running extraction again.");
		assert.equal(chatStore.getChat(chat.id)?.extractions?.length, 1);
		assert.equal(chatStore.getChat(chat.id)?.extractions?.[0]?.stats, undefined);

		// Simulate app restart (in-memory error map is cleared; chat record retains failed usage).
		clearExtractionError(chat.id);
		assert.deepEqual(await runLaunch(), []);
		assert.equal(extractorCalls, 2);
		assert.equal(logs.length, 2);
		assert.equal(chatStore.getChat(chat.id)?.extractions?.length, 2);
		assert.equal(chatStore.getChat(chat.id)?.extractions?.[1]?.stats, undefined);

		// Launch 3: failure cap stops automatic retries on every launch.
		clearExtractionError(chat.id);
		assert.deepEqual(await runLaunch(), []);
		assert.equal(extractorCalls, 2);
		assert.equal(logs.length, 2);

		// If a manual run later merges successfully, startup eligibility resumes.
		chatStore.appendExtractionUsage(chat.id, usageEntry(Date.now() + 5000, { nodes: 1, chains: 0 }));
		assert.deepEqual(findPendingStartupChatIds({ chatStore, graphStore }, 500), [chat.id]);
	});
});
