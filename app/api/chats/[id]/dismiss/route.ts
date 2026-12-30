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
import { abortTurn, chatDeletionReserved, chatInputErrorText, deletionPendingResponse, getChat, isTurnRunning, parkDismissal, serverLocale, serverTranslate, stores, preparePluginQuestionDismissal, reconcilePluginQuestionCompatibility, resolveChatSessionKind, sessionKindStillCurrent, sessionKindUnavailableResponse } from "@/src/server";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const locale = serverLocale();
	const { id } = await ctx.params;
	const initial = getChat(id);
	if (!initial) return Response.json({ error: serverTranslate(locale, "serverErrors.unknownChat") }, { status: 404 });
	if (chatDeletionReserved(id)) return deletionPendingResponse((key) => serverTranslate(locale, key));
	const session = await resolveChatSessionKind(initial);
	if (chatDeletionReserved(id)) return deletionPendingResponse((key) => serverTranslate(locale, key));
	if (session.status === "unavailable") return sessionKindUnavailableResponse(session);
	const bindingCurrent = (current: typeof initial | null) => !chatDeletionReserved(id) && sessionKindStillCurrent(session, initial, current);
	await reconcilePluginQuestionCompatibility(stores.chatStore, id, bindingCurrent);

	let input;
	try {
		// The POST-family convention: the body is { input } (chatId lives in
		// the URL here).
		const body = (await req.json().catch(() => null)) as { input?: unknown } | null;
		input = parseDismissInput(body?.input ?? null);
	} catch (err) {
		if (err instanceof ChatInputError) return Response.json({ error: chatInputErrorText(err, locale) }, { status: 400 });
		throw err;
	}

	// Body parsing yields: validate against current truth for every target,
	// never overwrite entries appended while this body was arriving. Plugin
	// targets additionally require exact saved-occurrence authority below.
	const chat = getChat(id);
	if (!chat) return Response.json({ error: serverTranslate(locale, "serverErrors.unknownChat") }, { status: 404 });
	if (chatDeletionReserved(id)) return deletionPendingResponse((key) => serverTranslate(locale, key));
	if (session.status === "plugin" && !bindingCurrent(chat)) return sessionKindUnavailableResponse(session);

	let appends;
	try {
		assertPluginQuestionInputAllowed(chat.messages, input);
		if (input.type === "dismiss-plugin-question") appends = preparePluginQuestionDismissal(chat, input);
		else if (input.type === "dismiss-problem" && input.selected) appends = dismissAppends(chat, input);
	} catch (err) {
		if (err instanceof ChatInputError) return Response.json({ error: chatInputErrorText(err, locale) }, { status: 400 });
		throw err;
	}

	// A running turn owns persistence. Native targets can still materialize
	// at settle, so retain their park-only behavior. Plugin targets were
	// validated above: no await separates that check, the park, and abort.
	// Preparation keeps ownership until its actual callback cleanup; the
	// existing settle/finally path applies the parked cancellation.
	if (isTurnRunning(id)) {
		parkDismissal(id, input, session.status === "plugin" ? bindingCurrent : undefined);
		if (input.type === "dismiss-plugin-question" || (input.type === "dismiss-problem" && input.selected)) abortTurn(id);
		return Response.json({ ok: true, parked: true }, { status: 202 });
	}

	try {
		appends ??= dismissAppends(chat, input);
	} catch (err) {
		if (err instanceof ChatInputError) return Response.json({ error: chatInputErrorText(err, locale) }, { status: 400 });
		throw err;
	}

	// Write-ahead, turn-less: the record is the only state that moves.
	// No teacher request runs here. Side exchanges remain pending for the
	// next budget-checked call, never pre-published into compaction history.
	stores.chatStore.saveMessages(id, [...chat.messages, ...appends]);
	emit("record-changed", { chatId: id });
	return Response.json({ ok: true });
}
