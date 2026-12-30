"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { HostDialog } from "@/components/host-dialog";
import { useInteractionLayers } from "@/components/interaction-layers";
import { Hint } from "@/components/ui/hint";
import { useT } from "@/components/i18n";
import { useScrollbarPadding } from "@/components/scrollbar-padding";

/** Shared setup chrome. Readiness, provider selection and persistence belong to its caller. */
export function SetupDialogFrame({ title, testid, onClose, initialFocusRef, returnFocusTarget, returnFocusFallback, ownerId, cycleControls, children }: {
	title: string;
	testid: string;
	onClose: () => void;
	initialFocusRef?: RefObject<HTMLElement | null>;
	returnFocusTarget?: HTMLElement;
	returnFocusFallback?: HTMLElement;
	ownerId?: Parameters<typeof HostDialog>[0]["ownerId"];
	cycleControls?: boolean;
	children: ReactNode;
}) {
	const layers = useInteractionLayers();
	const frame = useRef<HTMLDivElement>(null);
	const heading = useRef<HTMLHeadingElement>(null);
	const lastTitle = useRef(title);
	useLayoutEffect(() => {
		if (lastTitle.current === title) return;
		lastTitle.current = title;
		if (layers.isElementEligible(heading.current)) heading.current!.focus({ preventScroll: true });
	}, [layers, title]);
	const cycle = useCallback((event: KeyboardEvent | ReactKeyboardEvent, boundary: HTMLElement | null, fromBody = false) => {
		const nativeEvent = "nativeEvent" in event ? event.nativeEvent : event;
		if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey || nativeEvent.isComposing) return;
		const target = event.target as HTMLElement;
		// A replaced/disabled field can leave focus on the semantic boundary
		// or on body. Menu portals still own their own keys.
		if (!frame.current || !boundary?.contains(frame.current) || layers.getActiveModal()?.rootRef.current !== boundary ||
			(!fromBody && ((target !== boundary && !frame.current.contains(target)) || !layers.isElementEligible(target))) ||
			layers.getTopLayerFor(target)?.kind === "popup") return;
		const controls = [...frame.current.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')]
			.filter(node => node.tabIndex >= 0 && layers.isElementEligible(node));
		if (!controls.length) return;
		const index = controls.indexOf(target);
		const next = index < 0 ? (event.shiftKey ? controls.at(-1) : controls[0])
			: controls[(index + (event.shiftKey ? controls.length - 1 : 1)) % controls.length];
		event.preventDefault();
		event.stopPropagation();
		next?.focus();
	}, [layers]);
	useEffect(() => {
		if (!cycleControls) return;
		const recoverBodyTab = (event: KeyboardEvent) => {
			if (event.target === document.body && document.activeElement === document.body) {
				cycle(event, frame.current?.closest<HTMLElement>('[role="dialog"]') ?? null, true);
			}
		};
		document.addEventListener("keydown", recoverBodyTab);
		return () => document.removeEventListener("keydown", recoverBodyTab);
	}, [cycleControls, cycle]);
	const t = useT();
	const prefix = testid === "setup-dialog" ? "setup" : testid;
	return <HostDialog open onClose={() => { onClose(); return "closed"; }} aria-label={title} ownerId={ownerId}
		initialFocusRef={initialFocusRef} returnFocusTarget={returnFocusTarget} returnFocusFallback={returnFocusFallback}
		onKeyDown={cycleControls ? event => cycle(event, event.currentTarget) : undefined}
		backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80", "data-testid": `${prefix}-backdrop` }}
		frame={<div ref={frame} data-testid={testid}
			className="settings-dialog-pop flex max-h-[85dvh] w-[640px] max-w-[90vw] flex-col overflow-hidden rounded-md border border-border bg-card shadow-xl"
			onClick={event => event.stopPropagation()} />}>
		<header className="flex h-15 shrink-0 items-center gap-3 border-b border-border px-5">
			<h2 ref={heading} tabIndex={-1} className="font-title text-2xl tracking-tight">{title}</h2>
			<Hint label={t("setupDialog.closeHint")} binding="escape" side="left">
				<button type="button" aria-label={t("setupDialog.closeAria")} data-testid={`${prefix}-close`} onClick={onClose}
					className="ml-auto text-muted-foreground transition-colors hover:text-foreground">✕</button>
			</Hint>
		</header>
		{children}
	</HostDialog>;
}

export function SetupDialogBody({ children }: { children: ReactNode }) {
	const [scrollRef] = useScrollbarPadding<HTMLDivElement>();
	return <div ref={scrollRef} className="min-h-0 overflow-y-auto px-6 py-5"
		style={{ paddingRight: "max(0px, calc(1.5rem - var(--lh-scrollbar-width, 0px)))" }}>{children}</div>;
}

export function SetupDialogFooter({ testid, disabled, onConfirm, error, children }: {
	testid: string;
	disabled: boolean;
	onConfirm: () => void;
	error?: string | null;
	children: ReactNode;
}) {
	return <footer className="flex shrink-0 items-center justify-end gap-3 border-t border-border px-6 py-3">
		{error && <p role="alert" className="mr-auto text-xs text-error">{error}</p>}
		<button type="button" data-testid={testid} disabled={disabled} onClick={onConfirm}
			className="shrink-0 rounded-sm border border-border px-3 py-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground disabled:opacity-40">
			{children}
		</button>
	</footer>;
}
