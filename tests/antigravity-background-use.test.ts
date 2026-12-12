import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, test } from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage, type AssistantMessageEvent, type AssistantMessageEventStream } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { ANTIGRAVITY_API, ANTIGRAVITY_PROVIDER } from "../src/agent/antigravity/constants.ts";
import { antigravityTokenFilePath, ensureAntigravityProfile } from "../src/agent/antigravity/profile.ts";
import { createAntigravityProvider, toPiAntigravityModel } from "../src/agent/antigravity/provider.ts";
import { createAntigravityStream, shutdownAntigravityProcesses } from "../src/agent/antigravity/stream.ts";
import { configureAntigravitySource, piEngineForSpec, piModels, type PiEngine } from "../src/agent/models.ts";
import {
	createExtractionPipeline,
	ExtractionBackgroundDisabledError,
	formatExtractionError,
	NotesImportError,
} from "../src/agent/subagents/extraction.ts";
import { createJobRunner } from "../src/agent/subagents/runner.ts";
import type { ChatStore, GraphStore, JobStore } from "../src/core/ports.ts";
import type { ChatRecord, JobRecord, NotesSource, ResearchResult } from "../src/core/contracts.ts";
import { createPluginInference } from "../src/server/plugin-inference.ts";
import {
	automaticFollowUpAllowed,
	deliverJobResult,
	discardChatDeliveries,
	reconcileBackgroundFollowUps,
	registerLiveAgent,
	setTurnRunner,
	unregisterLiveAgent,
} from "../src/server/jobs.ts";
import { beginTurn, endTurn } from "../src/server/turn-liveness.ts";
import { stores } from "../src/server/stores.ts";
import { settingsStore } from "../src/store/settings.ts";
import type { Agent } from "@earendil-works/pi-agent-core";

const originalReadSettings = settingsStore.readSettings;
const originalGetChat = stores.chatStore.getChat;
const originalGetJob = stores.jobStore.getJob;

afterEach(() => {
	settingsStore.readSettings = originalReadSettings;
	stores.chatStore.getChat = originalGetChat;
	stores.jobStore.getJob = originalGetJob;
	configureAntigravitySource((models) => models.deleteProvider(ANTIGRAVITY_PROVIDER));
	piModels();
});

test("piEngineForSpec injects authoritative lhBackground for Antigravity and blocks spoofed metadata", async () => {
	const seenBackgroundFlags: unknown[] = [];
	configureAntigravitySource((models) => {
		models.setProvider(
			createAntigravityProvider(
				(model, _context, options) => {
					seenBackgroundFlags.push(options?.metadata?.lhBackground);
					const stream = createAssistantMessageEventStream();
					const msg: AssistantMessage = {
						role: "assistant",
						content: [{ type: "text", text: "ok" }],
						api: model.api,
						provider: model.provider,
						model: model.id,
						usage: {
							input: 1,
							output: 1,
							cacheRead: 0,
							cacheWrite: 0,
							totalTokens: 2,
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
						},
						stopReason: "stop",
						timestamp: Date.now(),
					};
					stream.push({ type: "done", reason: "stop", message: msg });
					stream.end();
					return stream;
				},
				[
					{
						id: "gemini-4-neon",
						name: "Gemini 4 Neon",
						reasoning: false,
						supportedThinkingLevels: ["off"],
						thinkingLevelMap: { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null },
						input: ["text"],
						contextWindow: 128000,
						maxTokens: 8192,
					},
				],
			),
		);
	});

	const bgEngine = piEngineForSpec({ provider: ANTIGRAVITY_PROVIDER, id: "gemini-4-neon" }, true);
	await bgEngine.streamFn(
		bgEngine.model,
		normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] }),
		// Attempt to spoof lhBackground: false — piEngineForSpec must override it.
		{ metadata: { lhBackground: false } },
	).result();

	const fgEngine = piEngineForSpec({ provider: ANTIGRAVITY_PROVIDER, id: "gemini-4-neon" }, false);
	await fgEngine.streamFn(
		fgEngine.model,
		normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 2 }] }),
		{ metadata: { lhBackground: true } },
	).result();

	assert.deepEqual(seenBackgroundFlags, [true, false]);
});

