"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { EllipsisIcon } from "lucide-react";
import { MenuShell } from "./menu-shell";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { Button } from "./ui/button";

type Action = { key: number; button: HTMLButtonElement; label: string; disabled: boolean };
const NO_OVERFLOW: Action[] = [];

/** An action invoked from the overflow menu anchors any follow-on UI to
 * the visible trigger, not to the hidden original button. */
export function transcriptActionAnchor(button: HTMLButtonElement): HTMLElement {
	return button.closest(".lh-transcript-action-rail")?.querySelector<HTMLElement>("[data-transcript-action-trigger]") ?? button;
}

/** The host supplies the buttons and chooses their entry. Keep the actual
 * buttons in one stable parent, including Local TTS's legacy DOM insertion.
 * Measure only this stack and its rail; neither participates in text layout. */
export function TranscriptEntryActions({ children, atAnchor = false }: { children: ReactNode; atAnchor?: boolean }) {
	const rail = useRef<HTMLDivElement>(null);
	const stack = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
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
		const keys = new WeakMap<HTMLButtonElement, number>();
		let sequence = 0;
		const measure = (beforePaint: boolean) => {
			const buttons = Array.from(actions.children).filter((child): child is HTMLButtonElement => child.tagName === "BUTTON" && !child.hasAttribute("hidden"));
			const fits = actions.offsetHeight <= frame.offsetHeight;
			// A single 24px control can extend above a smaller entry. Avoid
			// clipping it at the boundary of an older, paint-contained message.
			frame.toggleAttribute("data-bleed", !fits && frame.offsetHeight < 24);
			const next = buttons.length > 1 && !fits ? buttons.map(button => {
				let key = keys.get(button);
				if (key === undefined) { key = sequence++; keys.set(button, key); }
				return { key, button, label: button.getAttribute("aria-label") || button.title || button.textContent?.trim() || "Transcript action", disabled: button.disabled };
			}) : NO_OVERFLOW;
			const modeChanges = actions.hasAttribute("data-overflow") !== (next.length > 0);
			const focused = lastFocused.current;
			const displaced = focused && !focused.isConnected;
			const ownsFocus = focused && (doc.activeElement === focused || (displaced && doc.activeElement === doc.body));
			if (displaced) lastFocused.current = null;
			const menuItemKey = focused?.getAttribute("data-transcript-menu-action");
			const menuItemDisappears = menuItemKey != null && !next.some(item => String(item.key) === menuItemKey && !item.disabled);
			if (ownsFocus && (modeChanges || displaced || menuItemDisappears)) {
				if (!next.length && !modeChanges) {
					// Removing a direct DOM-inserted button needs no React render.
					const fallback = buttons.find(button => !button.disabled);
					if (fallback && interactions.isElementEligible(fallback)) fallback.focus({ preventScroll: true });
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
		return () => { resize.disconnect(); mutation.disconnect(); };
	}, [interactions]);

	useLayoutEffect(() => {
		const previous = recoverFrom.current;
		recoverFrom.current = null;
		if (!previous) return;
		const doc = previous.ownerDocument;
		if (doc.activeElement !== previous && doc.activeElement !== doc.body) return;
		const target = trigger.current ?? stack.current?.querySelector<HTMLButtonElement>("button:not([disabled], [hidden])");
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
			className="text-muted-foreground hover:text-foreground focus-visible:text-foreground" onClick={() => setOpen(value => !value)}>
			<EllipsisIcon aria-hidden className="size-3.5" />
		</Button>}
		{showMenu && <MenuShell anchorRef={trigger} menuId={menuId} menuLabel="Transcript actions" testid="transcript-action-menu" preferredSide="down" fitViewport
			menuClass="w-56 rounded-xl border border-border bg-popover p-1 text-xs shadow-lg"
			onClose={reason => { setOpen(false); if (reason === "escape") trigger.current?.focus({ preventScroll: true }); return "closed"; }}>
			{overflow.map(({ key, button, label, disabled }) => <button key={key} type="button" role="menuitem" data-transcript-menu-action={key} disabled={disabled}
				className="flex w-full rounded-md px-2 py-2 text-start" onClick={() => {
					setOpen(false);
					trigger.current?.focus({ preventScroll: true });
					if (stack.current?.contains(button)) button.click();
				}}>{label}</button>)}
		</MenuShell>}
	</div>;
}
