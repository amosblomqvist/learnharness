import { notFound } from "next/navigation";
import { Chat } from "@/components/chat";
import { AdoptSessionProject } from "@/components/project-context";
import { projectIdOf, resolveSettings, slotsConfigured } from "@/src/core";
import { compactionInFlight, getChat, intakeLockState, isTurnRunning, readSettingsRecord, turnFailure } from "@/src/server";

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
	return (
		<>
		{/* Opening a session of another project makes that project current. */}
		<AdoptSessionProject chatId={chat.id} projectId={projectIdOf(chat)} />
		<Chat
			key={chat.id}
			chatId={chat.id}
			projectId={projectIdOf(chat)}
			title={chat.title}
			kind={chat.kind ?? "teach"}
			// Shown only while memory is on: with it off the agent no longer
			// receives the snapshot, so the card would misreport its context.
			memorySnapshot={resolveSettings(record).memory.enabled ? chat.memorySnapshot : undefined}
			// Wave D: the record IS native agent history — the client view is
				// derived app-side (core/view.ts projectView; GET serves the same
				// native messages).
				initialMessages={chat.messages}
			initialError={turnFailure(chat.id)}
			initialConfigured={slotsConfigured(record?.models)}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={isTurnRunning(chat.id)}
			initiallyCompacting={compactionInFlight(chat.id)}
			// THE INTAKE LOCK: teach and practice sessions wait for an intake;
			// an intake session is never locked.
			intakeLock={chat.kind === "intake" ? undefined : intakeLockState()}
		/>
		</>
	);
}
