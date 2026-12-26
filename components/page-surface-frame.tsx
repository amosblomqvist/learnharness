"use client";

import type { ComponentProps, ReactElement } from "react";
import { cn } from "@/lib/utils";
import { HostCloseButton } from "./host-close-button";
import { useInteractionLayer, type UseInteractionLayerOptions } from "./interaction-layers";

/** One local paint stratum, below global modal chrome. No separate stack. */
export const pageSurfaceRank = (order: number) => 100 + order;

export function usePageSurfaceLayer(options: Omit<UseInteractionLayerOptions, "kind">) {
	const layer = useInteractionLayer({ ...options, kind: "view", coversPage: true });
	return { ...layer, zIndex: pageSurfaceRank(layer.order) };
}

interface CornerClose {
	onClose(): void;
	testId?: string;
	title?: string;
	/** Native diagram/plan keep their existing Escape hint. */
	wrap?: (button: ReactElement) => ReactElement;
}

/** The bounded, painted page cover. Its caller retains the logical root,
 * registration/lifetime, focus and popup-host policy, and content layout.
 * Omit the corner control for a surface with a native toolbar close slot
 * (Chains); omit the rank when an outer picker owns the paint/interaction. */
export function PageSurfaceFrame({ background = "dimmed", zIndex, cornerClose, closeOnBackdrop = false,
	className, children, cornerPin, docked = false, ...props }: Omit<ComponentProps<"div">, "style" | "onClick"> & {
	background?: "dimmed" | "opaque";
	zIndex?: number;
	cornerClose?: CornerClose;
	cornerPin?: ReactElement;
	docked?: boolean;
	closeOnBackdrop?: boolean;
}) {
	// A split/reveal transition changes the safe corner immediately; animate
	// colors only, not the close button's native-window clearance.
	const close = !docked && cornerClose && <HostCloseButton onClick={cornerClose.onClose} data-testid={cornerClose.testId}
		data-page-surface-corner-close="" title={cornerClose.title} className="absolute right-2 top-2 z-10 transition-colors" />;
	return <div {...props} data-page-surface-frame="" className={cn("pointer-events-auto flex min-h-0 flex-col",
		docked ? "relative flex-1" : cn("absolute inset-0 z-40", background === "opaque" ? "bg-background" : "bg-background/80 backdrop-blur-sm"), className)}
		style={docked || zIndex === undefined ? undefined : { zIndex }}
		onClick={closeOnBackdrop && cornerClose ? event => { if (event.target === event.currentTarget) cornerClose.onClose(); } : undefined}>
		{children}
		{cornerPin}
		{close && (cornerClose?.wrap ? cornerClose.wrap(close) : close)}
	</div>;
}
