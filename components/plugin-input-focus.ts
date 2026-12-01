"use client";

import { isInputShortcutScopeEligible, isInteractionScopeEligible } from "./interaction-scope";
import type { InteractionLayersController } from "./interaction-layers";

/** Only the currently focused plugin control can claim these shortcuts.
 * Merely mounting a widget never changes the core fallback. */
export type PluginInputShortcut = "toggle-dictation" | "open-model-picker" | "cycle-thinking";
export type PluginInputFocusHandlers = {
	toggleDictation?: () => void;
	cycleModel?: () => void;
	cycleThinking?: () => void;
};

const claims = new Map<HTMLElement, PluginInputFocusHandlers>();

export function claimPluginInputFocus(root: HTMLElement, handlers: PluginInputFocusHandlers): () => void {
	claims.set(root, handlers);
	return () => {
		if (claims.get(root) === handlers) claims.delete(root);
	};
}

export function dispatchFocusedPluginShortcut(action: string, controller?: InteractionLayersController | null): boolean {
	const keys: Partial<Record<string, keyof PluginInputFocusHandlers>> = {
		"toggle-dictation": "toggleDictation",
		"open-model-picker": "cycleModel",
		"cycle-thinking": "cycleThinking",
	};
	const key = Object.hasOwn(keys, action) ? keys[action] : undefined;
	if (!key || typeof document === "undefined") return false;
	const focused = document.activeElement;
	if (!focused) return false;
	const popupOriginAction = action === "open-model-picker" || action === "cycle-thinking";
	const eligible = (root: HTMLElement) => popupOriginAction
		? isInputShortcutScopeEligible(root, controller)
		: isInteractionScopeEligible(root, controller);
	// Walk outward so a standalone control nested in a preset owns its
	// own matching action, while the preset can supply the other actions.
	for (let node: Element | null = focused; node; node = node.parentElement) {
		const root = node as HTMLElement;
		const handler = claims.get(root)?.[key];
		if (handler && eligible(root)) {
			handler();
			return true;
		}
	}
	// Portaled popup focus is outside the widget DOM. Resolve only its own
	// origin profile, never a mounted core/background control.
	if (popupOriginAction && controller) {
		const origins = [...claims.keys()].filter(root => controller.isPopupOrigin(root));
		origins.sort((a, b) => a.contains(b) ? 1 : b.contains(a) ? -1 : 0);
		for (const root of origins) {
			const handler = claims.get(root)?.[key];
			if (handler) { handler(); return true; }
		}
	}
	return false;
}
