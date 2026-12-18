"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { EllipsisIcon } from "lucide-react";
import { MenuShell } from "./menu-shell";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { Button } from "./ui/button";

type Action = { button: HTMLButtonElement; label: string; disabled: boolean };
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
	const menuId = useId();
	const interactions = useOptionalInteractionLayers();
	const [overflow, setOverflow] = useState<Action[]>(NO_OVERFLOW);
	const [open, setOpen] = useState(false);
	const hasOverflow = overflow.length > 0 && !!interactions;
	const showMenu = open && hasOverflow;

	useLayoutEffect(() => {
		const frame = rail.current, actions = stack.current;
		if (!frame || !actions || !interactions || typeof ResizeObserver === "undefined") return;
		const measure = () => {
			const buttons = Array.from(actions.children).filter((child): child is HTMLButtonElement => child.tagName === "BUTTON" && !child.hasAttribute("hidden"));
			const fits = actions.offsetHeight <= frame.offsetHeight;
			// A single 24px control can straddle a smaller entry. Avoid clipping
			// it at the boundary of an older, paint-contained message.
			frame.toggleAttribute("data-bleed", actions.offsetHeight > frame.offsetHeight && frame.offsetHeight < 24);
			const next = buttons.length > 1 && !fits ? buttons.map(button => ({
				button, label: button.getAttribute("aria-label") || button.title || button.textContent?.trim() || "Transcript action", disabled: button.disabled,
			})) : NO_OVERFLOW;
			setOverflow(old => old.length === next.length && old.every((item, i) => item.button === next[i]?.button && item.label === next[i]?.label && item.disabled === next[i]?.disabled) ? old : next);
			if (!next.length) setOpen(false);
		};
		measure();
		const resize = new ResizeObserver(measure);
		resize.observe(frame);
		resize.observe(actions);
		// Same-size replacements and label changes don't resize the stack.
		const mutation = new MutationObserver(measure);
		mutation.observe(actions, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["aria-label", "title", "hidden", "disabled"] });
		return () => { resize.disconnect(); mutation.disconnect(); };
	}, [interactions]);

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

	return <div ref={rail} className="lh-transcript-action-rail" data-at-anchor={atAnchor ? "" : undefined}>
		<div ref={stack} className="lh-transcript-action-buttons" data-overflow={hasOverflow ? "" : undefined}>{children}</div>
		{hasOverflow && <Button ref={trigger} type="button" variant="ghost" size="icon-xs" data-transcript-action-trigger=""
			aria-label="Transcript actions" title="Transcript actions" aria-haspopup="menu" aria-expanded={showMenu} aria-controls={showMenu ? menuId : undefined}
			className="text-muted-foreground hover:text-foreground focus-visible:text-foreground" onClick={() => setOpen(value => !value)}>
			<EllipsisIcon aria-hidden className="size-3.5" />
		</Button>}
		{showMenu && <MenuShell anchorRef={trigger} menuId={menuId} menuLabel="Transcript actions" testid="transcript-action-menu" preferredSide="down" fitViewport
			menuClass="w-56 rounded-xl border border-border bg-popover p-1 text-xs shadow-lg"
			onClose={reason => { setOpen(false); if (reason === "escape") trigger.current?.focus({ preventScroll: true }); return "closed"; }}>
			{overflow.map(({ button, label, disabled }, i) => <button key={i} type="button" role="menuitem" disabled={disabled}
				className="flex w-full rounded-md px-2 py-2 text-start" onClick={() => {
					setOpen(false);
					trigger.current?.focus({ preventScroll: true });
					if (stack.current?.contains(button)) button.click();
				}}>{label}</button>)}
		</MenuShell>}
	</div>;
}
