import { notFound } from "next/navigation";
import { ChatFromSeed } from "@/components/chat";
import { serializeSessionSeed } from "@/components/session-seed";
import { hasNoBoundRecord, isPluginRecordBoundPractice, slotsConfigured } from "@/src/core";
import { classifyChatSessionKind, compactionInFlight, firstComposerModel, getChat, isTurnRunning, projectChatClientMessages, readDispatchJobStatuses, readSettingsRecord, sessionKindHost, sessionKindUnavailableReason, sessionShape, turnFailure } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function ChatPage({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string }>;
}) {
	const [{ id }, { prompt }] = await Promise.all([params, searchParams]);
	const initial = getChat(id);
	if (!initial) notFound();
	const needsHost = initial.kind !== undefined && initial.kind !== "teach" && initial.kind !== "practice";
	const host = needsHost ? await sessionKindHost() : null;
	const chat = needsHost ? getChat(id) : initial;
	if (!chat) notFound();
	// The persistent setup CTA's seed (BYOK, owner 2026-09-22): slotsConfigured
	// over the settings record, server-read — the same gate home/new read. The
	// server's 503 stays the truth; this only decides whether the pill rides.
	const record = readSettingsRecord();
	// Plugin session kinds (stage B, P5): unavailable → the view opens read-only.
	const sessionKind = classifyChatSessionKind(chat, host);
	const inFlight = isTurnRunning(chat.id);
	const seedJson = serializeSessionSeed({
		// Same projection and JSON representation as GET /api/chats/[id].
		messages: projectChatClientMessages(chat, inFlight).messages,
		jobs: readDispatchJobStatuses(chat.id),
		modelDisplay: firstComposerModel(record?.models, chat.settings),
	});
	return (
		<ChatFromSeed
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			kind={chat.kind ?? "teach"}
			{...(sessionKind.status === "unavailable" ? { initialKindUnavailable: sessionKindUnavailableReason(sessionKind) } : {})}
			initialShape={sessionShape(sessionKind)}
			initialKindAppearance={sessionKind.status === "plugin" ? { label: sessionKind.definition.label, icon: sessionKind.definition.icon } : undefined}
			pluginRecordBoundPractice={isPluginRecordBoundPractice(chat)}
			hasRecord={chat.kind !== "practice" && !hasNoBoundRecord(chat)}
			seedJson={seedJson}
			initialError={turnFailure(chat.id)}
			initialConfigured={slotsConfigured(record?.models)}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={inFlight}
			initiallyCompacting={compactionInFlight(chat.id)}
		/>
	);
}
