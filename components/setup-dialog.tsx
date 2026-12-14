"use client";
/** The composer preserves its draft throughout setup. Connecting a
 * provider enables Next (or Done if the slots are already saved), but
 * never advances setup or sends the draft. Model choices are explicit. */

import { useEffect, useRef, useState } from "react";
import { SetupDialogBody, SetupDialogFooter, SetupDialogFrame } from "@/components/setup-dialog-frame";
import { useInteractionLayers } from "@/components/interaction-layers";
import { CLAUDE_CODE_PROVIDER, CUSTOM_PROVIDER, type ModelCatalogEntry, type ModelCatalogHttpResponse, type ModelSlotName, type ModelsSettings } from "@/src/core";
import { prettyModel } from "@/components/usage-format";
import { ModelMenuList } from "@/components/settings/model-menu";
import { MenuShell } from "@/components/menu-shell";
import { notifySettingsSaved } from "@/components/settings-signal";
import { useModelCatalog } from "@/components/model-catalog";
import { savedSlotsConfigured } from "@/components/setup-cta";
import { Hint } from "@/components/ui/hint";
import { ProviderSections } from "@/components/settings/keys-section";
import { ChatGPTBackgroundAccess } from "@/components/settings/chatgpt-connection";
import { NativeSubscriptionBackgroundAccess } from "@/components/settings/subscription-connections";
import { defaultOrderLevel, populateLevel, THINKING_LABEL } from "@/components/thinking-default";
import { ThinkingMenuList } from "@/components/settings/model-menu";
import { useT } from "@/components/i18n";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

/** EN mirror of every setupDialog.* catalog key this file renders —
 *  byte-identical to messages/en.json (drift-guard pinned). The punctuation
 *  keys (noModel/noLevel) carry the U+2014 em-dash and U+2026 ellipsis the
 *  triggers show for an empty model / unset level. */
export const SETUP_DIALOG_EN: Record<string, string> = {
	"setupDialog.titleProviders": "Set up your providers",
	"setupDialog.saveFailedTryAgain": "Save failed. Check your connection and try again.",
	"setupDialog.saveFailedDetail": "Save failed: {detail}",
	"setupDialog.retry": "Retry",
	"setupDialog.loading": "Loading models\u2026",
	"setupDialog.done": "Done",
	"setupDialog.next": "Next",
	"setupDialog.pickersIntro": "Pick the model for each tier. All three are required before chats can start.",
	"setupDialog.needed": "needed",
	"setupDialog.pickModel": "Pick a model\u2026",
	"setupDialog.noVisionModels": "No image-capable models. Add a provider key with access to a vision model.",
	"setupDialog.noModel": "\u2014",
	"setupDialog.noLevel": "\u2026",
	"setupDialog.saving": "Saving\u2026",
	"setupDialog.saveModels": "Save models",
	"setupDialog.rosterStrong": "Prober, teacher",
	"setupDialog.rosterCheap": "Researcher, demo builder, extractor, auditor",
	"setupDialog.rosterVision": "Visual maker + PDF reader",
};

/** The pickers' slot identity — catalog KEYS, not literals (the i18n
 *  wave): the labels reuse the Agent section's slot labels (EN-byte-
 *  identical), and the rosters are the setup-dialog's OWN role-list
 *  wording — it diverges from the Agent section's rosters, so it keeps
 *  its own setupDialog.roster* keys (EN-byte-identical to the pre-i18n
 *  strings; the wording drift is flagged at the final RU review). */
const SLOT_META: Record<ModelSlotName, { labelKey: string; rosterKey: string }> = {
	strong: { labelKey: "settings.agent.slots.strong", rosterKey: "setupDialog.rosterStrong" },
	cheap: { labelKey: "settings.agent.slots.cheap", rosterKey: "setupDialog.rosterCheap" },
	vision: { labelKey: "settings.agent.slots.vision", rosterKey: "setupDialog.rosterVision" },
};
const SLOT_ORDER: readonly ModelSlotName[] = ["strong", "cheap", "vision"];

