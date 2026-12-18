"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { groupFormulaSheetsByCourse, type ChatSettings, type FormulaSheetSummary, type ModelCatalogEntry, type ModelCatalogResponse, type ModelsSettings, type UserSettings } from "@/src/core";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { FormulaSheetManagerDialog } from "@/components/formula-sheet-manager-dialog";
import {
	notifyChatFormulaSheetChanged,
	OPEN_FORMULA_SHEET_MANAGER_EVENT,
	requestOpenFormulaSheetPanel,
	useFormulaSheetsChanged,
} from "@/components/formula-sheet-signal";
import { prettyModel } from "@/components/usage-format";
import { ModelMenuList, ThinkingMenuList } from "@/components/settings/model-menu";
import { composeSlotModel } from "@/components/settings/agent-section";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { isInputShortcutScopeEligible } from "@/components/plugin-input-focus";
import { ModelPickerPill } from "@/components/model-picker-pill";
import { Hint } from "@/components/ui/hint";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { useModelCatalog } from "@/components/model-catalog";
export { useModelCatalog } from "@/components/model-catalog";
import { defaultOrderLevel, populateLevel, THINKING_LABEL } from "@/components/thinking-default";

/** provider:id → known contextWindow over the cached catalog, mirroring
 * the server's catalogContextLimits join. CLI aliases have no global
 * denominator: the stats bar uses that session's actual CLI report instead.
 * Missing limits always render usage-only, without a hardcoded fallback. */
export function catalogLimits(catalog: Pick<ModelCatalogResponse, "models">): Map<string, number> {
	return new Map(catalog.models.flatMap((m) => m.contextWindow === null ? [] : [[`${m.provider}:${m.id}`, m.contextWindow] as const]));
}

/**
 * THE CONVERSATION MODEL CONTROL — dual-bound (owner, per-session models,
 * 2026-09-28). WITH a chatId (the in-session stats bar): the pills bind
 * THE SESSION'S OWN record — reads GET /api/chats/:id (its settings field;
 * a legacy unstamped record falls back to the strong slot's display,
 * exactly what the engine resolves), writes PUT /api/chats/:id/settings
 * (validated + level-clamped server-side). The session owns its model +
 * thinking level from birth; the strong slot never reaches it again.
 *
 * WITHOUT a chatId (the draft surfaces — home + /chat/new): the pills
 * bind the STRONG SLOT (reads the raw models section, GET /api/settings;
 * writes PUT /api/settings/models via composeSlotModel — the same seam
 * the settings Agent section and the SetupDialog write): picking there IS
 * changing the new-session default. Unpicked reads "—" (the
 * no-factory-fallback language: the UI never presents a default model).
 */
