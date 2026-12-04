"use client";

import {
	cloneElement, useCallback, useLayoutEffect, useRef, useState,
	type HTMLAttributes, type ReactElement, type ReactNode, type Ref, type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { FocusScope } from "@radix-ui/react-focus-scope";
import { hideOthers } from "aria-hidden";
import { useBackdropDismiss } from "./backdrop-dismiss";
import {
	InteractionLayerOwner, isInteractionElementVisible, useInteractionLayer, useInteractionLayers,
	type CloseOutcome, type CloseReason, type LayerId, type OpeningLease,
} from "./interaction-layers";

/** Shared declarative paint ranks, never per-dialog foreground constants. */
export const INTERACTION_LAYER_Z_BASE = 100;
let activeScrollLocks = 0;
type FrameProps = HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> };
export interface HostDialogProps {
	open: boolean;
	onClose: (reason: CloseReason) => CloseOutcome | void;
	layerId?: LayerId;
	ownerId?: LayerId | null;
	openingLease?: OpeningLease;
	initialFocusRef?: RefObject<HTMLElement | null>;
	headingRef?: RefObject<HTMLElement | null>;
	/** Existing visual root: classes, styles, ref and test IDs are retained. */
	frame?: ReactElement<FrameProps>;
	backdropProps?: HTMLAttributes<HTMLDivElement> & { "data-testid"?: string };
	"aria-label"?: string;
	"aria-labelledby"?: string;
	"aria-describedby"?: string;
	children: ReactNode;
}

/** Closed standalone/SSR renders are deliberately safe without a provider. */
export function HostDialog(props: HostDialogProps) {
	return props.open && (!props.openingLease || props.openingLease.owns()) ? <OpenHostDialog {...props} /> : null;
}

function assignRef(ref: Ref<HTMLElement> | undefined, node: HTMLElement | null) {
	if (typeof ref === "function") return ref(node);
	if (ref) ref.current = node;
}

