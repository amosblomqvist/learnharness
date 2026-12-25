"use client";
/**
 * The Keyboard section (thin settings wave): view / rebind / reset over
 * core/keyboard.ts's registry. The overrides persist in localStorage
 * (lh:keymap, overrides-only, merged over DEFAULT_BINDINGS), so rebinding
 * is INSTANT — the dispatcher reads the map per keydown, no reload.
 *
 * Rebind flow: click Rebind → the row listens for the next keydown
 * (capture phase, preventDefault — nothing types anywhere), eventBinding
 * normalizes it, saveOverrides persists. Escape cancels. displayOnly
 * actions (a surface owns those keys — the question dock's row machine)
 * are listed for reading but never rebindable.
 *
 * Plugin actions share this editor/store. Plugin assignments protect core
 * bindings, override competing plugin defaults, and refuse user collisions.
 * Existing core-to-core rebinding behavior is unchanged.
 */

import { useEffect, useRef, useState } from "react";
import { useOptionalInteractionLayers } from "../interaction-layers";
import { isInteractionScopeEligible } from "../plugin-input-focus";
import {
	KEYBOARD_ACTIONS,
	eventBinding,
	formatBinding,
	loadOverrides,
	saveOverrides,
	type KeyAction,
	type KeymapAction,
	type KeymapOverrides,
	type KeyScope,
	isPluginShortcutBinding,
	resolvePluginShortcuts,
} from "@/src/core";
import { SettingsRow } from "./controls.tsx";
import { coreShortcutBindings, useKeymapRevision, usePluginShortcutRows } from "../plugin-shortcuts";
import { useI18n } from "@/components/i18n-provider";

const SCOPES: readonly KeyScope[] = ["global", "right-panel", "chat", "graph"];

/** The overrides map after ONE change (pure — exported for tests):
 *  binding null = reset the action to its default (key removed). */
export function nextOverrides(
	current: KeymapOverrides,
	id: KeymapAction,
	binding: string | null,
): KeymapOverrides {
	const next = { ...current };
	if (binding === null) delete next[id];
	else next[id] = binding;
	return next;
}

