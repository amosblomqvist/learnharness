import { notFound } from "next/navigation";
import { Chat } from "@/components/chat";
import { isChatArchived, slotsConfigured, tryEnterAdmittedWrite } from "@/src/core";
import { compactionInFlight, getChat, isTurnRunning, readSettingsRecord, stores, turnFailure, widgets } from "@/src/server";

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
	const isArchived = isChatArchived(stores.chatOrganizationStore.read(), id);
	// Opening a chat restarts widget builds orphaned by a server restart.
	const release = isArchived ? null : tryEnterAdmittedWrite();
	if (release) {
		try {
			widgets.recover(id);
		} finally {
			release();
		}
	}
	return (
		<Chat
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			kind={chat.kind ?? "teach"}
			isArchived={isArchived}
			sourceDocuments={chat.sourceDocuments}
			initialReferences={chat.references}
			initialNotes={chat.notes ?? ""}
			// Wave D: the record IS native agent history — the client view is
				// derived app-side (core/view.ts projectView; GET serves the same
				// native messages).
				initialMessages={chat.messages}
			initialWidgets={chat.widgets}
			initialError={turnFailure(chat.id)}
			initialConfigured={slotsConfigured(record?.models)}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={isTurnRunning(chat.id)}
			initiallyCompacting={compactionInFlight(chat.id)}
		/>
	);
}
