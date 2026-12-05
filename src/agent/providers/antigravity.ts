import { randomUUID } from "node:crypto";
import { execFile, execSync, spawn } from "node:child_process";
import readline from "node:readline";
import { promisify } from "node:util";
import {
	createProvider,
	createAssistantMessageEventStream,
	getCurrentSystemPrompt,
	type Api,
	type AssistantMessage,
	type JsonObject,
	type Model,
	type Provider,
	type SimpleStreamOptions,
	type ToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";

const execFileAsync = promisify(execFile);

export const ANTIGRAVITY_PROVIDER = "antigravity";

type AntigravityEffort = "low" | "medium" | "high" | "xhigh" | "max";
const EFFORT_FALLBACK_ORDER: readonly AntigravityEffort[] = ["medium", "high", "low", "xhigh", "max"];
const EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh|max)$/;
const DISPLAY_EFFORT_SUFFIX_RE = /\s*\((low|medium|high|xhigh|max)\)\s*$/i;
const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;

const CACHE_TTL_MS = 5 * 60 * 1000;
const MODELS_FETCH_TIMEOUT_MS = 15_000;

export interface ParsedAntigravityCatalog {
	models: Model<Api>[];
	variants: Map<string, Partial<Record<AntigravityEffort, string>>>;
}

interface AntigravityCatalogState {
	models: Model<Api>[];
	variants: Map<string, Partial<Record<AntigravityEffort, string>>>;
	fetchedAt: number;
	loaded: boolean;
	inflight: Promise<readonly Model<Api>[]> | null;
}

const CATALOG_STATE_KEY = Symbol.for("lh.antigravity.catalog");
const catalogGlobal = globalThis as typeof globalThis & { [CATALOG_STATE_KEY]?: AntigravityCatalogState };

function catalogState(): AntigravityCatalogState {
	return (catalogGlobal[CATALOG_STATE_KEY] ??= {
		models: [],
		variants: new Map(),
		fetchedAt: 0,
		loaded: false,
		inflight: null,
	});
}

const SHARED_MODEL_FIELDS = {
	api: "antigravity",
	provider: ANTIGRAVITY_PROVIDER,
	baseUrl: "",
	input: ["text", "image"] as ("text" | "image")[],
	// Pi-required placeholders; server DTOs and context limits project unpriced / unknown.
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 1_000_000,
	maxTokens: 65_536,
};

/**
 * Parse `agy models` stdout (`<id>  <Display Name>` per line) into grouped
 * pi-ai Model entries plus an effort → variant ID lookup map.
 *
 * Effort-suffixed IDs (`-(low|medium|high|xhigh|max)`) collapse under their
 * base model ID with a `thinkingLevelMap` enabling only the discovered
 * tiers; models without an effort suffix stay standalone (`reasoning: false`).
 */
