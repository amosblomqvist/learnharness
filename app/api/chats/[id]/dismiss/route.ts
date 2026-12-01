/**
 * THE SILENT DISMISSAL ROUTE (owner design 2026-10-03, "A2"): ESC-abort
 * from a pending question writes the dismissed toolResult to the record
 * and wakes NOTHING — no beginTurn, no agent, no tokens. The session
 * enters the derived dismissal pause (endsInDismissal): job deliveries
 * hold in the wake pipeline's steer queue, the continuation fold demands
 * nothing, and the user's next plain message is the wake that carries
 * the dismissal (plus any held deliveries) into the agent's context.
 *
 * Parallel question calls: each dismissal completes exactly its own call
 * (results bind by toolCallId, not position), so the dock advances
 * call-by-call and the composer returns only when nothing dangles.
 *
 * Guards mirror the turn route's honesty: 404 unknown chat, 400 for an
 * input that targets no dangling question call (or isn't a real
 * dismissal). A RUNNING turn no longer refuses (owner, 2026-10-04 — the
 * GLM practice-loop incident): the dismissal is PARKED server-side and
 * the turn's settle path applies it against the persisted record, so
 * ESC-discard now doubles as the turn abort's bookkeeper. Builtin
 * dismissals retain the client-abort contract; plugin dismissals validate
 * the current saved occurrence, then park and abort the owner here.
 */
import { assertPluginQuestionInputAllowed, ChatInputError, dismissAppends, emit, parseDismissInput } from "@/src/core";
import { abortTurn, assertNotRestoring, getChat, isTurnRunning, parkDismissal, stores, preparePluginQuestionDismissal, reconcilePluginQuestionCompatibility } from "@/src/server";
import { isChatArchived, tryEnterAdmittedWrite } from "@/src/core";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
	const { id } = await ctx.params;
	if (isChatArchived(stores.chatOrganizationStore.read(), id)) return Response.json({ error: "Archived conversations are read-only" }, { status: 400 });
	await reconcilePluginQuestionCompatibility(stores.chatStore, id);
	let chat = getChat(id);
	if (!chat) return Response.json({ error: "Unknown chat" }, { status: 404 });

	let input;
	try {
		// The POST-family convention: the body is { input } (chatId lives in
		// the URL here).
		const body = (await req.json().catch(() => null)) as { input?: unknown } | null;
		input = parseDismissInput(body?.input ?? null);
	} catch (err) {
		if (err instanceof ChatInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}

	// Body parsing yields: validate against current truth for every target,
	// never overwrite entries appended while this body was arriving. Plugin
	// targets additionally require exact saved-occurrence authority below.
	chat = getChat(id);
	if (!chat) return Response.json({ error: "Unknown chat" }, { status: 404 });

	let appends;
	try {
		assertPluginQuestionInputAllowed(chat.messages, input);
		if (input.type === "dismiss-plugin-question") appends = preparePluginQuestionDismissal(chat, input);
	} catch (err) {
		if (err instanceof ChatInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}

	// A running turn owns persistence. Native targets can still materialize
	// at settle, so retain their park-only behavior. Plugin targets were
	// validated above: no await separates that check, the park, and abort.
	// Preparation keeps ownership until its actual callback cleanup; the
	// existing settle/finally path applies the parked cancellation.
	if (isTurnRunning(id)) {
		parkDismissal(id, input);
		if (input.type === "dismiss-plugin-question") abortTurn(id);
		return Response.json({ ok: true, parked: true }, { status: 202 });
	}

	try {
		appends ??= dismissAppends(chat, input);
	} catch (err) {
		if (err instanceof ChatInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}

	// Write-ahead, turn-less: the record is the only state that moves.
	// No teacher request runs here. Side exchanges remain pending for the
	// next budget-checked call, never pre-published into compaction history.
	stores.chatStore.saveMessages(id, [...chat.messages, ...appends]);
	emit("record-changed", { chatId: id });
	return Response.json({ ok: true });
	} finally {
		release();
	}
}