export function ModelControl({ chatId, onModelChange }: { chatId?: string; onModelChange?: (model: string | undefined) => void }) {
	const { catalog, refresh } = useModelCatalog();
	const [models, setModels] = useState<ModelsSettings | undefined>();
	// A successful read with no settings is a legacy session; undefined
	// means no session record is known yet, not permission to inherit Strong.
	const [session, setSession] = useState<{ settings?: ChatSettings }>();
	const [open, setOpen] = useState<"model" | "thinking" | "sheet" | null>(null);
	const [formulaSheets, setFormulaSheets] = useState<FormulaSheetSummary[]>([]);
	const [sheetManagerOpen, setSheetManagerOpen] = useState(false);
	const [sheetManagerInitialId, setSheetManagerInitialId] = useState<string | undefined>();
	const [error, setError] = useState<string | null>(null);
	const containerRef = useRef<HTMLDivElement>(null);
	const interactions = useInteractionLayers();

	// The record read — BOTH mount and the cross-surface signal land
	// here (fix wave: another surface's models write re-reads into the
	// pill live; own writes also notify, and the refetch is idempotent).
	// Dual-bound: chat mode reads BOTH the session record (the source of
	// truth) and the models section (the display fallback for a legacy
	// unstamped session — exactly what the engine resolves); draft mode
	// reads the models section alone.
	const readRecord = useCallback(() => {
		if (chatId) {
			fetch(`/api/chats/${chatId}`)
				.then((r) => { if (!r.ok) throw new Error(`session read failed: ${r.status}`); return r.json() as Promise<{ settings?: ChatSettings }>; })
				.then((body) => setSession({ settings: body.settings }))
				.catch(() => {
					/* same read-only posture as a models-section failure */
				});
		}
		fetch("/api/settings")
			.then((r) => r.json() as Promise<{ settings: { models?: ModelsSettings } | null }>)
			.then((body) => setModels(body.settings?.models ?? undefined))
			.catch(() => {
				/* the record fetch failing leaves the control read-only
				   ("—" triggers, closed menus) — same posture as a
				   catalog failure */
			});
	}, [chatId]);

	const readFormulaSheets = useCallback(() => {
		fetch("/api/formula-sheets", { cache: "no-store" })
			.then((r) => (r.ok ? r.json() : null))
			.then((body: { sheets?: FormulaSheetSummary[] } | null) => {
				if (body?.sheets) setFormulaSheets(body.sheets);
			})
			.catch(() => {});
	}, []);

	useEffect(() => {
		readRecord();
		readFormulaSheets();
	}, [readRecord, readFormulaSheets]);

	useFormulaSheetsChanged(() => {
		readFormulaSheets();
	});

	useEffect(() => {
		const listener = (e: Event) => {
			const detail = (e as CustomEvent<{ sheetId?: string; chatId?: string }>).detail;
			if (detail?.chatId && chatId && detail.chatId !== chatId) return;
			if (detail?.chatId && !chatId) return;
			setSheetManagerInitialId(detail?.sheetId);
			setSheetManagerOpen(true);
		};
		window.addEventListener(OPEN_FORMULA_SHEET_MANAGER_EVENT, listener);
		return () => window.removeEventListener(OPEN_FORMULA_SHEET_MANAGER_EVENT, listener);
	}, [chatId]);

	useSettingsSaved((section) => {
		if (section === "models") readRecord();
	});

	// Dual-bound truth: chat mode displays the session's own record,
	// falling back to Strong only for a successfully read legacy unstamped
	// session — EXACTLY what resolveConversationSpec runs. An unresolved or
	// failed record read must not report a provisional global preference as
	// this session's identity (including to the Send guard). Draft mode is
	// the strong slot itself.
	const strong = models?.strong;
	const override: ChatSettings | undefined = chatId
		? session ? {
				model: session.settings?.model ?? strong?.model,
				thinkingLevel: session.settings?.thinkingLevel ?? strong?.thinkingLevel,
			} : undefined
		: strong;
	const effectiveId = override?.model?.id;
	const effectiveProvider = override?.model?.provider;
	useEffect(() => {
		onModelChange?.(effectiveProvider && effectiveId ? `${effectiveProvider}:${effectiveId}` : undefined);
	}, [effectiveProvider, effectiveId, onModelChange]);
	const storedLevel = override?.thinkingLevel;
	const entry = catalog?.models.find(
		(m) => m.id === effectiveId && m.provider === effectiveProvider,
	);
	const levels = entry?.supportedLevels ?? [];
	// Legacy display (chunk 2 item 4, owner): a record with a model but no
	// stored level shows the RESOLVED level — the ordering's first supported
	// — because that is exactly what the engine build would run. Display-
	// only: the record stays unset until a fresh pick populates it.
	const effectiveLevel = storedLevel ?? (entry ? defaultOrderLevel(levels) : undefined);

	// The intuitive dropdown contract (owner, stats-control round 1): any
	// click outside the open menu — or an Esc keypress — closes it. The
	// menu's own surface keeps it open: the toggle buttons live inside the
	// container, and the menu BODY lives in a portal on document.body
	// (MenuShell) — never a container descendant, so its rows are carved
	// out via [data-lh-menu] (the settings sections' discipline; without
	// it a row's pointerdown counts as outside and eats the pick —
	// live-caught in the fix wave, broken since the MenuShell migration).
	useEffect(() => {
		if (open === null) return;
		const onPointerDown = (e: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (popup?.kind !== "popup" || !containerRef.current?.contains(popup.anchorRef?.current ?? null) || !interactions.isElementEligible(popup.rootRef.current)) return;
			const t = e.target as Element;
			if (t instanceof Element && t.closest("[data-lh-menu]")) return;
			if (containerRef.current && !containerRef.current.contains(t)) {
				setOpen(null);
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
		};
	}, [open, interactions]);

	// One write seam: composeSlotModel preserves the cheap/vision siblings
	// (replace-whole-section discipline) and the per-field independence of
	// model + thinkingLevel within the strong slot.
	const save = useCallback(
		async (next: ModelsSettings) => {
			setError(null);
			try {
				const res = await fetch("/api/settings/models", {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(next),
				});
				if (!res.ok) {
					const body = (await res.json().catch(() => ({}))) as { error?: string };
					setError(body.error ?? `settings rejected (${res.status})`);
					return;
				}
				// Server truth, never the request body (fix wave): a pick
				// that rides an unsupported level lands CLAMPED in the record
				// — the pill must show the stored value in this interaction.
				const stored = (
					(await res.json().catch(() => null)) as { settings?: UserSettings } | null
				)?.settings?.models;
				setModels(stored ?? next);
				setOpen(null);
				notifySettingsSaved("models");
			} catch {
				setError("Could not reach the server — try again.");
			}
		},
		[],
	);

	// The session write seam (chat mode): PUT the per-chat settings route
	// — validated + level-clamped server-side; the response is the stored
	// truth (a pick riding an unsupported level lands CLAMPED — the pill
	// shows the stored value). No notifySettingsSaved: the write touches
	// one session's record, not the slots — no other surface reads it.
	const saveChat = useCallback(
		async (next: ChatSettings) => {
			setError(null);
			try {
				const res = await fetch(`/api/chats/${chatId}/settings`, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(next),
				});
				if (!res.ok) {
					const body = (await res.json().catch(() => ({}))) as { error?: string };
					setError(body.error ?? `settings rejected (${res.status})`);
					return;
				}
				const stored = (await res.json().catch(() => null)) as { settings?: ChatSettings } | null;
				const nextSettings = stored?.settings ?? next;
				setSession({ settings: nextSettings });
				if (chatId) notifyChatFormulaSheetChanged(chatId, nextSettings.formulaSheetId);
				setOpen(null);
			} catch {
				setError("Could not reach the server — try again.");
			}
		},
		[chatId],
	);

	// One apply seam over both write paths: a pick names provider + id +
	// level; chat mode writes the session's own record (any pick pins it),
	// draft mode composes the strong slot (siblings preserved,
	// replace-whole-section discipline).
	const apply = useCallback(
		(provider: string, id: string, level: ThinkingLevel | undefined) => {
			if (chatId) {
				void saveChat({
					model: { provider, id },
					thinkingLevel: level,
					...(session?.settings?.formulaSheetId ? { formulaSheetId: session.settings.formulaSheetId } : {}),
				});
			} else {
				// composeSlotModel's empty-string convention: no level = unset.
				void save(composeSlotModel(models, "strong", provider, id, level ?? ""));
			}
		},
		[chatId, models, save, saveChat, session?.settings?.formulaSheetId],
	);

	const pickFormulaSheet = (sheetId: string | undefined) => {
		if (!chatId || !session) return;
		const nextChat: ChatSettings = {
			...(session.settings?.model ? { model: session.settings.model } : {}),
			...(session.settings?.thinkingLevel ? { thinkingLevel: session.settings.thinkingLevel } : {}),
			...(sheetId ? { formulaSheetId: sheetId } : {}),
		};
		void saveChat(nextChat).then(() => {
			if (sheetId) requestOpenFormulaSheetPanel(chatId, "latex");
		});
	};

	// Shortcut seams (keyboard wave A): ⌘K opens the model menu (the
	// universal command convention); Shift+Tab cycles the thinking level
	// up the ladder (wrapping) — the owner's replacement for browser
	// tab-focus. Both work from any focus, including mid-typing.
	useEffect(() => {
		const onOpenPicker = () => {
			if (!isInputShortcutScopeEligible(containerRef.current, interactions)) return;
			setOpen("model");
			setError(null);
			refresh(); // mid-session key changes widen the menu (cache fix)
		};
		window.addEventListener("lh:kbd-open-model-picker", onOpenPicker);
		return () => window.removeEventListener("lh:kbd-open-model-picker", onOpenPicker);
	}, [refresh, interactions]);

	useEffect(() => {
		const onCycleThinking = () => {
			if (!isInputShortcutScopeEligible(containerRef.current, interactions)) return;
			if (levels.length === 0) return;
			const idx = effectiveLevel === undefined ? -1 : levels.indexOf(effectiveLevel);
			const next = levels[(idx + 1) % levels.length];
			if (next === undefined) return;
			apply(effectiveProvider ?? "", effectiveId ?? "", next);
		};
		window.addEventListener("lh:kbd-cycle-thinking", onCycleThinking);
		return () => window.removeEventListener("lh:kbd-cycle-thinking", onCycleThinking);
	}, [levels, effectiveLevel, effectiveProvider, effectiveId, apply, interactions]);

	// Selecting a model (click and Enter share one path): keep the
	// thinking level only when the new model supports it — otherwise
	// drop it (a carry-over would 400 at the server's catalog gate).
	const pickModel = (m: ModelCatalogEntry) => {
		// Auto-populate (chunk 2, owner: "populate everywhere"): a fresh pick
		// ALWAYS writes a level — the STORED one rides as-is (the write clamps
		// server-side when the new model doesn't support it; the signal
		// re-reads and the clamped truth displays), and a record with no
		// stored level populates the ordering's level. The unset state can
		// never re-enter through this door. (The DERIVED display level never
		// rides — it belongs to the OLD model; the fresh pick's level comes
		// from the fresh model's own ladder.)
		const nextLevel = populateLevel(storedLevel, m.supportedLevels);
		apply(m.provider, m.id, nextLevel);
	};

	// Stale-while-revalidate on manual open too (⌘K covers the keyboard
	// path above): the cached list shows instantly, the fresh federation
	// swaps in when it lands.
	const openMenu = (kind: "model" | "thinking" | "sheet") => {
		setOpen((o) => (o === kind ? null : kind));
		setError(null);
		if (kind === "model") refresh();
		if (kind === "sheet") readFormulaSheets();
	};

	const boundFormulaSheetId = chatId ? session?.settings?.formulaSheetId : undefined;
	const boundFormulaSheet = boundFormulaSheetId
		? formulaSheets.find((s) => s.id === boundFormulaSheetId)
		: undefined;

	return (
		<div ref={containerRef} className="relative flex items-center gap-1.5" data-testid="model-control">
			{chatId && (
				<Hint
					label={boundFormulaSheetId ? `Exam sheet: ${boundFormulaSheet?.title ?? boundFormulaSheetId}` : "Bind official exam formula sheet"}
					side="bottom"
				>
					<ModelPickerPill
						data-testid="stats-formula-sheet"
						onClick={() => openMenu("sheet")}
						aria-expanded={open === "sheet"}
					>
						{boundFormulaSheetId ? `Sheet: ${(boundFormulaSheet?.title ?? boundFormulaSheetId).slice(0, 14)}` : "Exam sheet"}
					</ModelPickerPill>
				</Hint>
			)}
			<Hint
				label={effectiveId ? `${effectiveProvider ? `${effectiveProvider}:` : ""}${effectiveId}` : "Model selector"}
				action="open-model-picker"
				side="bottom"
			>
				<ModelPickerPill
					data-testid="stats-model"
					onClick={() => openMenu("model")}
					aria-expanded={open === "model"}
				>{effectiveId ? prettyModel(effectiveId) : "—"}</ModelPickerPill>
			</Hint>
			<Hint
				// "Thinking" + its real shortcut via the registry (owner interlude
				// 2026-09-25): ⇧⇥ cycles the level, so "Thinking (⇧⇥)" —
				// rebind-live like every Hint suffix.
				label="Thinking"
				action="cycle-thinking"
				side="bottom"
			>
				<ModelPickerPill
					data-testid="stats-thinking"
					onClick={() => {
						if (entry === undefined) return;
						openMenu("thinking");
					}}
					aria-expanded={open === "thinking"}
				>{effectiveLevel === undefined ? "—" : (THINKING_LABEL[effectiveLevel] ?? effectiveLevel)}</ModelPickerPill>
			</Hint>

			{/* The shared dropdown body (extracted 2026-09-20): the agent
			    settings' slot selects and the setup dialog use the exact same
			    one. */}
			{open === "model" && (
				<MenuShell
					anchorRef={containerRef}
					testid="model-menu" onClose={() => { setOpen(null); return "closed"; }}
					preferredSide="up"
					menuClass="flex w-[22rem] flex-col rounded-xl border bg-card p-2 text-xs shadow-xl"
				>
					{error && <div className="mb-1.5 text-destructive">{error}</div>}
					<ModelMenuList
						models={catalog?.models}
						effectiveId={effectiveId}
						effectiveProvider={effectiveProvider}
						onPick={pickModel}
						footer={
							catalog && catalog.models.length === 0
								? "No models — add a provider key in Providers"
								: undefined
						}
					/>
				</MenuShell>
			)}

			{open === "thinking" && (
				<MenuShell
					anchorRef={containerRef}
					testid="thinking-menu" onClose={() => { setOpen(null); return "closed"; }}
					preferredSide="up"
					menuClass="flex w-44 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
				>
					<ThinkingMenuList
						levels={catalog ? levels : []}
						effectiveLevel={effectiveLevel}
						onPick={(level) => apply(effectiveProvider ?? "", effectiveId ?? "", level as ThinkingLevel)}
						empty={catalog ? (effectiveId ? `${prettyModel(effectiveId)} has no thinking levels.` : "Pick a model first.") : "Loading…"}
					/>
					{error && <div className="mt-1 text-destructive">{error}</div>}
				</MenuShell>
			)}

			{open === "sheet" && chatId && (
				<MenuShell
					anchorRef={containerRef}
					testid="formula-sheet-menu" onClose={() => { setOpen(null); return "closed"; }}
					preferredSide="up"
					menuClass="flex w-72 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
				>
					<div className="flex items-center justify-between px-2 py-1 text-[11px] font-medium text-muted-foreground">
						<span>Official Exam Formula Sheets</span>
						{boundFormulaSheetId && (
							<button
								type="button"
								onClick={() => {
									setOpen(null);
									requestOpenFormulaSheetPanel(chatId, "latex");
								}}
								className="text-primary hover:underline"
							>
								Open panel
							</button>
						)}
					</div>
					{formulaSheets.length === 0 ? (
						<div className="px-2 py-1.5 text-[11px] text-muted-foreground">
							No sheets imported yet.
						</div>
					) : (
						<div className="max-h-48 overflow-y-auto space-y-1.5">
							{groupFormulaSheetsByCourse(formulaSheets).map((group) => (
								<div key={group.uncategorized ? "__uncat__" : group.course} className="space-y-0.5">
									<div className="px-2 pt-0.5 text-[10px] font-medium text-muted-foreground/80">
										{group.uncategorized ? "Uncategorized" : group.course}
									</div>
									{group.sheets.map((item) => {
										const active = boundFormulaSheetId === item.id;
										return (
											<button
												key={item.id}
												type="button"
												data-testid={`formula-sheet-${item.id}`}
												onClick={() => pickFormulaSheet(item.id)}
												className={`flex w-full items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted ${
													active ? "bg-primary/12 text-card-foreground" : "text-card-foreground"
												}`}
											>
												<span className="flex min-w-0 flex-col">
													<span className="truncate font-medium">{item.title}</span>
													<span className="truncate text-[11px] text-muted-foreground">
														{[`${item.pageCount} img`, item.mustMemorizeCount > 0 ? `${item.mustMemorizeCount} memorize` : null].filter(Boolean).join(" · ")}
													</span>
												</span>
												{active && <span aria-hidden className="pt-0.5 text-primary">✓</span>}
											</button>
										);
									})}
								</div>
							))}
						</div>
					)}
					<div className="mt-1 flex items-center gap-1 border-t border-border/60 px-1 pt-1.5">
						<button
							type="button"
							data-testid="formula-sheet-manage"
							onClick={() => {
								setOpen(null);
								setSheetManagerInitialId(boundFormulaSheetId);
								setSheetManagerOpen(true);
							}}
							className="flex-1 rounded-md border border-border/80 px-2 py-1 text-center text-[11px] font-medium text-foreground transition-colors hover:bg-muted"
						>
							Manage / Import sheets…
						</button>
						{boundFormulaSheetId && (
							<button
								type="button"
								onClick={() => pickFormulaSheet(undefined)}
								className="rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
							>
								Unbind
							</button>
						)}
					</div>
					{error && <div className="mt-1 px-2 text-destructive">{error}</div>}
				</MenuShell>
			)}
			<FormulaSheetManagerDialog
				open={sheetManagerOpen}
				onClose={() => setSheetManagerOpen(false)}
				initialSheetId={sheetManagerInitialId}
				boundSheetId={boundFormulaSheetId}
				onBindSheet={chatId ? (id) => pickFormulaSheet(id) : undefined}
			/>
		</div>
	);
}