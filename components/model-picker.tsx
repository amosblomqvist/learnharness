"use client";

import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { ChatSettings, ModelCatalogEntry, ModelCatalogResponse, ModelsSettings, UserSettings } from "@/src/core";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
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

/** A server-read display seed, not the record which authorizes sends/picks. */
type ModelDisplaySeed = ChatSettings & { levels?: readonly ThinkingLevel[] };
export const ComposerModelSeed = createContext<ModelDisplaySeed | undefined>(undefined);

export function ComposerModelDisplay({ seed, children }: { seed: ModelDisplaySeed; children: ReactNode }) {
	return <ComposerModelSeed.Provider value={seed}>{children}</ComposerModelSeed.Provider>;
}

export function composerModelLabel(id?: string) {
	return id ? prettyModel(id) : "—";
}

/** The UI uses a monospace font. For an id that needs font fallback, budget
 * two cells per non-ASCII code point; the stacked pill still fits the real
 * painted name and applies ellipsis only when that space actually runs out. */
export function modelLabelCells(label: string) {
	return [...label].reduce((cells, char) => cells + (/^[\x20-\x7e—]$/.test(char) ? 1 : 2), 0);
}

export function longestThinkingLabel(levels?: readonly ThinkingLevel[], level?: ThinkingLevel) {
	return Math.max(1, level ? (THINKING_LABEL[level] ?? level).length : 0,
		...(levels ?? Object.keys(THINKING_LABEL)).map(item => (THINKING_LABEL[item] ?? item).length));
}

/** provider:id → known contextWindow over the cached catalog, mirroring
 * the server's catalogContextLimits join. CLI aliases have no global
 * denominator: the stats bar uses that session's actual CLI report instead.
 * Missing limits always render usage-only, without a hardcoded fallback. */
export function catalogLimits(catalog: Pick<ModelCatalogResponse, "models">): Map<string, number> {
	return new Map(catalog.models.flatMap((m) => m.contextWindow === null ? [] : [[`${m.provider}:${m.id}`, m.contextWindow] as const]));
}

/** Draft strong-slot writes replace the whole models section. Only an OK
 *  settings envelope may be composed. A body with no settings field, a
 *  non-OK response, or a still-running read has not shown the cheap and
 *  vision slots. `settings: null` (first boot) and a settings object with
 *  no models section are empty: there are no siblings to keep. */
