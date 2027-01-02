import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { closeLiveAcpSession, commitLiveAcpSession, verifyAcpResumePrefix, type AcpColdQuestion } from "../agent/antigravity/acp-agent.ts";
import { sameAntigravityResume, type StoredChatRecord } from "../core/antigravity-resume.ts";
import { ANTIGRAVITY_PROVIDER, ANTIGRAVITY_POSE_UNSYNCHRONIZED, antigravityPoseErrorId } from "../core/contracts/antigravity.ts";
import { hasPendingAcpLearnerWriteFailure } from "../core/input-events.ts";
import { nativePoseBlocked, nativePoseSources, pendingPluginQuestionOf, questionCallsOf, type LhMessage } from "../core/native-messages.ts";
import type { ChatStore } from "../core/ports.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { nativeTurnFailure, rememberTurnFailure, type NativeSettlementFailure } from "./turn-runs.ts";

const CONTINUATION_UNSYNCHRONIZED = "Antigravity finished, but its native continuation is not synchronized. It cannot be safely resumed.";

function liveNativeFailures(record: StoredChatRecord): readonly NativeSettlementFailure[] {
	const failures = nativeTurnFailure(record.id);
	if (!failures?.length) return [];
	const pending = nativePoseSources(record.messages);
	const latest = record.messages.findLast(message => message.role === "assistant");
	return failures.filter(failure => failure.pose ? pending.some(pose => pose.id === failure.messageId) : latest?.id === failure.messageId);
}

/** A known current settlement error loses its answer authority even if the
 * terminal write failed. The reference itself is not answer authority. */
export function nativePoseError(record: StoredChatRecord): string | undefined {
	return liveNativeFailures(record).find(failure => failure.pose)?.errorMessage;
}

/** A deterministic ordinary terminal error per exact saved assistant. Never
 * manufacture a tool result, remove the historical call, or reveal its key. */
function blockedPoseMessages(record: StoredChatRecord, failures: readonly NativeSettlementFailure[]): LhMessage[] {
	const terminal = failures.flatMap(failure => {
		const pose = record.messages.find(message => message.id === failure.messageId);
		if (pose?.role !== "assistant" || pose.provider !== ANTIGRAVITY_PROVIDER || record.messages.some(message => message.id === antigravityPoseErrorId(pose.id))) return [];
		return [{
			id: antigravityPoseErrorId(pose.id), role: "assistant" as const, content: [], api: pose.api, provider: pose.provider, model: pose.model,
			timestamp: record.messages.at(-1)?.timestamp ?? pose.timestamp, stopReason: "error" as const, errorMessage: failure.errorMessage,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		}];
	});
	return terminal.length ? [...record.messages, ...terminal] : record.messages;
}

/** Pure read. A missing, cold or incompatible native hint is not a failed
 * response. Only known live settlement failures supplement durable history. */
export function projectNativePoseMessages(record: StoredChatRecord, busy = isTurnRunning(record.id)): LhMessage[] {
	return busy ? record.messages : blockedPoseMessages(record, liveNativeFailures(record));
}

/** The full-record GET and page seed share this client projection. POST still
 * recognizes the canonical question for a local dismissal. Omit only its
 * synthetic blocker, never a saved one or one blocking sibling calls. */
export function projectChatClientMessages(record: StoredChatRecord, busy = isTurnRunning(record.id)): { messages: LhMessage[]; dismissOnly: boolean } {
	const projected = projectNativePoseMessages(record, busy);
	const target = hasPendingAcpLearnerWriteFailure(record.messages) ? pendingPluginQuestionOf(record.messages) : undefined;
	const owner = target && record.messages.find(message => message.id === target.occurrence.messageId);
	const messages = owner?.role === "assistant" && owner.content.filter(block => block.type === "toolCall").length === 1
		? projected.filter((message, index) => index < record.messages.length || !nativePoseBlocked(owner, [message]))
		: projected;
	return { messages, dismissOnly: messages.length < projected.length };
}

export class NativePoseSettlementError extends Error {
	constructor(message: string, readonly nativeFailures: readonly NativeSettlementFailure[]) { super(message); }
}

