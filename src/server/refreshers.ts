import { getGraph } from "../core/graph.ts";
import {
	parseRefresherResponse,
	refresherResting,
	refresherUses,
	selectRefresher,
	type RefresherOffer,
} from "../core/refreshers.ts";
import { effectiveSettings, stores } from "./stores.ts";

/** The home's current offer, or null. A pure read over saved sessions, the
 *  graph, and earlier responses. */
export function currentRefresher(nowMs = Date.now()): RefresherOffer | null {
	if (!effectiveSettings().general.refreshers) return null;
	const responses = stores.refresherResponseStore.read();
	if (refresherResting(responses, nowMs)) return null;
	const { nodes, chains } = getGraph(stores.graphStore);
	if (nodes.length === 0) return null;
	const chats = stores.chatStore.listChats();
	const taught = new Set(nodes.flatMap((node) => node.provenance.map((point) => point.chatId)));
	const input = {
		nowMs,
		nodes,
		chains,
		lessons: chats.filter((chat) => chat.kind === "teach" && taught.has(chat.id)).map((chat) => ({
			chatId: chat.id,
			title: chat.title,
			lastActiveMs: Date.parse(chat.updatedAt),
			messageTimes: new Map(stores.chatStore.getChat(chat.id)?.messages.map((message) => [message.id, message.timestamp])),
		})),
		stoppedAtMs: new Map(responses.filter((response) => response.type === "stopped").flatMap((response) => response.lessons.map((id) => [id, Date.parse(response.at)] as const))),
	};
	const uses = chats
		.filter((chat) => chat.kind === "practice")
		.flatMap((chat) => {
			const record = stores.chatStore.getChat(chat.id);
			return record ? refresherUses(record, nodes) : [];
		});
	return selectRefresher({ ...input, uses });
}

/** Append the learner's response, stamped here. False = malformed body. */
export function saveRefresherResponse(body: unknown): boolean {
	const response = parseRefresherResponse(body && typeof body === "object" ? { ...body, at: new Date().toISOString() } : null);
	if (!response) return false;
	stores.refresherResponseStore.append(response);
	return true;
}
