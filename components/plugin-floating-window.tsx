"use client";

import { useCallback, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import type { PluginFloatingWindowProps } from "@/src/core";
import { PageWidgetPin, useWidgetDocked, type DockablePageWidget } from "./dockable-page-widget";
import { FloatingWindow, FloatingWindowHeader } from "./floating-window";
import { fitFloatingFrame, type FloatingFrame, type FloatingViewport } from "./floating-window-geometry";
import { InteractionLayerOwner, isInteractionElementVisible, useInteractionLayer, type CloseOutcome } from "./interaction-layers";
import type { SurfaceBoundary } from "./plugin-surface-targets";
import { enterRegion } from "./plugin-surface-shell";
import { useI18n } from "@/components/i18n-provider";

export function defaultPluginFloatingFrame(boundary: SurfaceBoundary, viewport: FloatingViewport) {
	const area = boundary.body.getBoundingClientRect();
	const width = 480, height = 360;
	return fitFloatingFrame({ x: area.left + (area.width - width) / 2, y: area.top + (area.height - height) / 2, width, height }, viewport);
}

export function PluginFloatingWindow({ title, pluginId, viewId, boundary, opener, signal, requestClose, beforeDispose, dock,
	passive = false, rememberedFrame, onFrameReady, onFrameCommit, children }: {
	title: PluginFloatingWindowProps["title"];
	pluginId?: string;
	/** Set only for a registered page window: its shortcut view ID. */
	viewId?: string;
	boundary: SurfaceBoundary;
	opener: HTMLElement | null;
	signal: AbortSignal;
	requestClose(): CloseOutcome;
	beforeDispose: { current?: () => void };
	dock?: DockablePageWidget;
	passive?: boolean;
	rememberedFrame?: FloatingFrame;
	onFrameReady?(frame: FloatingFrame): void;
	onFrameCommit?(frame: FloatingFrame): void;
	children: ReactNode;
}) {
	const { t } = useI18n();
	const id = useId();
	const root = useRef<HTMLDivElement>(null);
	const box = useRef<HTMLDivElement>(null);
	const popup = useRef<HTMLDivElement>(null);
	const entered = useRef(false);
	const entering = useRef(false);
	const controller = boundary.controller;
	const docked = useWidgetDocked(dock);
	const initialFrame = useRef<ReturnType<typeof fitFloatingFrame>>(undefined);
	const place = useCallback((_box: HTMLElement, viewport: FloatingViewport) => {
		initialFrame.current ??= defaultPluginFloatingFrame(boundary, viewport);
		const frame = fitFloatingFrame(initialFrame.current, viewport);
		return { style: { left: frame.x, top: frame.y, width: frame.width, height: frame.height }, maxHeight: frame.height };
	}, [boundary]);
	const focusInitial = () => {
		if (!box.current || signal.aborted) return;
		entering.current = true;
		try { enterRegion(boundary, box.current, false, true); }
		finally { entering.current = false; }
	};
	const layer = useInteractionLayer({ kind: "view", id, rootRef: root, portalRef: popup,
		enabled: !docked && !signal.aborted && !boundary.signal.aborted,
		ownerId: controller.ownerOf(boundary.body)?.id ?? null,
		// A nonmodal float owns keys while focus is in it. It doesn't make a
		// click into the uncovered page, sidebar, or companion inert.
		isAvailable: () => isInteractionElementVisible(root.current) && (entering.current || root.current.contains(root.current.ownerDocument.activeElement)),
		focusInitial, onClose: requestClose,
	});
	useLayoutEffect(() => {
		beforeDispose.current = () => {
			if (docked || boundary.signal.aborted || controller.getActiveModal() || !isInteractionElementVisible(root.current) || !root.current.contains(root.current.ownerDocument.activeElement)) return;
			const revision = controller.getFocusRevision();
			const layers = controller.getSnapshot();
			queueMicrotask(() => {
				if (boundary.signal.aborted || controller.getFocusRevision() !== revision || controller.getSnapshot().some(layer => !layers.includes(layer))) return;
				if (controller.isElementEligible(opener)) opener!.focus({ preventScroll: true });
				else enterRegion(boundary, boundary.body, true);
			});
		};
		return () => { beforeDispose.current = undefined; };
	}, [beforeDispose, boundary, controller, docked, opener]);
	const enterWhenPlaced = () => {
		if (passive || docked || entered.current || controller.getActiveModal() || !isInteractionElementVisible(box.current)) return;
		const foreground = controller.getTopLayerFor(box.current);
		if (foreground && foreground.id !== id && !foreground.rootRef.current?.hasAttribute("data-plugin-floating-window")) return;
		entered.current = true;
		focusInitial();
	};
	useLayoutEffect(() => {
		enterWhenPlaced();
		entering.current = true;
		try { dock?.restoreFocus(focusInitial); } finally { entering.current = false; }
	});
	const onPlaced = () => {
		if (box.current) {
			const { left: x, top: y, width, height } = box.current.getBoundingClientRect();
			if (width > 0 && height > 0) onFrameReady?.({ x, y, width, height });
		}
		enterWhenPlaced();
	};
	return <InteractionLayerOwner.Provider value={docked ? null : id}>
		<div ref={root} data-plugin-floating-window="" data-plugin-shortcut-owner={pluginId} data-plugin-shortcut-view={viewId} data-interaction-layer={docked ? undefined : id}
			className={docked ? "flex min-h-0 flex-1 flex-col" : "pointer-events-none absolute inset-0 z-[60]"}>
			<FloatingWindow boxRef={box} title={title} place={place} zIndex={layer.order} className="pointer-events-auto" avoidWindowControls onPlaced={onPlaced} initialFrame={rememberedFrame} onFrameCommit={onFrameCommit}
				testId="plugin-floating-window" resizeTestPrefix="plugin-floating-resize" docked={docked}>
				{drag => <>
					{!docked && <FloatingWindowHeader title={title} startDrag={drag} close={requestClose} closeLabel={t("panel.closeTab", { title })}
						actions={dock && <PageWidgetPin title={title} dock={dock} />} />}
					<div className={`${docked ? "" : "mt-3 "}min-h-0 w-full flex-1 overflow-y-auto`}>{children}</div>
				</>}
			</FloatingWindow>
			<div ref={popup} hidden={docked} data-interaction-popup-host={id} className="pointer-events-none absolute inset-0 [&>*]:pointer-events-auto" style={{ zIndex: layer.order }} />
		</div>
	</InteractionLayerOwner.Provider>;
}
