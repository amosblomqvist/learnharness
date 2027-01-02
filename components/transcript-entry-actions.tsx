"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { EllipsisVerticalIcon } from "lucide-react";
import { MenuShell } from "./menu-shell";
import { isInteractionElementVisible, useOptionalInteractionLayers } from "./interaction-layers";
import { Button } from "./ui/button";

type Action = { key: number; button: HTMLButtonElement; label: string; disabled: boolean; dockOnly?: boolean };
export type DockOnlyTranscriptAction = { id: string; open: (anchor: HTMLButtonElement) => void };
export const TRANSCRIPT_QUIET_ACTION_INK = "text-muted-foreground/40 hover:text-muted-foreground focus-visible:text-foreground";
const NO_OVERFLOW: Action[] = [];
const overflowInvocations = new WeakMap<HTMLButtonElement, (origin: HTMLButtonElement, anchor: HTMLButtonElement) => boolean>();

/** Plugin buttons reach admission with the actual menu item, not an event
 * synthesized on the hidden direct button. Native actions retain their path. */
export function bindTranscriptOverflowAction(button: HTMLButtonElement, invoke: (origin: HTMLButtonElement, anchor: HTMLButtonElement) => boolean) {
	overflowInvocations.set(button, invoke);
	return () => { if (overflowInvocations.get(button) === invoke) overflowInvocations.delete(button); };
}

/** An action invoked from the overflow menu anchors any follow-on UI to
 * the visible trigger, not to the hidden original button. */
export function transcriptActionAnchor(button: HTMLButtonElement): HTMLElement {
	return button.closest(".lh-transcript-action-rail")?.querySelector<HTMLElement>("[data-transcript-action-trigger]") ?? button;
}

/** Keep the actual buttons in one stable parent. Measure only this stack and
 * its rail; neither participates in text layout. */
