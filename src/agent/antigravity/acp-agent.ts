import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Agent, AgentContext, AgentEvent, AgentMessage, AgentState, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, ImageContent, JsonValue, Model, StopReason, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";

import packageMetadata from "../../../package.json" with { type: "json" };
import { PATHS } from "../../../config.ts";
import { externalCliEnv } from "../../core/auth-env.ts";
import { ANTIGRAVITY_LEARNER_WRITE_FAILED } from "../../core/contracts/antigravity.ts";
import { validAntigravityResume, type AntigravityResumeReference } from "../../core/antigravity-resume.ts";
import { ANTIGRAVITY_TOOL_REQUEST_UNANSWERED } from "../../core/contracts/antigravity.ts";
import { danglingQuestionOf, nativeAnswerContent, pluginQuestionResultMatches, pluginQuestionCallsOf, toLlmMessages, type LhMessage } from "../../core/native-messages.ts";
import { readPluginQuestionMessageAnnotation, readPluginQuestionAnswer, readPluginQuestionCancellation, samePluginQuestionOccurrence, pluginQuestionCancellationText, type PluginQuestionAnswer, type PluginQuestionOccurrence, type PluginSavedQuestionSnapshot } from "../../core/plugin-questions.ts";
import type { NativeAnnotatedQuestionAck } from "../plugin-question-tools.ts";
import { QUESTION_TOOLS } from "../../core/pending.ts";
import { markUnadmittedUsage } from "../subscription-request-cycle.ts";
import { AcpClient, type AcpContentBlock, type AcpPromptResult, type AcpSessionUpdate, type AcpUsage } from "./acp-client.ts";
import { getAntigravityBinary } from "./binary.ts";
import { selectAcpHistoryHandoff, type AcpHistoryHandoffOptions } from "./handoff.ts";
import { antigravityRuntimeAllowed } from "./catalog.ts";
import { AntigravityError } from "./constants.ts";
import { assertAntigravityRuntime } from "./installation.ts";
import { ACP_MCP_SERVER_NAME, createDirectMcpServer, type DirectMcpServer } from "./mcp-server.ts";
import { selectAntigravityModel } from "./model-selection.ts";
import { ANTIGRAVITY_MAX_PROMPT_BYTES } from "./prompt-budget.ts";
import { createAcpScratchDirectory } from "./scratch-directory.ts";
import { ensureNonEmptyAcpPrompt, hasAcpPromptContent, toAcpPromptBlocks } from "./transcript.ts";
import { agyDiagnostic, agyDiagnosticEnabled, createAgyActionDiagnostics } from "./diagnostics.ts";

export type RunAcpBinaryOptions = { cwd: string; env: NodeJS.ProcessEnv };
export type RunAcpBinary = (args: string[], options: RunAcpBinaryOptions) => ChildProcessWithoutNullStreams | null;

const CANCEL_GRACE_MS = 5_000;
export const ACP_ARGS = ["acp", "--stdio", "--include-default-customizations=false", "--sandbox", "--process-per-session"];

export function acpStopReason(reason: string | undefined): Exclude<StopReason, "pending" | "toolUse"> {
	switch (reason) {
		case "end_turn": case "stop_sequence": return "stop";
		case "max_tokens": case "max_turn_requests": return "length";
		case "cancelled": return "aborted";
		default: return "error";
	}
}

const RUNTIME_UNAVAILABLE = "Antigravity is not enabled or the native model catalog is unavailable";
const RETIREMENT_FAILED = "Antigravity process retirement could not be confirmed; its native session cannot be safely resumed";
const APP_STOP_UNCONFIRMED = "Antigravity did not confirm the application-ended native turn; its session cannot be safely resumed";
const UNSYNCHRONIZED_END = "Antigravity finished with an unsynchronized native session; its session cannot be safely resumed";
const FILE_TOOL_GUIDANCE = "For learner files, use the LearnHarness file tools. If no LearnHarness file tool can read it or the result is unreadable, tell the learner what happened and ask for the file in a supported format. Don’t use a shell command to work around it.";
class NativeResumeUnavailable extends Error {}

export function defaultRunAcp(args: string[], options: RunAcpBinaryOptions): ChildProcessWithoutNullStreams | null {
	if (!antigravityRuntimeAllowed()) throw new Error(RUNTIME_UNAVAILABLE);
	const binary = getAntigravityBinary();
	// On POSIX the owned group includes AGY's per-session worker. Never send
	// group signals to an injected runner or an arbitrary existing process.
	return binary ? spawn(binary, args, { cwd: options.cwd, env: { ...options.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" }, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"], windowsHide: true }) : null;
}

export function createAssistantSnapshot(model: Model<Api>): AssistantMessage & Pick<LhMessage, "cliContextWindow" | "cliContextUsed"> {
	return {
		role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "pending", timestamp: Date.now(),
	};
}

export function acpUsage(usage: AcpUsage): AssistantMessage["usage"] {
	const input = usage.inputTokens ?? 0;
	const output = (usage.outputTokens ?? 0) + (usage.thoughtTokens ?? 0);
	const cacheRead = usage.cachedReadTokens ?? 0;
	const cacheWrite = usage.cachedWriteTokens ?? 0;
	return { input, output, cacheRead, cacheWrite, totalTokens: usage.totalTokens ?? (input + output + cacheRead + cacheWrite), cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

export function buildAcpPromptBlocks(messages: readonly AgentMessage[]): AcpContentBlock[] {
	return toAcpPromptBlocks(toLlmMessages(messages));
}

// Budget the text projection, not the RPC JSON or separate image payloads.
// Conservatively allow two separator bytes at every block boundary.
function promptTextBytes(blocks: readonly AcpContentBlock[]): number {
	return blocks.reduce((sum, block) => sum + (block.type === "text" ? Buffer.byteLength(block.text) : 0), 2 * Math.max(0, blocks.length - 1));
}

const REPLAY_TOO_LARGE = "This lesson's pending input is too large for Antigravity to resume. Switch this lesson to another provider to continue.";
class LessonReplayRefusal extends Error {}

/** Only explicitly identified LearnHarness MCP tools may receive permission. */
export function isLearnHarnessPermissionRequest(params: Record<string, unknown>, activeTools: readonly { name: string }[]): boolean {
	const toolCall = params.toolCall as { name?: unknown; title?: unknown } | undefined;
	// A display title is not an identity. Native AGY may omit the name;
	// such a permission request cannot be safely approved by this host.
	const names = activeTools.map(tool => `mcp_${ACP_MCP_SERVER_NAME}_${tool.name}`);
	if (typeof toolCall?.name !== "string" || !names.includes(toolCall.name)) return false;
	// The observed native "Run <exact name>" title cannot authorize a
	// call, but an explicit conflicting registered identity is a refusal.
	return !names.some(name => name !== toolCall.name && toolCall.title === `Run ${name}`);
}

interface LiveAcpChatSession {
	client: AcpClient;
	sessionId: string;
	mcp: DirectMcpServer | null;
	canCloseSession: boolean;
	modelId: string;
	thinkingLevel: ThinkingLevel;
	systemPrompt: string;
	toolSignature: string;
	invalidated?: boolean;
	cleanup(): Promise<boolean>;
}

type PendingQuestion = { toolCallId: string; tool: string };
/** In-memory proof of a local pose, never authority to resume the native session. */
export type AcpColdQuestion = PendingQuestion & {
	matchesSaved(messages: readonly AgentMessage[]): boolean;
};
/** Host-only proof for the managed plugin input tool contract. */
export type AcpPendingExternalInput = { toolCallId: string; toolName: string };
type ResumeConfig = Pick<LiveAcpChatSession, "modelId" | "thinkingLevel" | "systemPrompt" | "toolSignature"> & { cwd: string };
interface ResumeCandidate extends ResumeConfig {
	/** Stable host resume identity; in-memory ownership is still the map key. */
	resumeOwner?: string;
	sessionId: string;
	expected: AgentMessage[];
	ephemeral: boolean;
	externalAck?: AcpPendingExternalInput;
	annotatedAck?: { proof: NativeAnnotatedQuestionAck; resultDigest: string };
}

const LIVE_SESSIONS_KEY = Symbol.for("lh.antigravity.live-acp-sessions");
const RETIRING_SESSIONS_KEY = Symbol.for("lh.antigravity.retiring-acp-sessions");
const CANDIDATES_KEY = Symbol.for("lh.antigravity.resume-candidates");
const EPHEMERAL_KEY = Symbol.for("lh.antigravity.ephemeral-resume");
const WORKSPACES_KEY = Symbol.for("lh.antigravity.claimed-workspaces");
const globalSessions = globalThis as typeof globalThis & { [LIVE_SESSIONS_KEY]?: Map<string, LiveAcpChatSession>; [RETIRING_SESSIONS_KEY]?: Map<string, Promise<boolean>>; [CANDIDATES_KEY]?: Map<string, ResumeCandidate>; [EPHEMERAL_KEY]?: Map<string, AntigravityResumeReference>; [WORKSPACES_KEY]?: Set<string> };
const liveChatSessions = globalSessions[LIVE_SESSIONS_KEY] ??= new Map();
const retiringSessions = globalSessions[RETIRING_SESSIONS_KEY] ??= new Map();
const candidates = globalSessions[CANDIDATES_KEY] ??= new Map();
const ephemeralReferences = globalSessions[EPHEMERAL_KEY] ??= new Map();
const claimedWorkspaces = globalSessions[WORKSPACES_KEY] ??= new Set();

function canonicalMessages(messages: readonly AgentMessage[]): AgentMessage[] {
	return messages.filter(message => message.role !== "system");
}
function withoutFailedAssistants(messages: readonly AgentMessage[]): AgentMessage[] {
	// Pi's model layer excludes failed generations. Native refusal before
	// mutation may leave a durable error snapshot which a Retry omits from
	// its temporary transcript. Never omit resulting toolResult messages.
	return messages.filter(message => message.role !== "assistant" || (message.stopReason !== "error" && message.stopReason !== "aborted"));
}
function nativeProjection(messages: readonly AgentMessage[]) {
	// Native aggregate usage can arrive after the host has durably committed
	// a tool-only assistant snapshot. It is accounting, not model history.
	return toLlmMessages(withoutFailedAssistants(canonicalMessages(messages))).map(message => {
		if (message.role !== "assistant") return message;
		const { usage: _usage, ...projection } = message;
		return projection;
	});
}
/** v4 binds host annotation authority stripped from the ordinary model projection.
 * Attempts are visibility-only and confer no pending authority. Reject unreadable
 * annotations and orphaned/duplicate bound results instead of accepting a v3 hash. */
function annotatedBindings(messages: readonly AgentMessage[]): unknown[] {
	const bindings: unknown[] = [];
	const poses: PluginSavedQuestionSnapshot[] = [];
	const answered = new Set<string>();
	for (const [index, message] of canonicalMessages(messages).entries()) {
		const saved = message as LhMessage;
		if (saved.lhQuestions !== undefined) {
			if (message.role !== "assistant" || !isRecord(saved.lhQuestions)) throw new Error("Invalid annotated question history");
			for (const [key, value] of Object.entries(saved.lhQuestions)) {
				const contentIndex = Number(key);
				if (String(contentIndex) !== key || !Number.isSafeInteger(contentIndex) || contentIndex < 0) throw new Error("Invalid annotated question position");
				const annotation = readPluginQuestionMessageAnnotation(saved, contentIndex);
				if (annotation.status === "attempt") continue;
				if (annotation.status !== "posed") throw new Error("Unreadable annotated question authority");
				poses.push(annotation.snapshot);
				bindings.push({ index, id: saved.id, contentIndex, annotation: value });
			}
		}
		if (saved.lhQuestionOccurrence !== undefined) {
			const pose = poses.find(snapshot => samePluginQuestionOccurrence(snapshot.occurrence, saved.lhQuestionOccurrence!));
			if (!pose || answered.has(pose.questionId) || !validAnnotatedResult(saved, pose)) throw new Error("Invalid annotated question result binding");
			answered.add(pose.questionId);
			bindings.push({ index, id: saved.id, occurrence: saved.lhQuestionOccurrence });
		}
	}
	return bindings;
}
function equalProjection(a: readonly AgentMessage[], b: readonly AgentMessage[]): boolean {
	// Compare the exact durable JSON projection used in the fingerprint.
	// Optional object properties with value undefined (e.g. answer.images)
	// disappear on persistence without changing the model-facing record.
	return encodeProjection(nativeProjection(a)) === encodeProjection(nativeProjection(b)) && encodeProjection(annotatedBindings(a)) === encodeProjection(annotatedBindings(b));
}

function encodeProjection(value: unknown): string {
	return JSON.stringify(value, (_key, entry) => {
		if (entry && typeof entry === "object" && !Array.isArray(entry)) return Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]]));
		return entry;
	});
}
function hash(value: unknown): string {
	return createHash("sha256").update(encodeProjection(value)).digest("hex");
}
function legacyFingerprint(chatId: string, sessionId: string, config: ResumeConfig, messages: readonly AgentMessage[]): string {
	return hash({ version: 2, chatId, sessionId, cwd: config.cwd, model: config.modelId, thinking: config.thinkingLevel, prompt: config.systemPrompt, tools: config.toolSignature, messages: toLlmMessages(canonicalMessages(messages)) });
}
function resumeScratchCwd(owner: string): string {
	const scratchId = createHash("sha256").update(JSON.stringify([PATHS.data, owner])).digest("hex");
	return join(tmpdir(), `lh-agy-acp-${scratchId}`);
}
function resumeBinding(chatId: string, sessionId: string, config: Pick<ResumeConfig, "cwd" | "modelId" | "thinkingLevel">, messages: readonly AgentMessage[], promptHash: string, toolsHash: string, annotations: readonly unknown[]): string {
	return hash({ version: annotations.length ? 4 : 3, chatId, sessionId, cwd: config.cwd, model: config.modelId, thinking: config.thinkingLevel, promptHash, toolsHash, messageCount: canonicalMessages(messages).length, messages: nativeProjection(messages), ...(annotations.length ? { annotations } : {}) });
}
function projectionFingerprint(chatId: string, sessionId: string, config: ResumeConfig, messages: readonly AgentMessage[]): string {
	const promptHash = hash(config.systemPrompt), toolsHash = hash(config.toolSignature);
	const annotations = annotatedBindings(messages);
	return `v${annotations.length ? 4 : 3}:${promptHash}:${toolsHash}:${resumeBinding(chatId, sessionId, config, messages, promptHash, toolsHash, annotations)}`;
}
function fingerprintMatches(chatId: string, ref: AntigravityResumeReference, config: ResumeConfig, prefix: readonly AgentMessage[]): boolean {
	let annotations: unknown[];
	try { annotations = annotatedBindings(prefix); } catch { return false; }
	if (/^[a-f0-9]{64}$/.test(ref.fingerprint)) return !annotations.length && legacyFingerprint(chatId, ref.sessionId, config, prefix) === ref.fingerprint;
	const match = /^v([34]):([a-f0-9]{64}):([a-f0-9]{64}):([a-f0-9]{64})$/.exec(ref.fingerprint);
	// The old append and registry digests are themselves bound into the
	// verified projection. ACP permits changing these on native resume, but
	// cwd, model, effort, chat identity and synchronized history stay fixed.
	// An absent append is not a documented way to clear previously stored
	// native system instructions. Only a supplied/new nonempty append may
	// change the old prompt digest.
	return !!match && match[1] === (annotations.length ? "4" : "3") && (config.systemPrompt.length > 0 || match[2] === hash(config.systemPrompt)) && resumeBinding(chatId, ref.sessionId, config, prefix, match[2]!, match[3]!, annotations) === match[4];
}