function modelsFromSettingsResponse(body: unknown): ModelsSettings {
	if (typeof body !== "object" || body === null || Array.isArray(body) || !Object.hasOwn(body, "settings")) {
		throw new Error("settings read missing settings");
	}
	const settings = (body as { settings: unknown }).settings;
	if (settings === null) return {};
	if (typeof settings !== "object" || Array.isArray(settings)) throw new Error("settings read malformed");
	const models = (settings as { models?: unknown }).models;
	if (models === undefined || models === null) return {};
	if (typeof models !== "object" || Array.isArray(models)) throw new Error("settings read malformed");
	return models as ModelsSettings;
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
 * changing the new-session default. The write waits until this control's
 * settings read has succeeded, so a pick cannot replace cheap and vision
 * with a strong-only section. Unpicked reads "—" (the no-factory-fallback
 * language: the UI never presents a default model).
 */
export function ModelControl({ chatId, onModelChange, seed, onFit }: {
	chatId?: string;
	onModelChange?: (model: string | undefined) => void;
	seed?: ModelDisplaySeed;
	onFit?: (modelCells: number, thinkingCells: number) => void;
}) {
	const { catalog, refresh } = useModelCatalog();
	// The last settings this control loaded: undefined until a first read
	// succeeds. It stays on screen when a later read fails.
	const [models, setModels] = useState<ModelsSettings>();
	// Whether `models` may be composed into a write. Only the newest read
	// decides: after a failure the display keeps `models`, but the saved
	// cheap and vision slots are no longer known.
	const [modelsRead, setModelsRead] = useState<"pending" | "ready" | "error">("pending");
	// A successful read with no settings is a legacy session; undefined
	// means no session record is known yet, not permission to inherit Strong.
	const [session, setSession] = useState<{ settings?: ChatSettings }>();
	const [open, setOpen] = useState<"model" | "thinking" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const containerRef = useRef<HTMLDivElement>(null);
	const settingsGeneration = useRef(0);
	const interactions = useInteractionLayers();

	// The record read — BOTH mount and the cross-surface signal land
	// here (fix wave: another surface's models write re-reads into the
	// pill live; own writes also notify, and the refetch is idempotent).
	// Dual-bound: chat mode reads BOTH the session record (the source of
	// truth) and the models section (the display fallback for a legacy
	// unstamped session — exactly what the engine resolves); draft mode
	// reads the models section alone.
	const readRecord = useCallback(() => {
		const generation = ++settingsGeneration.current;
		if (chatId) {
			fetch(`/api/chats/${chatId}`)
				.then((r) => { if (!r.ok) throw new Error(`session read failed: ${r.status}`); return r.json() as Promise<{ settings?: ChatSettings }>; })
				.then((body) => setSession({ settings: body.settings }))
				.catch(() => {
					/* same read-only posture as a models-section failure */
				});
		}
		fetch("/api/settings")
			.then(async (response) => {
				if (!response.ok) throw new Error(`settings read failed: ${response.status}`);
				return modelsFromSettingsResponse(await response.json());
			})
			.then((loaded) => {
				if (generation !== settingsGeneration.current) return;
				setModels(loaded);
				setModelsRead("ready");
			})
			.catch(() => {
				if (generation !== settingsGeneration.current) return;
				// Not an empty section. Keep the last confirmed settings on
				// screen, but a draft pick must not write over siblings we
				// no longer know, so that menu closes.
				setModelsRead("error");
				if (!chatId) setOpen(null);
			});
	}, [chatId]);

	useEffect(() => {
		readRecord();
	}, [readRecord]);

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

	// Catalog validation and shortcuts still use the live record above. Seed
	// the paint and row budget together so even the pre-hydration toolbar has
	// the right height. Learning a ladder from GET /api/models must not restack
	// it; a different model is the only thing that starts a different budget.
	const recordReady = chatId
		? !!(session && (models !== undefined || (session.settings?.model && session.settings.thinkingLevel !== undefined)))
		: models !== undefined;
	const displayModel = recordReady ? override?.model : seed?.model;
	const displayId = displayModel?.id;
	const displayProvider = displayModel?.provider;
	const seededLevel = seed?.levels && displayId === seed.model?.id && displayProvider === seed.model?.provider
		? defaultOrderLevel(seed.levels) : undefined;
	const displayLevel = (recordReady ? effectiveLevel : seed?.thinkingLevel) ?? seededLevel;
	const displayLabel = composerModelLabel(displayId);
	const thinkingLabel = displayLevel === undefined ? "—" : (THINKING_LABEL[displayLevel] ?? displayLevel);
	const fitIdentity = useRef(seed?.model ? `${seed.model.provider}:${seed.model.id}` : undefined);
	useLayoutEffect(() => {
		const identity = displayProvider && displayId ? `${displayProvider}:${displayId}` : undefined;
		if (fitIdentity.current === identity) return;
		fitIdentity.current = identity;
		onFit?.(modelLabelCells(displayLabel), longestThinkingLabel(entry?.supportedLevels, displayLevel));
	}, [displayProvider, displayId, displayLabel, entry, displayLevel, onFit]);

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
				setModelsRead("ready");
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
				setSession({ settings: stored?.settings ?? next });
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
	// replace-whole-section discipline). Draft compose waits for a
	// successful read: composeSlotModel(undefined) keeps only strong, and
	// the PUT replaces the whole section.
	const apply = useCallback(
		(provider: string, id: string, level: ThinkingLevel | undefined) => {
			if (chatId) {
				void saveChat({ model: { provider, id }, thinkingLevel: level });
				return;
			}
			if (modelsRead !== "ready") return;
			// composeSlotModel's empty-string convention: no level = unset.
			void save(composeSlotModel(models, "strong", provider, id, level ?? ""));
		},
		[chatId, models, modelsRead, save, saveChat],
	);

	// Shortcut seams (keyboard wave A): ⌘K opens the model menu (the
	// universal command convention); Shift+Tab cycles the thinking level
	// up the ladder (wrapping) — the owner's replacement for browser
	// tab-focus. Both work from any focus, including mid-typing.
	useEffect(() => {
		const onOpenPicker = () => {
			if (!isInputShortcutScopeEligible(containerRef.current, interactions)) return;
			// A failed settings read stays closed. Opening before the read
			// finishes does not write; the pick itself is what would.
			if (!chatId && modelsRead === "error") return;
			setOpen("model");
			setError(null);
			refresh(); // mid-session key changes widen the menu (cache fix)
		};
		window.addEventListener("lh:kbd-open-model-picker", onOpenPicker);
		return () => window.removeEventListener("lh:kbd-open-model-picker", onOpenPicker);
	}, [refresh, interactions, chatId, modelsRead]);

	useEffect(() => {
		const onCycleThinking = () => {
			if (!isInputShortcutScopeEligible(containerRef.current, interactions)) return;
			// Cycling is a write. Draft mode must not compose the strong
			// slot until this control has loaded the models section.
			if (!chatId && modelsRead !== "ready") return;
			if (levels.length === 0) return;
			const idx = effectiveLevel === undefined ? -1 : levels.indexOf(effectiveLevel);
			const next = levels[(idx + 1) % levels.length];
			if (next === undefined) return;
			apply(effectiveProvider ?? "", effectiveId ?? "", next);
		};
		window.addEventListener("lh:kbd-cycle-thinking", onCycleThinking);
		return () => window.removeEventListener("lh:kbd-cycle-thinking", onCycleThinking);
	}, [levels, effectiveLevel, effectiveProvider, effectiveId, apply, interactions, chatId, modelsRead]);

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
	const openMenu = (kind: "model" | "thinking") => {
		if (!chatId && modelsRead === "error") return;
		setOpen((o) => (o === kind ? null : kind));
		setError(null);
		if (kind === "model") refresh();
	};

	return (
		<div ref={containerRef} className="lh-composer-model relative flex items-center gap-1.5" data-testid="model-control"
			style={{ "--lh-thinking-label-width": `${modelLabelCells(thinkingLabel)}ch` } as CSSProperties}>
			<Hint
				label={displayId ? `${displayProvider ? `${displayProvider}:` : ""}${displayId}` : "Model selector"}
				action="open-model-picker"
				side="bottom"
			>
				<ModelPickerPill
					data-testid="stats-model"
					onClick={() => openMenu("model")}
					aria-expanded={open === "model"}
				>{displayLabel}</ModelPickerPill>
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
				>{thinkingLabel}</ModelPickerPill>
			</Hint>

			{/* The shared dropdown body (extracted 2026-09-20): the agent
			    settings' slot selects and the setup dialog use the exact same
			    one. */}
			{open === "model" && (
				<MenuShell
					anchorRef={containerRef}
					testid="model-menu" onClose={() => { setOpen(null); return "closed"; }}
					preferredSide="up"
					fitViewport
					menuClass="flex w-[22rem] max-w-[calc(100vw-1rem)] flex-col rounded-xl border bg-card p-2 text-xs shadow-xl"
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
					fitViewport
					menuClass="flex w-44 max-w-[calc(100vw-1rem)] flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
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
		</div>
	);
}