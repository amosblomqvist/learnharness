/**
 * POST /api/graph/coverage/extract — the manual extraction affordance
 * (vision-extraction-coverage.md): run the pipeline over ONE session's
 * uncovered content, whatever its size — the user's answer to an aborted
 * run, a pipeline error, or a session that went dormant under the chunk
 * budget. The pipeline itself batches under the graph.extractionChunkTokens setting (extraction-UX redesign,
 * 2026-09-24) and
 * checkpoints coverage per merged batch, so this is the same run the
 * trigger fires, just user-initiated. 409 while a run is already in
 * flight (the dock is the source of truth for that); failures are logged
 * by the pipeline and leave coverage untouched — the button stays honest.
 * The session's own project decides whose graph the run writes.
 */
import { extractionFor, extractionStatuses, getChat } from "@/src/server";
import { projectIdOf } from "@/src/core";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const chatId = (body as { chatId?: unknown }).chatId;
	if (typeof chatId !== "string" || chatId === "") {
		return Response.json({ error: 'Body must be {chatId: string}' }, { status: 400 });
	}
	if (extractionStatuses().some((run) => run.kind === "chat" && run.chatId === chatId)) {
		return Response.json({ error: "An extraction run is already in flight for this session" }, { status: 409 });
	}
	// Fire-and-forget, like the trigger: the dock + the coverage panel's
	// running flags track progress; the promise never blocks the response.
	// An unknown chat runs nowhere (the pipeline refuses it before any batch).
	void extractionFor(projectIdOf(getChat(chatId))).runExtraction(chatId).catch((err: unknown) => {
		console.error(`[chat ${chatId}] manual extraction failed:`, err);
	});
	// The run registers before its first await, so the registry already
	// tells whether it started. `registered: false` = it never did: refused
	// before any batch (stage gate, missing key), nothing uncovered, or the
	// chat is gone. The surfaces say "Extraction couldn't start" (owner,
	// 2026-12-02; components/extraction-coverage.tsx).
	const registered = extractionStatuses().some((run) => run.kind === "chat" && run.chatId === chatId);
	return Response.json({ started: true, registered }, { status: 202 });
}