function OpenHostDialog({
	onClose, layerId, ownerId, openingLease, initialFocusRef, headingRef,
	frame = <div />, backdropProps = {}, children, ...labels
}: HostDialogProps) {
	const controller = useInteractionLayers();
	const boundaryRef = useRef<HTMLDivElement>(null);
	const popupRef = useRef<HTMLDivElement>(null);
	const visualRef = useRef<HTMLElement | null>(null);
	const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
	const openerRef = useRef<HTMLElement | null>(null);
	const focusedRef = useRef(false);
	const focusAuthorityRef = useRef({ active: false, order: 0 });
	const focusInitial = useCallback(() => {
		const root = boundaryRef.current;
		if (!root || controller.getActiveModal()?.rootRef.current !== root) return;
		const explicit = initialFocusRef?.current;
		if (controller.isElementEligible(explicit ?? null)) {
			explicit!.focus({ preventScroll: true });
			return;
		}
		const visual = visualRef.current ?? root;
		const fields = visual.querySelectorAll<HTMLElement>(
			"input:not([type]), input[type='text'], input[type='search'], input[type='email'], input[type='url'], input[type='tel'], input[type='password'], input[type='number'], textarea, [contenteditable='true'], [contenteditable=''], [contenteditable='plaintext-only']",
		);
		for (const field of fields) {
			if (field.matches("[readonly], [aria-readonly='true']") || !controller.isElementEligible(field)) continue;
			field.focus({ preventScroll: true });
			return;
		}
		const heading = headingRef?.current ?? visual.querySelector<HTMLElement>("h1,h2,h3,h4,h5,h6,[role='heading']");
		if (heading && isInteractionElementVisible(heading)) {
			if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
			heading.focus({ preventScroll: true });
		} else root.focus({ preventScroll: true });
	}, [controller, initialFocusRef, headingRef]);
	const layer = useInteractionLayer({
		id: layerId, kind: "modal", enabled: !!portalTarget,
		ownerId, rootRef: boundaryRef, portalRef: popupRef, onClose, focusInitial, openingLease,
	});
	const backdropGesture = useBackdropDismiss(() => {
		if (controller.isLayerEligible(layer.id)) controller.requestClose(layer.id, "backdrop");
	});

	useLayoutEffect(() => {
		const active = document.activeElement;
		openerRef.current = active instanceof HTMLElement ? active : null;
		setPortalTarget(document.body);
	}, []);

	useLayoutEffect(() => {
		if (!layer.active || !boundaryRef.current) return;
		return hideOthers(boundaryRef.current);
	}, [layer.active]);

	useLayoutEffect(() => {
		const root = boundaryRef.current;
		if (!layer.active || !root) return;
		activeScrollLocks += 1;
		document.body.setAttribute("data-scroll-locked", String(activeScrollLocks));
		let lastTouchY = 0;
		const canScrollInside = (target: EventTarget | null, deltaY: number): boolean => {
			let node = target instanceof Element ? target : null;
			while (node && node !== root) {
				if (node instanceof HTMLElement && node.scrollHeight > node.clientHeight + 1) {
					const overflowY = getComputedStyle(node).overflowY;
					if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
						if (deltaY < 0 && node.scrollTop > 0) return true;
						if (deltaY > 0 && node.scrollTop + node.clientHeight < node.scrollHeight - 1) return true;
					}
				}
				node = node.parentElement;
			}
			return false;
		};
		const onWheel = (event: WheelEvent) => {
			if (event.ctrlKey) return;
			if (!canScrollInside(event.target, event.deltaY)) event.preventDefault();
		};
		const onTouchStart = (event: TouchEvent) => {
			const touch = event.touches[0];
			if (event.touches.length === 1 && touch) lastTouchY = touch.clientY;
		};
		const onTouchMove = (event: TouchEvent) => {
			const touch = event.touches[0];
			if (event.touches.length !== 1 || !touch) return;
			const y = touch.clientY;
			const deltaY = lastTouchY - y;
			lastTouchY = y;
			if (!canScrollInside(event.target, deltaY)) event.preventDefault();
		};
		root.addEventListener("wheel", onWheel, { passive: false });
		root.addEventListener("touchstart", onTouchStart, { passive: true });
		root.addEventListener("touchmove", onTouchMove, { passive: false });
		return () => {
			activeScrollLocks = Math.max(0, activeScrollLocks - 1);
			if (activeScrollLocks === 0) document.body.removeAttribute("data-scroll-locked");
			else document.body.setAttribute("data-scroll-locked", String(activeScrollLocks));
			root.removeEventListener("wheel", onWheel);
			root.removeEventListener("touchstart", onTouchStart);
			root.removeEventListener("touchmove", onTouchMove);
		};
	}, [layer.active]);

	useLayoutEffect(() => {
		if (!layer.active || focusedRef.current) return;
		focusedRef.current = true;
		// Existing explicit autofocus remains an approved explicit focus choice.
		if (!boundaryRef.current?.contains(document.activeElement)) focusInitial();
	}, [layer.active, focusInitial]);

	useLayoutEffect(() => {
		focusAuthorityRef.current = { active: layer.active, order: layer.order };
	});
	useLayoutEffect(() => () => {
		// The registration cleanup runs first. Deposed parents never acquire
		// return authority; a newer modal also revokes an old closing ticket.
		const authority = focusAuthorityRef.current;
		if (!authority.active || (controller.getActiveModal()?.order ?? 0) > authority.order) return;
		const generation = controller.getGeneration();
		const focusRevision = controller.getFocusRevision();
		const opener = openerRef.current;
		setTimeout(() => { controller.restoreFocus(opener, generation, focusRevision, openingLease); }, 0);
	}, [controller, openingLease]);

	const originalRef = frame.props.ref;
	const frameRef = useCallback((node: HTMLElement | null) => {
		visualRef.current = node;
		return assignRef(originalRef, node);
	}, [originalRef]);
	if (!portalTarget || (openingLease && !openingLease.owns())) return null;
	const visual = cloneElement(frame, {
		ref: frameRef,
		// The semantic boundary includes popup portals; the visual frame may
		// transform/clip freely without changing fixed viewport menu geometry.
		role: undefined,
		"aria-modal": undefined,
	}, children);
	const gestureKeys = Object.keys(backdropGesture) as (keyof typeof backdropGesture)[];
	const composedBackdrop = { ...backdropProps };
	for (const key of gestureKeys) {
		const caller = backdropProps[key];
		const shared = backdropGesture[key];
		Object.assign(composedBackdrop, { [key]: (event: never) => { caller?.(event); shared(event); } });
	}
	return createPortal(
		<InteractionLayerOwner.Provider value={layer.id}>
			<FocusScope asChild loop={false} trapped={layer.active}
				onMountAutoFocus={event => { event.preventDefault(); }}
				onUnmountAutoFocus={event => { event.preventDefault(); }}>
				<div ref={boundaryRef} role="dialog" tabIndex={-1}
					aria-modal={layer.active || undefined}
					aria-label={labels["aria-label"] ?? frame.props["aria-label"]}
					aria-labelledby={labels["aria-labelledby"] ?? frame.props["aria-labelledby"]}
					aria-describedby={labels["aria-describedby"] ?? frame.props["aria-describedby"]}
					aria-hidden={!layer.active || undefined} inert={!layer.active}
					data-interaction-layer={layer.id}
					style={{ position: "fixed", inset: 0, zIndex: INTERACTION_LAYER_Z_BASE + layer.order, overscrollBehavior: "contain" }}>
					{/* Local stacking contexts keep caller backdrop/frame z-index
					    classes from covering their owned popup host. Isolation does
					    not transform, clip or establish a fixed-position container. */}
					<div style={{ isolation: "isolate" }}><div {...composedBackdrop}>{visual}</div></div>
					<div ref={popupRef} data-interaction-popup-host={layer.id} style={{ isolation: "isolate" }} />
				</div>
			</FocusScope>
		</InteractionLayerOwner.Provider>,
		portalTarget,
	);
}
