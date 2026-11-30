import { formatClock, formatScore, fuzzyScore, type ChatListItem, type PracticeSummary, type VideoSummary } from "@/src/core";

export type PaletteGroup = "Actions" | "Go to" | "Lessons" | "Practice" | "Videos" | "Plugins";

/** What choosing an item does; the palette component performs it. */
export type PaletteEffect =
	| { kind: "navigate"; href: string }
	| { kind: "event"; name: string }
	| { kind: "settings"; section?: string }
	| { kind: "download"; href: string };

export type PaletteItem = {
	id: string;
	group: PaletteGroup;
	label: string;
	/** Quiet right-hand text: a time, a count, a shortcut. */
	meta?: string;
	/** A shortcut, shown in DM Mono. */
	keys?: string;
	effect: PaletteEffect;
};

export const PALETTE_GROUPS: readonly PaletteGroup[] = ["Actions", "Go to", "Lessons", "Practice", "Videos", "Plugins"];

/** Every command and place, for the current page. */
export function paletteItems(input: {
	chats: readonly ChatListItem[];
	pathname: string;
	keys?: Partial<Record<"new" | "sidebar" | "settings" | "graph", string>>;
	when?: (iso: string) => string;
	plugins?: readonly PaletteItem[];
	/** Quizzes and exams (project 2), shown with their scores. */
	practice?: readonly PracticeSummary[];
	/** Videos (project 3), with their length once made. */
	videos?: readonly VideoSummary[];
}): PaletteItem[] {
	const chatId = /^\/chat\/([^/]+)$/.exec(input.pathname)?.[1];
	const inSession = chatId !== undefined && chatId !== "new";
	const items: PaletteItem[] = [
		{ id: "new-lesson", group: "Actions", label: "New lesson", keys: input.keys?.new, effect: { kind: "navigate", href: "/chat/new" } },
		{ id: "new-practice", group: "Actions", label: "New quiz or exam", effect: { kind: "navigate", href: "/practice/new" } },
		{ id: "new-video", group: "Actions", label: "New video", effect: { kind: "navigate", href: "/videos/new" } },
		...(inSession
			? [{ id: "export-session", group: "Actions" as const, label: "Export this session as Markdown", effect: { kind: "download" as const, href: `/api/chats/${chatId}/markdown` } }]
			: []),
		{ id: "show-tour", group: "Actions", label: "Show the tour", effect: { kind: "navigate", href: "/?tour=1" } },
		{ id: "toggle-sidebar", group: "Actions", label: "Toggle sidebar", keys: input.keys?.sidebar, effect: { kind: "event", name: "lh:kbd-toggle-sidebar" } },
		{ id: "go-home", group: "Go to", label: "Home", effect: { kind: "navigate", href: "/" } },
		{ id: "go-graph", group: "Go to", label: "Knowledge graph", keys: input.keys?.graph, effect: { kind: "navigate", href: "/graph" } },
		{ id: "go-settings", group: "Go to", label: "Settings", keys: input.keys?.settings, effect: { kind: "settings" } },
		{ id: "go-usage", group: "Go to", label: "Usage", effect: { kind: "settings", section: "usage" } },
	];
	for (const p of input.practice ?? []) {
		items.push({
			id: `practice-${p.id}`,
			group: "Practice",
			label: p.title,
			meta: p.score !== null ? `${formatScore(p.score)} / ${formatScore(p.total)}` : input.when?.(p.updatedAt),
			effect: { kind: "navigate", href: `/practice/${p.id}` },
		});
	}
	for (const v of input.videos ?? []) {
		items.push({
			id: `video-${v.id}`,
			group: "Videos",
			label: v.title,
			meta: v.status === "ready" && v.durationSeconds ? formatClock(v.durationSeconds * 1000) : input.when?.(v.updatedAt),
			effect: { kind: "navigate", href: `/videos/${v.id}` },
		});
	}
	for (const c of input.chats) {
		items.push({
			id: `chat-${c.id}`,
			group: c.kind === "practice" ? "Practice" : "Lessons",
			label: c.title,
			meta: input.when?.(c.updatedAt),
			effect: { kind: "navigate", href: `/chat/${c.id}` },
		});
	}
	return [...items, ...(input.plugins ?? [])];
}

/** The items a query shows: everything when empty (sessions capped to the
 *  most recent few), otherwise fuzzy matches ranked within each group. */
export function filterPalette(items: readonly PaletteItem[], query: string, recentSessions = 5): PaletteItem[] {
	const q = query.trim();
	if (!q) {
		const seen = { Lessons: 0, Practice: 0, Videos: 0 } as Record<string, number>;
		return items.filter((i) => {
			if (i.group !== "Lessons" && i.group !== "Practice" && i.group !== "Videos") return true;
			seen[i.group] = (seen[i.group] ?? 0) + 1;
			return seen[i.group]! <= recentSessions;
		});
	}
	const scored = items
		.map((i) => ({ i, score: fuzzyScore(q, i.label, i.group) }))
		.filter((x): x is { i: PaletteItem; score: number } => x.score !== null);
	return PALETTE_GROUPS.flatMap((g) => scored.filter((x) => x.i.group === g).sort((a, b) => b.score - a.score).map((x) => x.i));
}
