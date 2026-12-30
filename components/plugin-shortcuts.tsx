"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { KEYBOARD_ACTIONS, KEYMAP_CHANGED_EVENT, loadOverrides, pluginDisplayName, pluginShortcutId, pluginShortcutMatches, resolvePluginShortcuts, eventBinding, focusKeepsKey, keyOrigin, type PluginAction, type PluginPageActionContext, type PluginShortcutCandidate, type KeymapOverrides } from "@/src/core";
import { translateEn, useT, type Translate } from "@/components/i18n";
import { usePlugins } from "./plugins";
import type { FrontendPlugin, PluginFrontendManager } from "./plugin-manager";
import { isInteractionElementVisible, type InteractionLayersController } from "./interaction-layers";
import { claimHeldKey, type HeldRepeat } from "./held-keys";
import { findCurrentSurfaceBoundary } from "./plugin-surface-targets";

export function pluginShortcutCandidates(plugins: readonly FrontendPlugin[], translate: Translate = translateEn): PluginShortcutCandidate[] {
	return plugins.flatMap(plugin => !plugin.info.enabled || plugin.phase !== "active" ? [] : (plugin.shortcuts ?? []).flatMap(({ actionId, shortcut }) => {
		const action = plugin.actions.find(action => action.id === actionId);
		return action ? [{ id: pluginShortcutId(plugin.info.id, actionId), pluginId: plugin.info.id, actionId, pluginName: pluginDisplayName(plugin.info, translate), name: action.name, shortcut }] : [];
	}));
}
export function coreShortcutBindings(overrides: KeymapOverrides = loadOverrides()): Map<string, string> {
	return new Map(KEYBOARD_ACTIONS.filter(action => !action.displayOnly).flatMap(action => {
		const binding = overrides[action.id] ?? action.binding;
		return binding ? [[binding, action.label] as const] : [];
	}));
}
export function useKeymapRevision() {
	const [revision, setRevision] = useState(0);
	useEffect(() => {
		const changed = () => setRevision(value => value + 1);
		window.addEventListener(KEYMAP_CHANGED_EVENT, changed);
		window.addEventListener("storage", changed);
		return () => { window.removeEventListener(KEYMAP_CHANGED_EVENT, changed); window.removeEventListener("storage", changed); };
	}, []);
	return revision;
}
export function usePluginShortcutRows() {
	const { snapshot } = usePlugins();
	useKeymapRevision();
	const t = useT();
	const candidates = pluginShortcutCandidates(snapshot.plugins, t), overrides = loadOverrides();
	return { candidates, rows: resolvePluginShortcuts(candidates, overrides, coreShortcutBindings(overrides)) };
}
export function usePluginShortcutPage(pathname: string, read: () => PluginPageActionContext | undefined) {
	const { manager } = usePlugins();
	const latest = useRef(read); latest.current = read;
	useLayoutEffect(() => manager?.registerShortcutPage(pathname, () => latest.current()), [manager, pathname]);
}
export function pluginShortcutScopeLabel(candidate: PluginShortcutCandidate, translate: Translate = translateEn): string {
	const scope = candidate.shortcut.scope;
	return scope === "app" ? translate("settings.keyboard.appWide") : [...(scope.sessions ?? []).map(kind => translate(kind === "teaching" ? "settings.keyboard.teaching" : kind === "free" ? "settings.keyboard.free" : "settings.keyboard.practice")), ...(scope.views?.length ? [translate("settings.keyboard.views", { views: scope.views.join(", ") })] : [])].join(" · ");
}

/** The registered plugin view holding the keys: the one containing focus, or
 * the page window covering the page when focus fell outside every view. */
function focusedPluginView(target: EventTarget | null, cover: HTMLElement | null) {
	const root = (target as Element | null)?.closest?.("[data-plugin-shortcut-view]") ?? cover?.closest("[data-plugin-shortcut-view]");
	return root ? { pluginId: root.getAttribute("data-plugin-shortcut-owner"), viewId: root.getAttribute("data-plugin-shortcut-view")! } : undefined;
}