function recordNativeFailures(store: ChatStore, record: StoredChatRecord, failures: NativeSettlementFailure[]): readonly NativeSettlementFailure[] {
	const messages = blockedPoseMessages(record, failures);
	if (messages === record.messages) return [];
	try { store.saveMessages(record.id, messages, { nativeSettlement: true }); return []; }
	catch (error) {
		console.error(`[chat ${record.id}] could not record native continuation failure`, error);
		return failures;
	}
}

/** Settlement may only mark poses authored by this attempt, never an old
 * pending call encountered while continuing from canonical history. */
export function markUnsynchronizedNativePose(store: ChatStore, id: string, turnMessages: readonly LhMessage[]): { marked: boolean; nativeFailures: readonly NativeSettlementFailure[] } {
	const saved = store.getChat(id);
	if (!saved || !turnMessages.length) return { marked: false, nativeFailures: [] };
	const currentIds = new Set(turnMessages.map(message => message.id));
	const failures = nativePoseSources(saved.messages).filter(pose => currentIds.has(pose.id)).map(pose => ({ messageId: pose.id, errorMessage: ANTIGRAVITY_POSE_UNSYNCHRONIZED, pose: true }));
	return { marked: failures.length > 0, nativeFailures: recordNativeFailures(store, saved, failures) };
}

export function settleNativeResume(store: ChatStore, id: string, selection: { modelId: string; thinkingLevel: ThinkingLevel }, aborted: boolean, turnMessages: readonly LhMessage[], { discardReference, coldQuestion }: { discardReference?: boolean; coldQuestion?: AcpColdQuestion } = {}): void {
	const saved = store.getChat(id);
	const latest = turnMessages.findLast(message => message.role === "assistant");
	const successful = !aborted && latest?.role === "assistant" && latest.stopReason !== "error" && latest.stopReason !== "aborted";
	try {
		if (aborted || !saved) void closeLiveAcpSession(id);
		else if (coldQuestion) {
			// Validate what survived the normal durable write. A missing ref
			// alone is not proof of a locally posed question, and this result
			// must never publish a warm reference even if validation fails.
			const calls = questionCallsOf(saved.messages);
			const call = calls[0];
			if (successful && !discardReference && !saved.antigravityResume && calls.length === 1 && call?.status === "answerable" &&
				call.messageId === latest.id && call.toolCallId === coldQuestion.toolCallId && call.tool === coldQuestion.tool && coldQuestion.matchesSaved(saved.messages)) return;
		} else {
			const reference = commitLiveAcpSession(id, saved.messages);
			if (reference) {
				if (discardReference && verifyAcpResumePrefix({ owner: id, reference, messages: saved.messages, ...selection })) {
					// Validate the built-in pose's transport without exporting a
					// reference that lacks the selected practice witnesses.
					void closeLiveAcpSession(id);
					return;
				}
				if (discardReference) throw new Error(CONTINUATION_UNSYNCHRONIZED);
				store.saveAntigravityResume(id, reference);
				const persisted = store.getChat(id);
				if (persisted && sameAntigravityResume(persisted.antigravityResume, reference) && verifyAcpResumePrefix({ owner: id, reference, messages: persisted.messages, ...selection })) return;
			}
		}
	} catch (error) {
		void closeLiveAcpSession(id);
		console.error(`[chat ${id}] could not publish Antigravity resume reference`, error);
	}
	const { marked, nativeFailures } = markUnsynchronizedNativePose(store, id, turnMessages);
	if (marked) {
		void closeLiveAcpSession(id);
		if (successful) throw new NativePoseSettlementError(ANTIGRAVITY_POSE_UNSYNCHRONIZED, nativeFailures);
		if (nativeFailures.length) rememberTurnFailure(id, ANTIGRAVITY_POSE_UNSYNCHRONIZED, nativeFailures);
	} else if (successful && saved) {
		void closeLiveAcpSession(id);
		const failures = recordNativeFailures(store, saved, [{ messageId: latest.id, errorMessage: CONTINUATION_UNSYNCHRONIZED, pose: false }]);
		throw new NativePoseSettlementError(CONTINUATION_UNSYNCHRONIZED, failures);
	}
}
