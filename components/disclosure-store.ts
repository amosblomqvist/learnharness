"use client";

/**
 * One open/closed store for every collapsible kind in DISCLOSURES (your
 * thinking, Why, agent thinking). Each block starts at its kind's
 * Appearance "Start expanded" setting, or its own surface default when
 * the setting is off; a click toggles just that block.
 * A keyboard toggle sets every block of the kind, mounted now or later,
 * for this page load only: nothing persists, so a reload returns to the
 * setting. A changed setting replaces any keyboard set for its kind.
 */

import { useEffect, useState } from "react";
import { DISCLOSURE_KINDS, DISCLOSURES, type DisclosureKind } from "@/src/core";
import { useAppearance } from "@/components/settings/appearance";

/** null = the setting went off: each block returns to its own surface default. */
type Listener = (open: boolean | null) => void;

const keyboardSets: Partial<Record<DisclosureKind, boolean>> = {};
const listeners = Object.fromEntries(
	DISCLOSURE_KINDS.map((kind) => [kind, new Set<Listener>()]),
) as Record<DisclosureKind, Set<Listener>>;

function setAll(kind: DisclosureKind, open: boolean | null) {
	for (const listener of listeners[kind]) listener(open);
}

/** Where the kind stands for a toggle: the last keyboard set, else open when
 *  the setting is on or the kind's surfaces start open on their own. */
export function kindOpen(kind: DisclosureKind, expandByDefault: boolean): boolean {
	return keyboardSets[kind] ?? (expandByDefault || DISCLOSURES[kind].surfaceOpen);
}

export function toggleAllDisclosures(kind: DisclosureKind, expandByDefault: boolean): void {
	const open = !kindOpen(kind, expandByDefault);
	keyboardSets[kind] = open;
	setAll(kind, open);
}

export function applyExpandByDefault(kind: DisclosureKind, open: boolean): void {
	delete keyboardSets[kind];
	setAll(kind, open ? true : null);
}

/** `surfaceDefault`: where this block starts when the setting is off. */
export function useDisclosure(kind: DisclosureKind, surfaceDefault = false) {
	const expandByDefault = useAppearance().appearance.expandByDefault[kind];
	const [open, setOpen] = useState(() => keyboardSets[kind] ?? (expandByDefault || surfaceDefault));
	useEffect(() => {
		const subscribed = listeners[kind];
		const listener: Listener = (next) => setOpen(next ?? surfaceDefault);
		subscribed.add(listener);
		// A keyboard set that landed between this block's render and its
		// subscription would otherwise be missed.
		const set = keyboardSets[kind];
		if (set !== undefined) setOpen(set);
		return () => {
			subscribed.delete(listener);
		};
	}, [kind, surfaceDefault]);
	return [open, setOpen] as const;
}
