"use client";

import { useSyncExternalStore } from "react";
import { KEYMAP_CHANGED_EVENT, shiftEnterSubmits } from "@/src/core";

function subscribe(changed: () => void): () => void {
	window.addEventListener(KEYMAP_CHANGED_EVENT, changed);
	window.addEventListener("storage", changed);
	return () => {
		window.removeEventListener(KEYMAP_CHANGED_EVENT, changed);
		window.removeEventListener("storage", changed);
	};
}

export function useShiftEnterSubmits(): boolean {
	return useSyncExternalStore(subscribe, shiftEnterSubmits, () => false);
}