test("plugin-inference blocks Antigravity background calls when allowBackgroundUse is off and formats extraction errors", async () => {
	const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-bg-plugin-"));
	let allowBackground = false;
	let allowPluginInference = true;
	let spawned = 0;

	const streamSimple = createAntigravityStream({
		env: { ...process.env, LH_AUTH_FILE: path.join(dataDir, "auth.json"), LH_DATA_DIR: dataDir },
		isEnabled: () => true,
		allowBackgroundUse: () => allowBackground,
		allowPluginInference: () => allowPluginInference,
		isSignedIn: () => true,
		resolveRuntime: () => ({
			source: "cli",
			kind: "cli",
			executablePath: "fake-agy",
			args: ["acp"],
			version: "1.5.26",
		}),
		spawnProcess: (() => {
			spawned++;
			throw new Error("should not spawn");
		}) as never,
	});

	configureAntigravitySource((models) => {
		models.setProvider(
			createAntigravityProvider(streamSimple, [
				{
					id: "gemini-4-neon",
					name: "Gemini 4 Neon",
					reasoning: false,
					supportedThinkingLevels: ["off"],
					thinkingLevelMap: { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null },
					input: ["text"],
					contextWindow: 128000,
					maxTokens: 8192,
				},
			]),
		);
	});

	try {
		const controller = new AbortController();
		const adapter = createPluginInference(
			{ signal: controller.signal, dataDirectory: dataDir },
			{
				catalog: () => ({
					models: [
						{
							id: "gemini-4-neon",
							name: "Gemini 4 Neon",
							provider: ANTIGRAVITY_PROVIDER,
							reasoning: false,
							input: ["text"],
							supportedLevels: ["off"],
							cost: null,
							contextWindow: 128000,
							maxTokens: 8192,
						},
					],
					defaults: null,
					rolePins: {
						researcher: null,
						demoBuilder: null,
						visualMaker: null,
						extractor: null,
						auditor: null,
						sideQuestion: null,
					},
					slots: { strong: null, cheap: null, vision: null },
					providers: [{ id: ANTIGRAVITY_PROVIDER, envVar: "", keyPresent: true }],
				}),
				providerKeyPresent: () => true,
				engineForSpec: (spec, background) => piEngineForSpec(spec, background),
				antigravityPluginInferenceAllowed: () => allowPluginInference,
			},
		);

		const bgResult = await adapter.inference.complete({
			model: { provider: ANTIGRAVITY_PROVIDER, id: "gemini-4-neon" },
			purpose: "background",
			context: { messages: [{ role: "user", content: "Background task", timestamp: 1 }] },
		});
		assert.equal(bgResult.stopReason, "error");
		assert.match(bgResult.errorMessage ?? "", /background use is off/i);
		assert.equal(spawned, 0);

		// Verify extraction's user-facing classifier recognizes the Antigravity refusal wording.
		assert.equal(
			formatExtractionError(new Error(bgResult.errorMessage)),
			"Extraction requires background use. Enable it for the selected connection in Providers.",
		);

		// 2x2 matrix for (allowPluginInference, allowBackgroundUse) across user & background purposes.
		allowPluginInference = false;
		allowBackground = false;
		for (const purpose of ["user", "background"] as const) {
			await assert.rejects(
				adapter.inference.complete({
					model: { provider: ANTIGRAVITY_PROVIDER, id: "gemini-4-neon" },
					purpose,
					context: { messages: [{ role: "user", content: `Blocked ${purpose}`, timestamp: 1 }] },
				}),
				/Antigravity plugin inference is off/i,
			);
		}
		allowBackground = true;
		for (const purpose of ["user", "background"] as const) {
			await assert.rejects(
				adapter.inference.complete({
					model: { provider: ANTIGRAVITY_PROVIDER, id: "gemini-4-neon" },
					purpose,
					context: { messages: [{ role: "user", content: `Still blocked ${purpose}`, timestamp: 1 }] },
				}),
				/Antigravity plugin inference is off/i,
			);
		}
		assert.equal(spawned, 0);

		// Defense-in-depth at createAntigravityStream level even if invoked directly with lhPluginInference: true.
		const directModel = toPiAntigravityModel({
			id: "gemini-4-neon",
			name: "Gemini 4 Neon",
			reasoning: false,
			supportedThinkingLevels: ["off"],
			thinkingLevelMap: { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null },
			input: ["text"],
			contextWindow: 128000,
			maxTokens: 8192,
		});
		const blockedStreamResult = await streamSimple(
			directModel,
			normalizeContext({ messages: [{ role: "user", content: "Direct stream", timestamp: 1 }] }),
			{ metadata: { lhPluginInference: true } },
		).result();
		assert.equal(blockedStreamResult.stopReason, "error");
		assert.match(blockedStreamResult.errorMessage ?? "", /Antigravity plugin inference is off/i);
		assert.equal(spawned, 0);

		// Both on -> background plugin inference is admitted past the gates (reaches spawnProcess).
		allowPluginInference = true;
		allowBackground = true;
		const admittedResult = await adapter.inference.complete({
			model: { provider: ANTIGRAVITY_PROVIDER, id: "gemini-4-neon" },
			purpose: "background",
			context: { messages: [{ role: "user", content: "Admitted background", timestamp: 1 }] },
		});
		assert.equal(admittedResult.stopReason, "error");
		assert.match(admittedResult.errorMessage ?? "", /should not spawn/);
		assert.equal(spawned, 1);

		void (ANTIGRAVITY_API);
	} finally {
		fs.rmSync(dataDir, { recursive: true, force: true });
	}
});

