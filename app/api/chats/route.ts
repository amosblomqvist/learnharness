import { chainsForSelection, formatChainLine } from "@/src/core";
import { newGraphContextMessage, projectIdOf, type GraphContextPick } from "@/src/core";
import { compactionInFlight, createChat, graphStoreFor, intakeRequired, intakeRequiredResponse, isTurnRunning, listChats, projectFromQuery, projectInstructionsFor, projectMemorySnapshot, readSettingsRecord, resolveProjectId, stores, titleFromPrompt } from "@/src/server";
import type { ChatListItem } from "@/src/core";

/** The session picker's list: record-derived summaries (phase, pending
 *  question) + live liveness — a running turn marks the session busy
 *  (contracts.ts ChatListItem; the store can't see liveness, the route is
 *  the merge point). Owner, minimal-color round: background jobs NO LONGER
 *  count — the sidebar's Background agents section is their channel now
 *  (a running spinner per row would double-signal them), so busy means
 *  exactly "a teach turn is in flight". One project's sessions:
 *  ?projectId= (absent: the current project). */
export async function GET(request: Request) {
	const project = projectFromQuery(request);
	if (!project.ok) return Response.json({ error: project.error }, { status: project.status });
	const chats: ChatListItem[] = listChats().filter((c) => c.projectId === project.projectId).map((c) => ({
		...c,
		busy: isTurnRunning(c.id),
		compacting: compactionInFlight(c.id),
	}));
	return Response.json({ chats });
}

export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { title?: unknown; kind?: unknown; graphContext?: unknown; projectId?: unknown };
	// The session's project (absent: the current project) — stamped on the
	// record for life; everything inside the session follows it.
	const resolved = resolveProjectId(body.projectId);
	if (!resolved.ok) return Response.json({ error: resolved.error }, { status: resolved.status });
	const projectId = resolved.projectId;
	const title = typeof body.title === "string" ? body.title : "";
	// Practice sessions (owner, 2026-10-04): kind "practice" marks the
	// record — the practice agent + its tools from turn 1, no extraction.
	// Intake sessions (personal memory): kind "intake" marks the record —
	// the intake agent from turn 1, no extraction, no memory snapshot.
	const kind = body.kind === "practice" || body.kind === "intake" ? body.kind : undefined;
	// THE INTAKE LOCK: no teach or practice session starts before an intake
	// has saved something to memory; an intake itself always may.
	if (kind !== "intake" && intakeRequired()) return intakeRequiredResponse();
	const chat = createChat(titleFromPrompt(title || "Untitled session"), kind, projectId);
	// PER-SESSION MODELS (owner, 2026-09-28): a session owns its model +
	// thinking level from birth — stamped verbatim from the STRONG slot,
	// the new-session default. From here the strong slot never reaches
	// this session again: in-session picks write the session's own record
	// (PUT /api/chats/:id/settings). No strong slot configured (fresh BYOK
	// boot) → no stamp; the turn gate's 503 models_not_configured envelope
	// refuses honestly until the setup flow fills the slot.
	const strong = readSettingsRecord()?.models?.strong;
	if (strong?.model) {
		stores.chatStore.saveSettings(chat.id, {
			model: { provider: strong.model.provider, id: strong.model.id },
			thinkingLevel: strong.thinkingLevel,
			...(strong.fastMode ? { fastMode: true } : {}),
		});
	}
	// LEARNER MEMORY: a session is born with its project's memory index as it
	// stands now (the Profile and one line per topic of the project) and
	// keeps that exact text for life, so its system prompt never shifts under
	// the prompt cache. Later memory changes reach the NEXT session. Nothing
	// is stamped while memory is off or the project's view is empty, or on an
	// intake session, which reads memory live. A failed read must not block
	// starting a session.
	if (kind !== "intake") {
		try {
			const snapshot = projectMemorySnapshot(projectIdOf(chat));
			if (snapshot) stores.chatStore.saveMemorySnapshot(chat.id, snapshot);
		} catch (err) {
			console.error(`[chat ${chat.id}] memory snapshot skipped:`, err);
		}
	}
	// PROJECT INSTRUCTIONS: frozen at birth like the memory index (intake
	// sessions too), so later edits reach only new sessions; nothing is
	// stamped while the project has none.
	const instructions = projectInstructionsFor(projectId, new Date().toISOString());
	if (instructions) stores.chatStore.saveProjectInstructions(chat.id, instructions);
	// The session's map context (owner, 2026-10-04): the picked
	// propositions ride the CREATION — message[0] is a graph-context
	// marker (a separate custom message BEFORE the learner's first user
	// message), carrying the picks plus the reasoning chains among them.
	// The picks carry their own name/statement (what the learner saw at
	// pick time); the chains derive from the CURRENT graph snapshot.
	const rawPicks = (body.graphContext as { propositions?: unknown } | undefined)?.propositions;
	const picks: GraphContextPick[] = Array.isArray(rawPicks)
		? rawPicks
				.filter(
						(p): p is GraphContextPick =>
							typeof p === "object" &&
							p !== null &&
							typeof (p as GraphContextPick).id === "string" &&
							typeof (p as GraphContextPick).name === "string" &&
							typeof (p as GraphContextPick).statement === "string",
					)
					.slice(0, 64)
			: [];
	if (picks.length > 0) {
		const graphStore = graphStoreFor(projectId);
		const byId = new Map(graphStore.readNodes().map((n) => [n.id, n]));
		const pickedNodes = picks.map((p) => byId.get(p.id)).filter((n) => n !== undefined);
		const chainLines = chainsForSelection(pickedNodes, graphStore.readChains()).map((c) =>
			formatChainLine(c, Object.fromEntries(byId)),
		);
		stores.chatStore.saveMessages(chat.id, [newGraphContextMessage(picks, chainLines)]);
	}
	return Response.json({ id: chat.id, title: chat.title });
}
