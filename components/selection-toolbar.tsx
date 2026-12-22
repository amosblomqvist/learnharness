"use client";

import { isPhone } from "@/components/phone";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PluginIcon } from "@/components/plugin-icon";
import type { PluginSurfaceTarget } from "@/src/core";
import { Button } from "./ui/button";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { findCurrentSurfaceBoundary, findSurfaceBoundary } from "./plugin-surface-targets";
import { captureSelection, sameSelection, type CapturedSelection } from "./selection-text";
import type { SelectionAction } from "./selection-action-registry";
import {
	isSelectionRectVisible, observeSelectionActions, resolveSelectionActionPosition,
	type RectLike, type SelectionActionPoint,
} from "./selection-actions";

/** Resolve availability once per action per render. Native and plugin entries
 * share rendering; their adapters own synchronous admission on a fresh capture. */
export function resolveSelectionButtons(actions: readonly SelectionAction[], capture: CapturedSelection) {
	return actions.flatMap(action => {
		const state = action.availability(capture);
		return state ? [{ action, ...state }] : [];
	});
}

export function SelectionToolbarButtons({ buttons, onInvoke }: {
	buttons: ReturnType<typeof resolveSelectionButtons>;
	onInvoke: (action: SelectionAction) => void;
}) {
	return <>
		{buttons.map(({ action, disabledLabel, busy }) => {
			const NativeIcon = typeof action.icon === "string" ? undefined : action.icon;
			return <Button key={action.key} type="button" size="xs" variant="outline"
				disabled={disabledLabel !== null || busy} aria-busy={busy || undefined}
				aria-label={disabledLabel ?? action.ariaLabel ?? action.name}
				title={disabledLabel ?? action.name}
				className="min-w-0 max-w-full bg-popover shadow-md dark:bg-popover dark:hover:bg-accent"
				// Keep the learner's selection alive through the click.
				onPointerDown={event => event.preventDefault()}
				onClick={() => onInvoke(action)}>
				{typeof action.icon === "string" && action.icon ? <span aria-hidden="true" data-slot="button-icon"
					className="inline-flex size-3.5 shrink-0 items-center justify-center [&>svg]:size-full" dangerouslySetInnerHTML={{ __html: action.icon }} />
					: NativeIcon ? <NativeIcon aria-hidden="true" className="size-3.5" /> : <PluginIcon name={action.pluginIcon} className="size-3.5" />}
				<span className="truncate">{disabledLabel ?? action.name}</span>
			</Button>;
		})}
	</>;
}

/** Clip rects of every scrolling ancestor between a node and the viewport. */
function clipsFor(node: Node, viewport: HTMLElement): RectLike[] {
	const clips: RectLike[] = [viewport.getBoundingClientRect()];
	for (let element = node.parentElement; element && element !== viewport; element = element.parentElement) {
		const style = getComputedStyle(element);
		const clipX = style.overflowX !== "visible";
		const clipY = style.overflowY !== "visible";
		if (!clipX && !clipY) continue;
		const bounds = element.getBoundingClientRect();
		const left = bounds.left + element.clientLeft;
		const top = bounds.top + element.clientTop;
		clips.push({
			left: clipX ? left : -Infinity,
			right: clipX ? left + element.clientWidth : Infinity,
			top: clipY ? top : -Infinity,
			bottom: clipY ? top + element.clientHeight : Infinity,
		});
	}
	return clips;
}

/** Is any selected line box actually on screen (e.g. not scrolled away
 *  inside a code block's hidden overflow)? */
function selectionVisible(range: Range, viewport: HTMLElement): boolean {
	const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
	let node: Node | null = range.commonAncestorContainer.nodeType === Node.TEXT_NODE ? range.commonAncestorContainer : walker.nextNode();
	for (; node; node = walker.nextNode()) {
		if (!range.intersectsNode(node)) continue;
		const slice = document.createRange();
		slice.selectNodeContents(node);
		if (node === range.startContainer) slice.setStart(node, range.startOffset);
		if (node === range.endContainer) slice.setEnd(node, range.endOffset);
		if (!slice.toString().trim()) continue;
		const clips = clipsFor(node, viewport);
		if (Array.from(slice.getClientRects()).some((line) => isSelectionRectVisible(line, clips))) return true;
	}
	return false;
}

type ToolbarState = { viewport: HTMLElement; pageTarget: PluginSurfaceTarget; capture: CapturedSelection; position: SelectionActionPoint };

/** A visible, current native page instance is required for all actions. */
function activeTranscript(viewport: HTMLElement | null, pageTarget: PluginSurfaceTarget | undefined, controller: ReturnType<typeof useOptionalInteractionLayers>): viewport is HTMLElement {
	const boundary = findSurfaceBoundary(pageTarget);
	return !!boundary && isInteractionScopeEligible(viewport, controller) && !!viewport &&
		boundary.body.contains(viewport) && findCurrentSurfaceBoundary(viewport.ownerDocument) === boundary;
}