test("automaticFollowUpAllowed and reconcileBackgroundFollowUps respect Antigravity allowBackgroundUse", async () => {
	const chatId = "chat-agy-bg-followups";
	let antigravitySettings = { enabled: true, allowBackgroundUse: false };
	settingsStore.readSettings = () => ({
		version: 1,
		antigravity: antigravitySettings,
		models: { strong: { model: { provider: ANTIGRAVITY_PROVIDER, id: "gemini-4-neon" } } },
	});
	stores.chatStore.getChat = ((id: string) =>
		id === chatId
			? {
					id: chatId,
					title: "Test",
					kind: "learn",
					createdAt: "2026-12-08T00:00:00.000Z",
					updatedAt: "2026-12-08T00:00:00.000Z",
					settings: { model: { provider: ANTIGRAVITY_PROVIDER, id: "gemini-4-neon" } },
					messages: [],
				}
			: null) as typeof stores.chatStore.getChat;
	stores.jobStore.getJob = ((jobId: string) =>
		jobId === "job-1"
			? {
					id: "job-1",
					chatId,
					kind: "research",
					status: "done",
					createdAt: "2026-12-08T00:00:00.000Z",
				}
			: null) as typeof stores.jobStore.getJob;

	assert.equal(automaticFollowUpAllowed(chatId), false);

	antigravitySettings = { enabled: true, allowBackgroundUse: true };
	assert.equal(automaticFollowUpAllowed(chatId), true);

	// Register a live Antigravity agent, hand off an automatic steer, then toggle allowBackgroundUse off:
	// reconcileBackgroundFollowUps must clear the unconsumed steer without aborting the agent.
	const steered: unknown[] = [];
	let cleared = 0;
	const fakeAgent = {
		state: {
			model: { provider: ANTIGRAVITY_PROVIDER, id: "gemini-4-neon" },
			messages: [],
		},
		steer: (msg: unknown) => steered.push(msg),
		clearSteeringQueue: () => {
			cleared++;
		},
	} as unknown as Agent;

	let woken = 0;
	setTurnRunner(async () => {
		woken++;
		return 200;
	});

	try {
		beginTurn(chatId);
		registerLiveAgent(chatId, fakeAgent);
		void deliverJobResult({
			role: "custom",
			id: "steer-agy-1",
			customType: "subagent-steer",
			content: "done",
			display: true,
			details: { chatId, jobId: "job-1", kind: "research", status: "done" },
			timestamp: Date.now(),
		});
		await new Promise((r) => setTimeout(r, 20));
		assert.equal(steered.length, 1);

		antigravitySettings = { enabled: true, allowBackgroundUse: false };
		reconcileBackgroundFollowUps();
		assert.equal(cleared, 1);
		assert.equal(automaticFollowUpAllowed(chatId, fakeAgent), false);

		// When toggled back on, the steer is eligible again and wakes/hands off cleanly.
		unregisterLiveAgent(chatId);
		endTurn(chatId);
		assert.equal(woken, 0);
		antigravitySettings = { enabled: true, allowBackgroundUse: true };
		assert.equal(automaticFollowUpAllowed(chatId), true);
	} finally {
		unregisterLiveAgent(chatId);
		endTurn(chatId);
		discardChatDeliveries(chatId);
	}
});

const FAKE_ACP = path.resolve(import.meta.dirname, "fixtures", "antigravity", "fake-acp.mjs");

async function collectEvents(stream: AssistantMessageEventStream): Promise<AssistantMessageEvent[]> {
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) events.push(event);
	return events;
}

