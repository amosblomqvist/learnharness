import type { ImageContent } from "@earendil-works/pi-ai";
import { closeLiveAcpSession } from "../agent/antigravity/acp-agent.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { branchCut, branchTitle, ChatCutError, rewindCut, toolCallIds, type ChatCut } from "../core/chat-cut.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import { coverageSlots } from "../core/coverage.ts";
import { emit } from "../core/events.ts";
import { ChatInputError } from "../core/input-events.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { resolveConversationSpec } from "../core/settings-resolution.ts";
import { modelsNotConfigured, providerKeyMissing } from "../core/settings.ts";
import { chatDirectory } from "./chat-organization.ts";
import { runningWorkBlocker } from "./chats.ts";
import { compactionInFlight } from "./compaction.ts";
import { discardCutDeliveries } from "./jobs.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { sideChats } from "./side-chat.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { prepareSubmissionImages } from "./submission-images.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { clearTurnFailure } from "./turn-runs.ts";

/** Edit, delete and branch over one saved chat. Every check that can refuse
 * runs before the write, so a refusal leaves the chat exactly as it was. */

export type RewindIntent = "edit" | "delete";

const refuse = (status: number, error: string) => Response.json({ error }, { status });
const COMPACTING = "The session is compacting its context. Try again when it finishes.";

function cutOrRefusal(cut: () => ChatCut): ChatCut | Response {
	try { return cut(); }
	catch (error) {
		if (error instanceof ChatCutError) return refuse(400, error.message);
		throw error;
	}
}

/** Remove a learner message and everything after it. An edit resends right
 * after the cut, so it also proves first that the resend can start. */
export async function rewindChatSession(chatId: string, messageId: string, intent: RewindIntent): Promise<Response> {
	if (intent === "edit") {
		const refusal = await resendRefusal(chatId, messageId);
		if (refusal) return refusal;
	}
	// No await from this read to the write below.
	const record = stores.chatStore.getChat(chatId);
	if (!record) return refuse(404, "Unknown chat");
	const blocker = runningWorkBlocker(chatId);
	if (blocker) return refuse(blocker.status, blocker.error);
	if (compactionInFlight(chatId)) return refuse(409, COMPACTING);
	const cut = cutOrRefusal(() => rewindCut(record, messageId));
	if (cut instanceof Response) return cut;

	stores.chatStore.rewindChat(chatId, cut);
	const keptThreads = new Set(cut.sideChats.map((thread) => thread.id));
	for (const thread of record.sideChats ?? []) if (!keptThreads.has(thread.id)) sideChats.stop(chatId, thread.id);
	const keptCalls = toolCallIds(cut.messages);
	discardCutDeliveries(chatId, new Set([...toolCallIds(record.messages)].filter((id) => !keptCalls.has(id))));
	clearTurnFailure(chatId);
	void closeLiveAcpSession(chatId);
	emit("record-changed", { chatId });
	// No turn announces this change of phase, order and pending question.
	emit("chats-changed", {});
	return Response.json({ ok: true });
}

async function resendRefusal(chatId: string, messageId: string): Promise<Response | null> {
	const record = stores.chatStore.getChat(chatId);
	if (!record) return refuse(404, "Unknown chat");
	const spec = resolveConversationSpec(record.settings, effectiveSettings().models.strong);
	if (!spec) return Response.json(modelsNotConfigured(["strong"]), { status: 503 });
	if (!providerKeyPresent(spec.provider)) return Response.json(providerKeyMissing(spec.provider, ["strong"]), { status: 503 });
	if (isSubscriptionProvider(spec.provider) || spec.provider === ANTIGRAVITY_PROVIDER) await refreshConnectionCatalog(spec.provider);
	let engine: PiEngine;
	try { engine = piEngineForSpec(spec); }
	catch { return refuse(503, "The selected model is unavailable. Choose another model and try again."); }
	try {
		await prepareSubmissionImages(imagesOf(record.messages.find((message) => message.id === messageId)), engine);
		return null;
	} catch (error) {
		if (error instanceof ChatInputError) return refuse(400, error.message);
		throw error;
	}
}

function imagesOf(message: LhMessage | undefined): ImageContent[] {
	if (message?.role !== "user" || typeof message.content === "string") return [];
	return message.content.filter((block): block is ImageContent => block.type === "image");
}

/** Copy the session up to one teacher step into a new session beside it. */
export function branchChatSession(chatId: string, messageId: string): Response {
	const record = stores.chatStore.getChat(chatId);
	if (!record) return refuse(404, "Unknown chat");
	if (isTurnRunning(chatId)) return refuse(409, "A turn is running in this session. Try again when it finishes.");
	if (compactionInFlight(chatId)) return refuse(409, COMPACTING);
	const cut = cutOrRefusal(() => branchCut(record, messageId));
	if (cut instanceof Response) return cut;

	const title = branchTitle(record.title, stores.chatStore.listChats().map((chat) => chat.title));
	const branch = stores.chatStore.branchChat(chatId, title, cut);
	// The copy is already usable. Losing its folder or its coverage must not
	// report a failure that invites a second copy.
	try {
		carryCoverage(chatId, branch.id, cut.messages);
		chatDirectory.placeChatBeside(branch.id, chatId);
	} catch (error) {
		console.error(`[chat ${branch.id}] branch bookkeeping failed:`, error);
	}
	return Response.json({ id: branch.id, title: branch.title });
}

/** The copied prose is already in the graph. Without its coverage rows the
 * branch would extract, and bill, the same messages again. */
function carryCoverage(sourceId: string, branchId: string, messages: readonly LhMessage[]): void {
	const kept = new Set(coverageSlots(messages).map((slot) => slot.fp));
	for (const entry of stores.graphStore.readCoverage()) {
		if (entry.chatId === sourceId && kept.has(entry.fp)) stores.graphStore.appendCoverage({ ...entry, chatId: branchId });
	}
}
