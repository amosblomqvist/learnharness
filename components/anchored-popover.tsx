"use client";

import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useAnchoredPlacement, type PopupAlign, type PopupSide } from "./anchored-popup-placement";
import { containsThroughShadow } from "./focus-origin";
import { INTERACTION_LAYER_Z_BASE } from "./host-dialog";
import {
	InteractionLayerOwner, isInteractionElementVisible, useInteractionLayer, useInteractionLayers,
	type CloseOutcome, type CloseReason, type InteractionLayer, type InteractionLayersController,
} from "./interaction-layers";
import { coveringView, findCurrentSurfaceBoundary } from "./plugin-surface-targets";

const EDITABLE = "input:not([type]), input:is([type='text'], [type='number'], [type='search'], [type='email'], [type='url'], [type='tel'], [type='password']), textarea, [contenteditable]:not([contenteditable='false'])";
const CONTROL = "a[href], button, input, select, textarea, summary, [contenteditable], [tabindex]";

function originRetired(anchor: HTMLElement | null, owner: InteractionLayer | null, controller: InteractionLayersController): boolean {
	return !anchor?.isConnected || !!(owner && (controller.getLayer(owner.id) !== owner || !owner.rootRef.current || !containsThroughShadow(owner.rootRef.current, anchor)));
}

function coveredByHost(anchor: HTMLElement, owner: InteractionLayer | null, controller: InteractionLayersController): boolean {
	const modal = controller.getActiveModal();
	if (modal && !(owner && controller.belongsTo(owner.id, modal.id))) return true;
	if (owner && !controller.isLayerEligible(owner.id)) return true;
	const page = findCurrentSurfaceBoundary(anchor.ownerDocument);
	const stack = page?.stack;
	if (!stack) return false;
	// Use the very same main-body stack that applies inert/aria-hidden. A
	// different view, the companion or a parallel popup is not this cover.
	const cover = coveringView(controller, stack);
	if (!cover) return false;
	// The cover itself, and side questions in front of it, stay usable.
	const usable = controller.getSnapshot().filter(layer => layer === cover ||
		(layer.kind === "view" && layer.order > cover.order && !!layer.rootRef.current && stack.contains(layer.rootRef.current)));
	const covered = (node: HTMLElement | null | undefined) => !!node && node !== page.body &&
		containsThroughShadow(page.body, node) && !usable.some(layer => containsThroughShadow(layer.rootRef.current!, node));
	if (covered(anchor)) return true;
	// Nested popups can portal out of the main body; follow their actual origin.
	const seen = new Set<InteractionLayer>();
	for (let layer = owner; layer?.kind === "popup" && !seen.has(layer); ) {
		seen.add(layer);
		if (covered(layer.anchorRef?.current)) return true;
		layer = layer.ownerId ? controller.getLayer(layer.ownerId) ?? null : controller.ownerOf(layer.anchorRef?.current ?? null);
	}
	return false;
}

/** Private React adapter. Content popovers own geometry/interaction, not a
 * menu's arrow keys, automatic action dismissal, or settings scroll lock. */