/** The GET /api/models response fields the flow consumes. */
interface ModelsBody {
	models: ModelCatalogEntry[];
	/** The three tiers' RESOLVED pins (BYOK: NULL per unset tier) — the
	 *  PREFILL + "needed" marks (owner, 2026-09-22): pinned tiers open
	 *  with their pick, unpinned tiers carry the mark. */
	slots?: Record<ModelSlotName, { model: { provider: string; id: string }; thinkingLevel?: ThinkingLevel } | null>;
}

function hasConnectedModels(catalog: ModelCatalogHttpResponse | undefined, allowClaude: boolean): boolean {
	return !!catalog?.providers.some(provider => provider.keyPresent &&
		(allowClaude || provider.id !== CLAUDE_CODE_PROVIDER) && catalog.models.some(model => model.provider === provider.id));
}

type ModelSelection = Pick<ModelCatalogEntry, "provider" | "id">;

/** Saved identity is independent of selectable metadata. A disconnected
 * pin still prefills; only the menu is restricted to the live catalog. */
export function prefillFromSlots(
	models: ModelCatalogEntry[],
	slots: Record<ModelSlotName, { model: { provider: string; id: string } } | null> | undefined,
): Partial<Record<ModelSlotName, ModelSelection>> {
	const pre: Partial<Record<ModelSlotName, ModelSelection>> = {};
	for (const slot of SLOT_ORDER) {
		const pin = slots?.[slot];
		const entry = pin?.model
			? models.find((m) => m.provider === pin.model!.provider && m.id === pin.model!.id)
			: undefined;
		if (pin?.model) pre[slot] = entry ?? pin.model;
	}
	return pre;
}

/** Level prefill (chunk 2): a pinned tier opens with its STORED level
 *  as-is (Save clamps server-side if the ladder lapsed), else the
 *  ordering's level for that model — the level a fresh pick would
 *  populate (owner: the ordering's only purpose is first assignment).
 *  Exported pure for tests. */
export function prefillLevelFromPin(
	entry: ModelCatalogEntry,
	pin: { thinkingLevel?: ThinkingLevel } | null | undefined,
): ThinkingLevel {
	return populateLevel(pin?.thinkingLevel, entry.supportedLevels);
}

function prefillLevels(body: ModelsBody | undefined): Partial<Record<ModelSlotName, ThinkingLevel>> {
	const levels: Partial<Record<ModelSlotName, ThinkingLevel>> = {};
	for (const slot of SLOT_ORDER) {
		const pin = body?.slots?.[slot];
		const entry = body?.models.find((m) => m.provider === pin?.model.provider && m.id === pin.model.id);
		if (pin?.thinkingLevel !== undefined) levels[slot] = pin.thinkingLevel;
		else if (entry) levels[slot] = prefillLevelFromPin(entry, pin);
	}
	return levels;
}

interface SetupDialogProps {
	open: boolean;
	onClose: () => void;
	/** Saving never sends the caller's draft. */
	onDone: (models: ModelsSettings) => void;
	returnFocusFallback?: HTMLElement;
}

export function SetupDialog(props: SetupDialogProps) {
	// An open owns its draft. Mount-time cache seeding avoids a key-screen
	// first frame, and reopening cannot reuse a previous open's edits.
	return props.open ? <OpenSetupDialog {...props} /> : null;
}

