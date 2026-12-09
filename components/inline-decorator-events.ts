"use client";

import { useEffect, type RefObject } from "react";
import type { PluginInlineDecoratorEvent, PluginInlineDecoratorScope } from "@/src/core";
import type { InteractionLayersController } from "./interaction-layers";
import {
	cleanKatexText,
	isInlineDecoratorScope,
	isTransparentInlineStyle,
} from "./md-inline-decorators";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import type { PluginFrontendManager } from "./plugin-manager";

const POINTER_FOCUS_SUPPRESSION_MS = 300;

function targetElement(target: EventTarget | null): Element | null {
	if (!target || typeof target !== "object" || !("nodeType" in target)) return null;
	const node = target as Node;
	return node.nodeType === 1 ? (node as Element) : node.parentElement;
}

function findDecoratorSpan(target: EventTarget | null, root: HTMLElement): HTMLElement | null {
	const element = targetElement(target);
	const span = element?.closest<HTMLElement>("[data-plugin-decorator]") ?? null;
	if (!span || !root.contains(span)) return null;
	if (span.closest("button, a, summary")) return null;
	return span;
}

function normalizePointerType(value: unknown): "mouse" | "pen" | "touch" {
	if (value === "pen" || value === "touch") return value;
	return "mouse";
}

function isHiddenMathElement(element: Element): boolean {
	if (element.classList?.contains("katex-mathml")) return true;
	const styleColor = (element as HTMLElement).style?.color;
	if (typeof styleColor === "string" && styleColor.trim().toLowerCase() === "transparent") return true;
	return isTransparentInlineStyle(element.getAttribute("style"));
}

function extractDecoratorMatchedText(span: HTMLElement): string {
	let out = "";
	const walk = (node: Node) => {
		for (let child = node.firstChild; child; child = child.nextSibling) {
			if (child.nodeType === 3) {
				out += (child as Text).data;
			} else if (child.nodeType === 1) {
				const element = child as Element;
				if (!isHiddenMathElement(element)) walk(element);
			}
		}
	};
	walk(span);
	return cleanKatexText(out);
}

function buildDecoratorEvent(
	span: HTMLElement,
	inputType: PluginInlineDecoratorEvent["inputType"],
	fallbackSourceMessageId?: string,
): { qualifiedId: string; detail: PluginInlineDecoratorEvent } | null {
	const qualifiedId = span.getAttribute("data-plugin-decorator");
	const key = span.getAttribute("data-decorator-key");
	const scopeRaw = span.getAttribute("data-decorator-scope");
	if (!qualifiedId || !key || !isInlineDecoratorScope(scopeRaw)) return null;
	const scope: PluginInlineDecoratorScope = scopeRaw;
	const sourceMessageId =
		span.closest("[data-source-message-id]")?.getAttribute("data-source-message-id") ??
		fallbackSourceMessageId ??
		undefined;
	return {
		qualifiedId,
		detail: {
			element: span,
			key,
			matchedText: extractDecoratorMatchedText(span),
			scope,
			...(sourceMessageId ? { sourceMessageId } : {}),
			inputType,
		},
	};
}

