/**
 * The chat-turn services — one named seam per turn
 * responsibility, extracted from the chat-handler so it composes instead of
 * implementing. Each takes its dependencies explicitly (storage ports, the
 * job runner) — no module here imports an adapter.
 *
 *   persistTurn        — the canonical state write (Wave B: native history;
 *                        id stamping, placeholder filtering, plan-block
 *                        emission, abort-partial persistence)
 *   triggerExtraction  — the graph write channel: fires the extraction
 *                        pipeline (the sole graph writer) once a chat
 *                        crosses the token-budget threshold, or flushes
 *                        the remainder once the lesson is finished.
 *
 * Logs are the minimal-observability baseline: one line per failure, tagged
 * [chat <id>] — structured logging lands behind these seams later.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { LhMessage } from "../core/native-messages.ts";
import { newMessageId } from "../core/native-messages.ts";
import { QUESTION_TOOLS } from "../core/pending.ts";
import { planBlocksFor } from "../core/plan-blocks.ts";
import { coverageOf } from "../core/coverage.ts";
import { derivePlanStatusesLh } from "../core/contracts/plan.ts";
import { readPluginQuestionMessageAnnotation } from "../core/plugin-questions.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { ChatStore, ChatWriteOptions, CoverageLedger } from "../core/ports.ts";
import type { ExtractionPipeline } from "../agent/subagents/extraction.ts";
import { ModelsNotConfiguredError, ProviderKeyMissingError } from "../core/settings.ts";

/** Distinguish a failed canonical save from later bookkeeping failures. */
export class TurnPersistenceError extends Error {
	constructor(cause: unknown) {
		super("The reply could not be saved.", { cause });
		this.name = "TurnPersistenceError";
	}
}

/** Only a candidate-bearing practice append needs this pre-save boundary.
 * Evaluate authored result serialization before the final source fence, so
 * the existing single write receives plain data. Preserve save-error policy. */
export function normalizePracticeAppend(messages: readonly AgentMessage[]): AgentMessage[] {
	try { return JSON.parse(JSON.stringify(messages)) as AgentMessage[]; }
	catch (error) { throw new TurnPersistenceError(error); }
}

/**
 * The canonical state write (Wave B, owner-approved 2026-09-26): append the
 * turn's own messages — the agent loop's native history, provider/model/
 * usage/thinkingSignature stamped by pi itself. Persists even when aborted
 * — the partial transcript (including a pending question's unanswered
 * call) is what makes resume work.
 *
 * - Id stamping: pi messages carry no id; the record's identity needs one
 *   per message (client keys, append-only adoption, the continuation
 *   seam). Minted here, at the single canonical write.
 * - Placeholder filtering: a cleanly-posed question's synthetic
 *   "question posed" result is an in-memory loop device (Wave A's
 *   terminate) — NEVER persisted (fork 1: the record ends at the
 *   unanswered call; the learner's answer arrives as the real tool
 *   result). Errored question calls DO persist — the model's retry
 *   context.
 * - Plan blocks: one frozen snapshot per successful plan_init call,
 *   idempotent (persist replays are safe).
 *
 * Returns the stamped new messages (usage provenance reads them). Throws
 * TurnPersistenceError on failure so the runner can report it before DONE.
 */
export function persistTurn(
	chatStore: ChatStore,
	chatId: string,
	baseCount: number,
	turnMessages: readonly AgentMessage[],
	isAborted: boolean,
	options?: ChatWriteOptions,
): LhMessage[] {
	try {
		const record = chatStore.getChat(chatId);
		if (!record) throw new Error(`Chat not found: ${chatId}`);
		const stamped: LhMessage[] = [];
		for (const m of turnMessages.slice(baseCount)) {
			const message = m as LhMessage;
			// The placeholder question result: loop device, never a record fact.
			if (
				(message as { role?: string }).role === "toolResult" &&
				(QUESTION_TOOLS as readonly string[]).includes((message as ToolResultMessage).toolName) &&
				!(message as ToolResultMessage).isError
			) {
				continue;
			}
			stamped.push(message.id ? message : ({ ...message, id: newMessageId() } as LhMessage));
		}
		const tree = record.tree;
		const blocks = planBlocksFor(record.messages, stamped, tree, [
			...record.messages,
			...stamped,
		]);
		chatStore.saveMessages(chatId, [...record.messages, ...stamped, ...blocks], options);
		return stamped;
	} catch (err) {
		console.error(`[chat ${chatId}] persist failed:`, err, { isAborted });
		throw new TurnPersistenceError(err);
	}
}

