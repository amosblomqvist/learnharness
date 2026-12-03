"use client";

import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { CLAUDE_CODE_PROVIDER, isSubscriptionModel, sessionCacheReadShare, sessionWriteAmortization, subscriptionLabels, subscriptionLabel, type CacheExpiryStats, type cliContextWindowOf, type SessionPricing, type TurnUsage } from "@/src/core";
import { formatTokens, formatUsd, planCostLabel, prettyModel } from "@/components/usage-format";
import { ModelControl, catalogLimits, useModelCatalog } from "@/components/model-picker";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";

export function formatContextMeasurement(tokens: number | null, limit: number | null): string {
	const numerator = tokens === null ? "?" : formatTokens(tokens);
	return limit === null ? numerator : `${numerator} / ${formatTokens(limit)}`;
}

/** CLI aliases have no global catalog limit: only this session's matching
 * response can supply a denominator. Other providers keep their catalog join. */
export function contextLimitForModel(model: string | undefined, limits: ReadonlyMap<string, number> | undefined,
	cliWindow: ReturnType<typeof cliContextWindowOf> = null): number | null {
	if (!model) return null;
	if (model.startsWith(`${CLAUDE_CODE_PROVIDER}:`)) return cliWindow?.model === model ? cliWindow.tokens : null;
	return limits?.get(model) ?? null;
}

/** The cache rows' scope: only this session's own calls, so they will not
 *  equal the console's account-wide figures. */
const SESSION_CALLS_SCOPE = "Covers only this session's conversation, side-chat, compaction and keep-warm calls.";

export function expiredRewritesTitle(stats: CacheExpiryStats): string {
	const counted = `Requests that wrote the cached prompt again because it had expired between turns (no request for 5+ minutes, or 60+ after one-hour cache writes): ${formatTokens(stats.tokens)} tokens rewritten.`;
	return stats.inFlightCount > 0
		? `${counted} Not counted: ${stats.inFlightCount} that expired during a single long response (${formatTokens(stats.inFlightTokens)} tokens).`
		: counted;
}

/**
 * The below-composer stats bar (wave 4 observability): the session's
 * money/context footprint as one quiet row beneath the composer —
 * LEFT-aligned: context window + session cost; RIGHT-aligned: model +
 * thinking level. Clicking the left side opens the per-turn detail popover.
 *
 *  Pre-chat views (home, /chat/new) render NO left side at all (owner,
 *  wave 7 sweep: the knowledge-context budget slider that used to live
 *  there died with the injection; a "— · —" summary over an empty
 *  popover is pure noise) — the dictation strip's middle simply widens.
 *
 * Spending arrives already priced by the server through Pi's catalog and
 * calculator. Missing cost stays "—", never fake zero. Context is a separate
 * completed-conversation measurement, never a money-log/summarizer fold or
 * transcript estimate. Its denominator follows the selected model, from the
 * catalog or the session's CLI report; model changes preserve the numerator.
 * Successful compaction clears the numerator and any old CLI report.
 */
