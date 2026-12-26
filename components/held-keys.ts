"use client";

/**
 * A press that a shortcut claimed keeps its repeats until the key is
 * released. Otherwise the same held press reaches whatever the action
 * focused or opened: typing into a new field, submitting a just-opened
 * question, or closing the native window after the last panel tab.
 */

import { composingQuestionKey } from "./plugin-question-keys";

// Autofill and the like send key events that name no key.
export const physicalKey = (event: KeyboardEvent) => event.code || (event.key ?? "").toLowerCase();

let held: string | null = null;

export function claimHeldKey(event: KeyboardEvent): void {
	held = physicalKey(event);
}

export function trackHeldKeys(win: Window): () => void {
	const release = () => { held = null; };
	const onPress = (event: KeyboardEvent) => {
		if (!event.repeat) release();
		// Repeats that an IME is composing stay with the focused editor.
		else if (held !== null && !composingQuestionKey(event) && event.key !== "Process" && held === physicalKey(event)) {
			event.preventDefault();
			event.stopImmediatePropagation();
		}
	};
	const onRelease = (event: KeyboardEvent) => {
		if (held !== null && (held === physicalKey(event) ||
			event.key === "Control" || event.key === "Meta" || event.key === "Alt" || event.key === "Shift")) release();
	};
	// Capture keeps claimed repeats from the new focus target and layer keys.
	win.addEventListener("keydown", onPress, true);
	win.addEventListener("keyup", onRelease, true);
	win.addEventListener("blur", release);
	return () => {
		win.removeEventListener("keydown", onPress, true);
		win.removeEventListener("keyup", onRelease, true);
		win.removeEventListener("blur", release);
	};
}
