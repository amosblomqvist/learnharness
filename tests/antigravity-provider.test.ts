import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { piModels, piEngineForSpec } from "../src/agent/models.ts";
import {
	formatTranscript,
	parseToolCallsFromText,
	isAntigravityAvailable,
	parseAntigravityModelsOutput,
	resolveAntigravityModelId,
	setAntigravityCatalogForTest,
	resetAntigravityCatalogForTest,
} from "../src/agent/providers/antigravity.ts";
import { providerKeyPresent } from "../src/server/keys.ts";
import { catalogContextLimits, modelCatalog, toModelDto } from "../src/server/model-catalog.ts";

const SAMPLE_AGY_MODELS_OUTPUT = [
	"",
	"\x1b[2Kgemini-4-neon-high             Gemini 4 Neon (High)",
	"gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)",
	"gemini-4-neon-medium           Gemini 4 Neon (Medium)",
	"gemini-4-neon-low              Gemini 4 Neon (Low)",
	"gemini-4-carbon-medium         Gemini 4 Carbon (Medium)",
	"gemini-4-carbon-high           Gemini 4 Carbon (High)",
	"gemini-4-carbon-low            Gemini 4 Carbon (Low)",
	"gemini-pro-orchestrator-neon   Orchestrator (Neon)",
	"gemini-pro-orchestrator        Orchestrator (Carbon)",
	"claude-sonnet-5-5-low          Claude Sonnet 5.5 (Low)",
	"claude-sonnet-5-5-medium       Claude Sonnet 5.5 (Medium)",
	"claude-sonnet-5-5-high         Claude Sonnet 5.5 (High)",
].join("\n");

