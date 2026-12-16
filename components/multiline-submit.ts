"use client";

import { useSyncExternalStore } from "react";
import { KEYMAP_CHANGED_EVENT } from "@/src/core";
import { getSubmitPreference, migrateSubmitPreference } from "./submit-preference";

function subscribe(changed: () => void): () => void {
	migrateSubmitPreference();
	window.addEventListener(KEYMAP_CHANGED_EVENT, changed);
	window.addEventListener("storage", changed);
	return () => {
		window.removeEventListener(KEYMAP_CHANGED_EVENT, changed);
		window.removeEventListener("storage", changed);
	};
}

export function useShiftEnterSubmits(): boolean {
	return useSyncExternalStore(subscribe, getSubmitPreference, () => false);
}
