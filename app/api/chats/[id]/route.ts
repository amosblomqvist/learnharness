import { projectStore, setChatOrganization, chatExists, chatHeader, compactionInFlight, deleteChatSession, getChat, isTurnRunning, sessionCoverage, sessionCost, stores, turnFailure, type ChatDeleteMode, pluginQuestionAvailabilityOf, reconcilePluginQuestionCompatibility, type QuestionTypeResolver, getPluginQuestionTypeResolver, getPluginHost, pluginProblemAvailabilityOf, type ProblemTypeResolver } from "@/src/server";
import { clientMessage, pendingPluginQuestionOf, activeProblemOf } from "@/src/core";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (new URL(req.url).searchParams.get("view") === "stats") {
		// Stats refreshes don't adopt history or need plugin availability.
		const chat = getChat(id);
		return chat ? Response.json({ turns: chat.turns, pricing: sessionCost(chat) })
			: Response.json({ error: "Not found" }, { status: 404 });
	}
	// FORK: the open chat's light re-checks (title and archive state, cram style) answer from the
	// list's summary cache: every chats-changed event triggers them, and they must not parse the record.
	const only = new URL(req.url).searchParams.get("only");
	if (only === "title" || only === "style") {
		const header = chatHeader(id);
		if (!header) return Response.json({ error: "Not found" }, { status: 404 });
		return only === "style" ? Response.json({ style: header.style }) : Response.json({ title: header.title, archived: header.archived });
	}
	await reconcilePluginQuestionCompatibility(stores.chatStore, id);
	let chat = getChat(id);
	if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
	// Metadata-only reads for views that already hold the transcript.
	if (only === "stats") return Response.json({ turns: chat.turns, pricing: sessionCost(chat) });
	if (only === "coverage") return Response.json({ coverage: sessionCoverage(chat) });
	let questionResolver: QuestionTypeResolver | undefined;
	if (pendingPluginQuestionOf(chat.messages)) {
		try { questionResolver = await getPluginQuestionTypeResolver(); } catch { /* unavailable fallback */ }
		// No awaited plugin startup may separate this read from the response projection.
		chat = getChat(id);
		if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
	}
	let problemResolver: ProblemTypeResolver | undefined;
	if (activeProblemOf(chat.messages)?.pluginProblem) {
		try { problemResolver = (await getPluginHost()).resolveProblemType; } catch { /* unavailable fallback */ }
		chat = getChat(id);
		if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
	}
	// turnInFlight lets a returning client re-attach to a running turn
	// (chat-handler write-ahead + registry — see src/server/turn-liveness.ts).
	// coverage (extraction-UX redesign, 2026-09-24): the chat view's ring
	// meter + sidebar block — THE coverage surface (the all-sessions GET
	// route died with the redesign; the Extract POST stays). getChat
	// already 404'd, so the block exists.
	// Wave D (owner-approved 2026-09-26): the record's messages are native
	// agent history with non-display bytes omitted — the client derives its view
	// (core/view.ts projectView). turnInFlight lets a returning client
	// re-attach to a running turn; coverage is the chat view's ring meter.
	// Snapshot bytes have a session-scoped endpoint; do not resend the whole image pool on every poll.
	const { learningEvents: _learningEvents, imageSnapshots: _imageSnapshots, ...view } = chat;
	return Response.json({
		...view,
		messages: chat.messages.map(clientMessage),
		pluginQuestionAvailability: pluginQuestionAvailabilityOf(chat, questionResolver),
		pluginProblemAvailability: pluginProblemAvailabilityOf(chat, problemResolver),
		pricing: sessionCost(chat),
		turnInFlight: isTurnRunning(id),
		// Also reaches idle views that missed the failing turn's stream.
		turnError: turnFailure(id),
		compacting: compactionInFlight(id),
		coverage: sessionCoverage(chat),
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
	const body = await req.json().catch(() => null);
	if (!(body && typeof body === "object" && body.title === undefined && body.style === undefined ? chatExists(id) : getChat(id))) return Response.json({ error: "Not found" }, { status: 404 }); // FORK: pin/archive/move never parse the record
 if(!body||typeof body!=='object') return Response.json({error:'Invalid chat settings.'},{status:400});
 if(body.title!==undefined&&(typeof body.title!=='string'||!body.title.trim())) return Response.json({error:'Enter a title.'},{status:400});
 if(body.pinned!==undefined&&typeof body.pinned!=='boolean') return Response.json({error:'Invalid pin state.'},{status:400});
 if(body.archived!==undefined&&typeof body.archived!=='boolean') return Response.json({error:'Invalid archive state.'},{status:400});
 if(body.projectId!==undefined&&body.projectId!==null&&(typeof body.projectId!=='string'||!projectStore.get(body.projectId))) return Response.json({error:'Project not found.'},{status:400});
 // Cram mode (owner, 2026-11-01): the header toggle switches a lesson in or out.
 if(body.style!==undefined&&body.style!==null&&body.style!=='cram') return Response.json({error:'Invalid teaching style.'},{status:400});
 if(body.style==='cram'&&getChat(id)!.kind==='practice') return Response.json({error:'Practice sessions have no cram mode.'},{status:400});
 if(body.title!==undefined) stores.chatStore.renameChat(id,body.title.trim());
 if(body.pinned!==undefined||body.archived!==undefined||body.projectId!==undefined||body.style!==undefined) setChatOrganization(id,{pinned:body.pinned,archived:body.archived,projectId:body.projectId,style:body.style});
 return Response.json({ ok: true });
}

/**
 * DELETE /api/chats/[id]?mode=preserve-graph|delete-nodes — session deletion
 * (wave 6, owner rulings 2026-09-22/23). The mode is REQUIRED and explicit:
 * no default, because the two differ in destructiveness —
 *
 *   preserve-graph  the session record, its jobs, and its extraction
 *                   bookkeeping (coverage/checkpoint rows) die; the graph
 *                   keeps every contribution the session merged.
 *   delete-nodes    "this session never happened": every ledger trace of
 *                   the session goes too — provenance, link lines,
 *                   events, mappings — and orphaned nodes die entirely
 *                   (shared nodes survive automatically, their other
 *                   sessions' content intact).
 *
 * Gates are the server orchestration's (server/chats.ts deleteChatSession):
 * 409 while a turn or background job is running, 503 while the session's
 * extraction is winding down after its abort — both retryable. The
 * response carries what was removed plus the new graphRevision (the
 * version stamp the UI polls to refetch clusters/layout).
 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const mode = new URL(req.url).searchParams.get("mode");
	if (mode !== "preserve-graph" && mode !== "delete-nodes") {
		return Response.json(
			{
				error: 'mode is required and must be "preserve-graph" or "delete-nodes"',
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
				...("jobIds" in outcome ? { jobIds: outcome.jobIds } : {}),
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
	});
}

