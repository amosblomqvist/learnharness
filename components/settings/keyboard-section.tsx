"use client";
/**
 * The Keyboard section (thin settings wave): view / rebind / reset over
 * core/keyboard.ts's registry. The overrides persist in localStorage
 * (lh:keymap, overrides-only, merged over DEFAULT_BINDINGS), and in a device
 * file on desktop (saved-shortcuts.ts). Rebinding is
 * INSTANT — the dispatcher reads the map per keydown, no reload.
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

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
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
	effectiveKeymap,
} from "@/src/core";
import { SettingsGroup, SettingsRow } from "./controls.tsx";
import { coreShortcutBindings, pluginShortcutScopeLabel, useKeymapRevision, usePluginShortcutRows } from "../plugin-shortcuts";
import { shortcutsUnsaved, watchShortcutsUnsaved } from "../saved-shortcuts";

const SCOPES: { scope: KeyScope; label: string }[] = [
	{ scope: "global", label: "Global" },
	{ scope: "right-panel", label: "Right panel" },
	{ scope: "chat", label: "Chat" },
	{ scope: "graph", label: "Graph" },
];

/** Split a formatted shortcut into individual tactile keycaps (preserving
 *  single-key labels, macOS modifier glyphs, "+" chords, and space sequences). */
function splitKeycaps(formatted: string): string[] {
	if (!formatted) return [];
	if (formatted.includes(" / ")) return [formatted];
	if (formatted.includes("+")) {
		const parts: string[] = [];
		let rest = formatted;
		while (rest.includes("+")) {
			const idx = rest.indexOf("+");
			if (idx === 0) {
				parts.push("+");
				rest = rest.slice(1);
			} else {
				parts.push(rest.slice(0, idx));
				rest = rest.slice(idx + 1);
			}
		}
		if (rest) parts.push(rest);
		return parts;
	}
	if (/^[⌘⇧⌥⌃]+.+$/.test(formatted)) {
		const mods = formatted.match(/^[⌘⇧⌥⌃]+/)![0]!;
		const tail = formatted.slice(mods.length);
		return [...mods.split(""), tail];
	}
	if (formatted.includes(" ")) return formatted.split(/\s+/).filter(Boolean);
	return [formatted];
}

function Keycaps({ binding, capturing, emptyLabel }: { binding?: string | null; capturing: boolean; emptyLabel?: string }) {
	if (capturing) {
		return (
			<kbd className="inline-flex h-6 items-center rounded-sm border border-ring bg-accent/60 px-2 font-ui text-xs font-medium text-foreground">
				Press keys…
			</kbd>
		);
	}
	if (!binding) {
		return (
			<kbd className="inline-flex h-6 items-center rounded-sm border border-border/60 bg-muted/40 px-2 font-ui text-xs text-muted-foreground">
				{emptyLabel ?? "Unbound"}
			</kbd>
		);
	}
	const caps = splitKeycaps(formatBinding(binding));
	return (
		<span className="inline-flex items-center gap-1">
			{caps.map((cap, idx) => (
				<kbd
					key={`${cap}-${idx}`}
					className="inline-flex h-6 min-w-6 items-center justify-center rounded-sm border border-border/80 bg-muted/80 px-1.5 font-mono text-xs font-medium text-foreground shadow-[0_1px_0_var(--border)]"
				>
					{cap}
				</kbd>
			))}
		</span>
	);
}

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

/** The other core action already on a key, which a second one may not take. */
function holderOf(binding: string, id: KeyAction): string | undefined {
	const overrides = loadOverrides();
	return KEYBOARD_ACTIONS.find(action => !action.displayOnly && action.id !== id && !!binding && (overrides[action.id] ?? action.binding) === binding)?.label;
}

