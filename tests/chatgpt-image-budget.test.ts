import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	normalizeContext,
	type FauxResponseStep,
	type Message,
	type Model,
	type ToolResultMessage,
	type UserMessage,
} from "@earendil-works/pi-ai";
import { piEngineForSpec, piModels, type PiEngine } from "../src/agent/models.ts";
import { refreshChatGPTModels } from "../src/agent/chatgpt-bridge.ts";
import * as chatgptStreamModule from "../src/agent/chatgpt-stream.ts";
import { runPdfReaderAgent } from "../src/agent/subagents/pdf-reader.ts";
import type { HeadlessApi, RenderPdfOptions } from "../src/agent/subagents/headless.ts";

const FIXTURE = path.join(import.meta.dirname, "fixtures", "sample-3page.pdf");

const PNG_1PX = Buffer.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
	0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
	0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
	0x42, 0x60, 0x82,
]);

const EXPECTED_OMISSION_TEXT = "[Earlier image omitted to stay within request size limit.]";
const baseModel = piModels().getModel("openai", "gpt-5") as Model<"openai-responses">;

function userImageMsg(label: string, sizeBytes: number, timestamp: number): UserMessage {
	return {
		role: "user",
		content: [
			{ type: "text", text: label },
			{ type: "image", data: "A".repeat(sizeBytes), mimeType: "image/png" },
		],
		timestamp,
	};
}

function toolResultImageMsg(callId: string, label: string, sizeBytes: number, timestamp: number): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: callId,
		toolName: "view_image",
		isError: false,
		content: [
			{ type: "text", text: label },
			{ type: "image", data: "B".repeat(sizeBytes), mimeType: "image/jpeg" },
		],
		timestamp,
	};
}

describe("ChatGPT image byte budget", () => {
	it("exports CHATGPT_IMAGE_BYTE_BUDGET (30 MB) and trimChatGPTImagesToBudget", () => {
		const mod = chatgptStreamModule as Record<string, unknown>;
		assert.equal(mod.CHATGPT_IMAGE_BYTE_BUDGET, 30 * 1024 * 1024);
		assert.equal(typeof mod.trimChatGPTImagesToBudget, "function");
	});

	it("keeps newest images within budget across user and toolResult turns without mutating inputs", () => {
		const trim = (chatgptStreamModule as unknown as {
			trimChatGPTImagesToBudget: (messages: Message[], maxBytes?: number) => Message[];
		}).trimChatGPTImagesToBudget;
		assert.equal(typeof trim, "function", "trimChatGPTImagesToBudget must be exported");

		const u1 = userImageMsg("turn-1", 400, 1);
		const a1 = fauxAssistantMessage([fauxToolCall("view_image", { id: 1 }, { id: "c1" })], { stopReason: "toolUse" });
		const t1 = toolResultImageMsg("c1", "tool-1", 400, 2);
		const u2 = userImageMsg("turn-2", 400, 3);
		const u3 = {
			role: "user" as const,
			content: [
				{ type: "text" as const, text: "turn-3-text-before" },
				{ type: "image" as const, data: "C".repeat(300), mimeType: "image/png" },
				{ type: "text" as const, text: "turn-3-text-after" },
				{ type: "image" as const, data: "D".repeat(300), mimeType: "image/png" },
			],
			timestamp: 4,
		};

		const input: Message[] = [u1, a1, t1, u2, u3];
		const snapshot = JSON.stringify(input);

		// Budget = 1000 bytes: newest two images in u3 (300 + 300 = 600) + u2 (400) = 1000 fit;
		// t1 (400) and u1 (400) are over budget and must be replaced.
		const trimmed = trim(input, 1000);

		assert.equal(JSON.stringify(input), snapshot, "input messages and blocks must never be mutated");
		assert.equal(trimmed.length, input.length);

		const outU1 = (trimmed[0] as UserMessage).content as Array<{ type: string; text?: string }>;
		assert.deepEqual(outU1, [
			{ type: "text", text: "turn-1" },
			{ type: "text", text: EXPECTED_OMISSION_TEXT },
		]);

		assert.deepEqual(trimmed[1], a1, "assistant messages remain intact");

		const outT1 = (trimmed[2] as ToolResultMessage).content as Array<{ type: string; text?: string }>;
		assert.deepEqual(outT1, [
			{ type: "text", text: "tool-1" },
			{ type: "text", text: EXPECTED_OMISSION_TEXT },
		]);

		const outU2 = (trimmed[3] as UserMessage).content as Array<{ type: string; text?: string; data?: string }>;
		assert.equal(outU2[0]!.text, "turn-2");
		assert.equal(outU2[1]!.type, "image");
		assert.equal(outU2[1]!.data?.length, 400);

		const outU3 = (trimmed[4] as UserMessage).content as Array<{ type: string; text?: string; data?: string }>;
		assert.equal(outU3[0]!.text, "turn-3-text-before");
		assert.equal(outU3[1]!.type, "image");
		assert.equal(outU3[2]!.text, "turn-3-text-after");
		assert.equal(outU3[3]!.type, "image");
	});

	it("chatGPTHistory enforces the 30 MB default image budget while keeping text blocks intact", () => {
		const chunk = 10 * 1024 * 1024; // 10 MB per turn -> 40 MB total exceeds 30 MB
		const u1 = userImageMsg("oldest-turn", chunk, 1);
		const u2 = userImageMsg("second-turn", chunk, 2);
		const u3 = userImageMsg("third-turn", chunk, 3);
		const u4 = userImageMsg("newest-turn", chunk, 4);
		const logicalModel: Model<"openai-responses"> = { ...baseModel, provider: "chatgpt" };
		const ctx = normalizeContext({ messages: [u1, u2, u3, u4] });

		const transformed = chatgptStreamModule.chatGPTHistory(ctx, logicalModel);
		const outU1 = (transformed.messages[0] as UserMessage).content as Array<{ type: string; text?: string }>;
		assert.deepEqual(outU1, [
			{ type: "text", text: "oldest-turn" },
			{ type: "text", text: EXPECTED_OMISSION_TEXT },
		]);
		for (const idx of [1, 2, 3]) {
			const msg = transformed.messages[idx] as UserMessage;
			const content = msg.content as Array<{ type: string; data?: string }>;
			assert.equal(content[1]!.type, "image");
			assert.equal(content[1]!.data?.length, chunk);
		}
		assert.equal((u1.content[1] as { type: string }).type, "image", "source history must not be mutated");
	});
});

