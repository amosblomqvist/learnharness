import { emit } from "../core/events.ts";
import { concludeSession } from "../core/session-conclusion.ts";
import { compactionInFlight } from "./compaction.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

export { registerSessionConclusionPreCheck, type SessionConclusionPreCheck } from "../core/session-conclusion.ts";

export async function sessionConclusionMutation(req: Request, chatId: string): Promise<Response> {
	const body: unknown = req.method === "POST" ? await req.json().catch(() => null) : {};
	if (
		req.method === "POST" &&
		(!body ||
			typeof body !== "object" ||
			Array.isArray(body) ||
			("summary" in body && typeof body.summary !== "string") ||
			Object.keys(body).some((key) => key !== "summary"))
	) {
		return Response.json({ error: "Expected { summary?: string }" }, { status: 400 });
	}
	if (!stores.chatStore.getChat(chatId)) return Response.json({ error: "Not found" }, { status: 404 });
	// No awaited work between the liveness check and the synchronous mutation.
	if (isTurnRunning(chatId) || compactionInFlight(chatId)) {
		return Response.json({ error: "A turn or compaction is running. Try again when it finishes." }, { status: 409 });
	}
	if (req.method === "DELETE") {
		stores.chatStore.saveConclusion(chatId, undefined);
		emit("record-changed", { chatId });
		emit("chats-changed", {});
		return Response.json({ ok: true });
	}
	const result = concludeSession(stores.chatStore, chatId, "learner", body as { summary?: string });
	return Response.json(result, { status: result.ok ? 200 : result.status });
}
