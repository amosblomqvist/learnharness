import { useCallback, useLayoutEffect, useRef } from "react";
import type { PluginSurfaceTarget } from "@/src/core";
import type { FloatingFrame } from "./floating-window-geometry";
import { findSurfaceBoundary } from "./plugin-surface-targets";
import { NATIVE_SIDE_PANEL, NATIVE_SIDE_PANEL_IDENTITY, type RightPanelState } from "./right-panel-state";
import type { SideThreadIdentity, SideThreadOpenArgs, useSideThread } from "./use-side-thread";

function sameThread(a: SideThreadIdentity | undefined, b: SideThreadIdentity | undefined) {
	return !!a && !!b && a.threadId === b.threadId && a.segmentId === b.segmentId;
}

const nativeFloatingIntent = (panel?: RightPanelState) => panel?.getLayout().floating?.find(intent => intent.id[0] === NATIVE_SIDE_PANEL);
const intentFor = ({ threadId, segmentId }: SideThreadIdentity, frame?: FloatingFrame) => ({
	id: NATIVE_SIDE_PANEL_IDENTITY, nativeThread: { threadId, segmentId }, ...(frame ? { frame } : {}),
});

/** The floating companion is native page content, not a dock entry or a
 * plugin surface. Only its exact thread and frame belong in saved layout. */
export function useNativeFloatingSideThread(target: PluginSurfaceTarget | undefined, side: ReturnType<typeof useSideThread>) {
	const { state, getState, restoreFloating, open, close, float } = side;
	const restoreOwner = useRef<{ target: PluginSurfaceTarget; cancel(): void } | undefined>(undefined);
	const frameEpoch = useRef(0);
	useLayoutEffect(() => {
		const boundary = findSurfaceBoundary(target);
		const panel = boundary?.rightPanel;
		if (!boundary || !panel) return;
		let blocked = false;
		let attempted: { identity: SideThreadIdentity; controller: AbortController } | undefined;
		const owner = { target: boundary.target, cancel: () => { blocked = true; attempted?.controller.abort(); } };
		restoreOwner.current = owner;
		const sync = () => {
			if (blocked || boundary.signal.aborted || !panel.isLayoutReady()) return;
			const intent = nativeFloatingIntent(panel);
			const identity = intent?.nativeThread;
			if (sameThread(identity, attempted?.identity)) return;
			attempted?.controller.abort();
			attempted = undefined;
			if (!identity || getState()) return;
			const controller = new AbortController();
			attempted = { identity, controller };
			void restoreFloating(identity, controller.signal, intent?.frame).then(result => {
				// Failed, provisional and canceled reads do not prove absence.
				if (result === "missing" && !controller.signal.aborted && findSurfaceBoundary(target) === boundary &&
					sameThread(identity, nativeFloatingIntent(panel)?.nativeThread)) panel.forgetFloating(NATIVE_SIDE_PANEL_IDENTITY);
			});
		};
		const unsubscribe = panel.subscribe(sync);
		boundary.signal.addEventListener("abort", owner.cancel, { once: true });
		sync();
		return () => {
			unsubscribe();
			boundary.signal.removeEventListener("abort", owner.cancel);
			owner.cancel();
			if (restoreOwner.current === owner) restoreOwner.current = undefined;
		};
	}, [target, getState, restoreFloating]);

	const cancelFloatingRestore = useCallback(() => {
		if (restoreOwner.current?.target === target) restoreOwner.current?.cancel();
	}, [target]);
	const openSideThreadView = useCallback((args: SideThreadOpenArgs) => {
		cancelFloatingRestore();
		const panel = findSurfaceBoundary(target)?.rightPanel;
		const previous = getState();
		const saved = nativeFloatingIntent(panel);
		const next = open(args);
		if (next?.mode !== "popover") return;
		frameEpoch.current++;
		// Reuse a live floating window's preferred frame across conversations,
		// but do not inherit an unseen, superseded restoration's geometry.
		const continuing = previous?.mode === "popover" && sameThread(saved?.nativeThread, previous);
		if (!continuing || !sameThread(saved?.nativeThread, next)) panel?.rememberFloating(intentFor(next, continuing ? saved?.frame : undefined));
	}, [target, cancelFloatingRestore, getState, open]);
	const floatSideThreadView = useCallback(() => {
		const current = getState();
		if (current?.mode !== "panel") return;
		cancelFloatingRestore();
		frameEpoch.current++;
		float();
		findSurfaceBoundary(target)?.rightPanel?.rememberFloating(intentFor(current));
	}, [target, cancelFloatingRestore, getState, float]);
	const closeSideThreadView = useCallback((id: string) => {
		const current = getState();
		if (current?.threadId !== id) return;
		frameEpoch.current++;
		close(id);
		const panel = findSurfaceBoundary(target)?.rightPanel;
		if (current.mode === "popover" && sameThread(current, nativeFloatingIntent(panel)?.nativeThread)) panel?.forgetFloating(NATIVE_SIDE_PANEL_IDENTITY);
	}, [target, getState, close]);

	const epoch = frameEpoch.current;
	const saveFrame = (frame: FloatingFrame, initial: boolean) => {
		const current = getState();
		if (epoch !== frameEpoch.current || current?.mode !== "popover" || !state || !sameThread(state, current)) return;
		const panel = findSurfaceBoundary(target)?.rightPanel;
		const saved = nativeFloatingIntent(panel);
		if (sameThread(saved?.nativeThread, current) && (!initial || !saved?.frame)) panel?.updateFloating(intentFor(current, frame));
	};
	return { cancelFloatingRestore, openSideThreadView, floatSideThreadView, closeSideThreadView, popoverProps: {
		onInitialFrame: (frame: FloatingFrame) => saveFrame(frame, true),
		onFrameCommit: (frame: FloatingFrame) => saveFrame(frame, false),
	} };
}