describe("ChatGPT HTTP 413 error classification and logging", () => {
	const originalSend = Object.getOwnPropertyDescriptor(process, "send");
	const originalConnected = Object.getOwnPropertyDescriptor(process, "connected");
	const realFetch = globalThis.fetch;
	const desktopMarker = process.env.LH_DESKTOP_SERVER;
	const desktopSecret = process.env.LH_DESKTOP_API_SECRET;
	const ipc = (value: unknown) => (process.emit as (name: string, value: unknown) => boolean)("message", value);
	const status = {
		available: true,
		pending: false,
		allowBackgroundUse: false,
		activeId: "scratch-account",
		accounts: [{ id: "scratch-account", email: "dummy@example.invalid", registration: "oaiapp_scratch", connected: true, planEnabled: true, background: false }],
		error: null,
	};

	before(async () => {
		process.env.LH_DESKTOP_SERVER = "1";
		process.env.LH_DESKTOP_API_SECRET = "d".repeat(64);
		Object.defineProperty(process, "connected", { configurable: true, value: true });
		Object.defineProperty(process, "send", {
			configurable: true,
			value: (message: { id: string; op: string }, callback?: () => void) => {
				queueMicrotask(() => {
					ipc({
						channel: "lh:chatgpt",
						id: message.id,
						op: message.op,
						ok: true,
						value:
							message.op === "lease"
								? { accessToken: "secret-oauth-token-must-never-log", accountId: "scratch-account", epoch: 1, authorityRevision: 1, revision: 1 }
								: { epoch: 1, authorityRevision: 1, revision: 1, status, accountId: "scratch-account", models: [{ id: baseModel.id, name: "Scratch account model" }] },
					});
				});
				callback?.();
				return true;
			},
		});
		await refreshChatGPTModels([baseModel]);
	});

	after(() => {
		if (desktopMarker === undefined) delete process.env.LH_DESKTOP_SERVER;
		else process.env.LH_DESKTOP_SERVER = desktopMarker;
		if (desktopSecret === undefined) delete process.env.LH_DESKTOP_API_SECRET;
		else process.env.LH_DESKTOP_API_SECRET = desktopSecret;
		globalThis.fetch = realFetch;
		if (originalSend) Object.defineProperty(process, "send", originalSend);
		else delete process.send;
		if (originalConnected) Object.defineProperty(process, "connected", originalConnected);
		else delete (process as { connected?: boolean }).connected;
	});

	it("chatGPTStreamError classifies 413 / too-large errors explicitly without disturbing existing classes", () => {
		const expected413 = "ChatGPT request exceeded the size limit (HTTP 413). Start a new session or use smaller images. No API-key fallback was used.";
		for (const sample of [
			"413 Payload Too Large",
			"HTTP status 413",
			"request too large",
			"Entity Too Large",
			"body too large",
			"error code: request_too_large",
		]) {
			assert.equal(chatgptStreamModule.chatGPTStreamError(sample), expected413, sample);
		}

		assert.match(chatgptStreamModule.chatGPTStreamError("429 rate limit"), /usage limit reached/);
		assert.match(chatgptStreamModule.chatGPTStreamError("subscription_sharing_usage_limit_exceeded"), /usage limit reached/);
		assert.match(chatgptStreamModule.chatGPTStreamError("401 unauthorized"), /session expired/);
		assert.match(chatgptStreamModule.chatGPTStreamError("403 forbidden"), /does not permit/);
		assert.match(chatgptStreamModule.chatGPTStreamError("incomplete terminal response"), /incomplete response/);
		assert.match(chatgptStreamModule.chatGPTStreamError("missing scope"), /permission is missing/);
		assert.match(chatgptStreamModule.chatGPTStreamError("Background use is off"), /background use is off/);
		assert.match(chatgptStreamModule.chatGPTStreamError("aborted"), /cancelled or connection closed/);
		assert.match(chatgptStreamModule.chatGPTStreamError("unknown model"), /unavailable/);
		assert.match(chatgptStreamModule.chatGPTStreamError("random socket hiccup"), /Check your connection/);
	});

	it("chatGPTStream surfaces 413 error message and logs sanitized error without leaking token or payload", async () => {
		const logged: unknown[][] = [];
		const originalError = console.error;
		console.error = (...args: unknown[]) => {
			logged.push(args);
		};
		globalThis.fetch = async () =>
			new Response(JSON.stringify({ error: { code: "request_too_large", message: "Request Entity Too Large" } }), {
				status: 413,
				headers: { "content-type": "application/json" },
			});
		try {
			const engine = piEngineForSpec({ provider: "chatgpt", id: baseModel.id }, false);
			const ctx = normalizeContext({
				messages: [userImageMsg("huge payload", 1024, 1)],
			});
			const result = await engine.streamFn(engine.model, ctx).result();
			assert.equal(result.stopReason, "error");
			assert.equal(
				result.errorMessage,
				"ChatGPT request exceeded the size limit (HTTP 413). Start a new session or use smaller images. No API-key fallback was used.",
			);
			assert.ok(logged.length >= 1, "non-aborted failure must be logged");
			const logText = logged.map((args) => args.map(String).join(" ")).join("\n");
			assert.match(logText, /\[chatgpt-stream\] stream failed:/);
			assert.ok(!logText.includes("secret-oauth-token-must-never-log"), "must never log token");
			assert.ok(!logText.includes("A".repeat(128)), "must never log image payload");
		} finally {
			console.error = originalError;
		}
	});
});

