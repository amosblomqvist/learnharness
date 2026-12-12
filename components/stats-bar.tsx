"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ANTIGRAVITY_MINIMUM_ACCOUNT_STATUS_CLI_VERSION, ANTIGRAVITY_PROVIDER, type AntigravityStatus, contextWindowForModel, CLAUDE_CODE_PROVIDER, sessionCacheHitRate, subscriptionLabels, subscriptionLabel, type cliContextWindowOf, type SessionPricing, type TurnUsage } from "@/src/core";
import { ANTIGRAVITY_USAGE_PLACEHOLDER, antigravityUsageParts, formatTokens, formatUsd, planCostLabel, prettyModel, cliUsageLabel } from "@/components/usage-format";
import { ModelControl, catalogLimits, useModelCatalog } from "@/components/model-picker";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";
import { useInteractionLayers } from "@/components/interaction-layers";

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
	return contextWindowForModel(model, limits?.get(model), cliWindow) ?? null;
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
	dictationSlot,
	chatId,
	leadingSlot,
	onModelChange,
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
	const [selectedModel, setSelectedModel] = useState<string | undefined>();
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
	const limits = useMemo(() => (catalog ? catalogLimits(catalog) : undefined), [catalog]);
	const limit = contextLimitForModel(selectedModel, limits, cliContextWindow);
	const contextLabel = formatContextMeasurement(contextTokens, limit);
	const cacheHitRate = useMemo(() => sessionCacheHitRate({ turns }), [turns]);
	const { cost = 0, unpriced = turns.length, subscription = 0 } = pricing ?? {};
	// Honest cost: show dollars only when at least one turn priced;
	// otherwise "—" (never a fake $0.0000).
	const pricedCount = turns.length - unpriced - subscription;
	const providers = pricing?.subscriptionProviders ?? subscriptionLabels(turns.map((turn) => turn.model));
	const cliProviders = turns.map((turn) => cliUsageLabel(turn.model)).filter((label) => label !== undefined);
	const costLabel = planCostLabel(pricedCount > 0 ? cost : null, [...providers, ...cliProviders]);
	// Antigravity quota: each open reads the app-wide server cache, which re-reads the
	// CLI only when older than 5 minutes ("stale"), showing only the shared quota
	// group the CLI lists for the selected model's display name.
	const antigravityModel = selectedModel?.startsWith(`${ANTIGRAVITY_PROVIDER}:`) ? selectedModel : undefined;
	const [usageRequest, setUsageRequest] = useState(0);
	const [usageResult, setUsageResult] = useState<{ request: number; model: string; status: Pick<AntigravityStatus, "usage" | "usageUnavailableReason"> | null }>();
	useEffect(() => {
		if (!usageRequest || !antigravityModel) return;
		const controller = new AbortController();
		fetch("/api/antigravity", {
			cache: "no-store",
			signal: controller.signal,
			headers: { "x-learnharness-antigravity": "1", "x-learnharness-antigravity-refresh": "stale" },
		})
			.then(async (response) => {
				if (!response.ok) return null;
				const { usage, usageUnavailableReason } = (await response.json()) as AntigravityStatus;
				return { usage, usageUnavailableReason };
			})
			.catch(() => null)
			.then((status) => { if (!controller.signal.aborted) setUsageResult({ request: usageRequest, model: antigravityModel, status }); });
		return () => controller.abort();
	}, [usageRequest, antigravityModel]);
	const antigravityModelName = antigravityModel && catalog?.models.find((m) => `${m.provider}:${m.id}` === antigravityModel)?.name;
	const currentUsage = usageResult?.request === usageRequest && usageResult.model === antigravityModel ? usageResult : undefined;
	const checkingUsage = usageRequest > 0 && !currentUsage;
	const quotaGroup = currentUsage?.status?.usage?.find((group) => antigravityModelName && group.models.includes(antigravityModelName));
	const antigravityUsage = antigravityUsageParts(quotaGroup?.buckets ?? [])
		.map((part) => `${part.label} ${part.percent}`).join(" · ");
	const usageLabel = checkingUsage ? "Checking"
		: currentUsage?.status?.usageUnavailableReason === "cli-version" ? `Requires CLI ${ANTIGRAVITY_MINIMUM_ACCOUNT_STATUS_CLI_VERSION}+`
			: antigravityUsage || (quotaGroup ? "Unavailable" : ANTIGRAVITY_USAGE_PLACEHOLDER);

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
			<div ref={barRef} style={{ anchorName }}>
				{/* No tooltip — the numbers describe themselves and the popover
			    speaks on click (owner, subtlety round 2026-09-25). */}
			<button
				type="button"
				onClick={() => {
					if (!open) setUsageRequest((request) => request + 1);
					setOpen(!open);
				}}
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
							{selectedModel?.startsWith(`${CLAUDE_CODE_PROVIDER}:`) && (
								<p>Window reported by Claude Code; may be lower for auto-compaction.</p>
							)}
							{antigravityModel && (
								<p>Window reported by Antigravity.</p>
							)}
							<div className="flex justify-between gap-2">
								<span>{subscription > 0 || (pricedCount === 0 && (providers.length > 0 || cliProviders.length > 0)) ? "Usage" : "Total cost"}</span>
								<span className="tabular-nums text-card-foreground">{costLabel}</span>
							</div>
							{antigravityModel && (
								<div data-testid="stats-antigravity-usage" className="flex justify-between gap-2">
									<span>Remaining usage</span>
									<span className={`tabular-nums ${antigravityUsage ? "text-card-foreground" : "text-muted-foreground"}`}>{usageLabel}</span>
								</div>
							)}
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
													<span>{cliUsageLabel(turn.model) ?? subscriptionLabel(turn.model) ?? (c === null ? "—" : formatUsd(c))}</span>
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
			{/* The middle slot: dictation (owner, 2026-09-17). flex-1 lets the
			    meter expand into the row's free width; justify-center keeps the
			    lone idle mic button visually centered. */}
			{dictationSlot && (
				<div className="flex min-w-0 flex-1 items-center justify-center">{dictationSlot}</div>
			)}
			{/* The model + thinking control — one controller for the conversation
			    agents (prober/teacher); the record's `turns` above still folds
			    the ACTUAL models billed, regardless of what the picker says. */}
			<ModelControl chatId={chatId} onModelChange={modelChanged} />
		</div>
	);
}