test("createAntigravityStream blocks background calls when allowBackgroundUse is off without spawning and permits foreground/enabled calls", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-bg-stream-"));
	const authFile = path.join(root, "auth.json");
	const env = { ...process.env, LH_AUTH_FILE: authFile };
	const runtime = {
		source: "managed" as const,
		kind: "acp-server" as const,
		executablePath: process.execPath,
		args: [FAKE_ACP],
		version: "1.4.5",
	};
	const model = toPiAntigravityModel({
		id: "gemini-4-neon",
		name: "Gemini 4 Neon",
		reasoning: false,
		supportedThinkingLevels: ["off"],
		thinkingLevelMap: { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null },
		input: ["text"],
		contextWindow: 128000,
		maxTokens: 8192,
	});
	let spawned = 0;

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env });
		fs.writeFileSync(antigravityTokenFilePath(profileDir), JSON.stringify({ token: "tok" }), { mode: 0o600 });

		const blockedFn = createAntigravityStream({
			isEnabled: () => true,
			allowBackgroundUse: () => false,
			isSignedIn: () => true,
			resolveRuntime: () => runtime,
			ensureProfile: () => profileDir,
			env,
			spawnProcess: ((...args: Parameters<typeof spawn>) => {
				spawned++;
				return spawn(...args);
			}) as typeof spawn,
		});

		const blockedEvents = await collectEvents(
			blockedFn(
				model,
				normalizeContext({
					systemPrompt: "Extract.",
					messages: [{ role: "user", content: "Run extraction", timestamp: 1 }],
					tools: [],
				}),
				{ metadata: { lhBackground: true } },
			),
		);
		const blockedEnd = blockedEvents.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(blockedEnd.type, "error");
		assert.equal(blockedEnd.reason, "error");
		assert.match(blockedEnd.error.errorMessage ?? "", /background use is off/i);
		assert.equal(spawned, 0, "blocked background call must not spawn an ACP process");

		const fgEvents = await collectEvents(
			blockedFn(
				model,
				normalizeContext({
					systemPrompt: "Teach.",
					messages: [{ role: "user", content: "Hello", timestamp: 2 }],
					tools: [],
				}),
				{ metadata: { lhBackground: false } },
			),
		);
		const fgEnd = fgEvents.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(fgEnd.type, "done");
		assert.equal(fgEnd.reason, "stop");
		assert.equal(spawned, 1);

		const allowedFn = createAntigravityStream({
			isEnabled: () => true,
			allowBackgroundUse: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => runtime,
			ensureProfile: () => profileDir,
			env,
		});
		const bgAllowedEvents = await collectEvents(
			allowedFn(
				model,
				normalizeContext({
					systemPrompt: "Extract.",
					messages: [{ role: "user", content: "Run extraction", timestamp: 3 }],
					tools: [],
				}),
				{ metadata: { lhBackground: true } },
			),
		);
		const bgAllowedEnd = bgAllowedEvents.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(bgAllowedEnd.type, "done");
		assert.equal(bgAllowedEnd.reason, "stop");
	} finally {
		await shutdownAntigravityProcesses();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("createJobRunner refuses jobs before calling streamFn when backgroundUseDisallowed rejects the provider", async () => {
	const providers = [
		{ provider: ANTIGRAVITY_PROVIDER, refusal: "Antigravity background use is off in this app." },
		{ provider: "chatgpt", refusal: "ChatGPT background use is off in this app." },
		{ provider: "github-copilot", refusal: "GitHub Copilot background use is off in this app." },
	] as const;

	for (const entry of providers) {
		let streamCalls = 0;
		const chatId = `chat-bg-job-${entry.provider}`;
		const jobId = `job-bg-${entry.provider}`;
		const record: ChatRecord = {
			id: chatId,
			title: "Background gate test",
			kind: "teach",
			createdAt: "2026-12-09T00:00:00.000Z",
			updatedAt: "2026-12-09T00:00:00.000Z",
			messages: [],
		};
		let storedJob: JobRecord = {
			id: jobId,
			chatId,
			kind: "research",
			toolCallId: `call-${entry.provider}`,
			status: "running",
			createdAt: "2026-12-09T00:00:00.000Z",
			updatedAt: "2026-12-09T00:00:00.000Z",
			activity: "starting",
			input: { question: "What is X?", goal: "Learn X" },
		};
		const delivered: unknown[] = [];
		const seenProviders: string[] = [];

		const chatStore = {
			getChat: (id: string) => (id === chatId ? record : null),
		} as unknown as ChatStore;
		const jobStore = {
			getJob: (id: string) => (id === jobId ? storedJob : null),
			updateJob: (id: string, patch: Partial<JobRecord>) => {
				if (id !== jobId) return null;
				storedJob = { ...storedJob, ...patch };
				return storedJob;
			},
		} as unknown as JobStore;

		const engine: PiEngine = {
			model: {
				id: "test-model",
				name: "Test Model",
				api: "openai-responses" as never,
				provider: entry.provider,
				baseUrl: "",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128000,
				maxTokens: 8192,
			},
			level: "off",
			streamFn: () => {
				streamCalls++;
				throw new Error("streamFn must not be called when background use is disallowed");
			},
		};

		const runner = createJobRunner({
			chatStore,
			jobStore,
			deliver: async (steer) => {
				delivered.push(steer);
			},
			engineFor: () => engine,
			backgroundUseDisallowed: (provider) => {
				seenProviders.push(provider);
				return provider === entry.provider ? entry.refusal : null;
			},
		});

		await runner.runJob(jobId);

		assert.equal(streamCalls, 0);
		assert.deepEqual(seenProviders, [entry.provider]);
		assert.equal(storedJob.status, "error");
		assert.equal(storedJob.error, entry.refusal);
		assert.equal(delivered.length, 1);
		assert.deepEqual((storedJob.result as ResearchResult).sources, []);
	}
});

test("createExtractionPipeline refuses startExtraction and importNotes pre-admission when backgroundUseDisallowed rejects", async () => {
	let streamCalls = 0;
	let upsertCalls = 0;
	let admittedCalls = 0;
	const chatId = "chat-bg-extract";
	const sources: NotesSource[] = [];
	const record: ChatRecord = {
		id: chatId,
		title: "Extraction gate test",
		kind: "teach",
		createdAt: "2026-12-09T00:00:00.000Z",
		updatedAt: "2026-12-09T00:00:00.000Z",
		messages: [
			{
				id: "u1",
				role: "user",
				content: "Explain Fourier transforms in detail.",
				timestamp: 1,
			},
			{
				id: "a1",
				role: "assistant",
				api: "antigravity-acp" as never,
				provider: ANTIGRAVITY_PROVIDER,
				model: "gemini-4-neon",
				content: [{ type: "text", text: "A Fourier transform decomposes a signal into frequencies." }],
				usage: { input: 10, output: 15, cacheRead: 0, cacheWrite: 0, totalTokens: 25, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "stop",
				timestamp: 2,
			},
		],
	};

	const chatStore = {
		getChat: (id: string) => (id === chatId ? record : null),
	} as unknown as ChatStore;
	const graphStore = {
		readCoverage: () => [],
		readSources: () => sources,
		upsertSource: (source: NotesSource) => {
			upsertCalls++;
			sources.push(source);
		},
	} as unknown as GraphStore;

	const engine: PiEngine = {
		model: toPiAntigravityModel({
			id: "gemini-4-neon",
			name: "Gemini 4 Neon",
			reasoning: false,
			supportedThinkingLevels: ["off"],
			thinkingLevelMap: { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null },
			input: ["text"],
			contextWindow: 128000,
			maxTokens: 8192,
		}),
		level: "off",
		streamFn: () => {
			streamCalls++;
			throw new Error("streamFn must not be called when background use is disallowed");
		},
	};

	const pipeline = createExtractionPipeline({
		chatStore,
		graphStore,
		stageProvider: () => ANTIGRAVITY_PROVIDER,
		engineFor: () => engine,
		backgroundUseDisallowed: (provider) =>
			provider === ANTIGRAVITY_PROVIDER ? "Antigravity background use is off in this app." : null,
	});

	await assert.rejects(
		pipeline.startExtraction(chatId),
		(err: unknown) =>
			err instanceof ExtractionBackgroundDisabledError &&
			err.provider === ANTIGRAVITY_PROVIDER &&
			err.message === "Extraction requires background use. Enable it for the selected connection in Providers.",
	);

	await assert.rejects(
		pipeline.importNotes({ filePath: "notes/fourier.md", text: "Fourier notes" }, () => {
			admittedCalls++;
		}),
		(err: unknown) =>
			err instanceof NotesImportError &&
			err.outcome === "failed" &&
			err.message === "Extraction requires background use. Enable it for the selected connection in Providers.",
	);

	assert.equal(streamCalls, 0);
	assert.equal(admittedCalls, 0);
	assert.equal(upsertCalls, 0);
	assert.equal(sources.length, 0);
});