describe("pdf-reader fitLongSide cap", () => {
	function fauxEngine(steps: FauxResponseStep[], inputLimits?: Model<"openai-responses">["inputLimits"]): PiEngine {
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		faux.setResponses(steps);
		const model = inputLimits ? { ...faux.getModel(), inputLimits } : faux.getModel();
		return { model, streamFn: faux.streamSimple };
	}

	function spyHeadless(): { headless: HeadlessApi; calls: Array<{ pages: number[]; opts: RenderPdfOptions | undefined }> } {
		const calls: Array<{ pages: number[]; opts: RenderPdfOptions | undefined }> = [];
		const headless: HeadlessApi = {
			available: () => true,
			unavailableReason: () => null,
			runDemo: async () => {
				throw new Error("unused");
			},
			renderSvg: async () => {
				throw new Error("unused");
			},
			renderPdfPages: async (_pdfPath, pages, opts) => {
				calls.push({ pages, opts });
				return pages.map((page) => ({ page, png: PNG_1PX }));
			},
		};
		return { headless, calls };
	}

	it("passes fitLongSide <= 2048 to headless.renderPdfPages across model resize configs", async () => {
		const cases: Array<{ name: string; inputLimits?: Model<"openai-responses">["inputLimits"]; expectedFit: number }> = [
			{ name: "default (no resize config)", inputLimits: undefined, expectedFit: 2048 },
			{
				name: "model resize smaller than 2048",
				inputLimits: { images: { resize: { maxWidth: 1568, maxHeight: 1568, maxBytes: 4_000_000 } } },
				expectedFit: 1568,
			},
			{
				name: "model resize larger than 2048 capped at 2048",
				inputLimits: { images: { resize: { maxWidth: 4096, maxHeight: 3000, maxBytes: 4_000_000 } } },
				expectedFit: 2048,
			},
		];

		for (const c of cases) {
			const { headless, calls } = spyHeadless();
			const engine = fauxEngine(
				[
					fauxAssistantMessage([fauxToolCall("pdf_render", { pages: "1", dpi: 200 }, { id: "r1" })], { stopReason: "toolUse" }),
					fauxAssistantMessage([fauxText("Page 1 read visually (p. 1).")]),
				],
				c.inputLimits,
			);
			const result = await runPdfReaderAgent({ path: FIXTURE, question: "Read page 1" }, { engine, headless });
			assert.deepEqual(result.pagesRead, [1], c.name);
			assert.equal(calls.length, 1, c.name);
			assert.equal(calls[0]!.opts?.dpi, 200, c.name);
			assert.equal(calls[0]!.opts?.fitLongSide, c.expectedFit, c.name);
			assert.ok(typeof calls[0]!.opts?.fitLongSide === "number" && calls[0]!.opts.fitLongSide <= 2048, c.name);
		}
	});
});
