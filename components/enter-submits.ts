"use client";

/**
 * ENTER SUBMITS — regardless of where focus is (owner round 6, 2026-10-05).
 * The dictation reality: the learner dictates into the dock's field without
 * ever focusing it, so Enter must submit from ANYWHERE — body focus, a
 * scroll, a stray link. The field's own Enter handler still fires first
 * when it IS focused (this listener sits at the window level, bubble's last
 * stop) — one law, two entry points, no double submit (the focused field's
 * handler claims the event via its own keydown; this hook skips typing
 * surfaces entirely).
 *
 * What the window listener refuses to touch:
 * - keyboard-focused transcript summaries — Enter opens or closes the
 *   native disclosure; a pointer-clicked summary still leaves Enter to us;
 * - keyboard-focused tool payloads — a learner navigating a scroll box
 *   should not reveal or submit a pending question from that box;
 * - typing surfaces (input/textarea/select/contenteditable) — the focused
 *   surface owns its Enter (the dock field, the composer, settings);
 * - focused app dropdowns — Enter opens the menu or activates its choice;
 * - modified Enter (⇧↵ is a newline, ⌘/Ctrl↵ belongs to the surface).
 *
 * BUTTONS — the pointer/keyboard split (owner, keyboard round 2026-10-10):
 * a mouse click on a transcript control (a thinking toggle, a copy button)
 * leaves focus ON that button; the learner's next Enter must SUBMIT, not
 * re-activate the toggle — the report that born this rule. But two button
 * populations keep native Enter-activates:
 *   1. KEYBOARD-focused buttons — :focus-visible means focus arrived by
 *      keyboard (the arrow-walked menus; Tab is dead app-wide, so this
 *      only happens inside overlays);
 *   2. buttons inside an OPEN OVERLAY — menus walk focus with arrows and
 *      Enter activates the walked button natively (menu-shell's contract),
 *      dialogs are their own surfaced layer (the ONE-ESC LAW's layers).
 * The pointer-clicked transcript button fails both tests → Enter is ours
 * (preventDefault also suppresses the browser's default activation, so
 * the toggle does not fire underneath the submit).
 *
 * The submit callbacks self-guard (empty thinking / canSubmit) — this hook
 * never checks answer validity, only focus honesty.
 */

import { useEffect, useRef, type RefObject } from "react";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { pluginQuestionKeySuppressed, composingQuestionKey } from "./plugin-question-keys";
import { isTypingSurface } from "@/src/core";
import { rightPanelOrigin } from "./right-panel-state";
import { isFocusedThinSelectKey } from "./thin-select-keys";

/** Overlay roots whose buttons keep native Enter (hand-rolled menus mark
 *  themselves data-lh-menu; Radix poppers/dialogs carry their own attrs). */
const OVERLAY_ROOTS = '[data-lh-menu], [data-radix-popper-content-wrapper], [role="menu"], [role="dialog"]';

function hasKeyboardFocus(el: HTMLElement): boolean {
	// A selector engine without the pseudo (linkedom in tests) degrades
	// to pointer focus rather than throwing on every Enter.
	try { return el.matches(":focus-visible"); }
	catch { return false; }
}

/** A keyboard-walked button activates; an open overlay owns its buttons. */
export function buttonKeepsNativeEnter(el: HTMLElement): boolean {
	return hasKeyboardFocus(el) || !!el.closest(OVERLAY_ROOTS);
}

/** Scope the keyboard exemption to host transcript disclosures, not every
 *  native details element elsewhere in the app or in a plugin body. */
export function transcriptSummaryKeepsNativeEnter(el: HTMLElement | null): boolean {
	return el?.tagName === "SUMMARY" && el.hasAttribute("data-transcript-summary") && hasKeyboardFocus(el);
}

export function toolPayloadOwnsEnter(el: HTMLElement | null): boolean {
	return !!el?.hasAttribute("data-tool-payload") && hasKeyboardFocus(el);
}

/** Mount-scoped: while the dock is mounted (a problem/question is active),
 *  plain Enter submits unless a focused control owns it. */
export function useEnterSubmits(submit: () => void, scopeRef?: RefObject<HTMLElement | null>): void {
	const controller = useOptionalInteractionLayers();
	const submitRef = useRef(submit);
	submitRef.current = submit;
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Enter" || e.defaultPrevented || rightPanelOrigin(e.target) || pluginQuestionKeySuppressed(e) || composingQuestionKey(e)) return;
			if (!isInteractionScopeEligible(scopeRef ? scopeRef.current : document.body, controller)) return;
			if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
			if (isTypingSurface(e) || isFocusedThinSelectKey(e, controller)) return;
			const target = e.target as HTMLElement | null;
			if ((target?.tagName === "BUTTON" && buttonKeepsNativeEnter(target)) || transcriptSummaryKeepsNativeEnter(target) || toolPayloadOwnsEnter(target)) return;
			e.preventDefault();
			submitRef.current();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [controller, scopeRef]);
}