/**
 * The graph write channel (vision §1 construction): the extraction pipeline
 * (extractor → auditor → merger — the sole graph writer) runs ASYNC once a
 * chat's UNCOVERED transcript tokens reach the chunk budget
 * (vision-extraction-coverage.md, 2026-09-15). Coverage reads through the
 * projection (the record is native history; the extraction view stays
 * client-shaped until Wave D). Fire-and-forget — never blocks the turn;
 * failures are logged by the pipeline and leave coverage untouched, so the
 * next trigger (or the manual extract button) re-runs what's left.
 *
 * Deliberately isolated in this one seam — the pipeline is
 * trigger-agnostic. Skipped under tests: scripted chats are fixtures, not
 * knowledge (the pipeline itself is tested directly with mock models).
 *
 * LESSON END: a finished lesson (lessonFinished below) flushes whatever is
 * still uncovered, even under the chunk budget. Without it, the closing
 * exchange of a lesson sits below the budget and is never extracted
 * unless the learner presses Extract by hand.
 *
 * `coverage` is the ledger of the chat's RECORD KIND (session/record kinds,
 * stage A — the caller resolves it via server/record-kinds.ts
 * coverageLedgerFor; the trigger itself never knows which record).
 */
export function triggerExtraction(
	deps: { chatStore: ChatStore; coverage: CoverageLedger },
	extraction: ExtractionPipeline,
	chatId: string,
	chunkTokens: number,
	canUseRecord?: (record: ChatRecord) => boolean,
	sessionSignal?: AbortSignal,
): void {
	if (process.env.NODE_ENV === "test") return;
	try {
		const record = deps.chatStore.getChat(chatId);
		if (!record || canUseRecord?.(record) === false) return;
		const covered = coverageOf(record.messages, deps.coverage.read(), chatId);
		if (covered.uncoveredTokens <= 0) return;
		if (covered.uncoveredTokens < chunkTokens && !lessonFinished(record)) return;
		void extraction.runExtraction(chatId, canUseRecord, sessionSignal).catch((err) => {
			// BYOK (owner, 2026-09-22) + key presence (provider-key interlude,
			// 2026-09-25): an unconfigured OR keyless write channel SKIPS (the
			// coverage ledger keeps the messages uncovered — the next trigger
			// retries once slots/keys are set); only real failures log.
			if (err instanceof ModelsNotConfiguredError) {
				console.info(`[chat ${chatId}] extraction skipped — ${err.envelope.error} (missing: ${err.envelope.missing.join(", ")})`);
				return;
			}
			if (err instanceof ProviderKeyMissingError) {
				console.info(`[chat ${chatId}] extraction skipped — ${err.envelope.error} (provider: ${err.envelope.provider})`);
				return;
			}
			console.error(`[chat ${chatId}] extraction pipeline failed:`, err);
		});
	} catch (err) {
		console.error(`[chat ${chatId}] extraction trigger failed:`, err);
	}
}

/**
 * The lesson-end signal for the extraction trigger, derived from the record
 * (the plan never stores progress, contracts/plan.ts): the chat has a plan,
 * every node of it has been reached by a tagged quiz call (current or
 * visited, derivePlanStatusesLh), and the record's last assistant message
 * poses no question. A teacher that has covered the whole map and replies
 * without a quiz is wrapping the lesson up.
 */
export function lessonFinished(record: Pick<ChatRecord, "messages" | "tree">): boolean {
	const tree = record.tree;
	if (!tree || tree.nodes.length === 0) return false;
	const statuses = derivePlanStatusesLh(tree, record.messages);
	if (!tree.nodes.every((n) => statuses.current === n.id || statuses.visited.has(n.id))) return false;
	const last = [...record.messages].reverse().find((m) => (m as { role?: string }).role === "assistant");
	if (!last) return false;
	const content = (last as { content?: unknown }).content;
	if (!Array.isArray(content)) return true;
	return !(content as Array<{ type?: string; name?: string }>).some((block, contentIndex) =>
		block.type === "toolCall" &&
		((QUESTION_TOOLS as readonly string[]).includes(block.name ?? "") ||
			readPluginQuestionMessageAnnotation(last, contentIndex).status === "posed"),
	);
}
