"use client";

import { useEffect, useState } from "react";
import { KEYBOARD_ACTIONS, KEYMAP_CHANGED_EVENT, loadOverrides, type KeymapOverrides } from "@/src/core";

export function coreShortcutBindings(overrides: KeymapOverrides = loadOverrides()): Map<string, string> {
	return new Map(KEYBOARD_ACTIONS.filter(action => !action.displayOnly).flatMap(action => {
		const binding = overrides[action.id] ?? action.binding;
		return binding ? [[binding, action.label] as const] : [];
	}));
}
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