export function StatsBar({
	turns,
	contextTokens = null,
	cliContextWindow = null,
	pricing,
	cacheExpiry = null,
	dictationSlot,
	chatId,
	leadingSlot,
	onModelChange,
}: {
	turns: TurnUsage[];
	contextTokens?: number | null;
	cliContextWindow?: ReturnType<typeof cliContextWindowOf>;
	pricing?: SessionPricing;
	/** Expired-cache rewrites over the session transcript (core/cache-expiry);
	 *  null/absent hides the row (draft surfaces, < 2 cached calls). */
	cacheExpiry?: CacheExpiryStats | null;
	/** The bound session (per-session models, owner 2026-09-28): present
	 *  on the in-session bar — the model control binds THE SESSION'S own
	 *  record; absent on the draft surfaces, where it binds the strong
	 *  slot (the new-session default). */
	chatId?: string;
	/** The same effective identity the visible model control owns. */
	onModelChange?: (model: string | undefined) => void;
	/** The dictation strip (STT wave, 2026-09-17): the row's middle is dead
	 *  space between the session data and the model control — the mic
	 *  button lives there, and while recording the meter unfurls to fill
	 *  whatever width the row has (owner placement). */
	dictationSlot?: ReactNode;
	/** The row's LEFT edge (practice sessions, 2026-10-04): the home
	 *  composer's teach | practice switch rides here — before the session
	 *  data (which renders nothing pre-chat on that surface). */
	leadingSlot?: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const [selectedModel, setSelectedModel] = useState<string | undefined>();
	const modelChanged = useCallback((model: string | undefined) => {
		setSelectedModel(model);
		onModelChange?.(model);
	}, [onModelChange]);
	// Same dropdown discipline as the model control (owner, df4433f treatment,
	// stats round 1): close on any pointerdown outside the bar or on Escape.
	const barRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const popupLayer = usePopoverDismiss(barRef, open && !!(chatId || turns.length), () => setOpen(false), { layerRootRef: panelRef });
	// The picker reports its effective selection. CLI windows are session-
	// scoped; unknown metadata always means usage-only, never a guessed maximum.
	const { catalog } = useModelCatalog();
	const limits = useMemo(() => (catalog ? catalogLimits(catalog) : undefined), [catalog]);
	// An Anthropic model served through Claude Code reports Claude Code's window.
	const selectedEntry = catalog?.models.find((m) => `${m.provider}:${m.id}` === selectedModel);
	const servedModel = selectedEntry?.route === CLAUDE_CODE_PROVIDER ? `${CLAUDE_CODE_PROVIDER}:${selectedEntry.id}` : selectedModel;
	const limit = contextLimitForModel(servedModel, limits, cliContextWindow);
	const contextLabel = formatContextMeasurement(contextTokens, limit);
	// Both cache ratios count every recorded call, keep-warm pings included
	// (as the console does; plan 3.11).
	const cacheReadShare = useMemo(() => sessionCacheReadShare({ turns }), [turns]);
	const writeAmortization = useMemo(() => sessionWriteAmortization({ turns }), [turns]);
	// Keep-warm pings cost money (totals include them) but are not turns: the
	// numbered list and the unpriced-turn count skip them; they get one row.
	const listedTurns = useMemo(() => turns.filter((turn) => turn.kind !== "keep-warm"), [turns]);
	const pings = useMemo(() => turns.filter((turn) => turn.kind === "keep-warm"), [turns]);
	const { cost = 0, unpriced = turns.length, subscription = 0 } = pricing ?? {};
	const pingCosts = pings.map((turn) => pricing?.turnCosts[turn.id] ?? null);
	const unpricedPings = pings.filter((turn, i) => pingCosts[i] === null && !isSubscriptionModel(turn.model)).length;
	const pingCostLabel = pingCosts.some((c) => c === null) ? "—" : formatUsd(pingCosts.reduce<number>((sum, c) => sum + (c ?? 0), 0));
	// Honest cost: show dollars only when at least one turn priced;
	// otherwise "—" (never a fake $0.0000).
	const pricedCount = turns.length - unpriced - subscription;
	const providers = pricing?.subscriptionProviders ?? subscriptionLabels(turns.map((turn) => turn.model));
	const costLabel = planCostLabel(pricedCount > 0 ? cost : null, providers);

	return (
		<div
			data-testid="stats-bar"
			// pointer-events-auto: the sticky composer wrapper is pointer-events-none
			// (so its transparent gradient area never blocks scrolling) — this row
			// must re-enable events or every control on it is dead (the model-
			// control wave caught this live: buttons rendered, clicks never landed).
			className="pointer-events-auto relative flex items-center justify-between gap-3 px-3 pt-2 text-xs text-muted-foreground"
		>
			{/* The summary button + its popover: the popover anchors to this
			    wrapper, CENTERED over the button itself (owner, stats round 2)
			    — not over the whole bar row, which made it line up oddly. The
			    outside-close ref anchors HERE too (owner, round 3): on the whole
			    bar it wrapped the model control, so clicking model/thinking never
			    counted as outside — the asymmetry the owner observed. */}
			{/* The leading slot (2026-10-04): the leftmost control surface —
			    the home composer's mode switch. */}
			{leadingSlot}
			{/* The left side: the session-data summary — only once a session
			    exists (turns). Pre-chat renders nothing (see the header). */}
			{(chatId || turns.length > 0) && (
			<div ref={barRef} className="relative">
				{/* No tooltip — the numbers describe themselves and the popover
			    speaks on click (owner, subtlety round 2026-09-25). */}
			<button
				type="button"
				onClick={() => setOpen((o) => !o)}
				aria-expanded={open}
				data-testid="stats-summary"
				className="flex items-center gap-1.5 tabular-nums transition-colors hover:text-foreground"
			>
				<span data-testid="stats-context">
					{contextLabel}
				</span>
				<span aria-hidden>·</span>
				<span data-testid="stats-cost">{costLabel}</span>
			</button>
				{open && (
					<div
						ref={panelRef}
						data-testid="stats-detail"
						// Its own window: the wheel in here never scrolls the session
						// behind (forwardDockWheel).
						data-dock-wheel-contain=""
						style={{ zIndex: INTERACTION_LAYER_Z_BASE + popupLayer.order }}
						className="absolute bottom-full left-1/2 mb-1.5 w-72 -translate-x-1/2 rounded-xl border bg-card p-3 text-xs shadow-xl"
					>
						<div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
							Session stats
						</div>
						<div className="flex flex-col gap-1 text-muted-foreground">
							<div className="flex justify-between gap-2">
								<span>Context (last call)</span>
								<span className="tabular-nums text-card-foreground">
									{contextLabel}
								</span>
							</div>
							{servedModel?.startsWith(`${CLAUDE_CODE_PROVIDER}:`) && (
								<p>Window reported by Claude Code; may be lower for auto-compaction.</p>
							)}
							<div className="flex justify-between gap-2">
								<span>{subscription ? "Usage" : "Total cost"}</span>
								<span className="tabular-nums text-card-foreground">{costLabel}</span>
							</div>
							{cacheReadShare !== null && (
								<div data-testid="stats-cache-read-share" title={`Share of all prompt tokens served from cache: cache reads ÷ (fresh input + cache reads + cache writes). Not the console's Read ratio. ${SESSION_CALLS_SCOPE}`} className="flex justify-between gap-2">
									<span>Prompt from cache</span>
									<span className="tabular-nums text-card-foreground">{(cacheReadShare * 100).toFixed(1)}%</span>
								</div>
							)}
							{writeAmortization !== null && (
								<div data-testid="stats-write-amortization" title={`Cache-read tokens per cache-written token, as in the Anthropic console. ${SESSION_CALLS_SCOPE}`} className="flex justify-between gap-2">
									<span>Write amort.</span>
									<span className="tabular-nums text-card-foreground">{writeAmortization.toFixed(2)}×</span>
								</div>
							)}
							{cacheExpiry && (
								<div data-testid="stats-expired-rewrites" title={expiredRewritesTitle(cacheExpiry)} className="flex justify-between gap-2">
									<span>Expired rewrites</span>
									<span className="tabular-nums text-card-foreground">{cacheExpiry.count}</span>
								</div>
							)}
							{pings.length > 0 && (
								<div data-testid="stats-keep-warm" className="flex justify-between gap-2">
									<span>Keep-warm pings</span>
									<span className="tabular-nums text-card-foreground">{pings.length} · {pingCostLabel}</span>
								</div>
							)}
							{providers.includes("ChatGPT") && <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer" className="underline underline-offset-2">Manage ChatGPT usage</a>}
							{unpriced - unpricedPings > 0 && (
								<div className="flex justify-between gap-2">
									<span>Unpriced turns</span>
									<span className="tabular-nums text-card-foreground">{unpriced - unpricedPings}</span>
								</div>
							)}
						</div>
						{listedTurns.length > 0 && (
							<>
								<div className="mb-1 mt-2.5 border-t pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
									Turns
								</div>
								{/* overscroll-contain: at either end of the list the wheel
								    stops here instead of chaining to the dock's own scroller. */}
								<ul className="flex max-h-56 flex-col gap-1 overflow-y-auto overscroll-contain">
									{listedTurns.map((turn, i) => {
										const c = pricing?.turnCosts[turn.id] ?? null;
										return (
											<li key={`${turn.messageId}-${i}`} className="flex items-center justify-between gap-2">
												<span className="truncate text-muted-foreground">
													#{i + 1} · {turn.kind ? `${turn.kind} · ` : ""}{prettyModel(turn.model, true)}
												</span>
												<span className="flex shrink-0 items-center gap-2 tabular-nums text-card-foreground">
													<span className="text-muted-foreground">{turn.steps.length} steps</span>
													<span>{subscriptionLabel(turn.model) ?? (c === null ? "—" : formatUsd(c))}</span>
												</span>
											</li>
										);
									})}
								</ul>
							</>
						)}
					</div>
				)}
			</div>
			)}
			{/* The middle slot: dictation (owner, 2026-09-17). flex-1 lets the
			    meter expand into the row's free width; justify-center keeps the
			    lone idle mic button visually centered. */}
			{dictationSlot && (
				<div data-lh-dictation-slot="" className="flex min-w-0 flex-1 items-center justify-center">{dictationSlot}</div>
			)}
			{/* The model + thinking control — one controller for the conversation
			    agents (prober/teacher); the record's `turns` above still folds
			    the ACTUAL models billed, regardless of what the picker says. */}
			<ModelControl chatId={chatId} onModelChange={modelChanged} />
		</div>
	);
}