describe("Antigravity Provider (Zero-Key Ambient)", () => {
	afterEach(() => {
		resetAntigravityCatalogForTest();
	});

	it("parses `agy models` output, collapses effort variants, and preserves standalone entries", () => {
		const parsed = parseAntigravityModelsOutput(SAMPLE_AGY_MODELS_OUTPUT);
		assert.deepEqual(
			parsed.models.map((m) => m.id),
			[
				"gemini-4-neon",
				"gemini-4-carbon",
				"gemini-pro-orchestrator-neon",
				"gemini-pro-orchestrator",
				"claude-sonnet-5-5",
			],
		);

		const neon = parsed.models.find((m) => m.id === "gemini-4-neon")!;
		assert.equal(neon.name, "Gemini 4 Neon");
		assert.equal(neon.reasoning, true);
		assert.deepEqual(getSupportedThinkingLevels(neon), ["low", "medium", "high", "xhigh"]);

		const sonnet = parsed.models.find((m) => m.id === "claude-sonnet-5-5")!;
		assert.equal(sonnet.name, "Claude Sonnet 5.5");
		assert.deepEqual(getSupportedThinkingLevels(sonnet), ["low", "medium", "high"]);

		const orchestrator = parsed.models.find((m) => m.id === "gemini-pro-orchestrator-neon")!;
		assert.equal(orchestrator.name, "Orchestrator (Neon)");
		assert.equal(orchestrator.reasoning, false);
		assert.deepEqual(getSupportedThinkingLevels(orchestrator), ["off"]);
	});

	it("resolves grouped base model IDs + reasoning effort back to exact agy variant IDs", () => {
		setAntigravityCatalogForTest(parseAntigravityModelsOutput(SAMPLE_AGY_MODELS_OUTPUT));

		assert.equal(resolveAntigravityModelId("gemini-4-neon", "xhigh"), "gemini-4-neon-xhigh");
		assert.equal(resolveAntigravityModelId("gemini-4-neon", "high"), "gemini-4-neon-high");
		assert.equal(resolveAntigravityModelId("gemini-4-neon", "minimal"), "gemini-4-neon-low");
		assert.equal(resolveAntigravityModelId("gemini-4-neon"), "gemini-4-neon-medium");
		assert.equal(resolveAntigravityModelId("claude-sonnet-5-5", "xhigh"), "claude-sonnet-5-5-medium");
		assert.equal(resolveAntigravityModelId("gemini-pro-orchestrator-neon", "high"), "gemini-pro-orchestrator-neon");
	});

	it("exposes dynamically discovered Antigravity models through piModels() and piEngineForSpec", () => {
		const parsed = parseAntigravityModelsOutput(SAMPLE_AGY_MODELS_OUTPUT);
		setAntigravityCatalogForTest(parsed);

		const models = piModels();
		for (const def of parsed.models) {
			const model = models.getModel("antigravity", def.id);
			assert.ok(model, `Expected model antigravity:${def.id} to exist`);
			assert.equal(model.provider, "antigravity");
		}

		const engine = piEngineForSpec({
			provider: "antigravity",
			id: "gemini-4-neon",
			thinkingLevel: "xhigh",
		});
		assert.equal(engine.model.id, "gemini-4-neon");
		assert.equal(engine.level, "xhigh");
		assert.equal(typeof engine.streamFn, "function");
	});

	it("providerKeyPresent('antigravity') reflects whether agy CLI is installed", () => {
		assert.equal(providerKeyPresent("antigravity"), isAntigravityAvailable());
	});

	it("projects cost, contextWindow, and maxTokens as null in DTOs and excludes Antigravity from catalogContextLimits", () => {
		const parsed = parseAntigravityModelsOutput(SAMPLE_AGY_MODELS_OUTPUT);
		setAntigravityCatalogForTest(parsed);

		const neon = parsed.models.find((m) => m.id === "gemini-4-neon")!;
		const dto = toModelDto(neon);
		assert.equal(dto.cost, null);
		assert.equal(dto.contextWindow, null);
		assert.equal(dto.maxTokens, null);
		assert.deepEqual(dto.supportedLevels, ["low", "medium", "high", "xhigh"]);

		const limits = catalogContextLimits();
		assert.equal(limits.has("antigravity:gemini-4-neon"), false);

		if (isAntigravityAvailable()) {
			const catalog = modelCatalog();
			const agyModels = catalog.models.filter((m) => m.provider === "antigravity");
			assert.equal(agyModels.length, parsed.models.length);
			assert.ok(agyModels.every((m) => m.cost === null && m.contextWindow === null && m.maxTokens === null));
		}
	});

	it("formats conversation transcripts cleanly for agy CLI ingestion", () => {
		const formatted = formatTranscript({
			messages: [
				{
					role: "system",
					content: "You are an expert tutor.",
					timestamp: 1,
				},
				{
					role: "user",
					content: "What is an eigenvalue?",
					timestamp: 2,
				},
				{
					role: "assistant",
					content: [{ type: "text", text: "An eigenvalue is a scalar..." }],
					api: "antigravity",
					provider: "antigravity",
					model: "gemini-4-neon",
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					stopReason: "stop",
					timestamp: 3,
				},
			],
		} as any);

		assert.ok(formatted.includes("Instructions:\nYou are an expert tutor."));
		assert.ok(formatted.includes("User:\nWhat is an eigenvalue?"));
		assert.ok(formatted.includes("Assistant:\nAn eigenvalue is a scalar..."));
	});

	it("parses tool calls cleanly from <tool_call> tags and extracts prose", () => {
		const raw = `Let us assess your knowledge.\n\n<tool_call>\n{\n  "name": "probe",\n  "arguments": {\n    "question": "What is trace(A)?",\n    "options": ["Sum of eigenvalues", "Product of eigenvalues"],\n    "answer": "Sum of eigenvalues"\n  }\n}\n</tool_call>`;
		const parsed = parseToolCallsFromText(raw);
		assert.equal(parsed.prose, "Let us assess your knowledge.");
		assert.equal(parsed.toolCalls.length, 1);
		const first = parsed.toolCalls[0];
		assert.ok(first);
		assert.equal(first.name, "probe");
		assert.equal((first.arguments as any).question, "What is trace(A)?");
	});

	it("parses tool calls wrapped in markdown code blocks inside <tool_call>", () => {
		const raw = `<tool_call>\n\`\`\`json\n{\n  "name": "ask_user_question",\n  "arguments": { "question": "What is your goal?" }\n}\n\`\`\`\n</tool_call>`;
		const parsed = parseToolCallsFromText(raw);
		assert.equal(parsed.prose, "");
		assert.equal(parsed.toolCalls.length, 1);
		const first = parsed.toolCalls[0];
		assert.ok(first);
		assert.equal(first.name, "ask_user_question");
		assert.equal((first.arguments as any).question, "What is your goal?");
	});

	it("formats tools in transcript when tools are provided in system message", () => {
		const formatted = formatTranscript({
			messages: [
				{
					role: "system",
					content: "Base tutor instructions.",
					toolsAdded: [
						{
							name: "probe",
							description: "Ask a multiple choice diagnostic question",
							parameters: {
								type: "object",
								properties: { question: { type: "string" } },
							},
						},
					],
					timestamp: 1,
				},
				{
					role: "user",
					content: "I want to learn linear algebra.",
					timestamp: 2,
				},
			],
		} as any);

		assert.ok(formatted.includes("# Tools Available"));
		assert.ok(formatted.includes("- **probe**: Ask a multiple choice diagnostic question"));
		assert.ok(formatted.includes("<tool_call>"));
	});
});
