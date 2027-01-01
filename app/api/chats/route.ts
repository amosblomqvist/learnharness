import { chainsForSelection, formatChainLine } from "@/src/core";
import { isPluginSessionKindId, newGraphContextMessage, type ChatListItem, type GraphContextPick } from "@/src/core";
import { compactionInFlight, createBoundPluginSession, createChat, isTurnRunning, listChats, readSettingsRecord, stores, titleFromPrompt } from "@/src/server";
import { clampChatLevel, effectiveSettings, parseSettingsBody, validateChatSettings } from "@/src/server";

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
	const body = (await req.json().catch(() => ({}))) as { title?: unknown; kind?: unknown; graphContext?: unknown; settings?: unknown } | null;
	if (body === null) return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	// Refuse a bad model choice before creating anything.
	const chosen = body.settings === undefined ? undefined : parseSettingsBody(body.settings);
	if (chosen && !chosen.ok) return Response.json({ error: chosen.error }, { status: 400 });
	const verdict = chosen && validateChatSettings(chosen.settings);
	if (verdict && !verdict.ok) return Response.json({ error: verdict.error, supported: verdict.supported }, { status: 400 });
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
	// PER-SESSION MODELS: a session owns its model + thinking level from
	// birth. A pick made on the draft applies to this session alone (owner,
	// 2026-12-29); without one it is stamped verbatim from the STRONG slot,
	// the new-session default. From here the strong slot never reaches this
	// session again: in-session picks write the session's own record (PUT
	// /api/chats/:id/settings). Neither configured (fresh BYOK boot) → no
	// stamp; the turn gate's 503 models_not_configured envelope refuses
	// honestly until the setup flow fills the slot.
	const strong = readSettingsRecord()?.models?.strong;
	if (chosen?.settings.model) {
		stores.chatStore.saveSettings(chat.id, clampChatLevel(chosen.settings, effectiveSettings().models.strong));
	} else if (strong?.model) {
		stores.chatStore.saveSettings(chat.id, {
			model: { provider: strong.model.provider, id: strong.model.id },
			thinkingLevel: strong.thinkingLevel,
		});
	}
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
		const byId = new Map(stores.graphStore.readNodes().map((n) => [n.id, n]));
		const pickedNodes = picks.map((p) => byId.get(p.id)).filter((n) => n !== undefined);
		const chainLines = chainsForSelection(pickedNodes, stores.graphStore.readChains()).map((c) =>
			formatChainLine(c, Object.fromEntries(byId)),
		);
		stores.chatStore.saveMessages(chat.id, [newGraphContextMessage(picks, chainLines)]);
	}
	return Response.json({ id: chat.id, title: chat.title });
}
