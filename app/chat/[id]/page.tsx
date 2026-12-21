import { notFound } from "next/navigation";
import { ChatFromSeed } from "@/components/chat";
import { serializeSessionSeed } from "@/components/session-seed";
import { ANTIGRAVITY_PROVIDER, CLAUDE_CODE_PROVIDER, cliContextWindowOf, coverageBasisOf, measuredContextTokens, resolveSettings, sessionCacheHitRate, sideChatHistoryIds, slotsConfigured } from "@/src/core";
import { antigravityDiscoveryNeeded, catalogEntryForSelection, catalogProviders, compactionInFlight, firstComposerModel, getChat, getChatOpening, isTurnRunning, nativeTurnFailure, projectNativePoseMessages, readDispatchJobStatuses, readSettingsRecord, sessionCost, sessionCoverage, turnFailure } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function ChatPage({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string }>;
}) {
	const [{ id }, { prompt }] = await Promise.all([params, searchParams]);
	const initiallyInFlight = isTurnRunning(id);
	const initiallyCompacting = compactionInFlight(id);
	const initialError = turnFailure(id);
	const needsFullHistory = prompt || initiallyInFlight || initiallyCompacting || initialError || nativeTurnFailure(id)?.length;
	const chat = needsFullHistory ? getChat(id) : getChatOpening(id);
	if (!chat) notFound();
	// The persistent setup CTA's seed (BYOK, owner 2026-09-22): slotsConfigured
	// over the settings record, server-read — the same gate home/new read. The
	// server's 503 stays the truth; this only decides whether the pill rides.
	const record = readSettingsRecord();
	const initialConfigured = slotsConfigured(record?.models);
	const providers = catalogProviders();
	const initialZeroKeys = !antigravityDiscoveryNeeded() && !providers.some(provider => provider.keyPresent);
	const strong = record?.models?.strong;
	const selection = chat.settings?.model ?? strong?.model;
	const { turnCosts: _turnCosts, ...pricing } = sessionCost(chat);
	const opening = "partial" in chat && chat.partial ? chat : undefined;
	const graph = resolveSettings(record).graph;
	const coverage = chat.kind !== "practice" && graph.enabled
		? sessionCoverage(chat.id, opening?.coverageBasis ?? coverageBasisOf(chat.messages))
		: null;
	const usage = opening?.dockUsage ?? {
		contextTokens: measuredContextTokens(chat.messages), cliContextWindow: cliContextWindowOf(chat.messages),
	};
	const seedJson = serializeSessionSeed({
		// Keep the indexed tail identical to its saved layout; full openings
		// also match the native pose projection of GET /api/chats/[id].
		messages: "partial" in chat && chat.partial ? chat.messages : projectNativePoseMessages(chat, initiallyInFlight),
		jobs: readDispatchJobStatuses(chat.id),
		modelDisplay: firstComposerModel(record?.models, chat.settings),
	});
	return (
		<ChatFromSeed
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			kind={chat.kind ?? "teach"}
			seedJson={seedJson}
			openingLayout={opening?.openingLayout}
			openingPresentation={opening?.presentation}
			initialSideHistoryIds={opening?.presentation.sideHistoryIds ?? sideChatHistoryIds("sideChats" in chat ? chat.sideChats : undefined)}
			initialCoverage={coverage}
			initialGraph={{ enabled: graph.enabled, chunkTokens: graph.extractionChunkTokens }}
			initialError={initialError}
			initialConfigured={initialConfigured}
			initialZeroKeys={initialZeroKeys}
			initialDock={{
				...usage,
				model: { settings: chat.settings, strong, entry: selection && catalogEntryForSelection(selection, providers) },
				pricing, turnCount: chat.turns?.length ?? 0,
				cacheHitRate: sessionCacheHitRate(chat),
				cliBilled: chat.turns?.some(turn => turn.model.startsWith(`${CLAUDE_CODE_PROVIDER}:`) || turn.model.startsWith(`${ANTIGRAVITY_PROVIDER}:`)) ?? false,
			}}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={initiallyInFlight}
			initiallyCompacting={initiallyCompacting}
		/>
	);
}
