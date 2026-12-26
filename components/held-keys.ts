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

let held: string | null = null;
let repeats = false;
let run: HeldRepeat | null = null;

export function claimHeldKey(event: KeyboardEvent, onRepeat?: HeldRepeat): void {
	held = physicalKey(event);
	repeats = !!onRepeat;
	run = onRepeat ?? null;
}

export function trackHeldKeys(win: Window): () => void {
	const release = () => { held = null; run = null; };
	// A released modifier or a lost window ends the claim. A repeating one only
	// stops running: the key is still down, and its repeats could now mean
	// something else.
	const interrupt = () => {
		if (repeats) run = null;
		else release();
	};
	const onPress = (event: KeyboardEvent) => {
		if (!event.repeat) {
			if (MODIFIERS.has(event.key)) interrupt();
			else release();
		}
		// Repeats that an IME is composing stay with the focused editor.
		else if (held !== null && !composingQuestionKey(event) && event.key !== "Process" && held === physicalKey(event)) {
			if (run && !run(event)) run = null;
			event.preventDefault();
			event.stopImmediatePropagation();
		}
	};
	const onRelease = (event: KeyboardEvent) => {
		if (held === null) return;
		if (held === physicalKey(event)) release();
		else if (MODIFIERS.has(event.key)) interrupt();
	};
	// Capture keeps claimed repeats from the new focus target and layer keys.
	win.addEventListener("keydown", onPress, true);
	win.addEventListener("keyup", onRelease, true);
	win.addEventListener("blur", interrupt);
	return () => {
		win.removeEventListener("keydown", onPress, true);
		win.removeEventListener("keyup", onRelease, true);
		win.removeEventListener("blur", interrupt);
	};
}
