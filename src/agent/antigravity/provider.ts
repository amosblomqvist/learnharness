import { execFile, type ExecFileOptions } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createAssistantMessageEventStream, createProvider, type Api, type AssistantMessage, type Model, type SimpleStreamOptions, type StreamFunction, type ToolCall } from "@earendil-works/pi-ai";
import { toToolDeclaration } from "@earendil-works/pi-ai/utils/transcript";
import { externalCliEnv } from "../../core/auth-env.ts";
import { ANTIGRAVITY_LABEL, ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";
import { toClaudeInput } from "../claude-code/transcript.ts";

const API = "antigravity-cli";
const MODELS = [
	["gemini-4-hydrogen-low", "Gemini 4 Hydrogen"],
	["gemini-4-carbon-low", "Gemini 4 Carbon"],
	["gemini-4-neon-low", "Gemini 4 Neon"],
] as const;

export function getAntigravityBinary(): string | null {
	const name = process.platform === "win32" ? "agy.exe" : "agy";
	const dirs = [...(process.env.PATH ?? "").split(delimiter).filter(Boolean), join(homedir(), ".local", "bin")];
	for (const dir of dirs) {
		const file = resolve(dir, name);
		try {
			accessSync(file, constants.X_OK);
			if (statSync(file).isFile()) return file;
		} catch { /* Try the next directory. */ }
	}
	return null;
}

const CLI_SETTINGS = JSON.stringify({
	modelProvider: "",
	agentMode: "",
	toolPermission: "strict",
	allowNonWorkspaceAccess: false,
	permissions: { deny: ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)"] },
});

const OUTPUT_SCHEMA = JSON.stringify({
	type: "object",
	properties: {
		text: { type: "string" },
		tool: { type: "string" },
		arguments: { type: "string" },
	},
	required: ["text", "tool", "arguments"],
});

function accountEnvironment() {
	const env = externalCliEnv();
	for (const name of [
		"GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI",
		"GOOGLE_GENAI_USE_ENTERPRISE", "GOOGLE_APPLICATION_CREDENTIALS",
		"GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GCLOUD_PROJECT",
	]) delete env[name];
	return env;
}

type RunCli = (file: string, args: string[], options: ExecFileOptions, input: string) => Promise<string>;

const runCli: RunCli = (file, args, options, input) => new Promise((resolve, reject) => {
	const child = execFile(file, args, { ...options, encoding: "utf8" }, (error, stdout, stderr) => {
		if (!error) resolve(stdout);
		else if (/authentication required|not logged in|login required/i.test(stderr)) {
			reject(new Error("Sign in to your Google account in Antigravity CLI (agy), then try again."));
		} else reject(new Error("Antigravity CLI failed. Check your sign-in, model access, and quota in agy."));
	});
	child.stdin?.on("error", () => { /* Process failure is handled by the callback. */ });
	child.stdin?.end(input);
});

function parseResult(stdout: string) {
	const results = stdout.trim().split("\n").map((line) => JSON.parse(line)).filter((line) => line.event === "result");
	const result = results[0]?.result;
	const output = result?.structured_output;
	if (results.length !== 1 || result.status !== "SUCCESS" ||
		typeof output?.text !== "string" || typeof output.tool !== "string" || typeof output.arguments !== "string") {
		throw new Error("Antigravity CLI did not return a complete structured response.");
	}
	return { output, usage: result.usage };
}

function tokenCount(value: unknown): number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function createAntigravityStream(findBinary = getAntigravityBinary, run = runCli): StreamFunction<Api, SimpleStreamOptions> {
	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		const message: AssistantMessage = {
			role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "pending", timestamp: Date.now(),
		};
		void (async () => {
			let cwd: string | undefined;
			try {
				options?.signal?.throwIfAborted();
				const binary = findBinary();
				if (!binary) throw new Error("Install Antigravity CLI (agy) and sign in with your Google account.");
				const replay = context.messages.filter((message) =>
					message.role !== "assistant" || (message.stopReason !== "error" && message.stopReason !== "aborted"));
				const { systemPrompt, tools, userContent } = toClaudeInput(replay);
				if (userContent.some((block) => block.type === "image")) throw new Error("Antigravity CLI supports text input in LearnHarness.");
				const prompt = [
					systemPrompt,
					"Follow the LearnHarness transcript below. Use only the LearnHarness tools listed here. Never use Antigravity's own tools.",
					"To request one LearnHarness tool, return its exact name in tool and a JSON object encoded as a string in arguments. Use text for any learner-facing message. If you do not need a tool, return an empty tool and arguments '{}'.",
					JSON.stringify(tools.map(toToolDeclaration)),
					"<learnharness-transcript>",
					...userContent.flatMap((block) => block.type === "text" ? [block.text] : []),
					"</learnharness-transcript>",
				].join("\n\n");
				cwd = await mkdtemp(join(tmpdir(), "learnharness-agy-"));
				const args = [
					"--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands",
					"--model", model.id, "--settings", CLI_SETTINGS, "--json-schema", OUTPUT_SCHEMA,
				];
				stream.push({ type: "start", partial: message });
				const stdout = await run(binary, args, {
					cwd, env: accountEnvironment(), windowsHide: true, signal: options?.signal,
					timeout: 120_000, maxBuffer: 8 * 1024 * 1024, killSignal: "SIGKILL",
				}, JSON.stringify({ event: "user", message: { content: prompt } }) + "\n");
				options?.signal?.throwIfAborted();
				const { output, usage } = parseResult(stdout);
				const cacheRead = tokenCount(usage?.cache_read_tokens);
				const input = Math.max(0, tokenCount(usage?.input_tokens) - cacheRead);
				const outputTokens = tokenCount(usage?.output_tokens) + tokenCount(usage?.thinking_tokens);
				Object.assign(message.usage, { input, output: outputTokens, cacheRead, totalTokens: input + cacheRead + outputTokens });
				let toolCall: ToolCall | undefined;
				if (output.tool) {
					if (!tools.some((tool) => tool.name === output.tool)) throw new Error("Antigravity requested an unavailable LearnHarness tool.");
					const args: unknown = JSON.parse(output.arguments);
					if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Antigravity returned invalid tool arguments.");
					toolCall = { type: "toolCall", id: randomUUID(), name: output.tool, arguments: args as ToolCall["arguments"] };
				}
				if (!toolCall && !output.text.trim()) throw new Error("Antigravity returned an empty response.");
				if (output.text.trim()) {
					message.content.push({ type: "text", text: "" });
					stream.push({ type: "text_start", contentIndex: 0, partial: message });
					message.content[0] = { type: "text", text: output.text };
					stream.push({ type: "text_delta", contentIndex: 0, delta: output.text, partial: message });
					stream.push({ type: "text_end", contentIndex: 0, content: output.text, partial: message });
				}
				if (toolCall) {
					const contentIndex = message.content.push(toolCall) - 1;
					stream.push({ type: "toolcall_start", contentIndex, partial: message });
					stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: message });
				}
				message.stopReason = output.tool ? "toolUse" : "stop";
				stream.push({ type: "done", reason: message.stopReason, message });
			} catch (error) {
				message.stopReason = options?.signal?.aborted ? "aborted" : "error";
				message.errorMessage = message.stopReason === "aborted" ? "Request was aborted" :
					error instanceof SyntaxError ? "Antigravity returned an invalid response." :
					error instanceof Error ? error.message : "Antigravity request failed.";
				stream.push({ type: "error", reason: message.stopReason, error: message });
			} finally {
				stream.end();
				if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => {});
			}
		})();
		return stream;
	};
}

export function createAntigravityProvider() {
	const stream = createAntigravityStream();
	const models: Model<Api>[] = MODELS.map(([id, name]) => ({
		id, name, api: API, provider: ANTIGRAVITY_PROVIDER, baseUrl: "",
		input: ["text"], reasoning: false, contextWindow: 128_000, maxTokens: 32_000,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	}));
	return createProvider({
		id: ANTIGRAVITY_PROVIDER, name: ANTIGRAVITY_LABEL,
		auth: { apiKey: { name: ANTIGRAVITY_LABEL, resolve: async () => ({ auth: {}, source: "agy CLI" }) } },
		models, api: { stream, streamSimple: stream },
	});
}
