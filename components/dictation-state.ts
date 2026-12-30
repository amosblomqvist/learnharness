"use client";

import { useSyncExternalStore } from "react";

// The keyboard chain needs a synchronous answer; settings also subscribe
// so the language control locks from connecting until cleanup completes.
let active = false;
const listeners = new Set<() => void>();

export function isDictationActive(): boolean { return active; }

export function setDictationActive(next: boolean): void {
	if (active === next) return;
	active = next;
	for (const listener of listeners) listener();
}

export function subscribeDictation(listener: () => void): () => void {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

/** The one recording under way, for a sign elsewhere on the page. */
export interface LiveRecording {
	kind: "composer" | "side-question" | "plugin";
	stopping: boolean;
	/** What the recording's own Stop button does: the words are kept. */
	stop(): void;
	/** The recording's own Stop buttons that are mounted. */
	controls: ReadonlySet<HTMLElement>;
}
let recording: LiveRecording | null = null;

export function publishRecording(next: LiveRecording): () => void {
	recording = next;
	for (const listener of listeners) listener();
	return () => {
		if (recording !== next) return;
		recording = null;
		for (const listener of listeners) listener();
	};
}

export function useLiveRecording(): LiveRecording | null {
	return useSyncExternalStore(subscribeDictation, () => recording, () => null);
}

export function useDictationActive(): boolean {
	return useSyncExternalStore(subscribeDictation, isDictationActive, () => false);
}