/** Pure host admission/read guard for a durably synchronized v3/v4 prefix.
 * Legacy v2 additionally needs the exact prior prompt/registry and is not
 * usable as standalone authority at a settled-pose read boundary. */
export function verifyAcpResumePrefix(input: {
	owner: string;
	reference: AntigravityResumeReference | undefined;
	messages: readonly AgentMessage[];
	modelId: string;
	thinkingLevel: ThinkingLevel;
}): boolean {
	const { owner, reference, messages, modelId, thinkingLevel } = input;
	try {
		const canonical = canonicalMessages(messages);
		if (!owner || !validAntigravityResume(reference, canonical.length) || reference.messageCount !== canonical.length) return false;
		const annotations = annotatedBindings(canonical);
		const match = /^v([34]):([a-f0-9]{64}):([a-f0-9]{64}):([a-f0-9]{64})$/.exec(reference.fingerprint);
		return !!match && match[1] === (annotations.length ? "4" : "3") && resumeBinding(owner, reference.sessionId, { cwd: resumeScratchCwd(owner), modelId, thinkingLevel }, canonical, match[2]!, match[3]!, annotations) === match[4];
	} catch { return false; }
}

function sameExternalInput(a: AcpPendingExternalInput | undefined, b: AcpPendingExternalInput | undefined): boolean {
	return !!a && !!b && a.toolCallId === b.toolCallId && a.toolName === b.toolName;
}
function finalExternalCall(prefix: readonly AgentMessage[], names: readonly string[]): AcpPendingExternalInput | undefined {
	const last = withoutFailedAssistants(prefix).at(-1);
	if (last?.role !== "assistant" || last.stopReason !== "toolUse") return;
	const calls = last.content.filter(block => block.type === "toolCall");
	const call = calls[0];
	if (calls.length !== 1 || !call || !names.includes(call.name) || call.argumentsError) return;
	// Never equate a duplicated call id or an already present result with
	// the external input occurrence at the end of this synchronized prefix.
	if (prefix.flatMap(message => message.role === "assistant" ? message.content.filter(block => block.type === "toolCall" && block.id === call.id) : []).length !== 1 || prefix.some(message => message.role === "toolResult" && message.toolCallId === call.id)) return;
	return { toolCallId: call.id, toolName: call.name };
}
/** Read-only host guard for the declared pending input at a settled native prefix. */
export function verifyAcpExternalInputOccurrence(messages: readonly AgentMessage[], names: readonly string[], pending: AcpPendingExternalInput | undefined): boolean {
	try {
		const canonical = canonicalMessages(messages);
		const occurrence = finalExternalCall(canonical, names);
		if (pending) return sameExternalInput(occurrence, pending);
		const last = withoutFailedAssistants(canonical).at(-1);
		return !occurrence && !(last?.role === "assistant" && last.stopReason === "toolUse" && last.content.some(block => block.type === "toolCall"));
	} catch { return false; }
}
/** Exact host-authored learner result or truthful host cancellation. The
 * appended model content must be the corresponding canonical result, not an
 * arbitrary string paired with otherwise valid private occurrence metadata. */
function validAnnotatedResult(message: LhMessage, snapshot: PluginSavedQuestionSnapshot): boolean {
	try {
		if (message.role !== "toolResult" || !message.lhQuestionOccurrence || !samePluginQuestionOccurrence(message.lhQuestionOccurrence, snapshot.occurrence) || !pluginQuestionResultMatches(message, snapshot.occurrence, { status: "posed", snapshot })) return false;
		const cancelled = readPluginQuestionCancellation(message.details, snapshot);
		if (cancelled) return cancelled.reason !== "unreadable-protocol" && encodeProjection(message.content) === encodeProjection(nativeAnswerContent(pluginQuestionCancellationText(cancelled.reason)));
		if (!readPluginQuestionAnswer(message.details, snapshot)) return false;
		const details = message.details as unknown as PluginQuestionAnswer;
		return encodeProjection(message.content) === encodeProjection(nativeAnswerContent(JSON.stringify({ ...details, images: undefined }), details.images));
	} catch { return false; }
}
function beforeTrailingPlanBlocks(messages: readonly AgentMessage[]): readonly AgentMessage[] {
	// persistTurn may append a UI-only plan card after a same-turn plan_init
	// and question. The native projection has always omitted these markers.
	let end = messages.length;
	while (end > 0 && messages[end - 1]?.role === "custom" && (messages[end - 1] as LhMessage & { customType?: string }).customType === "plan-block") end--;
	return messages.slice(0, end);
}
function finalAnnotatedQuestion(prefix: readonly AgentMessage[]): PluginSavedQuestionSnapshot | undefined {
	const pending = pluginQuestionCallsOf(prefix as LhMessage[]).filter(call => call.status === "answerable" || call.status === "unreadable");
	if (!pending.length) return;
	const snapshot = pending[0]?.snapshot;
	if (pending.length !== 1 || !snapshot || !sameExternalInput(finalExternalCall(beforeTrailingPlanBlocks(prefix), [snapshot.occurrence.toolName]), snapshot.occurrence)) throw new Error("Invalid native annotated question occurrence");
	return snapshot;
}
function isEmptyExternalAck(message: AgentMessage | undefined, pending: AcpPendingExternalInput): boolean {
	return message?.role === "toolResult" && sameExternalInput(message, pending) && !message.isError && message.content.length === 0 && message.details === null;
}

export function commitLiveAcpSession(chatId: string, messages: readonly AgentMessage[], pendingExternalInput?: AcpPendingExternalInput): AntigravityResumeReference | undefined {
	const session = candidates.get(chatId);
	candidates.delete(chatId);
	if (!session) return;
	try {
		const canonical = canonicalMessages(messages);
		let expected = session.expected;
		if (session.externalAck || pendingExternalInput) {
			if (!pendingExternalInput || !sameExternalInput(session.externalAck, pendingExternalInput) || !isEmptyExternalAck(expected.at(-1), pendingExternalInput)) return;
			expected = expected.slice(0, -1);
			if (!sameExternalInput(finalExternalCall(expected, [pendingExternalInput.toolName]), pendingExternalInput) || !sameExternalInput(finalExternalCall(canonical, [pendingExternalInput.toolName]), pendingExternalInput)) return;
		}
		if (session.annotatedAck) {
			if (session.externalAck || pendingExternalInput) return;
			const { proof, resultDigest } = session.annotatedAck;
			const result = expected.at(-1);
			if (result?.role !== "toolResult" || result.isError || !sameExternalInput(result, proof.occurrence) || hash(result) !== resultDigest) return;
			expected = expected.slice(0, -1);
			const last = expected.at(-1), saved = beforeTrailingPlanBlocks(canonical).at(-1) as LhMessage | undefined;
			if (last?.role !== "assistant" || saved?.role !== "assistant" || !saved.id || !sameExternalInput(finalExternalCall(expected, [proof.occurrence.toolName]), proof.occurrence)) return;
			const occurrence = { ...proof.occurrence, messageId: saved.id };
			const snapshot = finalAnnotatedQuestion(canonical);
			const annotation = { ...proof.snapshot, occurrence };
			if (!snapshot || !samePluginQuestionOccurrence(snapshot.occurrence, occurrence) || encodeProjection(saved.lhQuestions?.[String(occurrence.contentIndex)]) !== encodeProjection(annotation)) return;
			// Only this host-proven annotation is added to the raw ACP snapshot;
			// every other saved field still participates in exact equality.
			expected = [...expected.slice(0, -1), { ...last, id: saved.id, lhQuestions: { [String(occurrence.contentIndex)]: annotation } } as AgentMessage];
		}
		if (!equalProjection(expected, canonical)) return;
		const reference = { sessionId: session.sessionId, messageCount: canonical.length, fingerprint: projectionFingerprint(session.resumeOwner ?? chatId, session.sessionId, session, canonical) };
		if (!validAntigravityResume(reference, canonical.length)) return;
		if (session.ephemeral) ephemeralReferences.set(chatId, reference);
		return reference;
	} catch { return; }
}

/** Host callers must supply their service-scoped native session key. */
export function hasEphemeralAcpResume(chatId: string): boolean {
	return ephemeralReferences.has(chatId) && !liveChatSessions.has(chatId) && !retiringSessions.has(chatId);
}

