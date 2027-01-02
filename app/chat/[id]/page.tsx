import { notFound } from "next/navigation";
import { ChatFromSeed } from "@/components/chat";
import { serializeSessionSeed } from "@/components/session-seed";
import { ANTIGRAVITY_PROVIDER, CLAUDE_CODE_PROVIDER, cliContextWindowOf, coverageBasisOf, measuredContextTokens, resolveSettings, sessionCacheHitRate, sideChatHistoryIds, slotsConfigured, hasNoBoundRecord, isPluginRecordBoundPractice } from "@/src/core";
import { antigravityDiscoveryNeeded, catalogEntryForSelection, catalogProviders, compactionInFlight, firstComposerModel, getChat, getChatOpening, isTurnRunning, nativeTurnFailure, projectChatClientMessages, classifyChatSessionKind, sessionKindHost, sessionKindUnavailableReason, sessionShape, chatRecordTarget, sessionCoverageOf, indexedSessionCoverage, readDispatchJobStatuses, readSettingsRecord, sessionCost, turnFailure } from "@/src/server";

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
	const initial = needsFullHistory ? getChat(id) : getChatOpening(id);
	if (!initial) notFound();
	const needsHost = initial.kind !== undefined && initial.kind !== "teach" && initial.kind !== "practice";
	const host = needsHost ? await sessionKindHost() : null;
	const chat = needsHost ? getChat(id) : initial;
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
	const sessionKind = classifyChatSessionKind(chat as Parameters<typeof classifyChatSessionKind>[0], host);
	const coverage = needsHost ? sessionCoverageOf(chat as NonNullable<ReturnType<typeof getChat>>, chatRecordTarget(chat as NonNullable<ReturnType<typeof getChat>>, sessionKind, host)) : chat.kind !== "practice" && graph.enabled ? indexedSessionCoverage(chat.id, opening?.coverageBasis ?? coverageBasisOf(chat.messages)) : null;
	const usage = opening?.dockUsage ?? {
		contextTokens: measuredContextTokens(chat.messages), cliContextWindow: cliContextWindowOf(chat.messages),
	};
	const seedJson = serializeSessionSeed({
		// Keep the indexed tail identical to its saved layout; full openings
		// also match the native pose projection of GET /api/chats/[id].
		messages: "partial" in chat && chat.partial ? chat.messages : projectChatClientMessages(chat, isTurnRunning(chat.id)).messages,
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
			openingLayout={opening?.openingLayout}
			openingPresentation={opening?.presentation}
			initialSideHistoryIds={opening?.presentation.sideHistoryIds ?? sideChatHistoryIds("sideChats" in chat ? chat.sideChats : undefined)}
			initialCoverage={coverage}
			initialGraph={{ enabled: graph.enabled, rendering: graph.rendering, chunkTokens: graph.extractionChunkTokens }}
			initialError={needsHost ? turnFailure(chat.id) : initialError}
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
			initiallyInFlight={needsHost ? isTurnRunning(chat.id) : initiallyInFlight}
			initiallyCompacting={needsHost ? compactionInFlight(chat.id) : initiallyCompacting}
		/>
	);
}
