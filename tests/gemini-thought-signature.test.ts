import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { normalizeContext, type AssistantMessage, type Tool, type ToolResultMessage } from "@earendil-works/pi-ai";
import { Type } from "typebox";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-gemini-sig-"));
const originalEnv = process.env;
const originalFetch = globalThis.fetch;

process.env = {
	PATH: originalEnv.PATH,
	HOME: directory,
	NODE_ENV: "test",
	NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT,
	LH_DATA_DIR: directory,
	LH_AUTH_FILE: path.join(directory, "auth.json"),
	GEMINI_API_KEY: "dummy-gemini-api-key",
	GOOGLE_CLOUD_API_KEY: "dummy-vertex-api-key",
};
fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}");
globalThis.fetch = async () => {
	throw new Error("CLOSED: unexpected network request");
};

const { ensureGeminiFunctionCallSignatures, piEngineForSpec } = await import("../src/agent/models.ts");
const { backgroundCaptureStream, backgroundCaptureDir, createBackgroundCapture } = await import("../src/agent/background-capture.ts");

after(() => {
	process.env = originalEnv;
	globalThis.fetch = originalFetch;
	fs.rmSync(directory, { recursive: true, force: true });
});

const quizTool: Tool = {
	name: "quiz",
	description: "Ask a multiple-choice quiz question",
	parameters: Type.Object({
		question: Type.String(),
	}),
};

function googleSseResponse(text = "Next step complete."): Response {
	const event = {
		responseId: "google_test_resp_1",
		candidates: [
			{
				index: 0,
				content: { role: "model", parts: [{ text }] },
				finishReason: "STOP",
			},
		],
		usageMetadata: {
			promptTokenCount: 10,
			candidatesTokenCount: 5,
			totalTokenCount: 15,
		},
	};
	return new Response(`data: ${JSON.stringify(event)}\n\n`, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

function makeCrossModelAssistantMessage(): AssistantMessage {
	return {
		role: "assistant",
		content: [
			{
				type: "toolCall",
				id: "call_deepseek_1",
				name: "quiz",
				arguments: { question: "What is 2 + 2?" },
				thoughtSignature: "Zm9yZWlnbg==",
			},
		],
		api: "openai-completions",
		provider: "openrouter",
		model: "deepseek/deepseek-v4.1-flash",
		usage: {
			input: 10,
			output: 5,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 15,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "toolUse",
		timestamp: 2,
	};
}

function makeToolResult(toolCallId: string): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName: "quiz",
		content: [{ type: "text", text: "Answer: 4" }],
		isError: false,
		timestamp: 3,
	};
}

interface CapturedRequest {
	url: string;
	body: {
		contents?: Array<{
			role?: string;
			parts?: Array<Record<string, unknown>>;
		}>;
	};
}

async function withCapturedGoogleFetch<T>(run: (requests: CapturedRequest[]) => Promise<T>): Promise<T> {
	const previousFetch = globalThis.fetch;
	const requests: CapturedRequest[] = [];
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		const body = JSON.parse(await request.text()) as CapturedRequest["body"];
		requests.push({ url: request.url, body });
		return googleSseResponse();
	};
	try {
		return await run(requests);
	} finally {
		globalThis.fetch = previousFetch;
	}
}