export function parseAntigravityModelsOutput(stdout: string): ParsedAntigravityCatalog {
	const cleaned = stdout.replace(ANSI_ESCAPE_RE, "");
	const orderedKeys: string[] = [];
	const entries = new Map<
		string,
		{
			id: string;
			name: string;
			variants?: Partial<Record<AntigravityEffort, string>>;
		}
	>();

	for (const rawLine of cleaned.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		const match = line.match(/^([a-z0-9][a-z0-9._:@/-]*)\s+(.+)$/i);
		if (!match) continue;
		const rawId = match[1]!;
		const rawName = match[2]!.trim();
		if (!rawName) continue;

		const effortMatch = rawId.match(EFFORT_SUFFIX_RE);
		if (effortMatch) {
			const effort = effortMatch[1] as AntigravityEffort;
			const baseId = rawId.slice(0, -(effort.length + 1));
			if (!baseId) continue;
			const baseName = rawName.replace(DISPLAY_EFFORT_SUFFIX_RE, "").trim() || baseId;
			let entry = entries.get(baseId);
			if (!entry) {
				entry = { id: baseId, name: baseName, variants: {} };
				entries.set(baseId, entry);
				orderedKeys.push(baseId);
			}
			const variantMap = (entry.variants ??= {});
			variantMap[effort] = rawId;
		} else if (!entries.has(rawId)) {
			entries.set(rawId, { id: rawId, name: rawName });
			orderedKeys.push(rawId);
		}
	}

	const models: Model<Api>[] = [];
	const variants = new Map<string, Partial<Record<AntigravityEffort, string>>>();

	for (const key of orderedKeys) {
		const entry = entries.get(key)!;
		if (entry.variants && Object.keys(entry.variants).length > 0) {
			variants.set(entry.id, entry.variants);
			models.push({
				...SHARED_MODEL_FIELDS,
				id: entry.id,
				name: entry.name,
				reasoning: true,
				thinkingLevelMap: {
					off: null,
					minimal: null,
					low: entry.variants.low ? "low" : null,
					medium: entry.variants.medium ? "medium" : null,
					high: entry.variants.high ? "high" : null,
					xhigh: entry.variants.xhigh ? "xhigh" : null,
					max: entry.variants.max ? "max" : null,
				},
			});
		} else {
			models.push({
				...SHARED_MODEL_FIELDS,
				id: entry.id,
				name: entry.name,
				reasoning: false,
			});
		}
	}

	return { models, variants };
}

export function getAntigravityModels(): readonly Model<Api>[] {
	return catalogState().models;
}

export function resolveAntigravityModelId(modelId: string, reasoning?: string): string {
	const variantMap = catalogState().variants.get(modelId);
	if (!variantMap) return modelId;
	const normalized = reasoning === "minimal" ? "low" : reasoning;
	if (normalized && normalized in variantMap) {
		const exact = variantMap[normalized as AntigravityEffort];
		if (exact) return exact;
	}
	for (const fallback of EFFORT_FALLBACK_ORDER) {
		const id = variantMap[fallback];
		if (id) return id;
	}
	return modelId;
}

export async function refreshAntigravityModels(options?: { force?: boolean }): Promise<readonly Model<Api>[]> {
	const state = catalogState();
	if (!isAntigravityAvailable()) {
		state.models = [];
		state.variants = new Map();
		state.fetchedAt = Date.now();
		state.loaded = true;
		return state.models;
	}

	if (!options?.force && state.loaded && Date.now() - state.fetchedAt < CACHE_TTL_MS) {
		return state.models;
	}

	if (state.inflight && !options?.force) {
		return state.inflight;
	}

	let run: Promise<readonly Model<Api>[]> | null = null;
	run = (async (): Promise<readonly Model<Api>[]> => {
		try {
			const { stdout } = await execFileAsync("agy", ["models"], {
				encoding: "utf8",
				timeout: MODELS_FETCH_TIMEOUT_MS,
				maxBuffer: 1024 * 1024,
			});
			const parsed = parseAntigravityModelsOutput(stdout);
			state.models = parsed.models;
			state.variants = parsed.variants;
			state.fetchedAt = Date.now();
			state.loaded = true;
			return state.models;
		} catch (err) {
			console.warn("[antigravity] Failed to fetch live model list via 'agy models':", err instanceof Error ? err.message : err);
			return state.models;
		} finally {
			if (state.inflight === run) {
				state.inflight = null;
			}
		}
	})();

	state.inflight = run;
	return run;
}

/** Test-only helper: seed the in-memory Antigravity catalog from parsed `agy models` output. */
export function setAntigravityCatalogForTest(catalog: ParsedAntigravityCatalog): void {
	const state = catalogState();
	state.models = [...catalog.models];
	state.variants = new Map(catalog.variants);
	state.fetchedAt = Date.now();
	state.loaded = true;
	state.inflight = null;
}

/** Test-only helper: clear cached Antigravity models. */
export function resetAntigravityCatalogForTest(): void {
	const state = catalogState();
	state.models = [];
	state.variants = new Map();
	state.fetchedAt = 0;
	state.loaded = false;
	state.inflight = null;
}