function OpenSetupDialog({ onClose, onDone, returnFocusFallback }: SetupDialogProps) {
	const t = useT();
	const controller = useInteractionLayers();
	const { catalog, failed, refresh } = useModelCatalog();
	const catalogFailure = failed
		? t("settings.agent.catalogLoadError")
		: catalog?.providers.find((provider) => provider.catalogError)?.catalogError;
	const [onProviderScreen, setOnProviderScreen] = useState(false);
	const [lastConfigured, setLastConfigured] = useState(() => savedSlotsConfigured(catalog?.slots));
	const [claudeReady, setClaudeReady] = useState(false);
	const handledClaudeCheck = useRef(false);
	const [picked, setPicked] = useState(() => prefillFromSlots(catalog?.models ?? [], catalog?.slots));
	const [levels, setLevels] = useState(() => prefillLevels(catalog));
	const editedSlots = useRef(new Set<ModelSlotName>());
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [openMenu, setOpenMenu] = useState<{ slot: ModelSlotName; kind: "model" | "thinking" } | null>(null);

	useEffect(() => {
		if (!catalog) return;
		setLastConfigured(savedSlotsConfigured(catalog.slots));
		const pre = prefillFromSlots(catalog.models, catalog.slots);
		const preLevels = prefillLevels(catalog);
		// Fresh metadata is always used, but a response cannot reset an
		// edited slot, including a level chosen while the request was pending.
		setPicked((prev) => {
			const next = { ...prev };
			for (const slot of SLOT_ORDER) if (!editedSlots.current.has(slot)) {
				if (pre[slot]) next[slot] = pre[slot]; else delete next[slot];
			}
			return next;
		});
		setLevels((prev) => {
			const next = { ...prev };
			for (const slot of SLOT_ORDER) if (!editedSlots.current.has(slot)) {
				if (preLevels[slot] !== undefined) next[slot] = preLevels[slot]; else delete next[slot];
			}
			return next;
		});
	}, [catalog]);

	useEffect(() => {
		if (!claudeReady) { handledClaudeCheck.current = false; return; }
		if (!catalog || handledClaudeCheck.current) return;
		// Check again can find an installation the last catalog read missed.
		// Handle each passing check only once, even if the refresh still omits it.
		handledClaudeCheck.current = true;
		if (!catalog.providers.some(provider => provider.id === CLAUDE_CODE_PROVIDER && provider.keyPresent)) refresh();
	}, [catalog, claudeReady, refresh]);

	const hasModels = hasConnectedModels(catalog, true);
	const needProvider = !!catalog && !catalog.antigravityDiscoveryNeeded && !hasModels;
	const stage = onProviderScreen || needProvider ? "providers" : hasModels ? "pickers" : "loading";
	// Once shown, the provider screen remains mounted across catalog reads,
	// disconnects and reconnects. Only its confirmation can leave it.
	if (needProvider && !onProviderScreen) setOnProviderScreen(true);
	if (stage !== "pickers" && openMenu !== null) setOpenMenu(null);
	const alreadyConfigured = catalog ? savedSlotsConfigured(catalog.slots) : lastConfigured;
	const canContinue = !failed && hasConnectedModels(catalog, claudeReady);
	const title = stage === "providers" ? t("setupDialog.titleProviders") : t("setupCta.setupYourModels");

	function closeMenu(restoreFocus: boolean) {
		const trigger = controller.getTopLayer()?.anchorRef?.current ?? null;
		setOpenMenu(null);
		if (restoreFocus && controller.isPopupOrigin(trigger)) trigger!.focus();
	}

	// Keep setup's existing outside-pointer policy; MenuShell and HostDialog
	// own leaf-first Escape, including while a connection dialog covers setup.
	useEffect(() => {
		const onPointerDown = (e: PointerEvent) => {
			if (!(e.target instanceof Element)) return;
			const t = e.target;
			if (openMenu === null) return;
			const popup = controller.getTopLayer();
			const trigger = popup?.anchorRef?.current;
			const triggerTestid = openMenu.kind === "model" ? `setup-trigger-${openMenu.slot}` : `setup-thinking-${openMenu.slot}`;
			if (!popup || trigger?.dataset.testid !== triggerTestid || !controller.isElementEligible(popup.rootRef.current)) return;
			if (popup.rootRef.current?.contains(t) || trigger.contains(t)) return;
			setOpenMenu(null);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [controller, openMenu]);

	const allPicked = SLOT_ORDER.every((s) => picked[s]);

	async function save() {
		if (!allPicked || saving) return;
		setSaving(true);
		setError(null);
		const models: ModelsSettings = {};
		for (const slot of SLOT_ORDER) {
			const level = levels[slot];
			models[slot] = {
				// Advanced controls stay out of setup; never erase their saved choice.
				...(catalog?.slots[slot]?.cacheRetention !== undefined ? { cacheRetention: catalog.slots[slot]!.cacheRetention } : {}),
				model: { provider: picked[slot]!.provider, id: picked[slot]!.id },
				...(level ? { thinkingLevel: level } : {}),
			};
		}
		const res = await fetch("/api/settings/models", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(models),
		}).catch(() => null);
		if (!res || !res.ok) {
			setSaving(false);
			setError(res ? t("setupDialog.saveFailedDetail", { detail: (await res.json().catch(() => ({}))).error ?? res.status }) : t("setupDialog.saveFailedTryAgain"));
			return;
		}
		notifySettingsSaved("models");
		onDone(models);
	}

	return <SetupDialogFrame title={title} testid="setup-dialog" onClose={onClose} returnFocusFallback={returnFocusFallback} cycleControls>
			<SetupDialogBody key={stage}>
				{catalogFailure && (
					<p role="alert" data-testid="setup-catalog-error" className="mb-3 text-sm text-foreground">
						{catalogFailure} <button type="button" data-testid="setup-retry" className="underline" onClick={refresh}>{t("setupDialog.retry")}</button>
					</p>
				)}
				{stage === "loading" ? (
					!failed && <p data-testid="setup-stage-loading" role="status" className="text-xs text-muted-foreground">{t("setupDialog.loading")}</p>
				) : stage === "providers" ? (
					<div data-testid="setup-stage-keys"><ProviderSections setup onClaudeReady={setClaudeReady} /></div>
				) : (
					<div className="flex flex-col gap-4" data-testid="setup-stage-pickers">
						<p className="text-xs text-muted-foreground">
							{t("setupDialog.pickersIntro")}
						</p>
						{SLOT_ORDER.map((slot) => {
							const entry = picked[slot];
							const level = levels[slot];
							const metadata = catalog?.models.find((m) => m.id === entry?.id && m.provider === entry.provider);
							// Unavailable metadata cannot erase or clamp a saved preference.
							const levelsForEntry = metadata?.supportedLevels ?? (entry ? Object.keys(THINKING_LABEL) : []);
							const available = catalog?.models ?? (failed ? [] : undefined);
							const slotCatalog = slot === "vision"
								? available?.filter((m) => m.input.includes("image") || m.provider === CUSTOM_PROVIDER.id)
								: available;
							return (
								<div key={slot} data-testid={`setup-slot-${slot}`} className="flex flex-col gap-1.5">
									<span className="flex items-center gap-1.5">
										<span className="font-ui text-sm text-foreground">{t(SLOT_META[slot].labelKey)}</span>
										{!catalog?.slots?.[slot]?.model && !picked[slot] && (
											<span
												data-testid={`setup-needed-${slot}`}
												className="rounded-sm border border-border px-1 py-0.5 text-[10px] font-normal tracking-wide text-muted-foreground"
											>
												{t("setupDialog.needed")}
											</span>
										)}
									</span>
									<span className="text-xs text-muted-foreground/70">{t(SLOT_META[slot].rosterKey)}</span>
									{slot !== "strong" && <><ChatGPTBackgroundAccess provider={entry?.provider} /><NativeSubscriptionBackgroundAccess provider={entry?.provider} /></>}
									<div className="flex items-center gap-2">
										<div className="relative min-w-0 flex-1">
											<Hint label={entry ? `${entry.provider}:${entry.id}` : t("setupDialog.pickModel")}>
											<button
												type="button"
												aria-label={t("settings.agent.slots.modelAria", { slot: t(SLOT_META[slot].labelKey) })}
												data-testid={`setup-trigger-${slot}`}
												aria-expanded={openMenu?.slot === slot && openMenu.kind === "model"}
												onClick={() => setOpenMenu(openMenu?.slot === slot && openMenu.kind === "model" ? null : { slot, kind: "model" })}
												className="flex h-7 w-full items-center gap-1 rounded-sm border border-border bg-background px-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50"
											>
												<span className="min-w-0 flex-1 truncate">{entry ? prettyModel(entry.id) : t("setupDialog.pickModel")}</span>
												<span aria-hidden className="text-muted-foreground">
													▾
												</span>
											</button>
											</Hint>
											{/* Anchor by TESTID, not a ref (the settings-section pattern):
											    React attaches a host element's ref AFTER its descendants'
											    layout effects run, so a ref freshly attached in this same
											    commit (menu opening = the ref condition turning true) is
											    still null when MenuShell measures — place() gives up, the
											    menu stays invisible, and only a window resize (which re-runs
											    place()) shows it. querySelector at place time has no such
											    ordering hazard. Live-caught by the owner 2026-10-09: every
											    setup picker opened dead until a window resize. */}
											{openMenu?.slot === slot && openMenu.kind === "model" && (
												<MenuShell
													anchorTestid={`setup-trigger-${slot}`}
													testid={`setup-menu-${slot}`}
													onClose={reason => { closeMenu(reason === "escape"); return "closed"; }}
													onTab={() => closeMenu(true)}
													preferredSide="down" align="left" fitViewport
													menuClass="flex w-[22rem] max-w-[calc(100vw-1rem)] flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
												>
													<ModelMenuList
														models={slotCatalog}
														effectiveId={entry?.id}
														effectiveProvider={entry?.provider}
														vision={slot === "vision"}
														onPick={(m) => {
															editedSlots.current.add(slot);
															setPicked((prev) => ({ ...prev, [slot]: m }));
															// Auto-populate (chunk 2, owner: "populate
															// everywhere"): no explicit level → the
															// ordering's level for the fresh pick; an
															// explicit one rides (Save clamps server-side).
															setLevels((prev) => ({
																...prev,
																[slot]: populateLevel(prev[slot], m.supportedLevels),
															}));
															closeMenu(true);
														}}
														footer={slotCatalog && slotCatalog.length === 0 && slot === "vision" ? t("setupDialog.noVisionModels") : undefined}
													/>
												</MenuShell>
											)}
										</div>
										{/* Thinking selector (chunk 2): editable, pre-populated from
										    the ordering per picked model — no model, no levels. */}
										<div className="relative">
											<button
												type="button"
												aria-label={t("settings.agent.slots.thinkingAria", { slot: t(SLOT_META[slot].labelKey) })}
												data-testid={`setup-thinking-${slot}`}
												aria-expanded={openMenu?.slot === slot && openMenu.kind === "thinking"}
												disabled={!entry}
												onClick={() => setOpenMenu(openMenu?.slot === slot && openMenu.kind === "thinking" ? null : { slot, kind: "thinking" })}
												className="flex h-7 w-24 items-center gap-1 rounded-sm border border-border bg-background px-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 disabled:cursor-not-allowed disabled:opacity-40"
											>
												<span className="min-w-0 flex-1 truncate text-left">
													{entry ? (level ? THINKING_LABEL[level] ?? level : t("setupDialog.noLevel")) : t("setupDialog.noModel")}
												</span>
												<span aria-hidden className="text-muted-foreground">
													▾
												</span>
											</button>
											{openMenu?.slot === slot && openMenu.kind === "thinking" && (
												<MenuShell
													anchorTestid={`setup-thinking-${slot}`}
													testid={`setup-thinking-menu-${slot}`}
													onClose={reason => { closeMenu(reason === "escape"); return "closed"; }}
													onTab={() => closeMenu(true)}
													preferredSide="down" align="right" fitViewport
													menuClass="flex w-44 max-w-[calc(100vw-1rem)] flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
												>
													<ThinkingMenuList
														levels={levelsForEntry.map(String)}
														effectiveLevel={level}
														onPick={(lv) => {
															editedSlots.current.add(slot);
															setLevels((prev) => ({ ...prev, [slot]: lv as ThinkingLevel }));
															closeMenu(true);
														}}
													/>
												</MenuShell>
											)}
										</div>
									</div>
								</div>
							);
						})}
					</div>
				)}
			</SetupDialogBody>
			{stage === "providers" && <SetupDialogFooter testid="setup-next" disabled={!canContinue}
				onConfirm={() => { if (canContinue) { if (alreadyConfigured) onClose(); else setOnProviderScreen(false); } }}>
				{alreadyConfigured ? t("setupDialog.done") : t("setupDialog.next")}
			</SetupDialogFooter>}
			{stage === "pickers" && <SetupDialogFooter testid="setup-save" disabled={!allPicked || saving} error={error} onConfirm={() => void save()}>
				{saving ? t("setupDialog.saving") : t("setupDialog.saveModels")}
			</SetupDialogFooter>}
		</SetupDialogFrame>;
}