export function KeyboardSection() {
	const { t } = useI18n();
	const controller = useOptionalInteractionLayers();
	const rootRef = useRef<HTMLDivElement>(null);
	const [overrides, setOverrides] = useState<KeymapOverrides>({});
	const [rebinding, setRebinding] = useState<KeymapAction | null>(null);
	const [rebindError, setRebindError] = useState<string | null>(null);
	const [nonce, setNonce] = useState(0);
	const revision = useKeymapRevision();
	const { candidates, rows: pluginRows } = usePluginShortcutRows();
	const beginRebind = (id: KeymapAction) => { setRebindError(null); setRebinding(id); };

	// localStorage is read post-mount (SSR-safe); `nonce` re-reads after writes.
	useEffect(() => {
		setOverrides(loadOverrides());
	}, [nonce, revision]);

	// The capture listener — only while a rebind is armed.
	useEffect(() => {
		if (!rebinding) return;
		const onKey = (e: KeyboardEvent) => {
			if (!isInteractionScopeEligible(rootRef.current, controller)) return;
			if (rebinding.startsWith("plugin:") && (e.repeat || e.isComposing || e.keyCode === 229)) return;
			if (e.key === "Escape") controller?.claimEscape(e);
			e.preventDefault();
			e.stopPropagation();
			if (e.key === "Escape") {
				setRebinding(null); setRebindError(null);
				return;
			}
			// Modifier keydowns arrive one by one (⌘ down, then ⇧, then the
			// key) — each is a keydown this capture listener sees. They are
			// not bindings; keep listening for the real key.
			if (e.key === "Control" || e.key === "Meta" || e.key === "Alt" || e.key === "Shift") return;
			const binding = eventBinding(e);
			if (!binding) return;
			const next = nextOverrides(loadOverrides(), rebinding, binding);
			if (rebinding.startsWith("plugin:")) {
				if (!isPluginShortcutBinding(binding)) { setRebindError(t("settings.keyboard.pluginReservedError")); return; }
				const row = resolvePluginShortcuts(candidates, next, coreShortcutBindings(next)).find(row => row.id === rebinding);
				if (!row || row.status !== "active") { setRebindError(row?.reason ?? t("settings.keyboard.pluginUnavailableError")); return; }
			}
			setRebindError(null);
			saveOverrides(next);
			setRebinding(null);
			setNonce((n) => n + 1);
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [rebinding, controller, candidates, t]);

	function resetOne(id: KeyAction) {
		saveOverrides(nextOverrides(loadOverrides(), id, null));
		setNonce((n) => n + 1);
	}

	function resetAll() {
		saveOverrides({});
		setNonce((n) => n + 1);
	}

	const overridden = (id: KeyAction) => overrides[id] !== undefined;
	const actionLabel = (def: (typeof KEYBOARD_ACTIONS)[number]) => t(`settings.keyboard.action.${def.id}` as Parameters<typeof t>[0]) || def.label;
	const pluginScopeLabel = (row: (typeof pluginRows)[number]) => {
		const scope = row.shortcut.scope;
		if (scope === "app") return t("settings.keyboard.scopeAppWide");
		return [
			...(scope.sessions ?? []).map(kind => kind === "teaching" ? t("settings.keyboard.scopeTeaching") : t("settings.keyboard.scopePractice")),
			...(scope.views?.length ? [t("settings.keyboard.scopeViews", { views: scope.views.join(", ") })] : []),
		].join(" · ");
	};

	return (
		<>
			{rebindError && rebinding && <p role="alert" className="text-xs text-destructive">{rebindError}</p>}
			{SCOPES.map((scope) => {
				const actions = KEYBOARD_ACTIONS.filter((a) => a.scope === scope);
				if (!actions.length) return null;
				return (
					<div key={scope} ref={scope === "global" ? rootRef : undefined} data-testid={`kbd-scope-${scope}`}>
						<p className="mb-1 text-xs uppercase tracking-widest text-muted-foreground/70">{t(`settings.keyboard.scope.${scope}` as Parameters<typeof t>[0])}</p>
						<div className="flex flex-col gap-2">
							{actions.map((def) => {
								const effective = overrides[def.id] ?? def.binding;
								return (
									<SettingsRow
										key={def.id}
										label={actionLabel(def)}
										hint={def.displayOnly ? t("settings.keyboard.fixed") : undefined}
										testid={`kbd-row-${def.id}`}
									>
										<span className="flex items-center gap-2">
											<kbd className="rounded-sm border border-border bg-muted px-1.5 py-0.5 font-ui text-xs">
												{rebinding === def.id ? t("settings.keyboard.pressKeys") : effective ? formatBinding(effective) : t("settings.keyboard.unbound")}
											</kbd>
											{def.displayOnly ? null : rebinding === def.id ? (
												<button
													type="button"
													onClick={() => setRebinding(null)}
													className="text-xs text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline"
												>
													{t("common.cancel")}
												</button>
											) : (
												<>
													<button
														type="button"
														onClick={() => beginRebind(def.id)}
														data-testid={`kbd-rebind-${def.id}`}
														className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
													>
														{t("settings.keyboard.rebind")}
													</button>
													{overridden(def.id) && (
														<button
															type="button"
															onClick={() => resetOne(def.id)}
															data-testid={`kbd-reset-${def.id}`}
															className="text-xs text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline"
														>
															{t("common.reset")}
														</button>
													)}
												</>
											)}
										</span>
									</SettingsRow>
								);
							})}
						</div>
					</div>
				);
			})}
			{[...new Set(pluginRows.map(row => row.pluginId))].map(pluginId => <div key={pluginId} data-testid={`kbd-plugin-${pluginId}`}>
				<p className="mb-1 text-xs uppercase tracking-widest text-muted-foreground/70">{pluginRows.find(row => row.pluginId === pluginId)!.pluginName}</p>
				<div className="flex flex-col gap-2">{pluginRows.filter(row => row.pluginId === pluginId).map(row => <SettingsRow key={row.id} label={row.name}
					hint={`${pluginScopeLabel(row)}${row.reason ? ` · ${t("settings.keyboard.pluginInactive", { reason: row.reason })}` : ""}`} testid={`kbd-row-${row.id}`}>
					<span className="flex items-center gap-2">
						<kbd className="rounded-sm border border-border bg-muted px-1.5 py-0.5 font-ui text-xs">{rebinding === row.id ? t("settings.keyboard.pressKeys") : row.binding ? formatBinding(row.binding) : t("settings.keyboard.unbound")}</kbd>
						{rebinding === row.id ? <button type="button" onClick={() => { setRebinding(null); setRebindError(null); }} className="text-xs text-muted-foreground">{t("common.cancel")}</button> : <>
							<button type="button" data-testid={`kbd-rebind-${row.id}`} onClick={() => beginRebind(row.id)} className="text-xs text-muted-foreground hover:underline">{t("settings.keyboard.rebind")}</button>
							{row.binding && <button type="button" data-testid={`kbd-clear-${row.id}`} onClick={() => { saveOverrides(nextOverrides(loadOverrides(), row.id, "")); setNonce(n => n + 1); }} className="text-xs text-muted-foreground hover:underline">{t("common.clear")}</button>}
							{overrides[row.id] !== undefined && <button type="button" data-testid={`kbd-reset-${row.id}`} onClick={() => { saveOverrides(nextOverrides(loadOverrides(), row.id, null)); setNonce(n => n + 1); }} className="text-xs text-muted-foreground hover:underline">{t("common.reset")}</button>}
						</>}
					</span>
				</SettingsRow>)}</div>
			</div>)}
			<div className="mt-1 flex items-center justify-between">
				<span className="text-xs text-muted-foreground/70">{t("settings.keyboard.storageNote")}</span>
				<button
					type="button"
					onClick={resetAll}
					data-testid="kbd-reset-all"
					className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
				>
					{t("settings.keyboard.resetAll")}
				</button>
			</div>
		</>
	);
}