export function AnchoredPopover({
	anchorRef, getAnchorRect, owner, opener, onExpire, onClose, onFocusOut,
	preferredSide = "down", align = "right", gap, legacyPlacement = false, followAnchor = false,
	focus = "content", initialFocusSelector, returnFocus = false, outsideAnchor = false, insideRef,
	title, role = "dialog", testid, className, children,
}: {
	anchorRef: RefObject<HTMLElement | null>;
	getAnchorRect?: Parameters<typeof useAnchoredPlacement>[0]["getAnchorRect"];
	/** An imperative opener may capture the exact owner before rendering. */
	owner?: InteractionLayer | null;
	opener?: HTMLElement | null;
	onExpire?: () => void;
	onClose(reason: CloseReason): CloseOutcome;
	onFocusOut?: () => CloseOutcome;
	preferredSide?: PopupSide;
	align?: PopupAlign;
	gap?: number;
	legacyPlacement?: boolean;
	/** Recheck position-only moves independently of focus or expiry policy. */
	followAnchor?: boolean;
	focus?: "content" | "none";
	initialFocusSelector?: string;
	returnFocus?: boolean;
	outsideAnchor?: boolean;
	insideRef?: RefObject<HTMLElement | null>;
	title: string;
	role?: "dialog" | "region";
	testid: string;
	className: string;
	children: ReactNode;
}) {
	const controller = useInteractionLayers();
	const root = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement>(null);
	const [origin] = useState(() => owner === undefined ? controller.ownerOf(anchorRef.current) : owner);
	const [invoker] = useState(() => opener === undefined ? anchorRef.current : opener);
	const closeRef = useRef({ onClose, onExpire, onFocusOut });
	closeRef.current = { onClose, onExpire, onFocusOut };
	const focusTicket = useRef<{ revision: number; layers: readonly InteractionLayer[] } | null>(null);
	const closed = useRef(false);
	const [trackedOriginAvailable, setTrackedOriginAvailable] = useState(true);
	const hasOrigin = () => !origin || controller.getLayer(origin.id) === origin;
	const hasCover = () => !!(followAnchor && anchorRef.current && coveredByHost(anchorRef.current, origin, controller));
	const originAvailable = () => hasOrigin() && !hasCover() && isInteractionElementVisible(anchorRef.current) && (!origin || controller.isLayerEligible(origin.id));
	const portal = origin ? hasOrigin() ? controller.getPortalContainer(anchorRef.current, origin.id) : null
		: anchorRef.current?.ownerDocument.body ?? (typeof document === "undefined" ? null : document.body);
	const close = (reason: CloseReason | "focus-out"): CloseOutcome => {
		if (closed.current) return "closed";
		if (reason === "dismiss" && closeRef.current.onExpire) {
			closed.current = true; closeRef.current.onExpire(); return "closed";
		}
		if (reason === "escape" && returnFocus) focusTicket.current = { revision: controller.getFocusRevision(), layers: controller.getSnapshot() };
		const outcome = reason === "focus-out" ? closeRef.current.onFocusOut?.() ?? "blocked" : closeRef.current.onClose(reason);
		closed.current = outcome === "closed";
		if (!closed.current) focusTicket.current = null;
		return outcome;
	};
	const closeLatest = useRef(close);
	closeLatest.current = close;
	const layer = useInteractionLayer({ kind: "popup", enabled: !!portal, rootRef: root, anchorRef,
		ownerId: origin?.id ?? null, isAvailable: originAvailable, onClose: close });
	const track = () => {
		const anchor = anchorRef.current;
		if (closed.current) return false;
		if (!onExpire) {
			// Parking a native card is a presentation change, even if its last
			// geometry stays cached. It is not a close or a focus transition.
			const available = originAvailable();
			if (available !== trackedOriginAvailable) setTrackedOriginAvailable(available);
			return available;
		}
		if (originRetired(anchor, origin, controller)) { closeLatest.current("dismiss"); return false; }
		if (hasCover()) return false;
		if (!isInteractionElementVisible(anchor)) { closeLatest.current("dismiss"); return false; }
		return true;
	};
	const placement = useAnchoredPlacement({ root, content: legacyPlacement ? undefined : content,
		anchorRef, getAnchorRect, preferredSide, align, gap, portal, trackAnchor: followAnchor ? track : undefined, suspended: hasCover() });

	useLayoutEffect(() => {
		const element = root.current;
		if (!element) return;
		const doc = element.ownerDocument;
		const inPopup = (target: EventTarget | null) => !!target && element.contains(target as Node);
		const pointerdown = (event: PointerEvent) => {
			if (!controller.isElementEligible(element) || inPopup(event.target)) return;
			const node = event.target as Node | null;
			if (insideRef?.current?.contains(node) || (!outsideAnchor && anchorRef.current?.contains(node))) return;
			closeLatest.current("outside");
		};
		const focusout = (event: FocusEvent) => {
			if (event.relatedTarget && !inPopup(event.relatedTarget) && controller.isElementEligible(element)) closeLatest.current("focus-out");
		};
		doc.addEventListener("pointerdown", pointerdown);
		if (onFocusOut) element.addEventListener("focusout", focusout);
		return () => {
			doc.removeEventListener("pointerdown", pointerdown);
			element.removeEventListener("focusout", focusout);
		};
	}, [anchorRef, controller, insideRef, onFocusOut, outsideAnchor, portal]);

	// A portal must not rehome when its owner retires. Also notice an anchor
	// removed by a plugin that supplied a longer-lived caller signal.
	useLayoutEffect(() => {
		if (!onExpire) return;
		const anchor = anchorRef.current;
		const doc = anchor?.ownerDocument;
		const check = () => {
			if (originRetired(anchor, origin, controller)) {
				closeLatest.current("dismiss");
			}
		};
		check();
		const unsubscribe = controller.subscribe(check);
		const observer = doc && typeof MutationObserver !== "undefined" ? new MutationObserver(check) : undefined;
		if (doc) observer?.observe(doc.body, { childList: true, subtree: true });
		return () => { observer?.disconnect(); unsubscribe(); };
	}, [anchorRef, controller, onExpire, origin]);

	const focused = useRef(false);
	useLayoutEffect(() => {
		const element = root.current;
		if (focus === "none" || focused.current || !placement || !element || !controller.isElementEligible(element)) return;
		focused.current = true;
		if (element.contains(element.ownerDocument.activeElement)) return;
		for (const selector of [initialFocusSelector, EDITABLE, CONTROL]) {
			if (!selector) continue;
			for (const candidate of element.querySelectorAll<HTMLElement>(selector)) {
				if (!controller.isElementEligible(candidate) || candidate.matches("[readonly], [aria-readonly='true']")) continue;
				candidate.focus({ preventScroll: true });
				if (element.ownerDocument.activeElement === candidate) return;
			}
		}
		element.focus({ preventScroll: true });
	}, [controller, focus, initialFocusSelector, layer.active, layer.isTop, placement]);

	useLayoutEffect(() => () => {
		const ticket = focusTicket.current;
		if (!ticket) return;
		focusTicket.current = null;
		const generation = controller.getGeneration();
		queueMicrotask(() => {
			if (generation !== controller.getGeneration() || ticket.revision !== controller.getFocusRevision() ||
				controller.getSnapshot().some(current => !ticket.layers.includes(current))) return;
			if (controller.isElementEligible(invoker)) invoker?.focus({ preventScroll: true });
		});
	}, [controller, invoker]);

	if (!portal) return null;
	const hidden = !placement || !trackedOriginAvailable || !originAvailable();
	return createPortal(<InteractionLayerOwner.Provider value={layer.id}>
		<div ref={root} role={role} aria-label={title} aria-hidden={hidden || undefined} inert={hidden}
			data-testid={testid} data-lh-popover="" tabIndex={-1}
			className={`lh-no-drag outline-none ${className}`}
			style={{ position: "fixed", zIndex: INTERACTION_LAYER_Z_BASE + layer.order,
				...(placement ? { ...placement.style, maxHeight: placement.maxHeight, overflow: "auto" } :
					{ left: 0, top: 0, maxWidth: legacyPlacement ? undefined : "calc(100vw - 16px)" }),
				visibility: hidden ? "hidden" : undefined }}>
			<div ref={content}>{children}</div>
		</div>
	</InteractionLayerOwner.Provider>, portal);
}