describe("Gemini functionCall thoughtSignature regression (#362 part 2)", { concurrency: false }, () => {
	it("injects skip_thought_signature_validator on cross-model functionCall parts for google-generative-ai", async () => {
		const engine = piEngineForSpec({ provider: "google", id: "gemini-3-flash-preview" });
		const context = normalizeContext({
			messages: [{ role: "user", content: "Quiz me.", timestamp: 1 }, makeCrossModelAssistantMessage(), makeToolResult("call_deepseek_1")],
			tools: [quizTool],
		});

		await withCapturedGoogleFetch(async (requests) => {
			const result = await engine.streamFn(engine.model, context, {}).result();
			assert.equal(result.stopReason, "stop", result.errorMessage);
			assert.equal(requests.length, 1);

			const fnParts = (requests[0]!.body.contents ?? []).flatMap((entry) => entry.parts ?? []).filter((part) => "functionCall" in part);

			assert.equal(fnParts.length, 1);
			assert.equal(fnParts[0]!.thoughtSignature, "skip_thought_signature_validator");
		});
	});

	it("repairs only the first call of each model step, leaving native and foreign parallel siblings unsigned", async () => {
		const engine = piEngineForSpec({ provider: "google", id: "gemini-3-flash-preview" });
		const validGeminiSignature = Buffer.from("gemini-native-thought-signature").toString("base64");
		const sameModelAssistant: AssistantMessage = {
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id: "call_gemini_2",
					name: "quiz",
					arguments: { question: "What is 3 + 3?" },
					thoughtSignature: validGeminiSignature,
				},
				{
					type: "toolCall",
					id: "call_gemini_3",
					name: "quiz",
					arguments: { question: "What is 4 + 4?" },
				},
			],
			api: "google-generative-ai",
			provider: "google",
			model: "gemini-3-flash-preview",
			usage: {
				input: 10,
				output: 5,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 15,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "toolUse",
			timestamp: 4,
		};

		const foreign = makeCrossModelAssistantMessage();
		foreign.content.push({ type: "toolCall", id: "call_deepseek_2", name: "quiz", arguments: { question: "What is 1 + 1?" } });
		const context = normalizeContext({
			messages: [
				{ role: "user", content: "Quiz me.", timestamp: 1 },
				foreign,
				makeToolResult("call_deepseek_1"),
				makeToolResult("call_deepseek_2"),
				sameModelAssistant,
				makeToolResult("call_gemini_2"),
				makeToolResult("call_gemini_3"),
			],
			tools: [quizTool],
		});

		await withCapturedGoogleFetch(async (requests) => {
			const result = await engine.streamFn(engine.model, context, {}).result();
			assert.equal(result.stopReason, "stop", result.errorMessage);
			assert.equal(requests.length, 1);

			const fnParts = (requests[0]!.body.contents ?? []).flatMap((entry) => entry.parts ?? []).filter((part) => "functionCall" in part);

			assert.equal(fnParts.length, 4);
			assert.deepEqual(
				fnParts.map((part) => part.thoughtSignature),
				["skip_thought_signature_validator", undefined, validGeminiSignature, undefined],
			);
		});
	});

	it("injects skip_thought_signature_validator on cross-model functionCall parts for google-vertex", async () => {
		const engine = piEngineForSpec({ provider: "google-vertex", id: "gemini-3-flash-preview" });
		const context = normalizeContext({
			messages: [{ role: "user", content: "Quiz me.", timestamp: 1 }, makeCrossModelAssistantMessage(), makeToolResult("call_deepseek_1")],
			tools: [quizTool],
		});

		await withCapturedGoogleFetch(async (requests) => {
			const result = await engine.streamFn(engine.model, context, {}).result();
			assert.equal(result.stopReason, "stop", result.errorMessage);
			assert.equal(requests.length, 1);

			const fnParts = (requests[0]!.body.contents ?? []).flatMap((entry) => entry.parts ?? []).filter((part) => "functionCall" in part);

			assert.equal(fnParts.length, 1);
			assert.equal(fnParts[0]!.thoughtSignature, "skip_thought_signature_validator");
		});
	});

	it("runs caller options.onPayload first and guarantees signatures on both undefined and replacement returns", async () => {
		const engine = piEngineForSpec({ provider: "google", id: "gemini-3-flash-preview" });
		const context = normalizeContext({
			messages: [{ role: "user", content: "Quiz me.", timestamp: 1 }, makeCrossModelAssistantMessage(), makeToolResult("call_deepseek_1")],
			tools: [quizTool],
		});

		await withCapturedGoogleFetch(async (requests) => {
			let seenBeforeGuard: unknown;
			const first = await engine
				.streamFn(engine.model, context, {
					onPayload: (payload) => {
						seenBeforeGuard = structuredClone(payload);
						return undefined;
					},
				})
				.result();
			assert.equal(first.stopReason, "stop", first.errorMessage);
			const rawFnPart = ((seenBeforeGuard as CapturedRequest["body"]).contents ?? [])
				.flatMap((entry) => entry.parts ?? [])
				.find((part) => "functionCall" in part);
			assert.equal(rawFnPart?.thoughtSignature, undefined, "caller onPayload runs before signature injection");
			const sentFirstFnPart = (requests[0]!.body.contents ?? [])
				.flatMap((entry) => entry.parts ?? [])
				.find((part) => "functionCall" in part);
			assert.equal(sentFirstFnPart?.thoughtSignature, "skip_thought_signature_validator");

			const second = await engine
				.streamFn(engine.model, context, {
					onPayload: (payload) => {
						const record = payload as { contents: Array<Record<string, unknown>> };
						return {
							...record,
							contents: [
								...record.contents,
								{
									role: "model",
									parts: [{ functionCall: { name: "quiz", args: { question: "Injected by onPayload" } } }],
								},
								{
									role: "user",
									parts: [{ functionResponse: { name: "quiz", response: { output: "ok" } } }],
								},
							],
						};
					},
				})
				.result();
			assert.equal(second.stopReason, "stop", second.errorMessage);
			const sentSecondFnParts = (requests[1]!.body.contents ?? [])
				.flatMap((entry) => entry.parts ?? [])
				.filter((part) => "functionCall" in part);
			assert.equal(sentSecondFnParts.length, 2);
			assert.equal(sentSecondFnParts[0]!.thoughtSignature, "skip_thought_signature_validator");
			assert.equal(sentSecondFnParts[1]!.thoughtSignature, "skip_thought_signature_validator");
		});
	});

	for (const [id, expected] of [
		["gemini-flash-latest", "skip_thought_signature_validator"],
		["gemini-flash-lite-latest", "skip_thought_signature_validator"],
		["gemini-pro-latest", "skip_thought_signature_validator"],
		["gemini-2.5-flash", undefined],
		["gemma-4-31b-it", undefined],
	] as const) {
		it(`handles ${id} according to its signature requirements`, async () => {
			const engine = piEngineForSpec({ provider: "google", id });
			const context = normalizeContext({
				messages: [
					{ role: "user", content: "Quiz me.", timestamp: 1 },
					makeCrossModelAssistantMessage(),
					makeToolResult("call_deepseek_1"),
				],
				tools: [quizTool],
			});
			await withCapturedGoogleFetch(async (requests) => {
				const result = await engine.streamFn(engine.model, context, {}).result();
				assert.equal(result.stopReason, "stop", result.errorMessage);
				const part = requests[0]!.body.contents?.flatMap((entry) => entry.parts ?? []).find((part) => "functionCall" in part);
				assert.ok(part);
				assert.equal(part.thoughtSignature, expected);
			});
		});
	}

	it("keeps a non-Google caller replacement unchanged", async () => {
		const engine = piEngineForSpec({ provider: "openai", id: "gpt-4o" });
		const context = normalizeContext({ messages: [{ role: "user", content: "Quiz me.", timestamp: 1 }] });
		const contents = [{ role: "model", parts: [{ functionCall: { name: "quiz", args: {} } }] }];
		let sent: CapturedRequest["body"] | undefined;
		const result = await engine
			.streamFn(engine.model, context, {
				apiKey: "offline-fixture",
				onPayload: (payload) => ({ ...(payload as object), contents }),
				fetch: async (input, init) => {
					sent = JSON.parse(await new Request(input, init).text());
					return new Response("Fixture rejection", { status: 400 });
				},
			})
			.result();
		assert.equal(result.stopReason, "error");
		assert.deepEqual(sent?.contents, contents);
	});

	it("captures the final repaired request and leaves the original context unchanged", async () => {
		const engine = piEngineForSpec({ provider: "google", id: "gemini-3-flash-preview" });
		const context = normalizeContext({
			messages: [{ role: "user", content: "Quiz me.", timestamp: 1 }, makeCrossModelAssistantMessage(), makeToolResult("call_deepseek_1")],
			tools: [quizTool],
		});
		const original = structuredClone(context);
		process.env.LH_BACKGROUND_CAPTURE = "auditor";
		try {
			const capture = createBackgroundCapture({ role: "auditor", runId: "gemini-fixture" });
			assert.ok(capture);
			await withCapturedGoogleFetch(async (requests) => {
				const result = await backgroundCaptureStream(engine.streamFn, capture)(engine.model, context, {}).result();
				assert.equal(result.stopReason, "stop", result.errorMessage);
				const recorded = JSON.parse(fs.readFileSync(path.join(backgroundCaptureDir.current, "auditor-gemini-fixture.json"), "utf8"));
				assert.equal(recorded.request.format, "provider");
				assert.deepEqual(recorded.request.payload.contents, requests[0]!.body.contents);
				assert.deepEqual(context, original);
			});
		} finally {
			delete process.env.LH_BACKGROUND_CAPTURE;
		}
	});

	it("keeps caller exceptions and prevents dispatch", async () => {
		const engine = piEngineForSpec({ provider: "google", id: "gemini-3-flash-preview" });
		const context = normalizeContext({ messages: [{ role: "user", content: "Quiz me.", timestamp: 1 }] });
		await withCapturedGoogleFetch(async (requests) => {
			const result = await engine
				.streamFn(engine.model, context, {
					onPayload: async () => {
						throw new Error("Fixture caller refusal");
					},
				})
				.result();
			assert.equal(result.stopReason, "error");
			assert.match(result.errorMessage ?? "", /Fixture caller refusal/);
			assert.equal(requests.length, 0);
		});
	});

	it("ensureGeminiFunctionCallSignatures is pure, preserves valid signatures, and ignores non-functionCall parts", () => {
		const frozenPartMissing = Object.freeze({ functionCall: Object.freeze({ name: "quiz", args: {} }) });
		const frozenPartEmpty = Object.freeze({ functionCall: Object.freeze({ name: "quiz", args: {} }), thoughtSignature: "" });
		const frozenPartValid = Object.freeze({ functionCall: Object.freeze({ name: "quiz", args: {} }), thoughtSignature: "dGVzdA==" });
		const frozenTextPart = Object.freeze({ text: "hello" });
		const frozenEntry = Object.freeze({
			role: "model",
			parts: Object.freeze([frozenPartMissing, frozenPartEmpty, frozenPartValid, frozenTextPart]),
		});
		const frozenPayload = Object.freeze({
			model: "gemini-3-flash-preview",
			contents: Object.freeze([frozenEntry]),
		});

		const result = ensureGeminiFunctionCallSignatures(frozenPayload) as typeof frozenPayload & {
			contents: Array<{ parts: Array<Record<string, unknown>> }>;
		};

		assert.notEqual(result, frozenPayload);
		assert.equal(result.contents[0]!.parts[0]!.thoughtSignature, "skip_thought_signature_validator");
		assert.equal(result.contents[0]!.parts[1]!.thoughtSignature, "");
		assert.equal(result.contents[0]!.parts[2]!.thoughtSignature, "dGVzdA==");
		assert.equal("thoughtSignature" in result.contents[0]!.parts[3]!, false);
		assert.equal(ensureGeminiFunctionCallSignatures(null), null);
		assert.deepEqual(ensureGeminiFunctionCallSignatures({ contents: "invalid" }), { contents: "invalid" });
	});
});
