import { graphSelectionOverflow, isPluginSessionKindId, type ChatListItem, type SessionGraphPick } from "@/src/core";
import { compactionInFlight, createBoundPluginSession, createChat, isTurnRunning, listChats, readSettingsRecord, sessionGraphContext, stores, titleFromPrompt } from "@/src/server";

/** The session picker's list: record-derived summaries (phase, pending
 *  question) + live liveness — a running turn marks the session busy
 *  (contracts.ts ChatListItem; the store can't see liveness, the route is
 *  the merge point). Owner, minimal-color round: background jobs NO LONGER
 *  count — the sidebar's Background agents section is their channel now
 *  (a running spinner per row would double-signal them), so busy means
 *  exactly "a teach turn is in flight". */
export async function GET() {
	const chats: ChatListItem[] = listChats().map((c) => ({
		...c,
		busy: isTurnRunning(c.id),
		compacting: compactionInFlight(c.id),
	}));
	return Response.json({ chats });
}

export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { title?: unknown; kind?: unknown; graphContext?: unknown } | null;
	if (body === null) return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	// Validate the graph before creating any native or plugin session.
	const picks = body.graphContext === undefined ? [] : (body.graphContext as { propositions?: unknown } | null)?.propositions;
	const invalid = () => Response.json({ code: "graph-selection-invalid", error: "Select distinct nodes from the graph." }, { status: 400 });
	if (!Array.isArray(picks)) return invalid();
	const overflow = graphSelectionOverflow(picks.length);
	if (overflow) return Response.json({ code: "graph-selection-too-large", error: overflow }, { status: 400 });
	if (!picks.every((p): p is SessionGraphPick => p !== null && typeof p === "object" &&
		typeof p.id === "string" && p.id.length > 0 && typeof p.name === "string" && typeof p.statement === "string" &&
		(p.expectedSupport === undefined || typeof p.expectedSupport === "string"))) return invalid();
	if (new Set(picks.map((p) => p.id)).size !== picks.length) return invalid();
	const context = picks.length > 0 ? sessionGraphContext(picks) : undefined;
	if (context === null) {
		return Response.json({ code: "graph-selection-stale", error: "The selected nodes changed. Pick them again." }, { status: 409 });
	}
	const title = typeof body.title === "string" ? body.title : "";
	// Practice sessions (owner, 2026-10-04): kind "practice" marks the
	// record — the practice agent + its tools from turn 1, no extraction.
	// Session kinds (stage B): absent/"teach" → teach, "practice", or an
	// ACTIVE plugin session kind's full id; anything else is refused.
	const sessionUnavailable = () => Response.json({ error: "Unknown or unavailable session kind", code: "session-kind-unavailable" }, { status: 400 });
	const chatTitle = titleFromPrompt(title || "Untitled session");
	let chat;
	if (body.kind === undefined || body.kind === "teach" || body.kind === "practice") {
		chat = createChat(chatTitle, body.kind === "practice" ? "practice" : undefined);
	} else {
		if (!isPluginSessionKindId(body.kind)) return sessionUnavailable();
		chat = await createBoundPluginSession(body.kind, (kind, binding) => createChat(chatTitle, kind, binding));
		if (!chat) return sessionUnavailable();
	}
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
		});
	}
	if (context) stores.chatStore.saveMessages(chat.id, [context]);
	return Response.json({ id: chat.id, title: chat.title });
}
