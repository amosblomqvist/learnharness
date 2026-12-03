"use client";

// Enter submits from anywhere, because dictation types into the dock without focusing it.
// A pointer-clicked button keeps focus, so Enter must submit rather than re-click it;
// only keyboard-focused buttons and buttons in an open overlay keep native Enter.

import { useEffect, useRef, type RefObject } from "react";
import { useInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./interaction-scope";
import { composingQuestionKey } from "./ime";
import { isTypingSurface } from "@/src/core";

const OVERLAY_ROOTS = '[data-lh-menu], [data-radix-popper-content-wrapper], [role="menu"], [role="dialog"]';

export function buttonKeepsNativeEnter(el: HTMLElement): boolean {
	if (el.matches(":focus-visible")) return true;
	return !!el.closest(OVERLAY_ROOTS);
}

export function useEnterSubmits(submit: () => void, scopeRef?: RefObject<HTMLElement | null>): void {
	const controller = useInteractionLayers();
	const submitRef = useRef(submit);
	submitRef.current = submit;
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Enter" || e.defaultPrevented || composingQuestionKey(e)) return;
			if (!isInteractionScopeEligible(scopeRef ? scopeRef.current : document.body, controller)) return;
			if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
			if (isTypingSurface(e)) return;
			const target = e.target as HTMLElement | null;
			if (target?.tagName === "BUTTON" && buttonKeepsNativeEnter(target)) return;
			e.preventDefault();
			submitRef.current();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [controller, scopeRef]);
}