export function TranscriptEntryActions({ children, atAnchor = false, dockNeighbor }: {
	children: ReactNode;
	atAnchor?: boolean;
	dockNeighbor?: DockOnlyTranscriptAction;
}) {
	const rail = useRef<HTMLDivElement>(null);
	const stack = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const sharedDockButton = useRef<HTMLButtonElement | null>(null);
	const dockNeighborId = dockNeighbor?.id;
	const lastFocused = useRef<HTMLElement | null>(null);
	const recoverFrom = useRef<HTMLElement | null>(null);
	const menuId = useId();
	const interactions = useOptionalInteractionLayers();
	const [overflow, setOverflow] = useState<Action[]>(NO_OVERFLOW);
	const [open, setOpen] = useState(false);
	const hasOverflow = overflow.length > 0 && !!interactions;
	const showMenu = open && hasOverflow;

	useLayoutEffect(() => {
		const frame = rail.current, actions = stack.current;
		if (!frame || !actions || !interactions || typeof ResizeObserver === "undefined") return;
		const doc = frame.ownerDocument;
		// A virtual step is a Find root too; dock neighbors can be in a
		// different step of the same transcript column.
		const column = dockNeighborId ? frame.closest("[data-session-find-root]:not([data-index][data-transcript-row])") : null;
		const candidate = dockNeighborId ? doc.getElementById(dockNeighborId) : null;
		const dockButton = candidate?.tagName === "BUTTON" && column?.contains(candidate)
			&& candidate.closest(".lh-transcript-action-rail[data-at-anchor]") ? candidate as HTMLButtonElement : null;
		const keys = new WeakMap<HTMLButtonElement, number>();
		let sequence = 0;
		const measure = (beforePaint: boolean) => {
			const buttons = Array.from(actions.children).filter((child): child is HTMLButtonElement => child.tagName === "BUTTON" && !child.hasAttribute("hidden"));
			const available = frame.offsetHeight;
			const fits = actions.offsetHeight <= available;
			// A single control or trigger can extend above a smaller entry.
			// Avoid clipping it at an older, paint-contained message boundary.
			const first = buttons[0];
			frame.toggleAttribute("data-bleed", !fits && available < (first?.offsetHeight ?? 0));
			let shared = false;
			if (dockButton?.isConnected && first) {
				// Compare the native anchor with this row's unshared footprint;
				// the hidden originals keep their bounds when the menu is active.
				const dock = dockButton.getBoundingClientRect();
				const control = first.getBoundingClientRect();
				const bottom = frame.getBoundingClientRect().bottom;
				const top = bottom - (fits ? actions.offsetHeight : control.height);
				shared = dock.left < control.right && control.left < dock.right && dock.top < bottom && top < dock.bottom;
			}
			const focused = shared && doc.activeElement === dockButton ? dockButton : lastFocused.current;
			sharedDockButton.current = shared ? dockButton : null;
			dockButton?.toggleAttribute("data-shared-dock-action", shared);
			const next = shared || (buttons.length > 1 && !fits) ? (shared && dockButton ? [dockButton, ...buttons] : buttons).map(button => {
				let key = keys.get(button);
				if (key === undefined) { key = sequence++; keys.set(button, key); }
				return { key, button, label: button.getAttribute("aria-label") || button.title || button.textContent?.trim() || "Transcript action",
					disabled: button.disabled, dockOnly: button === dockButton };
			}) : NO_OVERFLOW;
			const modeChanges = actions.hasAttribute("data-overflow") !== (next.length > 0);
			const displaced = focused && !focused.isConnected;
			const ownsFocus = focused && (doc.activeElement === focused || (displaced && doc.activeElement === doc.body));
			if (shared && focused === dockButton && (ownsFocus || doc.activeElement === doc.body)) recoverFrom.current = focused;
			if (displaced) lastFocused.current = null;
			const menuItemKey = focused?.getAttribute("data-transcript-menu-action");
			const menuItemDisappears = menuItemKey != null && !next.some(item => String(item.key) === menuItemKey && !item.disabled);
			if (ownsFocus && (modeChanges || displaced || menuItemDisappears)) {
				if (!next.length && !modeChanges) {
					// Removing a direct DOM-inserted button needs no React render.
					const fallback = buttons.find(button => !button.disabled);
					const target = fallback ?? frame.closest<HTMLElement>(".lh-transcript-action-entry");
					if (interactions.isElementEligible(target)) target?.focus({ preventScroll: true });
				} else recoverFrom.current = focused;
			}
			const update = () => {
				setOverflow(old => old.length === next.length && old.every((item, i) => item.button === next[i]?.button && item.label === next[i]?.label && item.disabled === next[i]?.disabled) ? old : next);
				if (!next.length || (ownsFocus && menuItemDisappears)) setOpen(false);
			};
			// A mutation can insert an original or a resize can shrink the
			// entry just before paint. Commit both sides of the mode switch at once.
			if (beforePaint && modeChanges) flushSync(update);
			else update();
		};
		measure(false);
		const resize = new ResizeObserver(() => measure(true));
		resize.observe(frame);
		resize.observe(actions);
		// Same-size replacements and label changes don't resize the stack.
		const mutation = new MutationObserver(() => measure(true));
		mutation.observe(actions, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["aria-label", "title", "hidden", "disabled"] });
		if (dockButton && column) {
			resize.observe(column);
			mutation.observe(dockButton, { attributes: true, attributeFilter: ["aria-label", "title", "disabled"] });
		}
		return () => {
			resize.disconnect(); mutation.disconnect();
			sharedDockButton.current = null;
			dockButton?.removeAttribute("data-shared-dock-action");
		};
	}, [interactions, dockNeighborId]);

	useLayoutEffect(() => {
		const row = rail.current?.parentElement;
		return () => {
			const focused = lastFocused.current;
			if (!focused || !row?.classList.contains("lh-transcript-action-entry")) return;
			queueMicrotask(() => {
				const doc = row.ownerDocument;
				if (focused.isConnected || doc.activeElement !== doc.body || !interactions?.isElementEligible(row)) return;
				row.focus({ preventScroll: true });
			});
		};
	}, [interactions]);

	useLayoutEffect(() => {
		const previous = recoverFrom.current;
		recoverFrom.current = null;
		if (!previous) return;
		const doc = previous.ownerDocument;
		if (doc.activeElement !== previous && doc.activeElement !== doc.body) return;
		const target = trigger.current ?? stack.current?.querySelector<HTMLButtonElement>("button:not([disabled], [hidden])")
			?? rail.current?.closest<HTMLElement>(".lh-transcript-action-entry");
		if (target && interactions?.isElementEligible(target)) target.focus({ preventScroll: true });
	});

	useEffect(() => {
		if (!showMenu || !interactions) return;
		const button = trigger.current;
		if (!button) return;
		const dismiss = (event: PointerEvent) => {
			const popup = interactions.getTopLayerFor(button);
			if (popup?.kind !== "popup" || popup.anchorRef?.current !== button || !interactions.isElementEligible(popup.rootRef.current)) return;
			const target = event.target as Node;
			if (!button.contains(target) && !popup.rootRef.current?.contains(target)) interactions.requestClose(popup.id, "outside");
		};
		button.ownerDocument.addEventListener("pointerdown", dismiss);
		return () => button.ownerDocument.removeEventListener("pointerdown", dismiss);
	}, [showMenu, interactions]);

	return <div ref={rail} className="lh-transcript-action-rail" data-at-anchor={atAnchor ? "" : undefined}
		onFocus={event => { lastFocused.current = event.target; }}
		onBlur={event => {
			const previous = event.target;
			// React focus events include the portaled menu. Distinguish a real
			// blur from Chrome moving focus to BODY as a button is removed.
			queueMicrotask(() => {
				if (lastFocused.current === previous && previous.isConnected && previous.ownerDocument.activeElement !== previous) lastFocused.current = null;
			});
		}}>
		<div ref={stack} className="lh-transcript-action-buttons" data-overflow={hasOverflow ? "" : undefined}>{children}</div>
		{hasOverflow && <Button ref={trigger} type="button" variant="ghost" size="icon-xs" data-transcript-action-trigger=""
			aria-label="Transcript actions" title="Transcript actions" aria-haspopup="menu" aria-expanded={showMenu} aria-controls={showMenu ? menuId : undefined}
			className={TRANSCRIPT_QUIET_ACTION_INK} onClick={() => setOpen(value => !value)}>
			<EllipsisVerticalIcon aria-hidden className="size-3.5" />
		</Button>}
		{showMenu && <MenuShell anchorRef={trigger} menuId={menuId} menuLabel="Transcript actions" testid="transcript-action-menu" preferredSide="down" fitViewport
			menuClass="w-56 rounded-xl border border-border bg-popover p-1 text-xs shadow-lg"
			onClose={reason => { setOpen(false); if (reason === "escape") trigger.current?.focus({ preventScroll: true }); return "closed"; }}>
			{overflow.map(({ key, button, label, disabled, dockOnly }) => <button key={key} type="button" role="menuitem" data-transcript-menu-action={key} disabled={disabled}
				className="flex w-full rounded-md px-2 py-2 text-start" onClick={event => {
					if (button.disabled) return;
					const origin = event.currentTarget;
					const anchor = trigger.current;
					if (dockOnly) {
						const popup = interactions.ownerOf(origin);
						if (button !== sharedDockButton.current || !button.isConnected || dockNeighbor?.id !== button.id
							|| !isInteractionElementVisible(anchor) || !interactions.isElementEligible(origin)
							|| popup?.kind !== "popup" || popup.anchorRef?.current !== anchor) return;
						setOpen(false);
						anchor.focus({ preventScroll: true });
						dockNeighbor.open(anchor);
						return;
					}
					if (!stack.current?.contains(button)) return;
					const invoke = overflowInvocations.get(button);
					if (invoke) {
						if (!anchor || !invoke(origin, anchor)) return;
						setOpen(false);
						// A result may synchronously install a new focus owner. Return
						// only if the visible menu item still owns focus.
						if (origin.ownerDocument.activeElement === origin && interactions?.isElementEligible(origin) && isInteractionElementVisible(anchor)) anchor.focus({ preventScroll: true });
					} else {
						setOpen(false);
						anchor?.focus({ preventScroll: true });
						button.click();
					}
				}}>{label}</button>)}
		</MenuShell>}
	</div>;
}
