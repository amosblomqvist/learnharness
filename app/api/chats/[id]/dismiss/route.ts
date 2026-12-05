// Dismissing a pending question only writes its tool result; it starts no
// turn. The user's next message carries the dismissal to the agent. Results
// bind by toolCallId, so parallel questions are dismissed one at a time.
import { emit } from "@/src/core";
import { ChatInputError, dismissAppends, parseDismissInput } from "@/src/core/questions";
import { getChat, isTurnRunning, parkDismissal, stores } from "@/src/server";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	let chat = getChat(id);
	if (!chat) return Response.json({ error: "Unknown chat" }, { status: 404 });

	let input;
	try {
		const body = (await req.json().catch(() => null)) as { input?: unknown } | null;
		input = parseDismissInput(body?.input ?? null);
	} catch (err) {
		if (err instanceof ChatInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}

	// Re-read: entries may have been appended while the body was arriving.
	chat = getChat(id);
	if (!chat) return Response.json({ error: "Unknown chat" }, { status: 404 });

	// A running turn owns persistence. The target can still materialize at
	// settle, so the dismissal is parked; the settle path applies it.
	if (isTurnRunning(id)) {
		parkDismissal(id, input);
		return Response.json({ ok: true, parked: true }, { status: 202 });
	}

	let appends;
	try {
		appends = dismissAppends(chat, input);
	} catch (err) {
		if (err instanceof ChatInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}

	// Side exchanges stay pending for the next budget-checked call, never
	// pre-published into compaction history.
	stores.chatStore.saveMessages(id, [...chat.messages, ...appends]);
	emit("record-changed", { chatId: id });
	return Response.json({ ok: true });
}