/** Attach one delegated listener set on a session scope root for all inline plugin decorators. */
export function attachInlineDecoratorEvents({
	root,
	manager,
	controller,
	now = () => Date.now(),
}: {
	root: HTMLElement;
	manager: Pick<PluginFrontendManager, "dispatchInlineDecoratorEvent">;
	controller?: InteractionLayersController | null;
	now?: () => number;
}): () => void {
	const doc = root.ownerDocument;
	const view = doc.defaultView;
	const ObserverCtor = view?.MutationObserver ?? globalThis.MutationObserver;
	let hoveredSpan: HTMLElement | null = null;
	let hoveredInput: PluginInlineDecoratorEvent["inputType"] = "mouse";
	let hoveredSourceMessageId: string | undefined;
	let focusedSpan: HTMLElement | null = null;
	let focusedSourceMessageId: string | undefined;
	let pointerDownActive = false;
	let lastPointerInteractionAt = -Infinity;
	let lastPointerType: "mouse" | "pen" | "touch" = "mouse";
	let observer: MutationObserver | null = null;
	let observing = false;

	const isLive = (span: HTMLElement | null): boolean =>
		Boolean(span && span.isConnected && root.contains(span));

	const emit = (
		span: HTMLElement,
		kind: "enter" | "leave" | "activate",
		inputType: PluginInlineDecoratorEvent["inputType"],
		fallbackSourceMessageId?: string,
	) => {
		const payload = buildDecoratorEvent(span, inputType, fallbackSourceMessageId);
		if (!payload) return;
		manager.dispatchInlineDecoratorEvent(payload.qualifiedId, kind, payload.detail);
	};

	const syncObserver = () => {
		const needsObserver = Boolean(hoveredSpan || focusedSpan);
		if (needsObserver && !observing) {
			if (typeof ObserverCtor === "function") {
				if (!observer) observer = new ObserverCtor(() => pruneDetached());
				observer.observe(root, { childList: true, subtree: true });
				observing = true;
			}
		} else if (!needsObserver && observing) {
			observer?.disconnect();
			observing = false;
		}
	};

	const clearHover = () => {
		if (!hoveredSpan) return;
		const span = hoveredSpan;
		const input = hoveredInput;
		const sourceMessageId = hoveredSourceMessageId;
		hoveredSpan = null;
		hoveredSourceMessageId = undefined;
		syncObserver();
		emit(span, "leave", input, sourceMessageId);
	};

	const clearFocus = () => {
		if (!focusedSpan) return;
		const span = focusedSpan;
		const sourceMessageId = focusedSourceMessageId;
		focusedSpan = null;
		focusedSourceMessageId = undefined;
		syncObserver();
		emit(span, "leave", "keyboard", sourceMessageId);
	};

	const pruneDetached = () => {
		if (hoveredSpan && !isLive(hoveredSpan)) clearHover();
		if (focusedSpan && !isLive(focusedSpan)) clearFocus();
	};

	const recoverReleasedPointer = (pointerEvent: PointerEvent) => {
		if (pointerDownActive && typeof pointerEvent.buttons === "number" && pointerEvent.buttons === 0) {
			pointerDownActive = false;
			lastPointerInteractionAt = now();
		}
	};

	const isKeyboardFocusVisible = (element: HTMLElement): boolean => {
		if (pointerDownActive || now() - lastPointerInteractionAt < POINTER_FOCUS_SUPPRESSION_MS) {
			return false;
		}
		try {
			if (typeof element.matches === "function") {
				return element.matches(":focus-visible");
			}
		} catch {
			// Synthetic DOM environments (e.g., linkedom) may not support :focus-visible;
			// fall back to the pointer suppression guard above.
			return true;
		}
		return false;
	};

	const onDocPointerDown = (event: Event) => {
		pointerDownActive = true;
		lastPointerInteractionAt = now();
		lastPointerType = normalizePointerType((event as PointerEvent).pointerType);
	};

	const onDocPointerEnd = () => {
		pointerDownActive = false;
		lastPointerInteractionAt = now();
	};

	const onDocPointerMove = (event: Event) => {
		recoverReleasedPointer(event as PointerEvent);
		pruneDetached();
	};

	const onWindowBlur = () => {
		pointerDownActive = false;
		clearHover();
		if (focusedSpan && !isLive(focusedSpan)) clearFocus();
	};

	const onDocKeyDown = (event: Event) => {
		if ((event as KeyboardEvent).repeat) return;
		pointerDownActive = false;
		lastPointerInteractionAt = -Infinity;
	};

	const onPointerOver = (event: Event) => {
		const pointerEvent = event as PointerEvent;
		recoverReleasedPointer(pointerEvent);
		pruneDetached();
		if (pointerDownActive || (typeof pointerEvent.buttons === "number" && pointerEvent.buttons !== 0)) return;
		const span = findDecoratorSpan(event.target, root);
		if (!span || span === hoveredSpan) return;
		const related = targetElement(pointerEvent.relatedTarget);
		if (related && span.contains(related)) return;
		if (!isInteractionScopeEligible(span, controller)) return;
		if (hoveredSpan && hoveredSpan !== span) clearHover();
		hoveredSpan = span;
		hoveredInput = normalizePointerType(pointerEvent.pointerType);
		hoveredSourceMessageId = span.closest("[data-source-message-id]")?.getAttribute("data-source-message-id") ?? undefined;
		syncObserver();
		emit(span, "enter", hoveredInput, hoveredSourceMessageId);
	};

	const onPointerOut = (event: Event) => {
		const pointerEvent = event as PointerEvent;
		const span = findDecoratorSpan(event.target, root);
		if (!span || span !== hoveredSpan) return;
		const related = targetElement(pointerEvent.relatedTarget);
		if (related && span.contains(related)) return;
		clearHover();
	};

	const onFocusIn = (event: Event) => {
		pruneDetached();
		const span = findDecoratorSpan(event.target, root);
		if (!span) return;
		if (!isInteractionScopeEligible(span, controller)) return;
		if (!isKeyboardFocusVisible(span)) return;
		if (focusedSpan && focusedSpan !== span) clearFocus();
		focusedSpan = span;
		focusedSourceMessageId = span.closest("[data-source-message-id]")?.getAttribute("data-source-message-id") ?? undefined;
		syncObserver();
		emit(span, "enter", "keyboard", focusedSourceMessageId);
	};

	const onFocusOut = (event: Event) => {
		const span = findDecoratorSpan(event.target, root);
		if (!span || span !== focusedSpan) return;
		clearFocus();
	};

	const onClick = (event: Event) => {
		const span = findDecoratorSpan(event.target, root);
		if (!span) return;
		if (!isInteractionScopeEligible(span, controller)) return;
		const selection = doc.defaultView?.getSelection?.() ?? globalThis.window?.getSelection?.();
		if (selection && !selection.isCollapsed) return;
		emit(span, "activate", lastPointerType);
	};

	const onKeyDown = (event: Event) => {
		const keyboardEvent = event as KeyboardEvent;
		if (
			keyboardEvent.defaultPrevented ||
			keyboardEvent.isComposing ||
			keyboardEvent.altKey ||
			keyboardEvent.ctrlKey ||
			keyboardEvent.metaKey
		) {
			return;
		}
		if (keyboardEvent.key !== "Enter" && keyboardEvent.key !== " ") return;
		const span = findDecoratorSpan(event.target, root);
		if (!span) return;
		if (!isInteractionScopeEligible(span, controller)) return;
		keyboardEvent.preventDefault();
		keyboardEvent.stopPropagation();
		emit(span, "activate", "keyboard");
	};

	const unsubscribeLayers = controller?.subscribe(() => {
		if (hoveredSpan && (!isLive(hoveredSpan) || !isInteractionScopeEligible(hoveredSpan, controller))) clearHover();
		if (focusedSpan && (!isLive(focusedSpan) || !isInteractionScopeEligible(focusedSpan, controller))) clearFocus();
	});

	doc.addEventListener("pointerdown", onDocPointerDown, true);
	doc.addEventListener("pointerup", onDocPointerEnd, true);
	doc.addEventListener("pointercancel", onDocPointerEnd, true);
	doc.addEventListener("pointermove", onDocPointerMove, true);
	doc.addEventListener("keydown", onDocKeyDown, true);
	view?.addEventListener("blur", onWindowBlur);
	root.addEventListener("pointerover", onPointerOver);
	root.addEventListener("pointerout", onPointerOut);
	root.addEventListener("focusin", onFocusIn);
	root.addEventListener("focusout", onFocusOut);
	root.addEventListener("click", onClick);
	root.addEventListener("keydown", onKeyDown);

	return () => {
		clearHover();
		clearFocus();
		observer?.disconnect();
		observing = false;
		unsubscribeLayers?.();
		doc.removeEventListener("pointerdown", onDocPointerDown, true);
		doc.removeEventListener("pointerup", onDocPointerEnd, true);
		doc.removeEventListener("pointercancel", onDocPointerEnd, true);
		doc.removeEventListener("pointermove", onDocPointerMove, true);
		doc.removeEventListener("keydown", onDocKeyDown, true);
		view?.removeEventListener("blur", onWindowBlur);
		root.removeEventListener("pointerover", onPointerOver);
		root.removeEventListener("pointerout", onPointerOut);
		root.removeEventListener("focusin", onFocusIn);
		root.removeEventListener("focusout", onFocusOut);
		root.removeEventListener("click", onClick);
		root.removeEventListener("keydown", onKeyDown);
	};
}

/** React hook binding delegated inline decorator events onto the session root ref. */
export function useInlineDecoratorEvents(
	rootRef: RefObject<HTMLElement | null>,
	manager: PluginFrontendManager | null,
	controller?: InteractionLayersController | null,
): void {
	useEffect(() => {
		const root = rootRef.current;
		if (!root || !manager) return;
		return attachInlineDecoratorEvents({ root, manager, controller });
	}, [rootRef, manager, controller]);
}
