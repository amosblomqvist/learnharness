import type { ChatRecord, SessionConclusion } from "./contracts/chat.ts";
import { planKey } from "./contracts/plan.ts";
import { emit } from "./events.ts";
import { hasUnresolvedQuestion } from "./native-messages.ts";
import type { ChatStore } from "./ports.ts";

export type SessionConclusionPreCheck = (record: ChatRecord) => { uncovered: string[] } | null;

// Next's route bundles share the registration within the server process.
const hooks = globalThis as typeof globalThis & { __lhConclusionPreCheck?: SessionConclusionPreCheck };

/** Register an optional server-side coverage guard. Returns a disposer. */
export function registerSessionConclusionPreCheck(check: SessionConclusionPreCheck): () => void {
	const previous = hooks.__lhConclusionPreCheck;
	hooks.__lhConclusionPreCheck = check;
	return () => {
		if (hooks.__lhConclusionPreCheck === check) hooks.__lhConclusionPreCheck = previous;
	};
}

export function concludeSession(
	chatStore: ChatStore,
	chatId: string,
	by: SessionConclusion["by"],
	input: { summary?: string; skippedNodeIds?: string[] },
) {
	const record = chatStore.getChat(chatId);
	if (!record) return { ok: false as const, error: "Chat not found", status: 404 };
	if (record.kind && record.kind !== "teach") {
		return { ok: false as const, error: "Only teaching sessions use session conclusion", status: 400 };
	}
	if (record.conclusion) {
		return { ok: false as const, error: "The session is already concluded. Reopen it before concluding again.", status: 409 };
	}
	if (by === "teacher" && hasUnresolvedQuestion(record.messages)) {
		return { ok: false as const, error: "A question is still open or unresolved. Resolve it before calling conclude_session.", status: 409 };
	}
	const ids = new Set(record.tree?.nodes.map((n) => n.id) ?? []);
	const unknown = input.skippedNodeIds?.filter((id) => !ids.has(id)) ?? [];
	if (unknown.length) {
		return { ok: false as const, error: `Unknown node ids: ${unknown.join(", ")}`, status: 400 };
	}
	const coverage = hooks.__lhConclusionPreCheck?.(record);
	if (coverage?.uncovered.length) {
		return { ok: false as const, error: `Coverage is incomplete: ${coverage.uncovered.join(", ")}`, uncovered: coverage.uncovered, status: 409 };
	}
	const conclusion: SessionConclusion = {
		at: new Date().toISOString(),
		by,
		...(input.summary ? { summary: input.summary } : {}),
		planKey: planKey(record.tree),
		...(input.skippedNodeIds?.length ? { skippedNodeIds: [...new Set(input.skippedNodeIds)] } : {}),
	};
	chatStore.saveConclusion(chatId, conclusion);
	emit("record-changed", { chatId });
	emit("chats-changed", {});
	return { ok: true as const, conclusion };
}
