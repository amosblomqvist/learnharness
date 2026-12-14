"use client";

import { InputGroupButton } from "@/components/ui/input-group";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatSettings, ModelCatalogResponse, ModelsSettings } from "@/src/core";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { prettyModel } from "@/components/usage-format";
import { ComposerModelMenu, ProviderIcon, providerLabel } from "@/components/composer-model-menu";
import { composeSlotModel } from "@/components/settings/agent-section";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { isInputShortcutScopeEligible } from "@/components/plugin-input-focus";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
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
	return new Map(catalog.models.flatMap((m) => (m.contextWindow === null ? [] : [[`${m.provider}:${m.id}`, m.contextWindow] as const])));
}

/**
 * THE CONVERSATION MODEL CONTROL — dual-bound (owner, per-session models,
 * 2026-09-28). WITH a chatId (the in-session stats bar): the picker binds
 * THE SESSION'S OWN record — reads GET /api/chats/:id (its settings field;
 * a legacy unstamped record falls back to the strong slot's display,
 * exactly what the engine resolves), writes PUT /api/chats/:id/settings
 * (validated + level-clamped server-side). The session owns its model +
 * thinking level from birth; the strong slot never reaches it again.
 *
 * WITHOUT a chatId (the draft surfaces — home + /chat/new): the picker
 * binds to the STRONG SLOT (reads the raw models section, GET /api/settings;
 * writes PUT /api/settings/models via composeSlotModel — the same seam
 * the settings Agent section and the SetupDialog write): picking there IS
 * changing the new-session default. Unpicked reads "Choose model" (the
 * no-factory-fallback language: the UI never presents a default model).
 */