/** The one action this key goes to now, and where it was pressed. */
function resolveShortcut(event: KeyboardEvent, manager: PluginFrontendManager, controller: InteractionLayersController, viewOnly: boolean) {
	if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.getModifierState?.("AltGraph")) return;
	if (focusKeepsKey(event)) return;
	const binding = eventBinding(event), snapshot = manager.getSnapshot();
	const rows = resolvePluginShortcuts(pluginShortcutCandidates(snapshot.plugins), loadOverrides(), coreShortcutBindings()).filter(row => row.binding === binding && row.status === "active");
	if (!rows.length) return;
	// The event's original foreground and current foreground must agree. A leaf
	// closing/opening UI cannot make this same physical key reach another owner.
	const original = controller.getEventOwner(event), foreground = controller.getTopLayerFor(event.target);
	if (original !== foreground) return;
	let page: PluginPageActionContext | undefined;
	try { page = manager.shortcutPageContext(); } catch { return; }
	if (!page) return;
	const view = focusedPluginView(event.target, foreground?.kind === "view" ? foreground.rootRef.current : null);
	const inView = ({ pluginId, shortcut: { scope } }: PluginShortcutCandidate) =>
		pluginId === view?.pluginId && scope !== "app" && !!scope.views?.includes(view.viewId);
	// Over a question or core key, the view wins only while it holds focus, or
	// covers the page while nothing does.
	const target = event.target as Element | null;
	const holdsKeys = !!target?.closest?.("[data-plugin-shortcut-view]") || target === target?.ownerDocument?.body;
	const eligible = rows.filter(row => {
		if ((viewOnly || row.priorityOver) && !(holdsKeys && inView(row))) return false;
		if (!inView(row) && !pluginShortcutMatches(row, page)) return false;
		if (!foreground) return true;
		const root = foreground.rootRef.current;
		return foreground.kind === "view" && root?.getAttribute("data-plugin-shortcut-owner") === row.pluginId &&
			!!findCurrentSurfaceBoundary(document)?.body.contains(root);
	});
	// The focused view goes before shortcuts that only belong to the page.
	const focused = eligible.filter(inView), chosen = focused.length ? focused : eligible;
	if (chosen.length !== 1) return;
	const row = chosen[0]!, plugin = snapshot.plugins.find(plugin => plugin.info.id === row.pluginId), action = plugin?.actions.find(action => action.id === row.actionId);
	return action ? { row, action, page, foreground } : undefined;
}

/** False when the action is busy or disabled. */
const runShortcut = (manager: PluginFrontendManager, pluginId: string, action: PluginAction, page: PluginPageActionContext) =>
	manager.tryRunAction(pluginId, action, () => ({ ...page, placement: "keyboard" }));

const pageIdentity = (page: PluginPageActionContext) => page.surface === "session" ? `session ${page.sessionId}`
	: page.surface === "plugin-view" ? `view ${page.pluginId} ${page.viewId}` : `app ${page.pathname}`;

/** Repeats of a held press go to the action that took it, or nowhere. */
function repeatShortcut(press: KeyboardEvent, first: NonNullable<ReturnType<typeof resolveShortcut>>,
	manager: PluginFrontendManager, controller: InteractionLayersController, viewOnly: boolean): HeldRepeat {
	const origin = keyOrigin(press);
	return event => {
		if (keyOrigin(event) !== origin || origin && !isInteractionElementVisible(origin as HTMLElement)) return false;
		const next = resolveShortcut(event, manager, controller, viewOnly);
		if (!next || next.action !== first.action || next.foreground?.id !== first.foreground?.id ||
			pageIdentity(next.page) !== pageIdentity(first.page)) return false;
		// A repeat of a busy or disabled action is dropped, not queued.
		runShortcut(manager, next.row.pluginId, next.action, next.page);
		return true;
	};
}

/** Window-bubble fallback only; never an independent low-level plugin listener.
 * Claims the press it runs, along with its repeats. */
export function dispatchPluginActionShortcut(event: KeyboardEvent, manager: PluginFrontendManager | null, controller: InteractionLayersController | null,
	/** Only the focused view's own actions, which go before question and core keys. */
	{ viewOnly = false } = {}): boolean {
	if (!manager || !controller || event.repeat) return false;
	const found = resolveShortcut(event, manager, controller, viewOnly);
	if (!found || !runShortcut(manager, found.row.pluginId, found.action, found.page)) return false;
	event.preventDefault();
	claimHeldKey(event, found.row.shortcut.repeat ? repeatShortcut(event, found, manager, controller, viewOnly) : undefined);
	return true;
}
