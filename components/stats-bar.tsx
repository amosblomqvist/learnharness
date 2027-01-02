"use client";

import { useCallback, useContext, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ANTIGRAVITY_PROVIDER, CLAUDE_CODE_PROVIDER, CUSTOM_PROVIDER, sessionCacheHitRate, subscriptionLabels, subscriptionLabel, type ChatDockSeed, type cliContextWindowOf, type SessionPricing, type TurnUsage } from "@/src/core";
import { formatTokens, formatUsd, planCostLabel, prettyModel } from "@/components/usage-format";
import { ComposerModelSeed, ModelControl, catalogLimits, composerModelLabel, longestThinkingLabel, modelLabelCells, useModelCatalog } from "@/components/model-picker";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";
import { useInteractionLayers } from "@/components/interaction-layers";
import { Hint } from "@/components/ui/hint";

export function formatContextMeasurement(tokens: number | null, limit: number | null): string {
	const numerator = tokens === null ? "?" : formatTokens(tokens);
	return limit === null ? numerator : `${numerator} / ${formatTokens(limit)}`;
}

/** CLI aliases have no global catalog limit: only this session's matching
 * response can supply a denominator. Other providers keep their catalog join. */
export function contextLimitForModel(model: string | undefined, limits: ReadonlyMap<string, number> | undefined,
	cliWindow: ReturnType<typeof cliContextWindowOf> = null): number | null {
	if (!model) return null;
	if (model.startsWith(`${CLAUDE_CODE_PROVIDER}:`) || model.startsWith(`${ANTIGRAVITY_PROVIDER}:`)) return cliWindow?.model === model ? cliWindow.tokens : null;
	return limits?.get(model) ?? null;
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
 * catalog or the session's CLI report. Only Antigravity's selected route
 * shows its native occupancy instead of the usual usage-bucket reading.
 * Successful compaction clears the numerator and any old CLI report.
 */
export function StatsBar({
	turns,
	contextTokens = null,
	cliContextWindow = null,
	pricing,
	dictationSlot,
	chatId,
	leadingSlot,
	onModelChange,
	initialDock,
	portalHostRef,
}: {
	turns: TurnUsage[];
	contextTokens?: number | null;
	cliContextWindow?: ReturnType<typeof cliContextWindowOf>;
	pricing?: SessionPricing;
	/** The bound session (per-session models, owner 2026-09-28): present
	 *  on the in-session bar — the model control binds THE SESSION'S own
	 *  record; absent on the draft surfaces, where it binds the strong
	 *  slot (the new-session default). */
	chatId?: string;
	/** The same effective identity the visible model control owns. */
	onModelChange?: (model: string | undefined) => void;
	initialDock?: ChatDockSeed;
	/** In a session, the unclipped page body keeps the panel in the same
	 * paint and interaction stratum as the dock and newer session views. */
	portalHostRef?: RefObject<HTMLElement | null>;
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
	const selection = initialDock?.model.settings?.model ?? initialDock?.model.strong?.model;
	const [selectedModel, setSelectedModel] = useState(selection ? `${selection.provider}:${selection.id}` : undefined);
	const seed = useContext(ComposerModelSeed);
	const [{ modelCells, thinkingCells }, setFit] = useState(() => ({
		modelCells: modelLabelCells(composerModelLabel(seed?.model?.id)),
		thinkingCells: longestThinkingLabel(seed?.levels, seed?.thinkingLevel, seed),
	}));
	const updateFit = useCallback((modelCells: number, thinkingCells: number) => setFit({ modelCells, thinkingCells }), []);
	const scope = useId().replace(/[^a-zA-Z0-9-]/g, "");
	const hasStats = !!(chatId || turns.length);
	// Query the fixed dock width, not the reflowed row. The row budget is
	// its padding/gaps, both pills' chrome + borders, and their mono labels
	// (including the two carets). Then add the mic and stats allowances.
	const rowRem = 5.875;
	// Reserve every possible label for this provider, even if a same-model
	// reconnect or pin edit makes Off mean something different. The catalog
	// update must not squeeze the mic or move a breakpoint after paint.
	const custom = selectedModel === undefined ? seed?.model?.provider === CUSTOM_PROVIDER.id
		: selectedModel.startsWith(`${CUSTOM_PROVIDER.id}:`);
	const rowCells = modelCells + Math.max(thinkingCells, longestThinkingLabel(undefined, undefined, { offUsesServerDefault: custom })) + 2;
	const labeledMicRem = 2.75; // icon, gap and 12px horizontal padding per side
	const compactStatsRem = hasStats ? 2 : 0; // 20px button + 12px gap
	const rule = (rem: number, cells: number, px: number, style: string) =>
		`@container lh-composer-fit (width < calc(${rem}rem + ${cells}ch + ${px}px)) { [data-lh-composer-layout="${scope}"] { ${style} } }`;
	const queries = [
		// The full summary can use at most 20 cells and two separator gaps.
		hasStats && rule(rowRem + labeledMicRem + 1.5, rowCells + 7 + 20, 6, "--lh-composer-stats: compact"),
		rule(rowRem + labeledMicRem + compactStatsRem, rowCells + 7, 6, "--lh-composer-mic: icon"),
		rule(rowRem + 1.75 + compactStatsRem, rowCells, 4, "--lh-composer-layout: stacked"),
		// Keep the Home switch on the left when wide and above the actions
		// when compact. Allow for the switch (~149px) and its gap before it moves.
		leadingSlot && rule(rowRem + labeledMicRem + 10.125, rowCells + 7, 6, "--lh-composer-leading: above"),
	].filter(Boolean).join("\n");
	const modelChanged = useCallback((model: string | undefined) => {
		setSelectedModel(model);
		onModelChange?.(model);
	}, [onModelChange]);
	// Same dropdown discipline as the model control (owner, df4433f treatment,
	// stats round 1): close on any pointerdown outside the bar or on Escape.
	const barRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const controller = useInteractionLayers();
	const popupLayer = usePopoverDismiss(barRef, open && !!(chatId || turns.length), () => setOpen(false), { layerRootRef: panelRef, insideRef: panelRef });
	const anchorName = `--lh-stats-${popupLayer.id.replace(/[^a-zA-Z0-9-]/g, "")}`;
	const portal = open ? (portalHostRef ? portalHostRef.current : controller.getPortalContainer(barRef.current)) : null;
	// The picker reports its effective selection. CLI windows are session-
	// scoped; unknown metadata always means usage-only, never a guessed maximum.
	const { catalog } = useModelCatalog();
	const initialEntry = initialDock?.model.entry;
	const limits = useMemo(() => catalog ? catalogLimits(catalog) : initialEntry ? catalogLimits({ models: [initialEntry] }) : undefined, [catalog, initialEntry]);
	const limit = contextLimitForModel(selectedModel, limits, cliContextWindow);
	const contextLabel = formatContextMeasurement(contextTokens, limit);
	const measuredCacheHitRate = useMemo(() => sessionCacheHitRate({ turns }), [turns]);
	const cacheHitRate = pricing ? measuredCacheHitRate : initialDock?.cacheHitRate ?? measuredCacheHitRate;
	const shownPricing = pricing ?? initialDock?.pricing;
	const turnCount = pricing ? turns.length : initialDock?.turnCount ?? turns.length;
	const { cost = 0, unpriced = turnCount, subscription = 0 } = shownPricing ?? {};
	// Honest cost: show dollars only when at least one turn priced;
	// otherwise "—" (never a fake $0.0000).
	const pricedCount = turnCount - unpriced - subscription;
	const providers = shownPricing?.subscriptionProviders ?? subscriptionLabels(turns.map((turn) => turn.model));
	const cliBilled = !pricing && initialDock ? initialDock.cliBilled : turns.some((turn) => turn.model.startsWith(`${CLAUDE_CODE_PROVIDER}:`) || turn.model.startsWith(`${ANTIGRAVITY_PROVIDER}:`));
	const costLabel = planCostLabel(pricedCount > 0 ? cost : null, cliBilled ? [...providers, "CLI"] : providers);

	return (
		<div className="lh-composer-fit">
			{/* A per-instance length (only numbers, no model text) lets the
			    browser do the first layout and live resize in one CSS pass. */}
			<style>{queries}</style>
		<div className="lh-composer-layout" data-lh-composer-layout={scope}>
		<div
			data-testid="stats-bar"
			// pointer-events-auto: the sticky composer wrapper is pointer-events-none
			// (so its transparent gradient area never blocks scrolling) — this row
			// must re-enable events or every control on it is dead (the model-
			// control wave caught this live: buttons rendered, clicks never landed).
			className="lh-composer-toolbar pointer-events-auto relative flex items-center justify-between gap-3 px-3 pt-2 text-xs text-muted-foreground"
		>
			{/* The summary button + its popover: the popover anchors to this
			    wrapper, CENTERED over the button itself (owner, stats round 2)
			    — not over the whole bar row, which made it line up oddly. The
			    outside-close ref anchors HERE too (owner, round 3): on the whole
			    bar it wrapped the model control, so clicking model/thinking never
			    counted as outside — the asymmetry the owner observed. */}
			{/* The leading slot (2026-10-04): the leftmost control surface —
			    the home composer's mode switch. */}
			{leadingSlot && <div className="lh-composer-leading">{leadingSlot}</div>}
			{/* The left side: the session-data summary — only once a session
			    exists (turns). Pre-chat renders nothing (see the header). */}
			{hasStats && (
			<div ref={barRef} style={{ anchorName }} className="lh-composer-stats">
				<Hint label="Session stats" side="top">
					<button
						type="button"
						onClick={() => setOpen((o) => !o)}
						aria-expanded={open}
						data-testid="stats-summary"
						className="lh-composer-summary tabular-nums transition-colors hover:text-foreground"
					>
						<span className="lh-composer-stats-full">
							<span data-testid="stats-context">{contextLabel}</span>
							<span aria-hidden className="mx-1.5">·</span>
							<span data-testid="stats-cost">{costLabel}</span>
						</span>
						<span className="lh-composer-stats-compact hidden">
							<span aria-hidden>…</span>
							<span className="sr-only">Session stats</span>
						</span>
					</button>
				</Hint>
				{portal && createPortal(
					<div
						ref={panelRef}
						data-testid="stats-detail"
						style={{ positionAnchor: anchorName, zIndex: INTERACTION_LAYER_Z_BASE + popupLayer.order }}
						className="lh-stats-detail mb-1.5 rounded-xl border bg-card p-3 text-xs text-muted-foreground shadow-xl"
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
							{(selectedModel?.startsWith(`${CLAUDE_CODE_PROVIDER}:`) || selectedModel?.startsWith(`${ANTIGRAVITY_PROVIDER}:`)) && (
								<p>Window reported by {selectedModel.startsWith(`${ANTIGRAVITY_PROVIDER}:`) ? "Antigravity" : "Claude Code"}{selectedModel.startsWith(`${CLAUDE_CODE_PROVIDER}:`) ? "; may be lower for auto-compaction." : "."}</p>
							)}
							<div className="flex justify-between gap-2">
								<span>{subscription ? "Usage" : "Total cost"}</span>
								<span className="tabular-nums text-card-foreground">{costLabel}</span>
							</div>
							{cacheHitRate !== null && (
								<div data-testid="stats-cache-hit-rate" className="flex justify-between gap-2">
									<span>Cache hit rate</span>
									<span className="tabular-nums text-card-foreground">{(cacheHitRate * 100).toFixed(1)}%</span>
								</div>
							)}
							{providers.includes("ChatGPT") && <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer" className="underline underline-offset-2">Manage ChatGPT usage</a>}
							{unpriced > 0 && (
								<div className="flex justify-between gap-2">
									<span>Unpriced turns</span>
									<span className="tabular-nums text-card-foreground">{unpriced}</span>
								</div>
							)}
						</div>
						{turns.length > 0 && (
							<>
								<div className="mb-1 mt-2.5 border-t pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
									Turns
								</div>
								<ul className="flex max-h-56 flex-col gap-1 overflow-y-auto">
									{turns.map((turn, i) => {
										const c = pricing?.turnCosts[turn.id] ?? null;
										return (
											<li key={`${turn.messageId}-${i}`} className="flex items-center justify-between gap-2">
												<span className="truncate text-muted-foreground">
													#{i + 1} · {prettyModel(turn.model, true)}
												</span>
												<span className="flex shrink-0 items-center gap-2 tabular-nums text-card-foreground">
													<span className="text-muted-foreground">{turn.steps.length} steps</span>
													<span>{(turn.model.startsWith(`${CLAUDE_CODE_PROVIDER}:`) || turn.model.startsWith(`${ANTIGRAVITY_PROVIDER}:`)) ? "CLI" : subscriptionLabel(turn.model) ?? (c === null ? "—" : formatUsd(c))}</span>
												</span>
											</li>
										);
									})}
								</ul>
							</>
						)}
					</div>,
					portal,
				)}
			</div>
			)}
			{/* Stretch dictation against the picker pair, not the wrapped stats. */}
			<div className="lh-composer-actions">
				{dictationSlot && <div className="lh-composer-dictation">{dictationSlot}</div>}
				<ModelControl chatId={chatId} onModelChange={modelChanged} seed={seed} onFit={updateFit} initialModel={initialDock?.model} />
			</div>
		</div>
		</div>
		</div>
	);
}
