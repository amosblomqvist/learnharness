"use client";

/**
 * A press that a shortcut claimed keeps its repeats until the key is
 * released. Otherwise the same held press reaches whatever the action
 * focused or opened: typing into a new field, submitting a just-opened
 * question, or closing the native window after the last panel tab.
 *
 * A claim can ask for its repeats. They run from here, so they still reach
 * nothing else.
 */

import { composingQuestionKey } from "./plugin-question-keys";

// Autofill and the like send key events that name no key.
export const physicalKey = (event: KeyboardEvent) => event.code || (event.key ?? "").toLowerCase();

const MODIFIERS = new Set(["Control", "Meta", "Alt", "AltGraph", "Shift"]);

/** Runs one repeat. False once the press no longer goes where it first went. */
export type HeldRepeat = (event: KeyboardEvent) => boolean;

type Claim = { keepOnInterrupt: boolean; run: HeldRepeat | null };
const held = new Map<string, Claim>();

export function claimHeldKey(event: KeyboardEvent, onRepeat?: HeldRepeat): void {
	const key = physicalKey(event);
	if (key) held.set(key, { keepOnInterrupt: !!onRepeat, run: onRepeat ?? null });
}

export function trackHeldKeys(win: Window): () => void {
	// Another press, a released modifier or a lost window ends ordinary
	// claims. An opted-in repeat stops running but is still swallowed until
	// its own release, even if the next shortcut claims a different key.
	const interrupt = () => {
		for (const [key, claim] of held) {
			if (claim.keepOnInterrupt) claim.run = null;
			else held.delete(key);
		}
	};
	const onPress = (event: KeyboardEvent) => {
		const key = physicalKey(event);
		if (!event.repeat) {
			// A fresh keydown also ends an old press whose keyup was lost.
			held.delete(key);
			interrupt();
			return;
		}
		// Repeats that an IME is composing stay with the focused editor.
		const claim = held.get(key);
		if (!claim || composingQuestionKey(event) || event.key === "Process") return;
		if (claim.run && !claim.run(event)) claim.run = null;
		event.preventDefault();
		event.stopImmediatePropagation();
	};
	const onRelease = (event: KeyboardEvent) => {
		held.delete(physicalKey(event));
		if (MODIFIERS.has(event.key)) interrupt();
	};
	// Capture keeps claimed repeats from the new focus target and layer keys.
	win.addEventListener("keydown", onPress, true);
	win.addEventListener("keyup", onRelease, true);
	win.addEventListener("blur", interrupt);
	return () => {
		win.removeEventListener("keydown", onPress, true);
		win.removeEventListener("keyup", onRelease, true);
		win.removeEventListener("blur", interrupt);
		held.clear();
	};
}
