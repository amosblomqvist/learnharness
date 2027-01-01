import { type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";

import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type StopReason,
	type StreamFunction,
	type ThinkingLevel,
	type ToolCall,
	type ToolResultMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import type { AnthropicEffort } from "@earendil-works/pi-ai/api/anthropic-messages";
import { parseStreamingJson, parseToolCallArguments } from "@earendil-works/pi-ai/utils/json-parse";

import { externalCliEnv } from "../../core/auth-env.ts";
import { SEND_TO_USER_TOOL, type LhMessage } from "../../core/native-messages.ts";
import { QUIZ_MECHANIC_PAIRS } from "../../core/pending.ts";
import { offerWorkerContinuation } from "../worker-request-admission.ts";
import { savedWorkAvailable } from "../saved-work-consumption.ts";
import { ClaudeLaunchError, createClaudeLauncher } from "./launch.ts";
import { parseCliLine, type CliBlock, type CliEvent, type CliStopDetails, type CliUsage } from "./cli-events.ts";
import { ClaudeCodeError } from "./constants.ts";
import { ContextWindowProbe } from "./context-window.ts";
import { addLiveProcess, getLiveProcess, removeLiveProcess, type LiveProcess } from "./live-processes.ts";
import { configurationForReuse, conversationForReuse } from "./reuse-context.ts";
import { markRejectedSendToUser, type SendToUserRejection } from "./rejected-output.ts";
import { createToolBridge, MCP_TOOL_PREFIX, toolNameFromMcp, type PendingToolCall, type ToolBridge } from "./tool-bridge.ts";
import { toClaudeInput, toStreamJsonLine } from "./transcript.ts";
import { claimResume, publishResume, type ClaudeResumeLink, type ResumePoint, type ResumeSetup } from "./resume.ts";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai/utils/transcript";

export interface ClaudeStreamOptions extends SimpleStreamOptions {
	/** Host-only authority for new work; not part of CLI configuration/identity. */
	assertDispatch?: () => void;
	/** Host-only: save this lesson's CLI session and resume it. Absent keeps CLI persistence off. */
	claudeResume?: ClaudeResumeLink;
}
type RunClaudeOptions = { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal; assertDispatch?: () => void };

type ClaudeChild = ChildProcessWithoutNullStreams | null;
export type RunClaude = (args: string[], options: RunClaudeOptions) => ClaudeChild | Promise<ClaudeChild>;

// A held MCP call lasts until pi calls back with the tool result, which for a question tool is
// whenever the learner answers; this must outlast the live-process idle timeout so the CLI never
// times out first.
// A held call sends no progress, so the CLI's separate idle timeout (300 s by default) needs
// the same bound, or it aborts an unanswered question first.
const MCP_TOOL_TIMEOUT_MS = 30 * 60_000;

const PRIVATE_FILE_MODE = 0o600;

const EFFORTS: Record<ThinkingLevel, AnthropicEffort> = {
	minimal: "low",
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max",
};

const STOP_REASONS: Record<string, StopReason> = {
	end_turn: "stop",
	pause_turn: "stop",
	stop_sequence: "stop",
	max_tokens: "length",
	tool_use: "toolUse",
	refusal: "error",
};

const REFUSAL_MESSAGE = "The model refused to complete the request";
const ABORT_MESSAGE = "Request was aborted";
const START_FAILED_MESSAGE = "claude CLI failed to start";
const NO_STOP_REASON_MESSAGE = "claude CLI ended the message without a stop reason";
const NOT_STREAMED_MESSAGE = "claude CLI finished without streaming its response";
const NOT_SIGNED_IN_ERROR = "authentication_failed";

export function toEffort(level: ThinkingLevel | undefined): AnthropicEffort {
	return level ? EFFORTS[level] : "medium";
}

type ClaudeArgsInput = {
	model: string;
	effort: AnthropicEffort;
	systemPromptFile: string;
	mcpConfigFile: string;
	allowedTools: string[];
	session?: { id: string; resume: boolean };
};

export function toClaudeArgs(input: ClaudeArgsInput): string[] {
	return [
		"-p",
		"--input-format",
		"stream-json",
		"--output-format",
		"stream-json",
		"--verbose",
		"--include-partial-messages",
		"--model",
		input.model,
		"--effort",
		input.effort,
		"--system-prompt-file",
		input.systemPromptFile,
		"--tools",
		"",
		"--strict-mcp-config",
		"--mcp-config",
		input.mcpConfigFile,
		// Keep native user auth/routing, but override its instruction channels.
		// Settings env can replace inherited env, so pin the memory switch here too.
		"--setting-sources",
		"user",
		"--settings",
		JSON.stringify({ disableAllHooks: true, outputStyle: "default", env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" } }),
		"--disable-slash-commands",
		...(input.session ? [input.session.resume ? "--resume" : "--session-id", input.session.id] : ["--no-session-persistence"]),
		"--permission-mode",
		"default",
		"--permission-prompts",
		"none",
		...(input.allowedTools.length > 0 ? ["--allowedTools", input.allowedTools.join(",")] : []),
	];
}

function createOutput(model: Model<Api>): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: Date.now(),
	};
}

function getAssistantErrorMessage(error: string, text: string): string {
	return error === NOT_SIGNED_IN_ERROR ? ClaudeCodeError.NotSignedIn : text || error;
}

function formatRefusalMessage(details?: CliStopDetails): string {
	const category = details?.category?.trim();
	const explanation = details?.explanation?.trim();
	const label = category ? `${REFUSAL_MESSAGE} (${category})` : REFUSAL_MESSAGE;
	return explanation ? `${label}: ${explanation}` : label;
}

/** A finished input must parse without repair; absent input deltas represent empty arguments. */
function isParsableToolInput(json: string): boolean {
	if (json === "") return true;
	try {
		JSON.parse(json);
		return true;
	} catch {
		return false;
	}
}

// Runtime metadata can come from caller-supplied declarations or options.
function diagnosticIdentifier(value: string | undefined): string {
	return typeof value === "string" && value.length > 0 && value.length <= 128 && !/[^A-Za-z0-9_.:-]/.test(value) ? value : "unknown";
}

/** Return the quizzing tool names swapped out by the currently declared mechanic pair. */
function switchedQuizToolNames(declared: ReadonlySet<string>): ReadonlySet<string> {
	const counterparts = new Set<string>();
	for (const [choice, free] of QUIZ_MECHANIC_PAIRS) {
		if (declared.has(choice) && !declared.has(free)) counterparts.add(free);
		else if (declared.has(free) && !declared.has(choice)) counterparts.add(choice);
	}
	return counterparts;
}

class ClaudeTurn {
	private readonly output: AssistantMessage & Pick<LhMessage, "cliContextWindow">;
	private readonly contentIndexes = new Map<number, number>();
	private readonly partialJson = new Map<number, string>();
	private readonly toolBlocks = new Map<number, ToolCall>();
	private readonly intents: ToolCall[] = [];
	/** Where the current CLI message began, so an abandoned attempt can be rolled back. */
	private messageStart: { content: number; intents: number; stopReason: StopReason; rejectedSendToUser: SendToUserRejection | undefined } = {
		content: 0, intents: 0, stopReason: "pending", rejectedSendToUser: undefined,
	};
	/** Lost learner-facing output in this Pi response, including CLI-local validation failures. */
	private rejectedSendToUser: SendToUserRejection | undefined;
	private refusalDetails: CliStopDetails | undefined;
	private messageOpen = false;
	private assistantRefused = false;
	private readonly switchedQuizTools: ReadonlySet<string>;
	/** The current message called a harness tool by its bare name; the CLI rejects that call itself. */
	skippedBareCall = false;
	/** The current message called the quizzing tool swapped out by the current mechanic; the CLI rejects that call itself. */
	skippedSwitchedToolCall = false;
	/** The current message called a harness tool with input that is not JSON; the CLI rejects that call itself. */
	skippedUnparsedCall = false;
	/** The CLI abandoned the last message and has not started its retry yet. */
	awaitingRetry = false;
	started = false;
	finished = false;

	constructor(
		private readonly stream: AssistantMessageEventStream,
		model: Model<Api>,
		private readonly harnessToolNames: ReadonlySet<string>,
		private readonly sessionId: string | undefined,
	) {
		this.output = createOutput(model);
		this.switchedQuizTools = switchedQuizToolNames(harnessToolNames);
	}

	handle(event: CliEvent): void {
		if (this.finished) return;

		// An explicit assistant refusal is terminal. Allow the current stream's final
		// usage and block closures to arrive, but never advance to another message.
		if (this.assistantRefused && (event.type === "messageStart" || event.type === "messageAbandoned" || event.type === "resultError" || event.type === "resultSuccess")) {
			this.finish();
			return;
		}

		switch (event.type) {
			case "messageStart":
				this.messageOpen = true;
				this.skippedBareCall = false;
				this.skippedSwitchedToolCall = false;
				this.skippedUnparsedCall = false;
				this.awaitingRetry = false;
				this.refusalDetails = undefined;
				this.messageStart = {
					content: this.output.content.length, intents: this.intents.length,
					stopReason: this.output.stopReason, rejectedSendToUser: this.rejectedSendToUser,
				};
				this.updateUsage(event.usage);
				this.start();
				return;

			case "blockStart":
				this.startBlock(event.index, event.block);
				return;

			case "textDelta": {
				const found = this.getBlock(event.index);
				if (!found) return;

				const { contentIndex, block } = found;
				if (block.type !== "text") return;

				block.text += event.text;
				this.stream.push({ type: "text_delta", contentIndex, delta: event.text, partial: this.output });
				return;
			}

			case "thinkingDelta": {
				const found = this.getBlock(event.index);
				if (!found) return;

				const { contentIndex, block } = found;
				if (block.type !== "thinking") return;

				block.thinking += event.thinking;
				this.stream.push({ type: "thinking_delta", contentIndex, delta: event.thinking, partial: this.output });
				return;
			}

			case "toolInputDelta": {
				const found = this.getBlock(event.index);
				if (!found) return;

				const { block } = found;
				if (block.type !== "toolCall") return;

				const partialJson = (this.partialJson.get(event.index) ?? "") + event.partialJson;
				this.partialJson.set(event.index, partialJson);
				block.arguments = parseStreamingJson(partialJson);
				return;
			}

			case "blockStop":
				this.stopBlock(event.index);
				return;

			case "messageDelta":
				this.updateUsage(event.usage);
				if (event.stopDetails) this.refusalDetails = { ...this.refusalDetails, ...event.stopDetails };
				if (event.stopReason && !this.assistantRefused) this.setStopReason(event.stopReason);
				return;

			case "messageStop":
				this.messageOpen = false;
				// Tool intent is not execution admission. The process publishes only
				// calls that actually reach the authenticated MCP bridge.
				if (this.output.stopReason !== "toolUse") this.finish();
				return;

			case "messageAbandoned":
				this.abandonMessage();
				return;

			case "assistantError":
				this.fail(getAssistantErrorMessage(event.error, event.text), "error");
				return;

			case "assistantRefusal":
				if (event.stopDetails) this.refusalDetails = { ...this.refusalDetails, ...event.stopDetails };
				this.assistantRefused = true;
				this.output.stopReason = "error";
				// Complete assistant lines can precede message_delta and message_stop.
				// A non-streamed refusal, on the other hand, needs no stream terminator.
				if (!this.messageOpen) this.finish();
				return;

			case "resultError":
				this.fail(event.text, "error");
				return;

			case "resultSuccess":
				// The turn is still open, so the CLI answered without streaming: its non-streaming fallback
				// sends one whole assistant line that this parser does not read.
				this.fail(NOT_STREAMED_MESSAGE, "error");
				return;
		}
	}

	get waitingForAdmission(): boolean { return !this.finished && this.output.stopReason === "toolUse"; }

	getIntents(): ToolCall[] { return this.intents; }

	getMessage(): AssistantMessage { return this.output; }

	setContextWindow(tokens: number | undefined): void {
		if (!this.finished && tokens !== undefined) this.output.cliContextWindow = tokens;
	}

	admit(calls: ToolCall[]): void {
		this.start();
		for (const call of calls) {
			const contentIndex = this.output.content.length;
			this.output.content.push(call);
			this.stream.push({ type: "toolcall_start", contentIndex, partial: this.output });
			this.stream.push({ type: "toolcall_end", contentIndex, toolCall: call, partial: this.output });
		}
		this.output.stopReason = "toolUse";
		if (this.rejectedSendToUser) markRejectedSendToUser(this.output, this.rejectedSendToUser);
		this.finish();
	}

	fail(message: string, reason: "aborted" | "error"): void {
		if (this.finished) return;

		this.finished = true;
		this.output.stopReason = reason;
		this.output.errorMessage = message;
		this.stream.push({ type: "error", reason, error: this.output });
		this.stream.end();
	}

	/** Drop the abandoned attempt; the CLI's retried message streams the whole response again. */
	private abandonMessage(): void {
		this.messageOpen = false;
		this.output.content.splice(this.messageStart.content);
		this.intents.splice(this.messageStart.intents);
		this.output.stopReason = this.messageStart.stopReason;
		this.rejectedSendToUser = this.messageStart.rejectedSendToUser;
		delete this.output.errorMessage;
		this.refusalDetails = undefined;
		this.contentIndexes.clear();
		this.partialJson.clear();
		this.toolBlocks.clear();
		this.awaitingRetry = true;
	}

	private start(): void {
		if (this.started) return;

		this.started = true;
		this.stream.push({ type: "start", partial: this.output });
	}

	private startBlock(index: number, block: CliBlock): void {
		switch (block.type) {
			case "text": {
				const contentIndex = this.output.content.length;
				this.contentIndexes.set(index, contentIndex);
				const initialText = block.text ?? "";
				this.output.content.push({ type: "text", text: initialText });
				this.stream.push({ type: "text_start", contentIndex, partial: this.output });
				if (initialText.length > 0) {
					this.stream.push({ type: "text_delta", contentIndex, delta: initialText, partial: this.output });
				}
				return;
			}

			case "thinking": {
				const contentIndex = this.output.content.length;
				this.contentIndexes.set(index, contentIndex);
				const initialThinking = block.thinking ?? "";
				this.output.content.push({ type: "thinking", thinking: initialThinking });
				this.stream.push({ type: "thinking_start", contentIndex, partial: this.output });
				if (initialThinking.length > 0) {
					this.stream.push({ type: "thinking_delta", contentIndex, delta: initialThinking, partial: this.output });
				}
				return;
			}

			case "toolUse": {
				if (!block.name.startsWith(MCP_TOOL_PREFIX)) {
					// Models sometimes call a harness tool by its bare name, or call the quizzing
					// tool swapped out by the current mechanic. With --tools "" the CLI has no such
					// tool, answers it with an error result and the model retries with a declared tool.
					if (this.harnessToolNames.has(block.name)) {
						this.skippedBareCall = true;
						if (block.name === SEND_TO_USER_TOOL) this.rejectedSendToUser = "bare-name";
						console.warn(`claude CLI skipped bare harness tool call ${diagnosticIdentifier(block.name)} (session ${diagnosticIdentifier(this.sessionId)})`);
						return;
					}
					if (this.switchedQuizTools.has(block.name)) {
						this.skippedSwitchedToolCall = true;
						console.warn(`claude CLI skipped switched quizzing tool call ${diagnosticIdentifier(block.name)} (session ${diagnosticIdentifier(this.sessionId)})`);
						return;
					}
					this.fail("claude CLI emitted an unsupported native tool call", "error");
					return;
				}
				const name = toolNameFromMcp(block.name);
				if (this.switchedQuizTools.has(name)) {
					this.skippedSwitchedToolCall = true;
					console.warn(`claude CLI skipped switched quizzing tool call ${diagnosticIdentifier(block.name)} (session ${diagnosticIdentifier(this.sessionId)})`);
					return;
				}
				this.toolBlocks.set(index, { type: "toolCall", id: block.id, name, arguments: {} });
				return;
			}
		}
	}

	private getBlock(index: number): { contentIndex: number; block: AssistantMessage["content"][number] } | null {
		const tool = this.toolBlocks.get(index);
		if (tool) return { contentIndex: -1, block: tool };
		const contentIndex = this.contentIndexes.get(index);
		if (contentIndex === undefined) return null;

		const block = this.output.content[contentIndex];
		return block ? { contentIndex, block } : null;
	}

	private stopBlock(index: number): void {
		const found = this.getBlock(index);
		if (!found) return;

		const { contentIndex, block } = found;
		this.contentIndexes.delete(index);

		switch (block.type) {
			case "text":
				this.stream.push({ type: "text_end", contentIndex, content: block.text, partial: this.output });
				return;

			case "thinking":
				this.stream.push({ type: "thinking_end", contentIndex, content: block.thinking, partial: this.output });
				return;

			case "toolCall": {
				const json = this.partialJson.get(index) ?? "";
				this.partialJson.delete(index);
				this.toolBlocks.delete(index);
				// The CLI rejects unparsable inputs locally instead of sending a call to MCP.
				// Let it handle that validation error without publishing the rejected call.
				if (!isParsableToolInput(json)) {
					this.skippedUnparsedCall = true;
					if (block.name === SEND_TO_USER_TOOL) this.rejectedSendToUser ??= "invalid-json";
					return;
				}
				Object.assign(block, parseToolCallArguments(json));
				this.intents.push(block);
				return;
			}
		}
	}

	private updateUsage(usage: CliUsage): void {
		Object.assign(this.output.usage, usage);

		const { input, output, cacheRead, cacheWrite } = this.output.usage;
		this.output.usage.totalTokens = input + output + cacheRead + cacheWrite;
	}

	private setStopReason(stopReason: string): void {
		const mapped = STOP_REASONS[stopReason];

		if (!mapped) {
			this.output.stopReason = "error";
			this.output.errorMessage = `Unhandled stop reason: ${stopReason}`;
			return;
		}

		this.output.stopReason = mapped;
	}

	endOnClose(message: string): void {
		if (this.assistantRefused) this.finish();
		else this.fail(message, "error");
	}

	private finish(): void {
		if (this.finished) return;
		if (this.assistantRefused) {
			this.fail(formatRefusalMessage(this.refusalDetails), "error");
			return;
		}
		const { stopReason } = this.output;

		if (stopReason === "error") {
			this.fail(this.output.errorMessage ?? formatRefusalMessage(this.refusalDetails), "error");
			return;
		}

		if (stopReason === "pending" || stopReason === "aborted") {
			this.fail(this.output.errorMessage ?? NO_STOP_REASON_MESSAGE, "error");
			return;
		}

		this.finished = true;
		this.stream.push({ type: "done", reason: stopReason, message: this.output });
		this.stream.end();
	}
}

type TurnFiles = { cwd: string; privateDir: string; systemPromptFile: string; mcpConfigFile: string };

async function createTurnFiles(systemPrompt: string, mcpConfig: string): Promise<TurnFiles> {
	const cwd = await mkdtemp(join(tmpdir(), "claude-code-cwd-"));
	let privateDir: string | undefined;
	try {
		privateDir = await mkdtemp(join(tmpdir(), "claude-code-private-"));
		const systemPromptFile = join(privateDir, "system-prompt.md");
		const mcpConfigFile = join(privateDir, "mcp.json");
		await writeFile(systemPromptFile, systemPrompt, { mode: PRIVATE_FILE_MODE });
		await writeFile(mcpConfigFile, mcpConfig, { mode: PRIVATE_FILE_MODE });
		return { cwd, privateDir, systemPromptFile, mcpConfigFile };
	} catch (error) {
		await Promise.all([rm(cwd, { recursive: true, force: true }), ...(privateDir ? [rm(privateDir, { recursive: true, force: true })] : [])]);
		throw error;
	}
}

async function removeTurnResources(bridge: ToolBridge, files: TurnFiles): Promise<void> {
	await Promise.all([
		bridge.close(),
		rm(files.cwd, { recursive: true, force: true }),
		rm(files.privateDir, { recursive: true, force: true }),
	]);
}

type CliSession = { id: string; setup: ResumeSetup; link: ClaudeResumeLink | undefined; onResumeFailed: (() => void) | undefined };

/** The process using each saved CLI session, until it exits. */
const sessionProcesses = new Map<string, ClaudeProcess>();

class ClaudeProcess implements LiveProcess {
	toolCallIds: string[] = [];
	private stderr = "";
	private closed = false;
	private stopping = false;
	private killTimer: NodeJS.Timeout | undefined;
	private signal: AbortSignal | undefined;
	private workerOwner: AbortSignal | undefined;
	private sourceCalls: ToolCall[] = [];
	private sourceComplete = false;
	private admitted: PendingToolCall[] = [];
	private readonly cancelledIds = new Set<string>();
	private pendingError: string | undefined;
	private contextWindow: number | undefined;
	private contextProbe: ContextWindowProbe | undefined;
	private assertContinuationDispatch: (() => void) | undefined;
	private handedOff = false;
	private markExited!: () => void;
	readonly exited = new Promise<void>((resolve) => { this.markExited = resolve; });

	constructor(
		private readonly child: ChildProcessWithoutNullStreams,
		private readonly bridge: ToolBridge,
		private readonly files: TurnFiles,
		private turn: ClaudeTurn,
		readonly owner: symbol,
		readonly sessionId: string | undefined,
		private readonly configuration: unknown,
		private conversation: unknown[],
		private readonly assertDispatch: (() => void) | undefined,
		private readonly cliSession: CliSession | undefined,
	) {
		if (cliSession) sessionProcesses.set(cliSession.id, this);
	}

	canDispatch(): boolean {
		try {
			this.assertDispatch?.();
			if (this.assertContinuationDispatch !== this.assertDispatch) this.assertContinuationDispatch?.();
			return true;
		} catch {
			this.abort();
			return false;
		}
	}

	start(stdinLine: string, signal: AbortSignal | undefined): void {
		this.child.once("close", (code: number | null) => this.handleClose(`claude CLI exited with code ${code}`));
		this.child.once("error", (error) => {
			if (this.cliSession) this.cliSession.onResumeFailed = undefined;
			if (this.canDispatch()) {
				console.error("claude CLI process failed:", error);
				if (!this.handedOff) this.turn.fail(START_FAILED_MESSAGE, "error");
			}
			this.handleClose(START_FAILED_MESSAGE);
		});
		this.child.stderr.setEncoding("utf8");
		this.child.stderr.on("data", (chunk: string) => { if (this.canDispatch()) this.stderr = (this.stderr + chunk).slice(-65_536); });
		this.child.stdin.on("error", (error) => { if (this.canDispatch()) console.error("claude CLI stdin closed early:", error); });
		this.contextProbe = new ContextWindowProbe(
			(line) => this.child.stdin.write(`${line}\n`),
			() => { if (!this.stopping && this.canDispatch()) this.child.stdin.write(`${stdinLine}\n`); },
			(tokens) => { this.contextWindow = tokens; this.turn.setContextWindow(tokens); },
		);
		createInterface({ input: this.child.stdout }).on("line", (line) => {
			try { this.handleLine(line); }
			catch { this.fail("claude CLI emitted malformed stream output"); }
		});
		this.setSignal(signal);
		if (!this.stopping && this.canDispatch()) this.contextProbe.start();
	}

	canContinue(owner: symbol, sessionId: string | undefined, configuration: unknown, messages: Message[], results: ToolResultMessage[], guarded: boolean): boolean {
		const conversation = conversationForReuse(messages);
		return !this.stopping && owner === this.owner && !!sessionId && sessionId === this.sessionId
			&& Boolean(this.assertDispatch) === guarded
			&& isDeepStrictEqual(configuration, this.configuration)
			&& isDeepStrictEqual(conversation.slice(0, this.conversation.length), this.conversation)
			&& conversation.length === this.conversation.length + this.admitted.length
			&& results.length === this.admitted.length
			&& new Set(results.map((result) => result.toolCallId)).size === results.length
			&& this.admitted.every((call) => results.some((result) => result.toolCallId === call.id && result.toolName === call.name));
	}

	continueTurn(turn: ClaudeTurn, messages: Message[], results: ToolResultMessage[], options: ClaudeStreamOptions | undefined): void {
		removeLiveProcess(this);
		const admitted = this.admitted;
		this.admitted = [];
		this.conversation = structuredClone(conversationForReuse(messages));
		this.turn = turn;
		this.turn.setContextWindow(this.contextWindow);
		this.sourceComplete = this.sourceCalls.length > 0;
		this.workerOwner = undefined;
		// Use this request's captured authority without replacing a revoked
		// parked process's guard with an unguarded continuation.
		this.assertContinuationDispatch = options?.assertDispatch;
		if (this.cliSession) {
			this.cliSession.link = options?.claudeResume;
			// The fallback replays the request that launched this process, not this later one.
			this.cliSession.onResumeFailed = undefined;
		}
		this.setSignal(options?.signal);
		if (this.stopping || !this.canDispatch()) return;
		for (const call of admitted) {
			const result = results.find((candidate) => candidate.toolCallId === call.id)!;
			this.bridge.resolveToolCall(call, result);
		}
		this.flushAdmissions();
	}

	kill(): void {
		this.pendingError = undefined;
		this.workerOwner = undefined;
		this.setSignal(undefined);
		this.stopChild();
	}

	private stopChild(): void {
		removeLiveProcess(this);
		if (this.stopping || this.closed) return;
		this.stopping = true;
		this.contextProbe?.close();
		this.child.kill();
		this.killTimer = setTimeout(() => this.child.kill("SIGKILL"), 1000);
		this.killTimer.unref();
	}

	fail(message: string): void {
		// The bridge stays open until close. A late callback must not restore
		// a retired continuation or replace an already queued failure.
		if (this.stopping || this.closed) return;
		if (this.cliSession?.link) this.cliSession.link.reference = undefined;
		// A parallel request can fail after the admitted slice was handed to
		// Pi. Retain that failure for its continuation instead of silently
		// replaying and hiding the compatibility error.
		if (this.sessionId && this.turn.finished && this.toolCallIds.length > 0) this.pendingError = message;
		this.turn.fail(message, "error");
		if (this.pendingError) {
			this.stopChild();
			addLiveProcess(this);
		} else this.kill();
	}

	consumeFailure(owner: symbol, turn: ClaudeTurn): boolean {
		if (owner !== this.owner || !this.pendingError) return false;
		const message = this.pendingError;
		this.pendingError = undefined;
		this.kill();
		turn.fail(message, "error");
		return true;
	}

	cancelCall(call: PendingToolCall): void {
		this.cancelledIds.add(call.id);
		// Already admitted work belongs to Pi and cannot be undone. A queued
		// request, however, must never become executable after cancellation.
		this.sourceCalls = this.sourceCalls.filter((intent) => intent.id !== call.id);
	}

	/** Only authenticated MCP requests, never stdout intent alone, admit side effects. */
	flushAdmissions(): void {
		if (this.stopping || this.turn.finished || !this.canDispatch()) return;
		if (this.turn.awaitingRetry && this.bridge.getPendingToolCalls().length > 0) {
			this.fail("claude CLI called a tool from a response it did not stream");
			return;
		}
		if (!this.sourceComplete) return;
		const pending = this.bridge.getPendingToolCalls();
		if (pending.length === 0) return;
		const calls: ToolCall[] = [];
		for (const call of pending) {
			const intent = this.sourceCalls.find((candidate) => candidate.id === call.id);
			if (!intent || intent.name !== call.name || !isDeepStrictEqual(intent.arguments, call.arguments)) {
				this.fail("claude CLI compatibility error: MCP call does not match its streamed tool intent");
				return;
			}
			calls.push(intent);
		}
		this.sourceCalls = this.sourceCalls.filter((call) => !pending.some((admitted) => admitted.id === call.id));
		this.admitted = pending;
		this.toolCallIds = pending.map((call) => call.id);
		this.turn.admit(calls);
		this.conversation.push(...structuredClone(conversationForReuse([this.turn.getMessage()])));
		// Calls the CLI has saved but Pi never saw cannot be described to a resumed session.
		if (this.sourceCalls.length === 0) this.publishSession();
		if (this.sessionId) {
			addLiveProcess(this);
			const parkedTurn = this.turn;
			const request = this.signal;
			offerWorkerContinuation(request, {
				message: parkedTurn.getMessage(),
				handoff: owner => {
					if (this.turn !== parkedTurn || this.signal !== request || (!this.pendingError && (this.stopping || this.closed)) || !this.canDispatch()) return;
					// Successful slice cleanup may still abort the request signal.
					// A parked child (or its pending continuation error) now belongs
					// to the worker; continueTurn installs the next request signal.
					this.workerOwner = owner;
					this.setSignal(owner);
					return () => { if (this.turn === parkedTurn && this.workerOwner === owner) this.kill(); };
				},
			});
		} else this.kill(); // No trusted scope: return the batch, then use fresh replay.
	}

	private publishSession(): void {
		if (this.cliSession?.link) publishResume(this.cliSession.link, this.cliSession.id, this.cliSession.setup, this.conversation);
	}

	/** Nothing reached Pi yet, so the same turn can still send the full lesson to a new session. */
	private handOff(reason: string): boolean {
		const startFresh = this.cliSession?.onResumeFailed;
		if (!startFresh || this.turn.started || this.turn.finished || this.stopping) return false;
		this.handedOff = true;
		console.error("claude CLI resume failed; starting a new session:", reason);
		this.kill();
		startFresh();
		return true;
	}

	private readonly abort = () => {
		this.turn.fail(ABORT_MESSAGE, "aborted");
		this.kill();
	};

	private setSignal(signal: AbortSignal | undefined): void {
		this.signal?.removeEventListener("abort", this.abort);
		this.signal = signal;
		signal?.addEventListener("abort", this.abort, { once: true });
		if (signal?.aborted) this.abort();
	}

	private handleLine(line: string): void {
		if (this.stopping || !line.trim() || !this.canDispatch()) return;
		if (this.contextProbe?.handle(JSON.parse(line))) return;
		const event = parseCliLine(line);
		if (!event) return;
		// Sign-in, quota and service failures would hit the full replay too, so only session faults hand off.
		if (event.type === "resultError" && this.handOff(event.text)) return;
		if (event.type === "assistantError" && event.error === "invalid_request" && this.handOff(event.text || event.error)) return;
		if (event.type === "toolResults") {
			if (event.ids.some((id) => this.sourceCalls.some((call) => call.id === id))) {
				this.fail("claude CLI refused a harness tool call before MCP admission");
			}
			return;
		}
		// Moving on before held calls were answered means the CLI did not
		// honor this tool wait. Never execute further stdout-only intentions.
		if (this.turn.finished) {
			this.fail("claude CLI moved on while harness tool calls were waiting for results");
			return;
		}
		if (event.type === "messageStart" && this.sourceComplete && this.sourceCalls.length > 0) {
			this.fail("claude CLI moved on without admitting its harness tool calls");
			return;
		}
		if (event.type === "messageStart") this.contextProbe?.refresh();
		this.turn.handle(event);
		if (this.turn.finished) {
			const message = this.turn.getMessage();
			if (message.stopReason === "stop" || message.stopReason === "length") {
				this.conversation.push(...structuredClone(conversationForReuse([message])));
				this.publishSession();
			}
			this.kill();
			return;
		}
		if (event.type === "messageStop" && this.turn.waitingForAdmission) {
			const intents = this.turn.getIntents();
			// Only calls the CLI rejects itself: keep the turn open for the CLI's next message.
			if (intents.length === 0 && (this.turn.skippedBareCall || this.turn.skippedSwitchedToolCall || this.turn.skippedUnparsedCall)) return;
			if (intents.length === 0 || new Set(intents.map((call) => call.id)).size !== intents.length) {
				this.fail("claude CLI emitted an invalid tool batch");
				return;
			}
			this.sourceCalls = intents.filter((call) => !this.cancelledIds.has(call.id));
			this.sourceComplete = true;
			this.flushAdmissions();
		}
	}

	private handleClose(message: string): void {
		if (this.closed) return;
		this.closed = true;
		this.contextProbe?.close();
		clearTimeout(this.killTimer);
		removeLiveProcess(this);
		if (this.pendingError) addLiveProcess(this);
		// A parked worker still owns the pending error after the child exits.
		// Keep the abort listener until that error is consumed or retired.
		if (!this.pendingError || !this.workerOwner) this.setSignal(undefined);
		if (this.stderr.trim() && this.canDispatch()) console.error("claude CLI stderr:", this.stderr.trim());
		if (this.cliSession && sessionProcesses.get(this.cliSession.id) === this) sessionProcesses.delete(this.cliSession.id);
		this.markExited();
		if (!this.handedOff && !this.handOff(message)) this.turn.endOnClose(message);
		removeTurnResources(this.bridge, this.files).catch((error: unknown) => {
			if (this.canDispatch()) console.error("claude CLI cleanup failed:", error);
		});
	}
}

function continueLiveProcess(turn: ClaudeTurn, owner: symbol, configuration: unknown, messages: Message[], options: ClaudeStreamOptions | undefined): boolean {
	const sessionId = options?.sessionId;
	const assistantIndex = messages.findLastIndex((message) => message.role === "assistant");
	const assistant = messages[assistantIndex];
	if (assistant?.role !== "assistant") return false;
	const ids = assistant.content.flatMap((block) => block.type === "toolCall" ? [block.id] : []);
	const process = getLiveProcess(ids, owner, sessionId);
	if (!(process instanceof ClaudeProcess)) return false;
	if (process.consumeFailure(owner, turn)) return true;
	const trailing = messages.slice(assistantIndex + 1);
	const results = trailing.filter((message) => message.role === "toolResult");
	if (trailing.length !== results.length || !process.canContinue(owner, sessionId, configuration, messages, results, Boolean(options?.assertDispatch))) {
		process.kill();
		return false;
	}
	process.continueTurn(turn, messages, results, options);
	return true;
}

function toClaudeEnv(): NodeJS.ProcessEnv {
	// Preserve native CLI auth/routing, including launch-environment credentials.
	// Claude Code chooses the account and billing method, not LearnHarness.
	// Loading user settings also loads ~/.claude/CLAUDE.md and memory files;
	// the tutor's system prompt must not inherit them.
	return {
		...externalCliEnv(),
		MCP_TOOL_TIMEOUT: String(MCP_TOOL_TIMEOUT_MS),
		CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: String(MCP_TOOL_TIMEOUT_MS),
		CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
	};
}

async function startProcess(
	runClaude: RunClaude,
	turn: ClaudeTurn,
	model: Model<Api>,
	context: TranscriptContext,
	options: ClaudeStreamOptions | undefined,
	owner: symbol,
	configuration: unknown,
	env: NodeJS.ProcessEnv,
	setup: ResumeSetup,
	resume: ResumePoint | undefined,
): Promise<void> {
	if (options?.signal?.aborted) { turn.fail(ABORT_MESSAGE, "aborted"); return; }
	options?.assertDispatch?.();
	if (resume) {
		// Two processes must never write to one saved session.
		const previous = sessionProcesses.get(resume.sessionId);
		previous?.kill();
		await previous?.exited;
	}
	const link = options?.claudeResume;
	const cliSessionId = resume?.sessionId ?? (link ? randomUUID() : undefined);
	const input = toClaudeInput(context.messages, resume?.messageCount);
	let cliProcess: ClaudeProcess | undefined;
	const bridge = await createToolBridge(input.tools, {
		onCall: () => cliProcess?.flushAdmissions(),
		onError: (error) => cliProcess?.fail(error.message),
		onCancel: (call) => cliProcess?.cancelCall(call),
		...(options?.assertDispatch ? { canUseTool: () => cliProcess?.canDispatch() ?? false } : {}),
	});
	let files: TurnFiles;
	try {
		files = await createTurnFiles(input.systemPrompt, bridge.mcpConfig);
	} catch (error) {
		await bridge.close();
		throw error;
	}
	if (options?.signal?.aborted) {
		turn.fail(ABORT_MESSAGE, "aborted");
		await removeTurnResources(bridge, files);
		return;
	}

	let child: ChildProcessWithoutNullStreams | null;
	try {
		const args = toClaudeArgs({
			model: model.id,
			effort: toEffort(options?.reasoning),
			systemPromptFile: files.systemPromptFile,
			mcpConfigFile: files.mcpConfigFile,
			allowedTools: bridge.allowedTools,
			...(cliSessionId ? { session: { id: cliSessionId, resume: !!resume } } : {}),
		});
		options?.assertDispatch?.();
		child = await runClaude(args, { cwd: files.cwd, env, signal: options?.signal, ...(options?.assertDispatch ? { assertDispatch: options.assertDispatch } : {}) });
	} catch (error) {
		await removeTurnResources(bridge, files);
		throw error;
	}

	if (!child) {
		turn.fail(ClaudeCodeError.CliNotFound, "error");
		await removeTurnResources(bridge, files);
		return;
	}

	cliProcess = new ClaudeProcess(child, bridge, files, turn, owner, options?.sessionId, configuration, structuredClone(conversationForReuse(context.messages)), options?.assertDispatch,
		cliSessionId ? {
			id: cliSessionId, setup, link,
			onResumeFailed: resume && (() => {
				startProcess(runClaude, turn, model, context, options, owner, configuration, env, setup, undefined)
					.catch((error: unknown) => failStart(turn, options, error));
			}),
		} : undefined);
	cliProcess.start(toStreamJsonLine(input.userContent), options?.signal);
}

function failStart(turn: ClaudeTurn, options: ClaudeStreamOptions | undefined, error: unknown): void {
	const revoked = !savedWorkAvailable(options?.assertDispatch) || (options?.assertDispatch && error instanceof Error && error.name === "AbortError");
	if (!revoked) console.error("claude CLI turn failed:", error);
	const aborted = revoked || options?.signal?.aborted;
	turn.fail(aborted ? ABORT_MESSAGE : error instanceof ClaudeLaunchError ? error.message : START_FAILED_MESSAGE, aborted ? "aborted" : "error");
}

export function createClaudeCodeStreamFunction(runClaude: RunClaude): StreamFunction<Api, ClaudeStreamOptions> {
	const owner = Symbol("claude-code stream owner");
	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		const turn = new ClaudeTurn(stream, model, new Set(getCurrentTools(context.messages).map((tool) => tool.name)), options?.sessionId);

		const env = toClaudeEnv();
		// An existing child must not retain stale authentication/routing after env changes.
		const configuration = { request: configurationForReuse(model, context, toEffort(options?.reasoning)), env };
		if (!savedWorkAvailable(options?.assertDispatch)) { turn.fail(ABORT_MESSAGE, "aborted"); return stream; }
		const setup: ResumeSetup = {
			model: model.id, effort: toEffort(options?.reasoning),
			systemPrompt: getCurrentSystemPrompt(context.messages), tools: getCurrentTools(context.messages),
		};
		let resume: ResumePoint | undefined;
		try { resume = claimResume(options?.claudeResume, setup, context.messages); }
		catch (error) { failStart(turn, options, error); return stream; }
		if (continueLiveProcess(turn, owner, configuration, context.messages, options)) return stream;

		startProcess(runClaude, turn, model, context, options, owner, configuration, env, setup, resume)
			.catch((error: unknown) => failStart(turn, options, error));

		return stream;
	};
}

export const streamClaudeCode = createClaudeCodeStreamFunction(createClaudeLauncher());
