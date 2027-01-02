"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PluginIcon } from "@/components/plugin-icon";
import type { PluginSurfaceTarget } from "@/src/core";
import { Button } from "./ui/button";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { findCurrentSurfaceBoundary, findSurfaceBoundary, type SurfaceBoundary } from "./plugin-surface-targets";
import { captureEditorSelection, captureSelection, EDITOR_SELECTION_CHANGED, sameSelection, type SelectionScope, type SessionSelection } from "./selection-text";
import { selectionCaptureEligible, type SelectionAction } from "./selection-action-registry";
import { ownToolbarTab } from "./plugin-editor-tab";
import {
	bindSelectionActionKeys, isSelectionRectVisible, observeSelectionActions, resolveSelectionActionPosition,
	type RectLike, type SelectionActionPoint,
} from "./selection-actions";

/** Resolve availability once per action per render. Native and plugin entries
 * share rendering; their adapters own synchronous admission on a fresh capture. */
export function resolveSelectionButtons(actions: readonly SelectionAction[], capture: SessionSelection) {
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

type ToolbarState = { viewport: HTMLElement; pageTarget: PluginSurfaceTarget; capture: SessionSelection; position: SelectionActionPoint };

function currentPage(viewport: HTMLElement | null, pageTarget: PluginSurfaceTarget | undefined): SurfaceBoundary | undefined {
	const boundary = findSurfaceBoundary(pageTarget);
	return boundary && viewport && boundary.body.contains(viewport) && findCurrentSurfaceBoundary(viewport.ownerDocument) === boundary
		? boundary : undefined;
}

function liveCapture(viewport: HTMLElement, boundary: SurfaceBoundary, retained?: SelectionScope): SessionSelection | null {
	const selection = viewport.ownerDocument.defaultView!.getSelection();
	return captureSelection(viewport, selection, boundary.frame) ?? captureEditorSelection(boundary.frame, selection, retained);
}

function visibleCapture(viewport: HTMLElement, boundary: SurfaceBoundary, retained?: SelectionScope): SessionSelection | null {
	const capture = liveCapture(viewport, boundary, retained);
	if (!capture || !selectionCaptureEligible(capture, boundary)) return null;
	const clip = capture.scope ? boundary.frame : viewport;
	if ("editor" in capture) return isSelectionRectVisible(capture.editor.rect, clipsFor(capture.viewport, clip)) ? capture : null;
	return isSelectionRectVisible(capture.range.getBoundingClientRect(), [clip.getBoundingClientRect()]) &&
		selectionVisible(capture.range, clip) ? capture : null;
}

function selectionBounds(capture: SessionSelection, viewport: HTMLElement, boundary: SurfaceBoundary): HTMLElement {
	if (!capture.scope || viewport.contains(capture.scope.root)) return viewport;
	return capture.scope.root.closest<HTMLElement>("[data-side-scroll], [data-dock-viewport]") ?? boundary.body;
}

/** Only the selected surface (or neutral document focus) can enter the
 * toolbar. Never intercept keys from a companion or another live field. */
function selectionKeyOrigin(event: KeyboardEvent, viewport: HTMLElement, toolbar: HTMLElement, capture?: SessionSelection) {
	const doc = viewport.ownerDocument;
	const target = event.target;
	if (target === doc || target === doc.body || target === doc.documentElement) return true;
	if (!(target instanceof doc.defaultView!.Element)) return false;
	return (capture && "editor" in capture && capture.viewport.contains(target)) || toolbar.contains(target) || (viewport.contains(target) && !target.closest("button, input, textarea, select, [role=button], [contenteditable]"));
}

/** One floating toolbar for the current lesson and its registered companions. */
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
	const page = currentPage(viewport, pageTarget);
	const current = state && state.viewport === viewport && state.pageTarget === pageTarget && page &&
		selectionCaptureEligible(state.capture, page) ? state : null;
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
		const eligible = (capture: SessionSelection) => currentPage(viewport, pageTarget) === boundary && selectionCaptureEligible(capture, boundary);
		const update = (pointer: SelectionActionPoint | null) => {
			if (currentPage(viewport, pageTarget) !== boundary) { clear(); return; }
			const last = stateRef.current?.capture;
			const retained = toolbarRef.current?.contains(doc.activeElement) && last && "editor" in last ? last.scope : undefined;
			const capture = visibleCapture(viewport, boundary, retained);
			if (!capture) { clear(); return; }
			const viewportRect = selectionBounds(capture, viewport, boundary).getBoundingClientRect();
			const lines = "editor" in capture ? [capture.editor.rect] : Array.from(capture.range.getClientRects());
			const onText = pointer !== null && lines.some((line) => pointer.x >= line.left - 8 && pointer.x <= line.right + 8 && pointer.y >= line.top - 8 && pointer.y <= line.bottom + 8);
			replaceState({ viewport, pageTarget, capture, position: resolveSelectionActionPosition({
				bounds: viewportRect, selectionRect: lines.at(-1) ?? ("range" in capture ? capture.range.getBoundingClientRect() : capture.editor.rect), pointer: onText ? pointer : null,
				viewport: { width: view.innerWidth, height: view.innerHeight },
			}) });
		};
		const observer = observeSelectionActions({ element: boundary.frame, getActionElement: () => toolbarRef.current,
			restoreAfterScroll: true, onSelection: update, onDismiss: clear });
		observerRef.current = observer;
		const invalidate = () => { observer.cancel(); clear(); };
		const onScopeChange = () => { if (stateRef.current && !eligible(stateRef.current.capture)) invalidate(); };
		const unsubscribe = controller?.subscribe(onScopeChange);
		const unsubscribePanel = boundary.rightPanel?.subscribe(onScopeChange);
		boundary.signal.addEventListener("abort", invalidate, { once: true });
		// The toolbar is transient chrome, not a modal or a blocking menu: a
		// popup layer would make Cite's destination field ineligible. Claim
		// only its actual local keys and defer to every foreground owner.
		const keys = (event: KeyboardEvent) => {
			const toolbar = toolbarRef.current;
			const capture = stateRef.current?.capture;
			const authorized = capture && eligible(capture);
			const keyScope = capture ? selectionBounds(capture, viewport, boundary) : viewport;
			if (event.isComposing || event.keyCode === 229) return;
			if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && toolbar?.contains(event.target as Node)) {
				event.preventDefault(); return true;
			}
			if (event.key === "Escape") {
				// A focused toolbar gets its leaf handler. From selected text,
				// the local binding claims Escape only if no foreground owns it.
				if (toolbar?.contains(event.target as Node)) return;
				observer.cancel(); // also cancel a not-yet-shown toolbar
				const owns = toolbar && authorized && selectionKeyOrigin(event, keyScope, toolbar, capture) && !event.defaultPrevented;
				clear();
				if (!owns || controller?.getEventOwner(event)) return;
				controller?.claimEscape(event);
				event.preventDefault(); event.stopPropagation();
				return true;
			}
		};
		const tab = (event: KeyboardEvent) => {
			const toolbar = toolbarRef.current;
			// Provider capture always prevents native Tab. This is an explicit
			// local binding, not native tab traversal.
			const capture = stateRef.current?.capture;
			const authorized = capture && eligible(capture);
			const keyScope = capture ? selectionBounds(capture, viewport, boundary) : viewport;
			if (event.key === "Tab" && toolbar?.contains(event.target as Node)) return true;
			if (event.key !== "Tab" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || !toolbar || !authorized ||
				toolbar.contains(event.target as Node) || !selectionKeyOrigin(event, keyScope, toolbar, capture)) return false;
			const fresh = visibleCapture(viewport, boundary);
			if (!fresh || !stateRef.current || !sameSelection(stateRef.current.capture, fresh)) { invalidate(); return false; }
			const first = toolbar.querySelector<HTMLButtonElement>("button:not([disabled])");
			if (!first) return false;
			openerRef.current = doc.activeElement instanceof view.HTMLElement ? doc.activeElement : null;
			first.focus({ preventScroll: true });
			return true;
		};
		const releaseKeyCapture = bindSelectionActionKeys(doc, keys);
		const releaseTab = ownToolbarTab(tab);
		doc.addEventListener("keydown", keys, true);
		doc.addEventListener("selectionchange", observer.selectionChanged);
		doc.addEventListener(EDITOR_SELECTION_CHANGED, observer.selectionChanged);
		return () => {
			releaseTab(); unsubscribe?.(); unsubscribePanel?.(); releaseKeyCapture(); boundary.signal.removeEventListener("abort", invalidate);
			doc.removeEventListener("keydown", keys, true); doc.removeEventListener("selectionchange", observer.selectionChanged);
			doc.removeEventListener(EDITOR_SELECTION_CHANGED, observer.selectionChanged);
			observer.dispose(); observerRef.current = null; stateRef.current = null; openerRef.current = null;
		};
	}, [viewport, pageTarget, controller]);

	if (!current || !page || !buttons.length) return null;
	const doc = current.viewport.ownerDocument;
	const invoke = (displayed: SelectionAction) => {
		const shown = stateRef.current;
		const fresh = () => {
			const boundary = currentPage(viewport, pageTarget);
			const retained = "editor" in current.capture && toolbarRef.current?.contains(doc.activeElement) ? current.capture.scope : undefined;
			return boundary && viewport ? visibleCapture(viewport, boundary, retained) : null;
		};
		const selected = shown === current ? fresh() : null;
		const action = actionsRef.current.find(action => action.key === displayed.key);
		if (!selected || !sameSelection(current.capture, selected)) {
			observerRef.current?.cancel(); replaceState(null); return;
		}
		const isCurrent = () => {
			const live = fresh();
			return !!live && sameSelection(selected, live);
		};
		if (!action?.invoke(selected, isCurrent)) {
			if (selected.scope && !isCurrent()) replaceState(null);
			else replaceState({ ...current, capture: selected });
			return;
		}
		// Synchronous actions can focus another field/open a dialog, and async
		// work may settle long after another selection. Clear only this quote.
		const live = liveCapture(current.viewport, page);
		if ("range" in selected && live && sameSelection(selected, live)) doc.defaultView!.getSelection()?.removeAllRanges();
		observerRef.current?.cancel(); replaceState(null);
	};
	return createPortal(<div ref={toolbarRef} role="toolbar" aria-label="Selection actions" data-testid="selection-toolbar"
		className="fixed z-50 flex max-h-[calc(100vh-1rem)] max-w-[calc(100vw-1rem)] flex-wrap gap-1 overflow-y-auto"
		style={{ left: current.position.x, top: current.position.y, zIndex: current.capture.scope?.source.kind === "side-message" ? 61 : undefined }}
		onKeyDown={event => {
			if (event.key === "Escape") {
				if (event.nativeEvent.isComposing || event.defaultPrevented || controller?.getEventOwner(event) || !selectionCaptureEligible(current.capture, page)) return;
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
	</div>, controller?.getPortalContainer(current.capture.viewport) ?? doc.body);
}
