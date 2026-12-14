import { notFound } from "@tanstack/react-router";
import { resolveSettings, slotsConfigured, type LhMessage, type UserSettings } from "@/src/core";
import { earlyFetch } from "./boot";

/** The reads the server-rendered pages did at request time (app/page.tsx,
 * app/chat/**), now over the same APIs every other client call uses. */

async function getJson<T>(url: string): Promise<{ status: number; body: T | null }> {
	const res = await earlyFetch(url);
	if (res.status === 404) return { status: 404, body: null };
	if (!res.ok) throw new Error(`GET ${url} failed (${res.status})`);
	return { status: res.status, body: (await res.json()) as T };
}

async function readSettingsRecord(): Promise<UserSettings | null> {
	const { body } = await getJson<{ settings: UserSettings | null }>("/api/settings");
	return body?.settings ?? null;
}

/** First-run gate: whether all three model slots are pinned (the setup CTA's seed). */
export async function loadConfigured(): Promise<{ configured: boolean }> {
	return { configured: slotsConfigured((await readSettingsRecord())?.models) };
}

export async function loadHome(): Promise<{ configured: boolean; rendering: boolean }> {
	const record = await readSettingsRecord();
	return { configured: slotsConfigured(record?.models), rendering: resolveSettings(record).graph.rendering };
}

export interface LoadedChat {
	id: string;
	title: string;
	kind: "teach" | "practice";
	messages: LhMessage[];
	turnError: string | undefined;
	turnInFlight: boolean;
	compacting: boolean;
	configured: boolean;
}

/** An unknown chat id is the not-found view (Next's notFound()). */
export async function loadChat(id: string): Promise<LoadedChat> {
	const [chat, settings] = await Promise.all([
		getJson<Omit<LoadedChat, "kind" | "configured"> & { kind?: "teach" | "practice"; turnError?: string }>(
			`/api/chats/${encodeURIComponent(id)}`,
		),
		readSettingsRecord(),
	]);
	if (!chat.body) throw notFound();
	return {
		id: chat.body.id,
		title: chat.body.title,
		kind: chat.body.kind ?? "teach",
		messages: chat.body.messages,
		turnError: chat.body.turnError,
		turnInFlight: chat.body.turnInFlight === true,
		compacting: chat.body.compacting === true,
		configured: slotsConfigured(settings?.models),
	};
}
