"use client";
/**
 * Fork-owned T3 Code-style 3-pane combined Model + Effort picker.
 *
 * Parity details (matching T3 Code):
 *  - Trigger pill: [ProviderIcon (+ accent badge)] [Short model name] [Effort]
 *  - Narrow left rail: ★ Favorites at top, one icon per provider/account, Settings button at bottom.
 *  - Middle pane: Search models… input + visible models (ordered by custom `modelOrder`,
 *    filtered by `hiddenModels` denylist so new models appear automatically).
 *  - Right pane: Thinking Level column showing which level is Default + ✓ on active level.
 *  - Choosing a model keeps the picker open and moves focus to the effort column so you can
 *    pick a thinking level (or press Esc / click outside to finish); choosing an effort level closes.
 *  - Full 3-column keyboard navigation: ←/→ move between rail ↔ list ↔ effort; ↑/↓ walk active column;
 *    ⌘⇧↑/⌘⇧↓ cycle providers while open; ⌘1–⌘9 jump to favorites while open; Esc closes.
 *  - Responsive: stacks vertically on narrow viewports (< sm).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckIcon, SearchIcon, Settings2Icon, StarIcon } from "lucide-react";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
	fuzzyScore,
	isChatGPTProvider,
	isModelFavorited,
	isModelVisible,
	readCatalogPicker,
	shortModelLabel,
	sortModelsByOrder,
	toggleFavorite,
	type FavoriteModel,
	type ModelCatalogEntry,
} from "@/src/core";
import { captureFocus, focusComposer, focusLost } from "@/components/focus-return";
import { isComposing } from "@/components/ime";
import { useInteractionLayers } from "@/components/interaction-layers";
import { MenuShell } from "@/components/menu-shell";
import { isInputShortcutScopeEligible } from "@/components/plugin-input-focus";
import { ProviderIcon } from "@/components/provider-icon";
import { ChatGPTSpeedIndicator } from "@/components/settings/chatgpt-connection";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { defaultOrderLevel, populateLevel } from "@/components/thinking-default";
import { Hint } from "@/components/ui/hint";
import { prettyModel } from "@/components/usage-format";
import { saveModelPickerPreferences } from "@/components/use-model-picker-config";
import { useSessionModelSettings } from "@/components/use-session-model-settings";

export const T3_EFFORT_LABEL: Record<string, string> = {
	off: "Off",
	minimal: "Minimal",
	low: "Low",
	medium: "Medium",
	high: "High",
	xhigh: "Extra",
	max: "Max",
};

const FAVORITES_TAB = "__favorites__";

function effortDisplay(level: string | undefined): string | undefined {
	if (!level) return undefined;
	return T3_EFFORT_LABEL[level] ?? level;
}

function showEffortInPill(levels: readonly ThinkingLevel[], effectiveLevel: ThinkingLevel | undefined): boolean {
	if (!effectiveLevel || levels.length === 0) return false;
	if (levels.length === 1 && levels[0] === "off") return false;
	return true;
}

function hasSelectableEffort(levels: readonly ThinkingLevel[]): boolean {
	return levels.length > 1 || (levels.length === 1 && levels[0] !== "off");
}

type FocusPane = "rail" | "models" | "thinking";

export function T3ModelControl({
	chatId,
	onModelChange,
}: {
	chatId?: string;
	onModelChange?: (model: string | undefined) => void;
}) {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [activeTab, setActiveTab] = useState<string>(FAVORITES_TAB);
	const [modelIdx, setModelIdx] = useState<number | null>(null);
	const [hoveredModel, setHoveredModel] = useState<ModelCatalogEntry | null>(null);
	const [pickedModel, setPickedModel] = useState<ModelCatalogEntry | null>(null);
	const [focusPane, setFocusPane] = useState<FocusPane>("models");
	const [levelIdx, setLevelIdx] = useState<number>(0);
	const [optimisticFavorites, setOptimisticFavorites] = useState<FavoriteModel[] | null>(null);
	const [favError, setFavError] = useState<string | null>(null);

	const containerRef = useRef<HTMLDivElement>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLUListElement>(null);
	const closeAfterNextSave = useRef(false);
	const interactions = useInteractionLayers();
	const settingsDialog = useSettingsDialog();

	const handleSaved = useCallback(() => {
		if (closeAfterNextSave.current) {
			closeAfterNextSave.current = false;
			setOpen(false);
			setHoveredModel(null);
			setPickedModel(null);
			setFocusPane("models");
		}
	}, []);

	const {
		catalog,
		refresh,
		error,
		setError,
		effectiveId,
		effectiveProvider,
		storedLevel,
		entry,
		levels,
		effectiveLevel,
		apply,
		applyLevel,
	} = useSessionModelSettings({
		chatId,
		onModelChange,
		onSaved: handleSaved,
	});

	// Picker preferences ride on GET /api/models (zero extra requests on page load).
	const pickerPayload = readCatalogPicker(catalog);
	const serverFavorites = useMemo(() => pickerPayload?.favorites ?? [], [pickerPayload?.favorites]);
	const hiddenModels = useMemo(() => pickerPayload?.hiddenModels ?? {}, [pickerPayload?.hiddenModels]);
	const modelOrder = useMemo(() => pickerPayload?.modelOrder ?? {}, [pickerPayload?.modelOrder]);
	const favorites = optimisticFavorites ?? serverFavorites;

	useEffect(() => {
		setOptimisticFavorites(null);
	}, [serverFavorites]);

	const providerMeta = useMemo(() => pickerPayload?.providerMeta ?? {}, [pickerPayload?.providerMeta]);
	const providerMap = useMemo(() => {
		const map = new Map<string, { id: string; label?: string; baseProvider?: string; badge?: string; badgeColor?: string; accountId?: string; keyPresent: boolean }>();
		for (const p of catalog?.providers ?? []) {
			const meta = providerMeta[p.id];
			map.set(p.id, {
				id: p.id,
				keyPresent: p.keyPresent,
				label: meta?.label ?? p.id,
				baseProvider: meta?.baseProvider,
				badge: meta?.badge,
				badgeColor: meta?.badgeColor,
				accountId: meta?.accountId,
			});
		}
		return map;
	}, [catalog?.providers, providerMeta]);

	const allModels = useMemo(() => catalog?.models ?? [], [catalog?.models]);
	const visibleModels = useMemo(
		() => allModels.filter((m) => isModelVisible({ hiddenModels }, m.provider, m.id)),
		[allModels, hiddenModels],
	);

	// Order favorites as saved, keeping currently available models.
	const favoriteEntries = useMemo(() => {
		const byKey = new Map(allModels.map((m) => [`${m.provider}:${m.id}`, m]));
		const out: ModelCatalogEntry[] = [];
		for (const fav of favorites) {
			const match = byKey.get(`${fav.provider}:${fav.id}`);
			if (match) out.push(match);
		}
		return out;
	}, [allModels, favorites]);

	// Left rail provider/account tabs: every available provider with ≥1 visible model (or active).
	const railProviders = useMemo(() => {
		const providersWithVisible = new Set(visibleModels.map((m) => m.provider));
		const ordered: { id: string; label?: string; badge?: string; badgeColor?: string }[] = [];
		const seen = new Set<string>();
		for (const p of catalog?.providers ?? []) {
			if (!providersWithVisible.has(p.id) && p.id !== effectiveProvider) continue;
			if (!p.keyPresent && p.id !== effectiveProvider) continue;
			seen.add(p.id);
			const meta = providerMap.get(p.id);
			ordered.push({ id: p.id, label: meta?.label ?? p.id, badge: meta?.badge, badgeColor: meta?.badgeColor });
		}
		for (const pid of providersWithVisible) {
			if (!seen.has(pid)) {
				seen.add(pid);
				const meta = providerMap.get(pid);
				ordered.push({ id: pid, label: meta?.label ?? pid, badge: meta?.badge, badgeColor: meta?.badgeColor });
			}
		}
		return ordered;
	}, [catalog?.providers, visibleModels, effectiveProvider, providerMap]);

	const allTabs = useMemo(() => [FAVORITES_TAB, ...railProviders.map((p) => p.id)], [railProviders]);
	const activeProviderMeta = effectiveProvider ? providerMap.get(effectiveProvider) : undefined;

	// Focus restoration when closing.
	const returnFocus = useRef<ReturnType<typeof captureFocus>>(null);
	const captureReturn = useCallback(() => {
		if (!document.activeElement?.closest("[data-lh-menu]")) returnFocus.current = captureFocus();
	}, []);
	useEffect(() => {
		if (!open) return;
		return () => {
			if (focusLost() && !returnFocus.current?.(true)) focusComposer();
		};
	}, [open]);

	const closePopover = useCallback(() => {
		closeAfterNextSave.current = false;
		setOpen(false);
		setHoveredModel(null);
		setPickedModel(null);
		setFocusPane("models");
	}, []);

	// Dismiss on pointerdown outside the trigger pill and portaled MenuShell.
	// MenuShell owns the popup interaction layer (and Escape), so we avoid
	// registering a second competing popup layer via usePopoverDismiss (which
	// would sit below MenuShell and fail controller.isElementEligible).
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target;
			if (target instanceof Element && target.closest('[data-testid="model-menu"]')) return;
			if (containerRef.current && containerRef.current.contains(target as Node)) return;
			const menuEl = document.querySelector<HTMLElement>('[data-testid="model-menu"]');
			if (menuEl && !interactions.isElementEligible(menuEl)) return;
			closePopover();
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
		};
	}, [open, closePopover, interactions]);

	const openPicker = useCallback(() => {
		captureReturn();
		closeAfterNextSave.current = false;
		setQuery("");
		setModelIdx(null);
		setHoveredModel(null);
		setPickedModel(null);
		setFocusPane("models");
		setError(null);
		setFavError(null);
		if (favoriteEntries.length > 0) {
			setActiveTab(FAVORITES_TAB);
		} else if (effectiveProvider && railProviders.some((p) => p.id === effectiveProvider)) {
			setActiveTab(effectiveProvider);
		} else {
			setActiveTab(railProviders[0]?.id ?? FAVORITES_TAB);
		}
		setOpen(true);
		refresh();
	}, [captureReturn, effectiveProvider, favoriteEntries.length, railProviders, refresh, setError]);

	useEffect(() => {
		if (open) searchRef.current?.focus();
	}, [open]);

	// ⌘K opens the combined picker.
	useEffect(() => {
		const onOpenPicker = () => {
			if (!isInputShortcutScopeEligible(containerRef.current, interactions)) return;
			openPicker();
		};
		window.addEventListener("lh:kbd-open-model-picker", onOpenPicker);
		return () => window.removeEventListener("lh:kbd-open-model-picker", onOpenPicker);
	}, [interactions, openPicker]);

	// Shift+Tab cycles thinking level on the active model.
	useEffect(() => {
		const onCycleThinking = () => {
			if (!isInputShortcutScopeEligible(containerRef.current, interactions)) return;
			if (levels.length === 0) return;
			const idx = effectiveLevel === undefined ? -1 : levels.indexOf(effectiveLevel);
			const next = levels[(idx + 1) % levels.length];
			if (next === undefined) return;
			applyLevel(next);
		};
		window.addEventListener("lh:kbd-cycle-thinking", onCycleThinking);
		return () => window.removeEventListener("lh:kbd-cycle-thinking", onCycleThinking);
	}, [levels, effectiveLevel, applyLevel, interactions]);

	/**
	 * T3 Code parity: choosing a model applies it immediately, keeps the picker open,
	 * and moves focus to the Thinking Level column (unless the model has no selectable effort levels,
	 * or `closeAfter` is explicitly requested such as when picking an effort level or ⌘1–⌘9 jump).
	 */
	const pickModel = useCallback(
		(m: ModelCatalogEntry, options?: { level?: ThinkingLevel; closeAfter?: boolean }) => {
			const nextLevel = options?.level ?? populateLevel(storedLevel, m.supportedLevels);
			const shouldClose = options?.closeAfter ?? !hasSelectableEffort(m.supportedLevels);
			closeAfterNextSave.current = shouldClose;
			apply(m.provider, m.id, nextLevel);
			if (!shouldClose) {
				setPickedModel(m);
				setHoveredModel(null);
				setFocusPane("thinking");
				const idx = m.supportedLevels.indexOf(nextLevel);
				setLevelIdx(idx >= 0 ? idx : 0);
				searchRef.current?.focus();
			}
		},
		[apply, storedLevel],
	);

	// While open: ⌘1–⌘9 jump to favorites; ⌘⇧↑ / ⌘⇧↓ switch provider tab.
	useEffect(() => {
		if (!open) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
			if (!e.shiftKey && /^[1-9]$/.test(e.key)) {
				const target = favoriteEntries[Number(e.key) - 1];
				if (!target) return;
				e.preventDefault();
				e.stopPropagation();
				pickModel(target, { closeAfter: true });
				return;
			}
			if (e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
				if (allTabs.length <= 1) return;
				e.preventDefault();
				e.stopPropagation();
				const idx = allTabs.indexOf(activeTab);
				const nextIdx =
					e.key === "ArrowDown"
						? (idx + 1) % allTabs.length
						: (idx - 1 + allTabs.length) % allTabs.length;
				setActiveTab(allTabs[nextIdx]!);
				setQuery("");
				setModelIdx(null);
				setHoveredModel(null);
				setPickedModel(null);
				setFocusPane("models");
			}
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [open, favoriteEntries, pickModel, allTabs, activeTab]);

	// Models shown in the middle pane (strictly visible models, custom order respected per provider).
	const displayedList = useMemo(() => {
		const trimmed = query.trim();
		if (trimmed !== "") {
			return visibleModels
				.map((m) => {
					const meta = providerMap.get(m.provider);
					const score = fuzzyScore(trimmed, m.name, m.id, m.provider, meta?.label ?? "");
					return score === null ? null : { m, score };
				})
				.filter((r): r is { m: ModelCatalogEntry; score: number } => r !== null)
				.sort((a, b) => b.score - a.score || a.m.name.localeCompare(b.m.name))
				.map((r) => r.m);
		}
		if (activeTab === FAVORITES_TAB) return favoriteEntries;
		const forProvider = visibleModels.filter((m) => m.provider === activeTab);
		return sortModelsByOrder(forProvider, modelOrder[activeTab]);
	}, [query, visibleModels, providerMap, activeTab, favoriteEntries, modelOrder]);

	useEffect(() => {
		if (modelIdx === null) return;
		listRef.current?.querySelector(`[data-idx="${modelIdx}"]`)?.scrollIntoView({ block: "nearest" });
	}, [modelIdx]);

	// Right pane target model: freshly picked (awaiting effort pick) → keyboard-walked → hovered → active → first listed.
	const walkedModel = modelIdx !== null ? displayedList[modelIdx] ?? null : null;
	const targetModel =
		(focusPane === "thinking" && pickedModel) ||
		walkedModel ||
		hoveredModel ||
		pickedModel ||
		entry ||
		displayedList[0] ||
		null;
	const targetLevels = useMemo(() => targetModel?.supportedLevels ?? [], [targetModel]);
	const targetDefaultLevel = useMemo(
		() => (targetLevels.length > 0 ? defaultOrderLevel(targetLevels) : undefined),
		[targetLevels],
	);
	const targetIsCurrent = Boolean(targetModel && targetModel.id === effectiveId && targetModel.provider === effectiveProvider);
	const targetEffectiveLevel = targetModel
		? targetIsCurrent
			? effectiveLevel
			: populateLevel(storedLevel, targetLevels)
		: undefined;

	const handleToggleFavorite = useCallback(
		(m: ModelCatalogEntry) => {
			const next = toggleFavorite(favorites, m.provider, m.id);
			setOptimisticFavorites(next);
			setFavError(null);
			void saveModelPickerPreferences({ favorites: next }).catch((err: unknown) => {
				setOptimisticFavorites(null);
				setFavError(err instanceof Error ? err.message : "Could not update favorites.");
			});
		},
		[favorites],
	);

	const handlePickLevel = useCallback(
		(level: ThinkingLevel) => {
			if (!targetModel) return;
			if (targetIsCurrent) {
				closeAfterNextSave.current = true;
				applyLevel(level);
			} else {
				pickModel(targetModel, { level, closeAfter: true });
			}
		},
		[targetModel, targetIsCurrent, applyLevel, pickModel],
	);

	const selectTab = useCallback((tabId: string) => {
		setActiveTab(tabId);
		setQuery("");
		setModelIdx(null);
		setHoveredModel(null);
		setPickedModel(null);
	}, []);

	const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
		if (isComposing(e)) return;
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			e.stopPropagation();
			if (focusPane === "rail") {
				if (allTabs.length === 0) return;
				const idx = Math.max(0, allTabs.indexOf(activeTab));
				const nextIdx =
					e.key === "ArrowDown"
						? Math.min(idx + 1, allTabs.length - 1)
						: Math.max(idx - 1, 0);
				selectTab(allTabs[nextIdx]!);
			} else if (focusPane === "thinking") {
				if (targetLevels.length === 0) return;
				setLevelIdx((i) =>
					e.key === "ArrowDown" ? Math.min(i + 1, targetLevels.length - 1) : Math.max(i - 1, 0),
				);
			} else {
				if (displayedList.length === 0) return;
				setPickedModel(null);
				setModelIdx((i) =>
					e.key === "ArrowDown"
						? Math.min((i ?? -1) + 1, displayedList.length - 1)
						: Math.max((i ?? displayedList.length) - 1, 0),
				);
			}
			return;
		}
		if (e.key === "ArrowRight") {
			const input = e.currentTarget;
			if (focusPane === "rail") {
				e.preventDefault();
				e.stopPropagation();
				setFocusPane("models");
				if (displayedList.length > 0 && modelIdx === null) setModelIdx(0);
			} else if (focusPane === "models" && targetLevels.length > 0 && input.selectionStart === input.value.length) {
				e.preventDefault();
				e.stopPropagation();
				setFocusPane("thinking");
				const currentIdx = targetEffectiveLevel ? targetLevels.indexOf(targetEffectiveLevel) : 0;
				setLevelIdx(currentIdx >= 0 ? currentIdx : 0);
			}
			return;
		}
		if (e.key === "ArrowLeft") {
			const input = e.currentTarget;
			if (focusPane === "thinking") {
				e.preventDefault();
				e.stopPropagation();
				setFocusPane("models");
			} else if (focusPane === "models" && input.selectionStart === 0 && input.selectionEnd === 0) {
				e.preventDefault();
				e.stopPropagation();
				setFocusPane("rail");
			}
			return;
		}
		if (e.key === "Enter") {
			if (focusPane === "rail") {
				e.preventDefault();
				e.stopPropagation();
				setFocusPane("models");
				if (displayedList.length > 0) setModelIdx(0);
			} else if (focusPane === "thinking") {
				const chosen = targetLevels[levelIdx];
				if (chosen) {
					e.preventDefault();
					e.stopPropagation();
					handlePickLevel(chosen);
				}
			} else {
				const chosen = displayedList[modelIdx ?? 0];
				if (chosen) {
					e.preventDefault();
					e.stopPropagation();
					pickModel(chosen);
				}
			}
		}
	};

	const pillModelText = effectiveId
		? entry
			? shortModelLabel(effectiveId, entry.name)
			: prettyModel(effectiveId)
		: "—";
	const pillEffortText = showEffortInPill(levels, effectiveLevel) ? effortDisplay(effectiveLevel) : undefined;
	const tooltipLabel = effectiveId
		? `${activeProviderMeta?.label ?? effectiveProvider ?? ""}${effectiveProvider ? " · " : ""}${effectiveId}${pillEffortText ? ` · ${pillEffortText}` : ""}`
		: "Model selector";

	const isSearching = query.trim() !== "";

	return (
		<div
			ref={containerRef}
			className="relative ml-auto flex min-w-0 max-w-full shrink-0 flex-wrap items-center justify-end gap-1.5"
			data-testid="model-control"
		>
			{isChatGPTProvider(effectiveProvider) && (
				<ChatGPTSpeedIndicator
					modelId={effectiveId}
					onOpenMenu={closePopover}
					otherMenuOpen={open}
				/>
			)}

			<Hint label={tooltipLabel} action="open-model-picker" side="bottom">
				<button
					type="button"
					data-testid="stats-model"
					onClick={() => (open ? closePopover() : openPicker())}
					aria-expanded={open}
					className="flex h-7 max-w-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border bg-card/85 px-2.5 shadow-lg backdrop-blur transition-colors hover:border-border hover:bg-muted"
				>
					{effectiveProvider && (
						<ProviderIcon
							provider={effectiveProvider}
							badge={activeProviderMeta?.badge}
							badgeColor={activeProviderMeta?.badgeColor}
							size="sm"
						/>
					)}
					<span className="truncate text-card-foreground">{pillModelText}</span>
					{pillEffortText && (
						<span data-testid="stats-thinking" className="text-muted-foreground">
							{pillEffortText}
						</span>
					)}
				</button>
			</Hint>

			{open && (
				<MenuShell
					anchorRef={containerRef}
					testid="model-menu"
					onClose={() => {
						closePopover();
						return "closed";
					}}
					preferredSide="up"
					menuClass="flex w-[34rem] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-xl border bg-card text-xs shadow-xl"
				>
					{(error || favError) && (
						<div role="alert" className="border-b border-border/60 px-3 py-1.5 text-destructive">
							{error ?? favError}
						</div>
					)}
					<div className="flex flex-col sm:min-h-[16rem] sm:max-h-[22rem] sm:flex-row">
						{/* Narrow left rail (horizontal bar on narrow screens) */}
						<div
							role="tablist"
							aria-label="Model providers"
							data-testid="picker-provider-rail"
							data-focused-pane={focusPane === "rail" ? "true" : undefined}
							className={`flex shrink-0 flex-row items-center gap-1 border-b border-border/70 px-2 py-1.5 sm:w-11 sm:flex-col sm:border-r sm:border-b-0 sm:px-0 sm:py-2 ${
								focusPane === "rail" ? "bg-muted/30" : ""
							}`}
						>
							<button
								type="button"
								role="tab"
								aria-selected={!isSearching && activeTab === FAVORITES_TAB}
								data-testid="picker-tab-favorites"
								title="Favorites"
								onClick={() => {
									selectTab(FAVORITES_TAB);
									setFocusPane("models");
									searchRef.current?.focus();
								}}
								className={`relative flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-muted ${
									!isSearching && activeTab === FAVORITES_TAB
										? focusPane === "rail"
											? "bg-accent/60 text-foreground ring-1 ring-inset ring-border"
											: "bg-muted/70 text-foreground"
										: "text-muted-foreground"
								}`}
							>
								<StarIcon
									className={`size-4 ${!isSearching && activeTab === FAVORITES_TAB ? "fill-current" : ""}`}
								/>
								{!isSearching && activeTab === FAVORITES_TAB && (
									<span
										aria-hidden="true"
										className="hidden sm:block absolute -right-[5px] top-1.5 bottom-1.5 w-[2.5px] rounded-full bg-primary"
									/>
								)}
							</button>

							<div className="hidden sm:block my-0.5 h-px w-6 bg-border/60" />

							<div className="flex flex-1 flex-row items-center gap-1 overflow-x-auto sm:flex-col sm:overflow-y-auto sm:overflow-x-hidden sm:px-1">
								{railProviders.map((provider) => {
									const selected = !isSearching && activeTab === provider.id;
									return (
										<button
											key={provider.id}
											type="button"
											role="tab"
											aria-selected={selected}
											data-testid={`picker-tab-${provider.id}`}
											title={provider.label ?? provider.id}
											onClick={() => {
												selectTab(provider.id);
												setFocusPane("models");
												searchRef.current?.focus();
											}}
											className={`relative flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-muted ${
												selected
													? focusPane === "rail"
														? "bg-accent/60 text-foreground ring-1 ring-inset ring-border"
														: "bg-muted/70 text-foreground"
													: "text-muted-foreground hover:text-foreground"
											}`}
										>
											<ProviderIcon
												provider={provider.id}
												badge={provider.badge}
												badgeColor={provider.badgeColor}
												size="md"
											/>
											{selected && (
												<span
													aria-hidden="true"
													className="hidden sm:block absolute -right-[5px] top-1.5 bottom-1.5 w-[2.5px] rounded-full bg-primary"
												/>
											)}
										</button>
									);
								})}
							</div>

							<button
								type="button"
								data-testid="picker-open-settings"
								title="Manage providers, accounts & visible models in Settings"
								onClick={() => {
									closePopover();
									settingsDialog.open("keys");
								}}
								className="ml-auto flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:mt-1 sm:ml-0"
							>
								<Settings2Icon className="size-3.5" />
							</button>
						</div>

						{/* Middle pane: Search bar + model list */}
						<div className="flex min-w-0 flex-1 flex-col border-b border-border/70 sm:border-r sm:border-b-0">
							<div className="px-3 pt-2.5 pb-1.5">
								<div className="flex items-center gap-2 border-b border-border pb-1.5 focus-within:border-primary">
									<SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
									<input
										ref={searchRef}
										data-testid="model-search"
										value={query}
										onChange={(e) => {
											setQuery(e.target.value);
											setModelIdx(null);
											setPickedModel(null);
											setFocusPane("models");
										}}
										onKeyDown={handleKeyDown}
										placeholder="Search models..."
										className="w-full min-w-0 bg-transparent font-ui text-xs text-foreground outline-none placeholder:text-muted-foreground/70"
									/>
								</div>
							</div>

							{!catalog ? (
								<div className="px-3 py-6 text-center text-muted-foreground">Loading models…</div>
							) : allModels.length === 0 ? (
								<div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-6 text-center text-muted-foreground">
									<span>No models available.</span>
									<button
										type="button"
										onClick={() => {
											closePopover();
											settingsDialog.open("keys");
										}}
										className="text-foreground underline underline-offset-2 hover:text-primary"
									>
										Configure providers in Settings →
									</button>
								</div>
							) : displayedList.length === 0 ? (
								<div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-6 text-center text-muted-foreground">
									{isSearching ? (
										<span>No visible models match “{query.trim()}”.</span>
									) : activeTab === FAVORITES_TAB ? (
										<>
											<span>No favorites yet</span>
											<span className="text-[11px] text-muted-foreground/80">
												Pick a provider on the left and star models to pin them here.
											</span>
										</>
									) : (
										<span>All models for this account are hidden.</span>
									)}
									<button
										type="button"
										onClick={() => {
											closePopover();
											settingsDialog.open("keys");
										}}
										className="text-[11px] text-foreground underline underline-offset-2 hover:text-primary"
									>
										Manage models in Settings →
									</button>
								</div>
							) : (
								<ul
									ref={listRef}
									data-testid="model-list"
									className="flex max-h-56 flex-1 flex-col gap-0.5 overflow-y-auto px-1.5 pb-2 sm:max-h-none"
								>
									{displayedList.map((m, index) => {
										const isCurrent = m.id === effectiveId && m.provider === effectiveProvider;
										const isWalked = focusPane === "models" && index === modelIdx;
										const fav = isModelFavorited({ favorites }, m.provider, m.id);
										const meta = providerMap.get(m.provider);
										const showShortcut = !isSearching && activeTab === FAVORITES_TAB && index < 9;
										return (
											<li key={`${m.provider}/${m.id}`} className="group flex items-center">
												<div
													role="option"
													aria-selected={isCurrent}
													data-idx={index}
													data-testid={`model-option-${m.provider.replace(/[^a-z0-9-]/gi, "_")}-${m.id.replace(/[^a-z0-9-]/gi, "_")}`}
													onMouseEnter={() => {
														if (focusPane !== "thinking") setHoveredModel(m);
													}}
													onClick={() => pickModel(m)}
													className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted ${
														isWalked ? "bg-accent/50 ring-1 ring-inset ring-border" : isCurrent ? "bg-muted/60" : ""
													}`}
												>
													<ProviderIcon
														provider={m.provider}
														badge={meta?.badge}
														badgeColor={meta?.badgeColor}
														size="sm"
													/>
													<span
														className="min-w-0 flex-1 truncate text-card-foreground"
														title={`${meta?.label ?? m.provider} · ${m.id}`}
													>
														{m.name}
													</span>
													{isCurrent && (
														<CheckIcon
															aria-hidden="true"
															className="size-3.5 shrink-0 text-muted-foreground"
														/>
													)}
													{showShortcut && (
														<kbd className="shrink-0 rounded border border-border/80 bg-muted/60 px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground group-hover:hidden">
															⌘{index + 1}
														</kbd>
													)}
													<button
														type="button"
														aria-label={fav ? "Remove from favorites" : "Add to favorites"}
														title={fav ? "Remove from favorites" : "Add to favorites"}
														data-testid={`favorite-toggle-${m.provider.replace(/[^a-z0-9-]/gi, "_")}-${m.id.replace(/[^a-z0-9-]/gi, "_")}`}
														onClick={(e) => {
															e.stopPropagation();
															handleToggleFavorite(m);
														}}
														className={`shrink-0 rounded p-0.5 transition-opacity hover:bg-background/60 ${
															showShortcut
																? "hidden group-hover:inline-flex text-amber-400"
																: fav
																	? "inline-flex text-amber-400"
																	: "inline-flex text-muted-foreground opacity-0 group-hover:opacity-100 focus:opacity-100"
														}`}
													>
														<StarIcon className={`size-3.5 ${fav ? "fill-current" : ""}`} />
													</button>
												</div>
											</li>
										);
									})}
								</ul>
							)}
						</div>

						{/* Right pane: Thinking Level */}
						<div
							data-focused-pane={focusPane === "thinking" ? "true" : undefined}
							className={`flex shrink-0 flex-col sm:w-48 ${focusPane === "thinking" ? "bg-muted/20" : ""}`}
						>
							<div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2.5">
								<span className="text-muted-foreground">Thinking Level</span>
								{targetModel && (
									<span className="truncate text-[11px] text-muted-foreground/80" title={targetModel.name}>
										{shortModelLabel(targetModel.id, targetModel.name)}
									</span>
								)}
							</div>
							<div
								data-testid="thinking-menu"
								className="flex flex-1 flex-col gap-0.5 overflow-y-auto p-1.5"
							>
								{!catalog ? (
									<div className="px-2 py-3 text-center text-muted-foreground">Loading…</div>
								) : !targetModel || targetLevels.length === 0 ? (
									<div className="px-2 py-3 text-center text-muted-foreground">
										{targetModel ? "No thinking levels" : "Pick a model"}
									</div>
								) : (
									targetLevels.map((level, i) => {
										const isActiveLevel = targetEffectiveLevel === level;
										const isDefaultLevel = level === targetDefaultLevel;
										const isWalked = focusPane === "thinking" && i === levelIdx;
										return (
											<button
												key={level}
												type="button"
												data-testid={`thinking-option-${level}`}
												onClick={() => handlePickLevel(level)}
												className={`flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted ${
													isWalked
														? "bg-accent/50 ring-1 ring-inset ring-border text-card-foreground"
														: isActiveLevel
															? "bg-muted/60 text-card-foreground"
															: "text-card-foreground"
												}`}
											>
												<span className="flex min-w-0 items-center gap-1.5">
													<span>{effortDisplay(level)}</span>
													{isDefaultLevel && (
														<span
															data-testid={`thinking-default-${level}`}
															className="text-[10px] text-muted-foreground/80"
														>
															Default
														</span>
													)}
												</span>
												{isActiveLevel && (
													<CheckIcon
														aria-hidden="true"
														className={`size-3.5 shrink-0 ${targetIsCurrent ? "text-foreground" : "text-muted-foreground/60"}`}
													/>
												)}
											</button>
										);
									})
								)}
							</div>
						</div>
					</div>
				</MenuShell>
			)}
		</div>
	);
}