function messageContentToText(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.map((part) => {
				if (typeof part === "string") return part;
				if (typeof part === "object" && part !== null) {
					const p = part as Record<string, unknown>;
					if (typeof p.text === "string") return p.text;
					if (typeof p.thinking === "string") return `[Thinking: ${p.thinking}]`;
					if (typeof p.name === "string" && p.arguments) {
						return `<tool_call>\n${JSON.stringify({ name: p.name, arguments: p.arguments })}\n</tool_call>`;
					}
				}
				return "";
			})
			.filter(Boolean)
			.join("\n");
	}
	return "";
}

export function isAntigravityAvailable(): boolean {
	try {
		const cmd = process.platform === "win32" ? "where agy" : "which agy 2>/dev/null";
		const out = execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
		return out.length > 0;
	} catch {
		return false;
	}
}

export function parseToolCallsFromText(text: string): {
	prose: string;
	toolCalls: Array<{ name: string; arguments: JsonObject }>;
} {
	const toolCallRegex = /<tool_call>\s*(?:```(?:json)?\s*)?([\s\S]*?)(?:```\s*)?<\/tool_call>/gi;
	const toolCalls: Array<{ name: string; arguments: JsonObject }> = [];
	let lastIndex = 0;
	let prose = "";
	let match: RegExpExecArray | null;

	while ((match = toolCallRegex.exec(text)) !== null) {
		prose += text.slice(lastIndex, match.index);
		lastIndex = match.index + match[0].length;
		const jsonStr = (match[1] ?? "").trim();
		try {
			const parsed = JSON.parse(jsonStr);
			if (parsed && typeof parsed.name === "string") {
				toolCalls.push({
					name: parsed.name,
					arguments: (parsed.arguments ?? {}) as JsonObject,
				});
			}
		} catch (err) {
			console.error("Failed to parse tool call JSON:", jsonStr, err);
		}
	}
	prose += text.slice(lastIndex);

	if (toolCalls.length === 0 && text.includes("<tool_call>")) {
		const startIdx = text.indexOf("<tool_call>");
		const unclosed = text.slice(startIdx + "<tool_call>".length).trim();
		const cleaned = unclosed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
		try {
			const parsed = JSON.parse(cleaned);
			if (parsed && typeof parsed.name === "string") {
				toolCalls.push({
					name: parsed.name,
					arguments: (parsed.arguments ?? {}) as JsonObject,
				});
				prose = text.slice(0, startIdx);
			}
		} catch {
			// incomplete JSON
		}
	}

	return { prose: prose.trim(), toolCalls };
}

export function formatTranscript(context: TranscriptContext): string {
	const systemPrompt = getCurrentSystemPrompt(context.messages);
	const tools = getCurrentTools(context.messages);
	const sections: string[] = [];

	if (systemPrompt && systemPrompt.trim().length > 0) {
		sections.push(`Instructions:\n${systemPrompt.trim()}`);
	}

	if (tools && tools.length > 0) {
		const toolDocs = tools
			.map((t) => {
				const params = t.parameters ? JSON.stringify(t.parameters) : "{}";
				return `- **${t.name}**: ${t.description}\n  Parameters JSON Schema: ${params}`;
			})
			.join("\n");

		sections.push(
			`# Tools Available\n` +
			`You have access to the following tools to interact with the learning harness and learner:\n\n` +
			`${toolDocs}\n\n` +
			`## Tool Calling Instructions\n` +
			`When you need to ask a question (using probe, quiz, ask_user_question, etc.) or execute an action:\n` +
			`1. Output any introductory prose, feedback, or pedagogical reasoning first.\n` +
			`2. Call the tool using a single <tool_call> block containing a valid JSON object:\n` +
			`<tool_call>\n` +
			`{\n` +
			`  "name": "<tool_name>",\n` +
			`  "arguments": {\n` +
			`    "<parameter_name>": <value>\n` +
			`  }\n` +
			`}\n` +
			`</tool_call>\n` +
			`3. End your turn immediately after closing </tool_call> so the learner can answer in the interactive dock.`
		);
	}

	for (const msg of context.messages) {
		if (msg.role === "system") continue;
		const text = messageContentToText(msg.content);
		if (!text.trim()) continue;

		if (msg.role === "user") {
			sections.push(`User:\n${text.trim()}`);
		} else if (msg.role === "assistant") {
			sections.push(`Assistant:\n${text.trim()}`);
		} else if (msg.role === "toolResult") {
			const toolName = (msg as Record<string, unknown>).toolName ?? "tool";
			sections.push(`[Tool Result (${toolName})]:\n${text.trim()}`);
		}
	}

	return sections.join("\n\n");
}

