import { getGraph } from "../core/graph.ts";
import {
	parseRefresherResponse,
	REFRESHER_POLICY,
	type RefresherLesson,
	type RefresherUse,
	refresherResting,
	refresherUses,
	selectRefresher,
	type RefresherOffer,
} from "../core/refreshers.ts";
import { MAX_SAVED_EVIDENCE_FILE_BYTES, readSavedChatsForEvidence } from "../store/chats.ts";
import { effectiveSettings, stores } from "./stores.ts";

/** The home's current offer, or null. A pure read over saved sessions, the
 *  graph, and earlier responses. */
export async function currentRefresher(nowMs = Date.now(), signal = new AbortController().signal): Promise<RefresherOffer | null> {
	if (!effectiveSettings().general.refreshers) return null;
	const responses = stores.refresherResponseStore.read();
	if (refresherResting(responses, nowMs)) return null;
	const { nodes, chains } = getGraph(stores.graphStore);
	if (nodes.length === 0) return null;
	const taught = new Set(nodes.flatMap(node => node.provenance.map(point => point.chatId)));
	if (!taught.size) return null;
	const lessons: RefresherLesson[] = [];
	const uses: RefresherUse[] = [];
	// Once per saved record, without sidebar summaries, a second read, or UI state.
	for await (const chat of readSavedChatsForEvidence(MAX_SAVED_EVIDENCE_FILE_BYTES, signal)) {
		// Bound plugin sessions and unreadable files carry no usable native Graph
		// evidence. One such file must not suppress all intact lessons on Home.
		if (!chat) continue;
		if (chat.kind === "practice") {
			for (const use of refresherUses(chat, nodes)) uses.push(use);
		} else if ((chat.kind ?? "teach") === "teach" && taught.has(chat.id)) {
			lessons.push({ chatId: chat.id, title: chat.title, lastActiveMs: Date.parse(chat.updatedAt),
				messageTimes: new Map(chat.messages.filter(message => message && Number.isFinite(message.timestamp)).map(message => [message.id, message.timestamp])) });
		}
	}
	const stops = responses.filter(response => response.type === "stopped");
	const stoppedAtMs = new Map<string, number>();
	for (const stop of stops) for (const id of stop.lessons) stoppedAtMs.set(id, Math.max(stoppedAtMs.get(id) ?? -Infinity, Date.parse(stop.at)));
	return selectRefresher({ nowMs, nodes, chains, lessons, uses, stoppedAtMs, stoppedIdeas: new Set(stops.flatMap(stop => stop.ideas)) });
}

/** There is no await between checking a competing decision and appending.
 * A lost acknowledgment can be retried without another receipt. */
export function saveRefresherResponse(body: unknown): "saved" | "invalid" | "stale" {
	const now = new Date();
	const response = parseRefresherResponse(body && typeof body === "object" ? { ...body, at: now.toISOString() } : null);
	if (!response) return "invalid";
	if (!effectiveSettings().general.refreshers || response.policy !== REFRESHER_POLICY.id) return "stale";
	const responses = stores.refresherResponseStore.read();
	for (const previous of responses) {
		const sameStart = response.type === "started" && response.chatId === previous.chatId;
		if (!sameStart && !refresherResting([previous], now.getTime())) continue;
		if (previous.type === response.type && previous.chatId === response.chatId && previous.policy === response.policy &&
			JSON.stringify(previous.lessons) === JSON.stringify(response.lessons) && JSON.stringify(previous.ideas) === JSON.stringify(response.ideas)) return "saved";
		return "stale";
	}
	if (response.type === "started" && stores.chatStore.getChat(response.chatId)?.kind !== "practice") return "invalid";
	stores.refresherResponseStore.append(response);
	return "saved";
}