export async function closeLiveAcpSession(chatId: string): Promise<void> {
	candidates.delete(chatId);
	ephemeralReferences.delete(chatId);
	const live = liveChatSessions.get(chatId);
	if (live) { live.invalidated = true; await live.cleanup(); }
	await retiringSessions.get(chatId);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validResumeResponse(value: unknown, sessionId: string): value is Record<string, unknown> {
	if (!isRecord(value)) return false;
	// ACP resume succeeds with a result object, optional session config and
	// metadata. The ID is implicit; if supplied it must agree with the request.
	for (const [key, entry] of Object.entries(value)) {
		switch (key) {
			case "sessionId": if (entry !== sessionId) return false; break;
			case "configOptions": if (!Array.isArray(entry) || !entry.every(isRecord)) return false; break;
			case "models": case "modes": case "_meta": if (!isRecord(entry)) return false; break;
			default: return false;
		}
	}
	return true;
}

function synchronizedDelta(prefix: AgentMessage[], delta: AgentMessage[], pendingQuestion: PendingQuestion | undefined, externalNames: readonly string[], pendingExternalInput?: AcpPendingExternalInput): AgentMessage[] | null {
	// A still-valid reference survived only local refusals. Failed assistant
	// snapshots after its prefix are UI history, not forwarded native turns.
	delta = withoutFailedAssistants(delta);
	if (delta.some(message => message.role === "assistant" || (message.role === "custom" && (message as LhMessage & { customType?: string }).customType === "compaction"))) return null;
	const results = delta.filter(message => message.role === "toolResult");
	const last = withoutFailedAssistants(prefix).at(-1);
	const declaresExternalCall = last?.role === "assistant" && last.content.some(block => block.type === "toolCall" && externalNames.includes(block.name));
	let annotated: PluginSavedQuestionSnapshot | undefined;
	try { annotated = finalAnnotatedQuestion(prefix); } catch { return null; }
	if (annotated) {
		if (pendingQuestion || pendingExternalInput || declaresExternalCall || results.length !== 1 || !validAnnotatedResult(results[0] as LhMessage, annotated)) return null;
		// A saved answer/cancellation can be followed by real user input or
		// admitted host delivery markers; never forward the old synthetic ACK.
		return hasAcpPromptContent(buildAcpPromptBlocks(delta)) ? delta : null;
	}
	if (pendingExternalInput || declaresExternalCall) {
		const answer = results[0];
		if (!pendingExternalInput || pendingQuestion || !sameExternalInput(finalExternalCall(prefix, externalNames), pendingExternalInput) || delta.length !== 1 || !answer || !sameExternalInput(answer, pendingExternalInput) || answer.isError || !answer.content.some(block => block.type === "image" ? block.data.length > 0 : block.type === "text" && block.text.trim().length > 0)) return null;
		return delta;
	}
	// A question's acknowledged MCP call was already delivered to AGY; only
	// the actual, occurrence-bound learner result may enter its next prompt.
	if (pendingQuestion) {
		const pending = danglingQuestionOf(withoutFailedAssistants(prefix) as LhMessage[]);
		if (!pending || pending.toolCallId !== pendingQuestion.toolCallId || pending.tool !== pendingQuestion.tool) return null;
		if (results.length !== 1 || !results.some(message => message.toolCallId === pending.toolCallId && message.toolName === pending.tool && !message.isError && message.details != null)) return null;
	} else if (results.length || (last?.role === "assistant" && last.stopReason === "toolUse" && last.content.some(block => block.type === "toolCall"))) return null;
	return hasAcpPromptContent(buildAcpPromptBlocks(delta)) ? delta : null;
}

export interface AcpWorkAuthority {
	assertCurrent(): void;
	signal?: AbortSignal;
}

function assertAcpWorkCurrent(authority?: AcpWorkAuthority): void {
	authority?.signal?.throwIfAborted();
	authority?.assertCurrent();
}

export interface AcpFrontendOptions {
	/** Host-owned background work only; never supplied to an admitted learner turn. */
	authority?: AcpWorkAuthority;
	/** A foreground run can make a new automatic request after its learner prompt. */
	steerAuthority?: AcpWorkAuthority & { isAutomatic(message: AgentMessage): boolean };
	/** Foreground prefix, if a later automatic prompt superseded a learner prompt. */
	onAuthorityLost?: (foregroundPrefix?: readonly AgentMessage[]) => void;
	/** Session-wide consumption gate, changed at stdin (not at receipt). */
	onPromptAuthorityChanged?: (guarded: boolean) => void;
	/** Unique live/candidate ownership key (service instance + record, for managed agents). */
	chatId?: string;
	/** Host-only durable binding identity. Must name the same actual record across
	 * service restarts; never used as an in-memory authority or map key. */
	resumeOwner?: string;
	onUsage?: (usage: AssistantMessage["usage"], model: string) => void;
	runAcp?: RunAcpBinary;
	/** Permit for each native inference span. Local MCP execution does not hold it. */
	acquireRequest?: (signal: AbortSignal) => Promise<() => void>;
	resume?: AntigravityResumeReference;
	invalidateResume?: () => void;
	normalizeAssistant?: (message: AssistantMessage) => AssistantMessage;
	onPromptDispatched?: (messages: readonly AgentMessage[], guarded: boolean, foregroundPrefix?: readonly AgentMessage[]) => void;
	/** Managed plugin host's declared input tools, not plugin-supplied predicates. */
	externalInputToolNames?: readonly string[];
	/** Main tutoring host only: a successful turn must have visible text or an
	 * actual admitted LearnHarness tool call, not merely native actions. */
	requireVisibleReply?: boolean;
	/** Ordinary main teaching host only: preserve a proved local question but
	 * discard its native continuation if the sole fault is one late tool call. */
	onColdQuestion?: (proof: AcpColdQuestion) => void;
	/** Main teaching host's exact ledger-owned annotated question tools. */
	annotatedQuestionToolNames?: readonly string[];
	attestAnnotatedQuestionAck?: (assistant: AssistantMessage, call: ToolCall, result: unknown) => NativeAnnotatedQuestionAck | undefined;
	/** Bound practice only: give the host ledger the exact terminating MCP ACK
	 * after delivery and synchronized retirement. The ledger may decline it. */
	confirmPracticeTargetAck?(assistant: AssistantMessage, call: ToolCall, message: ToolResultMessage): void;
	confirmSelectedPracticeAck?(assistant: AssistantMessage, call: ToolCall, message: ToolResultMessage, terminating: boolean): void;
	/** Supplied only by the host's explicit answer operation. */
	pendingExternalInput?: AcpPendingExternalInput;
	/** Saved prepared arguments for that occurrence, not newly executed preparation. */
	preparedExternalInput?: JsonValue;
	/** Synchronous host acceptance of a staged, locally verified external answer.
	 * Atomically accept the answer and invalidate the exact observed reference
	 * (possibly missing on a fresh handoff). A thrown refusal leaves both unchanged. */
	beforeExternalInputMutation?: (reference: AntigravityResumeReference | undefined) => void;
	/** Durable host only. Canonical prefix preceding the current request,
	 * excluding the SDK system message. Archived context is never appended
	 * to the host transcript as a synthetic message. A durable host may omit
	 * historical indices its ordinary model projection already excludes. */
	historyHandoff?: {
		inputStart: number;
		/** Main tutoring host only: budget text when the prompt replays history. */
		tutoringReplay?: true;
		/** Report this scoped local refusal before the host settles ownership. */
		onReplayRefused?: (refusal: LessonReplayRefusal) => void;
		omitHistoryIndices?: ReadonlySet<number>;
		/** Main host's already validated sibling calls and real saved results. */
		requiredBatch?: { calls: readonly PluginQuestionOccurrence[]; resultMessageIds: readonly string[] };
	};
	/** Side-thread host only: quote the lesson/anchor on first dispatch and
	 * current working context on each dispatch, without inventing saved turns. */
	sidePromptContext?: { before?: string; after?: string; freshLesson?: () => Pick<AcpHistoryHandoffOptions, "lessonContext" | "lessonTurns"> };
}

type Listener = (event: AgentEvent, signal: AbortSignal) => void | Promise<void>;
export class AcpLearnerWriteError extends Error {
	readonly failure: AssistantMessage;
	constructor(readonly input: readonly AgentMessage[], model: Model<Api>) {
		super(ANTIGRAVITY_LEARNER_WRITE_FAILED);
		const failure = createAssistantSnapshot(model);
		failure.stopReason = "error";
		failure.errorMessage = this.message;
		markUnadmittedUsage(failure.usage);
		this.failure = failure;
	}
}

type AcpPromptWrite = Readonly<{
	origin: "foreground" | "automatic";
	source: readonly AgentMessage[];
	authority?: AcpWorkAuthority;
	prefix?: readonly AgentMessage[];
}>;

/** Native ACP owns model scheduling. The wrapper uses only Pi's public state,
 * hooks and event contract, and owns its own queues/liveness. No Pi agent loop
 * is run in parallel with AGY. */
export function createAcpFrontendAgent(base: Agent, onUsageOrOpts?: ((usage: AssistantMessage["usage"], model: string) => void) | AcpFrontendOptions, runAcpArg?: RunAcpBinary): Agent {
	const opts: AcpFrontendOptions = typeof onUsageOrOpts === "function" ? { onUsage: onUsageOrOpts, runAcp: runAcpArg } : onUsageOrOpts ?? {};
	const { chatId, onUsage, acquireRequest } = opts;
	const runAcp = opts.runAcp ?? defaultRunAcp;
	let resumeReference = opts.resume;
	const listeners = new Set<Listener>();
	const steering: AgentMessage[] = [];
	const followUps: AgentMessage[] = [];
	let active: { controller: AbortController; done: Promise<void>; steer: () => void } | undefined;
	let streamingMessage: AgentMessage | undefined;
	let errorMessage: string | undefined;
	const pendingToolCalls = new Set<string>();
	const state = new Proxy(base.state, {
		get(target, prop) {
			switch (prop) {
				case "isStreaming": return !!active;
				case "streamingMessage": return streamingMessage;
				case "errorMessage": return errorMessage;
				case "pendingToolCalls": return pendingToolCalls;
				default: return Reflect.get(target, prop, target);
			}
		},
		set(target, prop, value) { return Reflect.set(target, prop, value, target); },
	});
	const drain = (queue: AgentMessage[], mode: "all" | "one-at-a-time") => queue.splice(0, mode === "all" ? queue.length : 1);
	const context = (): AgentContext => ({ messages: [...state.messages], tools: [...state.tools] });

	const run = async (input: AgentMessage[], controller: AbortController, registerSteer: (callback: () => void) => void) => {
		const signal = controller.signal;
		let authority = opts.authority;
		let revoked = false;
		let candidate: ResumeCandidate | undefined;
		const initialMessages = [...state.messages];
		let foregroundPrefix: readonly AgentMessage[] | undefined;
		let pendingJoin: ReturnType<typeof Promise.withResolvers<void>> | undefined;
		let failedLearnerWrite: AcpLearnerWriteError | undefined;
		const steerAuthority = opts.steerAuthority;
		const checkSteer = () => assertAcpWorkCurrent(steerAuthority);
		const maySteer = () => { try { checkSteer(); return true; } catch { return false; } };
		const isLearnerSteer = (message: AgentMessage) => message.role === "user" && hasAcpPromptContent(buildAcpPromptBlocks([message]));
		const systemPromptBlocks = (messages: readonly AgentMessage[]): AcpContentBlock[] =>
			messages.flatMap(message => {
				if (message.role !== "system") return [];
				return typeof message.content === "string"
					? [{ type: "text" as const, text: message.content }]
					: message.content;
			});
		const isSystemReminder = (message: AgentMessage) => message.role === "system" && hasAcpPromptContent(systemPromptBlocks([message]));
		const isAutomaticCargo = (message: AgentMessage) => !!steerAuthority && message.role !== "system" && steerAuthority.isAutomatic(message);
		const isForegroundSteer = (message: AgentMessage) => isLearnerSteer(message) || isSystemReminder(message);
		const revoke = () => {
			// The transport may already have handed a learner's bytes to AGY.
			// Wait for that receipt before deciding whether there is a join.
			if (revoked || pendingJoin) return;
			revoked = true;
			if (chatId && candidate && candidates.get(chatId) === candidate) candidates.delete(chatId);
			state.messages = [...(foregroundPrefix ?? initialMessages)];
			streamingMessage = undefined;
			controller.abort();
			opts.onAuthorityLost?.(foregroundPrefix);
		};
		const assertCurrent = () => {
			if (!authority) return;
			try {
				if (revoked) throw new DOMException("Saved session work was revoked", "AbortError");
				assertAcpWorkCurrent(authority);
			} catch (error) { revoke(); throw error; }
		};
		const assertDispatch = () => { signal.throwIfAborted(); assertCurrent(); };
		const hasAuthority = () => { try { assertCurrent(); return true; } catch { return false; } };
		const armAuthority = (next: AcpWorkAuthority | undefined) => {
			authority?.signal?.removeEventListener("abort", revoke);
			authority = next;
			authority?.signal?.addEventListener("abort", revoke, { once: true });
		};
		armAuthority(authority);
		const initialCount = initialMessages.length;
		let model = state.model as Model<Api>;
		let level = state.thinkingLevel;
		let live: LiveAcpChatSession | undefined;
		let current: ReturnType<typeof createAssistantSnapshot> | undefined;
		let blockIndex: number | undefined;
		let contextWindow: number | undefined;
		let contextUsed: number | undefined;
		let toolAssistant: AssistantMessage | undefined;
		let pendingQuestion: PendingQuestion | undefined;
		let externalAck: AcpPendingExternalInput | undefined;
		let annotatedAck: ResumeCandidate["annotatedAck"];
		let practiceAck: { assistant: AssistantMessage; call: ToolCall; message: ToolResultMessage; delivered: boolean } | undefined;
		let ordinaryPracticeAck: { assistant: AssistantMessage; call: ToolCall; message: ToolResultMessage } | undefined;
		let appStopped = false;
		let lateWork = false;
		let lateToolCalls = 0;
		let additionalLateActivity = false;
		let promptReplaced = false;
		let questionAck: ToolResultMessage | undefined;
		let stopResponseDelivered = false;
		let coldQuestion: AcpColdQuestion | undefined;
		let turnOpen = false;
		let dispatched = false;
		let latestWrite: AcpPromptWrite | undefined;
		let promptAdmitted = false;
		let foregroundWritten = false;
		const steerReady = () => !failedLearnerWrite && steering.length > 0 && (!foregroundWritten || steering.some(isForegroundSteer));
		let retired: boolean | undefined;
		let claimedWorkspace: string | undefined;
		let workspaceMayHaveWriter = false;
		let uncertain = false;
		let releasePermit: (() => void) | undefined;
		let cancelTimer: ReturnType<typeof setTimeout> | undefined;
		let unsubscribe: (() => void) | undefined;
		let detachClose: (() => void) | undefined;
		let updateTail = Promise.resolve();
		let updateError: unknown;
		let steeringTask: Promise<void> | undefined;
		let inTool = false;
		let terminal = false;
		let toolStarts = 0;
		let unapprovedToolRequest = false;
		let actionDiagnostics: ReturnType<typeof createAgyActionDiagnostics> | undefined;
		const bufferedUpdates: Array<() => void> = [];
		const connection = new AbortController();
		let latest: Promise<AcpPromptResult> | undefined;
		const outstanding = new Set<Promise<AcpPromptResult>>();
		let latestWirePrompt: symbol | undefined;
		const wirePending = new Set<symbol>();
		const serialize = <T>(work: () => Promise<T>): Promise<T> => {
			const task = updateTail.then(async () => {
				if (pendingJoin) await pendingJoin.promise;
				assertCurrent();
				return work();
			});
			updateTail = task.then(() => {}, error => { updateError = error; if (!revoked) live?.client.close(); });
			return task;
		};
		const promptUsages: AcpUsage[] = [];
		const emit = async (event: AgentEvent) => {
			if (event.type !== "agent_end") assertCurrent();
			switch (event.type) {
				case "message_start": case "message_update": streamingMessage = event.message; break;
				case "message_end": streamingMessage = undefined; state.messages.push(event.message); break;
				case "tool_execution_start": toolStarts++; pendingToolCalls.add(event.toolCallId); break;
				case "tool_execution_end": pendingToolCalls.delete(event.toolCallId); break;
				case "turn_end": if (event.message.role === "assistant" && event.message.stopReason === "error") errorMessage = event.message.errorMessage; break;
			}
			for (const listener of listeners) {
				if (event.type !== "agent_end") assertCurrent();
				await listener(event.type === "agent_end" && !hasAuthority() ? { type: "agent_end", messages: [] } : event, signal);
			}
			if (event.type !== "agent_end") assertCurrent();
		};
		const append = async (message: AgentMessage) => { await emit({ type: "message_start", message }); await emit({ type: "message_end", message }); };
		const startTurn = async () => { if (!turnOpen) { turnOpen = true; await emit({ type: "turn_start" }); } };
		const ensureAssistant = async () => {
			if (!current) {
				await startTurn();
				current = createAssistantSnapshot(model);
				if (contextWindow !== undefined) current.cliContextWindow = contextWindow;
				if (contextUsed !== undefined) current.cliContextUsed = contextUsed;
				await emit({ type: "message_start", message: current });
			}
			return current;
		};
		const finishBlock = async () => {
			if (!current || blockIndex === undefined) return;
			const block = current.content[blockIndex];
			if (block?.type === "text") await emit({ type: "message_update", message: current, assistantMessageEvent: { type: "text_end", contentIndex: blockIndex, content: block.text, partial: current } });
			if (block?.type === "thinking") await emit({ type: "message_update", message: current, assistantMessageEvent: { type: "thinking_end", contentIndex: blockIndex, content: block.thinking, partial: current } });
			blockIndex = undefined;
		};
		const flushAssistant = async (reason: StopReason, error?: string, usage?: AcpUsage) => {
			const assistant = await ensureAssistant();
			await finishBlock();
			assistant.stopReason = reason;
			if (error) assistant.errorMessage = error;
			if (usage) assistant.usage = acpUsage(usage);
			if (!promptAdmitted) markUnadmittedUsage(assistant.usage);
			current = undefined;
			const normalized = opts.normalizeAssistant?.(assistant) ?? assistant;
			await emit({ type: "message_end", message: normalized });
			return normalized;
		};
		const finishTurn = async (assistant: AssistantMessage, toolResults: ToolResultMessage[] = []) => {
			const turn = { message: assistant, toolResults, context: context(), newMessages: state.messages.slice(initialCount) };
			assertCurrent();
			const decision = await base.finishTurn?.(turn, signal);
			assertCurrent();
			await emit({ type: "turn_end", message: assistant, toolResults });
			turnOpen = false;
			return decision;
		};
		const release = () => { releasePermit?.(); releasePermit = undefined; };
		const permitSignal = AbortSignal.any([signal, connection.signal]);
		const acquire = async () => {
			assertCurrent();
			if (!releasePermit && acquireRequest) releasePermit = await acquireRequest(permitSignal);
			permitSignal.throwIfAborted();
			assertCurrent();
		};
		const cancel = () => {
			if (!live) return;
			live.client.notify("session/cancel", { sessionId: live.sessionId });
			cancelTimer ??= setTimeout(() => live?.client.close(), CANCEL_GRACE_MS);
		};
		const onAbort = () => { release(); cancel(); void live?.mcp?.endTurn(); };
		signal.addEventListener("abort", onAbort, { once: true });
		const applyPreparation = async (instructions: readonly AgentMessage[] = []) => {
			assertCurrent();
			const nextContext = context();
			nextContext.messages.push(...instructions);
			const prepared = await base.prepareRequest?.({ context: nextContext, model, thinkingLevel: level }, signal);
			assertCurrent();
			if (prepared?.context) {
				const transient = new Set(instructions);
				state.messages = transient.size ? prepared.context.messages.filter(message => !transient.has(message)) : prepared.context.messages;
				if (prepared.context.tools) state.tools = prepared.context.tools;
			}
			if (prepared?.model) model = prepared.model;
			if (prepared?.thinkingLevel) level = prepared.thinkingLevel;
			signal.throwIfAborted();
		};
		const sendPrompt = (buildPrompt: () => { blocks: AcpContentBlock[]; source: readonly AgentMessage[] }, writeAuthority: AcpWorkAuthority | undefined, unguardedPrefix?: readonly AgentMessage[], beforeLearner?: AgentMessage[]) => {
			if (!live) throw new Error("Missing ACP session");
			const { client, sessionId } = live;
			const wirePrompt = Symbol();
			let write: AcpPromptWrite;
			let source: readonly AgentMessage[];
			const previous = latest;
			if (previous) promptReplaced = true;
			let join: typeof pendingJoin;
			let rollback: (() => void) | undefined;
			let refusedAutomatic: { error: unknown } | undefined;
			const completeJoin = (sent: boolean) => {
				if (!join || pendingJoin !== join) return;
				pendingJoin = undefined;
				try {
					if (sent) {
						foregroundWritten = true;
						foregroundPrefix = undefined;
						armAuthority(undefined);
						opts.onPromptAuthorityChanged?.(false);
					} else {
						// The learner's local failure is separate from the guarded
						// prompt. Roll its staging out of native context and let the
						// still-current owner settle its own work, if the pipe lives.
						failedLearnerWrite = new AcpLearnerWriteError(write.source.filter(isLearnerSteer), model);
						if (beforeLearner) state.messages = beforeLearner;
						// Apply deferred revocation under the old guard. Only a
						// revoked owner may be cut off because the join failed.
						if (!hasAuthority()) client.close();
					}
				} finally { join.resolve(); }
			};
			const request = client.request<AcpPromptResult>("session/prompt", () => {
				const prompt = buildPrompt();
				source = steerAuthority || opts.historyHandoff ? prompt.source : state.messages;
				return { sessionId, prompt: ensureNonEmptyAcpPrompt(prompt.blocks) };
			}, {
				assertDispatch: () => {
					assertDispatch();
					try { assertAcpWorkCurrent(writeAuthority); }
					catch (error) {
						if (!authority && unguardedPrefix) refusedAutomatic = { error };
						throw error;
					}
				},
				keepConnectionOnWriteFailure: () => !!join && pendingJoin === join,
				onWriting: () => {
					const prior = { authority, foregroundPrefix, latestWrite, promptAdmitted, dispatched, foregroundWritten, latestWirePrompt, unapprovedToolRequest };
					latestWirePrompt = wirePrompt;
					wirePending.add(wirePrompt);
					unapprovedToolRequest = false;
					// Q285: the runtime does not identify which prompt produced a
					// session event. Hold ambiguous consumption until delivery of
					// the learner's write is known, without disarming the old guard.
					if (steerAuthority && authority && !writeAuthority) join = pendingJoin = Promise.withResolvers<void>();
					else {
						foregroundPrefix = writeAuthority ? (authority ? foregroundPrefix : unguardedPrefix) : undefined;
						armAuthority(writeAuthority);
						if (steerAuthority && !writeAuthority) foregroundWritten = true;
						opts.onPromptAuthorityChanged?.(!!writeAuthority);
					}
					// This receipt never acknowledges an earlier guarded marker.
					write = { origin: writeAuthority ? "automatic" : "foreground", source: [...source], authority: writeAuthority, prefix: writeAuthority ? foregroundPrefix : undefined };
					latestWrite = write;
					promptAdmitted = false;
					dispatched = true;
					return rollback = () => {
						foregroundPrefix = prior.foregroundPrefix;
						armAuthority(prior.authority);
						if (join && previous) latest = previous;
						latestWrite = prior.latestWrite;
						promptAdmitted = prior.promptAdmitted;
						dispatched = prior.dispatched;
						foregroundWritten = prior.foregroundWritten;
						latestWirePrompt = prior.latestWirePrompt;
						unapprovedToolRequest = prior.unapprovedToolRequest;
						wirePending.delete(wirePrompt);
						completeJoin(false);
						opts.onPromptAuthorityChanged?.(!!prior.authority);
					};
				},
				onSent: () => {
					completeJoin(true);
					if (write === latestWrite) promptAdmitted = true;
					try { assertAcpWorkCurrent(write.authority); } catch { return; }
					opts.onPromptDispatched?.(write.source, write.origin === "automatic", write.prefix);
				},
				onResponseReceived: () => { wirePending.delete(wirePrompt); },
			}).then(async result => {
				if (pendingJoin) await pendingJoin.promise;
				// Superseded prompt responses do not end the run; their usage, if
				// actually reported, is still accounted for once per response.
				if (result?.usage) { promptUsages.push(result.usage); onUsage?.(acpUsage(result.usage), `${model.provider}:${model.id}`); }
				assertCurrent();
				await base.onProviderStreamEvent?.({ stopReason: result?.stopReason, usage: result?.usage }, model);
				assertCurrent();
				return result;
			}, error => {
				// A connection error can reject before the stdin callback runs.
				if (join && pendingJoin === join) rollback?.();
				throw error;
			});
			if (refusedAutomatic) {
				// A refused new automatic write must not become the latest prompt
				// or terminate the still-admitted foreground request.
				void request.catch(() => {});
				throw refusedAutomatic.error;
			}
			if (!failedLearnerWrite || !previous) latest = request;
			outstanding.add(request);
			const forget = () => { outstanding.delete(request); wirePending.delete(wirePrompt); };
			void request.then(forget, forget);
			return request;
		};
		const withOptionalCargo = (cargo: readonly AgentMessage[], messages: readonly AgentMessage[], blocks: AcpContentBlock[], build = buildAcpPromptBlocks) => {
			const ids = new Set(cargo.map(message => (message as LhMessage).id).filter(Boolean));
			const isCargo = (message: AgentMessage) => cargo.includes(message) || (message.role === "custom" && ids.has((message as LhMessage).id));
			return () => {
				// Setup, MCP discovery and permit acquisition can all yield.
				// A revoked marker must not be sent or recorded as learner input.
				if (!cargo.length || maySteer()) return { blocks, source: messages };
				state.messages = state.messages.filter(message => !isCargo(message));
				const source = messages.filter(message => !isCargo(message));
				return { blocks: build(source), source };
			};
		};
		const queueNextMessages = async (assistant: AssistantMessage, toolResults: ToolResultMessage[]) => {
			const prospective = context();
			if (foregroundWritten) prospective.messages.push(...steering);
			let next = await base.prepareNextTurnWithContext?.({ message: assistant, toolResults, context: prospective, newMessages: state.messages.slice(initialCount) }, signal);
			assertCurrent();
			if (!next) next = await base.prepareNextTurn?.(signal);
			assertCurrent();
			if (next?.context || next?.model || next?.thinkingLevel) throw new Error("Antigravity cannot replace a live native session context");
			if (next?.messages) steering.push(...next.messages);
		};
		const scheduleSteer = () => {
			if (!latest || !steerReady() || steeringTask || inTool || appStopped || terminal || signal.aborted) return;
			steeringTask = serialize(async () => {
				if (appStopped || terminal || signal.aborted || inTool || !steerReady()) return;
				// Bound learner runs don't write another automatic-only prompt. The
				// existing registry keeps undelivered work for an idle wake; this
				// live copy can still ride a learner steer before settlement.
				let messages = foregroundWritten && base.steeringMode !== "all"
					? steering.splice(steering.findIndex(isForegroundSteer), 1)
					: drain(steering, base.steeringMode);
				// Pending host cargo cannot turn into a new request merely because
				// an earlier learner prompt started with valid admission.
				if (steerAuthority && !maySteer()) messages = messages.filter(message => !isAutomaticCargo(message));
				if (!messages.length) return;
				const instructions = messages.filter(message => message.role === "system");
				const reminderBlocks = systemPromptBlocks(instructions);
				const hasReminder = hasAcpPromptContent(reminderBlocks);
				let automaticOnly = !!steerAuthority && !messages.some(isLearnerSteer) && !hasReminder;
				if (current) {
					const decision = await finishTurn(await flushAssistant("stop"));
					if (decision?.action === "end") { appStopped = true; cancel(); return; }
				}
				const before = state.messages.slice();
				try {
					if (automaticOnly) checkSteer();
					// A mixed batch carrying learner words is one foreground write;
					// only current cargo rides along, and never publishes on enqueue.
					for (const message of messages) {
						if (message.role === "system") continue;
						if (isAutomaticCargo(message)) state.messages.push(message);
						else await append(message);
					}
					await applyPreparation(instructions);
					if (live && (model.id !== live.modelId || level !== live.thinkingLevel)) throw new Error("Antigravity cannot change a model during a running prompt");
					const delta = state.messages.slice(before.length);
					const cargo = steerAuthority ? delta.filter(isAutomaticCargo) : [];
					const hasLearner = delta.some(isLearnerSteer);
					automaticOnly = !!steerAuthority && !hasLearner && !hasReminder;
					if (foregroundWritten && automaticOnly) { state.messages = before; return; }
					// ACP has no mid-session system role. Carry transient host reminders
					// only on this prompt, outside canonical history and resume hashes.
					const buildDeltaBlocks = (source: readonly AgentMessage[]) => [...buildAcpPromptBlocks(source), ...reminderBlocks];
					const blocks = buildDeltaBlocks(delta);
					if (!hasAcpPromptContent(blocks)) return;
					await acquire();
					if (automaticOnly) checkSteer();
					if (!signal.aborted && !appStopped) {
						const writeAuthority = steerAuthority
							? (automaticOnly ? steerAuthority : hasLearner ? undefined : authority)
							: authority;
						const prompt = withOptionalCargo(automaticOnly ? [] : cargo, delta, blocks, buildDeltaBlocks);
						sendPrompt(prompt, writeAuthority, automaticOnly ? before : undefined, hasLearner ? before : undefined);
					}
				} catch (error) {
					if (!authority && automaticOnly && !maySteer()) {
						state.messages = before;
						return; // permit the already-sent learner prompt to settle
					}
					throw error;
				}
			}).catch(() => {}).finally(() => { steeringTask = undefined; scheduleSteer(); });
		};
		registerSteer(scheduleSteer);
		try {
			await emit({ type: "agent_start" });
			const queued = drain(steering, base.steeringMode);
			const firstCargo = new Set(steerAuthority && !opts.authority ? queued.filter(isAutomaticCargo) : []);
			// Prequeued cargo rides the first learner write, never its own prompt.
			// Stage it for context validation without publishing it as accepted input.
			for (const message of [...input, ...queued]) {
				if (!firstCargo.has(message)) await append(message);
				else if (maySteer()) state.messages.push(message);
			}
			const resumeRef = resumeReference ?? (chatId && !opts.invalidateResume ? ephemeralReferences.get(chatId) : undefined);
			const invalidate = (durableAlreadyInvalidated = false) => {
				assertCurrent();
				// Durable invalidation must succeed before any native mutation.
				// A staged durable answer consumes that reference atomically with
				// the accepted occurrence, never in a second store write.
				if (!durableAlreadyInvalidated) opts.invalidateResume?.();
				resumeReference = undefined;
				if (chatId) {
					candidates.delete(chatId);
					ephemeralReferences.delete(chatId);
				}
			};
			// Local preparation/refusal does not modify native history. Preserve
			// the old reference until we prove a mismatch or begin native setup.
			if (runAcp === defaultRunAcp && !antigravityRuntimeAllowed()) throw new Error(RUNTIME_UNAVAILABLE);
			if (opts.resumeOwner !== undefined && (!chatId || !opts.resumeOwner)) throw new Error("Antigravity durable resume requires a scoped host owner");
			const resumeOwner = opts.resumeOwner ?? chatId;
			await applyPreparation();
			const tools = state.tools;
			const externalNames = (opts.externalInputToolNames ?? []).filter(name => tools.some(tool => tool.name === name) && !(QUESTION_TOOLS as readonly string[]).includes(name));
			const annotatedNames = (opts.annotatedQuestionToolNames ?? []).filter(name => tools.some(tool => tool.name === name) && !(QUESTION_TOOLS as readonly string[]).includes(name) && !externalNames.includes(name));
			const toolSignature = JSON.stringify(tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters, outputSchema: t.outputSchema })));
			const guideFiles = opts.requireVisibleReply && tools.some(tool => tool.name === "read" || tool.name === "pdf");
			const systemPrompt = guideFiles ? [state.systemPrompt, FILE_TOOL_GUIDANCE].filter(Boolean).join("\n\n") : state.systemPrompt;
			const tempDir = resumeScratchCwd(resumeOwner ?? randomUUID());
			// A runtime chat ID can change while the durable owner's cwd stays
			// the same. Claim before opening ACP, across fallback and retirement.
			if (resumeOwner) {
				if (claimedWorkspaces.has(tempDir)) throw new Error("Antigravity's working folder is in use, or a previous process could not be confirmed stopped");
				claimedWorkspaces.add(tempDir);
				claimedWorkspace = tempDir;
			}
			const config = { modelId: model.id, thinkingLevel: level, systemPrompt, toolSignature, cwd: tempDir };
			const canonical = canonicalMessages(state.messages);
			const handoff = opts.historyHandoff;
			if (handoff && (!chatId || !opts.invalidateResume || !Number.isSafeInteger(handoff.inputStart) || handoff.inputStart < 0 || handoff.inputStart > canonical.length)) throw new Error("Antigravity history handoff requires a durable owner and exact input boundary");
			const isCompaction = (message: AgentMessage) => message.role === "custom" && (message as LhMessage & { customType?: string }).customType === "compaction";
			const prompt = (input: readonly AgentMessage[], history: AcpContentBlock[] = [], legacySideBefore?: string): AcpContentBlock[] => {
				const cargo = buildAcpPromptBlocks(input);
				if (!opts.sidePromptContext) return [...history, ...cargo];
				const { after } = opts.sidePromptContext;
				const delta = canonicalMessages(input);
				if (!chatId || !opts.resumeOwner || !opts.invalidateResume || tools.length || opts.pendingExternalInput || opts.beforeExternalInputMutation || delta.length !== 1 || delta[0]?.role !== "user" || !hasAcpPromptContent(cargo)) throw new Error("Antigravity side context requires one new side-thread question and an exact native owner");
				return [...history, ...(legacySideBefore ? [{ type: "text" as const, text: legacySideBefore }] : []), ...cargo, ...(after ? [{ type: "text" as const, text: after }] : [])];
			};
			// Archive blocks are wire context, never live-input receipts. Keep
			// the chosen archive even when the last write gate drops live cargo.
			const promptPlan = (source: readonly AgentMessage[], history?: AcpContentBlock[], legacySideBefore?: string) => {
				const render = (messages: readonly AgentMessage[]) => prompt(messages, history, legacySideBefore);
				return { source, blocks: render(source), render };
			};
			const archive = (start: number) => canonical.slice(start, handoff?.inputStart).filter((_message, index) => !handoff?.omitHistoryIndices?.has(start + index));
			const handoffBlocks = (history: readonly AgentMessage[], input: readonly AgentMessage[], options: AcpHistoryHandoffOptions = {}): AcpContentBlock[] | undefined => {
				const results = input.filter(message => message.role === "toolResult");
				const pastCalls = new Set(history.flatMap(message => message.role === "assistant" ? message.content.flatMap(block => block.type === "toolCall" ? [block.id] : []) : []));
				const batch = handoff?.requiredBatch;
				const resultIds = new Set(batch?.resultMessageIds);
				const requiredResults = new Set(options.requiredResults);
				const foundResults = new Set<string>();
				if (resultIds.size) for (const message of history) {
					const id = (message as LhMessage).id;
					if (message.role !== "toolResult" || !resultIds.has(id)) continue;
					if (foundResults.has(id)) return;
					foundResults.add(id);
					requiredResults.add(message);
				}
				if (foundResults.size !== resultIds.size) return;
				// A graph seed is part of the opening prompt, not a prior turn.
				const bounded = handoff?.tutoringReplay && history.some(message => message.role !== "custom" || message.customType !== "graph-context");
				// Reserve all current input (including previously accepted parked
				// steers), then budget the historical block in the same rendered
				// text units, allowing a separator between history and current input.
				const currentBlocks = bounded ? prompt(input) : undefined;
				const available = currentBlocks ? ANTIGRAVITY_MAX_PROMPT_BYTES - promptTextBytes(currentBlocks) : undefined;
				if (available !== undefined && available < 0) throw new LessonReplayRefusal(REPLAY_TOO_LARGE);
				const cargo = selectAcpHistoryHandoff(history, {
					...options,
					...(available !== undefined ? { maxBytes: Math.max(0, available - (currentBlocks?.length ? 2 : 0)), byteMeasure: "rendered-text" } : {}),
					requiredResults,
					requiredToolCallIds: new Set(results.filter(message => pastCalls.has(message.toolCallId)).map(message => message.toolCallId)),
					requiredToolCallOccurrences: [...(batch?.calls ?? []), ...results.flatMap(message => {
						const occurrence = (message as LhMessage).lhQuestionOccurrence;
						return occurrence && pastCalls.has(occurrence.toolCallId) ? [occurrence] : [];
					})],
				});
				if (!cargo) {
					// A bounded switch-back must not fall through to a fresh prompt
					// that could omit a result required by the verified native prefix.
					if (bounded) throw new LessonReplayRefusal("The required Antigravity handoff context does not fit or its pending input is no longer available. Switch this lesson to another provider to continue.");
					return;
				}
				const blocks = prompt(input, cargo);
				if (bounded && promptTextBytes(blocks) > ANTIGRAVITY_MAX_PROMPT_BYTES) throw new LessonReplayRefusal(REPLAY_TOO_LARGE);
				return cargo;
			};
			let resumePlan: ReturnType<typeof promptPlan> | undefined;
			if (resumeOwner && validAntigravityResume(resumeRef, canonical.length) && (!handoff || handoff.inputStart >= resumeRef.messageCount)) {
				const prefix = canonical.slice(0, resumeRef.messageCount);
				if (fingerprintMatches(resumeOwner, resumeRef, config, prefix)) {
					const delta = canonical.slice(prefix.length);
					const pending = danglingQuestionOf(withoutFailedAssistants(prefix) as LhMessage[]) ?? undefined;
					const intervening = handoff ? withoutFailedAssistants(canonical.slice(prefix.length, handoff.inputStart)) : [];
					if (!intervening.length) {
						const pure = synchronizedDelta(prefix, delta, pending, externalNames, opts.pendingExternalInput);
						if (pure) {
							if (!handoff && opts.sidePromptContext?.before) throw new Error("Antigravity side context requires one new side-thread question and an exact native owner");
							resumePlan = promptPlan(pure);
						}
					} else if (handoff && !opts.pendingExternalInput && !delta.some(isCompaction)) {
						const currentInput = withoutFailedAssistants(canonical.slice(handoff.inputStart));
						const firstReply = intervening.findIndex(message => message.role === "assistant");
						// Validate any result the restored native session is waiting
						// for, then keep it even if the oldest other-provider turns
						// are dropped. No unsynchronized native reply may bridge.
						const foreignReply = (message: Extract<AgentMessage, { role: "assistant" }>) => {
							if (!opts.sidePromptContext || !("sideModel" in message) || typeof message.sideModel !== "string") return message.provider !== model.provider;
							return !message.sideModel.startsWith(`${model.provider}:`);
						};
						const boundary = firstReply < 0 ? intervening : intervening.slice(0, firstReply);
						if (intervening.every(message => message.role !== "assistant" || foreignReply(message))
							&& !currentInput.some(message => message.role === "assistant")
							&& synchronizedDelta(prefix, boundary, pending, externalNames)) {
							const requiredResults = new Set(boundary.filter(message => message.role === "toolResult"));
							const history = handoffBlocks(archive(prefix.length), currentInput, { applyCompaction: false, requiredResults });
							if (history) resumePlan = promptPlan(currentInput, history);
						}
					}
				}
			}
			const freshPlan = () => {
				if (!handoff) {
					if (resumeRef) { invalidate(); throw new Error("Antigravity saved session does not match this chat or its current context"); }
					if (opts.pendingExternalInput) throw new Error("Antigravity cannot answer an external input without a synchronized native session");
					if (canonical.some(message => message.role === "assistant" || message.role === "toolResult" || isCompaction(message))) throw new Error("Antigravity cannot continue this history without a synchronized native session");
					return promptPlan(state.messages, [], opts.sidePromptContext?.before);
				}
				const history = archive(0);
				const currentTail = canonical.slice(handoff.inputStart);
				const currentInput = withoutFailedAssistants(currentTail).filter(message => !isCompaction(message));
				if (currentInput.some(message => message.role === "assistant")) throw new Error("Antigravity could not separate the current input from its conversation history");
				let preparedInput: AcpHistoryHandoffOptions["preparedInput"];
				if (opts.pendingExternalInput) {
					const answer = currentInput[0];
					const owner = withoutFailedAssistants(history).at(-1);
					if (owner?.role !== "assistant" || opts.preparedExternalInput === undefined || !opts.beforeExternalInputMutation || !sameExternalInput(finalExternalCall(history, externalNames), opts.pendingExternalInput) || currentInput.length !== 1 || answer?.role !== "toolResult" || !sameExternalInput(answer, opts.pendingExternalInput) || answer.isError || !answer.content.some(block => block.type === "image" ? block.data.length > 0 : block.type === "text" && block.text.trim().length > 0)) throw new Error("Antigravity external input authority is no longer current");
					const contentIndex = owner.content.findIndex(block => block.type === "toolCall" && block.id === answer.toolCallId && block.name === answer.toolName);
					preparedInput = { message: owner, contentIndex, arguments: opts.preparedExternalInput };
				}
				const cargo = handoffBlocks(history, currentInput, { compactionTail: currentTail, lessonContext: opts.sidePromptContext?.before, ...opts.sidePromptContext?.freshLesson?.(), preparedInput });
				if (!cargo) throw new Error("The required Antigravity handoff context does not fit or its pending input is no longer available");
				return promptPlan(currentInput, cargo);
			};
			let firstPlan = resumePlan ?? freshPlan();
			let mutationStarted = false;
			const openSession = async (target?: AntigravityResumeReference): Promise<LiveAcpChatSession> => {
				if (chatId && (await retiringSessions.get(chatId) === false || liveChatSessions.has(chatId))) throw new Error("The previous Antigravity process did not stop; its session cannot be safely resumed");
				const removeScratchDirectory = await createAcpScratchDirectory(tempDir, !!resumeOwner);
				let client: AcpClient | undefined;
				let mcp: DirectMcpServer | null = null;
				let cleanPromise: Promise<boolean> | undefined;
				const cleanup = () => {
					if (cleanPromise) return cleanPromise;
					const retiring = Promise.resolve().then(async () => client ? client.closeAndWait() : !workspaceMayHaveWriter);
					const cleaned = cleanPromise = Promise.resolve().then(async () => {
						await mcp?.close().catch(() => {});
						const stopped = await retiring;
						if (stopped) {
							workspaceMayHaveWriter = false;
							await removeScratchDirectory?.();
						}
						return stopped;
					});
					if (chatId) {
						retiringSessions.set(chatId, cleaned);
						void cleaned.then(stopped => { if (stopped && retiringSessions.get(chatId) === cleaned) retiringSessions.delete(chatId); });
					}
					return cleaned;
				};
				try {
					if (tools.length) mcp = await createDirectMcpServer(tools);
					signal.throwIfAborted();
					if (runAcp === defaultRunAcp && !antigravityRuntimeAllowed()) throw new Error(RUNTIME_UNAVAILABLE);
					if (chatId && (liveChatSessions.has(chatId) || retiringSessions.has(chatId))) throw new Error(RETIREMENT_FAILED);
					const env = externalCliEnv();
					if (!mutationStarted) {
						assertDispatch();
						// Registration/occurrence and current reference checks immediately
						// precede the host acceptance. No await through consumption and spawn.
						let durableAnswerAccepted = false;
						if (opts.beforeExternalInputMutation) {
							if (!opts.pendingExternalInput || !chatId || (!target && !handoff)) throw new Error("Antigravity external input authority is no longer current");
							const durable = !!opts.invalidateResume;
							if (durable ? !opts.resumeOwner || resumeReference !== resumeRef : !target || ephemeralReferences.get(chatId) !== target) throw new Error("Antigravity external input authority is no longer current");
							// Same atomic acceptance whether the native conversation is
							// resumed or rebuilt. A fallback never accepts the answer twice.
							opts.beforeExternalInputMutation(resumeRef);
							durableAnswerAccepted = durable;
						}
						invalidate(durableAnswerAccepted);
						mutationStarted = true;
					}
					assertDispatch();
					const child = runAcp([...ACP_ARGS], { cwd: tempDir, env });
					if (!child) throw new Error(AntigravityError.NotInstalled);
					workspaceMayHaveWriter = true;
					// Setup cannot grant permission. If setup is revoked, even its
					// ordinary denial can only cancel while the writer retires.
					client = new AcpClient(child, () => ({ allowed: false, isCurrent: () => !signal.aborted && hasAuthority() }), runAcp === defaultRunAcp && process.platform !== "win32");
					const initialized = await client.request<{ agentCapabilities?: { mcpCapabilities?: { http?: boolean }; sessionCapabilities?: { resume?: object; close?: object } } }>("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: packageMetadata.name, version: packageMetadata.version } }, { signal, timeoutMs: 90_000, assertDispatch });
					assertAntigravityRuntime(initialized);
					if (mcp && initialized.agentCapabilities?.mcpCapabilities?.http !== true) throw new Error("Antigravity does not advertise HTTP MCP support");
					if (chatId && !isRecord(initialized.agentCapabilities?.sessionCapabilities?.resume)) throw new Error("Antigravity does not advertise native session resume");
					const canCloseSession = isRecord(initialized.agentCapabilities?.sessionCapabilities?.close);
					if (chatId && !canCloseSession) throw new Error("Antigravity does not advertise native session close required for resume");
					// AGY defaults to lazy MCP discovery; request only our configured
					// server eagerly on both new and resume, not global eager loading.
					const setup = { cwd: tempDir, mcpServers: mcp ? [mcp.mcpServer] : [], ...(systemPrompt || mcp ? { _meta: { antigravity: { ...(systemPrompt ? { systemPrompt: { append: systemPrompt } } : {}), ...(mcp ? { eagerMcpServers: [ACP_MCP_SERVER_NAME] } : {}) } } } : {}) };
					let created: { sessionId?: string };
					if (target) {
						// Resume restores native history and reconnects the current MCP
						// registry. We verify the host binding, not hidden CLI history.
						let restored: Record<string, unknown>;
						try { restored = await client.request<Record<string, unknown>>("session/resume", { ...setup, sessionId: target.sessionId }, { signal, timeoutMs: 90_000, assertDispatch }); }
						catch (error) {
							if (signal.aborted) throw error;
							throw new NativeResumeUnavailable("Antigravity could not resume the saved session");
						}
						if (!validResumeResponse(restored, target.sessionId)) throw new NativeResumeUnavailable("Antigravity did not confirm the restored session");
						created = { ...restored, sessionId: target.sessionId };
					} else {
						created = await client.request<{ sessionId?: string }>("session/new", setup, { signal, timeoutMs: 90_000, assertDispatch });
					}
					if (typeof created?.sessionId !== "string" || !created.sessionId) throw new Error("agy acp returned no session id");
					if (chatId && (created.sessionId.length > 1024 || /[\u0000-\u001f\u007f]/.test(created.sessionId))) throw new Error("agy acp returned an invalid session id");
					await selectAntigravityModel(client, created, model.id, level, { signal, assertDispatch });
					assertCurrent();
					// A fresh native setup must complete authenticated discovery of
					// this run's exact registry before any prompt can be admitted.
					await mcp?.waitForToolList(signal);
					client.onClose(() => { void cleanup(); });
					return { client, sessionId: created.sessionId, mcp, canCloseSession, ...config, cleanup };
				} catch (error) {
					if (!await cleanup()) throw new Error(RETIREMENT_FAILED);
					throw error;
				}
			};
			try {
				live = await openSession(resumePlan ? resumeRef : undefined);
			} catch (error) {
				// Only a confirmed-retired, pre-prompt resume attempt can fall
				// back. New process, fresh bearer, at most one prompt dispatch.
				if (!handoff || !(error instanceof NativeResumeUnavailable) || signal.aborted) throw error;
				assertDispatch();
				firstPlan = freshPlan();
				live = await openSession();
			}
			if (chatId) liveChatSessions.set(chatId, live);
			detachClose = live.client.onClose(() => connection.abort());
			if (agyDiagnosticEnabled()) actionDiagnostics = createAgyActionDiagnostics(tools.map(tool => `mcp_${ACP_MCP_SERVER_NAME}_${tool.name}`));
			live.client.setPermissionHandler(params => {
				// No request-specific identity when two prompts overlap. Check
				// attribution at receipt, before a pending learner write can settle.
				const wirePrompt = !pendingJoin && latestWirePrompt && wirePending.size === 1 && wirePending.has(latestWirePrompt) ? latestWirePrompt : undefined;
				const decide = () => {
					if (!live || !hasAuthority()) return undefined;
					const writer = live, owner = authority, prompt = latestWrite;
					if (dispatched && params.sessionId === writer.sessionId) {
						actionDiagnostics?.observe(params.toolCall);
						// Preserve normal denial, but the cold exception only permits
						// an announcement, not a further request to run a tool.
						if (terminal || appStopped) additionalLateActivity = true;
					}
					const canAllow = () => dispatched && !terminal && !uncertain && !appStopped && !signal.aborted && params.sessionId === writer.sessionId;
					const eligible = canAllow();
					const allowed = eligible && isLearnHarnessPermissionRequest(params, tools);
					if (eligible && !allowed && wirePrompt && latestWirePrompt === wirePrompt && isRecord(params.toolCall)) unapprovedToolRequest = true;
					return { allowed, isCurrent: () =>
						live === writer && !writer.invalidated && (!chatId || liveChatSessions.get(chatId) === writer) &&
						authority === owner && latestWrite === prompt && !pendingJoin && hasAuthority() &&
						!signal.aborted && !connection.signal.aborted && (!allowed || canAllow()),
					};
				};
				return pendingJoin ? pendingJoin.promise.then(decide) : decide();
			});
			signal.throwIfAborted();
			const acceptUpdate = (update: AcpSessionUpdate, sessionId?: string) => {
				if (sessionId !== live?.sessionId || !dispatched || uncertain || !hasAuthority()) return;
				if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") actionDiagnostics?.observe(update);
				// ACP does not identify the corresponding HTTP execution. Count this
				// as unknown work even when its name and arguments match the local pose.
				if ((terminal || appStopped) && update.sessionUpdate === "tool_call") lateToolCalls++;
				if (terminal) {
					if (update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_thought_chunk") lateWork = true;
					return;
				}
				if (base.onProviderStreamEvent && ["usage_update", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update"].includes(update.sessionUpdate)) {
					void serialize(async () => { await base.onProviderStreamEvent?.(update, model); assertCurrent(); }).catch(() => {});
				}
				if (update.sessionUpdate === "usage_update") {
					if (typeof update.size === "number" && Number.isSafeInteger(update.size) && update.size > 0) contextWindow = update.size;
					if (typeof update.used === "number" && Number.isSafeInteger(update.used) && update.used > 0) contextUsed = update.used;
					if (current) {
						if (contextWindow !== undefined) current.cliContextWindow = contextWindow;
						if (contextUsed !== undefined) current.cliContextUsed = contextUsed;
					}
					return;
				}
				if (update.sessionUpdate !== "agent_message_chunk" && update.sessionUpdate !== "agent_thought_chunk") return;
				const content = update.content as { type?: string; text?: unknown } | undefined;
				if (content?.type !== "text" || typeof content.text !== "string" || !content.text) return;
				const text = content.text;
				if (appStopped) { lateWork = true; return; }
				if (signal.aborted) return;
				const accept = () => { void serialize(async () => {
					const assistant = await ensureAssistant();
					const type = update.sessionUpdate === "agent_message_chunk" ? "text" : "thinking";
					if (blockIndex !== undefined && assistant.content[blockIndex]?.type !== type) await finishBlock();
					if (blockIndex === undefined) {
						blockIndex = assistant.content.length;
						assistant.content.push(type === "text" ? { type, text: "" } : { type, thinking: "" });
						await emit({ type: "message_update", message: assistant, assistantMessageEvent: { type: type === "text" ? "text_start" : "thinking_start", contentIndex: blockIndex, partial: assistant } });
					}
					const block = assistant.content[blockIndex];
					if (block?.type === "text") block.text += text;
					else if (block?.type === "thinking") block.thinking += text;
					await emit({ type: "message_update", message: assistant, assistantMessageEvent: { type: type === "text" ? "text_delta" : "thinking_delta", contentIndex: blockIndex, delta: text, partial: assistant } });
				}).catch(() => {}); };
				if (inTool) bufferedUpdates.push(accept);
				else accept();
			};
			unsubscribe = live.client.onUpdate((update, sessionId) => {
				if (pendingJoin) void pendingJoin.promise.then(() => acceptUpdate(update, sessionId));
				else acceptUpdate(update, sessionId);
			});
			await acquire();
			live.mcp?.beginTurn(tools, {
				waitForAuthority: () => pendingJoin?.promise,
				assertCurrent,
				beforeToolCall: base.beforeToolCall,
				afterToolCall: base.afterToolCall,
				onToolStart: toolCall => {
					ordinaryPracticeAck = undefined;
					inTool = true;
					release();
					return serialize(async () => {
						const assistant = await ensureAssistant();
						await finishBlock();
						assistant.content.push(toolCall);
						await emit({ type: "message_update", message: assistant, assistantMessageEvent: { type: "toolcall_end", contentIndex: assistant.content.length - 1, toolCall, partial: assistant } });
						toolAssistant = await flushAssistant("toolUse");
						await emit({ type: "tool_execution_start", toolCallId: toolCall.id, toolName: toolCall.name, args: toolCall.arguments });
						return { assistantMessage: toolAssistant, context: context() };
					});
				},
				onToolUpdate: (toolCall, partialResult) => serialize(() => emit({ type: "tool_execution_update", toolCallId: toolCall.id, toolName: toolCall.name, args: toolCall.arguments, partialResult })),
				onToolEnd: outcome => serialize(async () => {
					const { toolCall, result, isError, durationMs } = outcome;
					const assistant = toolAssistant;
					const proof = assistant && !isError && annotatedNames.includes(toolCall.name) ? opts.attestAnnotatedQuestionAck?.(assistant, toolCall, result) : undefined;
					const ackContentDigest = proof && hash([result.content, result.details]);
					await emit({ type: "tool_execution_end", toolCallId: toolCall.id, toolName: toolCall.name, result, isError, durationMs });
					const message: ToolResultMessage = { role: "toolResult", toolCallId: toolCall.id, toolName: toolCall.name, content: result.content, details: result.details, isError, timestamp: Date.now() };
					const resultDigest = proof && ackContentDigest === hash([message.content, message.details]) ? hash(message) : undefined;
					await append(message);
					const decision = assistant ? await finishTurn(assistant, [message]) : undefined;
					toolAssistant = undefined;
					if (!signal.aborted && (decision?.action === "end" || (decision?.action !== "continue" && result.terminate))) {
						appStopped = true;
						if (bufferedUpdates.length) lateWork = true;
						bufferedUpdates.length = 0;
						if (!isError && (QUESTION_TOOLS as readonly string[]).includes(toolCall.name)) {
							pendingQuestion = { toolCallId: toolCall.id, tool: toolCall.name };
							if (opts.onColdQuestion && result.terminate === true && message.details === null) questionAck = message;
						}
						if (externalNames.includes(toolCall.name)) {
							const pending = { toolCallId: toolCall.id, toolName: toolCall.name };
							if (result.terminate === true && isEmptyExternalAck(message, pending) && sameExternalInput(finalExternalCall(canonicalMessages(state.messages).slice(0, -1), externalNames), pending)) externalAck = pending;
							else lateWork = true; // No unproven external-input resume.
						}
						if (annotatedNames.includes(toolCall.name)) {
							if (proof && resultDigest && result.terminate === true && sameExternalInput(message, proof.occurrence) && sameExternalInput(finalExternalCall(canonicalMessages(state.messages).slice(0, -1), annotatedNames), proof.occurrence) && hash(message) === resultDigest) annotatedAck = { proof, resultDigest };
							else lateWork = true; // Never omit a lookalike or unproven ACK.
						}
						if ((opts.confirmPracticeTargetAck || opts.confirmSelectedPracticeAck) && assistant && !isError) practiceAck = { assistant, call: toolCall, message, delivered: false };
						return true;
					}
					if (proof) throw new Error(UNSYNCHRONIZED_END); // A real pose must stop, not continue the native prompt.
					if (!signal.aborted && !uncertain) {
						if (assistant && (!foregroundWritten || steerReady())) await queueNextMessages(assistant, [message]);
						// Validate the prospective post-tool context and run worker
						// preparation before AGY can consume the host result. New
						// context messages still require an explicit steer prompt;
						// this is not an exact native model-request boundary.
						const nextContext = context();
						if (steerReady()) nextContext.messages.push(...steering);
						const prepared = await base.prepareRequest?.({ context: nextContext, model, thinkingLevel: level }, signal);
						assertCurrent();
						if (prepared?.context || prepared?.model || prepared?.thinkingLevel) throw new Error("Antigravity cannot replace a live native session context");
						await acquire();
					}
					if (opts.confirmSelectedPracticeAck && assistant && !isError) ordinaryPracticeAck = { assistant, call: toolCall, message };
					return false;
				}),
				onInactiveToolActivity: opts.onColdQuestion ? () => { additionalLateActivity = true; } : undefined,
				onTransportFailure: error => {
					uncertain = true;
					updateError = error;
					inTool = false;
					bufferedUpdates.length = 0;
					connection.abort();
					if (!revoked) live?.client.close();
				},
				onToolResponse: sent => {
					inTool = false;
					const ack = ordinaryPracticeAck;
					ordinaryPracticeAck = undefined;
					if (!sent || uncertain || signal.aborted || !hasAuthority()) { bufferedUpdates.length = 0; return; }
					if (ack) opts.confirmSelectedPracticeAck?.(ack.assistant, ack.call, ack.message, false);
					for (const accept of bufferedUpdates.splice(0)) accept();
					scheduleSteer();
				},
				onStop: () => {
					inTool = false;
					// MCP calls this only after the terminating response finishes.
					stopResponseDelivered = true;
					if (practiceAck) practiceAck.delivered = true;
					cancel();
				},
			});
			const firstPrompt = withOptionalCargo([...firstCargo], firstPlan.source, firstPlan.blocks, firstPlan.render);
			// Only learner input parked for this turn can promote this write.
			// Archived/saved learner text is neither a steer nor proof of a join.
			const keyOf = (message: AgentMessage) => (message as LhMessage).id || message;
			const queuedLearner = opts.authority && steerAuthority && (() => {
				const prior = new Set([...initialMessages, ...input].map(keyOf));
				const learners = new Set(queued.filter(isLearnerSteer).map(keyOf));
				return firstPlan.source.some(message => isLearnerSteer(message) && learners.has(keyOf(message)) && !prior.has(keyOf(message)));
			})();
			sendPrompt(firstPrompt, queuedLearner ? undefined : opts.authority);
			scheduleSteer();
			let result: AcpPromptResult;
			for (;;) {
				const request = latest!;
				try { result = await request; }
				catch (error) {
					// An older guarded request cannot end a learner join while
					// its receipt is pending or after that join has succeeded.
					if (request !== latest && (pendingJoin || failedLearnerWrite || (opts.authority && foregroundWritten))) continue;
					if (!appStopped) throw error;
					// A host stop tool may already have durably committed its effect.
					// That is not proof AGY confirmed the terminal prompt response.
					if (chatId) { uncertain = true; throw new Error(APP_STOP_UNCONFIRMED); }
					// One-shot workers keep their already accepted result contract.
					result = {}; lateWork = true;
				}
				await steeringTask;
				if (request !== latest) continue;
				await updateTail;
				if (updateError) throw updateError;
				// The host may request a continuation after a prose-only
				// answer (via finishTurn returning "continue" or queueing
				// steering). Decide while ACP can still accept a prompt on
				// this session.
				const canRecover = !failedLearnerWrite && opts.requireVisibleReply && Boolean(base.finishTurn) && !inTool && !uncertain && !outstanding.size &&
					Boolean(current?.content.some(block => block.type === "text" && block.text.trim()));
				if (!failedLearnerWrite && !appStopped && !signal.aborted && (canRecover || steerReady() || followUps.length) && acpStopReason(result?.stopReason) === "stop") {
					const assistant = current ? await flushAssistant("stop", undefined, result?.usage) : undefined;
					const decision = assistant ? await finishTurn(assistant) : undefined;
					if (decision?.action === "end") { appStopped = true; break; }
					if (assistant && decision?.action === "continue") await queueNextMessages(assistant, []);
					if (!steerReady()) steering.push(...drain(followUps, base.followUpMode));
					scheduleSteer();
					await steeringTask;
					if (updateError) throw updateError;
					if (request !== latest) continue;
				}
				break;
			}
			terminal = true;
			if (chatId && appStopped && result?.stopReason !== "cancelled" && result?.stopReason !== "end_turn") {
				uncertain = true;
				throw new Error(APP_STOP_UNCONFIRMED);
			}
			if (inTool && !signal.aborted) {
				uncertain = true;
				bufferedUpdates.length = 0;
				throw new Error("Antigravity ended the prompt before its MCP tool response settled");
			}
			await live.mcp?.endTurn();
			await updateTail;
			// AGY ends the replaced prompt before the current steer completes.
			// A runtime that violates that contract cannot be safely resumed.
			if (outstanding.size) { lateWork = true; live.client.close(); await Promise.allSettled(outstanding); }
			let reason = signal.aborted ? "aborted" : appStopped ? "stop" : acpStopReason(result?.stopReason);
			// Native prompt success is independent of transport liveness. EOF
			// after the response cannot silently skip the required close ACK.
			const successfulNativeEnd = !signal.aborted && (acpStopReason(result?.stopReason) === "stop" || (appStopped && result?.stopReason === "cancelled"));
			clearTimeout(cancelTimer);
			release();
			let closeAcknowledged = false;
			if (successfulNativeEnd && live.canCloseSession) {
				try { await live.client.closeSession(live.sessionId); closeAcknowledged = true; }
				catch { uncertain = true; throw new Error("Antigravity did not acknowledge native session close"); }
			}
			// Retire before reporting successful settlement, even for one-shot
			// runs. Do not publish history from an unresolved writer.
			retired = await live.cleanup();
			if (!retired) { uncertain = true; throw new Error(RETIREMENT_FAILED); }
			const coldPoseAllowed = () => !!opts.onColdQuestion && !!opts.invalidateResume && !!handoff &&
				lateToolCalls === 1 && !additionalLateActivity && appStopped && stopResponseDelivered && !!pendingQuestion && !!questionAck && state.messages.at(-1) === questionAck &&
				!current && !promptReplaced && promptAdmitted && !pendingJoin && !failedLearnerWrite && !unapprovedToolRequest &&
				!steering.length && !followUps.length;
			const requireSettledEnd = () => {
				assertCurrent();
				if (!chatId) return;
				if (signal.aborted) { uncertain = true; throw new Error("Request was aborted"); }
				if (!successfulNativeEnd || !closeAcknowledged || uncertain || lateWork || (lateToolCalls !== 0 && !coldPoseAllowed()) || updateError || live?.invalidated || liveChatSessions.get(chatId) !== live || (appStopped && result?.stopReason !== "cancelled" && result?.stopReason !== "end_turn")) {
					uncertain = true;
					throw new Error(UNSYNCHRONIZED_END);
				}
			};
			assertCurrent();
			if (signal.aborted) reason = "aborted";
			// Retirement alone does not prove a synchronized transcript. The
			// narrow cold outcome can settle a local pose but never mint a reference.
			if (reason === "stop") requireSettledEnd();
			const silentReply = reason === "stop" && opts.requireVisibleReply && !toolStarts && ![...state.messages.slice(initialCount), current].some(message => message?.role === "assistant" && message.content.some(block => block.type === "text" && !!block.text.trim()));
			if (silentReply) reason = "error";
			if (silentReply || current || !state.messages.slice(initialCount).some(message => message.role === "assistant") || (!appStopped && (reason === "error" || reason === "aborted" || reason === "length")) || (chatId && reason === "aborted")) {
				// Still a failed turn for retry and resume: a host notice must not
				// become fabricated assistant text in the native transcript.
				const note = silentReply ? (unapprovedToolRequest ? ANTIGRAVITY_TOOL_REQUEST_UNANSWERED : "Antigravity ended the turn without a reply or question")
					: reason === "error" ? "Antigravity did not complete the request" : reason === "aborted" ? "Request was aborted" : undefined;
				await finishTurn(await flushAssistant(reason, note, result?.usage));
			} else {
				const assistant = state.messages.slice(initialCount).findLast((message): message is ReturnType<typeof createAssistantSnapshot> => message.role === "assistant");
				if (assistant) {
					const usage = promptUsages.at(-1);
					if (usage) assistant.usage = acpUsage(usage);
					if (contextWindow !== undefined) assistant.cliContextWindow = contextWindow;
					if (contextUsed !== undefined) assistant.cliContextUsed = contextUsed;
				}
			}
			if (chatId && reason === "stop") {
				// Awaited terminal observers may revoke ownership or abort. Recheck
				// immediately before constructing the candidate, with no await to
				// final publication. Host canonical equality/publication is separate.
				requireSettledEnd();
				try {
					const expected = structuredClone(canonicalMessages(state.messages).filter(message => !(pendingQuestion && message.role === "toolResult" && message.toolCallId === pendingQuestion.toolCallId && message.toolName === pendingQuestion.tool)));
					if (lateToolCalls) {
						// Bind only the last, successfully executed local question. The
						// late update is deliberately not consulted for its identity.
						if (!pendingQuestion || !sameExternalInput(finalExternalCall(expected, QUESTION_TOOLS), questionAck)) throw new Error(UNSYNCHRONIZED_END);
						coldQuestion = { ...pendingQuestion, matchesSaved: messages => equalProjection(expected, messages) };
					} else {
						// Refuse a projection which cannot itself be encoded as a valid
						// reference. The host still proves its own canonical equality.
						if (annotatedAck && hash(expected.at(-1)) !== annotatedAck.resultDigest) throw new Error(UNSYNCHRONIZED_END);
						const reference = { sessionId: live.sessionId, messageCount: expected.length, fingerprint: projectionFingerprint(resumeOwner ?? chatId, live.sessionId, config, expected) };
						if (!validAntigravityResume(reference, expected.length)) throw new Error(UNSYNCHRONIZED_END);
						candidate = { ...config, resumeOwner, sessionId: live.sessionId, ephemeral: !opts.invalidateResume, externalAck, annotatedAck, expected };
					}
				} catch { uncertain = true; throw new Error(UNSYNCHRONIZED_END); }
			}
		} catch (error) {
			terminal = true;
			connection.abort();
			await live?.mcp?.endTurn();
			await updateTail;
			retired ??= await live?.cleanup();
			if (retired === false || (chatId && appStopped)) uncertain = true;
			const failure = retired === false ? new Error(RETIREMENT_FAILED) : updateError ?? error;
			if (!dispatched && !signal.aborted && failure instanceof LessonReplayRefusal && hasAuthority()) opts.historyHandoff?.onReplayRefused?.(failure);
			if (failedLearnerWrite) {
				// A lost transport can't settle a guarded prompt. Keep only a
				// previously admitted foreground prefix, never its partial output.
				state.messages = [...(foregroundPrefix ?? initialMessages)];
			} else if (hasAuthority() && (!appStopped || signal.aborted || uncertain)) {
				try { await finishTurn(await flushAssistant(signal.aborted ? "aborted" : "error", failure instanceof Error ? failure.message : String(failure))); }
				catch (settlementError) { if (!revoked) throw settlementError; }
			}
		} finally {
			release();
			clearTimeout(cancelTimer);
			signal.removeEventListener("abort", onAbort);
			detachClose?.();
			live?.client.setPermissionHandler(() => undefined);
			// A successful path already has bounded retirement proof. Do not
			// yield between its last authority check and candidate publication.
			retired ??= await live?.cleanup();
			unsubscribe?.();
			if (chatId && live && liveChatSessions.get(chatId) === live) {
				liveChatSessions.delete(chatId);
				if (retired && coldQuestion && !signal.aborted && hasAuthority()) opts.onColdQuestion?.(coldQuestion);
				if (retired && candidate && hasAuthority()) {
					candidates.set(chatId, candidate);
					// Prove native delivery without changing the resume projection.
					// Common host settlement decides whether to stamp this exact ACK.
					if (!signal.aborted && practiceAck?.delivered && state.messages.at(-1) === practiceAck.message) {
						opts.confirmPracticeTargetAck?.(practiceAck.assistant, practiceAck.call, practiceAck.message);
						opts.confirmSelectedPracticeAck?.(practiceAck.assistant, practiceAck.call, practiceAck.message, true);
					}
				}
			}
			hasAuthority();
			if (claimedWorkspace && !workspaceMayHaveWriter) claimedWorkspaces.delete(claimedWorkspace);
			if (actionDiagnostics) agyDiagnostic("acp.turn", { ...actionDiagnostics.summary(), toolStarts, candidate: !!candidate && !revoked, retired: retired ?? false });
		}
		try {
			if (failedLearnerWrite) throw failedLearnerWrite;
			await emit({ type: "agent_end", messages: revoked ? [] : state.messages.slice(initialCount) });
		} finally { hasAuthority(); armAuthority(undefined); }
	};

	function start(input: AgentMessage[] = []): Promise<void> {
		if (active) return Promise.reject(new Error("Agent is already running"));
		const controller = new AbortController();
		const currentRun = { controller, done: Promise.resolve(), steer: () => {} };
		active = currentRun;
		errorMessage = undefined;
		currentRun.done = Promise.resolve().then(() => run(input, controller, callback => { currentRun.steer = callback; })).finally(() => {
			active = undefined;
			streamingMessage = undefined;
			pendingToolCalls.clear();
		});
		return currentRun.done;
	}

	return new Proxy(base, {
		get(target, prop, receiver) {
			switch (prop) {
				case "state": return state as AgentState;
				case "signal": return active?.controller.signal;
				case "subscribe": return (listener: Listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
				case "abort": return () => active?.controller.abort();
				case "waitForIdle": return () => active?.done ?? Promise.resolve();
				case "steer": return (message: AgentMessage) => { steering.push(message); active?.steer(); };
				case "followUp": return (message: AgentMessage) => { followUps.push(message); };
				case "clearSteeringQueue": return () => { steering.length = 0; };
				case "clearFollowUpQueue": return () => { followUps.length = 0; };
				case "clearAllQueues": return () => { steering.length = followUps.length = 0; };
				case "hasQueuedMessages": return () => !!(steering.length || followUps.length);
				case "peekQueuedMessages": return () => steering.length ? steering.slice(0, base.steeringMode === "all" ? undefined : 1) : followUps.slice(0, base.followUpMode === "all" ? undefined : 1);
				case "reset": return () => { if (active) throw new Error("Agent is already running"); steering.length = followUps.length = 0; base.reset(); if (chatId) void closeLiveAcpSession(chatId); };
				case "prompt": return (input: string | AgentMessage | AgentMessage[], images: ImageContent[] = []) => start(typeof input === "string" ? [{ role: "user", content: [{ type: "text", text: input }, ...images], timestamp: Date.now() }] : Array.isArray(input) ? input : [input]);
				case "continue": return () => start();
				default: return Reflect.get(target, prop, receiver);
			}
		},
	});
}