export function KeyboardSection() {
	const controller = useOptionalInteractionLayers();
	const rootRef = useRef<HTMLDivElement>(null);
	const [overrides, setOverrides] = useState<KeymapOverrides>({});
	const [rebinding, setRebinding] = useState<KeymapAction | null>(null);
	const [rebindError, setRebindError] = useState<string | null>(null);
	const [filter, setFilter] = useState("");
	const [nonce, setNonce] = useState(0);
	const revision = useKeymapRevision();
	const unsaved = useSyncExternalStore(watchShortcutsUnsaved, () => shortcutsUnsaved(window), () => false);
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
			if (e.repeat || e.isComposing || e.keyCode === 229) return;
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
			// Enter, Tab and Escape stay with the host. An action may be given
			// back its own default, which for thinking level is Shift+Tab.
			const own = KEYBOARD_ACTIONS.find(action => action.id === rebinding)?.binding;
			if (binding !== own && /(?:^|\+)(?:enter|tab|escape|capslock|dead|process|unidentified)$/.test(binding)) {
				setRebindError("That key can’t be a shortcut. Escape, Tab and Enter are reserved."); return;
			}
			const holder = rebinding.startsWith("plugin:") ? undefined : holderOf(binding, rebinding as KeyAction);
			if (holder) { setRebindError(`Already used by ${holder}`); return; }
			const next = nextOverrides(loadOverrides(), rebinding, binding);
			if (rebinding.startsWith("plugin:")) {
				if (!isPluginShortcutBinding(binding)) { setRebindError("That key can’t be a shortcut. Use a single key or a Mod/Alt combination."); return; }
				const row = resolvePluginShortcuts(candidates, next, coreShortcutBindings(next)).find(row => row.id === rebinding);
				if (!row || row.status !== "active") { setRebindError(row?.reason ?? "This plugin action is no longer available."); return; }
			}
			setRebindError(null);
			saveOverrides(next);
			setRebinding(null);
			setNonce((n) => n + 1);
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [rebinding, controller, candidates]);

	function resetOne(id: KeyAction) {
		const holder = holderOf(KEYBOARD_ACTIONS.find(action => action.id === id)?.binding ?? "", id);
		if (holder) { setRebinding(null); setRebindError(`Already used by ${holder}`); return; }
		setRebindError(null);
		saveOverrides(nextOverrides(loadOverrides(), id, null));
		setNonce((n) => n + 1);
	}

	function resetAll() {
		setRebindError(null);
		saveOverrides({});
		setNonce((n) => n + 1);
	}

	const overridden = (id: KeyAction) => overrides[id] !== undefined;
	const q = filter.trim().toLowerCase();

	const visibleScopes = SCOPES.map(({ scope, label }) => ({
		scope,
		label,
		actions: KEYBOARD_ACTIONS.filter((a) => {
			if (a.scope !== scope) return false;
			if (!q) return true;
			const effective = overrides[a.id] ?? a.binding;
			return (
				a.label.toLowerCase().includes(q) ||
				label.toLowerCase().includes(q) ||
				formatBinding(effective).toLowerCase().includes(q)
			);
		}),
	})).filter((s) => s.actions.length > 0);

	const pluginRowVisible = (row: (typeof pluginRows)[number]) =>
		!q || row.name.toLowerCase().includes(q) || row.pluginName.toLowerCase().includes(q) || (row.binding ? formatBinding(row.binding).toLowerCase().includes(q) : false);
	const visiblePluginIds = [...new Set(pluginRows.map((row) => row.pluginId))].filter((pluginId) =>
		pluginRows.filter((row) => row.pluginId === pluginId).some(pluginRowVisible),
	);

	return (
		<div ref={rootRef} className="flex flex-col gap-4">
			<div className="relative flex items-center">
				<SearchIcon aria-hidden="true" className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
				<input
					type="search"
					value={filter}
					onChange={(e) => setFilter(e.target.value)}
					placeholder="Filter shortcuts…"
					aria-label="Filter keyboard shortcuts"
					data-testid="kbd-search"
					className="h-8 w-full rounded-md border border-border/70 bg-background pl-8 pr-7 font-ui text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
				/>
				{filter && (
					<button
						type="button"
						aria-label="Clear filter"
						onClick={() => setFilter("")}
						className="absolute right-2 flex size-4 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
					>
						<XIcon className="size-3" aria-hidden="true" />
					</button>
				)}
			</div>

			{/* While a capture is armed the error rides under its row; a refusal
			    with no armed row (resetting onto a taken default) shows here. */}
			{rebindError && !rebinding && <p role="alert" className="text-xs text-destructive">{rebindError}</p>}

			{visibleScopes.map(({ scope, label, actions }) => (
				<SettingsGroup key={scope} label={label} card testid={`kbd-scope-${scope}`}>
					{actions.map((def) => {
								const effective = overrides[def.id] ?? def.binding;
								// A key saved twice fires only its last action.
								const winner = def.displayOnly || !effective ? undefined : effectiveKeymap().get(effective);
								const loser = winner && winner !== def.id ? KEYBOARD_ACTIONS.find(action => action.id === winner)?.label : undefined;
								const active = rebinding === def.id;
								return (
									<div key={def.id}>
										<SettingsRow
											label={def.label}
											hint={def.displayOnly ? "Fixed — part of this screen" : loser ? `Inactive: Already used by ${loser}` : undefined}
											testid={`kbd-row-${def.id}`}
										>
											<span className="flex shrink-0 items-center gap-2">
												<Keycaps binding={effective} capturing={active} />
												{def.displayOnly ? null : active ? (
													<Button
														type="button"
														size="xs"
														variant="ghost"
														onClick={() => { setRebinding(null); setRebindError(null); }}
														className="text-muted-foreground hover:text-foreground"
													>
														Cancel
													</Button>
												) : (
													<>
														<Button
															type="button"
															size="xs"
															variant="ghost"
															onClick={() => beginRebind(def.id)}
															data-testid={`kbd-rebind-${def.id}`}
															className="text-muted-foreground hover:text-foreground"
														>
															Rebind
														</Button>
														{overridden(def.id) && (
															<Button
																type="button"
																size="xs"
																variant="ghost"
																onClick={() => resetOne(def.id)}
																data-testid={`kbd-reset-${def.id}`}
																className="text-muted-foreground hover:text-foreground"
															>
																Reset
															</Button>
														)}
													</>
												)}
											</span>
										</SettingsRow>
										{active && rebindError && (
											<p role="alert" className="pb-2 text-xs text-destructive">{rebindError}</p>
										)}
									</div>
								);
							})}
				</SettingsGroup>
			))}
			{visiblePluginIds.map((pluginId) => {
				const rows = pluginRows.filter((row) => row.pluginId === pluginId && pluginRowVisible(row));
				return (
					<SettingsGroup key={pluginId} label={pluginRows.find((row) => row.pluginId === pluginId)!.pluginName} card testid={`kbd-plugin-${pluginId}`}>
						{rows.map((row) => {
							const active = rebinding === row.id;
							return (
								<div key={row.id}>
									<SettingsRow
										label={row.name}
										hint={`${pluginShortcutScopeLabel(row)}${row.reason ? ` · Inactive: ${row.reason}` : ""}${row.priorityOver ? ` · Takes priority over ${row.priorityOver} while this view is focused` : ""}`}
										testid={`kbd-row-${row.id}`}
									>
										<span className="flex shrink-0 items-center gap-2">
											<Keycaps binding={row.binding} capturing={active} emptyLabel="Unbound" />
											{active ? (
												<Button
													type="button"
													size="xs"
													variant="ghost"
													onClick={() => { setRebinding(null); setRebindError(null); }}
													className="text-muted-foreground hover:text-foreground"
												>
													Cancel
												</Button>
											) : (
												<>
													<Button
														type="button"
														size="xs"
														variant="ghost"
														data-testid={`kbd-rebind-${row.id}`}
														onClick={() => beginRebind(row.id)}
														className="text-muted-foreground hover:text-foreground"
													>
														Rebind
													</Button>
													{row.binding && (
														<Button
															type="button"
															size="xs"
															variant="ghost"
															data-testid={`kbd-clear-${row.id}`}
															onClick={() => { saveOverrides(nextOverrides(loadOverrides(), row.id, "")); setNonce(n => n + 1); }}
															className="text-muted-foreground hover:text-foreground"
														>
															Clear
														</Button>
													)}
													{overrides[row.id] !== undefined && (
														<Button
															type="button"
															size="xs"
															variant="ghost"
															data-testid={`kbd-reset-${row.id}`}
															onClick={() => { saveOverrides(nextOverrides(loadOverrides(), row.id, null)); setNonce(n => n + 1); }}
															className="text-muted-foreground hover:text-foreground"
														>
															Reset
														</Button>
													)}
												</>
											)}
										</span>
									</SettingsRow>
									{active && rebindError && (
										<p role="alert" className="pb-2 text-xs text-destructive">{rebindError}</p>
									)}
								</div>
							);
						})}
					</SettingsGroup>
				);
			})}

			{visibleScopes.length === 0 && visiblePluginIds.length === 0 && (
				<p className="py-4 text-center text-xs text-muted-foreground">No shortcuts match “{filter}”.</p>
			)}

			<div className="flex items-center justify-between gap-3 pt-1">
				{unsaved
					? <span role="alert" data-testid="kbd-unsaved" className="text-xs text-destructive">Your shortcuts can't be saved right now. Changes will be lost when you restart the app.</span>
					: <span className="text-xs text-muted-foreground/70">Saved on this device. Only the shortcuts you changed are kept.</span>}
				<button
					type="button"
					onClick={resetAll}
					data-testid="kbd-reset-all"
					className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
				>
					Reset all to defaults
				</button>
			</div>
		</div>
	);
}