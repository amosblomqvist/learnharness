"use client";

/**
 * ENTER SUBMITS from anywhere on the page (owner round 6, 2026-10-05): the
 * learner dictates into a field without ever focusing it.
 *
 * One window listener decides, after every focused control's own handler and
 * only for an Enter nothing has claimed:
 * - dialogs and menus keep native Enter;
 * - typing surfaces keep their Enter;
 * - a keyboard-focused control activates;
 * - otherwise the page's main action runs: open the waiting check, else
 *   submit the open question or practice, else what the composer would do.
 * A mouse-focused control is never pressed by Enter.
 */

import { useEffect, useRef, type RefObject } from "react";
import { keyOrigin, isTypingSurface } from "@/src/core";
import { isKeyboardFocused, isInDialogOrMenu, trackFocusOrigin } from "./focus-origin";
import { claimHeldKey, trackHeldKeys } from "./held-keys";
import { useOptionalInteractionLayers, type InteractionLayersController } from "./interaction-layers";
import { isShownOnPage } from "./plugin-input-focus";
import { pluginQuestionKeySuppressed, composingQuestionKey } from "./plugin-question-keys";

const CONTROLS = "button, summary, a[href], area[href], input, select, textarea, [tabindex]:not([tabindex='-1']), [data-tool-payload], " +
	["button", "link", "option", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "slider", "treeitem", "gridcell", "combobox"]
		.map(role => `[role='${role}']`).join(", ");

/** The waiting check comes before the open question, and that before the composer. */
const RANKS = { open: 0, submit: 1, compose: 2 };
export interface EnterOptions {
	rank?: keyof typeof RANKS;
	/** Also answer Mod+Enter from outside a control. */
	modified?: boolean;
	enabled?: boolean;
}
interface MainAction extends Required<Omit<EnterOptions, "enabled">> {
	scope: () => HTMLElement | null;
	controller: InteractionLayersController | null;
	/** False when there is nothing to do; the event is then left alone. */
	run: () => boolean | void;
}
const actions = new Set<MainAction>();

/** The focused control, when the mouse put focus on it. */
export function mouseFocusedControl(event: KeyboardEvent): Element | null {
	const control = keyOrigin(event)?.closest?.(CONTROLS);
	if (!control || isInDialogOrMenu(control)) return null;
	return isTypingSurface(event) || isKeyboardFocused(control) ? null : control;
}

function onEnter(event: KeyboardEvent): void {
	if (event.key !== "Enter" || event.defaultPrevented || composingQuestionKey(event) || pluginQuestionKeySuppressed(event)) return;
	const origin = keyOrigin(event);
	if (isInDialogOrMenu(origin)) return;
	const mouse = !!mouseFocusedControl(event);
	if (mouse) event.preventDefault();
	if (event.repeat || event.altKey || event.shiftKey || isTypingSurface(event)) return;
	const control = origin?.closest?.(CONTROLS);
	const modified = event.metaKey || event.ctrlKey;
	// A keyboard-focused control activates itself.
	if (control && (!mouse || modified)) return;
	// A side question keeps its keys.
	if (origin?.closest?.('[data-testid="side-thread"]')) return;
	for (const action of [...actions].sort((a, b) => RANKS[a.rank] - RANKS[b.rank])) {
		if ((modified && !action.modified) || !isShownOnPage(action.scope(), action.controller)) continue;
		if (action.run() !== false) {
			event.preventDefault();
			claimHeldKey(event);
		}
		return;
	}
}

let installed: { win: Window; count: number; release: () => void } | null = null;

/** The app shell and every main action share one listener per window. */
export function installEnterDispatch(win: Window): () => void {
	if (installed?.win !== win) {
		installed?.release();
		const releases = [trackHeldKeys(win), trackFocusOrigin(win)];
		win.addEventListener("keydown", onEnter);
		installed = { win, count: 0, release: () => {
			win.removeEventListener("keydown", onEnter);
			for (const release of releases) release();
		} };
	}
	const mine = installed;
	mine.count++;
	return () => {
		if (--mine.count > 0 || installed !== mine) return;
		mine.release();
		installed = null;
	};
}

/** Mount-scoped: offer this surface's main action to Enter. */
export function useEnterSubmits(submit: () => boolean | void, scopeRef?: RefObject<HTMLElement | null>,
	{ rank = "submit", modified = false, enabled = true }: EnterOptions = {}): void {
	const controller = useOptionalInteractionLayers();
	const submitRef = useRef(submit);
	submitRef.current = submit;
	useEffect(() => {
		if (!enabled) return;
		const release = installEnterDispatch(window);
		const action: MainAction = { rank, modified, controller, run: () => submitRef.current(),
			scope: () => scopeRef ? scopeRef.current : document.body };
		actions.add(action);
		return () => { actions.delete(action); release(); };
	}, [controller, scopeRef, rank, modified, enabled]);
}
