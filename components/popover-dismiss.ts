import { useEffect, type RefObject } from "react";
import { useInteractionLayer, useInteractionLayers, type CloseReason } from "./interaction-layers";

// The root holds both toggle and panel, so the toggle stays inside while a sibling's pointerdown closes this first.
// Two dropdowns can never be open at once.
export function usePopoverDismiss(
	rootRef: RefObject<HTMLElement | null>,
	open: boolean,
	close: (reason: CloseReason) => void,
	options?: { layerRootRef?: RefObject<HTMLElement | null>; ownerId?: string },
) {
	const controller = useInteractionLayers();
	const panel = options?.layerRootRef ?? rootRef;
	const layer = useInteractionLayer({ kind: "popup", enabled: open, rootRef: panel, anchorRef: rootRef, ownerId: options?.ownerId,
		onClose: (reason) => { close(reason); return "closed"; } });
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!controller.isElementEligible(panel.current)) return;
			if (rootRef.current && !rootRef.current.contains(e.target as Node)) close("outside");
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
		};
	}, [open, close, rootRef, panel, controller]);
	return layer;
}