function visibleCapture(viewport: HTMLElement): CapturedSelection | null {
	const capture = captureSelection(viewport, viewport.ownerDocument.defaultView!.getSelection());
	return capture && isSelectionRectVisible(capture.range.getBoundingClientRect(), [viewport.getBoundingClientRect()]) && selectionVisible(capture.range, viewport) ? capture : null;
}

/** Only the selected transcript (or neutral document focus) can enter the
 * toolbar. Never intercept keys from a companion or another live field. */
function selectionKeyOrigin(event: KeyboardEvent, viewport: HTMLElement, toolbar: HTMLElement) {
	const doc = viewport.ownerDocument;
	const target = event.target;
	if (target === doc || target === doc.body || target === doc.documentElement) return true;
	if (!(target instanceof doc.defaultView!.Element)) return false;
	return toolbar.contains(target) || (viewport.contains(target) && !target.closest("button, input, textarea, select, [role=button], [contenteditable]"));
}

/** The floating toolbar over a tutor-text selection inside `viewport`. */
export function SelectionToolbar({ viewport, pageTarget, actions }: { viewport: HTMLElement | null; pageTarget: PluginSurfaceTarget | undefined; actions: readonly SelectionAction[] }) {
	const controller = useOptionalInteractionLayers();
	const [state, setState] = useState<ToolbarState | null>(null);
	const stateRef = useRef<ToolbarState | null>(null);
	const toolbarRef = useRef<HTMLDivElement>(null);
	const openerRef = useRef<HTMLElement | null>(null);
	const observerRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
	const actionsRef = useRef(actions);
	actionsRef.current = actions;
	const replaceState = (next: ToolbarState | null) => { stateRef.current = next; setState(next); };
	const current = state && state.viewport === viewport && state.pageTarget === pageTarget && activeTranscript(viewport, pageTarget, controller) ? state : null;
	const buttons = current ? resolveSelectionButtons(actions, current.capture) : [];

	// Re-clamp after a refresh or new registration changes the actual toolbar size.
	useLayoutEffect(() => {
		const toolbar = toolbarRef.current;
		if (!toolbar || !current) return;
		const rect = toolbar.getBoundingClientRect();
		const view = toolbar.ownerDocument.defaultView!;
		toolbar.style.left = `${Math.max(8, Math.min(current.position.x, view.innerWidth - rect.width - 8))}px`;
		toolbar.style.top = `${Math.max(8, Math.min(current.position.y, view.innerHeight - rect.height - 8))}px`;
	});

	useEffect(() => {
		if (!viewport || !pageTarget) return;
		const boundary = findSurfaceBoundary(pageTarget);
		if (!boundary) return;
		const doc = viewport.ownerDocument, view = doc.defaultView!;
		const clear = () => replaceState(null);
		const eligible = () => activeTranscript(viewport, pageTarget, controller);
		const update = (pointer: SelectionActionPoint | null) => {
			if (!eligible()) { clear(); return; }
			const capture = visibleCapture(viewport);
			if (!capture) { clear(); return; }
			const viewportRect = viewport.getBoundingClientRect();
			const lines = Array.from(capture.range.getClientRects());
			const onText = pointer !== null && lines.some((line) => pointer.x >= line.left - 8 && pointer.x <= line.right + 8 && pointer.y >= line.top - 8 && pointer.y <= line.bottom + 8);
			// iOS puts its own menu next to the selection; stay out of its way.
			const phonePosition = isPhone() ? { x: viewportRect.left + 8, y: viewportRect.top + 8 } : null;
			replaceState({ viewport, pageTarget, capture, position: phonePosition ?? resolveSelectionActionPosition({
				bounds: viewportRect, selectionRect: lines.at(-1) ?? capture.range.getBoundingClientRect(), pointer: onText ? pointer : null,
				viewport: { width: view.innerWidth, height: view.innerHeight },
			}) });
		};
		const observer = observeSelectionActions({ element: viewport, getActionElement: () => toolbarRef.current,
			restoreAfterScroll: true, onSelection: update, onDismiss: clear });
		observerRef.current = observer;
		const invalidate = () => { observer.cancel(); clear(); };
		const unsubscribe = controller?.subscribe(() => { if (!eligible()) invalidate(); });
		boundary.signal.addEventListener("abort", invalidate, { once: true });
		// The toolbar is transient chrome, not a modal or a blocking menu: a
		// popup layer would make Cite's destination field ineligible. Claim
		// only its actual local keys and defer to every foreground owner.
		const keys = (event: KeyboardEvent) => {
			const toolbar = toolbarRef.current;
			if (event.isComposing) return;
			if (event.key === "Escape") {
				// A focused toolbar gets its leaf handler. From selected text,
				// the local binding claims Escape only if no foreground owns it.
				if (toolbar?.contains(event.target as Node)) return;
				observer.cancel(); // also cancel a not-yet-shown toolbar
				const owns = toolbar && stateRef.current && eligible() && selectionKeyOrigin(event, viewport, toolbar) && !event.defaultPrevented;
				clear();
				if (!owns || controller?.getEventOwner(event)) return;
				controller?.claimEscape(event);
				event.preventDefault(); event.stopPropagation();
				return;
			}
			// Provider capture always prevents native Tab. This is an explicit
			// local binding, not native tab traversal.
			if (event.key !== "Tab" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || !toolbar || !eligible() ||
				toolbar.contains(event.target as Node) || !selectionKeyOrigin(event, viewport, toolbar)) return;
			const fresh = visibleCapture(viewport);
			if (!fresh || !stateRef.current || !sameSelection(stateRef.current.capture, fresh)) { invalidate(); return; }
			const first = toolbar.querySelector<HTMLButtonElement>("button:not([disabled])");
			if (!first) return;
			event.preventDefault(); event.stopPropagation();
			openerRef.current = doc.activeElement instanceof view.HTMLElement ? doc.activeElement : null;
			first.focus({ preventScroll: true });
		};
		doc.addEventListener("keydown", keys, true);
		doc.addEventListener("selectionchange", observer.selectionChanged);
		return () => {
			unsubscribe?.(); boundary.signal.removeEventListener("abort", invalidate);
			doc.removeEventListener("keydown", keys, true); doc.removeEventListener("selectionchange", observer.selectionChanged);
			observer.dispose(); observerRef.current = null; stateRef.current = null; openerRef.current = null;
		};
	}, [viewport, pageTarget, controller]);

	// iOS clears the selection before a tap becomes a click, and the actions
	// need it. Cancel the touch and press the button ourselves.
	const visible = !!current && buttons.length > 0;
	useEffect(() => {
		const toolbar = toolbarRef.current;
		if (!visible || !toolbar) return;
		const start = (event: TouchEvent) => { if (event.cancelable) event.preventDefault(); };
		const end = (event: TouchEvent) => { (event.target as Element).closest<HTMLButtonElement>("button:not([disabled])")?.click(); };
		toolbar.addEventListener("touchstart", start, { passive: false });
		toolbar.addEventListener("touchend", end);
		return () => { toolbar.removeEventListener("touchstart", start); toolbar.removeEventListener("touchend", end); };
	}, [visible]);

	if (!current || !buttons.length) return null;
	const doc = current.viewport.ownerDocument;
	const invoke = (displayed: SelectionAction) => {
		const shown = stateRef.current;
		const selected = shown === current && activeTranscript(viewport, pageTarget, controller) ? visibleCapture(viewport) : null;
		const action = actionsRef.current.find(action => action.key === displayed.key);
		if (!selected || !sameSelection(current.capture, selected)) {
			observerRef.current?.cancel(); replaceState(null); return;
		}
		if (!action?.invoke(selected)) { replaceState({ ...current, capture: selected }); return; }
		// Synchronous actions can focus another field/open a dialog, and async
		// work may settle long after another selection. Clear only this quote.
		const live = captureSelection(current.viewport, doc.defaultView!.getSelection());
		if (live && sameSelection(selected, live)) doc.defaultView!.getSelection()?.removeAllRanges();
		observerRef.current?.cancel(); replaceState(null);
	};
	return createPortal(<div ref={toolbarRef} role="toolbar" aria-label="Selection actions" data-testid="selection-toolbar"
		className="fixed z-50 flex max-h-[calc(100vh-1rem)] max-w-[calc(100vw-1rem)] flex-wrap gap-1 overflow-y-auto"
		style={{ left: current.position.x, top: current.position.y }}
		onKeyDown={event => {
			if (event.key === "Escape") {
				if (event.nativeEvent.isComposing || event.defaultPrevented || controller?.getEventOwner(event) || !activeTranscript(viewport, pageTarget, controller)) return;
				controller?.claimEscape(event);
				event.preventDefault(); event.stopPropagation();
				observerRef.current?.cancel(); replaceState(null);
				if (event.currentTarget.contains(doc.activeElement) && isInteractionScopeEligible(openerRef.current, controller)) openerRef.current?.focus({ preventScroll: true });
				return;
			}
			event.stopPropagation();
			if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			const enabled = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not([disabled])")];
			const index = enabled.indexOf(doc.activeElement as HTMLButtonElement);
			const next = event.key === "Home" ? enabled[0] : event.key === "End" ? enabled.at(-1)
				: event.key === "ArrowRight" || event.key === "ArrowDown" ? enabled[(index + 1) % enabled.length]
				: event.key === "ArrowLeft" || event.key === "ArrowUp" ? enabled[(index + enabled.length - 1) % enabled.length] : undefined;
			if (next) { event.preventDefault(); next.focus({ preventScroll: true }); }
		}}>
		<SelectionToolbarButtons buttons={buttons} onInvoke={invoke} />
	</div>, controller?.getPortalContainer(current.viewport) ?? doc.body);
}