export function ModelControl({ chatId, onModelChange }: { chatId?: string; onModelChange?: (model: string | undefined) => void }) {
	const { catalog, refresh, failed } = useModelCatalog();
	const { open: openSettings } = useSettingsDialog();
	const [models, setModels] = useState<ModelsSettings | undefined | null>(null);
	// A successful read with no settings is a legacy session; undefined
	// means no session record is known yet, not permission to inherit Strong.
	const [session, setSession] = useState<{ settings?: ChatSettings }>();
	const [open, setOpen] = useState(false);
	const [saving, setSaving] = useState(false);
	const pending = useRef(false);
	const revision = useRef(0);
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
		const read = ++revision.current;
		if (chatId) {
			fetch(`/api/chats/${chatId}`)
				.then((r) => {
					if (!r.ok) throw new Error(`session read failed: ${r.status}`);
					return r.json() as Promise<{ settings?: ChatSettings }>;
				})
				.then((body) => {
					if (read === revision.current) setSession({ settings: body.settings });
				})
				.catch(() => {
					/* same read-only posture as a models-section failure */
				});
		}
		fetch("/api/settings")
			.then((r) => {
				if (!r.ok) throw new Error("Could not load settings");
				return r.json() as Promise<{ settings: { models?: ModelsSettings } | null }>;
			})
			.then((body) => {
				if (read === revision.current) setModels(body.settings?.models ?? undefined);
			})
			.catch(() => {
				/* Keep the last confirmed settings. */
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
		? session
			? {
					model: session.settings?.model ?? strong?.model,
					thinkingLevel: session.settings?.thinkingLevel ?? strong?.thinkingLevel,
				}
			: undefined
		: strong;
	const effectiveId = override?.model?.id;
	const effectiveProvider = override?.model?.provider;
	useEffect(() => {
		onModelChange?.(effectiveProvider && effectiveId ? `${effectiveProvider}:${effectiveId}` : undefined);
	}, [effectiveProvider, effectiveId, onModelChange]);
	const storedLevel = override?.thinkingLevel;
	const entry = catalog?.models.find((m) => m.id === effectiveId && m.provider === effectiveProvider);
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
		if (!open) return;
		const onPointerDown = (e: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (
				popup?.kind !== "popup" ||
				!containerRef.current?.contains(popup.anchorRef?.current ?? null) ||
				!interactions.isElementEligible(popup.rootRef.current)
			)
				return;
			const t = e.target as Element;
			if (t instanceof Element && t.closest("[data-lh-menu]")) return;
			if (containerRef.current && !containerRef.current.contains(t)) {
				setOpen(false);
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
		};
	}, [open, interactions]);

	// The panel stays open across saves. Avoid overlapping PUTs and ignore
	// stale reads so a previous choice cannot replace the server's reply.
	const apply = useCallback(
		async (provider: string, id: string, level: ThinkingLevel | undefined) => {
			if (pending.current) return false;
			// Draft writes replace the whole section. Never discard unknown sibling slots.
			if (!chatId && models === null) {
				setError("Could not load model settings. Try again.");
				readRecord();
				return false;
			}
			pending.current = true;
			setSaving(true);
			setError(null);
			try {
				const model = { provider, id };
				const next = chatId ? { model, thinkingLevel: level } : composeSlotModel(models ?? undefined, "strong", provider, id, level ?? "");
				const res = await fetch(chatId ? `/api/chats/${chatId}/settings` : "/api/settings/models", {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(next),
				});
				if (!res.ok) {
					const body = (await res.json().catch(() => ({}))) as { error?: string };
					setError(body.error ?? `Could not save selection (${res.status})`);
					return false;
				}
				// A model switch can clamp the previous effort to a supported level.
				revision.current++;
				if (chatId) {
					const body: { settings: ChatSettings } = await res.json();
					setSession({ settings: body.settings });
				} else {
					const body: { settings: { models: ModelsSettings } } = await res.json();
					setModels(body.settings.models);
					notifySettingsSaved("models");
				}
				return true;
			} catch {
				setError("Could not save selection. Try again.");
				return false;
			} finally {
				pending.current = false;
				setSaving(false);
			}
		},
		[chatId, models, readRecord],
	);

	// Shortcut seams (keyboard wave A): ⌘K opens the model menu (the
	// universal command convention); Shift+Tab cycles the thinking level
	// up the ladder (wrapping) — the owner's replacement for browser
	// tab-focus. Both work from any focus, including mid-typing.
	useEffect(() => {
		const onOpenPicker = () => {
			if (!isInputShortcutScopeEligible(containerRef.current, interactions)) return;
			setOpen(true);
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

	const name = entry?.name ?? (effectiveId ? prettyModel(effectiveId) : "Choose model");
	const effort = effectiveLevel && (THINKING_LABEL[effectiveLevel] ?? effectiveLevel);
	const label = [effectiveProvider && providerLabel(effectiveProvider), name, effort].filter(Boolean).join(", ");
	return (
		<div ref={containerRef} className="relative min-w-0" data-testid="model-control">
			<Hint label={label} action="open-model-picker" side="top">
				<InputGroupButton
					data-testid="stats-model"
					aria-label={label}
					aria-haspopup="dialog"
					aria-expanded={open}
					onClick={() => {
						if (!open) {
							refresh();
							setError(null);
						}
						setOpen(!open);
					}}
					className="h-7 max-w-full gap-1.5 px-2 font-ui text-xs font-medium text-foreground aria-expanded:bg-muted"
				>
					{effectiveProvider && <ProviderIcon provider={effectiveProvider} />}
					<span className="max-w-52 truncate">{name}</span>
					{effort && (
						<span data-testid="stats-thinking" className="shrink-0 text-muted-foreground">
							{effort}
						</span>
					)}
				</InputGroupButton>
			</Hint>
			{open && (
				<MenuShell
					anchorRef={containerRef}
					testid="model-menu"
					onClose={() => {
						setOpen(false);
						return "closed";
					}}
					preferredSide="up"
					menuClass="flex w-[min(34.5rem,calc(100vw-4rem))] flex-col overflow-hidden rounded-xl border bg-card font-ui text-card-foreground shadow-xl"
				>
					<ComposerModelMenu
						models={catalog?.models}
						selected={entry}
						level={effectiveLevel}
						unavailable={Boolean(effectiveId && catalog && !entry)}
						session={Boolean(chatId)}
						saving={saving}
						error={error}
						failed={failed}
						onRetry={refresh}
						onSetup={() => {
							setOpen(false);
							openSettings("keys");
						}}
						onModel={(m) => apply(m.provider, m.id, populateLevel(storedLevel, m.supportedLevels))}
						onEffort={(next) => {
							if (entry) void apply(entry.provider, entry.id, next);
						}}
					/>
				</MenuShell>
			)}
		</div>
	);
}
