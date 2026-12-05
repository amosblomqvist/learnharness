"use client";

import { useEffect, useRef, useState } from "react";
import { useInteractionLayers } from "@/components/interaction-layers";

/** Dismissal and focus for a settings popup: outside pointer-down closes it,
 *  Escape returns focus to the trigger, and an external `blocked` (dictation
 *  is running) closes it before it can go stale. Every settings picker needs
 *  exactly this, so it lives in one place. */
export function useSettingsPopup(testid: string, blocked: boolean) {
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const interactions = useInteractionLayers();

	useEffect(() => { if (blocked) setOpen(false); }, [blocked]);
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (popup?.kind !== "popup" || popup.anchorRef?.current !== triggerRef.current || !interactions.isElementEligible(popup.rootRef.current)) return;
			const target = event.target as Element;
			if (target instanceof Element && target.closest(`[data-testid="${testid}"]`)) return;
			if (!triggerRef.current?.contains(target)) setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open, interactions, testid]);

	return {
		open, triggerRef,
		toggle: () => setOpen((value) => !value),
		/** Close after a successful pick, restoring focus only while the
		 *  trigger can still legally hold it. */
		close: () => {
			setOpen(false);
			if (interactions.isElementEligible(triggerRef.current) || interactions.isPopupOrigin(triggerRef.current)) triggerRef.current?.focus();
		},
		/** A MenuShell's onClose keeps Escape's focus return. */
		onShellClose: (reason: string) => {
			setOpen(false);
			if (reason === "escape") triggerRef.current?.focus();
			return "closed" as const;
		},
	};
}
