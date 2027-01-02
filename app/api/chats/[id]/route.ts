import { chatRecordTarget, classifyChatSessionKind, compactionInFlight, deleteChatSession, getChat, getPluginHost, isTurnRunning, readIndexedSessionCoverage, sessionCoverageOf, sessionCost, sessionKindStatus, stores, turnFailure, type ChatDeleteMode, pluginQuestionAvailabilityOf, reconcilePluginQuestionCompatibility, pluginProblemAvailabilityOf, projectChatClientMessages, projectNativePoseMessages, sideChats } from "@/src/server";
import { pendingPluginQuestionOf, activeProblemOf } from "@/src/core";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const view = new URL(req.url).searchParams.get("view");
	if (view === "stats") {
		// Stats refreshes don't adopt history or need plugin availability.
		const chat = getChat(id);
		return chat ? Response.json({ turns: chat.turns, pricing: sessionCost(chat) })
			: Response.json({ error: "Not found" }, { status: 404 });
	}
	if (view === "coverage") {
		// Only skip compatibility checks when the index rules out pending plugin questions.
		const coverage = readIndexedSessionCoverage(id);
		if (coverage) return Response.json({ coverage }, { headers: { "Cache-Control": "no-store" } });
	}
	const notFound = () => Response.json({ error: "Not found" }, {
		status: 404,
		...(view === "coverage" && { headers: { "Cache-Control": "no-store" } }),
	});
	await reconcilePluginQuestionCompatibility(stores.chatStore, id);
	let chat = getChat(id);
	if (!chat) return notFound();
	if (view === "bootstrap") {
		// Same native seed as the chat page's direct open. No plan, usage
		// ledger, snapshots, or side-thread bodies are needed to mount Chat.
		return Response.json({
			chatId: chat.id,
			title: chat.title,
			kind: chat.kind ?? "teach",
			initialMessages: projectChatClientMessages(chat).messages,
			initialError: turnFailure(id),
			initiallyInFlight: isTurnRunning(id),
			initiallyCompacting: compactionInFlight(id),
		});
	}
	let host: Awaited<ReturnType<typeof getPluginHost>> | null = null;
	const initialMessages = view === "coverage" ? undefined : projectNativePoseMessages(chat);
	if ((chat.kind !== undefined && chat.kind !== "teach" && chat.kind !== "practice") || (initialMessages && (pendingPluginQuestionOf(initialMessages) || activeProblemOf(initialMessages)?.pluginProblem))) {
		try { host = await getPluginHost(); } catch { /* unavailable fallback */ }
		// No awaited startup may separate this read from the response projection.
		chat = getChat(id);
		if (!chat) return notFound();
	}
	// Use one synchronous view of the current chat, availability and coverage.
	const session = classifyChatSessionKind(chat, host);
	const coverage = sessionCoverageOf(chat, chatRecordTarget(chat, session, host));
	if (view === "coverage") {
		return Response.json({ coverage }, { headers: { "Cache-Control": "no-store" } });
	}
	const liveHost = session.status !== "unavailable" ? host : null;
	// turnInFlight lets a returning client re-attach to a running turn
	// (chat-handler write-ahead + registry — see src/server/turn-liveness.ts).
	// coverage (extraction-UX redesign, 2026-09-24): the chat view's ring
	// meter + sidebar block — THE coverage surface (the all-sessions GET
	// route died with the redesign; the Extract POST stays). getChat
	// already 404'd, so the block exists.
	// Wave D (owner-approved 2026-09-26): the record's messages are native
	// agent history, with a read-only terminal error projection for an
	// unsynchronized native continuation — the client derives its view
	// (core/view.ts projectView). turnInFlight lets a returning client
	// re-attach to a running turn; coverage is the chat view's ring meter.
	// Snapshot bytes have a session-scoped endpoint; do not resend the whole image pool on every poll.
	const { imageSnapshots: _imageSnapshots, sessionKindBinding: _sessionKindBinding, antigravityResume: _nativeSession, ...record } = chat;
	const { messages, dismissOnly } = projectChatClientMessages(chat);
	const projected = { ...record, messages, ...(record.sideChats ? { sideChats: sideChats.projectThreads(chat) } : {}) };
	return Response.json({
		...projected,
		pluginQuestionAvailability: pluginQuestionAvailabilityOf(projected, dismissOnly ? undefined : liveHost?.resolveQuestionType),
		pluginProblemAvailability: pluginProblemAvailabilityOf(projected, liveHost?.resolveProblemType),
		pricing: sessionCost(chat),
		turnInFlight: isTurnRunning(id),
		// Also reaches idle views that missed the failing turn's stream.
		turnError: turnFailure(id),
		compacting: compactionInFlight(id),
		coverage,
		...(session.status !== "native" ? { sessionKind: sessionKindStatus(session) } : {}),
	});
}

/**
 * Rename (2026-09-17): the header's click-to-edit title commits here.
 * Validation is a single rule — a non-empty string after trim (the store's
 * "Untitled session" floor is never reached from this route). updatedAt is
 * deliberately NOT bumped: a rename must not reorder the sidebar (same
 * rule as the settings PUT).
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	const body = (await req.json().catch(() => null)) as { title?: unknown } | null;
	if (typeof body?.title !== "string" || body.title.trim() === "") {
		return Response.json({ error: "title must be a non-empty string" }, { status: 400 });
	}
	const title = body.title.trim();
	const record = stores.chatStore.renameChat(id, title);
	return Response.json({ title: record.title });
}

/**
 * DELETE /api/chats/[id]?mode=preserve|purge — session deletion
 * (wave 6, owner rulings 2026-09-22/23). The mode is REQUIRED and explicit:
 * no default, because the two differ in destructiveness —
 *
 *   preserve        the session record, its jobs, and its extraction
 *                   bookkeeping (coverage/checkpoint rows) die; the graph
 *                   keeps every contribution the session merged.
 *   purge           "this session never happened": every ledger trace of
 *                   the session goes too — provenance, link lines,
 *                   events, mappings — and orphaned nodes die entirely
 *                   (shared nodes survive automatically, their other
 *                   sessions' content intact). A session whose record
 *                   is a plugin record also calls that record's
 *                   purge(chatId, signal) after clearing its coverage.
 *
 * 409 for conflicting work/reservations or an unavailable purge; 503 if
 * extraction cannot wind down after cancellation. A purge can fail after
 * invalidating coverage. The response reports the effects reached and
 * whether the source remains; success includes the new graphRevision.
 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const mode = new URL(req.url).searchParams.get("mode");
	if (mode !== "preserve" && mode !== "purge") {
		return Response.json(
			{
				error: 'mode is required and must be "preserve" or "purge"',
				code: "bad_mode",
			},
			{ status: 400 },
		);
	}
	const outcome = await deleteChatSession(id, mode as ChatDeleteMode);
	if (!outcome.ok) {
		return Response.json(
			{
				error: outcome.error,
				code: outcome.code,
				...(outcome.jobIds ? { jobIds: outcome.jobIds } : {}),
				...(outcome.report ? { report: outcome.report } : {}),
			},
			{ status: outcome.status },
		);
	}
	return Response.json({
		ok: true,
		mode: outcome.mode,
		stats: outcome.stats,
		jobsRemoved: outcome.jobsRemoved,
		graphRevision: outcome.graphRevision,
		report: outcome.report,
	});
}