function streamAntigravity(
	requestModel: Model<Api>,
	context: TranscriptContext,
	streamOptions?: SimpleStreamOptions,
) {
	const outer = createAssistantMessageEventStream();

	const startTime = Date.now();
	const prompt = formatTranscript(context);
	const resolvedModelId = resolveAntigravityModelId(requestModel.id, streamOptions?.reasoning);

	const args = [
		"--output-format", "stream-json",
		"--model", resolvedModelId,
	];

	const child = spawn("agy", args, {
		stdio: ["pipe", "pipe", "pipe"],
		env: { ...process.env },
	});

	child.on("error", (err: NodeJS.ErrnoException) => {
		partialMessage.stopReason = "error";
		partialMessage.errorMessage = err?.code === "ENOENT"
			? "Google Antigravity CLI ('agy') was not found in PATH. Please install or authenticate agy."
			: (err?.message ?? "Failed to spawn agy");
		outer.push({ type: "error", reason: "error", error: partialMessage });
		outer.end(partialMessage);
	});

	if (streamOptions?.signal) {
		streamOptions.signal.addEventListener("abort", () => {
			child.kill("SIGTERM");
		});
	}

	let rawOutput = "";
	let textStarted = false;
	let textEmitted = "";
	let textClosed = false;
	let emittedToolCallsCount = 0;
	let inputTokens = 0;
	let outputTokens = 0;

	const partialMessage: AssistantMessage = {
		role: "assistant",
		content: [],
		api: requestModel.api,
		provider: "antigravity",
		model: requestModel.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: startTime,
	};

	outer.push({ type: "start", partial: partialMessage });

	const rl = readline.createInterface({ input: child.stdout });

	rl.on("line", (line) => {
		const trimmed = line.trim();
		if (!trimmed) return;
		try {
			const data = JSON.parse(trimmed);
			if (data.event === "step_update" && data.step_update) {
				const update = data.step_update;
				if (update.text_delta) {
					rawOutput += update.text_delta;

					const toolCallIdx = rawOutput.indexOf("<tool_call>");

					if (toolCallIdx === -1) {
						const partialTag = rawOutput.match(/<(?:\/?tool_call.*)?$/);
						const safeIndex = partialTag ? partialTag.index! : rawOutput.length;
						const chunkToEmit = rawOutput.slice(textEmitted.length, safeIndex);
						if (chunkToEmit.length > 0) {
							if (!textStarted) {
								textStarted = true;
								outer.push({
									type: "text_start",
									contentIndex: 0,
									partial: partialMessage,
								});
							}
							textEmitted += chunkToEmit;
							partialMessage.content = [{ type: "text", text: textEmitted }];
							outer.push({
								type: "text_delta",
								contentIndex: 0,
								delta: chunkToEmit,
								partial: partialMessage,
							});
						}
					} else {
						const proseBefore = rawOutput.slice(textEmitted.length, toolCallIdx);
						if (proseBefore.length > 0) {
							if (!textStarted) {
								textStarted = true;
								outer.push({
									type: "text_start",
									contentIndex: 0,
									partial: partialMessage,
								});
							}
							textEmitted += proseBefore;
							partialMessage.content = [{ type: "text", text: textEmitted }];
							outer.push({
								type: "text_delta",
								contentIndex: 0,
								delta: proseBefore,
								partial: partialMessage,
							});
						}
						if (textStarted && !textClosed) {
							textClosed = true;
							outer.push({
								type: "text_end",
								contentIndex: 0,
								content: textEmitted,
								partial: partialMessage,
							});
						}

						const { toolCalls } = parseToolCallsFromText(rawOutput);
						while (emittedToolCallsCount < toolCalls.length) {
							const call = toolCalls[emittedToolCallsCount];
							if (call) {
								const toolCall: ToolCall = {
									type: "toolCall",
									id: `call_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
									name: call.name,
									arguments: call.arguments,
								};
								const contentIndex = partialMessage.content.length;
								partialMessage.content.push(toolCall);
								outer.push({ type: "toolcall_start", contentIndex, partial: partialMessage });
								outer.push({ type: "toolcall_end", contentIndex, toolCall, partial: partialMessage });
								partialMessage.stopReason = "toolUse";
							}
							emittedToolCallsCount++;
						}
					}
				}
				if (update.usage) {
					inputTokens = update.usage.input_tokens ?? inputTokens;
					outputTokens = update.usage.output_tokens ?? outputTokens;
				}
			} else if (data.event === "result" && data.result) {
				if (data.result.usage) {
					inputTokens = data.result.usage.input_tokens ?? inputTokens;
					outputTokens = data.result.usage.output_tokens ?? outputTokens;
				}
			}
		} catch {
			// ignore non-json log lines
		}
	});

	let stderrText = "";
	child.stderr.on("data", (chunk: Buffer | string) => {
		stderrText += chunk.toString();
	});

	child.on("close", (code) => {
		if (textStarted && !textClosed) {
			textClosed = true;
			outer.push({
				type: "text_end",
				contentIndex: 0,
				content: textEmitted,
				partial: partialMessage,
			});
		}

		const { toolCalls } = parseToolCallsFromText(rawOutput);
		while (emittedToolCallsCount < toolCalls.length) {
			const call = toolCalls[emittedToolCallsCount];
			if (call) {
				const toolCall: ToolCall = {
					type: "toolCall",
					id: `call_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
					name: call.name,
					arguments: call.arguments,
				};
				const contentIndex = partialMessage.content.length;
				partialMessage.content.push(toolCall);
				outer.push({ type: "toolcall_start", contentIndex, partial: partialMessage });
				outer.push({ type: "toolcall_end", contentIndex, toolCall, partial: partialMessage });
				partialMessage.stopReason = "toolUse";
			}
			emittedToolCallsCount++;
		}

		partialMessage.usage = {
			input: inputTokens,
			output: outputTokens,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: inputTokens + outputTokens,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		};

		if (code !== 0 && partialMessage.content.length === 0) {
			partialMessage.stopReason = "error";
			partialMessage.errorMessage = stderrText.trim() || `agy exited with code ${code}`;
			outer.push({ type: "error", reason: "error", error: partialMessage });
			outer.end(partialMessage);
			return;
		}

		const reason = partialMessage.stopReason === "toolUse" ? "toolUse" : "stop";
		outer.push({ type: "done", reason, message: partialMessage });
		outer.end(partialMessage);
	});

	child.stdin.end(prompt, "utf-8");

	return outer;
}

export function antigravityProvider(): Provider<Api> {
	const base = createProvider({
		id: ANTIGRAVITY_PROVIDER,
		name: "Google Antigravity",
		auth: {
			apiKey: {
				name: "Antigravity Ambient",
				resolve: async () => ({
					auth: {},
					source: "local-agy",
				}),
				check: async () => ({
					source: "local-agy",
					type: "api_key",
				}),
			},
		},
		models: [],
		api: {
			stream: streamAntigravity,
			streamSimple: streamAntigravity,
		},
	});
	return {
		...base,
		getModels: () => [...getAntigravityModels()],
		getAllModels: () => [...getAntigravityModels()],
	};
}
