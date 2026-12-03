import { notFound } from "next/navigation";
import { Chat } from "@/components/chat";
import { packSessionMessages, resolveSettings, slotsConfigured } from "@/src/core";
import { compactionInFlight, getChat, isTurnRunning, readSettingsRecord, sessionCost, sessionCoverage, turnFailure } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function ChatPage({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string }>;
}) {
	const [{ id }, { prompt }] = await Promise.all([params, searchParams]);
	const chat = getChat(id);
	if (!chat) notFound();
	// The persistent setup CTA's seed (BYOK, owner 2026-09-22): slotsConfigured
	// over the settings record, server-read — the same gate home/new read. The
	// server's 503 stays the truth; this only decides whether the pill rides.
	const record = readSettingsRecord();
	const graph = chat.kind !== "practice" ? resolveSettings(record).graph : undefined;
	return (
		<Chat
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			kind={chat.kind ?? "teach"}
			initialMessages={packSessionMessages(chat.messages)}
			initialStats={{ turns: chat.turns, pricing: sessionCost(chat) }}
			initialError={turnFailure(chat.id)}
			initialConfigured={slotsConfigured(record?.models)}
			initialModelControl={{ session: chat.settings, models: record?.models }}
			initialCoverage={graph && {
				graph: { enabled: graph.enabled, chunkTokens: graph.extractionChunkTokens },
				coverage: graph.enabled ? sessionCoverage(chat.id, chat) : null,
			}}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={isTurnRunning(chat.id)}
			initiallyCompacting={compactionInFlight(chat.id)}
		/>
	);
}
