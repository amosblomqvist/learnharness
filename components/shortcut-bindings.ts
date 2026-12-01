"use client";

import { useEffect, useState } from "react";
import { KEYMAP_CHANGED_EVENT } from "@/src/core";

/** Re-renders when the keymap overrides change (this window or another). */
export function useKeymapRevision() {
	const [revision, setRevision] = useState(0);
	useEffect(() => {
		const changed = () => setRevision(value => value + 1);
		window.addEventListener(KEYMAP_CHANGED_EVENT, changed);
		window.addEventListener("storage", changed);
		return () => { window.removeEventListener(KEYMAP_CHANGED_EVENT, changed); window.removeEventListener("storage", changed); };
	}, []);
	return revision;
}
