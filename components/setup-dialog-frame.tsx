"use client";

import { useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { HostDialog } from "@/components/host-dialog";
import { useInteractionLayers } from "@/components/interaction-layers";
import { Hint } from "@/components/ui/hint";

/** Shared setup chrome. Readiness, provider selection and persistence belong to its caller. */
export function SetupDialogFrame({ title, testid, onClose, initialFocusRef, returnFocusTarget, ownerId, cycleControls, children }: {
	title: string;
	testid: string;
	onClose: () => void;
	initialFocusRef?: RefObject<HTMLElement | null>;
	returnFocusTarget?: HTMLElement;
	ownerId?: Parameters<typeof HostDialog>[0]["ownerId"];
	cycleControls?: boolean;
	children: ReactNode;
}) {
	const layers = useInteractionLayers();
	const frame = useRef<HTMLDivElement>(null);
	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		if (!cycleControls || event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
		const boundary = event.currentTarget;
		const target = event.target as HTMLElement;
		// A replaced/disabled field can leave focus at the semantic boundary.
		// Menu portals keep their own keys; only this active frame cycles.
		if (!frame.current || (target !== boundary && !frame.current.contains(target)) ||
			!layers.isElementEligible(target) || layers.getTopLayerFor(target)?.rootRef.current !== boundary) return;
		const controls = [...frame.current.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')]
			.filter(node => node.tabIndex >= 0 && layers.isElementEligible(node));
		if (!controls.length) return;
		const index = controls.indexOf(target);
		const next = index < 0 ? (event.shiftKey ? controls.at(-1) : controls[0])
			: controls[(index + (event.shiftKey ? controls.length - 1 : 1)) % controls.length];
		event.preventDefault();
		event.stopPropagation();
		next?.focus();
	}
	const prefix = testid === "setup-dialog" ? "setup" : testid;
	return <HostDialog open onClose={() => { onClose(); return "closed"; }} aria-label={title} ownerId={ownerId}
		initialFocusRef={initialFocusRef} returnFocusTarget={returnFocusTarget} onKeyDown={cycleControls ? onKeyDown : undefined}
		backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80", "data-testid": `${prefix}-backdrop` }}
		frame={<div ref={frame} data-testid={testid}
			className="settings-dialog-pop flex max-h-[85vh] w-[640px] max-w-[90vw] flex-col overflow-hidden rounded-md border border-border bg-card shadow-xl"
			onClick={event => event.stopPropagation()} />}>
		<header className="flex h-15 shrink-0 items-center gap-3 border-b border-border px-5">
			<h2 className="font-title text-2xl tracking-tight">{title}</h2>
			<Hint label="Close" binding="escape" side="left">
				<button type="button" aria-label="Close setup" data-testid={`${prefix}-close`} onClick={onClose}
					className="ml-auto text-muted-foreground transition-colors hover:text-foreground">✕</button>
			</Hint>
		</header>
		{children}
	</HostDialog>;
}
