import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { PluginSurfaceTarget } from "@/src/core";
import { findSurfaceBoundary } from "./plugin-surface-targets";

export const NATIVE_PLAN_IDENTITY = ["native-plan"] as const;

/** A Plan cover is live-only. Only a pinned Plan (with a real source in this
 * exact session) is admitted from layout memory. */
export function useSessionPlanOpening(target: PluginSurfaceTarget | undefined, hasPlan: boolean, sourceReady: boolean) {
	const [opening, setOpening] = useState<{ target: typeof target; restored: boolean } | null>(null);
	const current = opening?.target === target ? opening : null;
	const docked = useRef(false);
	const open = () => setOpening(previous => previous?.target === target ? previous : { target, restored: false });
	const close = useCallback(() => {
		findSurfaceBoundary(target)?.rightPanel?.forgetIntent(NATIVE_PLAN_IDENTITY);
		docked.current = false;
		setOpening(null);
	}, [target]);
	const onDockChange = useCallback((next: boolean) => { docked.current = next; }, []);
	useLayoutEffect(() => {
		const boundary = findSurfaceBoundary(target), panel = boundary?.rightPanel;
		if (!boundary || !panel) return;
		const restore = () => {
			if (boundary.signal.aborted || !panel.isLayoutReady()) return;
			const saved = panel.getLayout().entries.some(entry => entry.id[0] === NATIVE_PLAN_IDENTITY[0]);
			if (!hasPlan) {
				if (sourceReady) {
					if (saved) panel.forgetIntent(NATIVE_PLAN_IDENTITY);
					setOpening(previous => previous?.target === target ? null : previous);
				}
				return;
			}
			if (saved) setOpening(previous => previous?.target === target ? previous : { target, restored: true });
		};
		const off = panel.subscribe(restore);
		restore();
		return off;
	}, [target, hasPlan, sourceReady]);
	return { open, close, isOpen: current !== null && hasPlan, isRestored: current?.restored ?? false, docked, onDockChange };
}
