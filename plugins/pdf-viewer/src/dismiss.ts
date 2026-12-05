import { useEffect, useRef, type RefObject } from "react";

/** Dismiss a popover, menu, or floating card when clicking outside its refs or pressing Escape.
 *  Uses capture-phase pointerdown so inner canvas/text-layer stopPropagation cannot swallow outside clicks. */
export function useDismissOnOutsideClick(
	open: boolean,
	refs: readonly RefObject<HTMLElement | null>[],
	onDismiss: () => void,
): void {
	const refsRef = useRef(refs);
	refsRef.current = refs;
	const onDismissRef = useRef(onDismiss);
	onDismissRef.current = onDismiss;

	useEffect(() => {
		if (!open || typeof document === "undefined") return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (!(target instanceof Node)) return;
			for (const ref of refsRef.current) {
				if (ref.current?.contains(target)) return;
			}
			onDismissRef.current();
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.stopPropagation();
				onDismissRef.current();
			}
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, [open]);
}
